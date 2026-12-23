#!/usr/bin/env node
import { relative } from "node:path";
import { findConfig, loadConfig } from "./config.js";
import { runInit, runInspect } from "./inspect.js";
import { install, readRemote, uninstall, type InstallOptions } from "./install.js";
import { runProxy } from "./proxy.js";
import { VERSION, type Target } from "./upstream.js";

const HELP = `mcp-scope ${VERSION}
Put a scope in front of any MCP server: fewer tools, fixed arguments, approvals, a log.

Set it up
  mcp-scope install                put it in front of the servers in Claude Code, Claude Desktop, Cursor,
                                   Codex and VS Code
  mcp-scope install --dry-run      show what would change, and change nothing
  mcp-scope uninstall              put everything back

  --app <name>      only claude-code, claude-desktop, cursor, codex or vscode
  --server <name>   only this server
  --file <path>     another settings file, like .mcp.json or .vscode/mcp.json

By hand
  mcp-scope [--config file] -- <server command> [args...]    run the server behind the scope
  mcp-scope inspect [--config file] -- <server command>       show what the agent will see
  mcp-scope init -- <server command> > mcp-scope.yaml         write a starter config

  --read-only   show only the tools the server marks read-only. Works with or without a config

  For a server at an address, use --url instead of -- <server command>:
  mcp-scope --config file --url http://localhost:7777/mcp [--header 'Authorization: Bearer \${TOKEN}']

The config is read from --config, then $MCP_SCOPE_CONFIG, then ./mcp-scope.yaml.

Example
  mcp-scope -- npx -y @modelcontextprotocol/server-everything
`;

/** Written by install. The address and its token stay in the environment, out of the process list. */
function remoteTarget(): Target {
  const t = readRemote(process.env.MCP_SCOPE_REMOTE);
  if (!t) throw new Error("--remote needs MCP_SCOPE_REMOTE, which install writes");
  return t;
}

function parse(argv: string[]) {
  const dash = argv.indexOf("--");
  const own = dash === -1 ? argv : argv.slice(0, dash);
  const server = dash === -1 ? [] : argv.slice(dash + 1);
  let cmd: "run" | "inspect" | "init" = "run";
  let config: string | undefined;
  let url: string | undefined;
  let remote = false;
  let readOnly = false;
  const headers: Record<string, string> = {};
  for (let i = 0; i < own.length; i++) {
    const a = own[i];
    if (a === "inspect" || a === "init") cmd = a;
    else if (a === "--config" || a === "-c") config = own[++i];
    else if (a.startsWith("--config=")) config = a.slice(9);
    else if (a === "--url") url = own[++i];
    else if (a.startsWith("--url=")) url = a.slice(6);
    else if (a === "--header" || a.startsWith("--header=")) {
      const h = a === "--header" ? (own[++i] ?? "") : a.slice(9);
      const at = h.indexOf(":");
      if (at < 1) throw new Error("--header needs 'Name: value'");
      headers[h.slice(0, at).trim()] = h.slice(at + 1).trim();
    } else if (a === "--remote") remote = true;
    else if (a === "--read-only") readOnly = true;
    else if (a === "--help" || a === "-h") return { help: true as const };
    else if (a === "--version" || a === "-v") return { version: true as const };
    else throw new Error(`unknown option "${a}". Put the server command after --`);
  }
  if (remote) return { cmd, config, readOnly, target: remoteTarget() };
  if (url !== undefined && server.length) throw new Error("use either --url or a server command, not both");
  if (url) return { cmd, config, readOnly, target: { url, headers } as Target };
  if (!server.length) return { cmd, config };
  return { cmd, config, readOnly, target: { command: server[0], args: server.slice(1) } as Target };
}

function parseInstall(argv: string[]): InstallOptions {
  const o: InstallOptions = { apps: [], servers: [] };
  for (let i = 0; i < argv.length; i++) {
    const [flag, inline] = argv[i].startsWith("--") ? argv[i].split(/=(.*)/s) : [argv[i]];
    if (flag === "--dry-run") {
      o.dryRun = true;
      continue;
    }
    if (!["--app", "--server", "--file"].includes(flag)) throw new Error(`unknown option "${argv[i]}". See mcp-scope --help`);
    const value = inline ?? argv[++i];
    if (!value) throw new Error(`${flag} needs a value`);
    if (flag === "--app") o.apps!.push(value);
    else if (flag === "--server") o.servers!.push(value);
    else o.file = value;
  }
  return o;
}

async function main() {
  const [first, ...rest] = process.argv.slice(2);
  if (first === "install" || first === "uninstall") {
    if (rest.includes("--help") || rest.includes("-h")) return void process.stdout.write(HELP);
    const o = parseInstall(rest);
    const r = first === "install" ? await install(o) : uninstall(o);
    process.exitCode = r.problems ? 1 : 0;
    return;
  }
  const p = parse(process.argv.slice(2));
  if ("help" in p) return void process.stdout.write(HELP);
  if ("version" in p) return void process.stdout.write(VERSION + "\n");
  const { target } = p;
  if (!target) {
    process.stderr.write(HELP);
    process.exit(2);
  }
  if (p.cmd === "init") return runInit(target);

  const path = findConfig(p.config);
  const config = loadConfig(path);
  if (p.readOnly) config.tools = { ...config.tools, read_only: true };
  const source = [path && shownPath(path), p.readOnly && "--read-only"].filter(Boolean).join(" and ");
  if (p.cmd === "inspect") return runInspect(config, target, source || undefined);

  if (!path)
    process.stderr.write(
      `[mcp-scope] no config found: ${p.readOnly ? "showing the tools the server marks read-only" : "passing every tool through"}, logging nothing\n`,
    );
  await runProxy(config, target);
}

// "mcp-scope install | head" closes our output early. Finish the work quietly instead of crashing.
process.stdout.on("error", (err: NodeJS.ErrnoException) => {
  if (err.code !== "EPIPE") throw err;
});

main().catch((err) => {
  process.stderr.write(`mcp-scope: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});

// Show a config path the short way when it's under the current folder, and in full otherwise,
// so it never comes out as a long chain of ../
function shownPath(path: string): string {
  const rel = relative(process.cwd(), path);
  return rel && !rel.startsWith("..") ? rel : path;
}
