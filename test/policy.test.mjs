import { test } from "node:test";
import assert from "node:assert/strict";
import { Policy, globToRegExp, isDestructive } from "../dist/policy.js";
import { isWithin } from "../dist/within.js";
import { validate, loadConfig } from "../dist/config.js";
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { redact, DEFAULT_REDACT } from "../dist/log.js";

test("glob patterns match whole names", () => {
  assert.ok(globToRegExp("get_*").test("get_issue"));
  assert.ok(!globToRegExp("get_*").test("forget_issue"));
  assert.ok(globToRegExp("a.b").test("a.b"));
  assert.ok(!globToRegExp("a.b").test("axb"));
});

test("allow then deny", () => {
  const p = new Policy({ tools: { allow: ["*_issue*", "delete_*"], deny: ["delete_*"] } });
  assert.ok(p.isAllowed("get_issue"));
  assert.ok(p.isAllowed("search_issues"));
  assert.ok(!p.isAllowed("delete_repo"));
  assert.ok(!p.isAllowed("list_files"));
  assert.ok(new Policy({}).isAllowed("anything"));
});

test("locks hide arguments and win over the agent", () => {
  const p = new Policy({ lock: { search: { repo: "acme/api" } } });
  const shown = p.present({ name: "search", inputSchema: { type: "object", properties: { repo: { type: "string" }, q: { type: "string" } }, required: ["repo", "q"] } });
  assert.deepEqual(Object.keys(shown.inputSchema.properties), ["q"]);
  assert.deepEqual(shown.inputSchema.required, ["q"]);
  const r = p.check("search", { q: "bug", repo: "other/repo" });
  assert.equal(r.ok, true);
  assert.deepEqual(r.args, { q: "bug", repo: "acme/api" });
  assert.deepEqual(r.overridden, ["repo"]);
});

test("limits are checked and written into the schema", () => {
  const p = new Policy({ limit: { q: { rows: { max: 500, min: 1 }, region: { enum: ["EMEA"] }, id: { pattern: "^[A-Z]+-\\d+$" } } } });
  const shown = p.present({ name: "q", inputSchema: { type: "object", properties: { rows: { type: "number" }, region: { type: "string" }, id: { type: "string" } } } });
  assert.equal(shown.inputSchema.properties.rows.maximum, 500);
  assert.deepEqual(shown.inputSchema.properties.region.enum, ["EMEA"]);
  assert.equal(p.check("q", { rows: 10, region: "EMEA", id: "AB-12" }).ok, true);
  const bad = p.check("q", { rows: 900, region: "US", id: "nope" });
  assert.equal(bad.ok, false);
  assert.equal(bad.reasons.length, 3);
  assert.match(bad.reasons[0], /at most 500/);
  assert.equal(p.check("q", { rows: "10" }).ok, false);
});

test("patterns work as keys in lock and limit", () => {
  const p = new Policy({ lock: { "github_*": { owner: "acme" } } });
  assert.deepEqual(p.locks("github_search"), { owner: "acme" });
  assert.deepEqual(p.locks("other"), {});
});

test("approval is noted in the description", () => {
  const p = new Policy({ approve: ["send_*"] });
  assert.match(p.present({ name: "send_email", description: "Send.", inputSchema: { type: "object" } }).description, /approve/);
  assert.equal(p.present({ name: "read", description: "Read.", inputSchema: { type: "object" } }).description, "Read.");
});

test("config validation catches mistakes", () => {
  assert.throws(() => validate({ alow: [] }), /unknown key "alow"/);
  assert.throws(() => validate({ tools: { allow: "x" } }), /list/);
  assert.throws(() => validate({ limit: { t: { a: { maximum: 3 } } } }), /unknown key "maximum"/);
  assert.throws(() => validate({ limit: { t: { a: { pattern: "(" } } } }), /regular expression/);
  assert.doesNotThrow(() => validate({ tools: { allow: ["a"] }, lock: { a: { b: 1 } }, approve: ["a"], log: { file: "x.jsonl" } }));
});

test("redaction is case-insensitive and nested", () => {
  const out = redact({ API_KEY: "s", nested: { Authorization: "Bearer x", ok: 1 }, list: [{ password: "p" }] }, DEFAULT_REDACT);
  assert.deepEqual(out, { API_KEY: "[redacted]", nested: { Authorization: "[redacted]", ok: 1 }, list: [{ password: "[redacted]" }] });
});

test("a relative log path is relative to the config file", () => {
  const dir = mkdtempSync(join(tmpdir(), "mcp-scope-cfg-"));
  writeFileSync(join(dir, "mcp-scope.yaml"), "log:\n  file: ./logs/calls.jsonl\n");
  assert.equal(loadConfig(join(dir, "mcp-scope.yaml")).log.file, join(dir, "logs", "calls.jsonl"));
});

test("within resolves .. before checking the folder", () => {
  assert.ok(isWithin("/srv/project/docs/a.md", "/srv/project/docs"));
  assert.ok(isWithin("/srv/project/docs", "/srv/project/docs/"));
  assert.ok(!isWithin("/srv/project/docs/../private/pay.csv", "/srv/project/docs"));
  assert.ok(!isWithin("/srv/project/docs-old/a.md", "/srv/project/docs"));
  assert.ok(isWithin("/srv/b/x", ["/srv/a", "/srv/b"]));
  const p = new Policy({ limit: { read: { path: { within: "/srv/project/docs" } } } });
  const bad = p.check("read", { path: "/srv/project/docs/../private/pay.csv" });
  assert.equal(bad.ok, false);
  assert.match(bad.reasons[0], /must be inside \/srv\/project\/docs/);
  assert.equal(p.check("read", { path: "/srv/project/docs/notes.md" }).ok, true);
  const shown = p.present({ name: "read", inputSchema: { type: "object", properties: { path: { type: "string", description: "File." } } } });
  assert.match(shown.inputSchema.properties.path.description, /Must be inside/);
});

/** root/docs is the allowed folder; root/private is not. */
function tree() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "mcp-scope-within-")));
  const docs = join(root, "docs");
  const secret = join(root, "private");
  mkdirSync(join(docs, "sub"), { recursive: true });
  mkdirSync(join(secret, "deep"), { recursive: true });
  writeFileSync(join(docs, "plan.txt"), "plan");
  writeFileSync(join(secret, "pay.csv"), "pay");
  return { root, docs, secret };
}

test("within follows a link before checking the folder", () => {
  const { docs, secret } = tree();
  symlinkSync(join(secret, "pay.csv"), join(docs, "file-link.csv"));
  symlinkSync(secret, join(docs, "folder-link"));
  symlinkSync(join(docs, "folder-link"), join(docs, "link-to-link"));
  symlinkSync("../private/pay.csv", join(docs, "relative-link.csv"));
  assert.ok(!isWithin(join(docs, "file-link.csv"), docs));
  assert.ok(!isWithin(join(docs, "relative-link.csv"), docs));
  assert.ok(!isWithin(join(docs, "folder-link"), docs));
  assert.ok(!isWithin(join(docs, "folder-link", "pay.csv"), docs));
  assert.ok(!isWithin(join(docs, "link-to-link", "pay.csv"), docs));
  const p = new Policy({ limit: { read: { path: { within: docs } } } });
  assert.equal(p.check("read", { path: join(docs, "file-link.csv") }).ok, false);
});

test("within stops a new file from being written through a link", () => {
  const { docs, secret } = tree();
  symlinkSync(secret, join(docs, "folder-link"));
  symlinkSync(join(secret, "not-there-yet.csv"), join(docs, "dangling.csv"));
  assert.ok(!isWithin(join(docs, "folder-link", "new.csv"), docs));
  assert.ok(!isWithin(join(docs, "dangling.csv"), docs));
  assert.ok(isWithin(join(docs, "sub", "new.csv"), docs));
  assert.ok(isWithin(join(docs, "new-folder", "new.csv"), docs));
});

test("within checks .. after a link the way the system reads it", () => {
  const { docs, secret } = tree();
  symlinkSync(join(secret, "deep"), join(docs, "deep-link"));
  assert.ok(!isWithin(`${docs}/deep-link/../pay.csv`, docs));
});

test("within allows links that stay inside, and a folder that is itself a link", () => {
  const { root, docs } = tree();
  symlinkSync(join(docs, "plan.txt"), join(docs, "sub", "plan-link.txt"));
  assert.ok(isWithin(join(docs, "sub", "plan-link.txt"), docs));
  symlinkSync(docs, join(root, "docs-link"));
  assert.ok(isWithin(join(root, "docs-link", "plan.txt"), join(root, "docs-link")));
  assert.ok(isWithin(join(docs, "plan.txt"), join(root, "docs-link")));
});

test("within refuses links that go in a circle", () => {
  const { docs } = tree();
  symlinkSync(join(docs, "b"), join(docs, "a"));
  symlinkSync(join(docs, "a"), join(docs, "b"));
  assert.ok(!isWithin(join(docs, "a"), docs));
});

test("within reads ~ as the home folder, in the config and in a call", () => {
  const home = homedir();
  assert.ok(isWithin(join(home, "mcp-scope-x", "a.md"), "~/mcp-scope-x"));
  assert.ok(isWithin("~/mcp-scope-x/a.md", join(home, "mcp-scope-x")));
  assert.ok(!isWithin("~/mcp-scope-secret", tree().docs));
  const { docs } = tree();
  const cwd = process.cwd();
  try {
    process.chdir(docs);
    assert.ok(!isWithin("~/mcp-scope-secret", docs));
  } finally {
    process.chdir(cwd);
  }
});

test("approve_destructive asks for every tool the server marks destructive", () => {
  const schema = { type: "object", properties: {} };
  const tool = (name, annotations) => ({ name, inputSchema: schema, ...(annotations ? { annotations } : {}) });
  const read = tool("list_dashboards", { readOnlyHint: true });
  const del = tool("delete_annotation", { readOnlyHint: false, destructiveHint: true });
  const create = tool("create_folder", { readOnlyHint: false, destructiveHint: false });
  const bare = tool("alerting_rules_write"); // no annotations: MCP's defaults make it destructive
  assert.ok(!isDestructive(read));
  assert.ok(isDestructive(del));
  assert.ok(!isDestructive(create));
  assert.ok(isDestructive(bare));
  assert.ok(isDestructive(undefined));

  const p = new Policy({ approve_destructive: true, approve: ["create_*"] });
  assert.ok(!p.needsApproval(read.name, read));
  assert.ok(p.needsApproval(del.name, del));
  assert.ok(p.needsApproval(bare.name, bare));
  assert.ok(p.needsApproval(create.name, create), "the approve list still applies");
  assert.match(p.present(del).description, /must approve/);
  assert.ok(!new Policy({}).needsApproval(del.name, del), "off unless asked for");
});

test("approve_destructive must be true or false", () => {
  assert.equal(validate({ approve_destructive: true }).approve_destructive, true);
  assert.throws(() => validate({ approve_destructive: "yes" }), /approve_destructive must be true or false/);
});

test("approve_unless asks unless every listed argument has a safe value", () => {
  const p = new Policy({ approve_unless: { whatsapp_chat: { action: ["list_chats", "get_messages"] } } });
  assert.equal(p.needsApproval("whatsapp_chat", undefined, { action: "list_chats" }), false);
  assert.equal(p.needsApproval("whatsapp_chat", undefined, { action: "get_messages", chat: "x" }), false);
  assert.equal(p.needsApproval("whatsapp_chat", undefined, { action: "delete_chat" }), true);
  assert.equal(p.needsApproval("whatsapp_chat", undefined, { action: "a_new_action" }), true, "an action added later asks");
  assert.equal(p.needsApproval("whatsapp_chat", undefined, {}), true, "a missing argument asks");
  assert.equal(p.needsApproval("whatsapp_chat"), true, "no arguments known: asks");
  assert.equal(p.needsApproval("other_tool", undefined, { action: "x" }), false);
});

test("approve_unless with two arguments needs both safe, and matches values exactly", () => {
  const p = new Policy({ approve_unless: { kubectl_generic: { command: ["get", "describe"], namespace: ["dev"] } } });
  assert.equal(p.needsApproval("kubectl_generic", undefined, { command: "get", namespace: "dev" }), false);
  assert.equal(p.needsApproval("kubectl_generic", undefined, { command: "get", namespace: "prod" }), true);
  assert.equal(p.needsApproval("kubectl_generic", undefined, { command: "GET", namespace: "dev" }), true);
  assert.equal(p.needsApproval("kubectl_generic", undefined, { command: ["get"], namespace: "dev" }), true);
});

test("approve_unless lets reads through a tool the server marks destructive; approve still always asks", () => {
  const chat = { name: "whatsapp_chat", inputSchema: { type: "object" }, annotations: { destructiveHint: true } };
  const p = new Policy({ approve_destructive: true, approve_unless: { whatsapp_chat: { action: ["list_chats"] } } });
  assert.equal(p.needsApproval("whatsapp_chat", chat, { action: "list_chats" }), false);
  assert.equal(p.needsApproval("whatsapp_chat", chat, { action: "archive" }), true);
  const q = new Policy({ approve: ["whatsapp_chat"], approve_unless: { whatsapp_chat: { action: ["list_chats"] } } });
  assert.equal(q.needsApproval("whatsapp_chat", chat, { action: "list_chats" }), true);
});

test("approve_unless is written into the description and the inspect note", () => {
  const p = new Policy({ approve_unless: { whatsapp_chat: { action: ["list_chats", "get_messages"] } } });
  const t = p.present({ name: "whatsapp_chat", description: "Chats.", inputSchema: { type: "object", properties: { action: { type: "string" } } } });
  assert.match(t.description, /must approve each call to this tool before it runs, unless action is "list_chats" or "get_messages"\./);
  assert.equal(p.approvalNote("whatsapp_chat"), 'needs approval unless action is "list_chats" or "get_messages"');
});

test("approve_unless must name arguments and non-empty value lists", () => {
  assert.throws(() => validate({ approve_unless: { t: {} } }), /must map argument names to lists of safe values/);
  assert.throws(() => validate({ approve_unless: { t: { action: [] } } }), /must be a list of the values/);
  assert.throws(() => validate({ approve_unless: { t: { action: "list" } } }), /must be a list of the values/);
  assert.doesNotThrow(() => validate({ approve_unless: { "chat_*": { action: ["list"] } } }));
});
