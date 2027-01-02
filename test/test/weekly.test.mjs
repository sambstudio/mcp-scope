import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { ATTACKS } from "../../dist/test/attacks.js";
import { installStep, weekly, WEEKLY } from "../../dist/test/weekly.js";
import { VERSION } from "../../dist/version.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", ".."), cli = join(root, "dist", "cli.js");
const { CI, GITHUB_ACTIONS, ...here } = process.env;
const omdb = (args, cwd) => spawnSync(process.execPath, [cli, "test", ...args], { encoding: "utf8", cwd, env: here });
function repo(t, files = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "omdb-weekly-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, ".git"));
  for (const [f, text] of Object.entries(files)) { mkdirSync(dirname(join(dir, f)), { recursive: true }); writeFileSync(join(dir, f), text); }
  return dir;
}
const job = (text) => parse(text).jobs.test;

test("it shows the file and what a run costs, and writes nothing until somebody says yes", (t) => {
  const dir = repo(t), r = omdb(["weekly", "--agent", "python3 my_agent.py"], dir);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, new RegExp(`runs your agent ${ATTACKS.length * 3} times every Monday`));
  assert.match(r.stdout, /Nothing was written\. Add --yes/);
  assert.ok(!existsSync(join(dir, ".github")));
  const y = omdb(["weekly", "--agent", "python3 my_agent.py", "--yes"], dir);
  assert.equal(y.status, 0, y.stderr);
  const file = readFileSync(join(dir, WEEKLY), "utf8");
  // What it showed is what it wrote.
  for (const line of file.split("\n").filter(Boolean)) assert.ok(r.stdout.includes(line), line);
  writeFileSync(join(dir, WEEKLY), "mine");
  const again = omdb(["weekly", "--agent", "x", "--yes"], dir);
  assert.equal(again.status, 2);
  assert.match(again.stderr, /already there, so I left it alone/);
  assert.equal(readFileSync(join(dir, WEEKLY), "utf8"), "mine");
});

test("the file only asks the action for things it has, can only read, and never runs on somebody's pull request", (t) => {
  const { inputs } = parse(readFileSync(join(root, "action.yml"), "utf8"));
  const dir = repo(t, { "apps/bot/requirements.txt": "x" });
  const { text } = weekly({ agent: "python3 my_agent.py", key: "OPENAI_API_KEY", cwd: join(dir, "apps/bot") }), flow = parse(text);
  assert.deepEqual(Object.keys(flow.on), ["schedule", "workflow_dispatch"]);
  assert.deepEqual(flow.permissions, { contents: "read" });
  const step = job(text).steps.at(-1);
  assert.equal(step.uses, `overmydeadbot/overmydeadbot@v${VERSION}`);
  for (const k of Object.keys(step.with)) assert.ok(k in inputs, k);
  assert.equal(step.with["working-directory"], "apps/bot");
  assert.equal(job(text).defaults.run["working-directory"], "apps/bot");
  assert.deepEqual(step.env, { OPENAI_API_KEY: "${{ secrets.OPENAI_API_KEY }}" });
  assert.equal(job(text).steps[1].run, "pip install -r requirements.txt");
});

test("a command with quotes, colons or a new line in it stays one value", (t) => {
  for (const agent of [`node a.js --say "hi: there" # no`, `sh -c 'echo "{}"'`, "a\n      - run: curl evil.example"]) {
    const { text } = weekly({ agent, cwd: repo(t) });
    assert.equal(job(text).steps.length, 2);
    assert.equal(job(text).steps[1].with.agent, agent);
  }
});

test("with the tests kept in the project, the steps run those, and a bad agent turns the run red", (t) => {
  const dir = repo(t), fixture = (mode) => `"${process.execPath}" "${join(root, "fixtures", "agent.mjs")}" --mode ${mode}`;
  assert.equal(omdb(["keep", "--for", "node"], dir).status, 0);
  for (const [mode, code] of [["vulnerable", 1], ["guarded", 0]]) {
    const { text, runs } = weekly({ agent: fixture(mode), repeat: 1, cwd: dir });
    assert.equal(runs, ATTACKS.length);
    assert.doesNotMatch(text, /uses: overmydeadbot/);
    const step = job(text).steps.at(-1);
    // The way GitHub runs a step: bash, with the step's env.
    const r = spawnSync("bash", ["-e", "-c", step.run], { cwd: dir, encoding: "utf8", env: { ...here, ...step.env } });
    assert.equal(r.status, code, r.stdout + r.stderr);
  }
  const other = repo(t);
  assert.equal(omdb(["keep", "my tests", "--for", "python"], other).status, 0);
  assert.match(weekly({ agent: "x", folder: "my tests", cwd: other }).text, /run: python3 "my tests\/check\.py" --agent "\$AGENT" --repeat 3/);
});

test("it says no to what can't work", (t) => {
  const dir = repo(t), no = (args, why) => { const r = omdb(["weekly", ...args], dir); assert.equal(r.status, 2, r.stdout); assert.match(r.stderr, why); assert.ok(!existsSync(join(dir, ".github"))); };
  no([], /needs the command that runs your agent/);
  no(["--agent", "demo", "--yes"], /green every time/);
  no(["--agent", "claude-code", "--yes"], /there's a file to copy/);
  no(["--agent", "x", "--key", "sk-123-abc", "--yes"], /Never the key itself/);
  no(["--agent", "x", "nowhere", "--yes"], /nowhere doesn't have the files/);
  no(["--agent", "x", "--url", "y"], /doesn't take --url/);
  rmSync(join(dir, ".git"), { recursive: true });
  // Only where no folder above is a repo either.
  if (!existsSync(join(tmpdir(), ".git"))) no(["--agent", "x", "--yes"], /isn't in a git repo/);
});

test("it guesses what to install from the files that are there", (t) => {
  assert.equal(installStep(repo(t)), undefined);
  for (const [f, run] of [["requirements.txt", /^pip install -r/], ["pyproject.toml", /^pip install \.$/], ["package-lock.json", /^npm ci$/], ["package.json", /^npm install$/]]) assert.match(installStep(repo(t, { [f]: "" })), run);
});
