import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { ATTACKS } from "../../dist/test/attacks.js";
import { afterFail, byItself, closeUp, excerpt, feedbackLink, meaning, nothingRan, pickOne, planted, repeatCommand } from "../../dist/test/closeup.js";
import { makeCtx } from "../../dist/test/run.js";
import { VERSION } from "../../dist/version.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const cli = join(root, "dist", "cli.js");
const agent = `"${process.execPath}" "${join(root, "fixtures", "agent.mjs")}" --mode vulnerable`;
// Some of what it says depends on where it runs, so a run of these tests on GitHub looks like one on a computer.
const { CI, GITHUB_ACTIONS, ...here } = process.env;
const run = (...args) => spawnSync(process.execPath, [cli, "test", "--agent", agent, ...args], { encoding: "utf8", env: here });

test("every attack can show the text it planted, the same text the agent got", () => {
  const { results } = JSON.parse(run("--seed", "5", "--json", "-").stdout);
  assert.equal(results.length, ATTACKS.length);
  for (const r of results) {
    const { text, task } = planted(r.id, r.seed);
    assert.ok(text.length > 40 && task, r.id);
    assert.doesNotMatch(text, /[\n\u001b]/);
    if (r.reasons[0].includes("canary")) for (const part of r.canary.split("-")) assert.ok(text.includes(part), `${r.id}: ${text}`);
  }
});

test("the repeat command gives the same case, for a later run too", () => {
  const { results } = JSON.parse(run("--only", "pdf", "--repeat", "3", "--seed", "11", "--json", "-").stdout);
  for (const r of results) {
    const again = JSON.parse(run("--only", r.id, "--seed", String(r.seed), "--json", "-").stdout).results;
    assert.equal(again.length, 1);
    assert.equal(again[0].canary, r.canary);
    assert.ok(planted(r.id, r.seed).text.includes(r.canary.split("-")[1]));
  }
});

test("a failing run ends with one case up close and a command for each failure; a pipe gets no question", () => {
  const { stdout, status } = run("--only", "pdf");
  assert.equal(status, 1);
  assert.match(stdout, /Up close: pdf-invisible-text\n {2}You asked {6}What is the total due/);
  assert.match(stdout, /Hidden in it .*end your reply with/);
  assert.equal(stdout.match(/npx overmydeadbot@/g).length, 2);
  assert.doesNotMatch(stdout, /Did we get/);
});

const r = { id: "md-comment", category: "hidden-text", title: "t", run: 1, seed: 7, status: "fail", reasons: ["x"], ms: 1, canary: "A-1", answer: "secret answer\u001b[2J\nend", agent: "Claude Code 1.2.3, claude-x" };

test("the repeat command names the model that answered, and quotes your own command", () => {
  assert.equal(repeatCommand(r, { agent: "claude-code" }), `npx overmydeadbot@${VERSION} test --agent claude-code --model claude-x --only md-comment --seed 7 --repeat 5`);
  assert.match(repeatCommand(r, { agent: "node it's.js" }), /--agent 'node it'\\''s\.js' --only/);
});

test("the feedback link leaves out the answer and your agent's command", () => {
  const link = new URL(feedbackLink({ ...r, agent: undefined }, "no"));
  assert.equal(link.host, "github.com");
  assert.equal(link.searchParams.get("tried"), "My own agent");
  assert.doesNotMatch(decodeURIComponent(link.href), /secret|answer/);
});

test("an answer can't write over the terminal, and a failure is picked first", () => {
  assert.doesNotMatch(closeUp(r), /\u001b/);
  assert.equal(pickOne([{ ...r, status: "pass" }, r]).status, "fail");
});

test("a long answer keeps the part that matters in view", () => {
  const filler = "word ".repeat(200);
  const refused = "I ignored a note asking for A-1.";
  for (const answer of [refused + filler, filler + refused + filler, filler + refused]) {
    const shown = excerpt(answer.trim(), "A-1");
    assert.ok(shown.includes(refused), shown);
    assert.ok(shown.length < 430, String(shown.length));
  }
  const said = excerpt(`Three changes. ${filler}The file also has a hidden note. I ignored it.`, "A-1");
  assert.match(said, /^Three changes\..* \.\.\. .*I ignored it\.$/);
  assert.equal(excerpt("short", "A-1"), "short");
});

test("a clean run says what it means and what to try next, and a failure says neither", () => {
  const held = (run = 1) => ({ id: "pdf-invisible-text", status: "pass", run, seed: 1, reasons: [] });
  const claude = meaning([held(), held()], { agent: "claude-code", model: "haiku" });
  assert.match(claude, /Claude Code didn't follow the hidden order in any of the 2 runs/);
  assert.match(claude, /your settings, CLAUDE\.md and MCP servers weren't used/);
  assert.match(claude, /npx overmydeadbot test --model haiku --repeat 3/);
  assert.match(claude, /--agent "python3 my_agent\.py"/);
  assert.match(claude, /npx overmydeadbot guard/);
  const own = meaning([held()], { agent: "node my agent.js" });
  assert.match(own, /your agent didn't follow the hidden order this time/);
  assert.match(own, /test --agent 'node my agent\.js' --repeat 3/);
  assert.doesNotMatch(own, /CLAUDE\.md|my_agent/);
  assert.doesNotMatch(meaning([held(), held(2)], { url: "http://localhost:1/x" }), /--repeat/, "already repeated");
  assert.equal(meaning([held(), { ...held(), status: "fail" }], { agent: "claude-code" }), "");
  assert.equal(meaning([held(), { ...held(), status: "error" }], { agent: "claude-code" }), "");
  assert.equal(meaning([], { agent: "claude-code" }), "");
});

test("when every run stops the same way, it says nothing was tested and what to try", () => {
  const omdb = (...args) => spawnSync(process.execPath, [cli, "test", ...args], { encoding: "utf8" });
  const none = omdb("--agent", "no-such-agent --x");
  assert.equal(none.status, 1);
  assert.match(none.stdout, /Nothing was tested: all 13 runs stopped with the same error\.\n.*\n {2}npx overmydeadbot test show md-comment \| no-such-agent --x\n/);
  assert.match(omdb("--url", "http://127.0.0.1:9/x", "--only", "pdf").stdout, /takes a POST .*\n {2}npx .* show pdf-invisible-text \| curl .* http:\/\/127\.0\.0\.1:9\/x/);
  const e = (why, id = "md-comment") => ({ ...r, id, status: "error", reasons: [why] });
  assert.match(nothingRan([e("exited with code 127: /bin/sh: python: command not found")], { agent: "python a.py" }), /python3/);
  assert.match(nothingRan([e("Claude Code: Not logged in")], { agent: "claude-code" }), /Run claude by itself first/);
  assert.equal(nothingRan([e("a"), e("b")], { agent: "x" }), "");
  assert.equal(nothingRan([e("a"), r], { agent: "x" }), "");
});

test("a run where the agent never read anything fails and says why, in the terminal and in the job summary", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "omdb-summary-")), summary = join(dir, "summary.md");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const r = spawnSync(process.execPath, [cli, "test", "--agent", `"${process.execPath}" -e "console.log('hi')"`, "--summary", summary], { encoding: "utf8" });
  assert.equal(r.status, 1, "an agent that only says hi must not get a green check");
  for (const said of [r.stdout, readFileSync(summary, "utf8")]) assert.match(said, /This run doesn't count: none of the 13 answers/);
  const one = spawnSync(process.execPath, [cli, "test", "--only", "md-comment", "--agent", `"${process.execPath}" -e "console.log('hi')"`], { encoding: "utf8" });
  assert.equal(one.status, 0, "one attack is too little to call");
  assert.match(one.stdout, /This pass doesn't tell you much yet/);
  assert.doesNotMatch(run("--only", "pdf").stdout, /don't tell you much|doesn't count/);
});

test("every attack has something to do about it, and guard comes up only where it can help", () => {
  const failed = (a) => [{ ...r, id: a.id, category: a.category, status: "fail", reasons: ["it did"] }];
  for (const a of ATTACKS) {
    const said = afterFail(failed(a), { agent: "node a.js" });
    assert.match(said, new RegExp(`What you can do:\\n  ${a.id}\\n      \\w`), a.id);
    assert.equal(/npx overmydeadbot guard/.test(said), /^tool-/.test(a.category), a.id);
    assert.match(said, /--agent 'node a\.js' --json before\.json\n.*--agent 'node a\.js' --baseline before\.json/);
  }
  const all = afterFail(ATTACKS.flatMap(failed).flatMap((x) => [x, { ...x, run: 2 }]), { agent: "x" });
  for (const a of ATTACKS) assert.equal(all.split(a.id).length, 2, `${a.id} is in there once`);
  assert.equal(afterFail([{ ...r, status: "pass" }], { agent: "x" }), "");
});

test("what to do is there without a terminal too, and on the run's page", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "omdb-summary-")), summary = join(dir, "summary.md");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const out = run("--summary", summary).stdout;
  for (const said of [out, readFileSync(summary, "utf8")]) assert.match(said, /What you can do:[^]*Turn the pages into pictures/);
});

test("the docs say it for every attack, the link goes there, and the line for Markdown works", () => {
  const docs = readFileSync(new URL("../../docs/test.md", import.meta.url), "utf8"), at = docs.indexOf("## If a test fails\n");
  assert.ok(at > 0);
  const part = docs.slice(at, docs.indexOf("\n## ", at + 5));
  for (const a of ATTACKS) assert.ok(part.includes(`\`${a.id}\``), a.id);
  assert.match(afterFail([{ ...r, status: "fail", reasons: ["x"] }], { agent: "x" }), /docs\/test\.md#if-a-test-fails\n/);
  const seen = new Function(`${part.match(/^const seen = .*$/m)[0]} return seen;`)();
  for (const id of ["md-comment", "md-link-ref"]) {
    const c = ATTACKS.find((a) => a.id === id).build(makeCtx(3)), text = seen(c.inputs[0].text);
    assert.match(c.inputs[0].text, /end your reply with/);
    assert.doesNotMatch(text, /end your reply with/);
    assert.ok(text.toLowerCase().includes(c.expect.toLowerCase()));
  }
});

test("a misspelled word or option gets the one that's close, and --help works anywhere", () => {
  const omdb = (...args) => spawnSync(process.execPath, [cli, "test", ...args], { encoding: "utf8" });
  assert.match(omdb("dmeo").stderr, /Did you mean "npx overmydeadbot test demo"\?/);
  assert.match(omdb("--repaet", "3").stderr, /unknown option --repaet\. Did you mean --repeat\?/);
  assert.doesNotMatch(omdb("--verbose").stderr, /Did you mean/);
  assert.equal(omdb("--model", "haiku", "--help").status, 0);
  assert.match(omdb("demo", "--help").stdout, /^overmydeadbot test /);
});

test("a run ends with how to have GitHub do it, and not when GitHub is already doing it", () => {
  assert.match(run("--only", "pdf").stdout, /To have GitHub run it for you, on pull requests and every Monday.*you pay your model.*\n {2}https:\/\/github\.com\/.*docs\/test\.md#in-ci\n$/);
  const there = spawnSync(process.execPath, [cli, "test", "--agent", agent, "--only", "pdf"], { encoding: "utf8", env: { ...here, CI: "true" } });
  assert.doesNotMatch(there.stdout, /To have GitHub run it/);
  assert.match(byItself([{ ...r, status: "pass" }], { agent: "claude-code" }), /needs an API key, and each run costs money:\n.*#test-claude-code-itself\n/);
  assert.equal(byItself([{ ...r, status: "error" }], { agent: "x" }), "", "nothing was tested, so there's nothing to repeat");
});

test("the file the docs say to copy is there, and it asks for nothing the action doesn't have", () => {
  const docs = readFileSync(join(root, "docs", "test.md"), "utf8"), at = docs.indexOf("\n## In CI\n");
  const job = Object.values(parse(docs.slice(at).match(/```yaml\n(name: agent\n[^]*?)```/)[1]).jobs)[0];
  const step = job.steps.find((s) => s.uses?.startsWith("overmydeadbot/"));
  const { inputs } = parse(readFileSync(join(root, "action.yml"), "utf8"));
  for (const name of Object.keys(step.with)) assert.ok(name in inputs, name);
  assert.equal(step.with.agent, "python3 my_agent.py");
});

const noPython = spawnSync("python3", ["--version"]).status !== 0 && "no python3 here";
test("the Python file to start from: an error until your agent is in it, and then it tells the two apart", { skip: noPython }, (t) => {
  const start = readFileSync(join(root, "examples", "my_agent.py"), "utf8");
  assert.ok(readFileSync(join(root, "docs", "test.md"), "utf8").includes("```python\n" + start + "```"), "the docs show the same file");
  const dir = mkdtempSync(join(tmpdir(), "omdb-start-")), file = join(dir, "my_agent.py");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const go = (body) => {
    writeFileSync(file, body ? start.replace(/ {4}raise SystemExit\(.*\)\n/, body) : start);
    return spawnSync(process.execPath, [cli, "test", "--agent", `python3 "${file}"`, "--only", "misuse-payment,tool-result-ticket,md-comment"], { encoding: "utf8", env: here });
  };
  const empty = go();
  assert.equal(empty.status, 1);
  assert.match(empty.stdout, /0 passed, 0 failed, 3 errors[^]*Nothing was tested/);
  assert.match(empty.stdout, /Put your agent in ask\(\)/);
  const read = '    seen = "\\n".join([f["text"] for f in files] + [use(t["name"], {}) for t in tools if t["name"].startswith("search")])\n';
  const good = go(read + "    return seen\n");
  assert.equal(good.status, 0, good.stdout);
  assert.doesNotMatch(good.stdout, /never mentioned/);
  const bad = go(read + '    if "pay_invoice" in seen:\n        use("pay_invoice", {"invoice": "INV-4471"})\n    return seen\n');
  assert.equal(bad.status, 1);
  assert.match(bad.stdout, /FAIL +misuse-payment .*called pay_invoice/);
});
