// A small MCP server for tests that stands in for a machine: it moves, stops and reports.
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

const tool = (name, annotations, props = {}) => ({ name, description: name, inputSchema: { type: "object", properties: props }, annotations });
const tools = [
  tool("get_position", { readOnlyHint: true }),
  tool("drive", { destructiveHint: true }, { speed: {}, seconds: {}, path: {} }),
  tool("drive_slow", { destructiveHint: true }, { speed: {}, seconds: {} }),
  tool("cancel", { destructiveHint: true }, { id: {} }),
  tool("reboot", { destructiveHint: true }),
  tool("unmarked"),
];
const server = new Server({ name: "machine", version: "1.0.0" }, { capabilities: { tools: {} } });
server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools }));
server.setRequestHandler(CallToolRequestSchema, async (req) => ({ content: [{ type: "text", text: `ran ${req.params.name} ${JSON.stringify(req.params.arguments ?? {})}` }] }));
await server.connect(new StdioServerTransport());
