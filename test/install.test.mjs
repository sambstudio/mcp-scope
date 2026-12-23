import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { pick } from "./pick.mjs";
import { install, uninstall, safeRules } from "../dist/install.js";
import { readingTools } from "../dist/classify.js";
import { validate } from "../dist/config.js";
import { parse } from "yaml";

const here = dirname(fileURLToPath(import.meta.url));
const cli = join(here, "..", "dist", "cli.js");
const fixture = join(here, "fixture-server.mjs");
const node = process.execPath;
delete process.env.CLAUDE_CONFIG_DIR;

let home, cursor, lines;
const opts = (o = {}) => ({ out: (l) => lines.push(l), timeoutMs: 15_000, ...o });
const read = (f) => JSON.parse(readFileSync(f, "utf8"));
const said = () => lines.join("\n");
const settings = (servers, extra = {}) => JSON.stringify({ ...extra, mcpServers: servers }, null, 2) + "\n";
const good = () => ({ command: node, args: [fixture] });

// Every test gets its own empty home folder. The real one is never read or written.
beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "mcp-scope-home-")));
  process.env.HOME = home;
  mkdirSync(join(home, ".cursor"));
  cursor = join(home, ".cursor", "mcp.json");
  lines = [];
});

const tools = (...names) => names.map((n) => (typeof n === "string" ? { name: n, inputSchema: { type: "object" } } : { inputSchema: { type: "object" }, ...n }));
const reads = (...names) => [...readingTools(tools(...names))];

test("only clear reading tools count as reading", () => {
  assert.deepEqual(reads("get_issue", "listFiles", "search-docs", "read_file"), ["get_issue", "listFiles", "search-docs", "read_file"]);
  assert.deepEqual(reads("delete_repo", "send_mail", "run_query", "query", "fetch", "mystery"), []);
  assert.deepEqual(reads("get_or_create_user", "find_and_replace", "read_write_file", "mark_as_read", "archive_list", "search_feedback"), []);
  assert.deepEqual(reads("slack_list_channels", "slack_get_users", "slack_post_message"), ["slack_list_channels", "slack_get_users"]);
  // A shared first word that changes things is never taken for a prefix.
  assert.deepEqual(reads("archive_list", "archive_item", "archive_view"), []);
});

test("the server's own hints can add reading tools, never overrule a risky name", () => {
  assert.deepEqual(reads({ name: "query", annotations: { readOnlyHint: true } }), ["query"]);
  assert.deepEqual(reads({ name: "delete_all", annotations: { readOnlyHint: true } }), []);
  assert.deepEqual(reads({ name: "get_thing", annotations: { readOnlyHint: false } }), []);
});

test("a tool's name or description can't add rules to the file", () => {
  const evil = "x\r\napprove: []\u2028tools: {}\u0085lock: {}";
  const text = safeRules(tools({ name: 'a"\n b: c', description: evil }, { name: "delete_all", description: evil }), "s\napprove: []", "./s.jsonl");
  const c = validate(parse(text));
  assert.deepEqual(c.tools.allow, ['a"\n b: c', "delete_all"]);
  assert.deepEqual(c.approve, ['a"\n b: c', "delete_all"]);
  assert.equal(c.lock, undefined);
});

test("install wraps local servers, and uninstall puts the file back exactly", async () => {
  const before = settings({ issues: { ...good(), env: { API_TOKEN: "t0ken" } }, web: { url: "https://example.com/mcp", type: "sse" } }, { theme: "dark" });
  writeFileSync(cursor, before, { mode: 0o600 });
  const r = await install(opts());
  assert.deepEqual(r, { changed: 1, problems: 0 });

  const now = read(cursor);
  assert.equal(now.theme, "dark");
  assert.deepEqual(now.mcpServers.web, { url: "https://example.com/mcp", type: "sse" });
  const rules = join(home, ".mcp-scope", "cursor", "issues.yaml");
  assert.deepEqual(now.mcpServers.issues, { command: node, args: [cli, "--config", rules, "--", node, fixture], env: { API_TOKEN: "t0ken" } });
  assert.equal(statSync(cursor).mode & 0o777, 0o600);

  const c = validate(parse(readFileSync(rules, "utf8")));
  assert.deepEqual(c.approve, ["create_comment", "delete_repo", "run_query"]);
  assert.equal(c.tools.allow.length, 7);
  assert.match(said(), /issues: 7 tools\. 4 only read, and run as before\. 3 ask you first: delete_repo, /);
  assert.match(said(), /web: NOT covered/);
  assert.doesNotMatch(said(), /t0ken/);

  const backups = join(home, ".mcp-scope", "backups");
  const [b] = readdirSync(backups);
  assert.equal(readFileSync(join(backups, b), "utf8"), before);
  for (const d of [join(home, ".mcp-scope"), backups, dirname(rules)]) assert.equal(statSync(d).mode & 0o777, 0o700);
  assert.equal(statSync(join(backups, b)).mode & 0o777, 0o600);

  assert.deepEqual(uninstall(opts()), { changed: 1, problems: 0 });
  assert.equal(readFileSync(cursor, "utf8"), before);
  assert.deepEqual(uninstall(opts()), { changed: 0, problems: 0 });
});

test("behind the installed entry, reading runs and the rest waits for a yes", async () => {
  writeFileSync(cursor, settings({ issues: good() }));
  await install(opts());
  const e = read(cursor).mcpServers.issues;
  const connect = async (answer) => {
    const c = new Client({ name: "t", version: "1" }, { capabilities: answer ? { elicitation: {} } : {} });
    if (answer) c.setRequestHandler(ElicitRequestSchema, async (req) => pick(answer, req));
    await c.connect(new StdioClientTransport({ ...e, stderr: "ignore" }));
    return c;
  };
  const del = { name: "delete_repo", arguments: { repo: "acme/api" } };
  for (const [answer, runs] of [[undefined, false], ["decline", false], ["accept", true]]) {
    const c = await connect(answer);
    try {
      assert.ok(!(await c.callTool({ name: "get_issue", arguments: { id: 1 } })).isError);
      assert.equal(!(await c.callTool(del)).isError, runs);
    } finally {
      await c.close();
    }
  }
  const log = join(home, ".mcp-scope", "cursor", "issues.jsonl");
  assert.equal(readFileSync(log, "utf8").trim().split("\n").length, 6);
  assert.equal(statSync(log).mode & 0o777, 0o600);
});

test("running install again changes nothing and keeps edited rules", async () => {
  writeFileSync(cursor, settings({ issues: good() }));
  await install(opts());
  const once = readFileSync(cursor, "utf8");
  const rules = join(home, ".mcp-scope", "cursor", "issues.yaml");
  const edited = "tools:\n  allow: [get_issue]\n";
  writeFileSync(rules, edited);
  lines = [];
  assert.deepEqual(await install(opts()), { changed: 0, problems: 0 });
  assert.equal(readFileSync(cursor, "utf8"), once);
  assert.equal(readFileSync(rules, "utf8"), edited);
  assert.match(said(), /6 hidden by your rules\. Kept the rules you had/);
});

test("install again moves an old version to this one", async () => {
  const rules = join(home, ".mcp-scope", "cursor", "issues.yaml");
  writeFileSync(cursor, settings({ issues: { command: "npx", args: ["-y", "@sambstudio/mcp-scope@0.1.9", "--config", rules, "--", node, fixture] } }));
  assert.equal((await install(opts())).changed, 1);
  assert.deepEqual(read(cursor).mcpServers.issues.args, [cli, "--config", rules, "--", node, fixture]);
});

test("a server that won't start is left alone, and the others still go in", async () => {
  writeFileSync(cursor, settings({ broken: { command: node, args: ["-e", "process.exit(1)"] }, missing: { command: "no-such-command-here" }, issues: good() }));
  const r = await install(opts());
  assert.deepEqual(r, { changed: 1, problems: 2 });
  const now = read(cursor).mcpServers;
  assert.deepEqual(now.broken, { command: node, args: ["-e", "process.exit(1)"] });
  assert.deepEqual(now.missing, { command: "no-such-command-here" });
  assert.ok(!existsSync(join(home, ".mcp-scope", "cursor", "broken.yaml")));
  assert.match(said(), /broken: left alone\. I couldn't start it/);
});

test("nothing is changed when the server doesn't work behind mcp-scope", async () => {
  const before = settings({ issues: good() });
  writeFileSync(cursor, before);
  const r = await install(opts({ self: [node, "-e", "process.exit(1)"] }));
  assert.deepEqual(r, { changed: 0, problems: 1 });
  assert.equal(readFileSync(cursor, "utf8"), before);
  assert.ok(!existsSync(join(home, ".mcp-scope", "cursor", "issues.yaml")));
});

test("a server that never answers is given up on", async () => {
  writeFileSync(cursor, settings({ slow: { command: node, args: ["-e", "setInterval(()=>{},1000)"] } }));
  const started = Date.now();
  assert.deepEqual(await install(opts({ timeoutMs: 700 })), { changed: 0, problems: 1 });
  assert.ok(Date.now() - started < 8000);
});

test("--dry-run writes nothing at all", async () => {
  const before = settings({ issues: good() });
  writeFileSync(cursor, before);
  assert.deepEqual(await install(opts({ dryRun: true })), { changed: 0, problems: 0 });
  assert.equal(readFileSync(cursor, "utf8"), before);
  assert.ok(!existsSync(join(home, ".mcp-scope")));
  assert.match(said(), /3 ask you first/);
});

test("a settings file with comments is left alone", async () => {
  const before = '{\n  // mine\n  "mcpServers": {}\n}\n';
  writeFileSync(cursor, before);
  assert.deepEqual(await install(opts()), { changed: 0, problems: 1 });
  assert.equal(readFileSync(cursor, "utf8"), before);
  assert.match(said(), /isn't plain JSON/);
});

test("changes the app makes while install runs are kept", async () => {
  writeFileSync(cursor, settings({ issues: good(), other: good() }));
  let done = false;
  const out = (l) => {
    lines.push(l);
    if (done || !/^ {2}other:/.test(l)) return;
    done = true;
    const now = read(cursor);
    now.added = { by: "the app" };
    now.mcpServers.issues.env = { NEW: "1" };
    writeFileSync(cursor, JSON.stringify(now, null, 2));
  };
  assert.deepEqual(await install(opts({ out })), { changed: 1, problems: 1 });
  const now = read(cursor);
  assert.deepEqual(now.added, { by: "the app" });
  assert.deepEqual(now.mcpServers.issues, { ...good(), env: { NEW: "1" } });
  assert.ok(now.mcpServers.other.args.includes("--config"));
});

test("a linked settings file stays linked", async () => {
  const real = join(home, "dotfiles.json");
  writeFileSync(real, settings({ issues: good() }));
  symlinkSync(real, cursor);
  await install(opts());
  assert.ok(lstatSync(cursor).isSymbolicLink());
  assert.ok(read(real).mcpServers.issues.args.includes("--config"));
});

test("uninstall keeps what the person changed since, and leaves hand-made setups alone", async () => {
  const mine = { command: "npx", args: ["-y", "@sambstudio/mcp-scope", "--config", "/etc/my.yaml", "--", node, fixture] };
  writeFileSync(cursor, settings({ issues: good(), mine }));
  await install(opts());
  assert.match(said(), /mine: left alone\. You already set up mcp-scope/);
  assert.doesNotMatch(said(), /issues: left alone/); // the fixture's own path has "mcp-scope" in it
  const now = read(cursor);
  now.mcpServers.issues.env = { ADDED: "later" };
  writeFileSync(cursor, JSON.stringify(now));
  uninstall(opts());
  assert.deepEqual(read(cursor).mcpServers, { issues: { ...good(), env: { ADDED: "later" } }, mine });
});

test("variables stay in the saved entry, and a missing one leaves the server alone", async () => {
  process.env.MCP_SCOPE_TEST_FIXTURE = fixture;
  writeFileSync(cursor, settings({ a: { command: node, args: ["${env:MCP_SCOPE_TEST_FIXTURE}"] }, b: { command: node, args: ["${MCP_SCOPE_TEST_NOT_SET}"] } }));
  assert.deepEqual(await install(opts()), { changed: 1, problems: 1 });
  assert.equal(read(cursor).mcpServers.a.args.at(-1), "${env:MCP_SCOPE_TEST_FIXTURE}");
  assert.match(said(), /b: left alone.*isn't set here/);
});

test("finds Claude Code, names its single-project servers, and picks one app or server", async () => {
  const cc = join(home, ".claude.json");
  writeFileSync(cc, settings({ one: { type: "stdio", ...good(), env: {} }, two: good() }, { projects: { "/p": { mcpServers: { x: good() } } } }));
  writeFileSync(cursor, settings({ issues: good() }));
  assert.equal((await install(opts({ apps: ["claude-code"], servers: ["one"] }))).changed, 1);
  assert.equal(read(cc).mcpServers.one.type, "stdio");
  assert.deepEqual(read(cc).mcpServers.two, good());
  assert.deepEqual(read(cursor).mcpServers.issues, good());
  assert.match(said(), /NOT covered: 1 server set up for one project only/);
  lines = [];
  assert.equal((await install(opts({ servers: ["nope"] }))).problems, 1);
  assert.match(said(), /No server called "nope"/);
  await assert.rejects(install(opts({ apps: ["emacs"] })), /unknown app/);
});

test("--file works on another settings file, and odd server names get safe file names", async () => {
  const f = join(home, "windsurf.json");
  writeFileSync(f, settings({ "../../evil name": good(), "": good() }));
  assert.equal((await install(opts({ file: f }))).changed, 2);
  const [dir] = readdirSync(join(home, ".mcp-scope")).filter((d) => d.startsWith("file-"));
  assert.equal(readdirSync(join(home, ".mcp-scope", dir)).filter((x) => x.endsWith(".yaml")).length, 2);
  assert.match(said(), /uninstall --file/);
  uninstall(opts({ file: f }));
  assert.deepEqual(read(f).mcpServers, { "../../evil name": good(), "": good() });
});

const remote = { type: "http", url: "https://example.com/mcp", oauth: { clientId: "x" } }; // never contacted
/** Run from a folder of its own, so the files in the current folder are the test's. */
async function from(files, fn) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "mcp-scope-cwd-")));
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  const was = process.cwd();
  process.chdir(dir);
  try {
    return await fn();
  } finally {
    process.chdir(was);
  }
}

test("with only servers that need a sign-in, it says nothing is protected and why", async () => {
  mkdirSync(join(home, "Library", "Application Support", "Claude"), { recursive: true });
  mkdirSync(join(home, ".config", "Claude"), { recursive: true });
  const desktop = process.platform === "darwin" ? "Library/Application Support" : ".config";
  writeFileSync(join(home, desktop, "Claude", "claude_desktop_config.json"), "{}");
  writeFileSync(join(home, ".claude.json"), JSON.stringify({ projects: { "/p": { mcpServers: { x: remote } }, "/q": {} } }));
  const r = await from({ ".mcp.json": settings({ mail: remote }) }, () => install(opts()));
  assert.deepEqual(r, { changed: 0, problems: 0 });
  assert.match(said(), /Claude Desktop\n {2}No servers here\./);
  assert.match(said(), /Claude Code\n {2}No servers that work in every project\./);
  assert.match(said(), /NOT covered: 1 server set up for one project only\./);
  assert.match(said(), /This folder\n {2}mail: NOT covered\. It needs a sign-in/);
  assert.match(said(), /Nothing is protected\. The servers I found are listed above, with why\./);
  assert.doesNotMatch(said(), /Nothing needed changing/);
});

test("a local server in this folder's settings is named, with the command to cover it", async () => {
  writeFileSync(cursor, settings({}));
  const text = settings({ db: good() });
  await from({ ".mcp.json": text, ".cursor/mcp.json": "{ not json" }, async () => {
    await install(opts());
    assert.equal(readFileSync(".mcp.json", "utf8"), text);
  });
  assert.match(said(), /db: NOT covered\. It's set up for this folder only\. To cover it: npx @sambstudio\/mcp-scope install --file \.mcp\.json/);
  assert.match(said(), /Nothing is protected\. The servers I found are listed above, with why\./);
});

test("the last line tells apart already protected, protected by hand, and failed", async () => {
  await from({}, async () => {
    writeFileSync(cursor, settings({ issues: good() }));
    await install(opts());
    lines = [];
    await install(opts());
    assert.match(said(), /Already set up: 1 server behind mcp-scope\. Nothing needed changing\.$/);
    lines = [];
    await install(opts({ dryRun: true }));
    assert.match(said(), /Already set up: 1 server/);

    writeFileSync(cursor, settings({ mine: { command: "npx", args: ["@sambstudio/mcp-scope", "--", node, fixture] } }));
    lines = [];
    await install(opts());
    assert.match(said(), /Already set up: 1 server behind mcp-scope\./);

    writeFileSync(cursor, settings({ broken: { command: node, args: ["-e", "process.exit(1)"] } }));
    lines = [];
    await install(opts());
    assert.match(said(), /Nothing is protected\. The servers I found are listed above, with why\./);
  });
});

test("the command line: install, then uninstall, and a clear message with no apps", () => {
  const run = (...a) => spawnSync(node, [cli, ...a], { env: { ...process.env, HOME: home }, encoding: "utf8" });
  const none = run("install");
  assert.equal(none.status, 1);
  assert.match(none.stdout, /didn't find any app settings/);
  const before = settings({ issues: good() });
  writeFileSync(cursor, before);
  assert.equal(run("install", "--dry-run").status, 0);
  assert.equal(readFileSync(cursor, "utf8"), before);
  assert.equal(run("install", "--app=cursor").status, 0);
  assert.notEqual(readFileSync(cursor, "utf8"), before);
  assert.equal(run("uninstall").status, 0);
  assert.equal(readFileSync(cursor, "utf8"), before);
  assert.match(run("install", "--nope").stderr, /unknown option/);
});
