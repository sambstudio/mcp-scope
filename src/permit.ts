import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { extname } from "node:path";
import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import { parse as parseYaml } from "yaml";
import type { Limit } from "./config.js";
import { globToRegExp, isReadOnly } from "./policy.js";
import { folders, isWithin } from "./within.js";

/** A limit on one value, plus total: the most it may add up to over the whole job. */
export type Rule = Limit & { total?: number };
/** Argument paths to rules, like "messages.*.linear.x". "any" lets every argument through. */
export type Rules = "any" | Record<string, Rule>;

export type WorkPermit = {
  work_permit: 1;
  name: string;
  job: string;
  machine: string;
  minutes: number;
  calls?: number;
  allow: Record<string, Rules>;
};

export type PermitConfig = { files: string[]; always?: Record<string, Rules> };

export const REQUEST = "request_work_permit";
export const END = "end_work_permit";
/** Longest a permit can run: one shift. */
export const MAX_MINUTES = 720;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const RULE_KEYS = ["min", "max", "enum", "pattern", "within", "total"];

export function validateRules(raw: unknown, where: string): Record<string, Rules> {
  const fail = (msg: string): never => {
    throw new Error(`${where}: ${msg}`);
  };
  if (!isObj(raw)) return fail("must map tool names to arguments");
  for (const [tool, rules] of Object.entries(raw)) {
    if (rules === "any") continue;
    if (!isObj(rules)) fail(`${tool} must map arguments to limits, or be "any"`);
    for (const [path, rule] of Object.entries(rules as object)) {
      const at = `${tool}.${path}`;
      if (path.split(".").some((s) => s === "")) fail(`${at}: empty part in the path`);
      if (!isObj(rule)) fail(`${at} must be an object (${RULE_KEYS.join(", ")}), or {} for any value`);
      const r = rule as Rule;
      for (const k of Object.keys(r)) if (!RULE_KEYS.includes(k)) fail(`${at}: unknown key "${k}"`);
      for (const k of ["min", "max", "total"] as const)
        if (r[k] !== undefined && !Number.isFinite(r[k])) fail(`${at}.${k} must be a number`);
      if (r.total !== undefined && r.total < 0) fail(`${at}.total can't be negative`);
      if (r.enum !== undefined && !Array.isArray(r.enum)) fail(`${at}.enum must be a list`);
      if (r.within !== undefined && typeof r.within !== "string" && !(Array.isArray(r.within) && r.within.every((w) => typeof w === "string")))
        fail(`${at}.within must be a folder path or a list of them`);
      if (r.pattern !== undefined) {
        try {
          if (typeof r.pattern !== "string") throw 0;
          new RegExp(r.pattern);
        } catch {
          fail(`${at}.pattern is not a valid regular expression`);
        }
      }
    }
  }
  return raw as Record<string, Rules>;
}

export function validatePermit(raw: unknown, where = "work permit"): WorkPermit {
  const fail = (msg: string): never => {
    throw new Error(`${where}: ${msg}`);
  };
  if (!isObj(raw)) return fail("must be an object");
  const known = ["work_permit", "name", "job", "machine", "minutes", "calls", "allow"];
  for (const k of Object.keys(raw)) if (!known.includes(k)) fail(`unknown key "${k}"`);
  if (raw.work_permit !== 1) fail("work_permit must be 1, the version of the format");
  if (typeof raw.name !== "string" || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(raw.name)) fail("name must be lowercase letters, numbers and dashes");
  for (const k of ["job", "machine"]) if (typeof raw[k] !== "string" || !(raw[k] as string).trim()) fail(`${k} must say something`);
  const m = raw.minutes;
  if (typeof m !== "number" || !(m > 0 && m <= MAX_MINUTES)) fail(`minutes must be more than 0 and at most ${MAX_MINUTES}`);
  if (raw.calls !== undefined && !(Number.isInteger(raw.calls) && (raw.calls as number) > 0)) fail("calls must be a whole number above 0");
  if (Object.keys(validateRules(raw.allow, `${where}: allow`)).length === 0) fail("allow is empty, so the permit allows nothing");
  return raw as unknown as WorkPermit;
}

export function loadPermit(path: string): WorkPermit {
  const text = readFileSync(path, "utf8");
  return validatePermit(extname(path) === ".json" ? JSON.parse(text) : parseYaml(text), path);
}

type Leaf = { path: string[]; value: unknown };

/** Every single value in the arguments, with where it sits. An empty list or object counts as one. */
function leaves(value: unknown, path: string[] = []): Leaf[] {
  if (value !== null && typeof value === "object") {
    const inside = Object.entries(value);
    if (inside.length) return inside.flatMap(([k, v]) => leaves(v, [...path, k]));
  }
  return [{ path, value }];
}

const covers = (rule: string[], path: string[]) => rule.length === path.length && rule.every((s, i) => s === "*" || s === path[i]);
/** An empty list or object is fine where the permit has a rule for what would go inside it. */
const coversEmpty = (rule: string[], leaf: Leaf) =>
  leaf.value !== null && typeof leaf.value === "object" && rule.length > leaf.path.length && covers(rule.slice(0, leaf.path.length), leaf.path);

/**
 * Check one call against a tool's rules. Everything not covered by a rule is refused, at every
 * depth, so a value the permit doesn't mention can't slip through inside a message.
 * Returns the reasons it can't run, and what it adds to each running total.
 */
export function checkRules(rules: Rules, args: Record<string, unknown>, locked: string[] = []) {
  const reasons: string[] = [];
  const adds: Record<string, number> = {};
  if (rules === "any") return { reasons, adds };
  const list = Object.entries(rules).map(([key, rule]) => ({ key, rule, path: key.split(".") }));

  // A limited argument left out would run on the server's default, which nobody approved.
  for (const top of new Set(list.filter((r) => Object.keys(r.rule).length).map((r) => r.path[0])))
    if (top !== "*" && !Object.prototype.hasOwnProperty.call(args, top)) reasons.push(`${top} must be given, because the permit limits it`);

  for (const leaf of leaves(args)) {
    if (leaf.path.length === 0) continue; // no arguments at all
    const at = leaf.path.join(".");
    const v = leaf.value;
    const hits = list.filter((r) => covers(r.path, leaf.path));
    if (!hits.length) {
      if (!locked.includes(leaf.path[0]) && !list.some((r) => coversEmpty(r.path, leaf))) reasons.push(`${at} isn't on the permit`);
      continue;
    }
    for (const { key, rule } of hits) {
      if (rule.min !== undefined || rule.max !== undefined || rule.total !== undefined) {
        if (typeof v !== "number" || !Number.isFinite(v)) {
          reasons.push(`${at} must be a number`);
          continue;
        }
        if (rule.min !== undefined && v < rule.min) reasons.push(`${at} must be at least ${rule.min} (got ${v})`);
        if (rule.max !== undefined && v > rule.max) reasons.push(`${at} must be at most ${rule.max} (got ${v})`);
        if (rule.total !== undefined) adds[key] = (adds[key] ?? 0) + Math.abs(v);
      }
      if (rule.enum !== undefined && !rule.enum.some((e) => JSON.stringify(e) === JSON.stringify(v)))
        reasons.push(`${at} must be ${rule.enum.map((e) => JSON.stringify(e)).join(" or ")} (got ${JSON.stringify(v)})`);
      if (rule.pattern !== undefined && (typeof v !== "string" || !new RegExp(rule.pattern).test(v))) reasons.push(`${at} must match /${rule.pattern}/`);
      if (rule.within !== undefined && (typeof v !== "string" || !isWithin(v, rule.within)))
        reasons.push(`${at} must be inside ${folders(rule.within).join(" or ")} (got ${JSON.stringify(v)})`);
    }
  }
  return { reasons, adds };
}

/** The entry for a tool, exact names first. The key matters: tools sharing one entry share its totals. */
function find(map: Record<string, Rules>, tool: string): { key: string; rules: Rules } | undefined {
  if (Object.prototype.hasOwnProperty.call(map, tool)) return { key: tool, rules: map[tool] };
  for (const [key, rules] of Object.entries(map)) if (/[*?]/.test(key) && globToRegExp(key).test(tool)) return { key, rules };
  return undefined;
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

function ruleText(r: Rule): string {
  const out: string[] = [];
  if (r.min !== undefined && r.max !== undefined) out.push(`${r.min} to ${r.max}`);
  else if (r.max !== undefined) out.push(`at most ${r.max}`);
  else if (r.min !== undefined) out.push(`at least ${r.min}`);
  if (r.enum) out.push(`only ${r.enum.map((e) => JSON.stringify(e)).join(" or ")}`);
  if (r.pattern !== undefined) out.push(`matching /${r.pattern}/`);
  if (r.within !== undefined) out.push(`inside ${folders(r.within).join(" or ")}`);
  if (r.total !== undefined) out.push(`${r.total} in total for the job`);
  return out.join(", ") || "any value";
}

/** What the permit lets the agent do, in plain lines. The person approving reads this, and so does the agent. */
export function describePermit(p: WorkPermit): string {
  const lines = [`Job: ${p.job}`, `Machine: ${p.machine}`, `Good for: ${plural(p.minutes, "minute")}${p.calls ? `, up to ${plural(p.calls, "command")}` : ""}`, "", "The agent may use:"];
  for (const [tool, rules] of Object.entries(p.allow)) {
    lines.push(`- ${tool}${rules === "any" ? ", with any arguments" : ""}`);
    if (rules !== "any") for (const [path, r] of Object.entries(rules)) lines.push(`    ${path}: ${ruleText(r)}`);
  }
  return lines.join("\n");
}

/** The agent's own words, kept to one short line so they can't pass for part of the permit. */
const oneLine = (s: string) => s.replace(/[\p{C}\p{Zl}\p{Zp}\s]+/gu, " ").trim().slice(0, 200);

export function approvalText(p: WorkPermit, reason: unknown): string {
  const said = typeof reason === "string" ? oneLine(reason) : "";
  // Claude Code shows about three lines and folds the rest, so the job, the machine and the time come first.
  const code = (t: string) => `\`${oneLine(t).replaceAll("`", "'")}\``;
  const first = [code(`${p.job}, on ${p.machine}`), code(`Good for ${plural(p.minutes, "minute")}${p.calls ? `, up to ${plural(p.calls, "command")}` : ""}`)];
  // Some apps cut off the top of a long question, so a long permit ends with its first lines again.
  const lines = describePermit(p).split("\n");
  const again = lines.length > 10 ? `\n\nThe same permit in short:\n\`\`\`\n${lines.slice(0, 3).join("\n")}\nTools: ${Object.keys(p.allow).length}\n\`\`\`\nIf you can't see all of it above, pick No.` : "";
  // In a code block, because some apps format the message: a link would show its label and hide its address.
  return `Approve this work permit?\n${first.join("\n")}\n\n\`\`\`\n${describePermit(p)}\n\nAnything else is refused.${said ? `\n\nThe agent says: ${JSON.stringify(said)}` : ""}\n\`\`\`${again}`;
}

type Active = { id: string; permit: WorkPermit; wall: number; mono: bigint; calls: number; totals: Record<string, number>; timer: NodeJS.Timeout };
export type Verdict = { ok: true; permit?: string } | { ok: false; reasons: string[] };

export class WorkPermits {
  private active?: Active;
  readonly permits = new Map<string, WorkPermit>();
  private always: Record<string, Rules>;

  constructor(
    config: { permits: WorkPermit[]; always?: Record<string, Rules> },
    private onEnd: (id: string, permit: WorkPermit, why: string) => void = () => {},
  ) {
    for (const p of config.permits) {
      if (this.permits.has(p.name)) throw new Error(`two work permits are named "${p.name}"`);
      this.permits.set(p.name, p);
    }
    this.always = config.always ?? {};
  }

  /** How a tool is treated, for the tool list and inspect. */
  kind(tool: string, t?: Tool): "always" | "read" | "permit" | "none" {
    if (find(this.always, tool) !== undefined) return "always";
    if ([...this.permits.values()].some((p) => find(p.allow, tool) !== undefined)) return "permit";
    return isReadOnly(t) ? "read" : "none";
  }

  start(permit: WorkPermit): string {
    this.end("replaced by a new permit");
    const id = `wp-${randomBytes(4).toString("hex")}`;
    const timer = setTimeout(() => this.end("time ran out"), permit.minutes * 60_000);
    timer.unref();
    this.active = { id, permit, wall: Date.now(), mono: process.hrtime.bigint(), calls: 0, totals: {}, timer };
    return id;
  }

  end(why: string): string | undefined {
    const a = this.active;
    if (!a) return undefined;
    clearTimeout(a.timer);
    this.active = undefined;
    this.onEnd(a.id, a.permit, why);
    return a.id;
  }

  /** The permit in force, if any. Both clocks count, so a sleeping laptop or a changed clock can't stretch it. */
  current(): Active | undefined {
    const a = this.active;
    if (!a) return undefined;
    const ms = a.permit.minutes * 60_000;
    const wall = Date.now() - a.wall;
    if (wall >= ms || wall < -1000 || Number(process.hrtime.bigint() - a.mono) / 1e6 >= ms) {
      this.end("time ran out");
      return undefined;
    }
    return a;
  }

  /** Decide one call and, when it may run, count it. What it used stays used, even if the call then fails. */
  use(tool: string, args: Record<string, unknown>, t?: Tool, locked: string[] = []): Verdict {
    const free = find(this.always, tool);
    let nearly: string[] | undefined;
    if (free !== undefined) {
      const { reasons } = checkRules(free.rules, args, locked);
      if (!reasons.length) return { ok: true };
      nearly = reasons;
    }
    const needs = [...this.permits.values()].filter((p) => find(p.allow, tool) !== undefined);
    if (!needs.length) {
      if (nearly) return { ok: false, reasons: nearly };
      if (isReadOnly(t)) return { ok: true };
      return { ok: false, reasons: [`"${tool}" isn't on any work permit`] };
    }
    const a = this.current();
    if (!a) return { ok: false, reasons: [`"${tool}" needs a work permit, and none is in force. Ask for one with ${REQUEST}: ${needs.map((p) => p.name).join(", ")}`] };
    const entry = find(a.permit.allow, tool);
    if (!entry) return { ok: false, reasons: [`"${tool}" isn't on the work permit in force (${a.permit.name})`] };
    if (a.permit.calls !== undefined && a.calls >= a.permit.calls) return { ok: false, reasons: [`the permit's ${plural(a.permit.calls, "command")} are used up`] };
    const { reasons, adds } = checkRules(entry.rules, args, locked);
    for (const [path, add] of Object.entries(adds)) {
      const total = (entry.rules as Record<string, Rule>)[path].total!;
      const used = a.totals[`${entry.key} ${path}`] ?? 0;
      if (used + add > total + 1e-9) reasons.push(`${path} may add up to ${total} for the job: ${round(used)} used, this asks for ${round(add)} more`);
    }
    if (reasons.length) return { ok: false, reasons };
    a.calls++;
    for (const [path, add] of Object.entries(adds)) a.totals[`${entry.key} ${path}`] = (a.totals[`${entry.key} ${path}`] ?? 0) + add;
    return { ok: true, permit: a.id };
  }

  /** The two tools the agent gets for asking and handing back. */
  tools(): Tool[] {
    const list = [...this.permits.values()].map((p) => `${p.name}\n${describePermit(p)}`).join("\n\n");
    return [
      {
        name: REQUEST,
        description: `Ask a person for a work permit before you operate the machine. They approve the whole job once, then you work inside its limits until it runs out. You can't change the limits.\n\nPermits you can ask for:\n\n${list}`,
        inputSchema: {
          type: "object",
          properties: {
            permit: { type: "string", enum: [...this.permits.keys()] },
            reason: { type: "string", description: "One short line on why, shown to the person as your words." },
          },
          required: ["permit"],
        },
      },
      { name: END, description: "Hand the work permit back when the job is done.", inputSchema: { type: "object", properties: {} } },
    ];
  }
}

const round = (n: number) => Math.round(n * 1000) / 1000;
