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

test("a short call is shown once, in three lines", () => {
  const q = approvalQuestion("write_file", { content: "hello", path: "/a/b.md" }, write);
  assert.equal(q, 'Approve write_file?\n`"path": "/a/b.md"`\n`"content": "hello"`');
  assert.equal(approvalQuestion("stop", {}), "Approve stop?\n`no arguments`");
});

test("a long call: the tool and path in the first lines, all of it, then the tool and path again at the end", () => {
  const args = { content: long, path: "/a/b.md" };
  const q = approvalQuestion("write_file", args, write);
  const [one, two, three, four] = q.split("\n");
  assert.deepEqual([one, two], ["Approve write_file?", '`"path": "/a/b.md"`']);
  assert.match(three, /^`"content": "row.*\(cut here, 2800 characters\)`$/);
  assert.match(four, /^It's long: \d+ characters\. The end has these lines again\. If you can't see that, pick No\.$/);
  assert.deepEqual(JSON.parse(q.split("```json\n")[1].split("\n```")[0]), args);
  assert.match(again(q), /^```\nTool: write_file\n"path": "\/a\/b\.md"\n"content": "row.*\(cut here, 2800 characters\)\n```\nIf you can't see all of it above, pick No\.$/);
});

test("anything cut or left out of the first lines is there in full below", () => {
  const args = { path: "/a", content: "x".repeat(150) };
  assert.deepEqual(JSON.parse(approvalQuestion("t", args, write).split("```json\n")[1].split("\n```")[0]), args);
  const extra = approvalQuestion("t", { path: "/a", other: 1 }, write);
  assert.match(extra, /\nand 1 more, below\n/);
  assert.match(extra, /"other": 1\n}/);
});

test("a long path keeps its end", () => {
  const path = "/home/x/" + "deep/".repeat(40) + ".ssh/authorized_keys";
  assert.match(approvalQuestion("write_file", { path, content: long }, write).split("\n")[1], /^`"path": "\/home\/x\/.*" \.\.\. ".*\.ssh\/authorized_keys" \(cut here, 228 characters\)`$/);
});

test("nothing in the call can stretch the short part, add a line to it or end its code marks", () => {
  const nasty = "\u0001\u2028\u202e\n`\"[a](http://b)".repeat(500);
  const args = { path: nasty, content: nasty, mode: nasty, ...Object.fromEntries(Array.from({ length: 50 }, (_, i) => [nasty + i, nasty])) };
  const q = approvalQuestion("write_file", args, write);
  const end = again(q);
  assert.equal(end.split("\n").length, 8);
  assert.ok(end.length < 700, `${end.length}`);
  assert.doesNotMatch(end, /[\u2028\u202e\u0001]/);
  assert.match(end, /\nand 50 more, above\n/);
  for (const line of q.split("\n").slice(1, 4)) assert.match(line, /^`[^`]+`$/);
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
  assert.deepEqual(text.split("\n").slice(1, 3), ["`Dock, on Arm 2`", "`Good for 5 minutes`"]);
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
