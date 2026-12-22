import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  CallToolResultSchema,
  ListToolsRequestSchema,
  ToolListChangedNotificationSchema,
  type CallToolResult,
  type Tool,
} from "@modelcontextprotocol/sdk/types.js";
import type { ScopeConfig } from "./config.js";
import { CallLog, redact, DEFAULT_REDACT } from "./log.js";
import { isReadOnly, NO_MARKS, Policy } from "./policy.js";
import { connectUpstream, disconnect, listAllTools, sessionLost, VERSION, type Target } from "./upstream.js";

const say = (msg: string) => process.stderr.write(`[mcp-scope] ${msg}\n`);

const refuse = (text: string): CallToolResult => ({
  content: [{ type: "text", text: `mcp-scope: ${text}` }],
  isError: true,
});

export async function runProxy(config: ScopeConfig, target: Target) {
  const policy = new Policy(config);
  const log = new CallLog(config.log);
  const timeout = Number(process.env.MCP_SCOPE_TIMEOUT_MS ?? 300_000);

  let upstream = await connectUpstream(target);
  let closing = false;
  // The tools as the agent sees them, refreshed on every list.
  let shownTools = new Map<string, Tool>();
  let again: Promise<void> | undefined;
  // Closing a connection cuts off whatever is still waiting on it, so an old one closes after its last answer.
  const waiting = new Map<typeof upstream, number>();
  const settle = (c: typeof upstream, by: number) => {
    const n = (waiting.get(c) ?? 0) + by;
    if (n > 0) return void waiting.set(c, n);
    waiting.delete(c);
    if (c !== upstream) void c.close().catch(() => {});
  };

  const watch = (c: typeof upstream) => {
    c.setNotificationHandler(ToolListChangedNotificationSchema, async () => {
      shownTools = new Map(); // the marks may have changed too, so read them again before the next call
      await server.sendToolListChanged();
    });
    c.onclose = () => {
      if (closing || c !== upstream) return;
      say("upstream server exited");
      process.exit(0);
    };
  };

  const use = async <T>(c: typeof upstream, what: (c: typeof upstream) => Promise<T>): Promise<T> => {
    settle(c, 1);
    try {
      return await what(c);
    } finally {
      settle(c, -1);
    }
  };

  /** Ask the server something. If it forgot the session, it didn't act on the request, so connect again and ask once more. */
  const ask = async <T>(what: (c: typeof upstream) => Promise<T>): Promise<T> => {
    const used = upstream;
    try {
      return await use(used, what);
    } catch (err) {
      if (!("url" in target) || !sessionLost(err)) throw err;
      if (used === upstream) {
        again ??= (async () => {
          const fresh = await connectUpstream(target);
          upstream = fresh;
          watch(fresh);
          settle(used, 0); // close it now if nothing is waiting on it
          say("the server lost the session, connected again");
        })().finally(() => (again = undefined));
        await again;
      }
      return use(upstream, what);
    }
  };

  const info = upstream.getServerVersion();

  const server = new Server(
    { name: info?.name ?? "mcp-scope", version: info?.version ?? VERSION },
    {
      capabilities: { tools: { listChanged: true } },
      ...(upstream.getInstructions() ? { instructions: upstream.getInstructions() } : {}),
    },
  );

  const refresh = async () => {
    const next = new Map<string, Tool>();
    for (const t of await ask(listAllTools)) {
      if (policy.isAllowed(t.name, t)) next.set(t.name, policy.present(t));
    }
    shownTools = next;
    return [...next.values()];
  };

  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: await refresh() }));

  server.setRequestHandler(CallToolRequestSchema, async (req, extra) => {
    const tool = req.params.name;
    const input = req.params.arguments;
    // read_only and approve_destructive go by the server's marks, so make sure we have them.
    if (policy.needsMarks(tool) && !shownTools.has(tool)) await refresh();
    const checked = policy.check(tool, input, shownTools.get(tool));

    if (!checked.ok) {
      const decision = policy.isAllowed(tool, shownTools.get(tool)) ? "rejected" : "blocked";
      log.write({ tool, decision, reasons: checked.reasons, args: input });
      return refuse(checked.reasons.join("; "));
    }

    let decision: "allowed" | "approved" = "allowed";
    if (policy.needsApproval(tool, shownTools.get(tool), checked.args)) {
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
      // A plain request, not callTool: callTool also checks structuredContent against the
      // tool's outputSchema and throws on a mismatch, which would turn a reply the client
      // could have used into an error. The result goes back exactly as the server sent it;
      // checking it is the client's call, as it is without mcp-scope in between.
      const result = (await ask((c) =>
        c.request({ method: "tools/call", params: { name: tool, arguments: checked.args } }, CallToolResultSchema, {
          signal: extra.signal,
          timeout,
          resetTimeoutOnProgress: true,
        }),
      )) as CallToolResult;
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

  const shutdown = async () => {
    if (closing) return;
    closing = true;
    await disconnect(upstream);
    process.exit(0);
  };
  watch(upstream);
  server.onclose = () => void shutdown();
  // The client closing our stdin means it's done with us.
  process.stdin.on("end", () => void shutdown());
  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());

  await server.connect(new StdioServerTransport());
  const all = await ask(listAllTools);
  const shown = await refresh();
  say(`serving ${shown.length} of ${all.length} tools from ${info?.name ?? "the server"}`);
  if (config.tools?.read_only && !all.some(isReadOnly)) say(NO_MARKS);
}
