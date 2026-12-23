import { isDeepStrictEqual } from "node:util";
import { findNodeAtLocation, getNodeValue, parseTree, type Node, type ParseError } from "jsonc-parser";
import { parse as parseToml } from "smol-toml";

/**
 * Reads the settings files where apps keep their MCP servers, and changes a server in place.
 * Only the characters that have to change do: comments, order, spacing and every other setting stay
 * as they are, and undoing a change gives back the same file, byte for byte.
 */

export type Obj = Record<string, unknown>;
/** "json" is strict. "jsonc" also takes comments, as VS Code does. */
export type Format = "json" | "jsonc" | "toml";
export const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

type Span = { start: number; end: number };
/** Where a setting is: its name, its value, and the values in it if it's a list. */
type Place = { key: number; value: Span; items?: Span[] };

/** Plain objects all the way down, so two settings can be compared whichever parser read them. */
const tidy = (v: unknown): unknown =>
  Array.isArray(v)
    ? v.map(tidy)
    : isObj(v) && [null, Object.prototype].includes(Object.getPrototypeOf(v))
      ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, tidy(x)]))
      : v;

function jsonTree(text: string): Node | undefined {
  const errors: ParseError[] = [];
  const tree = parseTree(text, errors, { allowTrailingComma: true });
  return errors.length ? undefined : tree;
}

export function parseText(text: string, format: Format): unknown {
  if (format === "toml") return tidy(parseToml(text, { integersAsBigInt: "asNeeded" }));
  if (format === "json") return JSON.parse(text);
  const tree = jsonTree(text);
  if (!tree) throw new Error("not JSON");
  return tidy(getNodeValue(tree));
}

/** Every setting in a TOML file and where it is. The parser above only gives values, not places. */
function tomlPlaces(text: string): Map<string, Place> {
  const places = new Map<string, Place>();
  let i = 0;
  const lost = () => new Error("it's written in a way I can't edit safely");
  const blank = (lines: boolean) => {
    for (; i < text.length; i++) {
      if (text[i] === "#") while (i + 1 < text.length && text[i + 1] !== "\n") i++;
      else if (!(lines ? /\s/ : /[ \t]/).test(text[i])) return;
    }
  };
  const string = (): string => {
    const q = text[i];
    const start = i;
    if (text.startsWith(q.repeat(3), i)) {
      for (i += 3; i < text.length && !text.startsWith(q.repeat(3), i); i++) if (q === '"' && text[i] === "\\") i++;
      i += 3;
      while (text[i] === q) i++; // up to two quotes may sit right before the closing three
    } else {
      for (i++; i < text.length && text[i] !== q; i++) if (q === '"' && text[i] === "\\") i++;
      i++;
    }
    return text.slice(start, i);
  };
  const name = (): string[] => {
    const parts: string[] = [];
    for (;;) {
      blank(false);
      if (text[i] === '"' || text[i] === "'") parts.push((parseToml(`v=${string()}`) as { v: string }).v);
      else {
        const m = /^[A-Za-z0-9_-]+/.exec(text.slice(i, i + 200));
        if (!m) throw lost();
        i += m[0].length;
        parts.push(m[0]);
      }
      blank(false);
      if (text[i] !== ".") return parts;
      i++;
    }
  };
  const setting = (table: string[]) => {
    const key = i;
    const path = [...table, ...name()];
    if (text[i++] !== "=") throw lost();
    blank(false);
    const start = i;
    const items = value(path);
    places.set(JSON.stringify(path), { key, value: { start, end: i }, ...(items && { items }) });
  };
  const value = (path: string[] | undefined): Span[] | undefined => {
    const c = text[i];
    if (c === '"' || c === "'") return void string();
    if (c === "[") {
      const items: Span[] = [];
      for (i++; ; ) {
        blank(true);
        if (text[i] === "]") return i++, items;
        if (text[i] === ",") i++;
        else {
          const start = i;
          value(undefined);
          items.push({ start, end: i });
        }
      }
    }
    if (c === "{") {
      for (i++; ; ) {
        blank(true);
        if (text[i] === "}") return void i++;
        if (text[i] === ",") i++;
        else setting(path ?? ["", "in a list"]);
      }
    }
    const m = /^[^\s,\]}#]+(?: \d[^\s,\]}#]*)?/.exec(text.slice(i, i + 200)); // a number, true, or a date
    if (!m) throw lost();
    i += m[0].length;
  };
  let table: string[] = [];
  for (blank(true); i < text.length; blank(true)) {
    if (text[i] !== "[") {
      setting(table);
      continue;
    }
    const list = text[i + 1] === "[";
    i += list ? 2 : 1;
    table = name();
    i += list ? 2 : 1;
    if (list) table.push("in a list"); // not a place a server can be
  }
  return places;
}

/** Finds a server's own settings by name. */
function finder(text: string, format: Format, top: string): (server: string, setting?: string) => Place | undefined {
  if (format === "toml") {
    const places = tomlPlaces(text);
    return (server, setting) => places.get(JSON.stringify([top, server, ...(setting ? [setting] : [])]));
  }
  const tree = jsonTree(text);
  const span = (n: Node): Span => ({ start: n.offset, end: n.offset + n.length });
  return (server, setting) => {
    const n = tree && findNodeAtLocation(tree, [top, server, ...(setting ? [setting] : [])]);
    if (!n?.parent) return undefined;
    return { key: n.parent.offset, value: span(n), ...(n.type === "array" && { items: (n.children ?? []).map(span) }) };
  };
}

/** A server's entry, exactly as it's written. */
export function entryText(text: string, format: Format, top: string, server: string): string | undefined {
  const at = format === "toml" ? undefined : finder(text, format, top)(server);
  return at && text.slice(at.value.start, at.value.end);
}

export type Change = {
  from: unknown;
  to: Obj;
  /** A command to put in front of the server's own, which becomes the last word of this list. */
  wrap?: string[];
  /** How many words to take off the front of the arguments first. The last of them is the server's own command. */
  unwrap?: number;
  /** The whole entry as text, when it's put back the way it was written. JSON only. */
  text?: string;
};

const quote = (s: string) => JSON.stringify(s).replace(/\u007f/g, "\\u007f"); // the same in JSON and TOML

/** The settings file with these servers changed. Throws, rather than guess, if anything else would change. */
export function changeServers(text: string, format: Format, top: string, changes: Map<string, Change>): string {
  const find = finder(text, format, top);
  const cuts: (Span & { put: string })[] = [];
  for (const [name, c] of changes) {
    const command = find(name, "command");
    const args = find(name, "args");
    const words = c.unwrap && args?.items ? args.items[c.unwrap - 1] : undefined;
    if (c.wrap && command) {
      const [first, ...rest] = c.wrap;
      // The server's own command goes last, in the quotes it was written in.
      const own = words ?? command.value;
      const list = [...rest.slice(0, -1).map(quote), text.slice(own.start, own.end)].join(",");
      cuts.push({ ...command.value, put: quote(first) });
      if (args && words) cuts.push({ start: args.value.start + 1, end: words.end, put: list });
      else if (args) cuts.push({ start: args.value.start + 1, end: args.value.start + 1, put: list + (args.items?.length ? "," : "") });
      else {
        // No spaces: that's how unwrap knows the server had no "args" of its own.
        const before = text.slice(text.lastIndexOf("\n", command.key) + 1, command.key);
        const put = format !== "toml" ? `"args":[${list}], ` : `args=[${list}]${before.trim() ? ", " : "\n" + before}`;
        cuts.push({ start: command.key, end: command.key, put });
      }
    } else if (words && command && args?.items) {
      cuts.push({ ...command.value, put: text.slice(words.start, words.end) });
      const more = args.items.length > c.unwrap!;
      const between = text.slice(args.value.end, command.key);
      if (!more && /^"?args"?[=:]\[$/.test(text.slice(args.key, args.value.start + 1)) && /^(, |\n[ \t]*)$/.test(between))
        cuts.push({ start: args.key, end: command.key, put: "" });
      else {
        const comma = more ? /^\s*,/.exec(text.slice(words.end))?.[0].length : 0;
        if (comma === undefined) throw new Error("it's written in a way I can't edit safely");
        cuts.push({ start: args.value.start + 1, end: words.end + comma, put: "" });
      }
    } else {
      const whole = format === "toml" ? undefined : find(name);
      if (!whole) throw new Error("it's written in a way I can't edit safely");
      const indent = /\n([ \t]+)"/.exec(text)?.[1];
      const line = text.slice(text.lastIndexOf("\n", whole.key) + 1, whole.key);
      const put = c.text ?? JSON.stringify(c.to, null, indent).replace(/\n/g, "\n" + (line.trim() ? "" : line));
      cuts.push({ ...whole.value, put });
    }
  }

  let next = text;
  for (const c of cuts.sort((a, b) => b.start - a.start || b.end - a.end)) next = next.slice(0, c.start) + c.put + next.slice(c.end);

  // Read it back. Only these servers may differ, and only in the way asked for.
  const want = parseText(text, format) as Obj;
  const servers = want[top] as Obj;
  for (const [name, c] of changes) servers[name] = c.to;
  const got = parseText(next, format) as Obj;
  for (const name of changes.keys())
    for (const all of [servers, got[top] as Obj]) {
      const e = all[name] as Obj;
      if (Array.isArray(e.args) && !e.args.length) delete e.args; // no arguments, said two ways
    }
  if (!isDeepStrictEqual(tidy(got), tidy(want))) throw new Error("it's written in a way I can't edit safely");
  return next;
}
