#!/usr/bin/env node
import { relative } from "node:path";
import { findConfig, loadConfig } from "./config.js";
import { runInit, runInspect } from "./inspect.js";
import { install, uninstall, type InstallOptions } from "./install.js";
import { runProxy } from "./proxy.js";
import { VERSION } from "./upstream.js";

const HELP = `mcp-scope ${VERSION}
Put a scope in front of any MCP server: fewer tools, fixed arguments, approvals, a log.

Set it up
  mcp-scope install                put it in front of the servers in Claude Desktop, Claude Code and Cursor
  mcp-scope install --dry-run      show what would change, and change nothing
  mcp-scope uninstall              put everything back

  --app <name>      only claude-desktop, claude-code or cursor
  --server <name>   only this server
  --file <path>     another settings file with "mcpServers" in it

By hand
  mcp-scope [--config file] -- <server command> [args...]    run the server behind the scope
  mcp-scope inspect [--config file] -- <server command>       show what the agent will see
  mcp-scope init -- <server command> > mcp-scope.yaml         write a starter config

The config is read from --config, then $MCP_SCOPE_CONFIG, then ./mcp-scope.yaml.

Example
  mcp-scope -- npx -y @modelcontextprotocol/server-everything
`;

function parse(argv: string[]) {
  const dash = argv.indexOf("--");
  const own = dash === -1 ? argv : argv.slice(0, dash);
  const server = dash === -1 ? [] : argv.slice(dash + 1);
  let cmd: "run" | "inspect" | "init" = "run";
  let config: string | undefined;
  for (let i = 0; i < own.length; i++) {
    const a = own[i];
    if (a === "inspect" || a === "init") cmd = a;
    else if (a === "--config" || a === "-c") config = own[++i];
    else if (a.startsWith("--config=")) config = a.slice(9);
    else if (a === "--help" || a === "-h") return { help: true as const };
    else if (a === "--version" || a === "-v") return { version: true as const };
    else throw new Error(`unknown option "${a}". Put the server command after --`);
  }
  return { cmd, config, server };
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
  if (!p.server.length) {
    process.stderr.write(HELP);
    process.exit(2);
  }
  const [command, ...args] = p.server;

  if (p.cmd === "init") return runInit(command, args);

  const path = findConfig(p.config);
  const config = loadConfig(path);
  if (p.cmd === "inspect") return runInspect(config, command, args, path ? relative(process.cwd(), path) || path : undefined);

  if (!path) process.stderr.write("[mcp-scope] no config found: passing every tool through, logging nothing\n");
  await runProxy(config, command, args);
}

main().catch((err) => {
  process.stderr.write(`mcp-scope: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
