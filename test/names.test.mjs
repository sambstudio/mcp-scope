import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { checkNames, looksLike } from "../dist/names.js";

const here = dirname(fileURLToPath(import.meta.url));
const cli = join(here, "..", "dist", "cli.js");
const fixture = join(here, "fixture-server.mjs");
const dir = mkdtempSync(join(tmpdir(), "mcp-scope-names-"));
const file = (name, text) => {
  const path = join(dir, name);
  writeFileSync(path, text);
  return path;
};
const tools = (...names) => names.map((name) => ({ name, inputSchema: { type: "object" } }));
const check = (config, ...names) => checkNames(config, tools(...names));

/** Start the proxy and list the tools, or return why it didn't start. */
async function start(config) {
  const client = new Client({ name: "test", version: "1" }, { capabilities: {} });
  const transport = new StdioClientTransport({ command: process.execPath, args: [cli, "--config", config, "--", process.execPath, fixture], stderr: "pipe" });
  let stderr = "";
  transport.stderr.on("data", (d) => (stderr += d));
  const ended = new Promise((ok) => transport.stderr.on("end", ok));
  let names;
  try {
    await client.connect(transport);
    names = (await client.listTools()).tools.map((t) => t.name);
  } catch {}
  await client.close();
  await ended;
  return { names, stderr };
}

test("a misspelled name in a rule that holds a tool back is an error", () => {
  const near = { "delete_recrods": "delete_records", "delete-record": "delete-records", "deleteRecords": "delete_records", "deploy_ap": "deploy_app" };
  for (const [wrong, right] of Object.entries(near)) {
    for (const [rule, config] of Object.entries({
      "tools.deny": { tools: { deny: [wrong] } },
      approve: { approve: [wrong] },
      lock: { lock: { [wrong]: { app: 1 } } },
      limit: { limit: { [wrong]: { app: { max: 1 } } } },
      approve_unless: { approve_unless: { [wrong]: { op: ["get"] } } },
    })) {
      assert.deepEqual(check(config, "get_status", right), {
        errors: [`${rule} names "${wrong}", and the server has no such tool. Did you mean "${right}"? If "${wrong}" is right, write "${wrong}*".`],
        missing: [],
      });
    }
  }
});

test("names that only look alike are not taken for typos", () => {
  for (const [a, b] of [
    ["get_state", "set_state"], ["archive_page", "unarchive_page"], ["block_user", "unblock_user"], ["enable_job", "disable_job"],
    ["start_run", "stop_run"], ["search_v1", "search_v2"], ["item1", "item2"], ["delete_space", "delete_records"], ["add_record", "add_records_file"],
  ]) {
    assert.equal(looksLike(a, b), false, `${a} and ${b}`);
    assert.deepEqual(check({ tools: { deny: [a] } }, b), { errors: [], missing: [`"${a}" (tools.deny)`] });
  }
});

test("a name the server doesn't list for this account is only a note", () => {
  // Both spellings are in the config, so the tool that is there is already covered.
  assert.deepEqual(check({ tools: { deny: ["get_item", "get_items"] } }, "get_item"), { errors: [], missing: ['"get_items" (tools.deny)'] });
  // The agent doesn't get the tool anyway.
  assert.deepEqual(check({ tools: { allow: ["read_page"] }, approve: ["delete_recrods"] }, "read_page", "delete_records").errors, []);
  // A misspelled allow hides a tool. Nothing gets through that shouldn't.
  assert.deepEqual(check({ tools: { allow: ["get_isue"] } }, "get_issue"), { errors: [], missing: ['"get_isue" (tools.allow)'] });
  // A pattern can be there for a tool that comes later.
  assert.deepEqual(check({ tools: { deny: ["delete_*"] }, approve: ["send_*"] }, "delete_page"), { errors: [], missing: ['"send_*" (approve)'] });
  // kintone lists get-apps only when you sign in with a password.
  assert.equal(check({ tools: { deny: ["kintone-get-apps"] } }, "kintone-get-app").errors.length, 1);
  assert.deepEqual(check({ tools: { deny: ["kintone-get-apps*"] } }, "kintone-get-app"), { errors: [], missing: ['"kintone-get-apps*" (tools.deny)'] });
  assert.deepEqual(check({}, "delete_page"), { errors: [], missing: [] });
});

test("the proxy doesn't start with a misspelled rule, and says what to change", async () => {
  const { names, stderr } = await start(file("typo.yaml", "tools:\n  deny: [delete_rpeo]\n"));
  assert.equal(names, undefined);
  assert.match(stderr, /tools\.deny names "delete_rpeo", and the server has no such tool\. Did you mean "delete_repo"\?/);
  assert.doesNotMatch(stderr, /serving/);
});

test("the proxy starts and notes a name that matches nothing", async () => {
  const { names, stderr } = await start(file("absent.yaml", "tools:\n  deny: [delete_repo, delete_space]\n"));
  assert.equal(names.length, 6);
  assert.match(stderr, /no tool on this server matches "delete_space" \(tools\.deny\)/);
});

test("inspect shows the mistake and exits 1", () => {
  const run = (config) => spawnSync(process.execPath, [cli, "inspect", "--config", config, "--", process.execPath, fixture], { encoding: "utf8" });
  const bad = run(file("typo2.yaml", "approve: [create_coment]\n"));
  assert.equal(bad.status, 1);
  assert.match(bad.stdout, /Error: approve names "create_coment".*Did you mean "create_comment"\?/);
  const ok = run(file("ok.yaml", "approve: [create_comment, send_mail]\n"));
  assert.equal(ok.status, 0);
  assert.match(ok.stdout, /Note: no tool on this server matches "send_mail" \(approve\)/);
});
