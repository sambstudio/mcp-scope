import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import type { ScopeConfig } from "./config.js";
import { checkNames, missingNote } from "./names.js";
import { describePermit, loadPermit, WorkPermits } from "./permit.js";
import { isReadOnly, NO_MARKS, Policy } from "./policy.js";
import { connectUpstream, disconnect, estimateTokens, fill, listAllTools, type Target } from "./upstream.js";

export const nameOf = (t: Target) => ("url" in t ? new URL(fill(t.url)).host : t.command);

const n = (x: number) => x.toLocaleString("en-US");

export function report(tools: Tool[], config: ScopeConfig, label: string, configPath?: string): string {
  const policy = new Policy(config);
  const permits = config.permit ? new WorkPermits({ permits: config.permit.files.map(loadPermit), always: config.permit.always }) : undefined;
  const kept = tools.filter((t) => policy.isAllowed(t.name, t) && permits?.kind(t.name, t) !== "none");
  const presented = [...kept.map((t) => policy.present(t)), ...(permits?.tools() ?? [])];
  const before = estimateTokens(tools);
  const after = estimateTokens(presented);
  const cut = before ? Math.round((1 - after / before) * 100) : 0;

  const lines: string[] = [];
  lines.push(`${label}: ${tools.length} tools, ~${n(before)} tokens of tool definitions`);
  if (configPath) {
    lines.push(`With ${configPath}: ${kept.length} tools, ~${n(after)} tokens (${cut > 0 ? "-" : cut < 0 ? "+" : ""}${Math.abs(cut)}%)`);
  } else {
    lines.push("No config found: every tool is passed through. Run `npx @sambstudio/mcp-scope init -- <server>` to write one.");
  }
  if (config.tools?.read_only && tools.length && !tools.some(isReadOnly)) lines.push(`Note: ${NO_MARKS}`);
  const { errors, missing } = checkNames(config, tools);
  for (const e of errors) lines.push(`Error: ${e} mcp-scope won't start until this is fixed.`);
  if (missing.length) lines.push(`Note: ${missingNote(missing)}`);
  lines.push("");

  const width = Math.min(40, Math.max(4, ...tools.map((t) => t.name.length)));
  for (const t of tools) {
    const notes: string[] = [];
    if (policy.hiddenByReadOnly(t.name, t)) notes.push("hidden: not marked read-only");
    else if (!policy.isAllowed(t.name, t)) notes.push("hidden");
    else if (permits?.kind(t.name, t) === "none") notes.push("hidden: on no work permit");
    else {
      notes.push("shown");
      const locks = Object.keys(policy.locks(t.name));
      if (locks.length) notes.push(`locked: ${locks.join(", ")}`);
      const limits = Object.keys(policy.limits(t.name));
      if (limits.length) notes.push(`limited: ${limits.join(", ")}`);
      const approval = policy.approvalNote(t.name, t);
      if (approval) notes.push(approval);
      const kind = permits?.kind(t.name, t);
      if (kind === "permit") notes.push("needs a work permit");
      if (kind === "always") notes.push("works without a permit");
    }
    lines.push(`  ${t.name.padEnd(width)}  ${notes.join(" · ")}`);
  }
  for (const p of permits?.permits.values() ?? []) lines.push("", `Work permit "${p.name}"`, ...describePermit(p).split("\n").map((l) => (l ? `  ${l}` : l)));
  lines.push("");
  lines.push("Tokens are an estimate (characters / 4) of the tool definitions a client sends the model on every turn.");
  return lines.join("\n");
}

export function starterConfig(tools: Tool[], label: string): string {
  const out: string[] = [];
  out.push(`# mcp-scope config for ${label}`);
  out.push(`# ${tools.length} tools found. Delete the ones the agent doesn't need.`);
  out.push("");
  out.push("tools:");
  out.push("  allow:");
  const width = Math.min(36, Math.max(...tools.map((t) => t.name.length), 0));
  for (const t of tools) {
    let first = (t.description ?? "").split(/[\r\n\u0085\u2028\u2029]/)[0].trim();
    if (first.length > 72) first = first.slice(0, 72).replace(/\s+\S*$/, "") + "...";
    out.push(`    - ${first ? `${t.name.padEnd(width)}  # ${first}` : t.name}`);
  }
  out.push("  # deny: [\"delete_*\"]");
  const marked = tools.filter(isReadOnly).length;
  if (marked) out.push(`  # read_only: true  # keep only the ones the server marks read-only (${marked} of ${tools.length})`);
  out.push("");
  out.push("# Fixed arguments. The agent never sees them and can't change them.");
  out.push("# lock:");
  out.push("#   some_tool:");
  out.push("#     region: EMEA");
  out.push("");
  out.push("# Bounds on arguments the agent does set.");
  out.push("# limit:");
  out.push("#   some_tool:");
  out.push("#     row_limit: { max: 500 }");
  out.push("");
  out.push("# Tools a person has to approve before each call (needs a client with elicitation).");
  out.push("# approve: [\"create_*\", \"send_*\"]");
  out.push("");
  out.push("log:");
  out.push("  file: ./mcp-scope.jsonl");
  return out.join("\n") + "\n";
}

export async function runInspect(config: ScopeConfig, target: Target, configPath?: string) {
  const client = await connectUpstream(target);
  try {
    const tools = await listAllTools(client);
    const info = client.getServerVersion();
    const label = info ? `${info.name} ${info.version}` : nameOf(target);
    process.stdout.write(report(tools, config, label, configPath) + "\n");
    if (checkNames(config, tools).errors.length) process.exitCode = 1;
  } finally {
    await disconnect(client);
  }
}

export async function runInit(target: Target) {
  const client = await connectUpstream(target);
  try {
    const tools = await listAllTools(client);
    const info = client.getServerVersion();
    process.stdout.write(starterConfig(tools, info ? `${info.name} ${info.version}` : nameOf(target)));
  } finally {
    await disconnect(client);
  }
}
