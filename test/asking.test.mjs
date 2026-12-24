// A server that asks the person itself keeps doing so with mcp-scope in front.
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { pick } from "./pick.mjs";
import { ElicitationCompleteNotificationSchema, ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { startHttp } from "./http-server.mjs";
import { askingServer, page, question } from "./asking-server.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const cli = join(here, "..", "dist", "cli.js");
const stdio = ["--", process.execPath, join(here, "asking-server.mjs")];
const dir = mkdtempSync(join(tmpdir(), "mcp-scope-asking-"));
const configFile = (name, text) => (writeFileSync(join(dir, name), text), join(dir, name));
const plain = configFile("plain.yaml", "tools:\n  allow: [\"*\"]\n");

const open = [];
afterEach(async () => {
  for (const c of open.splice(0).reverse()) await c.close().catch(() => {});
});

/** An app. `can` is what it says it can do, `answer` is what the person does with a question. */
async function app({ can = { form: {} }, answer = () => ({ action: "decline" }), config = plain, server = stdio } = {}) {
  const c = new Client({ name: "test", version: "1" }, { capabilities: can ? { elicitation: can } : {} });
  c.asked = [];
  if (can) c.setRequestHandler(ElicitRequestSchema, (req, extra) => (c.asked.push(req.params), answer(req.params, extra)));
  await c.connect(new StdioClientTransport({ command: process.execPath, args: [cli, "--config", config, ...server], stderr: "ignore" }));
  open.push(c);
  return c;
}
const call = async (c, name) => JSON.parse((await c.callTool({ name, arguments: {} })).content[0].text);

test("the server's question reaches the person as sent, and a yes goes back with what they filled in", async () => {
  const c = await app({ answer: () => ({ action: "accept", content: { reason: "old" } }) });
  assert.deepEqual(await call(c, "delete_thing"), { deleted: true, asked: true, answer: { action: "accept", content: { reason: "old" } } });
  assert.deepEqual(c.asked, [question]);
});

test("a no, or closing the question, goes back too", async () => {
  for (const action of ["decline", "cancel"]) {
    const c = await app({ answer: () => ({ action }) });
    assert.deepEqual(await call(c, "delete_thing"), { deleted: false, asked: true, answer: { action } });
  }
});

test("an app that can't ask: the server hears that, as it would without mcp-scope", async () => {
  const c = await app({ can: null });
  assert.deepEqual(await call(c, "what_the_app_can_do"), { elicitation: null });
  assert.deepEqual(await call(c, "delete_thing"), { deleted: true, asked: false });
});

test("a page to open is passed on when the app can show one, and so is the word that it's done", async () => {
  const c = await app({ can: { form: {}, url: {} }, answer: () => ({ action: "accept" }) });
  const done = new Promise((ok) => c.setNotificationHandler(ElicitationCompleteNotificationSchema, (n) => ok(n.params.elicitationId)));
  assert.deepEqual(await call(c, "sign_in"), { action: "accept" });
  assert.deepEqual(c.asked, [page]);
  assert.equal(await done, "e1");
});

test("an app that only shows forms isn't said to show pages", async () => {
  const c = await app();
  assert.deepEqual(await call(c, "what_the_app_can_do"), { elicitation: { form: {} } });
});

test("a call that needs a page opened first comes back as that error, address included", async () => {
  const c = await app({ can: { form: {}, url: {} } });
  await assert.rejects(c.callTool({ name: "open_page_first", arguments: {} }), (err) => {
    assert.equal(err.code, -32042);
    assert.equal(err.data.elicitations[0].url, page.url);
    return true;
  });
});

test("with the tool on approve, both ask, and a no to mcp-scope never reaches the server", async () => {
  const config = configFile("approve.yaml", "approve: [delete_thing]\n");
  const yes = await app({ config, answer: (q) => (q.message === question.message ? { action: "accept", content: { reason: "old" } } : pick("accept", { params: q })) });
  assert.equal((await call(yes, "delete_thing")).deleted, true);
  assert.equal(yes.asked.length, 2);
  assert.match(yes.asked[0].message, /^Approve delete_thing\?/);
  assert.equal(yes.asked[1].message, question.message);
  const no = await app({ config });
  assert.match((await no.callTool({ name: "delete_thing", arguments: {} })).content[0].text, /The answer was no/);
  assert.equal(no.asked.length, 1);
});

test("a server at an address asks too, also after it lost the session", async () => {
  const http = await startHttp({ make: askingServer });
  open.push(http);
  const c = await app({ server: ["--url", http.url], answer: () => ({ action: "accept", content: { reason: "old" } }) });
  assert.equal((await call(c, "delete_thing")).asked, true);
  http.forget();
  assert.deepEqual(await call(c, "delete_thing"), { deleted: true, asked: true, answer: { action: "accept", content: { reason: "old" } } });
  assert.equal(c.asked.length, 2);
});

test("canceling the call takes the question away", { timeout: 20_000 }, async () => {
  const stop = new AbortController();
  let gone;
  const taken = new Promise((ok) => (gone = ok));
  const c = await app({
    answer: (_q, extra) => {
      // The library ignores a cancel for the first question on a connection (its id is 0), so cancel the second.
      if (c.asked.length === 1) return { action: "decline" };
      extra.signal.addEventListener("abort", () => gone(true));
      stop.abort();
      return new Promise(() => {});
    },
  });
  await call(c, "delete_thing");
  await assert.rejects(c.callTool({ name: "delete_thing", arguments: {} }, undefined, { signal: stop.signal }));
  assert.equal(await taken, true);
});

/** Run mcp-scope by hand and see how it ends. */
const run = (args, input) =>
  new Promise((ok) => {
    const p = spawn(process.execPath, [cli, "--config", plain, ...args]);
    let err = "";
    p.stderr.on("data", (d) => (err += d));
    p.on("close", (status) => ok({ status, err }));
    if (input !== undefined) p.stdin.end(input);
  });
const hello = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } } }) + "\n";

test("an app that leaves, before or after saying hello, doesn't leave mcp-scope running", { timeout: 20_000 }, async () => {
  for (const input of ["", hello]) assert.equal((await run(stdio, input)).status, 0);
});

test("a server that doesn't start is still reported", { timeout: 20_000 }, async () => {
  const r = await run(["--", "no-such-command-here"], hello);
  assert.equal(r.status, 1);
  assert.match(r.err, /mcp-scope: .*no-such-command-here/);
});
