import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import { readingTools } from "./classify.js";
import { isTeamPath, loadConfig, TEAM_DIR } from "./config.js";
import { checkNames } from "./names.js";
import { Policy } from "./policy.js";
import { changeServers, entryText, isObj, parseText, type Change, type Format, type Obj } from "./settings.js";
import { connectUpstream, disconnect, fill, listAllTools, SignInNeeded, VERSION } from "./upstream.js";

export const PACKAGE = "overmydeadbot";
const APPS = ["claude-desktop", "claude-code", "cursor", "codex", "vscode"] as const;

export type App = {
  id: string;
  name: string;
  file: string;
  format: Format;
  /** The setting that holds the servers. */
  key: string;
  /** One project's own servers, in Claude Code: the project's folder. */
  project?: string;
};
export type InstallOptions = {
  /** Only these apps. */
  apps?: string[];
  /** Only these servers, by the name they have in the app's settings. */
  servers?: string[];
  /** Another settings file, instead of the known apps. */
  file?: string;
  /** Cover the servers a project shares through .mcp.json, with the rules in the project too. */
  team?: boolean;
  dryRun?: boolean;
  /** Asks the person, once they've seen what would change. Left out, nobody is asked. */
  confirm?: (question: string) => Promise<boolean>;
  /** How an app starts the guard. Set by tests; worked out from where this file is otherwise. */
  self?: string[];
  timeoutMs?: number;
  out?: (line: string) => void;
};

/**
 * What the first look found for each server, so that after a yes only that is done, and no server has to
 * start a third time. Apps whose settings can't be read are in here too, by their id.
 */
type Seen = Map<string, { entry?: unknown; tools?: Tool[]; kept?: boolean; problem?: boolean }>;
type Pass = InstallOptions & { seen?: Seen; second?: boolean };

const isStrings = (v: unknown): v is string[] => Array.isArray(v) && v.every((s) => typeof s === "string");
/** Names and descriptions come from other people's servers: keep them to one plain line. */
export const plain = (s: string) => s.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ").trim();
export const short = (p: string) => (p === homedir() || p.startsWith(homedir() + sep) ? "~" + p.slice(homedir().length) : p);
export const count = (n: number, one: string, many = one + "s") => `${n} ${n === 1 ? one : many}`;
const scopeDir = () => join(homedir(), ".overmydeadbot");
/** Where the rules went when this was mcp-scope. Setups from then keep working, and can be undone from here. */
const oldDir = () => join(homedir(), ".mcp-scope");
const isOurs = (rules: string) => [scopeDir(), oldDir()].some((d) => rules.startsWith(d + sep)) || isTeamPath(rules);
/** An address can hold a password or a key, and an error may quote the whole of it. */
const noLogin = (s: string) => s.replace(/(\bhttps?:\/\/)(?:[^\s/?#]*@)?([^\s?#"']*)(\?[^\s"']*)?/gi, (_, scheme, rest, query) => scheme + rest + (query ? "?..." : ""));
const why = (e: unknown) => noLogin(plain(e instanceof Error ? e.message : String(e)));
/** A settings file as text. One with other bytes in it would come back changed, and so would its backup. */
export function settingsText(file: string): string {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(readFileSync(file));
  } catch (e) {
    if (e instanceof TypeError) throw new Error("the file isn't valid UTF-8 text, so changing it could damage it");
    throw e;
  }
}
/** What's wrong with a rules file. The parsers quote the line they stopped at, and that can hold a fixed argument, so only its number is said. */
export function whyRules(e: unknown): string {
  const at = (e as { linePos?: { line: number }[] })?.linePos?.[0]?.line;
  if (e instanceof Error && e.name === "YAMLParseError") return `it isn't valid YAML${at ? `, line ${at}` : ""}`;
  if (e instanceof SyntaxError) return "it isn't valid JSON";
  return why(e);
}

const CLAUDE = { format: "json", key: "mcpServers" } as const; // Claude Desktop, Claude Code and Cursor
const CODEX = { format: "toml", key: "mcp_servers" } as const;
const VSCODE = { format: "jsonc", key: "servers" } as const;

/** How a settings file is written, from its name and what's in it. */
function kindOf(file: string): Pick<App, "format" | "key"> {
  if (file.endsWith(".toml")) return CODEX;
  try {
    const data = parseText(readFileSync(file, "utf8"), "jsonc");
    if (isObj(data) && !("mcpServers" in data) && isObj(data.servers)) return VSCODE;
  } catch {
    // parseSettings says what's wrong with it
  }
  return CLAUDE;
}

/** The folder with VS Code's own settings. */
const vscodeUser = () =>
  process.platform === "darwin"
    ? join(homedir(), "Library", "Application Support", "Code", "User")
    : join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "Code", "User");

export function knownApps(): (App & { app: (typeof APPS)[number] })[] {
  const home = homedir();
  const desktop = process.platform === "darwin" ? join(home, "Library", "Application Support") : join(home, ".config");
  return [
    { app: "claude-desktop", id: "claude-desktop", name: "Claude Desktop", file: join(desktop, "Claude", "claude_desktop_config.json"), ...CLAUDE },
    { app: "claude-code", id: "claude-code", name: "Claude Code", file: join(process.env.CLAUDE_CONFIG_DIR || home, ".claude.json"), ...CLAUDE },
    { app: "cursor", id: "cursor", name: "Cursor", file: join(home, ".cursor", "mcp.json"), ...CLAUDE },
    { app: "codex", id: "codex", name: "Codex", file: join(process.env.CODEX_HOME || join(home, ".codex"), "config.toml"), ...CODEX },
    // VS Code reads both of these. The first is newer, and shared with Copilot's command line.
    { app: "vscode", id: "vscode", name: "VS Code (Copilot)", file: join(process.env.COPILOT_HOME || join(home, ".copilot"), "mcp-config.json"), format: "jsonc", key: "mcpServers" },
    { app: "vscode", id: "vscode-user", name: "VS Code", file: join(vscodeUser(), "mcp.json"), ...VSCODE },
  ];
}

/**
 * Claude Code keeps the servers of one project in the same file, under the project's folder. That's where
 * `claude mcp add` puts them unless you say otherwise.
 */
function withProjects(app: App): App[] {
  let data: unknown;
  try {
    data = parseText(readFileSync(app.file, "utf8"), app.format);
  } catch {
    return [app]; // the app itself says what's wrong with it
  }
  const projects = isObj(data) && isObj(data.projects) ? data.projects : {};
  const own = Object.entries(projects).filter(([, p]) => isObj(p) && isObj(p[app.key]) && Object.keys(p[app.key] as Obj).length);
  return [app, ...own.map(([folder]) => ({
    ...app,
    id: `${app.id}-${createHash("sha256").update(folder).digest("hex").slice(0, 8)}`,
    name: `${app.name}, only in ${plain(short(folder))}`,
    project: folder,
  }))];
}
/** The way to the servers in a settings file. */
const wayTo = (app: App) => (app.project === undefined ? [app.key] : ["projects", app.project, app.key]);

export function findApps(o: InstallOptions): App[] {
  if (o.team) {
    if (o.file || o.apps?.length) throw new Error("--team covers this project's .mcp.json. Leave out --file and --app");
    return [{ id: "team", name: "This project (.mcp.json)", file: resolve(".mcp.json"), ...CLAUDE }];
  }
  if (o.file) {
    const file = resolve(o.file);
    return withProjects({ id: `file-${createHash("sha256").update(file).digest("hex").slice(0, 8)}`, name: short(file), file, ...kindOf(file) });
  }
  for (const a of o.apps ?? [])
    if (!(APPS as readonly string[]).includes(a)) throw new Error(`unknown app "${a}". Use ${APPS.join(", ")}, or --file`);
  return knownApps().filter((a) => !o.apps?.length || o.apps.includes(a.app)).flatMap((a) => (a.app === "claude-code" ? withProjects(a) : [a]));
}

export function parseSettings(app: App, text: string): Obj {
  if (!text.trim()) return {}; // some apps leave an empty file until there's something to keep
  let data: unknown;
  try {
    data = parseText(text, app.format);
  } catch {
    const what = { json: "plain JSON (it may have comments)", jsonc: "JSON I can read", toml: "TOML I can read" }[app.format];
    throw new Error(`${short(app.file)} isn't ${what}, so I can't edit it safely`);
  }
  if (!isObj(data)) throw new Error(`${short(app.file)} isn't a settings file I know`);
  return data;
}
export function serversIn(app: App, data: Obj): Obj {
  let at: unknown = data;
  for (const k of wayTo(app)) at = isObj(at) && Object.hasOwn(at, k) ? at[k] : undefined;
  return isObj(at) ? at : {};
}

/** In the project, for everyone. The call logs land here too, and those stay with each person. */
function teamDir(dir: string) {
  mkdirSync(dir, { recursive: true });
  const ignore = join(dir, ".gitignore");
  if (!existsSync(ignore)) writeFileSync(ignore, "# Each person's own call logs\n*.jsonl\n");
}

/** Private to this user: the backups hold whatever tokens were in the settings file. */
function privateDir(dir: string) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
}

function backup(app: App, text: string): string {
  privateDir(scopeDir());
  const dir = join(scopeDir(), "backups");
  privateDir(dir);
  const base = join(dir, `${app.id}-${new Date().toISOString().replace(/[:.]/g, "-")}`);
  const ext = app.format === "toml" ? "toml" : "json";
  let to = `${base}.${ext}`;
  for (let i = 2; existsSync(to); i++) to = `${base}-${i}.${ext}`;
  writeFileSync(to, text, { mode: 0o600 });
  return to;
}

/**
 * Change some servers in a settings file. The file is read again right before writing, so changes
 * the app made in the meantime are kept, and a server that changed since we looked is left alone.
 */
function edit(app: App, changes: Map<string, Change>): { backup: string; skipped: string[] } {
  const file = realpathSync(app.file); // keep a linked settings file linked
  const text = settingsText(file);
  const servers = serversIn(app, parseSettings(app, text));
  const skipped = [...changes].filter(([name, c]) => !Object.hasOwn(servers, name) || !isDeepStrictEqual(servers[name], c.from)).map(([name]) => name);
  const next = changeServers(text, app.format, wayTo(app), new Map([...changes].filter(([name]) => !skipped.includes(name))));
  const saved = backup(app, text);
  const tmp = `${file}.overmydeadbot-${process.pid}.tmp`;
  try {
    const mode = statSync(file).mode & 0o777;
    writeFileSync(tmp, next, { mode });
    chmodSync(tmp, mode);
    renameSync(tmp, file);
  } finally {
    rmSync(tmp, { force: true });
  }
  return { backup: saved, skipped };
}

type Local = Obj & { command: string; args?: string[] };
export const isLocal = (e: unknown): e is Local =>
  isObj(e) && typeof e.command === "string" && (e.args === undefined || isStrings(e.args));

type Remote = Obj & { url: string; headers?: Record<string, string> };
const isHeaders = (v: unknown): v is Record<string, string> => isObj(v) && Object.values(v).every((x) => typeof x === "string");
const HTTP = [undefined, "http", "streamable-http", "streamableHttp"];
/** A server at an address, reached the current way (streamable HTTP). */
const isRemote = (e: unknown): e is Remote =>
  isObj(e) && !("command" in e) && typeof e.url === "string" && HTTP.includes(e.type as string | undefined) &&
  (e.headers === undefined || isHeaders(e.headers));
/** These sign in through a browser, and the app keeps the sign-in. The guard can't use it. */
const signsIn = (e: Obj) => "oauth" in e || "oauthClientId" in e || "auth" in e || "headersHelper" in e;
const BAD_RULES = "There's a problem with its rules file";
const SIGN_IN = "NOT covered. It needs a sign-in, and the guard can't do that for you yet.";
type Entry = Local | Remote;

/** What install keeps in the environment for a server at an address: the entry as it was. */
export function readRemote(text: unknown): Remote | undefined {
  if (typeof text !== "string") return undefined;
  try {
    const e = parseText(text, "jsonc"); // it's kept as it was written, comments too
    return isRemote(e) ? e : undefined;
  } catch {
    return undefined;
  }
}

/** An entry install wrote: where its rules are, the entry as it was before, and how to get back to it. */
export function installed(e: Local): { rules: string; original: Entry; undo: Pick<Change, "unwrap" | "text"> } | undefined {
  const args = e.args ?? [];
  const dash = args.indexOf("--");
  const own = dash === -1 ? args : args.slice(0, dash);
  const rules = own[own.indexOf("--config") + 1];
  if (!own.includes("--config") || !rules || !isOurs(rules)) return undefined;
  if (own.includes("--remote")) {
    const text = isObj(e.env) ? (e.env.OVERMYDEADBOT_REMOTE ?? e.env.MCP_SCOPE_REMOTE) : undefined;
    const was = readRemote(text);
    if (!was) return undefined;
    const { type: _t, command: _c, args: _a, env: _e, ...since } = e;
    const original = { ...was, ...since };
    // A space at the end means it's the entry as it was written. Version 0.8.0 and older kept a rewritten one.
    const asWritten = typeof text === "string" && text.endsWith(" ") && isDeepStrictEqual(was, original);
    return { rules, original, undo: asWritten ? { text: text.slice(0, -1) } : {} };
  }
  const rest = args.slice(dash + 1);
  if (dash === -1 || !rest.length) return undefined;
  const { args: _, ...other } = e;
  const original = rest.length > 1 ? { ...e, command: rest[0], args: rest.slice(1) } : ({ ...other, command: rest[0] } as Local);
  return { rules, original, undo: { unwrap: dash + 2 } };
}

/** Already behind the guard by hand: run by name, by package, or from its own cli.js. The older name counts too. */
export const mentionsScope = (e: Local) =>
  [e.command, ...(e.args ?? [])].some((a) => /^(@sambstudio\/mcp-scope|overmydeadbot)(@|$)|(^|\/)(mcp-scope|overmydeadbot)$|\/(mcp-scope|overmydeadbot)\/dist\/cli\.js$/.test(a));

/** This exact version, from npm's own copy when it's there. Without --prefer-offline, npx asks the network every time, and with none it tries for over a minute before the server starts. */
const NPX = ["-y", "--prefer-offline", `${PACKAGE}@${VERSION}`];

export function selfCommand(e: Entry, team = false): string[] {
  if (team) return ["npx", ...NPX]; // the same words have to work on everyone's computer
  const here = fileURLToPath(import.meta.url);
  // From a clone, use the clone. From npm, use this exact version, so nothing changes until install runs again.
  if (!here.includes(`${sep}node_modules${sep}`)) return [process.execPath, join(dirname(here), "..", "cli.js")];
  return [isLocal(e) && /(^|\/)npx$/.test(e.command) ? e.command : "npx", ...NPX];
}

function wrap(e: Entry, rules: string, self: string[], text = JSON.stringify(e)): { to: Local; wrap?: string[] } {
  if (isLocal(e)) {
    const words = [...self, "--config", rules, "--", e.command];
    return { to: { ...e, command: words[0], args: [...words.slice(1), ...(e.args ?? [])] }, wrap: words };
  }
  const { type, url: _u, headers: _h, ...other } = e;
  return {
    to: {
      ...(type === undefined ? {} : { type: "stdio" }),
      command: self[0],
      args: [...self.slice(1), "--config", rules, "--remote"],
      env: { OVERMYDEADBOT_REMOTE: text },
      ...other,
    },
  };
}

/** `folder` is where the app starts it, for a server that belongs to one project. */
async function toolsOf(e: Entry, timeoutMs: number, folder?: string): Promise<Tool[]> {
  const env: Record<string, string> = {};
  if (isLocal(e))
    for (const [k, v] of Object.entries(isObj(e.env) ? e.env : {}))
      // Our own JSON keeps its variables: the guard fills them in when it connects.
      if (typeof v === "string") env[k] = k === "OVERMYDEADBOT_REMOTE" ? v : fill(v);
  const cwd = typeof e.cwd === "string" ? fill(e.cwd) : folder;
  const target = isLocal(e)
    ? { command: fill(e.command), args: (e.args ?? []).map(fill), env, cwd }
    : { url: e.url, headers: e.headers };
  const client = await connectUpstream(target, { quiet: true, timeoutMs });
  try {
    return await listAllTools(client);
  } finally {
    await disconnect(client);
  }
}

/** A rules file with safe defaults: reading runs as before, everything else asks a person. */
export function safeRules(tools: Tool[], label: string, logFile: string): string {
  const reads = readingTools(tools);
  const line = (t: Tool) => {
    const about = plain(t.description ?? "");
    return `    - ${JSON.stringify(t.name)}${about ? `  # ${about.length > 72 ? about.slice(0, 72).replace(/\s+\S*$/, "") + "..." : about}` : ""}`;
  };
  const asks = tools.filter((t) => !reads.has(t.name));
  return [
    `# overmydeadbot rules for ${plain(label)}. Written by \`overmydeadbot guard\`, yours to edit.`,
    "# Restart the app after a change.",
    "",
    "tools:",
    "  # Delete a line to hide that tool from the agent.",
    "  # A tool the server adds later stays hidden until you add it here.",
    "  allow:",
    ...tools.map(line),
    "",
    "# These wait for a person to say yes to each call. If the app can't ask, the call is refused.",
    "# Delete a line to let that tool run without asking.",
    ...(asks.length ? ["approve:", ...asks.map((t) => `  - ${JSON.stringify(t.name)}`)] : ["approve: []"]),
    "",
    "# To be asked again when a tool you allowed changes later, take the # off the next line.",
    `# remember: ${JSON.stringify(logFile.replace(/\.jsonl$/, ".tools.json"))}`,
    "",
    "log:",
    `  file: ${JSON.stringify(logFile)}`,
    "",
  ].join("\n");
}

/**
 * Where a server's rules go. For a team, from the top of the project, the way the settings file names it.
 * On most Macs Notes.yaml and notes.yaml are one file, so names that differ only in case each get a tag.
 */
function rulesPath(app: App, server: string, all: string[]): string {
  const safe = server.replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^\.+/, "_").slice(0, 60);
  const twin = all.some((s) => s !== server && s.toLowerCase() === server.toLowerCase());
  const tag = safe === server && !twin ? "" : `-${createHash("sha256").update(server).digest("hex").slice(0, 6)}`;
  return app.id === "team" ? `${TEAM_DIR}/${safe}${tag}.yaml` : join(scopeDir(), app.id, `${safe}${tag}.yaml`);
}

function wrongPlatform() {
  if (process.platform === "win32")
    throw new Error("guard isn't tested on Windows yet. Follow the manual steps in the README");
}

/** Settings files a project can have. */
export const FOLDER_FILES = [".mcp.json", join(".cursor", "mcp.json"), join(".vscode", "mcp.json"), join(".codex", "config.toml")];

/** Settings files in the current folder. They're often shared through git, so install names them and leaves them alone. */
function here(o: InstallOptions, out: (l: string) => void): number {
  let n = 0;
  const lines: string[] = [];
  const known = knownApps().map((a) => a.file);
  for (const file of FOLDER_FILES) {
    if (known.includes(resolve(file))) continue;
    let servers: unknown;
    try {
      const kind = kindOf(file);
      servers = (parseText(readFileSync(file, "utf8"), kind.format) as Obj | null)?.[kind.key];
    } catch {
      continue;
    }
    for (const [name, e] of Object.entries(isObj(servers) ? servers : {})) {
      if (o.servers?.length) continue;
      if (!isObj(e) || (isLocal(e) && (mentionsScope(e) || installed(e)))) continue;
      n++;
      if (signsIn(e)) lines.push(`  ${plain(name)}: ${SIGN_IN}`);
      else if (isLocal(e) || (isRemote(e) && !file.endsWith(".toml"))) {
        lines.push(`  ${plain(name)}: NOT covered. It's set up for this folder only. To cover it: npx ${PACKAGE} guard --file ${file}${file === ".mcp.json" ? ", or --team to cover it for everyone who uses this project" : ""}`);
      }
    }
  }
  if (lines.length) [`This folder`, ...lines, ""].forEach(out);
  return n;
}

/** Servers in VS Code profiles other than the default one. */
function otherProfiles(): number {
  const dir = join(vscodeUser(), "profiles");
  let n = 0;
  for (const id of existsSync(dir) ? readdirSync(dir) : [])
    try {
      const data = parseText(readFileSync(join(dir, id, "mcp.json"), "utf8"), "jsonc");
      if (isObj(data) && isObj(data.servers)) n += Object.keys(data.servers).length;
    } catch {
      // no servers there, or a file VS Code can't read either
    }
  return n;
}

/** Why this server can't be covered in this app, when that's the case. */
function notHere(app: App, e: unknown): string | undefined {
  if (!isObj(e)) return undefined;
  if (app.format === "toml" && "url" in e) return "NOT covered. In Codex, guard covers servers that run on your computer, not ones at an address yet.";
  if (e.sandboxEnabled === true) return "NOT covered. VS Code runs it in a sandbox, where the guard can't keep its log.";
  if ("url" in e && JSON.stringify(e).includes("${input:")) return "NOT covered. It uses a value VS Code asks you for, and guard can't see it.";
  return undefined;
}

/** Why a server is left alone before anything is started. Nothing, if the guard can go in front of it. */
export function leftAlone(app: App, e: unknown): string | undefined {
  const off = notHere(app, e);
  if (off) return off;
  if (app.project !== undefined && !existsSync(app.project)) return "left alone. The project's folder is gone.";
  if (!isLocal(e) && !isRemote(e))
    return isObj(e) && "url" in e ? "NOT covered. It connects in an older way (SSE) that the guard doesn't speak." : "left alone. I don't know this kind of entry.";
  if (signsIn(e)) return SIGN_IN;
  if (e.disabled === true || e.enabled === false) return "left alone. It's turned off.";
  return undefined;
}

/** Put the guard in front of the servers already set up in this person's apps. */
export async function install(o: InstallOptions = {}): Promise<{ changed: number; problems: number }> {
  if (!o.confirm || o.dryRun) return result(await pass(o));
  const out = o.out ?? ((l: string) => void process.stdout.write(l + "\n"));
  const seen: Seen = new Map();
  const first = await pass({ ...o, dryRun: true, seen });
  if (!first.pending) return result(first);
  if (!(await o.confirm("Change these settings? y/N "))) {
    out("Nothing was changed.");
    return result(first);
  }
  out("");
  return result(await pass({ ...o, seen, second: true }));
}
const result = (r: { changed: number; problems: number }) => ({ changed: r.changed, problems: r.problems });

async function pass(o: Pass): Promise<{ changed: number; problems: number; pending: number }> {
  wrongPlatform();
  const out = o.out ?? ((l: string) => void process.stdout.write(l + "\n"));
  const timeoutMs = o.timeoutMs ?? 60_000;
  let changed = 0;
  let problems = 0;
  let asksSomewhere = false;
  let covered = 0; // already behind the guard, by install or by hand
  let stuck = 0; // of those, the ones that needed an update and didn't get it
  let pending = 0; // what there is to change
  let total = 0;
  const names = new Set<string>();
  const seen: Seen = o.seen ?? new Map();
  const tell = o.second ? () => {} : out; // what the first look already said
  const apps = findApps(o);
  const found = apps.filter((a) => existsSync(a.file));

  if (o.confirm && !o.second && found.length) out("Starting each server once to read its tools. Nothing is changed yet.\n");
  for (const app of found) {
    tell(app.name);
    const say = (server: string, text: string) => out(`  ${plain(server)}: ${text}`);
    let text: string;
    let data: Obj;
    try {
      text = settingsText(app.file);
      data = parseSettings(app, text);
    } catch (e) {
      problems++;
      if (!seen.has(app.id)) out(`  Left alone: ${why(e)}.\n`);
      seen.set(app.id, { problem: true });
      continue;
    }

    const changes = new Map<string, Change>();
    const servers = Object.entries(serversIn(app, data));
    if (!servers.length) tell(app.id === "claude-code" ? "  No servers that work in every project." : "  No servers here.");
    for (const [name, entry] of servers) {
      if (o.servers?.length && !o.servers.includes(name)) continue;
      names.add(name);
      total++;
      const repeat = (text: string) => void (o.second || say(name, text));
      const off = leftAlone(app, entry);
      if (off) {
        repeat(off);
        continue;
      }
      if (!isLocal(entry) && !isRemote(entry)) continue; // leftAlone said so already
      const old = isLocal(entry) ? installed(entry) : undefined;
      if (!old && isLocal(entry) && mentionsScope(entry)) {
        covered++;
        repeat("left alone. You already set up the guard for it yourself.");
        continue;
      }
      if (old && !o.team && isTeamPath(old.rules)) {
        covered++;
        repeat("left alone. It's set up for everyone in this project. To update it: guard --team");
        continue;
      }
      const original = old?.original ?? entry;
      const move = o.team && old && !isTeamPath(old.rules) ? old.rules : undefined; // set up for one person before
      const named = old && !move ? old.rules : rulesPath(app, name, servers.map(([s]) => s));
      const rules = resolve(named);
      const written = old ? old.undo.text : entryText(text, app.format, wayTo(app), name);
      const { to: next, wrap: words } = wrap(original, named, o.self ?? selfCommand(original, o.team), written && written + " ");
      const kept = existsSync(rules);
      const changing = !kept || !isDeepStrictEqual(entry, next);
      const id = `${app.id}\n${name}`;
      const before = o.second ? seen.get(id) : undefined;
      if (o.second) {
        if (!before || !isDeepStrictEqual(before.entry, entry)) {
          problems++;
          say(name, "left alone. Its settings changed while I waited for your answer. Run guard again.");
          continue;
        }
        if (before.problem) problems++;
        if (old && (before.problem || !changing)) covered++;
        if (old && before.problem) stuck++;
        if (!before.tools || !changing) continue;
        if (kept !== before.kept) {
          problems++;
          say(name, `left alone. Its rules file ${kept ? "appeared" : "went away"} while I waited for your answer, so the rules aren't the ones you saw. Run guard again.`);
          continue;
        }
      }
      let wrote = false;
      let trouble = `I couldn't ${isLocal(original) ? "start" : "reach"} it to see its tools`;
      try {
        const tools = before?.tools ?? (await toolsOf(original, timeoutMs, app.project));
        if (!tools.length) throw new Error("it has no tools to put rules on");
        const starter = move && existsSync(move) ? readFileSync(move, "utf8") : safeRules(tools, `"${name}" in ${o.team ? "this project" : app.name}`, `./${rules.split(sep).pop()!.replace(/\.yaml$/, "")}.jsonl`);
        if (!o.dryRun && !kept) {
          if (o.team) teamDir(dirname(rules));
          else {
            privateDir(scopeDir());
            privateDir(dirname(rules));
          }
          writeFileSync(rules, starter, { mode: o.team ? 0o644 : 0o600 });
          wrote = true;
        }
        const reads = readingTools(tools);
        const from = kept ? rules : move && existsSync(move) ? move : undefined;
        trouble = BAD_RULES;
        const policy = from ? new Policy(rulesIn(from)) : new Policy({ approve: tools.filter((t) => !reads.has(t.name)).map((t) => t.name) });
        const { errors } = checkNames(policy.config, tools);
        if (errors.length) throw new Error(errors.join(" ").replace(/\.$/, ""));
        const shown = tools.filter((t) => policy.isAllowed(t.name, t));
        const asks = shown.filter((t) => policy.needsApproval(t.name, t));
        const hidden = tools.filter((t) => !policy.isAllowed(t.name, t));

        // Start it the way the app will, before touching the app's settings.
        trouble = "It didn't work behind the guard";
        if (!o.dryRun) {
          const through = new Set((await toolsOf(next, timeoutMs, app.project)).map((t) => t.name));
          if (through.size !== shown.length || shown.some((t) => !through.has(t.name)))
            throw new Error("it didn't show the same tools behind the guard");
          if (!isDeepStrictEqual(entry, next)) changes.set(name, { from: entry, to: next, wrap: words, unwrap: old?.undo.unwrap });
        }
        if (changing) pending++;
        if (old && isDeepStrictEqual(entry, next)) covered++;
        if (!o.second) seen.set(id, { entry, tools, kept });

        const parts = [`${count(tools.length, "tool")}.`];
        if (shown.length > asks.length) parts.push(`${shown.length - asks.length} only read, and run as before.`);
        if (asks.length) {
          asksSomewhere = true;
          const worst = (t: Tool) => (/delete|remove|drop|destroy|purge|truncate/i.test(t.name) ? 0 : 1);
          const names = [...asks].sort((a, b) => worst(a) - worst(b)).slice(0, 4).map((t) => plain(t.name)).join(", ");
          parts.push(`${asks.length} ask you first: ${names}${asks.length > 4 ? `, and ${asks.length - 4} more` : ""}.`);
        }
        if (hidden.length) parts.push(`${hidden.length} hidden by your rules.`);
        if (kept) parts.push("Kept the rules you had.");
        if (o.dryRun && old && changing) parts.push("Already behind the guard. This updates it.");
        if (wrote && old && !move) {
          parts.push("Its rules file was missing. I wrote a new one.");
          if (o.second) say(name, parts.at(-1)!);
        }
        if (o.second) continue;
        say(name, parts.join(" "));
        if (o.team && JSON.stringify(original).includes(homedir()))
          out("    Its own settings name a folder on your computer, so it may not start for others.");
        out(`    Rules: ${o.team ? named : short(rules)}${o.dryRun && !kept ? " (not written yet)" : ""}`);
      } catch (e) {
        if (wrote) rmSync(rules, { force: true });
        if (e instanceof SignInNeeded && !old) {
          say(name, SIGN_IN);
          seen.set(id, { entry });
          continue;
        }
        problems++;
        seen.set(id, { entry, problem: true });
        say(name, `left alone. ${trouble}: ${why(e)}.`);
        if (old) {
          covered++;
          stuck++;
          const [gone, bad] = [!existsSync(rules), trouble === BAD_RULES];
          out(`    Its settings still go through the guard, ${gone || bad ? `but its rules file ${gone ? "is missing" : "has a problem"}, so the app can't start it until that's fixed` : "as they did before"}.`);
        }
      }
    }

    if (app.id === "vscode-user") {
      const more = otherProfiles();
      total += more;
      if (more) tell(`  NOT covered: ${count(more, "server")} in your other VS Code profiles.`);
    }

    if (changes.size) {
      try {
        const r = edit(app, changes);
        changed += changes.size - r.skipped.length;
        for (const s of r.skipped) {
          problems++;
          if (isOld(changes.get(s))) covered++, stuck++;
          say(s, "left alone after all. Its settings changed while I was working. Run guard again.");
        }
        out(`  Changed ${short(app.file)}`);
        out(`  Backup: ${short(r.backup)}`);
      } catch (e) {
        problems++;
        for (const c of changes.values()) if (isOld(c)) covered++, stuck++;
        out(`  Nothing changed here. I couldn't save ${short(app.file)}: ${why(e)}.`);
      }
    }
    if (!o.second || changes.size) out("");
  }

  if (!o.file && !o.team) total += here(o, tell);

  for (const s of o.servers ?? [])
    if (!names.has(s)) {
      problems++;
      tell(`No server called "${plain(s)}" in ${found.filter((a) => a.project === undefined).map((a) => a.name).join(", ") || "any app"}.`);
    }
  if (!found.length) {
    out("I didn't find any app settings. I looked for:");
    for (const a of apps) out(`  ${a.name}: ${short(a.file)}`);
    if (!o.file && !o.team) out(`Once one of them has an MCP server, run this again. To see what the guard does without one: npx ${PACKAGE} try`);
    return { changed, problems: problems + 1, pending };
  }
  if (asksSomewhere && !o.second) out("If your app can't show the question, a call that needs your yes is refused. It never runs unasked.");
  if (o.dryRun && pending) {
    if (!o.confirm) out("Nothing was changed. Run it again without --dry-run to do it.");
    else out(`I keep a backup of each settings file, and unguard puts ${pending === 1 ? "this" : "all of it"} back.`);
  }
  else if (changed) {
    out(`Done: ${count(changed, "server")} behind the guard. Restart the app to use it.`);
    if (o.team) {
      out(`Commit .mcp.json and ${TEAM_DIR}/. Everyone who opens this project gets the same rules, and each person says yes to their own calls.`);
      out("An agent that can edit files here can edit the rules too. Review changes to them like code.");
    }
    if (asksSomewhere && !o.team && !o.file) {
      out(`See it work: after the restart, have your agent use one of the tools that ask, and say no. npx ${PACKAGE} doctor then shows when the last call came through.`);
      out("If an update changes a tool you allowed, the guard can ask you again. Take the # off remember in the rules file to turn that on.");
    }
    out(`Undo: npx ${PACKAGE} unguard${o.team ? " --team" : o.file ? ` --file ${JSON.stringify(o.file)}` : ""}`);
  } else if (stuck) out(`Nothing was changed. ${count(covered, "server")} ${covered === 1 ? "is" : "are"} still behind the guard, set up before. What went wrong is above.`);
  else if (covered) out(`Already set up: ${count(covered, "server")} behind the guard. Nothing needed changing.`);
  else if (total) out("Nothing is protected. The servers I found are listed above, with why.");
  else {
    out("Nothing is protected. I didn't find any MCP servers.");
    out(`If you add one later, run this again. To see what the guard does without one: npx ${PACKAGE} try`);
  }
  return { changed, problems, pending };
}
const isOld = (c: Change | undefined) => isLocal(c?.from) && Boolean(installed(c.from));
function rulesIn(path: string) {
  try {
    return loadConfig(path);
  } catch (e) {
    throw new Error(whyRules(e));
  }
}

/** Put every server that install changed back the way it was. Needs nothing but the settings file. */
export function uninstall(o: InstallOptions = {}): { changed: number; problems: number } {
  wrongPlatform();
  const out = o.out ?? ((l: string) => void process.stdout.write(l + "\n"));
  let changed = 0;
  let problems = 0;
  const kept = new Set<string>();
  for (const app of findApps(o)) {
    if (!existsSync(app.file)) continue;
    try {
      const servers = serversIn(app, parseSettings(app, settingsText(app.file)));
      const changes = new Map<string, Change>();
      for (const [name, entry] of Object.entries(servers)) {
        if (o.servers?.length && !o.servers.includes(name)) continue;
        const ours = isLocal(entry) ? installed(entry) : undefined;
        if (!ours) continue;
        changes.set(name, { from: entry, to: ours.original, ...ours.undo });
        kept.add(isTeamPath(ours.rules) ? dirname(ours.rules) : short(ours.rules.startsWith(oldDir() + sep) ? oldDir() : scopeDir()));
      }
      if (!changes.size) continue;
      out(`${app.name}: ${o.dryRun ? "would put back" : "put back"} ${[...changes.keys()].map(plain).join(", ")}`);
      if (o.dryRun) continue;
      const r = edit(app, changes);
      changed += changes.size - r.skipped.length;
      problems += r.skipped.length;
      for (const s of r.skipped) out(`  ${plain(s)}: its settings changed while I was working. Run unguard again.`);
      out(`  Backup: ${short(r.backup)}`);
    } catch (e) {
      problems++;
      out(`${app.name}: left alone. ${why(e)}.`);
    }
  }
  if (o.dryRun) out("Nothing was changed.");
  else if (changed) out(`Done. Restart the app. Your rules and call logs are still in ${[...kept].join(" and ")}; delete ${kept.size > 1 ? "them" : "it"} if you don't want them.`);
  else if (!problems) out("Nothing to undo.");
  return { changed, problems };
}
