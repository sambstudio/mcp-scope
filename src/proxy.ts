import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import {
  CallToolRequestSchema,
  CallToolResultSchema,
  ElicitationCompleteNotificationSchema,
  ElicitRequestSchema,
  ElicitResultSchema,
  ErrorCode,
  ListToolsRequestSchema,
  McpError,
  ToolListChangedNotificationSchema,
  type CallToolResult,
  type Tool,
} from "@modelcontextprotocol/sdk/types.js";
import { AppTransport } from "./app.js";
import type { ScopeConfig } from "./config.js";
import { CallLog, redact, DEFAULT_REDACT } from "./log.js";
import { checkNames, missingNote } from "./names.js";
import { approvalText, describePermit, END, loadPermit, REQUEST, WorkPermits } from "./permit.js";
import { isReadOnly, NO_MARKS, Policy } from "./policy.js";
import { approvalQuestion, howLong } from "./question.js";
import { connectUpstream, disconnect, listAllTools, sessionLost, VERSION, type Target } from "./upstream.js";

const say = (msg: string) => process.stderr.write(`[mcp-scope] ${msg}\n`);

const refuse = (text: string): CallToolResult => ({
  content: [{ type: "text", text: `mcp-scope: ${text}` }],
  isError: true,
});

/**
 * Ask a person, with a choice they have to make. A question with nothing to fill in isn't enough: Codex in full
 * access mode says yes to those by itself, and nobody sees them. It says no to one that needs an answer.
 * Only an accept that carries our own yes counts, so a client that accepts without showing the choice doesn't pass.
 */
async function askPerson(server: Server, message: string, title: string, yes: string, options: { signal: AbortSignal; timeout: number }) {
  const no = "No";
  const reply = await server.elicitInput(
    {
      mode: "form",
      message,
      requestedSchema: { type: "object", properties: { answer: { type: "string", title, enum: [no, yes] } }, required: ["answer"] },
    },
    options,
  );
  if (reply.action !== "accept") return reply.action;
  if (reply.content?.answer === yes) return "yes";
  return reply.content?.answer === no ? "decline" : "no answer";
}
const NO_ANSWER = "the app said yes without the person's answer";
/** The question ran out of time. A cancelled one carries the same code, so check that nobody called it off. */
const ranOut = (err: unknown, signal: AbortSignal) => !signal.aborted && err instanceof McpError && err.code === ErrorCode.RequestTimeout;

export async function runProxy(config: ScopeConfig, target: Target) {
  const policy = new Policy(config);
  const log = new CallLog(config.log);
  const timeout = Number(process.env.MCP_SCOPE_TIMEOUT_MS ?? 300_000);
  // Read once, here: changing the files while we run changes nothing.
  const permits = config.permit
    ? new WorkPermits({ permits: config.permit.files.map(loadPermit), always: config.permit.always }, (id, p, why) =>
        log.write({ tool: p.name, decision: "permit_ended", permit: id, reasons: [why] }),
      )
    : undefined;
  let asking = false;

  // A server that asks a person before it acts has to know whether it can. If mcp-scope kept that
  // to itself, the server would take it that nobody can be asked, and some then act without asking.
  const app = new AppTransport();
  const { elicitation } = await app.capabilities();

  let upstream = await connectUpstream(target, { elicitation });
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
    if (elicitation) {
      // The server's own questions go to the person as they are, and so do the answers coming back.
      c.setRequestHandler(ElicitRequestSchema, (req, extra) =>
        server.request({ method: "elicitation/create", params: req.params }, ElicitResultSchema, { signal: extra.signal, timeout }),
      );
      c.setNotificationHandler(ElicitationCompleteNotificationSchema, (n) => server.notification(n));
    }
    c.onclose = () => {
      if (closing || c !== upstream) return;
      permits?.end("the server exited");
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
          const fresh = await connectUpstream(target, { elicitation });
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
      if (!policy.isAllowed(t.name, t)) continue;
      const kind = permits?.kind(t.name, t);
      if (kind === "none" || (permits && (t.name === REQUEST || t.name === END))) continue;
      const shown = policy.present(t);
      if (kind === "permit") shown.description = `${shown.description ?? ""}${shown.description ? "\n\n" : ""}Needs a work permit.`;
      next.set(t.name, shown);
    }
    shownTools = next;
    return [...next.values(), ...(permits?.tools() ?? [])];
  };

  const requestPermit = async (args: Record<string, unknown> | undefined, signal: AbortSignal): Promise<CallToolResult> => {
    const p = permits!.permits.get(String(args?.permit));
    const no = (decision: "rejected" | "unapproved" | "declined", why: string, text = why) => {
      log.write({ tool: REQUEST, decision, reasons: [why], args });
      return refuse(text);
    };
    if (!p) return no("rejected", `there is no work permit with that name. Use one of: ${[...permits!.permits.keys()].join(", ")}`);
    if (!server.getClientCapabilities()?.elicitation)
      return no("unapproved", "client cannot ask for approval", "a person has to approve the work permit, and this client can't ask them (no elicitation support)");
    if (asking) return no("rejected", "a work permit is already waiting for a person");
    asking = true;
    try {
      const answer = await askPerson(server, approvalText(p, args?.reason), "Approve this work permit?", "Yes, approve it", { signal, timeout });
      if (answer === "no answer") return no("unapproved", NO_ANSWER, `the work permit isn't approved: ${NO_ANSWER}`);
      if (answer !== "yes") return no("declined", answer, "The work permit was not approved. Don't ask again unless a person tells you to.");
    } catch (err) {
      const late = `nobody answered in ${howLong(timeout)}`;
      if (ranOut(err, signal)) return no("unapproved", late, `the work permit isn't approved: ${late}. Don't ask again unless a person tells you to.`);
      return no("unapproved", String(err), `asking for the work permit failed: ${String(err)}`);
    } finally {
      asking = false;
    }
    const id = permits!.start(p);
    log.write({ tool: REQUEST, decision: "permit_approved", permit: id, args: { ...args, terms: p } });
    return { content: [{ type: "text", text: `Approved. Work permit ${id} is in force.\n\n${describePermit(p)}\n\nHand it back with ${END} when the job is done.` }] };
  };

  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: await refresh() }));

  server.setRequestHandler(CallToolRequestSchema, async (req, extra) => {
    const tool = req.params.name;
    const input = req.params.arguments;
    if (permits && tool === REQUEST) return requestPermit(input, extra.signal);
    if (permits && tool === END) {
      const id = permits.current() && permits.end("handed back");
      return { content: [{ type: "text", text: id ? `Work permit ${id} is closed.` : "No work permit is in force." }] };
    }
    // read_only and approve_destructive go by the server's marks, so make sure we have them.
    if ((permits || policy.needsMarks(tool)) && !shownTools.has(tool)) await refresh();
    const checked = policy.check(tool, input, shownTools.get(tool));

    if (!checked.ok) {
      const decision = policy.isAllowed(tool, shownTools.get(tool)) ? "rejected" : "blocked";
      log.write({ tool, decision, reasons: checked.reasons, args: input });
      return refuse(checked.reasons.join("; "));
    }

    let decision: "allowed" | "approved" | "permitted" = "allowed";
    let permit: string | undefined;
    if (permits) {
      const v = permits.use(tool, checked.args, shownTools.get(tool), Object.keys(policy.locks(tool)));
      if (!v.ok) {
        log.write({ tool, decision: "rejected", reasons: v.reasons, args: checked.args });
        return refuse(v.reasons.join("; "));
      }
      if (v.permit) [decision, permit] = ["permitted", v.permit];
    }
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
      const shown = redact(checked.args, [...DEFAULT_REDACT, ...(config.log?.redact ?? [])]) as Record<string, unknown>;
      let answer;
      try {
        // In a code block, because some apps format the message: VS Code shows a link's label and hides its address.
        // The arguments can't close the block early. In JSON a new line inside a value is written \n.
        answer = await askPerson(server, approvalQuestion(tool, shown, shownTools.get(tool)?.inputSchema), "Run it?", "Yes, run it", {
          signal: extra.signal,
          timeout,
        });
      } catch (err) {
        if (ranOut(err, extra.signal)) {
          const late = `nobody answered in ${howLong(timeout)}`;
          log.write({ tool, decision: "unapproved", reasons: [late], args: checked.args });
          return refuse(`The call to "${tool}" didn't run: it needs a person's yes, and ${late}. Don't retry it without asking them.`);
        }
        log.write({ tool, decision: "unapproved", reasons: [String(err)], args: checked.args });
        return refuse(`approval for "${tool}" failed: ${String(err)}`);
      }
      if (answer === "no answer") {
        log.write({ tool, decision: "unapproved", reasons: [NO_ANSWER], args: checked.args });
        return refuse(`"${tool}" needs a person's approval, and ${NO_ANSWER}. Use an app that shows the question and lets them pick.`);
      }
      if (answer !== "yes") {
        log.write({ tool, decision: "declined", reasons: [answer], args: checked.args });
        const what = answer === "decline" ? "The answer was no to" : "The approval prompt was dismissed without a yes for";
        return refuse(
          `${what} the call to "${tool}". Don't retry it without asking them.` +
            " If they never saw a question, the app answered for them: check its approval, full access or autopilot setting.",
        );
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
        ...(permit ? { permit } : {}),
        args: checked.args,
        ...(checked.overridden.length ? { overridden: checked.overridden } : {}),
        ms: Date.now() - started,
        is_error: Boolean(result.isError),
        result_chars: JSON.stringify(result.content ?? []).length,
      });
      return result;
    } catch (err) {
      log.write({ tool, decision, ...(permit ? { permit } : {}), args: checked.args, ms: Date.now() - started, error: String(err) });
      // The server wants the person to open a page first. The app needs the error as sent to show it.
      if (err instanceof McpError && err.code === ErrorCode.UrlElicitationRequired) throw err;
      return refuse(`upstream error in "${tool}": ${err instanceof Error ? err.message : String(err)}`);
    }
  });

  const shutdown = async () => {
    if (closing) return;
    closing = true;
    permits?.end("the app closed");
    await disconnect(upstream);
    process.exit(0);
  };
  watch(upstream);
  server.onclose = () => void shutdown();
  // The client closing our stdin means it's done with us.
  process.stdin.on("end", () => void shutdown());
  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());

  // Before the app hears from us: a rule with a misspelled name protects nothing, so don't serve without it.
  const all = await ask(listAllTools);
  const { errors, missing } = checkNames(config, all);
  if (errors.length) {
    closing = true;
    await disconnect(upstream);
    throw new Error(`not started, because a rule in the config wouldn't apply.\n  ${errors.join("\n  ")}`);
  }

  await server.connect(app);
  if (process.stdin.readableEnded) return void shutdown(); // it left while the server was starting
  const shown = await refresh();
  say(`serving ${shown.length} of ${all.length} tools from ${info?.name ?? "the server"}`);
  if (config.tools?.read_only && !all.some(isReadOnly)) say(NO_MARKS);
  if (missing.length) say(missingNote(missing));
}
