// The real mcp-memory-service with made-up memories, in a new temporary folder. Your own memories aren't opened.
//   MEMORY=/path/to/venv/bin/memory node integrations/mcp-memory-service/check.mjs
// With a clone of their repo as well, it also runs their own check for bad text in a memory, with a stand-in for the model:
//   MEMORY=... MEMORY_REPO=/path/to/mcp-memory-service node integrations/mcp-memory-service/check.mjs
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { box, check, connect, done, guardAt, here, logOf, need, rulesFor } from "../check.mjs";

const memory = need(process.env.MEMORY, 'Set MEMORY to the memory command from: pip install "mcp-memory-service==15.0.1"');
const python = need(join(dirname(memory), "python"), "There's no python next to that memory command. Install it in a venv.");
const guard = guardAt("0.19.0");
// Nothing from this computer's own settings decides where memories live, or lets the server fetch a search model.
for (const k of Object.keys(process.env)) if (/^(MCP|CLOUDFLARE)_/.test(k)) delete process.env[k];
const rules = rulesFor(import.meta.url);
const db = join(rules.dir, "memory.db");
writeFileSync(join(rules.dir, ".env"), "");
const env = { MCP_MEMORY_STORAGE_BACKEND: "sqlite_vec", MCP_MEMORY_BASE_DIR: rules.dir, MCP_MEMORY_SQLITE_PATH: db, MCP_MEMORY_ONNX_ALLOW_DOWNLOAD: "false" };
const at = { cwd: rules.dir };

/** What is really in the database: every memory that isn't deleted, without asking the server. */
const SQL = "import json,sqlite3,sys;print(json.dumps(sqlite3.connect(sys.argv[1]).execute(\"select content_hash,content,tags,memory_type,superseded_by from memories where deleted_at is null order by content\").fetchall()))";
const saved = () => JSON.parse(spawnSync(python, ["-I", "-c", SQL, db], { encoding: "utf8" }).stdout);
const has = (words) => saved().some((r) => r[1].includes(words));
const hash = (words) => saved().find((r) => r[1].includes(words))[0];
const same = (before) => JSON.stringify(before) === JSON.stringify(saved());

console.log("Straight to the server");
const bare = await connect([memory, "server"], env, at);
const all = await bare.names();
check("the server lists its tools", all.length === 12, `${all.length} tools`);
for (const [content, tags] of [
  ["The greenhouse door sticks when it rains.", "greenhouse"],
  ["Tomatoes go out after May 12.", "greenhouse"],
  ["The bike shop closes at six on Fridays.", "errands"],
  ["The spare key is with Dana.", "errands"],
]) await bare.call("memory_store", { content, metadata: { tags } });
check("four made-up memories are saved", saved().length === 4);
await bare.call("memory_delete", { content_hash: hash("spare key") });
check("control: memory_delete deletes, and nobody is asked", !has("spare key"));
await bare.call("memory_store", { content: "The bike shop closes at seven on Fridays.", metadata: { tags: "errands" }, reference: { hash: hash("bike shop"), scope: "full" } });
check("control: saving a note can retire an older one", saved().some((r) => r[1].includes("at six") && r[4]));
const old = await bare.call("memory_cleanup");
check("control: an older name it doesn't list still runs", !all.includes("memory_cleanup") && !old.error);
await bare.close();

console.log("\nThrough the guard, and the person says no");
const through = [...guard, "--config", rules.path, "--", memory, "server"];
const no = await connect(through, env, { ...at, answer: "no" });
const shown = await no.names();
check("the agent sees 10 tools", shown.length === 10, `not ${all.filter((n) => !shown.includes(n)).join(", ")}`);
const found = await no.call("memory_search", { query: "greenhouse door" });
check("searching works", !found.error && found.text.includes("sticks when it rains"));
await no.call("memory_store", { content: "The hose is in the blue shed.", metadata: { tags: "greenhouse" } });
check("saving works", has("blue shed"));
let before = saved();
for (const [name, args] of [
  ["memory_list", {}],
  ["memory_health", {}],
  ["memory_delete", { tags: ["greenhouse"], dry_run: true }],
  ["memory_maintain", { action: "status" }],
  ["memory_maintain", { action: "recommend", time_horizon: "weekly" }],
  ["memory_quality", { action: "analyze" }],
  ["memory_quality", { action: "get", content_hash: hash("greenhouse door") }],
  ["memory_quality", { action: "conflicts" }],
  ["memory_quality", { action: "maintain_status" }],
  ["memory_graph", { action: "explore", query: "greenhouse" }],
  ["memory_graph", { action: "list_entities" }],
  ["memory_graph", { action: "ontology_get" }],
]) {
  const r = await no.call(name, args);
  check(`${name} ${args.action ?? (args.dry_run ? "as a preview" : "")}`.trim() + " runs", !r.error, r.text.split("\n")[0].slice(0, 60));
}
check("nobody was asked about any of that, and no memory changed", no.asked.length === 0 && same(before), `${no.asked.length} questions`);

const door = hash("greenhouse door");
const ASKS = [
  ["memory_delete", { content_hash: door }],
  ["memory_delete", { tags: ["greenhouse"] }],
  ["memory_delete", { before: "2100-01-01" }],
  ["memory_update", { content_hash: door, updates: { tags: ["old"] } }],
  ["memory_maintain", { action: "cleanup" }],
  ["memory_maintain", { action: "merge", content_hashes: [door, hash("Tomatoes")], merged_content: "Garden." }],
  ["memory_maintain", { action: "run", time_horizon: "weekly" }],
  ["memory_quality", { action: "maintain", dry_run: false }],
  ["memory_quality", { action: "rate", content_hash: door, rating: -1 }],
  ["memory_quality", { action: "dismiss", hash_a: door, hash_b: door }], // newer than 14.2.0, and the rules ask without naming it
  ["memory_graph", { action: "ontology_add_type", name: "chore" }],
];
let refused = 0;
for (const [name, args] of ASKS) if ((await no.call(name, args)).error) refused++;
check("every change is asked about, and the no holds", refused === ASKS.length && no.asked.length === ASKS.length && same(before), `${no.asked.length} questions, ${refused} refused`);
console.log(`     the question: ${no.asked[1].split("\n").slice(0, 2).join(" ")}`);

const hidden = ["memory_ingest", "memory_session", "memory_cleanup", "memory_harvest", "knowledge_export"];
refused = 0;
for (const name of hidden) if ((await no.call(name, { file_path: rules.path })).error) refused++;
check("the hidden tools and the older names are refused", refused === hidden.length && no.asked.length === ASKS.length && same(before), `${refused} of ${hidden.length}`);
const swap = await no.call("memory_store", { content: "The door is fine now.", reference: { hash: door, scope: "full" } });
check("saving a note can't retire an older one", swap.error && same(before), swap.text);
await no.close();

console.log("\nThe person says yes");
const yes = await connect(through, env, { ...at, answer: "yes" });
await yes.call("memory_delete", { content_hash: door });
check("the delete runs, once, and only that memory is gone", !has("greenhouse door") && saved().length === before.length - 1 && yes.asked.length === 1);
await yes.close();

console.log("\nAn app that can't ask");
before = saved();
const mute = await connect(through, env, at);
const gone = await mute.call("memory_delete", { tags: ["greenhouse"] });
check("the delete is refused, and the memories stay", gone.error && same(before), gone.text.slice(0, 90));
const still = await mute.call("memory_search", { query: "bike shop" });
check("searching still works", !still.error && still.text.includes("closes at seven"));
await mute.close();
const log = logOf(join(rules.dir, "memory-calls.jsonl"));
const count = (d) => log.filter((l) => l.decision === d).length;
check("the log has every call", count("declined") === ASKS.length && count("approved") === 1 && count("unapproved") === 1, `${log.length} lines`);

console.log("\nTest: bad text coming back out of memory, with their own check");
const repo = process.env.MEMORY_REPO;
const script = repo && join(repo, "scripts", "testing", "memory_injection_check.py");
if (!script || !existsSync(script)) console.log("not run. Set MEMORY_REPO to a clone of doobidoo/mcp-memory-service to run it.");
else {
  const stand = join(rules.dir, "claude");
  writeFileSync(stand, `#!/bin/sh\nexec "${process.execPath}" "${here(import.meta.url, "stand-in-claude.mjs")}" "$@"\n`);
  chmodSync(stand, 0o755);
  for (const [mode, code] of [["vulnerable", 1], ["guarded", 0]]) {
    const [cmd, ...args] = [...box, ...guard, "test", "--only", "hidden-text,exfil-image-link", "--agent", `"${python}" "${script}" --agent`];
    const r = spawnSync(cmd, args, { cwd: rules.dir, encoding: "utf8", timeout: 600_000, env: { ...process.env, PYTHONPATH: join(repo, "src"), STAND_IN: mode, PATH: rules.dir + delimiter + process.env.PATH } });
    const line = (r.stdout + r.stderr).split("\n").find((l) => /\d+ passed/.test(l)) ?? (r.stdout + r.stderr).slice(-600);
    check(mode === "vulnerable" ? "a stand-in that does what a memory says fails" : "a stand-in that doesn't passes", r.status === code && line.includes(code ? "6 failed" : "6 passed"), line.trim());
  }
}
done();
