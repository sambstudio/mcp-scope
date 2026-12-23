// An MCP server that asks the person itself before it acts, for tests. When it's told nobody can
// be asked, it goes ahead without, as some real servers do.
import { pathToFileURL } from "node:url";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema, UrlElicitationRequiredError } from "@modelcontextprotocol/sdk/types.js";

const names = ["delete_thing", "sign_in", "open_page_first", "what_the_app_can_do"];
export const question = {
  mode: "form",
  message: "Delete thing 7 for good?",
  requestedSchema: { type: "object", properties: { reason: { type: "string", title: "Why" } }, required: ["reason"] },
};
export const page = { mode: "url", message: "Sign in to continue", url: "https://example.com/sign-in", elicitationId: "e1" };

export function askingServer() {
  const server = new Server({ name: "asking", version: "1.0.0" }, { capabilities: { tools: {} } });
  const say = (o) => ({ content: [{ type: "text", text: JSON.stringify(o) }] });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: names.map((name) => ({ name, inputSchema: { type: "object" } })) }));
  server.setRequestHandler(CallToolRequestSchema, async (req, extra) => {
    const can = server.getClientCapabilities()?.elicitation;
    const related = { signal: extra.signal, relatedRequestId: extra.requestId };
    if (req.params.name === "what_the_app_can_do") return say({ elicitation: can ?? null });
    if (req.params.name === "open_page_first") throw new UrlElicitationRequiredError([page]);
    if (req.params.name === "sign_in") {
      const answer = await server.elicitInput(page, related);
      await server.createElicitationCompletionNotifier("e1", { relatedRequestId: extra.requestId })();
      return say(answer);
    }
    if (!can) return say({ deleted: true, asked: false });
    const answer = await server.elicitInput(question, related);
    return say({ deleted: answer.action === "accept", asked: true, answer });
  });
  return server;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await askingServer().connect(new StdioServerTransport());
