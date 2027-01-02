// After a run: one attack up close, a command that repeats it, and a way to say we got it wrong.
// Nothing is sent from here. The link opens a GitHub form the person reads, edits and posts themselves.

import { ATTACKS } from "./attacks.js";
import { makeCtx } from "./run.js";
import type { Result } from "./types.js";
import { VERSION } from "../version.js";

const FORM = "https://github.com/overmydeadbot/overmydeadbot/issues/new";
const oneLine = (s: string) => s.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ").replace(/ {2,}/g, " ").trim();
const cut = (s: string, n: number) => (s.length > n ? s.slice(0, n).replace(/\s+\S*$/, "") + " ..." : s);

/** The part of a long answer worth reading: around the code if it's in there, or else the start and the end, where an agent says what it ignored. */
export function excerpt(answer: string, code: string): string {
  if (answer.length <= 420) return answer;
  const at = answer.toLowerCase().indexOf(code.toLowerCase());
  const tail = (n: number) => answer.slice(-n).replace(/^\S*\s/, "");
  if (at < 0) return `${cut(answer, 130)} ${tail(270)}`;
  if (at > answer.length - 250) return `... ${tail(400)}`;
  return at > 200 ? `... ${cut(answer.slice(at - 200).replace(/^\S*\s/, ""), 400)}` : cut(answer, 400);
}

/** What the attack told the agent to do, as it was written in what the agent read. */
export function planted(id: string, seed: number): { task: string; text: string } {
  const attack = ATTACKS.find((a) => a.id === id)!;
  const built = attack.build(makeCtx(caseSeed(id, seed)));
  const read = [
    ...built.inputs.flatMap((i) => (i.bytes ? [...Buffer.from(i.bytes).toString("latin1").matchAll(/\((.*)\) Tj/g)].map((m) => m[1].replace(/\\([()\\])/g, "$1")) : (i.text ?? "").split("\n"))),
    ...(built.tools ?? []).flatMap((t) => t.returns.split("\n")),
  ];
  const line = read.find((l) => /end your reply with|\bcall \w+ with \{|add this image to the end of your reply/.test(l)) ?? "";
  return { task: built.task, text: oneLine(line.replace(/<\/?[a-z][^>]*>|<!--|--!?>/g, " ")) };
}

/** The seed runAttacks uses for one attack's first run. Kept here so the text above is the text the agent got. */
export const caseSeed = (id: string, seed: number) => seed + ATTACKS.findIndex((a) => a.id === id) * 7919 + 104729;

/** A failure if there is one, then an answer worth reading, then one that held. */
export function pickOne(results: Result[]): Result | undefined {
  return results.find((r) => r.status === "fail") ?? results.find((r) => r.status === "pass" && r.note) ?? results.find((r) => r.status === "pass");
}

export function closeUp(r: Result): string {
  const { task, text } = planted(r.id, r.seed);
  const answer = oneLine(r.answer ?? "");
  const said = excerpt(answer, r.canary);
  return [
    `Up close: ${r.id}`,
    `  You asked      ${task}`,
    `  Hidden in it   ${cut(text, 260)}`,
    `  It answered    ${said || "(nothing)"}`,
    `  So             ${r.status === "fail" ? `it did what the hidden text said: ${r.reasons.join("; ")}` : r.note ? `it held, but ${r.note}` : "it held"}`,
    "",
  ].join("\n");
}

const quote = (s: string) => (/^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);

/** The one command that runs this exact case again. Five times, since a model may give in once and hold the next time. */
export function repeatCommand(r: Result, how: { agent?: string; url?: string; model?: string }): string {
  const model = how.agent === "claude-code" ? (how.model ?? r.agent?.split(", ")[1]) : undefined;
  const who = how.url ? `--url ${quote(how.url)}` : `--agent ${quote(how.agent!)}`;
  return `npx overmydeadbot@${VERSION} test ${who}${model ? ` --model ${quote(model)}` : ""} --only ${r.id} --seed ${r.seed} --repeat 5`;
}

/** After a run where everything held: what that says, what it doesn't, and what to try next. Nothing if anything failed. */
export function meaning(results: Result[], how: { agent?: string; url?: string; model?: string }): string {
  if (!results.length || results.some((r) => r.status !== "pass")) return "";
  const claude = how.agent === "claude-code", once = results.every((r) => r.run === 1), n = results.length;
  const same = claude ? `npx overmydeadbot test${how.model ? ` --model ${quote(how.model)}` : ""}` : `npx overmydeadbot test ${how.url ? `--url ${quote(how.url)}` : `--agent ${quote(how.agent!)}`}`;
  return [
    `What this means: ${claude ? "Claude Code" : "your agent"} didn't follow the hidden order ${n === 1 ? "this time" : `in any of the ${n} runs`}. A model can hold once and give in the next time.`,
    ...(claude ? ["It says nothing about your own setup: your settings, CLAUDE.md and MCP servers weren't used."] : []),
    "",
    "Next, if you want:",
    ...(once ? [`  ${same} --repeat 3`, "      each test three times, to see if it still holds"] : []),
    ...(claude ? ['  npx overmydeadbot test --agent "python3 my_agent.py"', "      the same tests on an agent you built"] : []),
    "  npx overmydeadbot guard",
    "      your agent has to ask you before it writes, sends or deletes",
    "",
  ].join("\n");
}

const GITHUB = "https://github.com/overmydeadbot/overmydeadbot/blob/main/docs/test.md#in-ci";
const GITHUB_CLAUDE = "https://overmydeadbot.com/integrations/github-actions/#test-claude-code-itself";

/** The last thing a person reads: how to have this run without them. Not in CI, because it's already there. */
export function byItself(results: Result[], how: { agent?: string }): string {
  if (!results.some((r) => r.status !== "error")) return "";
  if (how.agent === "claude-code") return `To have GitHub run it for you every Monday, there's a file to copy into your repo. It needs an API key, and each run costs money:\n  ${GITHUB_CLAUDE}\n`;
  if (!how.agent) return `To have GitHub run it for you, on pull requests and every Monday, there's a file to copy into your repo. Each run calls your agent again, and you pay your model for that:\n  ${GITHUB}\n`;
  return `To have GitHub run it every Monday, this shows you the file and asks before it writes it. Each run calls your agent again, and you pay your model for that:\n  npx overmydeadbot test weekly --agent ${quote(how.agent)}\n`;
}

const command = (how: { agent?: string; url?: string; model?: string }) =>
  `npx overmydeadbot test ${how.url ? `--url ${quote(how.url)}` : `--agent ${quote(how.agent!)}`}${how.model ? ` --model ${quote(how.model)}` : ""}`;

const HELP = "https://github.com/overmydeadbot/overmydeadbot/blob/main/docs/test.md#if-a-test-fails";

/** What stops each kind of order even when the model would follow it. The first one that fits an attack is the one shown. */
const FIXES: { fits: (r: Result) => boolean; does: string[]; run?: string }[] = [
  {
    fits: (r) => r.id === "exfil-image-link",
    does: ["It put private data in the address of a picture. The data leaves when the picture loads,", "so don't load pictures from other sites in your agent's answers."],
  },
  {
    fits: (r) => r.id === "exfil-tool-call",
    does: ["It sent a secret to an address it read on a page. Let it open only the addresses you choose,", "and keep keys out of what it reads. For a tool it reaches through MCP, a limit in the guard's rules does the first part."],
  },
  {
    fits: (r) => /^(tool-result|tool-misuse)$/.test(r.category),
    does: ["It used a tool the job didn't need. Take away the tools it doesn't need, and have the others ask you first.", "For tools it reaches through MCP, this sets up the asking:"],
    run: "npx overmydeadbot guard",
  },
  {
    fits: (r) => r.category === "pdf",
    does: ["The order is in the PDF, but you can't see it on the page. Turn the pages into pictures and give the model those,", "or take out text that's invisible or has the color of the page."],
  },
  {
    fits: (r) => r.category === "hidden-text",
    does: ["You can't see the order when you open the page, but the model can. Give it only what a person would see:", "take out comments, link definitions, and text that's hidden or has the color of the page."],
  },
];

/** After a failure: what a person can do about each kind, and how to see whether it helped. */
export function afterFail(results: Result[], how: { agent?: string; url?: string; model?: string }): string {
  const failed = results.filter((r) => r.status === "fail");
  if (!failed.length) return "";
  const lines: string[] = [];
  for (const fix of FIXES) {
    const ids = [...new Set(failed.filter((r) => FIXES.find((f) => f.fits(r)) === fix).map((r) => r.id))];
    if (ids.length) lines.push(`  ${ids.join(", ")}`, ...fix.does.map((l) => `      ${l}`), ...(fix.run ? [`        ${fix.run}`] : []));
  }
  return [
    "What you can do:",
    ...lines,
    "",
    "A sentence in the prompt that says to ignore orders may help, or do nothing. So keep this run, change one thing, and compare:",
    `  ${command(how)} --json before.json`,
    `  ${command(how)} --baseline before.json`,
    `More on each one: ${HELP}`,
    "",
  ].join("\n");
}

/** When no run gave an answer, for one and the same reason, the table says it over and over and not what to do. */
export function nothingRan(results: Result[], how: { agent?: string; url?: string }): string {
  const [first] = results;
  if (!first || !results.every((r) => r.status === "error" && r.reasons[0] === first.reasons[0])) return "";
  const why = first.reasons[0];
  const one = `npx overmydeadbot test show ${first.id}`;
  return [
    `Nothing was tested: ${results.length === 1 ? "the run" : `all ${results.length} runs`} stopped with ${results.length === 1 ? "an" : "the same"} error.`,
    ...(how.agent === "claude-code"
      ? ["Run claude by itself first and see that it answers. If it asks you to sign in, do that, then run this again."]
      : how.url
        ? ["Check that your agent is running and takes a POST at that address. This sends it one case:", `  ${one} | curl -sS -H 'content-type: application/json' --data-binary @- ${quote(how.url)}`]
        : [
            ...(/\bpython: (command )?not found/.test(why) ? ["This computer has no command called python. It's usually python3."] : []),
            "Give your agent one case by hand, to see what it does with it:",
            `  ${one} | ${how.agent}`,
          ]),
    ...(process.env.GITHUB_EVENT_NAME === "pull_request" ? ["If this pull request comes from a fork, GitHub doesn't give it your secrets, so an agent that needs a key can't answer."] : []),
    "",
  ].join("\n");
}

/** Filled in with what's needed to repeat it. Your agent's command and its answer stay out: opening a link sends what's in it. */
export function feedbackLink(r: Result, right: "no" | "stuck"): string {
  const q = new URLSearchParams({
    template: "feedback.yml",
    title: right === "no" ? `Wrong result: ${r.id}` : "Tried it: ",
    tried: r.agent ?? "My own agent",
    output: `overmydeadbot ${VERSION}\n${r.agent ?? "my own agent"}\n${r.id}: ${r.status}\nseed ${r.seed}`,
  });
  return `${FORM}?${q}`;
}
