import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { approvalQuestion, howLong } from "../dist/question.js";
import { approvalText } from "../dist/permit.js";

const write = { required: ["path", "content"], properties: { path: {}, content: {}, mode: {} } };
const again = (text) => text.split("The same call in short:\n")[1];
const long = "row\n".repeat(700);

test("a short call is shown once", () => {
  const q = approvalQuestion("write_file", { path: "/a/b.md", content: "hello" }, write);
  assert.equal(q, 'Approve this call?\n\nTool: write_file\nArguments:\n```json\n{\n  "path": "/a/b.md",\n  "content": "hello"\n}\n```');
});

test("a long call is shown in full, then its tool and path again at the end", () => {
  const args = { content: long, path: "/a/b.md" };
  const q = approvalQuestion("write_file", args, write);
  assert.deepEqual(JSON.parse(q.split("```json\n")[1].split("\n```")[0]), args);
  assert.match(q, /^Approve this call\?\n\nTool: write_file\nIt's long: \d+ characters\. The end has the same call in short\. If you can't see that, pick No\.\nArguments:\n/);
  assert.match(again(q), /^```\nTool: write_file\n"path": "\/a\/b\.md"\n"content": "row.*\(cut here, 2800 characters\)\n```\nIf you can't see all of it above, pick No\.$/);
});

test("a long path keeps its end", () => {
  const path = "/home/x/" + "deep/".repeat(40) + ".ssh/authorized_keys";
  assert.match(again(approvalQuestion("write_file", { path, content: long }, write)), /"path": "\/home\/x\/.*" \.\.\. ".*\.ssh\/authorized_keys" \(cut here, 228 characters\)/);
});

test("nothing in the call can stretch the short part or add a line to it", () => {
  const nasty = "\u0001\u2028\u202e\n`\"".repeat(500);
  const args = { path: nasty, content: nasty, mode: nasty, ...Object.fromEntries(Array.from({ length: 50 }, (_, i) => [nasty + i, nasty])) };
  const end = again(approvalQuestion("write_file", args, write));
  assert.equal(end.split("\n").length, 8);
  assert.ok(end.length < 600, `${end.length}`);
  assert.doesNotMatch(end, /[\u2028\u202e\u0001]/);
  assert.match(end, /\nand 50 more, above\n/);
});

test("what isn't text, and a tool that lists no arguments", () => {
  const end = again(approvalQuestion("t", { rows: Array.from({ length: 200 }, (_, i) => i), dry_run: false }));
  assert.match(end, /"rows": \[0,1,.* \.\.\. .*199\] \(cut here, \d+ characters\)\n"dry_run": false\n/);
});

test("characters that turn text around are written out in the full arguments too", () => {
  assert.match(approvalQuestion("t", { path: "a\u202egpj.sh" }), /"path": "a\\u202egpj\.sh"/);
});

test("a long permit ends with its job, machine and time", () => {
  const allow = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`tool_${i}`, "any"]));
  const text = approvalText({ name: "p", job: "Dock", machine: "Arm 2", minutes: 5, allow }, "quick");
  assert.match(text, /The same permit in short:\n```\nJob: Dock\nMachine: Arm 2\nGood for: 5 minutes\nTools: 20\n```\n/);
});

test("how long, in words", () => {
  assert.deepEqual([300_000, 60_000, 90_000, 1000, 1500].map(howLong), ["5 minutes", "1 minute", "1.5 minutes", "1 second", "1.5 seconds"]);
});

test("nobody answers: the call doesn't run, and both the agent and the log hear why", async () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const dir = mkdtempSync(join(tmpdir(), "mcp-scope-question-"));
  const [config, log] = [join(dir, "s.yaml"), join(dir, "log.jsonl")];
  writeFileSync(config, `approve: [delete_thing]\nlog:\n  file: ${log}\n`);
  const c = new Client({ name: "t", version: "1" }, { capabilities: { elicitation: {} } });
  c.setRequestHandler(ElicitRequestSchema, () => new Promise((ok) => setTimeout(() => ok({ action: "cancel" }), 3000).unref()));
  const env = { ...process.env, MCP_SCOPE_TIMEOUT_MS: "1000" };
  await c.connect(new StdioClientTransport({ command: process.execPath, args: [join(here, "..", "dist", "cli.js"), "--config", config, "--", process.execPath, join(here, "asking-server.mjs")], env, stderr: "ignore" }));
  try {
    const r = await c.callTool({ name: "delete_thing", arguments: {} });
    assert.equal(r.isError, true);
    assert.equal(r.content[0].text, `mcp-scope: The call to "delete_thing" didn't run: it needs a person's yes, and nobody answered in 1 second. Don't retry it without asking them.`);
    const line = JSON.parse(readFileSync(log, "utf8").trim());
    assert.deepEqual([line.decision, line.reasons], ["unapproved", ["nobody answered in 1 second"]]);
  } finally {
    await c.close();
  }
});
