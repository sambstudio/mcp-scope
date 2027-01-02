// Real miniflux-mcp, in front of a stand-in Miniflux with made-up feeds. Nothing leaves this computer.
//   MINIFLUX_MCP=/path/to/miniflux-mcp node integrations/miniflux/check.mjs
import http from "node:http";
import { check, connect, done, guardAt, logOf, need, rulesFor } from "../check.mjs";

const server = need(process.env.MINIFLUX_MCP, "Set MINIFLUX_MCP to a miniflux-mcp 0.10.1 binary.");
const guard = guardAt("0.19.0");
const rules = rulesFor(import.meta.url);
const SECRET = "made-up-cookie-4471";

// The stand-in. It keeps feeds in memory, so a write that gets through really changes something.
const category = { id: 1, title: "News", user_id: 1 };
const feeds = new Map(
  [7, 8].map((id) => [id, {
    id, user_id: 1, title: `Made-up feed ${id}`, feed_url: `http://feeds.example/${id}.xml`, site_url: "http://feeds.example",
    category, username: "reader", password: SECRET, cookie: SECRET,
  }]),
);
const entry = () => ({
  id: 42, user_id: 1, feed_id: 7, title: "A made-up article", url: "http://feeds.example/a", content: "Harbor lights were repaired on Tuesday.",
  status: "unread", published_at: "2026-12-28T09:00:00Z", changed_at: "2026-12-28T09:00:00Z", created_at: "2026-12-28T09:00:00Z", feed: feeds.get(7),
});
let seen = [];
const backend = http.createServer((req, res) => {
  const path = req.url.split("?")[0];
  seen.push(`${req.method} ${path}`);
  const send = (code, body) => { res.writeHead(code, { "content-type": "application/json" }); res.end(body === undefined ? "" : JSON.stringify(body)); };
  if (path === "/healthcheck") { res.writeHead(200); return res.end("OK"); }
  if (path === "/v1/me") return send(200, { id: 1, username: "reader", is_admin: true });
  if (req.method === "DELETE" && /^\/v1\/feeds\/\d+$/.test(path)) { feeds.delete(Number(path.split("/").pop())); return send(204); }
  if (req.method !== "GET") return send(204);
  if (path === "/v1/feeds") return send(200, [...feeds.values()]);
  if (/^\/v1\/feeds\/\d+$/.test(path)) return send(200, feeds.get(Number(path.split("/").pop())));
  if (path === "/v1/feeds/counters") return send(200, { reads: {}, unreads: { 7: 1 } });
  if (path === "/v1/categories") return send(200, [category]);
  if (/entries$/.test(path)) return send(200, { total: 1, entries: [entry()] });
  if (/entries\/\d+$/.test(path)) return send(200, entry());
  send(200, []);
});
await new Promise((r) => backend.listen(0, "127.0.0.1", r));
const env = { MINIFLUX_URL: `http://127.0.0.1:${backend.address().port}`, MINIFLUX_API_KEY: "made-up-key" };
const writes = () => seen.filter((s) => !s.startsWith("GET "));

// Every argument any of the tools takes, so a refused call can't be blamed on a missing one.
const args = {
  feed_id: 8, entry_id: 42, entry_ids: [42], category_id: 1, user_id: 1, icon_id: 1, enclosure_id: 1, api_key_id: 1, status: "read",
  title: "x", description: "x", username: "x", password: "x", is_admin: false, url: "http://feeds.example", feed_url: "http://feeds.example/x.xml",
};

console.log("Straight to the server");
const bare = await connect([server], env);
const all = await bare.names();
check("the server offers its tools", all.length === 44, `${all.length} tools`);
seen = [];
await bare.call("delete_feed", { feed_id: 8 });
check("control: delete_feed deletes a feed", !feeds.has(8) && writes().length === 1, writes().join());
const full = await bare.call("get_feed", { feed_id: 7 });
check("control: get_feed carries the feed's saved settings", full.text.includes(SECRET));
const one = await bare.call("get_entry", { entry_id: 42 });
check("get_entry doesn't any more, since 0.10.0", !one.error && !one.text.includes(SECRET));
await bare.close();
feeds.set(8, { ...feeds.get(7), id: 8 });

console.log("\nThrough the guard");
seen = [];
const start = Date.now();
const on = await connect([...guard, "--config", rules.path, "--", server], env);
const shown = await on.names();
const first = await on.call("get_feeds");
const seconds = ((Date.now() - start) / 1000).toFixed(1);
check("get_feeds works", !first.error && first.text.includes("Made-up feed 7"), `first answer after ${seconds}s`);
check("the agent sees 6 tools", shown.length === 6, shown.join(", "));
const texts = [first.text];
for (const [name, a, want] of [
  ["get_categories", {}, "News"],
  ["get_entries", { limit: 5, status: "unread" }, "Harbor lights"],
  ["get_feed_entries", { feed_id: 7 }, "Harbor lights"],
  ["get_category_entries", { category_id: 1 }, "Harbor lights"],
  ["fetch_counters", {}, "unreads"],
]) {
  const r = await on.call(name, a);
  texts.push(r.text);
  check(`${name} works`, !r.error && r.text.includes(want));
}
check("nothing it can read carries the feed's saved login", !texts.join().includes(SECRET));

const hidden = all.filter((n) => !shown.includes(n));
seen = [];
let refused = 0;
for (const name of hidden) if ((await on.call(name, args)).error) refused++;
check("every other tool is refused when called by name", refused === hidden.length, `${refused} of ${hidden.length}`);
check("none of those calls reached Miniflux", seen.length === 0, seen.join() || "0 requests");
check("both feeds are still there", feeds.has(7) && feeds.has(8));
await on.close();
const log = logOf(`${rules.dir}/miniflux-calls.jsonl`);
check("the log has every call", log.filter((l) => l.decision === "blocked").length === hidden.length, `${log.length} lines`);
backend.close();
done();
