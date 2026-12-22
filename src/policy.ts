import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import type { Limit, ScopeConfig } from "./config.js";
import { folders, isWithin } from "./within.js";

/** Turn a pattern like "get_*" into a case-sensitive, whole-name regex. */
export function globToRegExp(glob: string, flags = ""): RegExp {
  const body = glob
    .split("")
    .map((ch) => (ch === "*" ? ".*" : ch === "?" ? "." : ch.replace(/[.+^${}()|[\]\\]/g, "\\$&")))
    .join("");
  return new RegExp(`^${body}$`, flags);
}

export const matchesAny = (name: string, patterns: string[] | undefined, flags = "") =>
  (patterns ?? []).some((p) => globToRegExp(p, flags).test(name));

/** Find the entry for a tool in a lock/limit map. Exact names win over patterns. */
function entryFor<T>(map: Record<string, T> | undefined, tool: string): T | undefined {
  if (!map) return undefined;
  if (Object.prototype.hasOwnProperty.call(map, tool)) return map[tool];
  for (const [pattern, value] of Object.entries(map)) {
    if (pattern.includes("*") || pattern.includes("?")) {
      if (globToRegExp(pattern).test(tool)) return value;
    }
  }
  return undefined;
}

/**
 * Whether a tool may destroy or overwrite something, by the server's own annotations.
 * MCP's defaults apply: a tool not marked read-only, and not marked as non-destructive, counts.
 * A tool we haven't seen counts too.
 */
export function isDestructive(t: Tool | undefined): boolean {
  if (!t) return true;
  const a = t.annotations;
  if (a?.readOnlyHint === true) return false;
  return a?.destructiveHint !== false;
}

/**
 * Whether the server marks a tool read-only. Only a clear yes counts: a tool with no mark,
 * or one we haven't seen, doesn't.
 */
export const isReadOnly = (t: Tool | undefined): boolean => t?.annotations?.readOnlyHint === true;

export const NO_MARKS =
  "this server doesn't mark any tool read-only, so read_only hides them all. List the tools you want under tools.allow instead.";

export class Policy {
  constructor(readonly config: ScopeConfig) {}

  /** Pass the tool itself when you have it: under read_only, one we haven't seen isn't allowed. */
  isAllowed(tool: string, t?: Tool): boolean {
    return this.nameAllowed(tool) && !this.hiddenByReadOnly(tool, t);
  }

  /** Allowed by name, but hidden because the server doesn't mark it read-only. */
  hiddenByReadOnly(tool: string, t?: Tool): boolean {
    return this.config.tools?.read_only === true && this.nameAllowed(tool) && !isReadOnly(t);
  }

  /** Whether a rule for this tool reads the server's own marks, so a call can't be judged before the tool is known. */
  needsMarks(tool: string): boolean {
    return this.nameAllowed(tool) && (this.config.approve_destructive === true || this.config.tools?.read_only === true);
  }

  private nameAllowed(tool: string): boolean {
    const allow = this.config.tools?.allow;
    if (allow && !matchesAny(tool, allow)) return false;
    if (matchesAny(tool, this.config.tools?.deny)) return false;
    return true;
  }

  /** The safe values for a tool under approve_unless, if it has an entry. */
  safeValues(tool: string): Record<string, unknown[]> | undefined {
    return entryFor(this.config.approve_unless, tool);
  }

  /**
   * Pass the tool itself when you have it, so approve_destructive can read its annotations,
   * and the call's arguments when you have them, for approve_unless. Without arguments a
   * tool under approve_unless counts as needing approval, which is the safe answer.
   */
  needsApproval(tool: string, t?: Tool, args?: Record<string, unknown>): boolean {
    if (matchesAny(tool, this.config.approve)) return true;
    const safe = this.safeValues(tool);
    // approve_unless decides for the tools it names, ahead of approve_destructive: a tool that
    // does both reads and writes is marked destructive as a whole, and this is how you let its
    // reads through.
    if (safe) {
      return !Object.entries(safe).every(
        ([arg, values]) =>
          args !== undefined &&
          Object.prototype.hasOwnProperty.call(args, arg) &&
          values.some((v) => JSON.stringify(v) === JSON.stringify(args[arg])),
      );
    }
    return this.config.approve_destructive === true && isDestructive(t);
  }

  /** How the approval rule reads for one tool, for descriptions and inspect. */
  approvalNote(tool: string, t?: Tool): string | undefined {
    const safe = this.safeValues(tool);
    if (matchesAny(tool, this.config.approve) || (!safe && this.needsApproval(tool, t))) return "needs approval";
    if (!safe) return undefined;
    const when = Object.entries(safe)
      .map(([arg, values]) => `${arg} is ${values.map((v) => JSON.stringify(v)).join(" or ")}`)
      .join(" and ");
    return `needs approval unless ${when}`;
  }

  locks(tool: string): Record<string, unknown> {
    return entryFor(this.config.lock, tool) ?? {};
  }

  limits(tool: string): Record<string, Limit> {
    return entryFor(this.config.limit, tool) ?? {};
  }

  /**
   * The tool as the agent sees it: locked arguments are removed from the schema,
   * limits are written into it, and approval is noted in the description.
   */
  present(tool: Tool): Tool {
    const locked = Object.keys(this.locks(tool.name));
    const limits = this.limits(tool.name);
    const schema = structuredClone(tool.inputSchema) as Tool["inputSchema"];
    const props = { ...(schema.properties ?? {}) } as Record<string, Record<string, unknown>>;

    for (const key of locked) delete props[key];
    for (const [key, lim] of Object.entries(limits)) {
      if (!props[key] || locked.includes(key)) continue;
      const p = { ...props[key] };
      if (lim.min !== undefined) p.minimum = lim.min;
      if (lim.max !== undefined) p.maximum = lim.max;
      if (lim.enum !== undefined) p.enum = lim.enum;
      if (lim.pattern !== undefined) p.pattern = lim.pattern;
      if (lim.within !== undefined) {
        const note = `Must be inside ${folders(lim.within).join(" or ")}.`;
        p.description = p.description ? `${p.description} ${note}` : note;
      }
      props[key] = p;
    }
    schema.properties = props;
    if (Array.isArray(schema.required)) {
      schema.required = schema.required.filter((r) => !locked.includes(r));
    }

    let description = tool.description;
    const note = this.approvalNote(tool.name, tool);
    if (note) {
      const rule =
        note === "needs approval"
          ? "A person must approve each call to this tool before it runs."
          : `A person must approve each call to this tool before it runs, ${note.replace("needs approval ", "")}.`;
      description = `${description ?? ""}${description ? "\n\n" : ""}${rule}`;
    }
    return { ...tool, inputSchema: schema, ...(description !== undefined ? { description } : {}) };
  }

  /** Check a call. Returns the arguments to forward, or the reasons it can't run. */
  check(
    tool: string,
    args: Record<string, unknown> | undefined,
    t?: Tool,
  ): { ok: true; args: Record<string, unknown>; overridden: string[] } | { ok: false; reasons: string[] } {
    if (!this.isAllowed(tool, t)) {
      const why = this.hiddenByReadOnly(tool, t) ? " (read-only: only tools the server marks read-only can run)" : "";
      return { ok: false, reasons: [`tool "${tool}" is not available${why}`] };
    }

    const input = { ...(args ?? {}) };
    const locks = this.locks(tool);
    const overridden = Object.keys(locks).filter(
      (k) => k in input && JSON.stringify(input[k]) !== JSON.stringify(locks[k]),
    );
    const out = { ...input, ...locks };

    const reasons: string[] = [];
    for (const [key, lim] of Object.entries(this.limits(tool))) {
      if (key in locks || !(key in out)) continue;
      const v = out[key];
      if (lim.min !== undefined || lim.max !== undefined) {
        if (typeof v !== "number" || Number.isNaN(v)) {
          reasons.push(`${key} must be a number`);
          continue;
        }
        if (lim.min !== undefined && v < lim.min) reasons.push(`${key} must be at least ${lim.min} (got ${v})`);
        if (lim.max !== undefined && v > lim.max) reasons.push(`${key} must be at most ${lim.max} (got ${v})`);
      }
      if (lim.enum !== undefined && !lim.enum.some((e) => JSON.stringify(e) === JSON.stringify(v))) {
        reasons.push(`${key} must be one of ${lim.enum.map((e) => JSON.stringify(e)).join(", ")} (got ${JSON.stringify(v)})`);
      }
      if (lim.pattern !== undefined && (typeof v !== "string" || !new RegExp(lim.pattern).test(v))) {
        reasons.push(`${key} must match /${lim.pattern}/`);
      }
      if (lim.within !== undefined && (typeof v !== "string" || !isWithin(v, lim.within))) {
        reasons.push(`${key} must be inside ${folders(lim.within).join(" or ")} (got ${JSON.stringify(v)})`);
      }
    }
    if (reasons.length) return { ok: false, reasons };
    return { ok: true, args: out, overridden };
  }
}
