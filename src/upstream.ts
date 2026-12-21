import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import type { Tool } from "@modelcontextprotocol/sdk/types.js";

export const VERSION = "0.2.1";

type StartOptions = { env?: Record<string, string>; cwd?: string; quiet?: boolean; timeoutMs?: number };

/** Start the real MCP server as a child process and connect to it. */
export async function connectUpstream(command: string, args: string[], opts: StartOptions = {}) {
  const transport = new StdioClientTransport({
    command,
    args,
    // Pass the full environment through: upstream servers usually need tokens from it.
    env: Object.fromEntries(
      Object.entries({ ...process.env, ...opts.env }).filter(([, v]) => v !== undefined),
    ) as Record<string, string>,
    ...(opts.cwd ? { cwd: opts.cwd } : {}),
    stderr: opts.quiet ? "ignore" : "inherit",
  });
  const client = new Client({ name: "mcp-scope", version: VERSION }, { capabilities: {} });
  try {
    await client.connect(transport, opts.timeoutMs ? { timeout: opts.timeoutMs } : undefined);
  } catch (err) {
    await transport.close().catch(() => {});
    throw err;
  }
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
