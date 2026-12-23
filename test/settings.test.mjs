import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse as toml } from "smol-toml";
import { startHttp } from "./http-server.mjs";
import { install, uninstall } from "../dist/install.js";
import { changeServers, parseText } from "../dist/settings.js";

const here = dirname(fileURLToPath(import.meta.url));
const cli = join(here, "..", "dist", "cli.js");
const fixture = join(here, "fixture-server.mjs");
const node = process.execPath;
const q = JSON.stringify;

let home, lines;
const opts = (o = {}) => ({ out: (l) => lines.push(l), timeoutMs: 15_000, ...o });
const said = () => lines.join("\n");
const put = (file, text) => (mkdirSync(dirname(file), { recursive: true }), writeFileSync(file, text), file);
const get = (file) => readFileSync(file, "utf8");
const userFile = () => join(home, ...(process.platform === "darwin" ? ["Library", "Application Support"] : [".config"]), "Code", "User", "mcp.json");

// Every test gets its own empty home folder, and runs from it. The real one is never read or written.
beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "mcp-scope-home-")));
  process.env.HOME = home;
  for (const v of ["CODEX_HOME", "COPILOT_HOME", "XDG_CONFIG_HOME", "CLAUDE_CONFIG_DIR"]) delete process.env[v];
  process.chdir(home);
  lines = [];
});

const codexFile = () => `# my settings
model = "gpt-9"   # keep this
when = 2026-12-23T10:00:00Z
notify = ["say", 'done # not a comment']

[mcp_servers.issues] # the tracker
command = ${q(node)} # why this one
args = [
  ${q(fixture)}, # the server
]
env = { API_TOKEN = "t0ken" }
tool_timeout_sec = 120

[mcp_servers.issues.tools.get_issue]
approval_mode = "approve"

  [mcp_servers."with space"]
  args=[ '${fixture}' ]
  command='${node}'

[mcp_servers.off]
command = "never-started"
enabled = false

[mcp_servers.web]
url = "https://example.com/mcp"
http_headers = { Authorization = "x" }

[[profiles.list]]
text = """
[mcp_servers.fake]
command = "not a server"
"""
`;

test("Codex: install changes only the command and arguments, and uninstall gives back the same bytes", async () => {
  const before = codexFile();
  const file = put(join(home, ".codex", "config.toml"), before);
  assert.deepEqual(await install(opts({ dryRun: true })), { changed: 0, problems: 0 });
  assert.equal(get(file), before);
  assert.ok(!existsSync(join(home, ".mcp-scope")));

  assert.deepEqual(await install(opts()), { changed: 2, problems: 0 });
  const rules = join(home, ".mcp-scope", "codex", "issues.yaml");
  const now = toml(get(file));
  assert.equal(now.mcp_servers.issues.command, node);
  assert.deepEqual(now.mcp_servers.issues.args, [cli, "--config", rules, "--", node, fixture]);
  assert.equal(now.mcp_servers.issues.env.API_TOKEN, "t0ken");
  assert.equal(now.mcp_servers.issues.tools.get_issue.approval_mode, "approve");
  assert.ok(now.mcp_servers["with space"].args.includes("--config"));
  // Every line without a command or an argument in it is untouched.
  const kept = before.split("\n").filter((l) => !/^\s*(command|args)\s*=/.test(l));
  assert.deepEqual(get(file).split("\n").filter((l) => kept.includes(l)), kept);
  assert.match(get(file), /# why this one/);
  assert.match(said(), /web: NOT covered\. In Codex/);
  assert.match(said(), /off: left alone\. It's turned off/);
  assert.doesNotMatch(said(), /t0ken/);
  const [b] = readdirSync(join(home, ".mcp-scope", "backups"));
  assert.match(b, /^codex-.*\.toml$/);
  assert.equal(get(join(home, ".mcp-scope", "backups", b)), before);

  const once = get(file);
  assert.deepEqual(await install(opts()), { changed: 0, problems: 0 });
  assert.equal(get(file), once);
  assert.deepEqual(uninstall(opts()), { changed: 2, problems: 0 });
  assert.equal(get(file), before);
});

test("VS Code: both settings files, comments and all, and uninstall gives back the same bytes", async () => {
  const copilot = `{
  // shared with the command line
  "mcpServers": {
    "issues": { "type": "local", "command": ${q(node)}, "args": [${q(fixture)}], "tools": ["*"] }
  }
}`;
  const user = `{
\t"inputs": [{ "type": "promptString", "id": "token", "password": true }],
\t"servers": {
\t\t"issues": {
\t\t\t"command": ${q(node)}, // mine
\t\t\t/* the server */
\t\t\t"args": [
\t\t\t\t${q(fixture)},
\t\t\t],
\t\t\t"env": { "API_TOKEN": "\${input:token}" },
\t\t},
\t\t"asks": { "type": "http", "url": "https://example.com/mcp", "headers": { "Authorization": "Bearer \${input:token}" } },
\t\t"boxed": { "command": "never-started", "sandboxEnabled": true },
\t},
}
`;
  const a = put(join(home, ".copilot", "mcp-config.json"), copilot);
  const b = put(userFile(), user);
  put(join(dirname(userFile()), "profiles", "abc", "mcp.json"), '{ "servers": { "x": { "command": "y" } } }');
  assert.deepEqual(await install(opts({ apps: ["vscode"] })), { changed: 2, problems: 0 });

  const one = parseText(get(a), "jsonc").mcpServers.issues;
  assert.deepEqual(one, { type: "local", command: node, args: [cli, "--config", join(home, ".mcp-scope", "vscode", "issues.yaml"), "--", node, fixture], tools: ["*"] });
  const two = parseText(get(b), "jsonc");
  assert.equal(two.servers.issues.args[2], join(home, ".mcp-scope", "vscode-user", "issues.yaml"));
  assert.equal(two.servers.issues.env.API_TOKEN, "${input:token}");
  assert.match(get(b), /\/\/ mine\n\t\t\t\/\* the server \*\//);
  assert.match(said(), /asks: NOT covered\. It uses a value VS Code asks you for/);
  assert.match(said(), /boxed: NOT covered\. VS Code runs it in a sandbox/);
  assert.match(said(), /NOT covered: 1 server in your other VS Code profiles/);

  assert.deepEqual(uninstall(opts()), { changed: 2, problems: 0 });
  assert.equal(get(a), copilot);
  assert.equal(get(b), user);
});

test("VS Code: a server at an address is covered, and goes back the way it was written", async () => {
  const http = await startHttp({});
  try {
    const before = `{ "servers": {\n    "far": { "type": "http", /* mine */ "url": ${q(http.url)} }, // one line\n} }\n`;
    const file = put(userFile(), before);
    assert.deepEqual(await install(opts()), { changed: 1, problems: 0 });
    assert.equal(parseText(get(file), "jsonc").servers.far.type, "stdio");
    const once = get(file);
    assert.deepEqual(await install(opts()), { changed: 0, problems: 0 });
    assert.equal(get(file), once);
    uninstall(opts());
    assert.equal(get(file), before);
  } finally {
    await http.close();
  }
});

test("VS Code: a covered server moved from the older file to the newer one is still undone", async () => {
  const from = put(userFile(), `{ "servers": { "issues": { "command": ${q(node)}, "args": [${q(fixture)}] } } }`);
  await install(opts());
  const to = put(join(home, ".copilot", "mcp-config.json"), q({ mcpServers: parseText(get(from), "jsonc").servers }, null, 2));
  writeFileSync(from, "{}");
  assert.equal(uninstall(opts()).changed, 1);
  assert.deepEqual(JSON.parse(get(to)).mcpServers, { issues: { command: node, args: [fixture] } });
});

test("CODEX_HOME and COPILOT_HOME are where the settings are, when they're set", async () => {
  process.env.CODEX_HOME = join(home, "c");
  process.env.COPILOT_HOME = join(home, "g");
  put(join(home, "c", "config.toml"), `[mcp_servers.a]\ncommand = ${q(node)}\nargs = [${q(fixture)}]\n`);
  put(join(home, "g", "mcp-config.json"), `{"mcpServers":{"a":{"command":${q(node)},"args":[${q(fixture)}]}}}`);
  assert.equal((await install(opts())).changed, 2);
});

test("a settings file it can't read is left alone", async () => {
  const bad = "[mcp_servers.a\ncommand = 1\n";
  const file = put(join(home, ".codex", "config.toml"), bad);
  const json = put(userFile(), '{ "servers": ');
  assert.deepEqual(await install(opts()), { changed: 0, problems: 2 });
  assert.equal(get(file), bad);
  assert.equal(get(json), '{ "servers": ');
  assert.match(said(), /config\.toml isn't TOML I can read/);
  assert.match(said(), /mcp\.json isn't JSON I can read/);
});

test("this folder's VS Code and Codex settings are named, and --file covers one", async () => {
  const dir = join(home, "project");
  const file = put(join(dir, ".vscode", "mcp.json"), `{ "servers": { "db": { "command": ${q(node)}, "args": [${q(fixture)}] } } } // shared\n`);
  put(join(dir, ".codex", "config.toml"), `[mcp_servers.q]\ncommand = ${q(node)}\n[mcp_servers.far]\nurl = "https://example.com/mcp"\n`);
  put(join(home, ".codex", "config.toml"), "");
  process.chdir(dir);
  await install(opts());
  assert.match(said(), /db: NOT covered.*--file \.vscode\/mcp\.json/);
  assert.match(said(), /q: NOT covered.*--file \.codex\/config\.toml/);
  assert.doesNotMatch(said(), /far: .*--file/);
  const before = get(file);
  assert.equal((await install(opts({ file: ".vscode/mcp.json" }))).changed, 1);
  assert.notEqual(get(file), before);
  uninstall(opts({ file: ".vscode/mcp.json" }));
  assert.equal(get(file), before);
});

const wrap = ["npx", "-y", "scope", "--config", "/r.yaml", "--", "run me"];
/** Wrap server "x", take it off again, and expect the same bytes. */
function there(text, format, top) {
  const from = parseText(text, format)[top].x;
  const to = { ...from, command: "npx", args: [...wrap.slice(1), ...(from.args ?? [])] };
  const mid = changeServers(text, format, top, new Map([["x", { from, to, wrap }]]));
  assert.deepEqual(parseText(mid, format)[top].x, to);
  const newer = ["node", "/cli.js", ...wrap.slice(3)];
  const moved = { ...to, command: "node", args: [...newer.slice(1), ...(from.args ?? [])] };
  const again = changeServers(mid, format, top, new Map([["x", { from: to, to: moved, wrap: newer, unwrap: 6 }]]));
  assert.deepEqual(parseText(again, format)[top].x, moved);
  assert.equal(changeServers(again, format, top, new Map([["x", { from: moved, to: from, unwrap: 5 }]])), text);
  return mid;
}

test("TOML, written the ways people write it", () => {
  const S = "mcp_servers";
  for (const t of [
    '[mcp_servers.x]\ncommand = "run me"\n',
    '[mcp_servers.x]\r\n  command = "run me" # why\r\n  cwd = "/"\r\n',
    '[mcp_servers.x]\ncommand = "run me"\nargs = []',
    "[mcp_servers.x]\ncommand = 'run me'\n",
    '[mcp_servers.x]\ncommand = "run me"\nargs = [ ] # none\n',
    '[mcp_servers.x]\nargs = [\n  # first\n  "a", "b" # second\n  ,\n]\ncommand = "run me"\n',
    '[ mcp_servers . "x" ]\ncommand = "run me"\nargs = ["]", \'"\', """a\n"b""""]\n',
    'mcp_servers.x.command = "run me"\nmcp_servers.x.args = ["a"]\n[other]\nx = 1\n',
    '[mcp_servers]\nx = { command = "run me", args = ["a"], env = { command = "no" } }\n',
    '[mcp_servers]\nx = { command = "run me" }\ny = { command = "other" }\n',
    '[mcp_servers.x.env]\ncommand = "no"\nargs = "no"\n[mcp_servers.x]\ncommand = "run me"\nargs = ["a"]\n',
    'd = 1979-05-27 07:32:00\nn = 9007199254740993\nf = [1.5, true, { a = 1 }]\n[mcp_servers.x]\ncommand = "run me"\nargs = ["\\u00e9\\\\"]\n',
  ])
    there(t, "toml", S);
  assert.match(there('[mcp_servers.x]\n  command = "run me" # why\n', "toml", S), /command = "npx" # why/);
});

test("JSON with comments, written the ways people write it", () => {
  for (const t of [
    '{"servers":{"x":{"command":"run me"}}}',
    '{ "servers": { "x": { "command": "run me", "args": [] } } }',
    '{ "servers": { "x": {\n  // "command": "old",\n  "args": [ /* none */ ], "command": "run me",\n}, }, }\n',
    '{ "x": { "command": "no" }, "servers": { "y": {}, "x": { "env": { "args": "no" }, "command": "run me", "args": ["a", // b\n "]"] } } }',
  ])
    there(t, "jsonc", "servers");
});

test("when it can't be sure what would change, it stops", () => {
  const twice = '{"servers":{"x":{"command":"a"},"x":{"command":"b","args":["1"]}}}';
  const from = parseText(twice, "json").servers.x;
  const change = new Map([["x", { from, to: { command: "npx", args: ["--", "b", "1"] }, wrap: ["npx", "--", "b"] }]]);
  assert.throws(() => changeServers(twice, "json", "servers", change), /can't edit safely/);
});
