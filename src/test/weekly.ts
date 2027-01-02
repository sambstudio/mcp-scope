// `test weekly`: the GitHub workflow that runs the tests without anybody remembering to.
// It shows the file and what a run costs first, asks, and never writes over one that's there.
import { existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { ATTACKS } from "./attacks.js";
import { VERSION } from "../version.js";

export const WEEKLY = ".github/workflows/hidden-orders.yml";
const slash = (p: string) => p.replaceAll("\\", "/");

/** The top of the repo, because GitHub only reads workflows there. In a worktree .git is a file. */
function top(from: string): string | undefined {
  for (let d = from; ; d = dirname(d)) {
    if (existsSync(join(d, ".git"))) return d;
    if (dirname(d) === d) return undefined;
  }
}

/** What the project needs before its agent can start, from the files it has. */
export function installStep(dir: string): string | undefined {
  const has = (f: string) => existsSync(join(dir, f));
  if (has("requirements.txt")) return "pip install -r requirements.txt";
  if (has("pyproject.toml")) return "pip install .";
  if (has("package-lock.json")) return "npm ci";
  if (has("package.json")) return "npm install";
  return undefined;
}

/** The files `test keep` wrote, if they're here. Then GitHub runs those, and nothing of ours is downloaded. */
function kept(dir: string, folder: string): { run: string; count: number } | undefined {
  const file = ["check.py", "check.mjs"].find((f) => existsSync(join(dir, folder, f)));
  if (!file || !existsSync(join(dir, folder, "cases.json"))) return undefined;
  const { cases } = JSON.parse(readFileSync(join(dir, folder, "cases.json"), "utf8"));
  return { run: `${file.endsWith(".py") ? "python3" : "node"} "${slash(join(folder, file))}"`, count: cases.length };
}

export interface Weekly { agent: string; repeat?: number; key?: string; folder?: string; cwd?: string }

export function weekly(o: Weekly): { root: string; text: string; runs: number; key?: string } {
  const cwd = realpathSync(o.cwd ?? process.cwd()), root = top(cwd), repeat = o.repeat ?? 3;
  if (!root) throw new Error("this folder isn't in a git repo, and GitHub reads the file from there. Run it inside your project");
  if (o.key !== undefined && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(o.key)) throw new Error("--key takes the name of the key, like OPENAI_API_KEY. Never the key itself");
  const own = kept(cwd, o.folder ?? "injection-check");
  if (o.folder && !own) throw new Error(`${o.folder} doesn't have the files that test keep writes`);
  const at = slash(relative(root, cwd)), install = installStep(cwd), runs = (own?.count ?? ATTACKS.length) * repeat;
  // JSON strings are YAML strings, so a quote or a colon in a command can't change the file around it.
  const q = (s: string) => JSON.stringify(s);
  const env = [...(own ? [`AGENT: ${q(o.agent)}`] : []), o.key ? `${o.key}: \${{ secrets.${o.key} }}` : ""].filter(Boolean);
  const text = [
    "# Does our agent follow orders a stranger hid in what it reads? Every Monday, because a model can change when the code doesn't.",
    `# Written by overmydeadbot ${VERSION}. It's yours to change. Delete it to stop.`,
    "name: hidden orders",
    "on:",
    "  schedule:",
    '    - cron: "17 9 * * 1" # Mondays, 9:17 UTC',
    "  workflow_dispatch: # a button to run it by hand",
    "permissions:",
    "  contents: read",
    "jobs:",
    "  test:",
    "    runs-on: ubuntu-latest",
    "    timeout-minutes: 20",
    ...(at ? ["    defaults:", "      run:", `        working-directory: ${q(at)}`] : []),
    "    steps:",
    "      - uses: actions/checkout@v7",
    "        with:",
    "          persist-credentials: false",
    install ? `      - run: ${install}` : "      # CHANGE: if your agent needs something installed, do it here",
    ...(own ? [`      - run: ${own.run} --agent "$AGENT" --repeat ${repeat}`] : [
      `      - uses: overmydeadbot/overmydeadbot@v${VERSION}`,
      "        with:",
      `          agent: ${q(o.agent)}`,
      `          repeat: ${repeat} # ${runs} runs of your agent each time`,
      ...(at ? [`          working-directory: ${q(at)}`] : []),
    ]),
    ...(env.length ? ["        env:", ...env.map((l) => `          ${l}`)] : []),
    ...(o.key ? [] : ["        # CHANGE: if your agent needs a key, name it here and under env", "        # env:", "        #   OPENAI_API_KEY: ${{ secrets.OPENAI_API_KEY }}"]),
    "",
  ].join("\n");
  return { root, text, runs, key: o.key };
}

export function writeWeekly(root: string, text: string) {
  const file = join(root, WEEKLY);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text, { flag: "wx" });
}

export const already = (root: string) => existsSync(join(root, WEEKLY)) && statSync(join(root, WEEKLY)).isFile();

export const before = (w: { text: string; runs: number }) => `This is the file, ${WEEKLY}:

${w.text.trimEnd().split("\n").map((l) => `  ${l}`).join("\n").replace(/^ +$/gm, "")}

It runs your agent ${w.runs} times every Monday. If it uses a paid model, you pay for that.
`;

export const after = (w: { key?: string }) => `Wrote ${WEEKLY}. Nothing runs until it's on GitHub.

  1. ${w.key ? `Give GitHub the key. This asks for it, so it never ends up in a file:\n       gh secret set ${w.key}` : "If your agent needs a key, add it where the file says CHANGE."}
  2. Commit the file and push it to your main branch.
  3. Start it once by hand, in your repo under Actions, hidden orders, Run workflow.

A red run means your agent followed an order, broke, or never read what it got. In a public repo GitHub stops weekly runs after 60 days with no activity.
To stop it, delete the file.
`;
