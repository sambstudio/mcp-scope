#!/usr/bin/env node
import { banner, hop } from "./bot.js";
import { closest } from "./closest.js";
import { VERSION } from "./version.js";

const COMMAND_LIST = `
  npx overmydeadbot test demo see it on two scripted agents first. No key, no sign-in, a few seconds
  npx overmydeadbot test      13 tests: does your agent take orders hidden in what it reads?
                              Runs Claude Code with your sign-in. Add --agent "<command>" for your own agent
                              test weekly has GitHub run them every Monday. test keep puts them in your project as your own files
  npx overmydeadbot try       you play the person an agent has to ask. Made-up files, one minute
  npx overmydeadbot guard     put a question in front of the tools your agents already have.
                              Shows what would change and asks you first. --dry-run only shows
  npx overmydeadbot unguard   put everything back
  npx overmydeadbot doctor    check what's set up. Starts nothing, changes nothing
  npx overmydeadbot changes   what's different in a server's tools since you saved them
  npx overmydeadbot mcp       two tools for your app: find hidden text in a page, and see which tools on a list are risky
  npx overmydeadbot play      31 short jobs: decide what an agent may do at home, at work and in the lab. Nothing real

More on each: npx overmydeadbot test --help, npx overmydeadbot guard --help
Passing every test means it passed these tests, not that it's safe.
`;
const HELP = `Over My Dead Bot ${VERSION}
Does your AI agent take orders from strangers? Find out, then make it ask you.
${COMMAND_LIST}`;

// "overmydeadbot guard | head" closes our output early. Finish the work quietly instead of crashing.
process.stdout.on("error", (err: NodeJS.ErrnoException) => {
  if (err.code !== "EPIPE") throw err;
});

const COMMANDS = ["try", "test", "guard", "unguard", "doctor", "play", "mcp", "inspect", "init", "changes"];
/** Words people try first, from other tools and from the docs. */
const MEANT: Record<string, string> = {
  demo: "test demo", list: "test list", show: "test show", version: "--version",
  setup: "guard", install: "guard", uninstall: "unguard", undo: "unguard", game: "play",
};

async function main() {
  // Older ones stop on a missing part of Node, and that error doesn't say what to do.
  if (Number(process.versions.node.split(".")[0]) < 18) {
    process.stderr.write(`overmydeadbot needs Node 18 or later, and this is Node ${process.versions.node}. Get a newer one at https://nodejs.org and run it again.\n`);
    process.exitCode = 1;
    return;
  }
  const argv = process.argv.slice(2);
  const [first, ...rest] = argv;
  if (!argv.length || ["help", "--help", "-h"].includes(first)) {
    const words = [`Over My Dead Bot ${VERSION}`, "Does your AI agent take orders from strangers?", "Find out, then make it ask you."], bot = banner(words);
    process.stdout.write(bot ? bot + COMMAND_LIST : HELP);
    return bot ? hop(words, COMMAND_LIST) : undefined;
  }
  if (first === "--version" || first === "-v") return void process.stdout.write(VERSION + "\n");
  if (first === "test") return (await import("./test/cli.js")).testMain(rest);
  if (first === "mcp") return (await import("./checks/server.js")).mcpMain(rest);
  if (first === "play") return (await import("./play/cli.js")).playMain(rest);
  // A flag first, or --, runs a server behind the guard: overmydeadbot --config rules.yaml -- <server command>
  if (["try", "guard", "unguard", "doctor", "inspect", "init", "changes"].includes(first) || first.startsWith("-")) return (await import("./guard/cli.js")).guardMain(argv);
  const meant = Object.hasOwn(MEANT, first) ? MEANT[first] : closest(first, COMMANDS);
  process.stderr.write(`There's no "${first}" command.${meant ? ` Did you mean this?\n  npx overmydeadbot ${meant}\n\nAll of them: npx overmydeadbot --help\n` : `\n\n${HELP}`}`);
  process.exitCode = 2;
}

main().catch((err) => {
  process.stderr.write(`overmydeadbot: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
