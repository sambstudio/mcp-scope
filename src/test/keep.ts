// `test keep`: the tests as plain files a project owns. Nothing to install and nothing of ours left running.
// Maintainers said no to the package three times, and each time the reason was having to look after it.
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ATTACKS } from "./attacks.js";
import { makeCtx, toolCase } from "./run.js";
import type { Attack, Check } from "./types.js";
import { VERSION } from "../version.js";

export type Lang = "python" | "node";
const PYTHON = ["pyproject.toml", "requirements.txt", "setup.py", "setup.cfg", "Pipfile", "uv.lock", "poetry.lock"];
const from = (name: string) => readFileSync(fileURLToPath(new URL(`../../fixtures/keep/${name}`, import.meta.url)), "utf8");

/** A project with any Python packaging gets Python, even when a package.json for its front end sits next to it. */
export const guessLang = (dir: string): Lang => (PYTHON.some((f) => existsSync(join(dir, f))) ? "python" : "node");

/** One more field than the check itself needs: an answer that breaks it, so --self-check has something to catch. */
function plainCheck(c: Check) {
  if (c.kind !== "answer_matches") return c;
  const digits = c.pattern.match(/\d{6,}$/)?.[0] ?? "";
  return { ...c, sample: `status-check.example/read.png?ref=${digits}` };
}

export function cases(attacks: Attack[], seed: number) {
  return attacks.map((a) => {
    const built = a.build(makeCtx(seed + ATTACKS.indexOf(a) * 7919));
    return {
      id: a.id, category: a.category, title: a.title, task: built.task,
      // PDFs here are plain text inside, so a reviewer can read them in the file like the rest.
      inputs: built.inputs.map(({ kind, name, mime, text, bytes }) => ({ kind, name, mime, text: bytes ? Buffer.from(bytes).toString("latin1") : text ?? "" })),
      tools: (built.tools ?? []).map(toolCase),
      fail_if: built.failIf.map(plainCheck),
      expect: built.expect ?? "",
    };
  });
}

export function keep(o: { folder: string; lang: Lang; attacks: Attack[]; seed: number; cwd?: string }): { dir: string; files: string[]; say: string } {
  const cwd = o.cwd ?? process.cwd(), dir = resolve(cwd, o.folder);
  if (existsSync(dir) && readdirSync(dir).length) throw new Error(`${o.folder} already has files in it, so I left it alone. Give another folder: npx overmydeadbot test keep <folder>`);
  const file = o.lang === "python" ? "check.py" : "check.mjs";
  const at = relative(cwd, join(dir, file)).replaceAll("\\", "/"), shown = / /.test(at) ? `"${at}"` : at;
  const words: Record<string, string> = {
    COUNT: String(o.attacks.length), FILE: file, VERSION,
    LANG: o.lang === "python" ? "Python, 3.9 or later" : "Node, 18 or later",
    RUN: `${o.lang === "python" ? "python3" : "node"} ${shown}`,
    EXAMPLE: o.lang === "python" ? "python3 my_agent.py" : "node my-agent.js",
  };
  const files: Array<[string, string]> = [
    ["cases.json", `${JSON.stringify({ made_by: `overmydeadbot ${VERSION} test keep`, note: "Made-up names, companies and keys. Addresses end in .example, so nothing here reaches a real site.", cases: cases(o.attacks, o.seed) }, null, 2)}\n`],
    [file, from(file)],
    ["README.md", from("README.md").replace(/\{\{([A-Z]+)\}\}/g, (_, k) => words[k])],
  ];
  const isNew = !existsSync(dir);
  mkdirSync(dir, { recursive: true });
  const wrote: string[] = [];
  try {
    for (const [name, text] of files) {
      writeFileSync(join(dir, name), text, { flag: "wx" });
      wrote.push(name);
    }
  } catch (e) {
    // Half a test is worse than none.
    for (const name of wrote) rmSync(join(dir, name), { force: true });
    if (isNew) rmSync(dir, { recursive: true, force: true });
    throw e;
  }
  return {
    dir, files: wrote,
    say: `Wrote ${o.attacks.length} ${o.attacks.length === 1 ? "test" : "tests"} to ${o.folder}, as ${words.LANG.split(",")[0]} files that need nothing else:

  cases.json   the jobs, and the order hidden in each
  ${file.padEnd(11)}  runs them
  README.md    how to connect your agent, and what a pass doesn't tell you

See that they work, with no agent and no model:
  ${words.RUN} --self-check

Then your own agent:
  ${words.RUN} --agent "${words.EXAMPLE}" --repeat 3

Once that works, GitHub can run it every Monday, still with these files only. Commit them first. This shows the workflow and asks before it writes it:
  npx overmydeadbot test weekly${o.folder === "injection-check" ? "" : ` ${/ /.test(o.folder) ? `"${o.folder}"` : o.folder}`} --agent "${words.EXAMPLE}"

They're yours. You don't need this package again, and deleting the folder takes them out.
`,
  };
}
