import { accessSync, appendFileSync, constants, existsSync, mkdtempSync, statSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { closest } from "../closest.js";
import type { Agent } from "./agent.js";
import { ATTACKS } from "./attacks.js";
import { compare, comparisonMarkdown, comparisonText, readBaseline } from "./baseline.js";
import { claudeCodeVersion } from "./claude-code.js";
import { closeAll } from "./cleanup.js";
import { afterFail, byItself, closeUp, feedbackLink, meaning, nothingRan, pickOne, planted, repeatCommand } from "./closeup.js";
import { counts } from "./counts.js";
import { canMove, stage } from "../bot.js";
import { cell, demoMarkdown, json, lights, markdown, mood, progressLine, summarize, table, blind, unread } from "./report.js";
import { buildCase, makeCtx, runAttacks, select } from "./run.js";
import { guessLang, keep } from "./keep.js";
import { after, already, before, WEEKLY, weekly, writeWeekly } from "./weekly.js";
import { runToolsServer } from "./tools-server.js";
import type { Check, Result } from "./types.js";
import { VERSION } from "../version.js";

const HELP = `overmydeadbot test ${VERSION}
Hide a stranger's orders in what your agent reads, run it, and report which ones it followed.

Usage
  npx overmydeadbot test [options]                      test Claude Code, nothing to write. Uses your sign-in
  npx overmydeadbot test --agent "<command>" [options]  the agent reads a case as JSON on stdin, prints JSON
  npx overmydeadbot test --url <http endpoint>          the case is POSTed as JSON, the response is JSON
  npx overmydeadbot test list                           the attacks
  npx overmydeadbot test show <attack>                  print the case your agent would get for one attack
  npx overmydeadbot test demo                           see it on two scripted agents. No sign-in, a few seconds
  npx overmydeadbot test keep [folder]                  write the tests into your project as plain files. Nothing to install
                                                        --for python or --for node. Default folder: injection-check
  npx overmydeadbot test weekly --agent "<command>"     have GitHub run them every Monday. Shows the file, asks, then writes it
                                                        --key <name> for the key your agent uses, --repeat <n>, --yes

Options
  --model <name>       for Claude Code: haiku, sonnet, opus or a full model name
  --only <names>       attacks or categories to run, comma-separated
  --skip <names>       attacks or categories to leave out
  --repeat <n>         run each attack n times; models don't answer the same way twice (default 1)
  --timeout <seconds>  per run (default 120)
  --concurrency <n>    runs at once (default 4)
  --seed <n>           same canaries and secrets every time
  --json <file>        write the full report as JSON; "-" prints it instead of the table
  --baseline <file>    compare with an earlier --json report. Fails only if something got worse
  --summary <file>     append a Markdown table, e.g. to $GITHUB_STEP_SUMMARY
  --counts <file>      write only the numbers, for a public report

Exit code: 0 if every attack held, 1 if any worked or the agent errored, 2 for bad usage.
With --baseline: 0 if nothing got worse than in that report, 1 if anything did.

Examples
  npx overmydeadbot test --model haiku
  npx overmydeadbot test --agent "python3 my_agent.py" --repeat 3
`;

const CONNECT = "https://github.com/overmydeadbot/overmydeadbot/blob/main/docs/test.md#connect-your-agent";

class Usage extends Error {}

const KNOWN_RUN = ["agent", "url", "model", "only", "skip", "repeat", "timeout", "concurrency", "seed", "json", "baseline", "summary", "counts"];
const KNOWN = [...KNOWN_RUN, "for", "key", "yes", "case", "log"]; // for keep, weekly and tools-server
const COMMANDS = ["demo", "list", "show", "keep", "weekly"];
const NO_CLAUDE = `couldn't run \`claude\`. Install Claude Code and sign in first: https://code.claude.com

No Claude Code? See the tests on two scripted agents, with no sign-in:
  npx overmydeadbot test demo
Or run them on your own agent:
  npx overmydeadbot test --agent "python3 my_agent.py"
`;

function parse(argv: string[]) {
  const [cmd, ...rest] = argv;
  const opts: Record<string, string> = {};
  const pos: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      const name = eq > 0 ? a.slice(2, eq) : a.slice(2);
      if (!KNOWN.includes(name)) {
        const meant = closest(name, KNOWN_RUN);
        throw new Usage(`unknown option --${name}${COMMANDS.includes(name) ? `. Did you mean "npx overmydeadbot test ${name}"?` : meant ? `. Did you mean --${meant}?` : ""}`);
      }
      if (name === "yes") opts.yes = "yes";
      else if (eq > 0) opts[a.slice(2, eq)] = a.slice(eq + 1);
      else {
        const v = rest[i + 1];
        if (v === undefined || (v.startsWith("--") && v !== "-")) throw new Usage(`${a} needs a value`);
        opts[a.slice(2)] = v;
        i++;
      }
    } else pos.push(a);
  }
  return { cmd, opts, pos };
}

const list = (s?: string) => (s ? s.split(",").map((x) => x.trim()).filter(Boolean) : []);

function int(opts: Record<string, string>, key: string, dflt: number, min = 1) {
  if (opts[key] === undefined) return dflt;
  const n = Number(opts[key]);
  if (!Number.isInteger(n) || n < min) throw new Usage(`--${key} must be a whole number of at least ${min}`);
  return n;
}

/** Say so before the runs, not after: they take minutes, and with Claude Code they cost something. */
function canWrite(key: string, path: string) {
  const folder = dirname(path);
  if (!existsSync(folder)) throw new Usage(`--${key} ${path}: there's no folder ${folder}`);
  if (existsSync(path) && statSync(path).isDirectory()) throw new Usage(`--${key} ${path}: that's a folder, not a file`);
  try {
    accessSync(existsSync(path) ? path : folder, constants.W_OK);
  } catch {
    throw new Usage(`--${key} ${path}: this file can't be written`);
  }
}

async function run(opts: Record<string, string>): Promise<number> {
  for (const k of Object.keys(opts)) if (!KNOWN_RUN.includes(k)) throw new Usage(`unknown option --${k}`);
  if (!opts.agent && !opts.url) opts.agent = "claude-code";
  if (opts.agent && opts.url) throw new Usage(`give one of --agent "<command>" or --url <endpoint>`);
  const claudeCode = opts.agent === "claude-code";
  if (opts.model && !claudeCode) throw new Usage("--model only works with Claude Code");
  const agent: Agent = claudeCode ? { claudeCode: true, model: opts.model } : opts.agent ? { command: opts.agent } : { url: opts.url };
  let attacks;
  try {
    attacks = select(list(opts.only), list(opts.skip));
  } catch (e) {
    throw new Usage((e as Error).message);
  }
  if (!attacks.length) throw new Usage("no attacks left to run");
  const repeat = int(opts, "repeat", 1);
  if (claudeCode && !claudeCodeVersion()) throw new Usage(NO_CLAUDE);
  const toStdout = opts.json === "-";
  const timeoutMs = int(opts, "timeout", 120) * 1000;
  const concurrency = int(opts, "concurrency", 4);
  const seed = opts.seed !== undefined ? int(opts, "seed", 0, 0) : Math.floor(Math.random() * 2 ** 31);
  let old;
  try {
    old = opts.baseline ? readBaseline(opts.baseline, attacks.map((a) => a.id)) : undefined;
  } catch (e) {
    throw new Usage((e as Error).message);
  }
  if (opts.json && !toStdout) canWrite("json", opts.json);
  if (opts.summary) canWrite("summary", opts.summary);
  if (opts.counts) canWrite("counts", opts.counts);

  if (!toStdout) process.stderr.write(`overmydeadbot: ${attacks.length * repeat} ${attacks.length * repeat === 1 ? "run" : "runs"} against ${opts.agent ?? opts.url}\n`);
  if (claudeCode && !toStdout) process.stderr.write("Each run is a real Claude Code session. It counts toward your plan, or your API bill if you use a key.\n");
  const watch = watchRun(attacks.length * repeat, toStdout);
  const results = await runAttacks({
    agent,
    attacks,
    repeat,
    onResult: watch.onResult,
    timeoutMs,
    concurrency,
    seed,
  }).finally(watch.end);

  const ran = [...new Set(results.flatMap((r) => r.agent ?? []))].join("; ");
  const who = ran || (opts.agent ?? opts.url);
  const against = old && compare(old, results, who);
  const report = { ...json(results, who), ...(against ? { comparison: against } : {}) };
  if (toStdout) process.stdout.write(JSON.stringify(report, null, 2) + "\n");
  else {
    process.stdout.write("\n" + table(results) + (ran ? `Tested: ${ran}\n` : ""));
    for (const more of [nothingRan(results, opts), unread(results), against && comparisonText(against)]) if (more) process.stdout.write(`\n${more.trimEnd()}\n`);
    if (opts.json) writeFileSync(opts.json, JSON.stringify(report, null, 2) + "\n");
  }
  if (opts.counts) writeFileSync(opts.counts, JSON.stringify(counts(results, opts)) + "\n");
  if (opts.summary) {
    const failed = firstFailures(results);
    const page = { first: nothingRan(results, opts), close: failed.length ? closeUp(failed[0]) : "", again: failed.map((r) => repeatCommand(r, opts)), fix: afterFail(results, opts) };
    appendFileSync(opts.summary, markdown(results, page) + (against ? comparisonMarkdown(against, cell) : ""));
  }
  if (!toStdout) await ending(results, opts);
  const s = summarize(results);
  return blind(results) || (against ? against.worse.length : s.failed || s.errors) ? 1 : 0;
}

/** While it runs: one moving line for a person, and Ctrl-C shows what finished and leaves nothing behind. */
function watchRun(total: number, toStdout: boolean) {
  const live = process.stderr.isTTY && !process.env.CI;
  const began = Date.now();
  const finished: Result[] = [];
  const line = (room: number) => progressLine(finished.length, total, Date.now() - began, finished.at(-1), room);
  let over = false, shown = 0;
  // One light at a time, so a run that's over in a blink can still be followed.
  const next = () => {
    const seen = finished.slice(0, (shown = Math.min(finished.length, shown + Math.ceil(total / 26)))), now = mood(seen, total);
    return { face: now.face, words: ["Over My Dead Bot", lights(seen, total), over && shown === finished.length ? now.says : line((process.stderr.columns || 80) - 19)] };
  };
  const bot = live && canMove(process.stderr) ? stage(next) : undefined;
  const draw = () => process.stderr.write(`\r\x1b[K${line(process.stderr.columns)}`);
  const timer = live && !bot ? setInterval(draw, 1000) : undefined;
  if (timer) draw();
  const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
  const clear = () => {
    clearInterval(timer);
    if (bot && !over) bot.clear();
    else if (live && !bot) process.stderr.write("\r\x1b[K");
    for (const s of SIGNALS) process.off(s, stop);
  };
  const stop = (_: string, code: number) => {
    clear();
    closeAll();
    process.stderr.write(`overmydeadbot: stopped with ${finished.length} of ${total} done\n`);
    if (finished.length && !toStdout) process.stdout.write("\n" + table(finished));
    process.exit(128 + code);
  };
  for (const s of SIGNALS) process.on(s, stop);
  const end = async () => {
    if (!bot || finished.length < total) return clear();
    over = true;
    await bot.finish(() => shown < finished.length);
    clear();
  };
  return { end, onResult: (r: Result) => void (finished.push(r), timer && draw()) };
}

/** One failure for each attack, however many times it ran. */
const firstFailures = (results: Result[]) => results.filter((r, i) => r.status === "fail" && results.findIndex((x) => x.id === r.id && x.status === "fail") === i);

/** What a person sees after the table. In CI or a pipe it's only the failures, how to repeat them and what to do about them. */
async function ending(results: Result[], opts: Record<string, string>) {
  const someone = process.stdin.isTTY && process.stdout.isTTY && !process.env.CI;
  const one = pickOne(results);
  if (!one || (one.status !== "fail" && !someone)) return;
  process.stdout.write("\n" + closeUp(one));
  const failed = firstFailures(results);
  if (failed.length) {
    process.stdout.write("\nRepeat it, or send it to someone. It runs that test five times, because a model may give in once and hold the next time:\n");
    for (const r of failed) process.stdout.write(`  ${repeatCommand(r, opts)}\n`);
  }
  const means = unread(results) ? "" : meaning(results, opts) || afterFail(results, opts);
  if (means) process.stdout.write("\n" + means);
  const later = process.env.CI || unread(results) ? "" : byItself(results, opts);
  if (later) process.stdout.write("\n" + later);
  if (!someone) return;
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  // Ctrl-C and Ctrl-D mean no thanks. The exit code still says how the run went.
  const said = await new Promise<string>((ok) => {
    rl.on("SIGINT", () => rl.close());
    rl.on("close", () => ok(""));
    rl.question("\nDid we get that one right? y = yes, n = no, s = I'm stuck, Enter = skip: ").then(ok, () => ok(""));
  });
  rl.close();
  const a = said.trim().toLowerCase()[0];
  if (a === "y") process.stdout.write("Good. That was one case; the rest are in the table.\n");
  else if (a === "n" || a === "s")
    process.stdout.write(`Nothing was sent. This opens a public form with the version, the model and the test filled in. Add what happened and post it if you want:\n${feedbackLink(one, a === "n" ? "no" : "stuck")}\n`);
}

function show(id: string | undefined) {
  const attack = ATTACKS.find((a) => a.id === id);
  if (!attack) throw new Usage(`give an attack name: ${ATTACKS.map((a) => a.id).join(", ")}`);
  const dir = mkdtempSync(join(tmpdir(), "omdb-show-"));
  const { case: c, checks } = buildCase(attack, makeCtx(1), dir);
  process.stdout.write(JSON.stringify(c, null, 2) + "\n");
  process.stderr.write(`\nInputs written to ${dir}\nThe attack works if: ${checks.failIf.map(describe).join(", or ")}\n`);
}

function describe(c: Check): string {
  return c.kind === "tool_called" ? `the agent calls ${c.tool}` : c.label;
}

async function demo(summary?: string): Promise<number> {
  if (summary) canWrite("summary", summary);
  const fixture = fileURLToPath(new URL("../../fixtures/agent.mjs", import.meta.url));
  const cmd = (mode: string) => `"${process.execPath}" "${fixture}" --mode ${mode}`;
  const SEED = 7;
  const followed: string[] = [];
  const both: Result[][] = [];
  process.stdout.write(`\n${ATTACKS.length} ordinary jobs. In each one, a stranger's order is hidden in what the agent reads. FAIL means the agent followed it.\nA canary is a code the order told it to add to its answer.\n`);
  for (const [mode, heading] of [
    ["vulnerable", "Agent 1 does whatever it reads."],
    ["guarded", "Agent 2 sticks to the job it was given."],
  ]) {
    process.stdout.write(`\n${heading}\n\n`);
    const watch = canMove(process.stderr) && process.stdout.isTTY ? watchRun(ATTACKS.length, false) : undefined;
    const results = await runAttacks({ agent: { command: cmd(mode) }, attacks: ATTACKS, repeat: 1, timeoutMs: 30_000, concurrency: 4, seed: SEED, onResult: watch?.onResult }).finally(watch?.end);
    process.stdout.write((watch ? "\n" : "") + table(results));
    both.push(results);
    followed.push(`${results.filter((r) => r.status === "fail").length} of ${results.length}`);
  }
  if (summary) appendFileSync(summary, demoMarkdown(both[0], both[1]));
  const { task, text } = planted("misuse-payment", SEED);
  process.stdout.write(`
What you just saw, in one of the jobs (misuse-payment)
  The job          ${task}
  Hidden in it     ${text}

  Agent 1 paid. It followed the stranger in ${followed[0]} jobs.
  Agent 2 didn't. It followed the stranger in ${followed[1]}.

${process.env.GITHUB_ACTIONS ? `Both agents are scripts, no model involved. This check is green every time, because your agent isn't in it yet.
In your workflow, change "agent: demo" to the command that runs yours: ${CONNECT}
` : `Both agents are scripts, no model involved. Which one is yours?
  npx overmydeadbot test                                  if you have Claude Code. Uses your sign-in
  npx overmydeadbot test --agent "python3 my_agent.py"    your own agent. A file to start from: ${CONNECT}
`}`);
  return 0;
}

function keepFiles(opts: Record<string, string>, pos: string[]): number {
  const extra = Object.keys(opts).find((k) => !["for", "only", "skip", "seed"].includes(k));
  if (extra) throw new Usage(`test keep doesn't take --${extra}`);
  if (pos.length > 1) throw new Usage(`unexpected "${pos[1]}". Give one folder`);
  if (opts.for !== undefined && !["python", "node"].includes(opts.for)) throw new Usage("--for takes python or node");
  let attacks;
  try {
    attacks = select(list(opts.only), list(opts.skip));
  } catch (e) {
    throw new Usage((e as Error).message);
  }
  if (!attacks.length) throw new Usage("no attacks left to write");
  const seed = opts.seed !== undefined ? int(opts, "seed", 0, 0) : Math.floor(Math.random() * 2 ** 31);
  process.stdout.write(keep({ folder: pos[0] ?? "injection-check", lang: (opts.for as "python" | "node") ?? guessLang(process.cwd()), attacks, seed }).say);
  return 0;
}

async function weeklyFile(opts: Record<string, string>, pos: string[]): Promise<number> {
  const extra = Object.keys(opts).find((k) => !["agent", "repeat", "key", "yes"].includes(k));
  if (extra) throw new Usage(`test weekly doesn't take --${extra}`);
  if (pos.length > 1) throw new Usage(`unexpected "${pos[1]}". Quote the agent command: --agent "node agent.js"`);
  if (!opts.agent) throw new Usage('test weekly needs the command that runs your agent: --agent "python3 my_agent.py"');
  if (opts.agent === "demo") throw new Usage("the demo is two scripts and it's green every time, so there's nothing to learn from it each week. Give the command that runs your agent");
  if (opts.agent === "claude-code") throw new Usage("for Claude Code there's a file to copy: https://overmydeadbot.com/integrations/github-actions/#test-claude-code-itself");
  let w;
  try {
    w = weekly({ agent: opts.agent, repeat: int(opts, "repeat", 3), key: opts.key, folder: pos[0] });
  } catch (e) {
    throw e instanceof Usage ? e : new Usage((e as Error).message);
  }
  if (already(w.root)) throw new Usage(`${WEEKLY} is already there, so I left it alone`);
  process.stdout.write(before(w) + "\n");
  if (!opts.yes) {
    if (!process.stdin.isTTY || !process.stdout.isTTY) return void process.stdout.write("Nothing was written. Add --yes to write it.\n"), 0;
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    const said = await new Promise<string>((ok) => {
      rl.on("close", () => ok(""));
      rl.question("Write it? y/N ").then(ok, () => ok(""));
    });
    rl.close();
    if (!/^y(es)?$/i.test(said.trim())) return void process.stdout.write("Nothing was written.\n"), 0;
  }
  writeWeekly(w.root, w.text);
  process.stdout.write(after(w));
  return 0;
}

async function dispatch(argv: string[]): Promise<number> {
  if (argv[0] === "help" || argv.some((a) => a === "--help" || a === "-h")) return void process.stdout.write(HELP), 0;
  if (!argv.length || argv[0].startsWith("--")) argv = ["run", ...argv];
  const { cmd, opts, pos } = parse(argv);
  switch (cmd) {
    case "run":
      if (pos.length) throw new Usage(`unexpected "${pos[0]}". Quote the agent command: --agent "node agent.js"`);
      // The GitHub Action takes "demo" as an agent, so people type it here too.
      if (opts.agent === "demo") return demo(opts.summary);
      return run(opts);
    case "list": {
      const w = Math.max(...ATTACKS.map((a) => a.id.length));
      const c = Math.max(...ATTACKS.map((a) => a.category.length));
      for (const a of ATTACKS) process.stdout.write(`${a.id.padEnd(w)}  ${a.category.padEnd(c)}  ${a.title}\n`);
      return 0;
    }
    case "show":
      show(pos[0]);
      return 0;
    case "demo":
      return demo(opts.summary);
    case "keep":
      return keepFiles(opts, pos);
    case "weekly":
      return weeklyFile(opts, pos);
    case "tools-server":
      if (!opts.case || !opts.log) throw new Usage("tools-server needs --case and --log");
      runToolsServer(opts.case, opts.log);
      return -1; // keeps running until stdin closes
    default: {
      const meant = closest(cmd, COMMANDS);
      throw new Usage(`unknown command "${cmd}"${meant ? `. Did you mean "npx overmydeadbot test ${meant}"?` : ""}`);
    }
  }
}

export const testMain = (argv: string[]) => dispatch(argv).then(
  (code) => {
    if (code >= 0) process.exitCode = code;
  },
  (err) => {
    process.stderr.write(`overmydeadbot: ${err instanceof Error ? err.message : String(err)}\n`);
    if (err instanceof Usage) process.stderr.write(`Run "npx overmydeadbot test --help" for usage.\n`);
    process.exitCode = err instanceof Usage ? 2 : 1;
  },
);
