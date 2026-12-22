// A small MCP server for tests. Every tool echoes back the arguments it received.
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

const str = { type: "string" };
const num = { type: "number" };
const tools = [
  { name: "search_issues", description: "Search issues in a repository.", inputSchema: { type: "object", properties: { repo: str, query: str }, required: ["repo", "query"] } },
  { name: "get_issue", description: "Get one issue by number.", inputSchema: { type: "object", properties: { id: num }, required: ["id"] } },
  { name: "create_comment", description: "Comment on an issue.", inputSchema: { type: "object", properties: { issue: num, body: str }, required: ["issue", "body"] } },
  { name: "delete_repo", description: "Delete a repository.", inputSchema: { type: "object", properties: { repo: str }, required: ["repo"] } },
  { name: "run_query", description: "Run a read-only SQL query.", inputSchema: { type: "object", properties: { sql: str, row_limit: num, region: str }, required: ["sql"] } },
  { name: "list_files", description: "List files in a folder.", inputSchema: { type: "object", properties: { path: str } } },
  // Declares an output schema its reply doesn't match, like a server whose error reply skips a required field.
  { name: "get_status", description: "Get the cluster status.", inputSchema: { type: "object", properties: {} },
    outputSchema: { type: "object", properties: { context: str, ok: { type: "boolean" } }, required: ["context", "ok"] } },
];

const server = new Server({ name: "fixture", version: "1.0.0" }, { capabilities: { tools: {} } });
server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools }));
server.setRequestHandler(CallToolRequestSchema, async (req) => {
  if (req.params.name === "get_status") {
    return { content: [{ type: "text", text: "helm is not installed" }], structuredContent: { ok: false, error: "helm is not installed" } };
  }
  return { content: [{ type: "text", text: JSON.stringify({ tool: req.params.name, args: req.params.arguments ?? {} }) }] };
});
await server.connect(new StdioServerTransport());
