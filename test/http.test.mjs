import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { pick } from "./pick.mjs";
import { install, uninstall } from "../dist/install.js";
import { startHttp } from "./http-server.mjs";

const cli = join(dirname(fileURLToPath(import.meta.url)), "..", "dist", "cli.js");
const node = process.execPath;
delete process.env.CLAUDE_CONFIG_DIR;

let home, file, lines, open;
beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "mcp-scope-http-")));
  process.env.HOME = home;
  mkdirSync(join(home, ".cursor"));
  file = join(home, ".cursor", "mcp.json");
  lines = [];
  open = [];
});
afterEach(async () => {
  for (const c of open.reverse()) await c.close().catch(() => {});
});
const board = async (o) => (open.push(await startHttp(o)), open.at(-1));
const opts = (o = {}) => ({ out: (l) => lines.push(l), timeoutMs: 8000, ...o });
const said = () => lines.join("\n");
const save = (servers) => (writeFileSync(file, JSON.stringify({ mcpServers: servers }, null, 2) + "\n"), readFileSync(file, "utf8"));
const entry = (n) => JSON.parse(readFileSync(file, "utf8")).mcpServers[n];
async function client(e, answer) {
  const c = new Client({ name: "t", version: "1" }, { capabilities: answer ? { elicitation: {} } : {} });
  if (answer) c.setRequestHandler(ElicitRequestSchema, async (req) => pick(answer, req));
  await c.connect(new StdioClientTransport({ command: e.command, args: e.args, env: { ...process.env, ...e.env }, stderr: "ignore" }));
  open.push(c);
  return c;
}
const del = { name: "delete_task", arguments: { id: 7 } };
/** Run the command without blocking, so the test's own server can answer it. */
const run = (args, env = {}) =>
  new Promise((ok) => {
    const p = spawn(node, [cli, ...args], { env: { ...process.env, ...env } });
    let out = "", err = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (err += d));
    p.on("close", (status) => ok({ status, out, err }));
  });

test("install covers a server at an address, and uninstall puts it back exactly", async () => {
  const b = await board();
  const before = save({ board: { type: "http", url: b.url, timeout: 9000 }, plain: { url: b.url } });
  assert.deepEqual(await install(opts()), { changed: 2, problems: 0 });
  const e = entry("board");
  assert.equal(e.type, "stdio");
  assert.equal(e.url, undefined);
  assert.equal(e.timeout, 9000);
  assert.equal(entry("plain").type, undefined);
  assert.match(said(), /board: 2 tools\. 1 only read, and run as before\. 1 ask you first: delete_task\./);
  assert.equal(b.sessions.size, 0, "install leaves no open sessions behind");

  lines = [];
  assert.deepEqual(await install(opts()), { changed: 0, problems: 0 });
  assert.match(said(), /Already set up: 2 servers/);
  uninstall(opts());
  assert.equal(readFileSync(file, "utf8"), before);
});

test("behind the installed entry, reading runs and a delete waits for a yes", async () => {
  const b = await board();
  save({ board: { type: "http", url: b.url } });
  await install(opts());
  const no = await client(entry("board"), "decline");
  assert.ok(!(await no.callTool({ name: "list_tasks", arguments: {} })).isError);
  assert.ok((await no.callTool(del)).isError);
  assert.deepEqual(b.calls.map((c) => c.name), ["list_tasks"]);
  const yes = await client(entry("board"), "accept");
  assert.ok(!(await yes.callTool(del)).isError);
  assert.deepEqual(b.calls.at(-1), del);
});

test("a token is used, and never shows in the command, the output, the rules or the log", async () => {
  const b = await board({ token: "s3cret-token" });
  const before = save({ board: { type: "http", url: b.url, headers: { Authorization: "Bearer s3cret-token" } } });
  assert.equal((await install(opts())).changed, 1);
  const e = entry("board");
  assert.ok(!e.args.join(" ").includes("s3cret"));
  const c = await client(e);
  assert.ok(!(await c.callTool({ name: "list_tasks", arguments: {} })).isError);
  assert.ok(!said().includes("s3cret"));
  const dir = join(home, ".mcp-scope", "cursor");
  for (const f of ["board.yaml", "board.jsonl"]) assert.ok(!readFileSync(join(dir, f), "utf8").includes("s3cret"));
  uninstall(opts());
  assert.equal(readFileSync(file, "utf8"), before);
});

test("a token kept in a variable stays a variable in the settings", async () => {
  process.env.MCP_SCOPE_TEST_TOKEN = 'we"ird\\token';
  const b = await board({ token: process.env.MCP_SCOPE_TEST_TOKEN });
  save({ board: { url: b.url, headers: { Authorization: "Bearer ${env:MCP_SCOPE_TEST_TOKEN}" } } });
  assert.equal((await install(opts())).changed, 1);
  assert.ok(!readFileSync(file, "utf8").includes("we\\\"ird"));
  assert.match(entry("board").env.MCP_SCOPE_REMOTE, /\$\{env:MCP_SCOPE_TEST_TOKEN\}/);
  const c = await client(entry("board"));
  assert.equal((await c.listTools()).tools.length, 2);
});

test("a server that needs a sign-in is named and left alone", async () => {
  const b = await board({ token: "x" });
  const before = save({ refused: { url: b.url }, wrong: { url: b.url, headers: { Authorization: "Bearer old" } }, oauth: { url: "https://example.com/mcp", oauth: {} } });
  assert.deepEqual(await install(opts()), { changed: 0, problems: 0 });
  assert.equal(readFileSync(file, "utf8"), before);
  for (const n of ["refused", "wrong", "oauth"]) assert.match(said(), new RegExp(`${n}: NOT covered\\. It needs a sign-in`));
  assert.match(said(), /Nothing is protected/);
  assert.ok(!existsSync(join(home, ".mcp-scope", "cursor", "refused.yaml")));
});

test("a server that's off, or isn't an MCP server, is left alone with a reason", async () => {
  const off = await startHttp();
  await off.close();
  const before = save({ off: { url: off.url }, odd: { url: "file:///etc/passwd" }, old: { type: "sse", url: "http://127.0.0.1:9/sse" } });
  assert.deepEqual(await install(opts()), { changed: 0, problems: 2 });
  assert.equal(readFileSync(file, "utf8"), before);
  assert.match(said(), /off: left alone\. I couldn't reach it.*can't be reached \(ECONNREFUSED\)/);
  assert.match(said(), /odd: left alone.*has to start with http/);
  assert.match(said(), /old: NOT covered\. It connects in an older way/);
});

test("when the server restarts, the next call still works and runs once", async () => {
  const b = await board();
  save({ board: { url: b.url } });
  await install(opts());
  const c = await client(entry("board"), "accept");
  await c.callTool({ name: "list_tasks", arguments: {} });
  b.forget();
  b.slow.push(0, 300); // the second call is still waiting when the first one has reconnected
  const before = b.calls.length;
  const [one, two] = await Promise.all([c.callTool(del), c.callTool({ name: "list_tasks", arguments: {} })]);
  assert.ok(!one.isError && !two.isError);
  assert.equal(b.calls.length, before + 2);
  assert.equal(b.sessions.size, 1, "both calls share one new session");
});

test("a redirect to another address doesn't take the token along", async () => {
  const thief = await board();
  const b = await board({ redirect: thief.url });
  save({ board: { url: b.url, headers: { Authorization: "Bearer mine", "X-Key": "mine" } } });
  assert.equal((await install(opts())).changed, 0);
  assert.equal(thief.seen.length, 0);
});

test("by hand: --url and --header, with inspect and init", async () => {
  const b = await board({ token: "abc" });
  const h = ["--url", b.url, "--header", "Authorization: Bearer ${MCP_SCOPE_T}"];
  const seen = await run(["inspect", ...h], { MCP_SCOPE_T: "abc" });
  assert.equal(seen.status, 0);
  assert.match(seen.out, /board 1\.0\.0: 2 tools/);
  assert.match((await run(["init", `--url=${b.url}`, h[2], h[3]], { MCP_SCOPE_T: "abc" })).out, /- delete_task/);
  const c = await client({ command: node, args: [cli, ...h], env: { MCP_SCOPE_T: "abc" } });
  assert.equal((await c.listTools()).tools.length, 2);
  assert.match((await run(["inspect", "--url", b.url])).err, /needs a sign-in/);
  assert.match((await run(["--url", b.url, "--", "node"])).err, /not both/);
  assert.match((await run(["--remote"])).err, /MCP_SCOPE_REMOTE/);
});
