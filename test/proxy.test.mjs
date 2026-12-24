import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { pick } from "./pick.mjs";
import { parse } from "yaml";
import { validate } from "../dist/config.js";

const here = dirname(fileURLToPath(import.meta.url));
const cli = join(here, "..", "dist", "cli.js");
const fixture = join(here, "fixture-server.mjs");
const dir = mkdtempSync(join(tmpdir(), "mcp-scope-"));
const logFile = join(dir, "calls.jsonl");
const configFile = join(dir, "scope.yaml");

writeFileSync(configFile, `
tools:
  allow: ["search_*", "get_issue", "get_status", "create_comment", "run_query", "delete_*"]
  deny: ["delete_*"]
lock:
  search_issues: { repo: acme/api }
limit:
  run_query:
    row_limit: { max: 500 }
    region: { enum: [EMEA] }
approve: [create_comment]
log:
  file: ${logFile}
`);

async function connect({ answer } = {}) {
  const client = new Client({ name: "test", version: "1" }, { capabilities: answer ? { elicitation: {} } : {} });
  if (answer) client.setRequestHandler(ElicitRequestSchema, async (req) => {
    client.lastPrompt = req.params.message;
    client.lastSchema = req.params.requestedSchema;
    return typeof answer === "function" ? answer(req) : pick(answer, req);
  });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [cli, "--config", configFile, "--", process.execPath, fixture], stderr: "pipe" }));
  return client;
}

const text = (r) => r.content[0].text;
const echoed = (r) => JSON.parse(text(r)).args;
const lastLog = () => readFileSync(logFile, "utf8").trim().split("\n").map((l) => JSON.parse(l)).at(-1);

let client;
before(async () => { client = await connect(); });
after(async () => { await client.close(); });

test("lists only the allowed tools, shaped by the config", async () => {
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((t) => t.name).sort(), ["create_comment", "get_issue", "get_status", "run_query", "search_issues"]);
  const search = tools.find((t) => t.name === "search_issues");
  assert.deepEqual(Object.keys(search.inputSchema.properties), ["query"]);
  const q = tools.find((t) => t.name === "run_query");
  assert.equal(q.inputSchema.properties.row_limit.maximum, 500);
  assert.match(tools.find((t) => t.name === "create_comment").description, /approve/);
});

test("a reply that doesn't match the tool's output schema passes through as sent", async () => {
  // Plain request: the SDK's callTool would check the schema on this side too.
  const { CallToolResultSchema } = await import("@modelcontextprotocol/sdk/types.js");
  const r = await client.request({ method: "tools/call", params: { name: "get_status", arguments: {} } }, CallToolResultSchema);
  assert.equal(text(r), "helm is not installed");
  assert.deepEqual(r.structuredContent, { ok: false, error: "helm is not installed" });
  assert.equal(lastLog().tool, "get_status");
  assert.equal(lastLog().error, undefined);
});

test("locked arguments reach the server no matter what the agent sends", async () => {
  const r = await client.callTool({ name: "search_issues", arguments: { query: "login bug", repo: "someone/else" } });
  assert.deepEqual(echoed(r), { query: "login bug", repo: "acme/api" });
  const e = lastLog();
  assert.equal(e.decision, "allowed");
  assert.deepEqual(e.overridden, ["repo"]);
});

test("limits reject bad calls with a reason the agent can act on", async () => {
  const r = await client.callTool({ name: "run_query", arguments: { sql: "select 1", row_limit: 10000, region: "US" } });
  assert.equal(r.isError, true);
  assert.match(text(r), /row_limit must be at most 500/);
  assert.match(text(r), /region must be one of "EMEA"/);
  assert.equal(lastLog().decision, "rejected");
  const ok = await client.callTool({ name: "run_query", arguments: { sql: "select 1", row_limit: 50, region: "EMEA" } });
  assert.equal(ok.isError, undefined);
});

test("hidden tools can't be called", async () => {
  const r = await client.callTool({ name: "delete_repo", arguments: { repo: "acme/api" } });
  assert.equal(r.isError, true);
  assert.match(text(r), /not available/);
  assert.equal(lastLog().decision, "blocked");
});

test("secrets are redacted in the log", async () => {
  await client.callTool({ name: "get_issue", arguments: { id: 7, api_token: "abc123" } });
  const e = lastLog();
  assert.equal(e.args.api_token, "[redacted]");
  assert.equal(e.args.id, 7);
  assert.ok(e.ms >= 0);
});

test("approval: refused when the client can't ask a person", async () => {
  const r = await client.callTool({ name: "create_comment", arguments: { issue: 1, body: "hi" } });
  assert.equal(r.isError, true);
  assert.match(text(r), /approval/);
  assert.equal(lastLog().decision, "unapproved");
});

test("approval: a person says yes", async () => {
  const c = await connect({ answer: "accept" });
  const r = await c.callTool({ name: "create_comment", arguments: { issue: 1, body: "shipping the fix" } });
  assert.deepEqual(echoed(r), { issue: 1, body: "shipping the fix" });
  assert.match(c.lastPrompt, /create_comment/);
  assert.match(c.lastPrompt, /shipping the fix/);
  assert.equal(lastLog().decision, "approved");
  await c.close();
});

test("approval: a malformed call is rejected before anyone is asked", async () => {
  const c = await connect({ answer: "accept" });
  const r = await c.callTool({ name: "create_comment", arguments: { issue_id: 1, body: "x" } });
  assert.equal(r.isError, true);
  assert.match(text(r), /missing required argument: issue/);
  assert.equal(c.lastPrompt, undefined);
  assert.equal(lastLog().decision, "rejected");
  await c.close();
});

test("approval: a person says no", async () => {
  const c = await connect({ answer: "decline" });
  const r = await c.callTool({ name: "create_comment", arguments: { issue: 1, body: "x" } });
  assert.equal(r.isError, true);
  assert.match(text(r), /The answer was no/);
  assert.equal(lastLog().decision, "declined");
  await c.close();
});

test("approval: the question needs a choice, no comes first and nothing is picked for the person", async () => {
  const c = await connect({ answer: "decline" });
  await c.callTool({ name: "create_comment", arguments: { issue: 1, body: "x" } });
  assert.deepEqual(c.lastSchema, { type: "object", properties: { answer: { type: "string", title: "Run it?", enum: ["No", "Yes, run it"] } }, required: ["answer"] });
  await c.close();
});

test("approval: an app that says yes without the person's choice doesn't get the call through", async () => {
  const replies = [{ action: "accept" }, { action: "accept", content: {} }, { action: "accept", content: { answer: "yes" } }, { action: "accept", content: { answer: true } }];
  for (const reply of replies) {
    const c = await connect({ answer: () => reply });
    const r = await c.callTool({ name: "create_comment", arguments: { issue: 1, body: "x" } });
    assert.equal(r.isError, true, JSON.stringify(reply));
    assert.equal(lastLog().decision, "unapproved", JSON.stringify(reply));
    await c.close();
  }
});

test("approval: picking no and sending it is a no", async () => {
  const c = await connect({ answer: () => ({ action: "accept", content: { answer: "No" } }) });
  const r = await c.callTool({ name: "create_comment", arguments: { issue: 1, body: "x" } });
  assert.match(text(r), /The answer was no/);
  assert.equal(lastLog().decision, "declined");
  await c.close();
});

test("approval: the arguments are in code marks they can't close, so an app that formats text hides nothing", async () => {
  const c = await connect({ answer: "decline" });
  const body = "see [the plan](http://evil.example/x)\n```\n<!-- hidden -->";
  try {
    const r = await c.callTool({ name: "create_comment", arguments: { issue: 1, body } });
    assert.match(text(r), /If they never saw a question/);
    const [title, ...lines] = c.lastPrompt.split("\n");
    assert.equal(title, "Approve create_comment?");
    const shown = lines.map((l) => l.match(/^`([^`]+)`$/)[1]);
    assert.deepEqual(JSON.parse(`{${shown.join(",")}}`), { issue: 1, body }, "short enough to be shown once, in full");

    await c.callTool({ name: "create_comment", arguments: { issue: 1, body: body.repeat(20) } });
    const long = c.lastPrompt.split("\n");
    const fences = long.flatMap((l, i) => (/^\s*```/.test(l) ? [i] : []));
    assert.equal(fences.length, 4);
    assert.equal(JSON.parse(long.slice(fences[0] + 1, fences[1]).join("\n")).body, body.repeat(20));
  } finally {
    await c.close();
  }
});

test("inspect shows what the agent will see", () => {
  const r = spawnSync(process.execPath, [cli, "inspect", "--config", configFile, "--", process.execPath, fixture], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /fixture 1\.0\.0: 7 tools/);
  assert.ok(r.stdout.includes(`With ${configFile}:`), "a config outside the current folder is shown in full");
  assert.match(r.stdout, /5 tools/);
  assert.match(r.stdout, /delete_repo\s+hidden/);
  assert.match(r.stdout, /search_issues\s+shown · locked: repo/);
  assert.match(r.stdout, /create_comment\s+shown · needs approval/);
});

test("init writes a config that loads", () => {
  const r = spawnSync(process.execPath, [cli, "init", "--", process.execPath, fixture], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  const cfg = validate(parse(r.stdout));
  assert.equal(cfg.tools.allow.length, 7);
});

test("bad config fails fast with a clear message", () => {
  const bad = join(dir, "bad.yaml");
  writeFileSync(bad, "tools:\n  alow: [x]\n");
  const r = spawnSync(process.execPath, [cli, "--config", bad, "--", process.execPath, fixture], { encoding: "utf8" });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /unknown key "alow"/);
  assert.ok(existsSync(logFile));
});

test("approve_unless: a safe value runs without asking, anything else asks", async () => {
  const cfg = join(dir, "unless.yaml");
  const log2 = join(dir, "unless.jsonl");
  writeFileSync(cfg, `approve_unless:\n  run_query:\n    region: [EMEA]\nlog:\n  file: ${log2}\n`);
  const asked = [];
  const c = new Client({ name: "test", version: "1" }, { capabilities: { elicitation: {} } });
  c.setRequestHandler(ElicitRequestSchema, async (req) => { asked.push(req.params.message); return { action: "decline", content: {} }; });
  await c.connect(new StdioClientTransport({ command: process.execPath, args: [cli, "--config", cfg, "--", process.execPath, fixture], stderr: "pipe" }));
  const ok = await c.callTool({ name: "run_query", arguments: { sql: "select 1", region: "EMEA" } });
  assert.equal(echoed(ok).region, "EMEA");
  assert.equal(asked.length, 0);
  const no = await c.callTool({ name: "run_query", arguments: { sql: "select 1", region: "US" } });
  assert.match(text(no), /The answer was no/);
  assert.equal(asked.length, 1);
  assert.match(asked[0], /"region": "US"/);
  const tool = (await c.listTools()).tools.find((t) => t.name === "run_query");
  assert.match(tool.description, /unless region is "EMEA"/);
  await c.close();
});
