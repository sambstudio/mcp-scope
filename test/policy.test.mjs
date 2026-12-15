import { test } from "node:test";
import assert from "node:assert/strict";
import { Policy, globToRegExp, isWithin } from "../dist/policy.js";
import { validate, loadConfig } from "../dist/config.js";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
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
