// examples/gowa-whatsapp.yaml against a stand-in with GOWA's own tools and marks: reads run, the rest asks.
// GOWA isn't here and nothing touches WhatsApp. gowa-tools.json says where the list comes from.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { CallToolRequestSchema, ElicitRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { startHttp } from "./http-server.mjs";
import { pick } from "./pick.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const cli = join(here, "..", "..", "dist", "cli.js");
const config = join(here, "..", "..", "examples", "gowa-whatsapp.yaml");
const { tools, scopes } = JSON.parse(readFileSync(join(here, "gowa-tools.json"), "utf8"));

/** What scopeToolFilter in GOWA does for a key: hide what it can't use, mark what it can only read with. */
const listFor = (key) =>
  !key
    ? tools
    : tools.flatMap((t) => {
        const may = Object.values(scopes[t.name]).filter((s) => key.includes(s));
        if (!may.length) return [];
        return [may.every((s) => s === "read") ? { ...t, annotations: { ...t.annotations, readOnlyHint: true, destructiveHint: false } } : t];
      });

/** The guard with the example, between an app and the stand-in. `answer` is what the person says. Leave it out for an app that can't ask. */
async function open(t, { key, answer } = {}) {
  const reached = [];
  const make = () => {
    const s = new Server({ name: "WhatsApp Web Multidevice MCP Server", version: "10.12.0" }, { capabilities: { tools: {} } });
    s.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: listFor(key) }));
    s.setRequestHandler(CallToolRequestSchema, async (r) => (reached.push(r.params), { content: [{ type: "text", text: "ok" }] }));
    return s;
  };
  const http = await startHttp({ token: "k", make });
  const dir = mkdtempSync(join(tmpdir(), "omdb-gowa-")); // the example writes its log where it runs
  const asked = [];
  const client = new Client({ name: "app", version: "1" }, { capabilities: answer ? { elicitation: {} } : {} });
  if (answer) client.setRequestHandler(ElicitRequestSchema, async (r) => (asked.push(r.params.message), pick(answer, r)));
  t.after(async () => {
    await client.close();
    await http.close();
    rmSync(dir, { recursive: true, force: true });
  });
  await client.connect(
    new StdioClientTransport({ command: process.execPath, args: [cli, "--config", config, "--url", http.url, "--header", "Authorization: Bearer ${GOWA_KEY}"], env: { PATH: process.env.PATH, HOME: dir, GOWA_KEY: "k" }, cwd: dir, stderr: "ignore" }),
  );
  /** Did the call ask, and did it reach the server? */
  const call = async (name, args) => {
    const [a, r] = [asked.length, reached.length];
    const result = await client.callTool({ name, arguments: args });
    return { asked: asked.length > a, ran: reached.length > r, error: Boolean(result.isError), text: result.content[0].text };
  };
  return { client, call };
}

const msg = { phone: "12025550143", message_id: "M1" };
const readSend = ["read", "send"];

for (const [who, key] of [["Basic Auth", undefined], ["a key that can read and send", readSend]])
  test(`GOWA, ${who}: every read runs without a question, and every other action asks`, async (t) => {
    const { call } = await open(t, { key, answer: "decline" });
    let reads = 0;
    for (const tool of listFor(key)) {
      const pickBy = tool.name === "whatsapp_send" ? "type" : "action";
      for (const what of tool.inputSchema.properties[pickBy].enum) {
        const isRead = scopes[tool.name][what] === "read";
        const extra = Object.fromEntries(tool.inputSchema.required.map((k) => [k, msg[k] ?? "x"]));
        const r = await call(tool.name, { ...extra, [pickBy]: what });
        assert.deepEqual({ asked: r.asked, ran: r.ran }, { asked: !isRead, ran: isRead }, `${tool.name} ${what}`);
        if (isRead) reads++;
      }
    }
    assert.equal(reads, 26);
  });

test("GOWA: download_media passes, and its neighbors, a made-up action and a missing one don't", async (t) => {
  const { call, client } = await open(t, { key: readSend, answer: "decline" });
  for (const how of ["path", "content"]) assert.deepEqual(await call("whatsapp_message", { action: "download_media", ...msg, return: how }), { asked: false, ran: true, error: false, text: "ok" });
  for (const action of ["edit", "revoke", "delete", "react", "download_everything", "Download_media", "download_media ", ["download_media"]]) {
    const r = await call("whatsapp_message", { action, ...msg });
    assert.deepEqual([r.asked, r.ran], [true, false], String(action));
  }
  // No action at all, and one under another spelling next to a safe one: refused, nobody is asked.
  for (const args of [msg, { action: "download_media", Action: "revoke", ...msg }]) {
    const r = await call("whatsapp_message", args);
    assert.deepEqual([r.asked, r.ran, r.error], [false, false, true]);
  }
  // The guard doesn't touch GOWA's marks, so an app that goes by them still asks for this tool, and not for chats.
  const marks = Object.fromEntries((await client.listTools()).tools.map((x) => [x.name, x.annotations.destructiveHint]));
  assert.deepEqual([marks.whatsapp_message, marks.whatsapp_chat], [true, false]);
});

test("GOWA: a yes runs it", async (t) => {
  const { call } = await open(t, { key: readSend, answer: "accept" });
  const r = await call("whatsapp_message", { action: "react", ...msg, emoji: "ok" });
  assert.deepEqual([r.asked, r.ran], [true, true]);
});

test("GOWA: an app that can't ask still reads, and is refused the rest", async (t) => {
  const { call } = await open(t, { key: readSend });
  assert.equal((await call("whatsapp_message", { action: "download_media", ...msg })).ran, true);
  for (const action of ["edit", "revoke", "download_everything"]) {
    const r = await call("whatsapp_message", { action, ...msg });
    assert.deepEqual([r.ran, r.error], [false, true]);
    assert.match(r.text, /this client can't ask for it/);
  }
});
