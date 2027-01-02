// guard asks before it changes a person's settings, and tells the truth when an update doesn't work.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { install } from "../../dist/guard/install.js";

const here = dirname(fileURLToPath(import.meta.url));
const cli = join(here, "..", "..", "dist", "cli.js");
const fixture = join(here, "fixture-server.mjs");
const node = process.execPath;
delete process.env.CLAUDE_CONFIG_DIR;

let home, cursor, lines, asked;
const said = () => lines.join("\n");
const save = (servers) => writeFileSync(cursor, JSON.stringify({ mcpServers: servers }, null, 2));
const read = () => JSON.parse(readFileSync(cursor, "utf8")).mcpServers;
const rules = () => join(home, ".overmydeadbot", "cursor", "issues.yaml");
/** A server that adds a letter to a file each time it starts. */
const counted = () => ({ command: node, args: ["-e", `require("fs").appendFileSync(${JSON.stringify(join(home, "starts"))}, "x"); import(${JSON.stringify(fixture)})`] });
const guard = (answer, o = {}) => {
  lines = [];
  asked = [];
  const confirm = answer === undefined ? undefined : async (q) => (asked.push(q), typeof answer === "function" ? answer() : answer);
  return install({ out: (l) => lines.push(l), timeoutMs: 15_000, confirm, ...o });
};

beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "omdb-confirm-")));
  process.env.HOME = home;
  mkdirSync(join(home, ".cursor"));
  cursor = join(home, ".cursor", "mcp.json");
});

test("a no changes nothing at all", async () => {
  save({ issues: counted() });
  const before = readFileSync(cursor, "utf8");
  assert.deepEqual(await guard(false), { changed: 0, problems: 0 });
  assert.deepEqual(asked, ["Change these settings? y/N "]);
  assert.equal(readFileSync(cursor, "utf8"), before);
  assert.equal(existsSync(join(home, ".overmydeadbot")), false);
  assert.match(said(), /3 ask you first/);
  assert.match(said(), /Nothing was changed\.$/);
});

test("a yes does what was shown, says it once, and starts each server only twice", async () => {
  save({ issues: counted(), broken: { command: "no-such-command-here" } });
  assert.deepEqual(await guard(true), { changed: 1, problems: 1 });
  assert.ok(read().issues.args.includes("--config"));
  assert.equal(readFileSync(join(home, "starts"), "utf8"), "xx", "once to read its tools, once behind the guard");
  assert.equal(said().match(/3 ask you first/g).length, 1);
  assert.equal(said().match(/broken: left alone/g).length, 1);
  assert.match(said(), /Done: 1 server behind the guard/);
  assert.match(said(), /See it work: after the restart, .* say no\. npx overmydeadbot doctor /);
  assert.match(said(), /Take the # off remember in the rules file/);
  const rules = readFileSync(join(home, ".overmydeadbot", "cursor", "issues.yaml"), "utf8");
  assert.match(rules, /^# remember: /m, "the line it talks about is there");
});

test("nothing to change: no question", async () => {
  save({ issues: counted() });
  await guard();
  assert.deepEqual(await guard(true), { changed: 0, problems: 0 });
  assert.deepEqual(asked, []);
  assert.match(said(), /Already set up: 1 server behind the guard\. Nothing needed changing\.$/);
});

test("a server that changed while the question was open is left alone", async () => {
  save({ issues: counted(), other: counted() });
  const later = { command: node, args: [fixture, "new"] };
  const r = await guard(() => (save({ issues: later, other: counted(), added: counted() }), true));
  assert.deepEqual(r, { changed: 1, problems: 2 });
  assert.deepEqual(read().issues, later);
  assert.deepEqual(read().added, counted());
  assert.match(said(), /issues: left alone\. Its settings changed while I waited for your answer/);
});

test("a script isn't asked, --yes is accepted, and a dry run changes nothing", () => {
  const run = (...a) => spawnSync(node, [cli, ...a], { env: { ...process.env, HOME: home }, encoding: "utf8", input: "" });
  save({ issues: counted() });
  const before = readFileSync(cursor, "utf8");
  assert.doesNotMatch(run("guard", "--dry-run", "--yes").stdout, /y\/N/);
  assert.equal(readFileSync(cursor, "utf8"), before);
  const r = run("guard");
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.stdout, /y\/N/);
  assert.notEqual(readFileSync(cursor, "utf8"), before);
  assert.equal(run("guard", "--yes").status, 0);
});

const terminal = `import os, pty, sys
pid, fd = pty.fork()
if pid == 0: os.execvp(sys.argv[2], sys.argv[2:])
out = b""; sent = False
while True:
    try: d = os.read(fd, 65536)
    except OSError: break
    if not d: break
    out += d
    if b"y/N" in out and not sent: os.write(fd, sys.argv[1].encode()); sent = True
os.waitpid(pid, 0)
sys.stdout.write(out.decode())`;
const python = spawnSync("python3", ["-c", "import pty"]).status === 0;
test("in a real terminal: Enter and Ctrl-C are a no, y is a yes, --yes doesn't ask", { skip: !python && "needs python3 for a terminal", timeout: 60_000 }, () => {
  save({ issues: counted() });
  const before = readFileSync(cursor, "utf8");
  const run = (keys, ...a) => spawnSync("python3", ["-c", terminal, keys, node, cli, "guard", ...a], { env: { ...process.env, HOME: home }, encoding: "utf8" }).stdout;
  for (const keys of ["\n", "\x03", "\x04"]) {
    assert.match(run(keys), /Change these settings\? y\/N[^]*Nothing was changed\./);
    assert.equal(readFileSync(cursor, "utf8"), before);
  }
  assert.match(run("y\n"), /y\/N[^]*Done: 1 server behind the guard/);
  save({ issues: counted() });
  const quiet = run("", "--yes");
  assert.doesNotMatch(quiet, /y\/N/);
  assert.match(quiet, /Done: 1 server/);
});

test("an update that can't start says the old setup is still there, not that nothing is protected", async () => {
  save({ issues: { command: "npx", args: ["-y", "overmydeadbot@0.1.0", "--config", rules(), "--", "no-such-command-here"] } });
  mkdirSync(dirname(rules()), { recursive: true });
  writeFileSync(rules(), "approve: [delete_repo]\n");
  const before = readFileSync(cursor, "utf8");
  for (const o of [{}, { dryRun: true }]) {
    assert.deepEqual(await guard(undefined, o), { changed: 0, problems: 1 });
    assert.match(said(), /issues: left alone\. I couldn't start it to see its tools/);
    assert.match(said(), /Its settings still go through the guard, as they did before\./);
    assert.match(said(), /Nothing was changed\. 1 server is still behind the guard/);
    assert.doesNotMatch(said(), /Nothing is protected/);
    assert.equal(readFileSync(cursor, "utf8"), before);
  }
  rmSync(rules());
  await guard();
  assert.match(said(), /its rules file is missing, so the app can't start it until that's fixed/);
});

test("a dry run says when there's an update to make", async () => {
  save({ issues: { command: "npx", args: ["-y", "overmydeadbot@0.1.0", "--config", rules(), "--", node, fixture] } });
  await guard(undefined, { dryRun: true });
  assert.match(said(), /Already behind the guard\. This updates it\./);
  assert.match(said(), /Run it again without --dry-run to do it\./);
  assert.doesNotMatch(said(), /Nothing needed changing/);
});

test("a rules file that's gone is written again, and guard says so", async () => {
  save({ issues: { command: node, args: [fixture] } });
  await guard();
  rmSync(rules());
  assert.deepEqual(await guard(true), { changed: 0, problems: 0 });
  assert.equal(asked.length, 1);
  assert.ok(existsSync(rules()));
  assert.match(said(), /issues: Its rules file was missing\. I wrote a new one\./);
  assert.match(said(), /Already set up: 1 server/);
});

test("a mistake in the rules is named, without quoting the file", async () => {
  save({ issues: { command: node, args: [fixture] } });
  await guard();
  const good = readFileSync(rules(), "utf8");
  writeFileSync(rules(), good.replace('\n  - "delete_repo"', '\n  - "delete_rpeo"'));
  assert.deepEqual(await guard(), { changed: 0, problems: 1 });
  assert.match(said(), /There's a problem with its rules file: approve names "delete_rpeo".*Did you mean "delete_repo"\?/);
  writeFileSync(rules(), "lock:\n  x: { api_key: s3cret: s3cret }\n");
  await guard();
  assert.match(said(), /it isn't valid YAML, line 2/);
  assert.doesNotMatch(said(), /s3cret/);
});

test("an empty settings file has no servers, and isn't called broken", async () => {
  writeFileSync(cursor, "\n");
  assert.deepEqual(await guard(), { changed: 0, problems: 0 });
  assert.match(said(), /Cursor\n {2}No servers here\./);
});
