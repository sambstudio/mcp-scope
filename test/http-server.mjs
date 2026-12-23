// An MCP server at an address, for tests. It can want a token, and forget its sessions like a restart does.
import { createServer } from "node:http";
import { randomUUID, webcrypto } from "node:crypto";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

// The SDK's server half expects this to be global. Node 18 doesn't do that; mcp-scope itself doesn't need it.
globalThis.crypto ??= webcrypto;

const obj = { type: "object" };
const tools = [
  { name: "list_tasks", description: "List tasks.", inputSchema: obj },
  { name: "delete_task", description: "Delete a task.", inputSchema: { ...obj, properties: { id: { type: "number" } }, required: ["id"] } },
];

export async function startHttp({ token, redirect, make } = {}) {
  const sessions = new Map();
  const calls = [];
  const seen = [];
  const slow = []; // how long the next answers to a forgotten session take, in ms
  const http = createServer(async (req, res) => {
    seen.push({ method: req.method, auth: req.headers.authorization });
    if (redirect) return res.writeHead(307, { location: redirect }).end();
    if (token && req.headers.authorization !== `Bearer ${token}`) return res.writeHead(401).end("no");
    const id = req.headers["mcp-session-id"];
    let t = sessions.get(id);
    if (!t) {
      if (id) {
        await new Promise((ok) => setTimeout(ok, slow.shift() ?? 0));
        return res.writeHead(404, { "content-type": "application/json" }).end('{"jsonrpc":"2.0","error":{"code":-32001,"message":"Session not found"},"id":null}');
      }
      t = new StreamableHTTPServerTransport({ sessionIdGenerator: randomUUID, onsessioninitialized: (s) => void sessions.set(s, t), onsessionclosed: (s) => void sessions.delete(s) });
      const server = make?.() ?? new Server({ name: "board", version: "1.0.0" }, { capabilities: { tools: {} } });
      if (!make) {
        server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools }));
        server.setRequestHandler(CallToolRequestSchema, async (r) => {
          calls.push(r.params);
          return { content: [{ type: "text", text: JSON.stringify(r.params) }] };
        });
      }
      await server.connect(t);
    }
    await t.handleRequest(req, res);
  });
  await new Promise((ok) => http.listen(0, "127.0.0.1", ok));
  return {
    url: `http://127.0.0.1:${http.address().port}/mcp`,
    calls,
    seen,
    sessions,
    slow,
    forget: () => sessions.clear(),
    close: () => new Promise((ok) => (http.closeAllConnections(), http.close(ok))),
  };
}
