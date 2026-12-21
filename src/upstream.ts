import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import type { Tool } from "@modelcontextprotocol/sdk/types.js";

export const VERSION = "0.1.4";

/** Start the real MCP server as a child process and connect to it. */
export async function connectUpstream(command: string, args: string[]) {
  const transport = new StdioClientTransport({
    command,
    args,
    // Pass the full environment through: upstream servers usually need tokens from it.
    env: Object.fromEntries(Object.entries(process.env).filter(([, v]) => v !== undefined)) as Record<string, string>,
    stderr: "inherit",
  });
  const client = new Client({ name: "mcp-scope", version: VERSION }, { capabilities: {} });
  await client.connect(transport);
  return client;
}

/** All tools, following pagination. */
export async function listAllTools(client: Client): Promise<Tool[]> {
  const tools: Tool[] = [];
  let cursor: string | undefined;
  do {
    const page = await client.listTools(cursor ? { cursor } : {});
    tools.push(...page.tools);
    cursor = page.nextCursor;
  } while (cursor);
  return tools;
}

/**
 * Rough token count of what a client sends the model for these tools: name, description
 * and input schema. Output schemas and annotations stay with the client, so they don't count.
 */
export const estimateTokens = (tools: Tool[]) =>
  Math.round(JSON.stringify(tools.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema }))).length / 4);
