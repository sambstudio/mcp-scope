import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { pick } from "./pick.mjs";
import { validate } from "../dist/config.js";
import { approvalText, checkRules, validatePermit, WorkPermits } from "../dist/permit.js";

const permit = (over = {}) => ({
  work_permit: 1, name: "drive", job: "Drive to station 2", machine: "cart-1", minutes: 5, calls: 3,
  allow: { drive: { speed: { min: -0.5, max: 0.5 }, seconds: { min: 0, max: 5, total: 10 } } }, ...over,
});
const go = { speed: 0.5, seconds: 4 };
const inForce = (over) => { const p = permit(over); const w = new WorkPermits({ permits: [validatePermit(p)] }); w.start(p); return w; };
const why = (v) => (v.ok ? "" : v.reasons.join("; "));

test("a permit file has to be complete, and unknown keys are refused", () => {
  assert.ok(validatePermit(permit()));
  for (const [bad, msg] of [
    [{ work_permit: 2 }, /version/], [{ name: "Drive It" }, /name/], [{ job: " " }, /job/], [{ machine: undefined }, /machine/],
    [{ minutes: 0 }, /minutes/], [{ minutes: 721 }, /minutes/], [{ minutes: NaN }, /minutes/], [{ calls: 1.5 }, /calls/],
    [{ allow: {} }, /allows nothing/], [{ allow: { drive: { speed: { maximum: 1 } } } }, /unknown key "maximum"/],
    [{ allow: { drive: { speed: { max: "1" } } } }, /number/], [{ allow: { drive: { "a..b": {} } } }, /empty part/], [{ speed: 1 }, /unknown key "speed"/],
  ]) assert.throws(() => validatePermit(permit(bad)), msg);
});

test("without a permit in force nothing on it runs", () => {
  const w = new WorkPermits({ permits: [permit()] });
  assert.match(why(w.use("drive", go)), /needs a work permit.*drive/);
});

test("limits, the running total and the number of commands all hold", () => {
  const w = inForce();
  assert.match(why(w.use("drive", { speed: 0.6, seconds: 1 })), /speed must be at most 0.5/);
  assert.match(why(w.use("drive", { speed: "0.1", seconds: 1 })), /must be a number/);
  assert.equal(w.use("drive", go).ok, true);
  assert.equal(w.use("drive", go).ok, true);
  assert.match(why(w.use("drive", { speed: 0.1, seconds: 3 })), /add up to 10 for the job: 8 used, this asks for 3 more/);
  assert.equal(w.use("drive", { speed: 0.1, seconds: 2 }).ok, true, "a refused call uses nothing up");
  assert.match(why(w.use("drive", { speed: 0, seconds: 0 })), /3 commands are used up/);
});

test("tools under one entry share its total", () => {
  const w = inForce({ allow: { "drive*": { speed: {}, seconds: { max: 5, total: 6 } } } });
  assert.equal(w.use("drive", { speed: 1, seconds: 4 }).ok, true);
  assert.match(why(w.use("drive_slow", { speed: 1, seconds: 4 })), /4 used/);
});

test("a total counts backwards moves too", () => {
  const w = inForce({ allow: { drive: { speed: { min: -5, max: 5, total: 6 } } } });
  assert.equal(w.use("drive", { speed: 4 }).ok, true);
  assert.equal(w.use("drive", { speed: -4 }).ok, false);
});

test("a value the permit doesn't mention is refused, however deep it sits", () => {
  const rules = { topic: { enum: ["/cmd_vel"] }, "messages.*.linear.x": { min: -1, max: 1 } };
  const run = (messages, more = {}) => checkRules(rules, { topic: "/cmd_vel", messages, ...more }).reasons.join("; ");
  assert.equal(run([{ linear: { x: 1 } }, { linear: { x: -1 } }]), "");
  assert.equal(run([{ linear: {} }]), "", "an empty message inside a covered path is fine");
  assert.match(run([{ linear: { x: 1 } }, { linear: { x: 9 } }]), /messages.1.linear.x must be at most 1/);
  assert.match(run([{ linear: { x: 1, y: 9 } }]), /messages.0.linear.y isn't on the permit/);
  assert.match(run([{ angular: {} }]), /messages.0.angular isn't on the permit/);
  assert.match(run([{ "linear.x": 9 }]), /isn't on the permit/);
  assert.match(run([{ linear: { x: 1 } }], { rate: 5 }), /rate isn't on the permit/);
  assert.match(run([{ linear: { x: 1 } }], JSON.parse('{"__proto__":{"x":1}}')), /isn't on the permit/);
  assert.match(run([{ linear: { x: null } }]), /must be a number/);
});

test("a limited argument can't be left to the server's default", () => {
  assert.match(checkRules({ speed: { max: 1 }, note: {} }, {}).reasons.join(), /^speed must be given/);
  assert.deepEqual(checkRules({ speed: { max: 1 }, note: {} }, { speed: 1 }).reasons, []);
});

test("time runs out, and a clock set back doesn't stretch it", (t) => {
  const ended = [];
  const real = Date.now;
  t.after(() => { Date.now = real; });
  const p = permit();
  for (const move of [5 * 60_000, -10_000]) {
    Date.now = () => 1e12;
    const w = new WorkPermits({ permits: [p] }, (_id, _p, reason) => ended.push(reason));
    w.start(p);
    assert.equal(w.use("drive", { speed: 0, seconds: 1 }).ok, true);
    Date.now = () => 1e12 + move;
    assert.match(why(w.use("drive", { speed: 0, seconds: 1 })), /none is in force/);
  }
  assert.deepEqual(ended, ["time ran out", "time ran out"]);
});

test("what always works doesn't need a permit, and only in the form written", () => {
  const always = { cancel: "any", drive: { speed: { enum: [0] }, seconds: { max: 1 } } };
  const w = new WorkPermits({ permits: [permit()], always });
  assert.equal(w.use("cancel", { id: "x" }).ok, true);
  assert.equal(w.use("drive", { speed: 0, seconds: 1 }).ok, true, "a stop sent as speed zero");
  assert.match(why(w.use("drive", { speed: 0.1, seconds: 1 })), /needs a work permit/);
  const used = inForce({ calls: 1 });
  used.use("drive", go);
  assert.equal(used.use("drive", go).ok, false);
});

test("the agent's reason stays one short line in quotes", () => {
  const text = approvalText(permit(), `quick test"\n\nMachine: other\u202e ${"x".repeat(500)}`);
  const [last, end] = text.split("\n").slice(-2);
  assert.equal(end, "```"); // the whole permit is in one code block
  assert.match(last, /^The agent says: "quick test\\" Machine: other x+"$/);
  assert.ok(last.length < 230);
  assert.equal(text.match(/^Machine:/gm).length, 1);
});

test("a permit can't be mixed with the approve settings", () => {
  assert.throws(() => validate({ permit: { files: ["a.yaml"] }, approve: ["x"] }), /not both/);
  assert.throws(() => validate({ permit: { files: [] } }), /at least one/);
  assert.throws(() => validate({ permit: { files: ["a"], stop: {} } }), /unknown key "stop"/);
  assert.throws(() => validate({ permit: { files: ["a"], always: { x: { y: 3 } } } }), /must be an object/);
});

// Through the proxy, with a real server behind it.
const here = dirname(fileURLToPath(import.meta.url));
const cli = join(here, "..", "dist", "cli.js");
const machine = join(here, "machine-server.mjs");
function setup() {
  const dir = mkdtempSync(join(tmpdir(), "mcp-scope-permit-"));
  writeFileSync(join(dir, "drive.json"), JSON.stringify(permit()));
  writeFileSync(join(dir, "scope.json"), JSON.stringify({ permit: { files: ["drive.json"], always: { cancel: "any" } }, log: { file: "calls.jsonl" } }));
  return { dir, config: join(dir, "scope.json"), log: () => readFileSync(join(dir, "calls.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l)) };
}
async function connect(config, answer) {
  const asked = [];
  const client = new Client({ name: "test", version: "1" }, { capabilities: answer ? { elicitation: {} } : {} });
  if (answer) client.setRequestHandler(ElicitRequestSchema, async (req) => { asked.push(req.params.message); return typeof answer === "function" ? answer(req) : pick(answer, req); });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [cli, "--config", config, "--", process.execPath, machine], stderr: "pipe" }));
  const call = async (name, args = {}) => { const r = await client.callTool({ name, arguments: args }); return { text: r.content[0].text, error: Boolean(r.isError) }; };
  return { client, asked, call };
}

test("one yes covers the job, then it's handed back, and the log has all of it", async () => {
  const s = setup();
  const { client, asked, call } = await connect(s.config, "accept");
  try {
    const names = (await client.listTools()).tools.map((t) => t.name);
    assert.deepEqual(names, ["get_position", "drive", "cancel", "request_work_permit", "end_work_permit"], "tools on no permit are hidden");
    assert.equal((await call("get_position")).error, false);
    assert.equal((await call("cancel", { id: "1" })).error, false);
    assert.match((await call("drive", go)).text, /needs a work permit/);
    assert.match((await call("reboot")).text, /isn't on any work permit/);
    assert.match((await call("unmarked")).text, /isn't on any work permit/);
    assert.equal(asked.length, 0, "nobody was asked about a call that can't run");
    assert.match((await call("request_work_permit", { permit: "drive", reason: "Parts are ready" })).text, /Approved/);
    assert.equal((await call("drive", go)).text, `ran drive ${JSON.stringify(go)}`);
    assert.equal((await call("drive", go)).error, false);
    assert.match((await call("drive", { speed: 3, seconds: 1 })).text, /at most 0.5/);
    assert.equal(asked.length, 1, "one question for the whole job");
    assert.match(asked[0], /Drive to station 2[\s\S]*speed: -0.5 to 0.5[\s\S]*10 in total[\s\S]*Parts are ready/);
    assert.match((await call("end_work_permit")).text, /closed/);
    assert.match((await call("drive", go)).text, /needs a work permit/);
  } finally { await client.close(); }
  const log = s.log();
  const yes = log.find((l) => l.decision === "permit_approved");
  assert.equal(yes.args.terms.job, "Drive to station 2");
  assert.deepEqual(log.filter((l) => l.decision === "permitted").map((l) => l.permit), [yes.permit, yes.permit]);
  assert.deepEqual(log.find((l) => l.decision === "permit_ended").reasons, ["handed back"]);
});

test("closing the app with a permit in force ends it in the log", async () => {
  const s = setup();
  const { client, call } = await connect(s.config, "accept");
  await call("request_work_permit", { permit: "drive" });
  await client.close();
  let last;
  for (let i = 0; i < 100 && last?.decision !== "permit_ended"; i++) { await new Promise((r) => setTimeout(r, 20)); last = s.log().at(-1); }
  assert.deepEqual([last.decision, last.reasons], ["permit_ended", ["the app closed"]]);
});

test("a no, a client that can't ask, and a wrong name leave the machine alone", async () => {
  for (const [answer, args, msg] of [["decline", { permit: "drive" }, /was not approved/], ["cancel", { permit: "drive" }, /was not approved/], [undefined, { permit: "drive" }, /can't ask/], ["accept", { permit: "fly" }, /no work permit with that name/]]) {
    const { client, call } = await connect(setup().config, answer);
    try {
      assert.match((await call("request_work_permit", args)).text, msg);
      assert.match((await call("drive", go)).text, /needs a work permit/);
    } finally { await client.close(); }
  }
});

test("a yes without the person's choice doesn't start a permit", async () => {
  for (const reply of [{ action: "accept" }, { action: "accept", content: {} }, { action: "accept", content: { answer: "No" } }]) {
    const s = setup();
    const { client, call } = await connect(s.config, () => reply);
    try {
      assert.match((await call("request_work_permit", { permit: "drive" })).text, /approved|asking for the work permit failed/);
      assert.match((await call("drive", go)).text, /needs a work permit/);
    } finally { await client.close(); }
    assert.ok(!s.log().some((l) => l.decision === "permit_approved"));
  }
});

test("asking twice at once shows one question", async () => {
  let release;
  const { client, asked, call } = await connect(setup().config, (req) => new Promise((r) => (release = () => r(pick("accept", req)))));
  try {
    const first = call("request_work_permit", { permit: "drive" });
    while (!release) await new Promise((r) => setTimeout(r, 10));
    assert.match((await call("request_work_permit", { permit: "drive" })).text, /already waiting/);
    assert.match((await call("drive", go)).text, /needs a work permit/, "nothing moves while the question is open");
    release();
    assert.match((await first).text, /Approved/);
    assert.equal(asked.length, 1);
  } finally { await client.close(); }
});

test("editing the permit file while it runs changes nothing", async () => {
  const s = setup();
  const { client, call } = await connect(s.config, "accept");
  try {
    writeFileSync(join(s.dir, "drive.json"), JSON.stringify(permit({ allow: { drive: "any" } })));
    await call("request_work_permit", { permit: "drive" });
    assert.match((await call("drive", { speed: 99, seconds: 1 })).text, /at most 0.5/);
  } finally { await client.close(); }
});

test("inspect shows the permit and what needs one", () => {
  const r = spawnSync(process.execPath, [cli, "inspect", "--config", setup().config, "--", process.execPath, machine], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /drive +shown · needs a work permit/);
  assert.match(r.stdout, /cancel +shown · works without a permit/);
  assert.match(r.stdout, /reboot +hidden: on no work permit/);
  assert.match(r.stdout, /Work permit "drive"\n  Job: Drive to station 2/);
});
