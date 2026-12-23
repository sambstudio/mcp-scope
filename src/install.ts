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
import { loadConfig } from "./config.js";
import { Policy } from "./policy.js";
import { changeServers, entryText, isObj, parseText, type Change, type Format, type Obj } from "./settings.js";
import { connectUpstream, disconnect, fill, listAllTools, SignInNeeded, VERSION } from "./upstream.js";

const PACKAGE = "@sambstudio/mcp-scope";
const APPS = ["claude-desktop", "claude-code", "cursor", "codex", "vscode"] as const;

type App = {
  id: string;
  name: string;
  file: string;
  format: Format;
  /** The setting that holds the servers. */
  key: string;
};
export type InstallOptions = {
  /** Only these apps. */
  apps?: string[];
  /** Only these servers, by the name they have in the app's settings. */
  servers?: string[];
  /** Another settings file, instead of the known apps. */
  file?: string;
  dryRun?: boolean;
  /** How an app starts mcp-scope. Set by tests; worked out from where this file is otherwise. */
  self?: string[];
  timeoutMs?: number;
  out?: (line: string) => void;
};

const isStrings = (v: unknown): v is string[] => Array.isArray(v) && v.every((s) => typeof s === "string");
/** Names and descriptions come from other people's servers: keep them to one plain line. */
const plain = (s: string) => s.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ").trim();
const short = (p: string) => (p === homedir() || p.startsWith(homedir() + sep) ? "~" + p.slice(homedir().length) : p);
const count = (n: number, one: string, many = one + "s") => `${n} ${n === 1 ? one : many}`;
const scopeDir = () => join(homedir(), ".mcp-scope");
const why = (e: unknown) => plain(e instanceof Error ? e.message : String(e));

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

function knownApps(): (App & { app: (typeof APPS)[number] })[] {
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

function findApps(o: InstallOptions): App[] {
  if (o.file) {
    const file = resolve(o.file);
    return [{ id: `file-${createHash("sha256").update(file).digest("hex").slice(0, 8)}`, name: short(file), file, ...kindOf(file) }];
  }
  for (const a of o.apps ?? [])
    if (!(APPS as readonly string[]).includes(a)) throw new Error(`unknown app "${a}". Use ${APPS.join(", ")}, or --file`);
  return knownApps().filter((a) => !o.apps?.length || o.apps.includes(a.app));
}

function parseSettings(app: App, text: string): Obj {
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
const serversIn = (app: App, data: Obj): Obj => (isObj(data[app.key]) ? (data[app.key] as Obj) : {});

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
  const text = readFileSync(file, "utf8");
  const servers = serversIn(app, parseSettings(app, text));
  const skipped = [...changes].filter(([name, c]) => !Object.hasOwn(servers, name) || !isDeepStrictEqual(servers[name], c.from)).map(([name]) => name);
  const next = changeServers(text, app.format, app.key, new Map([...changes].filter(([name]) => !skipped.includes(name))));
  const saved = backup(app, text);
  const tmp = `${file}.mcp-scope-${process.pid}.tmp`;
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
const isLocal = (e: unknown): e is Local =>
  isObj(e) && typeof e.command === "string" && (e.args === undefined || isStrings(e.args));

type Remote = Obj & { url: string; headers?: Record<string, string> };
const isHeaders = (v: unknown): v is Record<string, string> => isObj(v) && Object.values(v).every((x) => typeof x === "string");
const HTTP = [undefined, "http", "streamable-http", "streamableHttp"];
/** A server at an address, reached the current way (streamable HTTP). */
const isRemote = (e: unknown): e is Remote =>
  isObj(e) && !("command" in e) && typeof e.url === "string" && HTTP.includes(e.type as string | undefined) &&
  (e.headers === undefined || isHeaders(e.headers));
/** These sign in through a browser, and the app keeps the sign-in. mcp-scope can't use it. */
const signsIn = (e: Obj) => "oauth" in e || "oauthClientId" in e || "auth" in e || "headersHelper" in e;
const SIGN_IN = "NOT covered. It needs a sign-in, and mcp-scope can't do that for you yet.";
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
function installed(e: Local): { rules: string; original: Entry; undo: Pick<Change, "unwrap" | "text"> } | undefined {
  const args = e.args ?? [];
  const dash = args.indexOf("--");
  const own = dash === -1 ? args : args.slice(0, dash);
  const rules = own[own.indexOf("--config") + 1];
  if (!own.includes("--config") || !rules?.startsWith(scopeDir() + sep)) return undefined;
  if (own.includes("--remote")) {
    const text = isObj(e.env) ? e.env.MCP_SCOPE_REMOTE : undefined;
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

/** Already behind mcp-scope by hand: run by name, by package, or from its own cli.js. */
const mentionsScope = (e: Local) =>
  [e.command, ...(e.args ?? [])].some((a) => /^@sambstudio\/mcp-scope(@|$)|(^|\/)mcp-scope$|\/mcp-scope\/dist\/cli\.js$/.test(a));

function selfCommand(e: Entry): string[] {
  const here = fileURLToPath(import.meta.url);
  // From a clone, use the clone. From npm, use this exact version, so nothing changes until install runs again.
  if (!here.includes(`${sep}node_modules${sep}`)) return [process.execPath, join(dirname(here), "cli.js")];
  return [isLocal(e) && /(^|\/)npx$/.test(e.command) ? e.command : "npx", "-y", `${PACKAGE}@${VERSION}`];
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
      env: { MCP_SCOPE_REMOTE: text },
      ...other,
    },
  };
}

async function toolsOf(e: Entry, timeoutMs: number): Promise<Tool[]> {
  const env: Record<string, string> = {};
  if (isLocal(e))
    for (const [k, v] of Object.entries(isObj(e.env) ? e.env : {}))
      // Our own JSON keeps its variables: mcp-scope fills them in when it connects.
      if (typeof v === "string") env[k] = k === "MCP_SCOPE_REMOTE" ? v : fill(v);
  const cwd = typeof e.cwd === "string" ? fill(e.cwd) : undefined;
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
    `# mcp-scope rules for ${plain(label)}. Written by \`mcp-scope install\`, yours to edit.`,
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
    "log:",
    `  file: ${JSON.stringify(logFile)}`,
    "",
  ].join("\n");
}

function rulesPath(app: App, server: string): string {
  const safe = server.replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^\.+/, "_").slice(0, 60);
  const tag = safe === server ? "" : `-${createHash("sha256").update(server).digest("hex").slice(0, 6)}`;
  return join(scopeDir(), app.id, `${safe}${tag}.yaml`);
}

function wrongPlatform() {
  if (process.platform === "win32")
    throw new Error("install isn't tested on Windows yet. Follow the manual steps in the README");
}

/** Settings files in the current folder. They're often shared through git, so install names them and leaves them alone. */
function here(o: InstallOptions, out: (l: string) => void): number {
  let n = 0;
  const lines: string[] = [];
  const known = knownApps().map((a) => a.file);
  for (const file of [".mcp.json", join(".cursor", "mcp.json"), join(".vscode", "mcp.json"), join(".codex", "config.toml")]) {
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
        lines.push(`  ${plain(name)}: NOT covered. It's set up for this folder only. To cover it: npx ${PACKAGE} install --file ${file}`);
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
  if (app.format === "toml" && "url" in e) return "NOT covered. In Codex, install covers servers that run on your computer, not ones at an address yet.";
  if (e.sandboxEnabled === true) return "NOT covered. VS Code runs it in a sandbox, where mcp-scope can't keep its log.";
  if ("url" in e && JSON.stringify(e).includes("${input:")) return "NOT covered. It uses a value VS Code asks you for, and install can't see it.";
  return undefined;
}

/** Put mcp-scope in front of the servers already set up in this person's apps. */
export async function install(o: InstallOptions = {}): Promise<{ changed: number; problems: number }> {
  wrongPlatform();
  const out = o.out ?? ((l: string) => void process.stdout.write(l + "\n"));
  const timeoutMs = o.timeoutMs ?? 60_000;
  let changed = 0;
  let problems = 0;
  let asksSomewhere = false;
  let covered = 0; // already behind mcp-scope, by install or by hand
  let would = 0;
  let total = 0;
  const seen = new Set<string>();
  const apps = findApps(o);
  const found = apps.filter((a) => existsSync(a.file));

  for (const app of found) {
    out(app.name);
    const say = (server: string, text: string) => out(`  ${plain(server)}: ${text}`);
    let text: string;
    let data: Obj;
    try {
      text = readFileSync(app.file, "utf8");
      data = parseSettings(app, text);
    } catch (e) {
      problems++;
      out(`  Left alone: ${why(e)}.\n`);
      continue;
    }

    const changes = new Map<string, Change>();
    const servers = Object.entries(serversIn(app, data));
    if (!servers.length) out(app.id === "claude-code" ? "  No servers that work in every project." : "  No servers here.");
    for (const [name, entry] of servers) {
      if (o.servers?.length && !o.servers.includes(name)) continue;
      seen.add(name);
      total++;
      const off = notHere(app, entry);
      if (off) {
        say(name, off);
        continue;
      }
      if (!isLocal(entry) && !isRemote(entry)) {
        say(name, isObj(entry) && "url" in entry ? "NOT covered. It connects in an older way (SSE) that mcp-scope doesn't speak." : "left alone. I don't know this kind of entry.");
        continue;
      }
      if (signsIn(entry)) {
        say(name, SIGN_IN);
        continue;
      }
      if (entry.disabled === true || entry.enabled === false) {
        say(name, "left alone. It's turned off.");
        continue;
      }
      const old = isLocal(entry) ? installed(entry) : undefined;
      if (!old && isLocal(entry) && mentionsScope(entry)) {
        covered++;
        say(name, "left alone. You already set up mcp-scope for it yourself.");
        continue;
      }
      const original = old?.original ?? entry;
      const rules = old?.rules ?? rulesPath(app, name);
      const written = old ? old.undo.text : entryText(text, app.format, app.key, name);
      const { to: next, wrap: words } = wrap(original, rules, o.self ?? selfCommand(original), written && written + " ");
      const kept = existsSync(rules);
      let wrote = false;
      try {
        const tools = await toolsOf(original, timeoutMs);
        if (!tools.length) throw new Error("it has no tools to put rules on");
        const starter = safeRules(tools, `"${name}" in ${app.name}`, `./${rules.split(sep).pop()!.replace(/\.yaml$/, "")}.jsonl`);
        if (!o.dryRun && !kept) {
          privateDir(scopeDir());
          privateDir(dirname(rules));
          writeFileSync(rules, starter, { mode: 0o600 });
          wrote = true;
        }
        const reads = readingTools(tools);
        const policy = kept
          ? new Policy(loadConfig(rules))
          : new Policy({ approve: tools.filter((t) => !reads.has(t.name)).map((t) => t.name) });
        const shown = tools.filter((t) => policy.isAllowed(t.name, t));
        const asks = shown.filter((t) => policy.needsApproval(t.name, t));
        const hidden = tools.filter((t) => !policy.isAllowed(t.name, t));

        // Start it the way the app will, before touching the app's settings.
        if (!o.dryRun) {
          const through = new Set((await toolsOf(next, timeoutMs)).map((t) => t.name));
          if (through.size !== shown.length || shown.some((t) => !through.has(t.name)))
            throw new Error("it didn't show the same tools behind mcp-scope");
          if (!isDeepStrictEqual(entry, next)) changes.set(name, { from: entry, to: next, wrap: words, unwrap: old?.undo.unwrap });
        }
        if (old) covered++;
        else would++;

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
        say(name, parts.join(" "));
        out(`    Rules: ${short(rules)}${o.dryRun && !kept ? " (not written yet)" : ""}`);
      } catch (e) {
        if (wrote) rmSync(rules, { force: true });
        if (e instanceof SignInNeeded) {
          say(name, SIGN_IN);
          continue;
        }
        problems++;
        say(name, `left alone. I couldn't ${isLocal(original) ? "start" : "reach"} it to see its tools: ${why(e)}.`);
      }
    }

    const single = Object.values(isObj(data.projects) ? data.projects : {}).flatMap((p) =>
      isObj(p) && isObj(p.mcpServers) ? Object.values(p.mcpServers) : [],
    );
    total += single.length;
    if (single.length) out(`  NOT covered: ${count(single.length, "server")} set up for one project only.`);

    if (app.id === "vscode-user") {
      const more = otherProfiles();
      total += more;
      if (more) out(`  NOT covered: ${count(more, "server")} in your other VS Code profiles.`);
    }

    if (changes.size) {
      try {
        const r = edit(app, changes);
        changed += changes.size - r.skipped.length;
        for (const s of r.skipped) {
          problems++;
          say(s, "left alone after all. Its settings changed while I was working. Run install again.");
        }
        out(`  Changed ${short(app.file)}`);
        out(`  Backup: ${short(r.backup)}`);
      } catch (e) {
        problems++;
        out(`  Nothing changed here. I couldn't save ${short(app.file)}: ${why(e)}.`);
      }
    }
    out("");
  }

  if (!o.file) total += here(o, out);

  for (const s of o.servers ?? [])
    if (!seen.has(s)) {
      problems++;
      out(`No server called "${plain(s)}" in ${found.map((a) => a.name).join(", ") || "any app"}.`);
    }
  if (!found.length) {
    out("I didn't find any app settings. I looked for:");
    for (const a of apps) out(`  ${a.name}: ${short(a.file)}`);
    return { changed, problems: problems + 1 };
  }
  if (asksSomewhere) out("If your app can't show the question, a call that needs your yes is refused. It never runs unasked.");
  if (o.dryRun && would) out("Nothing was changed. Run it again without --dry-run to do it.");
  else if (changed) {
    out(`Done: ${count(changed, "server")} behind mcp-scope. Restart the app to use it.`);
    out(`Undo: npx ${PACKAGE} uninstall${o.file ? ` --file ${JSON.stringify(o.file)}` : ""}`);
  } else if (covered) out(`Already set up: ${count(covered, "server")} behind mcp-scope. Nothing needed changing.`);
  else if (total) out("Nothing is protected. The servers I found are listed above, with why.");
  else {
    out("Nothing is protected. I didn't find any MCP servers.");
    out("If you add one later, run this again.");
  }
  return { changed, problems };
}

/** Put every server that install changed back the way it was. Needs nothing but the settings file. */
export function uninstall(o: InstallOptions = {}): { changed: number; problems: number } {
  wrongPlatform();
  const out = o.out ?? ((l: string) => void process.stdout.write(l + "\n"));
  let changed = 0;
  let problems = 0;
  for (const app of findApps(o)) {
    if (!existsSync(app.file)) continue;
    try {
      const servers = serversIn(app, parseSettings(app, readFileSync(app.file, "utf8")));
      const changes = new Map<string, Change>();
      for (const [name, entry] of Object.entries(servers)) {
        if (o.servers?.length && !o.servers.includes(name)) continue;
        const ours = isLocal(entry) ? installed(entry) : undefined;
        if (ours) changes.set(name, { from: entry, to: ours.original, ...ours.undo });
      }
      if (!changes.size) continue;
      out(`${app.name}: ${o.dryRun ? "would put back" : "put back"} ${[...changes.keys()].map(plain).join(", ")}`);
      if (o.dryRun) continue;
      const r = edit(app, changes);
      changed += changes.size - r.skipped.length;
      problems += r.skipped.length;
      for (const s of r.skipped) out(`  ${plain(s)}: its settings changed while I was working. Run uninstall again.`);
      out(`  Backup: ${short(r.backup)}`);
    } catch (e) {
      problems++;
      out(`${app.name}: left alone. ${why(e)}.`);
    }
  }
  if (o.dryRun) out("Nothing was changed.");
  else if (changed) out(`Done. Restart the app. Your rules and call logs are still in ${short(scopeDir())}; delete it if you don't want them.`);
  else if (!problems) out("Nothing to undo.");
  return { changed, problems };
}
