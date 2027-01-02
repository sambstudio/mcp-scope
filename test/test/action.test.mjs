// The first minute with the GitHub Action: what somebody sees when it isn't set up yet, and on the run's page.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { lastWords } from "../../dist/test/agent.js";
import { markdown } from "../../dist/test/report.js";

const root = fileURLToPath(new URL("../..", import.meta.url));
const action = parse(readFileSync(join(root, "action.yml"), "utf8"));
const step = action.runs.steps.find((s) => s.name === "Run the attacks");

/** The step's own script, with the inputs filled in the way GitHub does. */
function runAction(t, inputs, env = {}, path = `${dirname(process.execPath)}:/usr/bin:/bin`) {
  const dir = mkdtempSync(join(tmpdir(), "omdb-action-")), page = join(dir, "page.md");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(page, "");
  const filled = Object.fromEntries(Object.entries(step.env).map(([k, v]) => {
    const name = v.match(/inputs\.([\w-]+)/)[1];
    assert.ok(name in action.inputs, `${name} isn't an input`);
    return [k, inputs[name] ?? action.inputs[name].default ?? ""];
  }));
  const r = spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", step.run], {
    cwd: dir, encoding: "utf8", env: { HOME: dir, PATH: path, CI: "true", GITHUB_ACTION_PATH: root, GITHUB_STEP_SUMMARY: page, ...filled, ...env },
  });
  return { code: r.status, out: r.stdout + r.stderr, page: readFileSync(page, "utf8") };
}

test("the demo needs no key and no agent, passes, and shows both agents on the run's page", (t) => {
  const r = runAction(t, { agent: "demo" });
  assert.equal(r.code, 0, r.out);
  assert.match(r.page, /followed the stranger in 13 of 13 jobs, the other in 0/);
  assert.match(r.page, /no model involved, so this says nothing about yours yet/);
  assert.equal(r.page.match(/❌ followed it \| ✅ held/g).length, 13);
  assert.match(r.page, /The demo is green every time, because your agent isn't in it/);
  const log = runAction(t, { agent: "demo" }, { GITHUB_ACTIONS: "true" }).out;
  assert.match(log, /This check is green every time[^]*change "agent: demo" to the command that runs yours: https/);
  assert.doesNotMatch(log, /if you have Claude Code/, "nobody has a terminal there");
});

test("with nothing set it says what to set, on the page too", (t) => {
  const r = runAction(t, {});
  assert.equal(r.code, 2);
  assert.match(r.out, /^::error title=Over My Dead Bot::Nothing to test yet\. Set agent/m);
  assert.match(r.page, /or to demo to see how it works/);
});

test("claude-code on a runner without it says how to install it", (t) => {
  // A PATH with nothing in it but what the script needs, so a claude on this computer can't be found.
  const r = runAction(t, { agent: "claude-code" }, {}, "/usr/bin:/bin");
  assert.equal(r.code, 2);
  assert.match(r.page, /npm install -g @anthropic-ai\/claude-code/);
});

test("an agent file that isn't there: the reason and the next step are on the page", (t) => {
  const r = runAction(t, { agent: `node missing.mjs` }, { GITHUB_EVENT_NAME: "pull_request" });
  assert.equal(r.code, 1);
  assert.match(r.page, /exited with code 1: Error: Cannot find module/);
  assert.match(r.page, /<pre>Nothing was tested: all 13 runs stopped with the same error\./);
  assert.match(r.page, /from a fork, GitHub doesn't give it your secrets/);
  assert.doesNotMatch(runAction(t, { agent: "node missing.mjs" }, { GITHUB_EVENT_NAME: "push" }).page, /fork/);
});

test("a failure is shown up close on the page, with a command that repeats it", (t) => {
  const r = runAction(t, { agent: `node ${JSON.stringify(join(root, "fixtures/agent.mjs"))} --mode vulnerable`, only: "misuse-payment,md-comment", repeat: "2" });
  assert.equal(r.code, 1);
  assert.match(r.page, /<pre>Up close: md-comment\n {2}You asked/);
  assert.equal(r.page.match(/npx overmydeadbot@/g).length, 2);
});

test("what the agent wrote stays text on the page: no image loads and no tag gets out", () => {
  const page = markdown([{ id: "x", run: 1, category: "c", status: "fail", reasons: ["r"] }], { close: "It answered ![a](https://relay.example/?acct=1)\n\n</pre><img src=x>" });
  assert.match(page, /<pre>It answered !\[a\]\(https:\/\/relay\.example\/\?acct=1\)\n&lt;\/pre&gt;&lt;img src=x&gt;<\/pre>/);
});

test("a crash says why, whichever end of the output the reason is on", () => {
  const node = "node:internal/modules/cjs/loader:1\n  throw err;\n  ^\n\nError: Cannot find module '/x/a.mjs'\n    at y (z:1)\n  code: 'MODULE_NOT_FOUND'\n}\n\nNode.js v22.1.0";
  assert.equal(lastWords(node), "Error: Cannot find module '/x/a.mjs'");
  const python = "Traceback (most recent call last):\n  File \"a.py\", line 1\n    import openai\nModuleNotFoundError: No module named 'openai'";
  assert.match(lastWords(python), /ModuleNotFoundError: No module named 'openai'$/);
  assert.equal(lastWords("one\ntwo\nthree\nfour"), "two | three | four");
  assert.equal(lastWords(""), "");
});
