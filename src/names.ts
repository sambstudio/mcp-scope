import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import type { ScopeConfig } from "./config.js";
import { matchesAny, Policy } from "./policy.js";

const words = (name: string) =>
  name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);

/** Edits between two words: a letter added, dropped or changed, or two neighbors swapped. */
function edits(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => Array.from({ length: b.length + 1 }, (_, j) => i || j));
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++) {
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  return d[a.length][b.length];
}

/**
 * Whether one name is likely the other, misspelled. Tools come in pairs that look alike and do
 * opposite things (get_state and set_state, archive and unarchive, v1 and v2), so a word counts as
 * misspelled only if it starts with the same letter, has the same digits and is long enough.
 */
export function looksLike(a: string, b: string): boolean {
  const [x, y] = [words(a), words(b)];
  if (x.join("") === y.join("")) return true;
  if (x.length !== y.length) return false;
  let total = 0;
  for (const [i, w] of x.entries()) {
    const v = y[i];
    if (w === v) continue;
    const long = Math.max(w.length, v.length);
    const n = edits(w, v);
    const most = long >= 8 ? 2 : long >= 4 || (long === 3 && w.length !== v.length) ? 1 : 0; // ap is app, but get isn't gut
    if (w[0] !== v[0] || w.replace(/\D/g, "") !== v.replace(/\D/g, "") || n > most) return false;
    total += n;
  }
  return total <= 2;
}

/**
 * Names in the config that match none of the server's tools. A server can list fewer tools for
 * another account or version, so most of these are only worth a note. But when a rule that holds a
 * tool back is one typo away from a tool the agent would get without it, that's an error. A pattern
 * is never an error, so "get_apps*" is the way to say a name is right even if it's not there now.
 */
export function checkNames(config: ScopeConfig, tools: Tool[]): { errors: string[]; missing: string[] } {
  const policy = new Policy(config);
  const names = tools.map((t) => t.name);
  const errors: string[] = [];
  const missing: string[] = [];
  const rules: Array<[string, string[]]> = [
    ["tools.allow", config.tools?.allow ?? []],
    ["tools.deny", config.tools?.deny ?? []],
    ["lock", Object.keys(config.lock ?? {})],
    ["limit", Object.keys(config.limit ?? {})],
    ["approve", config.approve ?? []],
    ["approve_unless", Object.keys(config.approve_unless ?? {})],
  ];
  for (const [rule, entries] of rules)
    for (const entry of new Set(entries)) {
      if (names.some((n) => matchesAny(n, [entry]))) continue;
      const meant =
        rule === "tools.allow" || /[*?]/.test(entry)
          ? undefined
          : tools.find((t) => policy.isAllowed(t.name, t) && !matchesAny(t.name, entries) && looksLike(entry, t.name));
      if (meant) errors.push(`${rule} names "${entry}", and the server has no such tool. Did you mean "${meant.name}"? If "${entry}" is right, write "${entry}*".`);
      else missing.push(`"${entry}" (${rule})`);
    }
  return { errors, missing };
}

export const missingNote = (missing: string[]) => `no tool on this server matches ${missing.join(", ")}`;
