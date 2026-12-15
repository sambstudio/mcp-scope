import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  ToolListChangedNotificationSchema,
  type CallToolResult,
  type Tool,
} from "@modelcontextprotocol/sdk/types.js";
import type { ScopeConfig } from "./config.js";
import { CallLog, redact, DEFAULT_REDACT } from "./log.js";
import { Policy } from "./policy.js";
import { connectUpstream, listAllTools, VERSION } from "./upstream.js";

const say = (msg: string) => process.stderr.write(`[mcp-scope] ${msg}\n`);

const refuse = (text: string): CallToolResult => ({
  content: [{ type: "text", text: `mcp-scope: ${text}` }],
  isError: true,
});

export async function runProxy(config: ScopeConfig, command: string, args: string[]) {
  const policy = new Policy(config);
  const log = new CallLog(config.log);
  const timeout = Number(process.env.MCP_SCOPE_TIMEOUT_MS ?? 300_000);

  const upstream = await connectUpstream(command, args);
  const info = upstream.getServerVersion();

  const server = new Server(
    { name: info?.name ?? "mcp-scope", version: info?.version ?? VERSION },
    {
      capabilities: { tools: { listChanged: true } },
      ...(upstream.getInstructions() ? { instructions: upstream.getInstructions() } : {}),
    },
  );

  // The tools as the agent sees them, refreshed on every list.
  const shownTools = new Map<string, Tool>();
  const refresh = async () => {
    shownTools.clear();
    for (const t of await listAllTools(upstream)) {
      if (policy.isAllowed(t.name)) shownTools.set(t.name, policy.present(t));
    }
    return [...shownTools.values()];
  };

  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: await refresh() }));

  server.setRequestHandler(CallToolRequestSchema, async (req, extra) => {
    const tool = req.params.name;
    const input = req.params.arguments;
    const checked = policy.check(tool, input);

    if (!checked.ok) {
      const decision = policy.isAllowed(tool) ? "rejected" : "blocked";
      log.write({ tool, decision, reasons: checked.reasons, args: input });
      return refuse(checked.reasons.join("; "));
    }

    let decision: "allowed" | "approved" = "allowed";
    if (policy.needsApproval(tool)) {
      // Don't ask a person to approve a call that can't work.
      if (!shownTools.has(tool)) await refresh();
      const required = (shownTools.get(tool)?.inputSchema.required ?? []) as string[];
      const missing = required.filter((k) => !(k in (input ?? {})));
      if (missing.length) {
        const reasons = [`missing required argument${missing.length > 1 ? "s" : ""}: ${missing.join(", ")}`];
        log.write({ tool, decision: "rejected", reasons, args: input });
        return refuse(reasons[0]);
      }
      if (!server.getClientCapabilities()?.elicitation) {
        log.write({ tool, decision: "unapproved", reasons: ["client cannot ask for approval"], args: checked.args });
        return refuse(
          `"${tool}" needs a person's approval, and this client can't ask for it (no elicitation support). ` +
            `Use a client that supports elicitation, or take the tool off the approve list.`,
        );
      }
      const shown = JSON.stringify(redact(checked.args, [...DEFAULT_REDACT, ...(config.log?.redact ?? [])]), null, 2);
      let answer;
      try {
        answer = await server.elicitInput(
          {
            mode: "form",
            message: `Approve this call?\n\nTool: ${tool}\nArguments:\n${shown}`,
            requestedSchema: { type: "object", properties: {} },
          },
          { signal: extra.signal, timeout },
        );
      } catch (err) {
        log.write({ tool, decision: "unapproved", reasons: [String(err)], args: checked.args });
        return refuse(`approval for "${tool}" failed: ${String(err)}`);
      }
      if (answer.action !== "accept") {
        log.write({ tool, decision: "declined", reasons: [answer.action], args: checked.args });
        const what = answer.action === "decline" ? "A person declined" : "The approval prompt was dismissed without a yes for";
        return refuse(`${what} the call to "${tool}". Don't retry it without asking them.`);
      }
      decision = "approved";
    }

    const started = Date.now();
    try {
      const result = (await upstream.callTool({ name: tool, arguments: checked.args }, undefined, {
        signal: extra.signal,
        timeout,
        resetTimeoutOnProgress: true,
      })) as CallToolResult;
      log.write({
        tool,
        decision,
        args: checked.args,
        ...(checked.overridden.length ? { overridden: checked.overridden } : {}),
        ms: Date.now() - started,
        is_error: Boolean(result.isError),
        result_chars: JSON.stringify(result.content ?? []).length,
      });
      return result;
    } catch (err) {
      log.write({ tool, decision, args: checked.args, ms: Date.now() - started, error: String(err) });
      return refuse(`upstream error in "${tool}": ${err instanceof Error ? err.message : String(err)}`);
    }
  });

  upstream.setNotificationHandler(ToolListChangedNotificationSchema, async () => {
    await server.sendToolListChanged();
  });

  const shutdown = async () => {
    await upstream.close().catch(() => {});
    process.exit(0);
  };
  upstream.onclose = () => {
    say("upstream server exited");
    process.exit(0);
  };
  server.onclose = () => void shutdown();
  // The client closing our stdin means it's done with us.
  process.stdin.on("end", () => void shutdown());
  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());

  await server.connect(new StdioServerTransport());
  const all = await listAllTools(upstream);
  say(`serving ${(await refresh()).length} of ${all.length} tools from ${info?.name ?? command}`);
}
