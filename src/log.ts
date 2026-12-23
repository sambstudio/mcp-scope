import { appendFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { matchesAny } from "./policy.js";

export const DEFAULT_REDACT = ["*token*", "*secret*", "*password*", "*api_key*", "*apikey*", "authorization", "cookie"];

export type Decision = "allowed" | "blocked" | "rejected" | "approved" | "declined" | "unapproved" | "permitted" | "permit_approved" | "permit_ended";

export type Entry = {
  ts: string;
  tool: string;
  decision: Decision;
  /** The work permit the call ran under. */
  permit?: string;
  reasons?: string[];
  args?: unknown;
  overridden?: string[];
  ms?: number;
  is_error?: boolean;
  result_chars?: number;
  error?: string;
};

export function redact(value: unknown, patterns: string[]): unknown {
  if (Array.isArray(value)) return value.map((v) => redact(v, patterns));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = matchesAny(k, patterns, "i") ? "[redacted]" : redact(v, patterns);
    }
    return out;
  }
  return value;
}

export class CallLog {
  private file?: string;
  private patterns: string[];
  private withArgs: boolean;

  constructor(opts: { file?: string; redact?: string[]; args?: boolean } = {}) {
    this.file = opts.file ? resolve(opts.file) : undefined;
    this.patterns = [...DEFAULT_REDACT, ...(opts.redact ?? [])];
    this.withArgs = opts.args ?? true;
    if (this.file) mkdirSync(dirname(this.file), { recursive: true });
  }

  write(entry: Omit<Entry, "ts">): Entry {
    const e: Entry = { ts: new Date().toISOString(), ...entry };
    if (!this.withArgs) delete e.args;
    else if (e.args !== undefined) e.args = redact(e.args, this.patterns);
    if (this.file) appendFileSync(this.file, JSON.stringify(e) + "\n", { mode: 0o600 });
    return e;
  }
}
