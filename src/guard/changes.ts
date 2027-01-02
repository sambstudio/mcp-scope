import { existsSync, readFileSync, writeFileSync } from "node:fs";
import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import { readingTools } from "./classify.js";
import type { ScopeConfig } from "./config.js";
import { plain } from "./install.js";
import { nameOf } from "./inspect.js";
import { loadPermit, WorkPermits } from "./permit.js";
import { Policy } from "./policy.js";
import { connectUpstream, disconnect, listAllTools, type Target } from "./upstream.js";

/** A server's tool list on one day, kept in a file so a later one can be held next to it. */
export interface Saved {
  overmydeadbot: "tools";
  format: 1;
  server: string;
  version?: string;
  saved?: string;
  tools: Tool[];
}

export interface Changed {
  name: string;
  /** What's different, one plain line each. */
  what: string[];
  /** Nothing but the server's own words is different: no input, mark or choice. */
  onlyWords: boolean;
  /** It used to count as only reading, and now it doesn't. */
  stoppedReading: boolean;
  /** A mark that made an app or a person careful is gone or weaker. */
  lessCareful: boolean;
  /** The other way round, and nothing else but words. Good news, so it gets its own line. */
  moreCareful: boolean;
  /** Inputs that are new or may take other values now. "*" when it stopped turning down inputs it doesn't list. */
  opened: string[];
}

export interface Changes {
  added: { name: string; reads: boolean; maybe?: string }[];
  gone: string[];
  changed: Changed[];
}

/** The same text for the same value, whatever order its keys came in. */
export function canon(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canon).join(",")}]`;
  if (v && typeof v === "object")
    return `{${Object.entries(v)
      .filter(([, x]) => x !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([k, x]) => `${JSON.stringify(k)}:${canon(x)}`)
      .join(",")}}`;
  return JSON.stringify(v) ?? "null";
}

// These words come from the server. Characters that don't show, or that turn text around, are spelled out.
const seen = (s: string) =>
  plain(s.replace(/[\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff\u{e0000}-\u{e007f}]/gu, (c) => `<U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}>`));
const list = (names: string[]) => names.map(seen).join(", ");

/** Around the first place where two texts part, so a change deep in a long description still shows. */
function parted(before: string, after: string, room = 140): [string, string] {
  let i = 0;
  while (i < before.length && before[i] === after[i]) i++;
  const from = i < 40 ? 0 : i - 30;
  const cut = (s: string) => `${from ? "..." : ""}${s.slice(from, from + room)}${s.length > from + room ? "..." : ""}`;
  return [cut(before), cut(after)];
}

type Schema = { properties?: Record<string, { enum?: unknown[] }>; required?: string[]; additionalProperties?: unknown };

/** What's different in the inputs, and which of them only read differently. */
function inputChanges(a: Tool, b: Tool): { out: string[]; words: string[]; opened: string[] } {
  if (canon(a.inputSchema) === canon(b.inputSchema)) return { out: [], words: [], opened: [] };
  const was = a.inputSchema as Schema;
  const now = b.inputSchema as Schema;
  const old = was.properties ?? {};
  const next = now.properties ?? {};
  const has = (o: object, k: string) => Object.hasOwn(o, k);
  const out: string[] = [];
  const words: string[] = [];
  const more = Object.keys(next).filter((k) => !has(old, k));
  const less = Object.keys(old).filter((k) => !has(next, k));
  const opened = [...more];
  if (more.length) out.push(`takes ${more.length === 1 ? "a new input" : "new inputs"}: ${list(more)}`);
  if (less.length) out.push(`no longer takes: ${list(less)}`);
  for (const k of Object.keys(next).filter((k) => has(old, k) && canon(old[k]) !== canon(next[k]))) {
    const [x, y] = [old[k]?.enum, next[k]?.enum];
    if (Array.isArray(x) && Array.isArray(y) && canon(x) !== canon(y)) {
      const gained = y.filter((v) => !x.some((w) => canon(w) === canon(v)));
      const lost = x.filter((v) => !y.some((w) => canon(w) === canon(v)));
      if (gained.length) opened.push(k);
      if (gained.length) out.push(`${seen(k)} can now also be: ${list(gained.map(String))}`);
      if (lost.length) out.push(`${seen(k)} can no longer be: ${list(lost.map(String))}`);
      if (gained.length || lost.length) continue;
    }
    // Words, examples and a maker's own x- tags don't change what can be sent.
    const bare = (p: object) => canon(Object.fromEntries(Object.entries(p ?? {}).filter(([x]) => !/^(description|title|examples?|\$comment|x-.*)$/.test(x))));
    if (bare(old[k]) === bare(next[k])) words.push(k);
    else {
      opened.push(k);
      out.push(`what ${seen(k)} can be changed`);
    }
  }
  const must = (now.required ?? []).filter((k) => !(was.required ?? []).includes(k) && has(old, k));
  const may = (was.required ?? []).filter((k) => !(now.required ?? []).includes(k) && has(next, k));
  if (must.length) out.push(`now needs: ${list(must)}`);
  if (may.length) out.push(`works without: ${list(may)}`);
  const strict = (x: Schema) => x.additionalProperties === false;
  if (strict(was) && !strict(now)) opened.push("*");
  if (strict(was) !== strict(now)) out.push(strict(now) ? "turns down inputs it doesn't list" : "no longer turns down inputs it doesn't list");
  return { out: out.length || words.length ? out : ["its inputs changed"], words, opened };
}

const MARKS = { readOnlyHint: "only reads", destructiveHint: "can delete or overwrite", openWorldHint: "deals with the world outside" } as const;
/** Claude asks a person each time for a tool with this on it. Losing it is quiet: nothing else about the tool has to change. */
const ALWAYS_ASK = "anthropic/requiresUserInteraction";
const alwaysAsks = (t: Tool) => t._meta?.[ALWAYS_ASK] === true;
const marked = (v: unknown) => (v === true ? "yes" : v === false ? "no" : "not said");

export function compare(before: Tool[], after: Tool[]): Changes {
  const old = new Map(before.map((t) => [t.name, t]));
  const now = new Map(after.map((t) => [t.name, t]));
  const readBefore = readingTools(before);
  const readNow = readingTools(after);
  const gone = before.filter((t) => !now.has(t.name));
  const fresh = after.filter((t) => !old.has(t.name));
  const shape = (t: Tool) => canon(t.inputSchema);
  // Files saved before 0.19 don't have this flag, so when no tool has it, one that's new may only be new to us.
  const knowsFlag = before.some((t) => t._meta !== undefined);
  const added = fresh.map((t) => {
    // The same inputs under another name, and only one of each: it may be a rename. Nobody can tell for sure.
    const hasInputs = Object.keys((t.inputSchema as Schema).properties ?? {}).length > 0;
    const like = hasInputs && fresh.filter((x) => shape(x) === shape(t)).length === 1 ? gone.filter((x) => shape(x) === shape(t)) : [];
    return { name: t.name, reads: readNow.has(t.name), ...(like.length === 1 ? { maybe: like[0].name } : {}) };
  });
  const changed: Changed[] = [];
  for (const b of after) {
    const a = old.get(b.name);
    if (!a) continue;
    const what: string[] = [];
    for (const [k, says] of Object.entries(MARKS)) {
      const [x, y] = [a.annotations, b.annotations].map((m) => marked(m?.[k as keyof typeof MARKS]));
      if (x !== y) what.push(`the server's mark "${says}" was ${x}, and is now ${y}`);
    }
    const [asked, asks] = [alwaysAsks(a), alwaysAsks(b)];
    if (asked && !asks) what.push("the server no longer says to ask a person every time");
    if (!asked && asks && knowsFlag) what.push("the server now says to ask a person every time");
    const weaker = (was: Tool["annotations"] = {}, is: Tool["annotations"] = {}) =>
      (was.openWorldHint !== false && is.openWorldHint === false) || (was.destructiveHint !== false && is.destructiveHint === false && is.readOnlyHint !== true) || (was.readOnlyHint !== true && is.readOnlyHint === true);
    const lessCareful = (asked && !asks) || weaker(a.annotations, b.annotations);
    const marksOnly = what.length > 0;
    const inputs = inputChanges(a, b);
    what.push(...inputs.out);
    const onlyWords = !what.length;
    const moreCareful = marksOnly && !inputs.out.length && !lessCareful && (weaker(b.annotations, a.annotations) || (!asked && asks && knowsFlag));
    if (inputs.words.length) what.push(`describes ${list(inputs.words)} differently`);
    const [x, y] = [a.description ?? "", b.description ?? ""];
    if (x !== y) {
      const [was, is] = parted(seen(x), seen(y));
      what.push(`its description changed`, `  was: ${was || "(nothing)"}`, `  now: ${is || "(nothing)"}`);
    }
    if (what.length) changed.push({ name: b.name, what, onlyWords, stoppedReading: readBefore.has(b.name) && !readNow.has(b.name), lessCareful, moreCareful, opened: inputs.opened });
  }
  return { added, gone: gone.map((t) => t.name), changed };
}

export const anyChange = (c: Changes) => c.added.length + c.gone.length + c.changed.length > 0;

/** The one line to read when there's no time for the rest. It only says what the lists show. */
export function verdict(c: Changes): string {
  const say: string[] = [];
  const writes = c.added.filter((t) => !t.reads);
  const names = (ts: { name: string }[]) => (ts.length > 4 ? count(ts.length, "tool") : list(ts.map((t) => t.name)));
  if (writes.length) say.push(`New, and may change something: ${names(writes)}.`);
  const less = c.changed.filter((t) => t.lessCareful);
  if (less.length) say.push(`Marked less carefully than before: ${names(less)}.`);
  const stopped = c.changed.filter((t) => t.stoppedReading);
  if (stopped.length) say.push(`Only read before, and may not now: ${names(stopped)}.`);
  const more = c.changed.filter((t) => t.moreCareful && !stopped.includes(t));
  const rest = c.changed.filter((t) => !t.onlyWords && ![...less, ...stopped, ...more].includes(t));
  if (rest.length) say.push(`Takes other inputs, or is marked differently: ${names(rest)}.`);
  if (more.length) say.push(`Marked more carefully than before: ${names(more)}.`);
  const words = c.changed.filter((t) => t.onlyWords && !less.includes(t) && !stopped.includes(t));
  const quiet = [c.added.length - writes.length && `${count(c.added.length - writes.length, "new tool")} that only ${c.added.length - writes.length === 1 ? "reads" : "read"}`, c.gone.length && `${count(c.gone.length, "tool")} gone`, words.length && `${words.length} only described differently`].filter(Boolean);
  if (!say.length) return `No new tool that changes things, no mark and no input changed. ${quiet.join(", ")}.`;
  return [...say, ...(quiet.length ? [`Also ${quiet.join(", ")}.`] : [])].join("\n");
}

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const label = (s: Pick<Saved, "server" | "version">) => seen([s.server, s.version].filter(Boolean).join(" "));

/** What the rules do with a tool of the new list. "open" is the one to look at: it runs and nobody is asked. */
function ruling(after: Saved, config?: ScopeConfig) {
  const policy = config && new Policy(config);
  const permits = config?.permit ? new WorkPermits({ permits: config.permit.files.map(loadPermit), always: config.permit.always }) : undefined;
  const byName = new Map(after.tools.map((t) => [t.name, t]));
  const ruled = (name: string): { say: string; open: boolean; short: "hidden" | "asks" | "asks_unless" | "permit" | "runs"; when?: string } | undefined => {
    if (!policy) return undefined;
    const t = byName.get(name)!;
    if (!policy.isAllowed(name, t)) return { say: "Your rules hide it.", open: false, short: "hidden" };
    const kind = permits?.kind(name, t);
    if (kind === "none") return { say: "Your rules hide it. It's on no work permit.", open: false, short: "hidden" };
    if (kind === "permit") return { say: "It needs a work permit.", open: false, short: "permit" };
    const note = policy.approvalNote(name, t);
    if (note === "needs approval") return { say: "Your rules ask you first.", open: false, short: "asks" };
    // It asks for some calls and runs for the rest, so it counts as one that runs.
    if (note) return { say: `Your rules ask you first, ${note.replace("needs approval ", "")}.`, open: true, short: "asks_unless", when: note.replace("needs approval unless ", "") };
    return { say: "Your rules let it run without asking.", open: true, short: "runs" };
  };
  /** A changed tool to look at first. The rules let a call through for one input, so what the others can do now matters. */
  const risky = (t: Changed): boolean => {
    const r = ruled(t.name);
    if (!r?.open) return false;
    if (t.stoppedReading) return true;
    const settled = new Set([...Object.keys(policy!.safeValues(t.name) ?? {}), ...Object.keys(policy!.locks(t.name))]);
    return r.short === "asks_unless" && t.opened.some((k) => !settled.has(k));
  };
  return { policy, byName, ruled, risky };
}

/** The same answer for a program, to send on. The server's own words are in `what`, so treat them as somebody else's text. */
export function asData(before: Saved, after: Saved, config?: ScopeConfig) {
  const c = compare(before.tools, after.tools);
  const { ruled, risky } = ruling(after, config);
  const rule = (name: string) => (config ? { rule: ruled(name)!.short } : {});
  const look = [...c.added.filter((t) => !t.reads && ruled(t.name)?.open), ...c.changed.filter(risky)].map((t) => t.name);
  const side = (s: Saved) => ({ version: s.version, saved: s.saved, tools: s.tools.length });
  return {
    overmydeadbot: "changes" as const,
    format: 1 as const,
    server: after.server,
    before: side(before),
    after: side(after),
    different: anyChange(c),
    ...(anyChange(c) ? { short: verdict(c) } : {}),
    new: c.added.map((t) => ({ ...t, ...rule(t.name) })),
    gone: c.gone,
    changed: c.changed.map((t) => ({ ...t, ...rule(t.name) })),
    ...(config ? { runs_without_asking: look } : {}),
  };
}

export function describe(before: Saved, after: Saved, config?: ScopeConfig, rules?: string): string {
  const c = compare(before.tools, after.tools);
  const when = new Date(before.saved ?? NaN);
  const two = (n: number) => String(n).padStart(2, "0");
  // The day where the person is, not in UTC.
  const day = Number.isNaN(when.getTime()) ? "" : `, saved ${when.getFullYear()}-${two(when.getMonth() + 1)}-${two(when.getDate())}`;
  const out = [`Before: ${label(before)}, ${count(before.tools.length, "tool")}${day}`, `Now:    ${label(after)}, ${count(after.tools.length, "tool")}`, ""];
  if (!anyChange(c)) return [...out, "No tool was added, removed or changed."].join("\n");

  out.push(verdict(c), "");

  const { policy, byName, ruled, risky } = ruling(after, config);

  const open: string[] = [];
  const width = Math.min(40, Math.max(...c.added.map((t) => seen(t.name).length), 4));
  if (c.added.length) {
    out.push(`New (${c.added.length})`);
    for (const t of c.added) {
      const r = ruled(t.name);
      if (r?.open && !t.reads) open.push(t.name);
      const maybe = t.maybe ? ` Maybe ${seen(t.maybe)} under a new name: the inputs are the same.` : "";
      out.push(`  ${seen(t.name).padEnd(width)}  ${t.reads ? "Looks like it only reads." : "Can change something, or it isn't clear."}${r ? ` ${r.say}` : ""}${maybe}`);
    }
    out.push("");
  }
  if (c.gone.length) out.push(`Gone (${c.gone.length})`, ...c.gone.map((n) => `  ${seen(n)}`), "");
  // New words on a tool the agent never sees don't matter, and a hundred of them bury the one change that does.
  const quiet = c.changed.filter((t) => t.onlyWords && !t.stoppedReading && ((policy && !policy.isAllowed(t.name, byName.get(t.name))) || !t.what.some((w) => w.startsWith("its description"))));
  const loud = c.changed.filter((t) => !quiet.includes(t));
  if (loud.length) {
    out.push(`Changed (${loud.length})`);
    // Tools that changed the same way and are treated the same share one entry.
    const same = new Map<string, { names: string[]; lines: string[] }>();
    for (const t of loud) {
      const r = ruled(t.name);
      if (risky(t)) open.push(t.name);
      const says = [t.stoppedReading && "Looked like it only reads, and doesn't now.", r?.say].filter(Boolean).join(" ");
      const lines = [...(says ? [says] : []), ...t.what];
      const key = lines.join("\n");
      if (same.has(key)) same.get(key)!.names.push(t.name);
      else same.set(key, { names: [t.name], lines });
    }
    for (const g of same.values()) out.push(`  ${list(g.names)}`, ...g.lines.map((l) => `    ${l}`));
    out.push("");
  }
  if (quiet.length) out.push(`Only worded differently (${quiet.length})`, `  ${list(quiet.slice(0, 8).map((t) => t.name))}${quiet.length > 8 ? `, and ${quiet.length - 8} more` : ""}`, "");
  if (open.length)
    out.push(
      `Look at ${open.length === 1 ? "this one" : `these ${open.length}`} first. ${rules ?? "Your rules"} would let ${open.length === 1 ? "it" : "them"} run without asking you. To be asked, add under approve:`,
      ...open.map((n) => `  - ${JSON.stringify(seen(n))}${ruled(n)?.when ? `  # runs now when ${seen(ruled(n)!.when!)}` : ""}`),
      "",
    );
  else if (!policy && c.added.some((t) => !t.reads)) out.push("Add --config with your rules file to see what Guard would do with each one.", "");
  out.push("This goes by names, marks and descriptions, all written by the server. It hasn't seen the code.");
  return out.join("\n");
}

const isTool = (t: unknown): t is Tool => {
  const x = t as Tool;
  return !!x && typeof x === "object" && typeof x.name === "string" && !!x.inputSchema && typeof x.inputSchema === "object" && (x.description === undefined || typeof x.description === "string");
};

/** Our own file, or a plain tools/list answer somebody saved. */
export function readSaved(path: string): Saved {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch (e) {
    const gone = (e as NodeJS.ErrnoException).code === "ENOENT";
    throw new Error(gone ? `there's no file called ${path}. To make one: npx overmydeadbot inspect --save ${path} -- <server command>` : `${path} isn't a saved tool list: it can't be read as JSON`);
  }
  const o = (Array.isArray(raw) ? { tools: raw } : raw) as Partial<Saved> & { result?: { tools?: unknown } };
  const tools = o?.tools ?? o?.result?.tools;
  if (!Array.isArray(tools) || !tools.every(isTool)) throw new Error(`${path} isn't a saved tool list. Each tool needs a name and an inputSchema`);
  if (o.format !== undefined && o.format !== 1) throw new Error(`${path} was saved by a newer version. Update first: npx overmydeadbot@latest`);
  const text = (v: unknown) => (typeof v === "string" ? v : undefined);
  return { overmydeadbot: "tools", format: 1, server: text(o.server) ?? path, version: text(o.version), saved: text(o.saved), tools };
}

export async function toolsOf(target: Target): Promise<Saved> {
  const client = await connectUpstream(target);
  try {
    const tools = await listAllTools(client);
    const info = client.getServerVersion();
    return { overmydeadbot: "tools", format: 1, server: info?.name ?? nameOf(target), version: info?.version, saved: new Date().toISOString(), tools };
  } finally {
    await disconnect(client);
  }
}

/** Only the parts a model or our rules go by, in name order, so the file reads well in a pull request. */
export function save(path: string, s: Saved) {
  if (existsSync(path)) {
    let ours = false;
    try {
      ours = JSON.parse(readFileSync(path, "utf8"))?.overmydeadbot === "tools";
    } catch {
      // not ours
    }
    if (!ours) throw new Error(`${path} is already there and isn't a saved tool list, so I left it alone. Pick another name`);
  }
  const tools = [...s.tools]
    .sort((a, b) => (a.name < b.name ? -1 : 1))
    .map(({ name, title, description, annotations, inputSchema, _meta }) => ({ name, title, description, annotations, inputSchema, ...(_meta?.[ALWAYS_ASK] === true ? { _meta: { [ALWAYS_ASK]: true } } : {}) }));
  writeFileSync(path, JSON.stringify({ ...s, tools }, null, 2) + "\n", { mode: 0o600 });
}

/** Like diff: 0 when nothing changed, 1 when something did. */
export async function runChanges(file: string, next: string | Target, config?: ScopeConfig, rules?: string, json = false) {
  const before = readSaved(file);
  const after = typeof next === "string" ? readSaved(next) : await toolsOf(next);
  if (json) {
    const d = asData(before, after, config);
    process.stdout.write(JSON.stringify(d, null, 2) + "\n");
    if (d.different) process.exitCode = 1;
    return;
  }
  process.stdout.write(describe(before, after, config, rules) + "\n");
  if (!anyChange(compare(before.tools, after.tools))) return;
  process.exitCode = 1;
  if (typeof next !== "string") process.stdout.write(`\nFine with all of it? Save the new list: run inspect --save ${file} with the same server.\n`);
}
