import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { Policy } from "../dist/policy.js";
import { validate } from "../dist/config.js";
import { report } from "../dist/inspect.js";

const here = dirname(fileURLToPath(import.meta.url));
const cli = join(here, "..", "dist", "cli.js");
const marks = join(here, "marks-server.mjs");
const plain = join(here, "fixture-server.mjs");
const dir = mkdtempSync(join(tmpdir(), "mcp-scope-ro-"));
const write = (name, text) => (writeFileSync(join(dir, name), text), join(dir, name));
const text = (r) => r.content[0].text;
const names = async (c) => (await c.listTools()).tools.map((t) => t.name).sort();

async function withClient(args, server, use) {
  const client = new Client({ name: "test", version: "1" }, { capabilities: {} });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [cli, ...args, "--", process.execPath, server], stderr: "pipe", cwd: dir }));
  try { await use(client); } finally { await client.close(); }
}

const t = (name, annotations) => ({ name, inputSchema: { type: "object" }, ...(annotations ? { annotations } : {}) });

test("read_only: only a clear read-only mark counts", () => {
  const p = new Policy({ tools: { read_only: true } });
  assert.equal(p.isAllowed("a", t("a", { readOnlyHint: true })), true);
  assert.equal(p.isAllowed("a", t("a", { readOnlyHint: false })), false);
  assert.equal(p.isAllowed("a", t("a", { destructiveHint: false })), false);
  assert.equal(p.isAllowed("a", t("a", { readOnlyHint: "true" })), false);
  assert.equal(p.isAllowed("a", t("a")), false);
  assert.equal(p.isAllowed("a"), false, "a tool we haven't seen stays hidden");
  assert.equal(new Policy({ tools: { read_only: false } }).isAllowed("a", t("a")), true);
});

test("read_only narrows allow and deny, and never brings a tool back", () => {
  const p = new Policy({ tools: { read_only: true, allow: ["get_*"], deny: ["get_secret"] } });
  const ro = { readOnlyHint: true };
  assert.equal(p.isAllowed("get_a", t("get_a", ro)), true);
  assert.equal(p.isAllowed("get_b", t("get_b")), false, "allow doesn't bring back an unmarked tool");
  assert.equal(p.isAllowed("get_secret", t("get_secret", ro)), false);
  assert.equal(p.isAllowed("list_a", t("list_a", ro)), false);
});

test("read_only must be true or false", () => {
  assert.throws(() => validate({ tools: { read_only: "yes" } }), /tools\.read_only must be true or false/);
  assert.throws(() => validate({ read_only: true }), /unknown key "read_only"/);
  assert.doesNotThrow(() => validate({ tools: { read_only: true } }));
});

test("read_only: the agent sees the marked tools, and can't call the rest by name", async () => {
  const log = join(dir, "ro.jsonl");
  await withClient(["--config", write("ro.yaml", `tools: { read_only: true }\nlog: { file: ${log} }\n`)], marks, async (c) => {
    // Called before the client ever lists tools, so the marks have to be fetched first.
    assert.equal(text(await c.callTool({ name: "get_note", arguments: {} })), "ran get_note");
    for (const name of ["add_note", "delete_note", "get_unmarked", "no_such_tool"]) {
      const r = await c.callTool({ name, arguments: {} });
      assert.equal(r.isError, true);
      assert.match(text(r), /is not available \(read-only/);
    }
    assert.deepEqual(await names(c), ["get_note", "search_notes", "swap_marks"]);
  });
  const lines = readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.deepEqual(lines.map((l) => l.decision), ["allowed", "blocked", "blocked", "blocked", "blocked"]);
});

test("read_only: a tool that stops being read-only is blocked, even if the client never lists again", async () => {
  await withClient(["--read-only"], marks, async (c) => {
    await c.listTools();
    assert.equal(text(await c.callTool({ name: "get_note", arguments: {} })), "ran get_note");
    await c.callTool({ name: "swap_marks", arguments: {} });
    const r = await c.callTool({ name: "get_note", arguments: {} });
    assert.equal(r.isError, true);
    assert.match(text(r), /not available/);
  });
});

test("--read-only works with no config, and on top of one it can only tighten", async () => {
  await withClient(["--read-only"], marks, async (c) => {
    assert.deepEqual(await names(c), ["get_note", "search_notes", "swap_marks"]);
  });
  const config = write("loose.yaml", "tools: { allow: [\"*_note\"], read_only: false }\n");
  await withClient(["--read-only", "--config", config], marks, async (c) => {
    assert.deepEqual(await names(c), ["get_note"]);
  });
});

test("a server with no marks: read-only hides everything and says why", async () => {
  const r = spawnSync(process.execPath, [cli, "inspect", "--read-only", "--", process.execPath, plain], { encoding: "utf8", cwd: dir });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /With --read-only: 0 tools/);
  assert.match(r.stdout, /doesn't mark any tool read-only/);
  assert.doesNotMatch(r.stdout, /every tool is passed through/);
});

test("inspect says why a tool is hidden, and init offers the setting when the server has marks", () => {
  const run = (args, server) => spawnSync(process.execPath, [cli, ...args, "--", process.execPath, server], { encoding: "utf8", cwd: dir }).stdout;
  const shown = run(["inspect", "--read-only"], marks);
  assert.match(shown, /get_note +shown/);
  assert.match(shown, /delete_note +hidden: not marked read-only/);
  assert.doesNotMatch(shown, /doesn't mark any/);
  assert.match(run(["init"], marks), /# read_only: true .*\(3 of 6\)/);
  assert.doesNotMatch(run(["init"], plain), /read_only/);
});

test("inspect puts a plus on a change that adds tokens", () => {
  const out = report([{ ...t("a"), description: "a" }], { approve: ["a"] }, "x", "c.yaml");
  assert.match(out, /\(\+\d+%\)/);
});
