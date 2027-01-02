// Runs the workflows in this folder the way GitHub's runner would: same steps, same bash, same variables.
// It isn't GitHub. The runner's own parts (checkout, secrets, the machine) are played by this script.
// Needs `npm install` in the project root and a network connection, because the action runs `npm ci`:
//   node integrations/github-actions/check.mjs
import { spawnSync } from "node:child_process";
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { check, done } from "../settings.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");
const box = realpathSync(mkdtempSync(join(tmpdir(), "omdb-actions-")));
const yaml = (file) => parse(readFileSync(file, "utf8"));

// The runner downloads the action's repo into a folder of its own. This is that folder, without the build.
const actionPath = join(box, "action");
cpSync(root, actionPath, { recursive: true, filter: (f) => !["node_modules", ".git", "dist"].includes(basename(f)) });
const action = yaml(join(actionPath, "action.yml"));

/** ${{ inputs.x }} and ${{ secrets.X }}. Secrets are empty here, as they are on a pull request from a fork. */
const fill = (s, inputs) => String(s).replace(/\$\{\{\s*(\w+)\.([\w-]+)\s*\}\}/g, (_, from, name) => (from === "inputs" ? String(inputs[name] ?? "") : ""));
const filled = (env = {}, inputs = {}) => Object.fromEntries(Object.entries(env).map(([k, v]) => [k, fill(v, inputs)]));

function bash(script, cwd, env, args) {
  const file = join(box, "step.sh");
  writeFileSync(file, script);
  const r = spawnSync("bash", [...args, file], { cwd, env, encoding: "utf8" });
  return { code: r.status, out: r.stdout + r.stderr };
}

let built = false;
/** Every step of a workflow's one job, until one fails. */
function run(workflow, { repo, change = (w) => w, env: extra = {} }) {
  const job = Object.values(change(yaml(join(here, workflow))).jobs)[0];
  const summary = join(box, `summary-${Math.random().toString(36).slice(2)}.md`);
  writeFileSync(summary, "");
  const base = { ...process.env, CI: "true", GITHUB_ACTIONS: "true", GITHUB_WORKSPACE: repo, GITHUB_STEP_SUMMARY: summary, GITHUB_OUTPUT: join(box, "output.txt"), ...extra };
  let code = 0;
  let out = "";
  for (const step of job.steps) {
    if (/^actions\/(checkout|setup-node|upload-artifact)@/.test(step.uses)) continue; // the made-up repo is already there, and so is Node
    if (step.uses?.startsWith("overmydeadbot/overmydeadbot@")) {
      const inputs = Object.fromEntries(Object.entries(action.inputs).map(([k, v]) => [k, v.default]));
      for (const [k, v] of Object.entries(step.with ?? {})) {
        if (!Object.hasOwn(action.inputs, k)) throw new Error(`${workflow} sets "${k}", and the action has no such input`);
        inputs[k] = v;
      }
      for (const s of action.runs.steps) {
        if (s.name === "Build" && built) continue; // once is enough here. On GitHub it's every job
        const r = bash(s.run, join(repo, fill(s["working-directory"] ?? ".", inputs)), { ...base, ...filled(step.env), ...filled(s.env, inputs), GITHUB_ACTION_PATH: actionPath }, ["--noprofile", "--norc", "-eo", "pipefail"]);
        out += r.out;
        if ((code = r.code)) break;
        if (s.name === "Build") built = true;
      }
    } else if (step.run) {
      const r = bash(step.run, repo, { ...base, ...filled(step.env) }, ["-e"]);
      out += r.out;
      code = r.code;
    } else throw new Error(`${workflow} has a step I can't play: ${JSON.stringify(step)}`);
    if (code) break;
  }
  return { code, out, summary: readFileSync(summary, "utf8") };
}
const repo = (files) => {
  const dir = mkdtempSync(join(box, "repo-"));
  for (const [name, from] of Object.entries(files)) copyFileSync(from, join(dir, name));
  return dir;
};
const swap = (from, to) => (w) => JSON.parse(JSON.stringify(w).replaceAll(from, to));
const tail = (r, want) => (r.code === want ? "" : `exit ${r.code}: ${r.out.trim().split("\n").slice(-3).join(" | ")}`);

console.log("first-look.yml");
const first = run("first-look.yml", { repo: repo({}) });
check("the agent that follows only the task: the job passes", first.code === 0 && /13 passed/.test(first.out), tail(first, 0));
check("the results table is in the job summary", first.summary.includes("| md-comment |") || first.summary.includes("md-comment"));
const red = run("first-look.yml", { repo: repo({}), change: swap("--mode guarded", "--mode vulnerable") });
check("guarded changed to vulnerable: the job fails", red.code === 1 && /13 failed/.test(red.out), tail(red, 1));

console.log("your-agent.yml, with the scripted agent saved as my-agent.mjs");
const mine = { "my-agent.mjs": join(root, "fixtures", "agent.mjs"), "brain.mjs": join(root, "fixtures", "brain.mjs") };
const own = run("your-agent.yml", { repo: repo(mine) });
check("it's vulnerable, so the job fails, after 3 runs of each", own.code === 1 && /39 runs/.test(own.out), tail(own, 1));
const missing = run("your-agent.yml", { repo: repo({}) });
check("no such agent: an error, never a pass", missing.code === 1, tail(missing, 1));

console.log("weekly.yml, with a result kept from before");
const keep = (mode, dir) => spawnSync(process.execPath, [join(actionPath, "dist", "cli.js"), "test", "--agent", `node my-agent.mjs --mode ${mode}`, "--json", "omdb-baseline.json"], { cwd: dir, encoding: "utf8" });
const [then, now] = [repo(mine), repo(mine)];
keep("vulnerable", then); keep("guarded", now);
const same = run("weekly.yml", { repo: then });
check("as bad as before: the job passes, and lists what the agent still follows", same.code === 0 && /[Ss]till fail|same/.test(same.out + same.summary), tail(same, 0));
const worse = run("weekly.yml", { repo: now });
check("worse than before: the job fails and names what changed", worse.code === 1 && /worse/i.test(worse.out) && existsSync(join(now, "omdb-latest.json")), tail(worse, 1));

console.log("an agent that never opens anything");
const hello = run("your-agent.yml", { repo: repo({}), change: swap("node my-agent.mjs", "echo hello") });
check("the job fails, because no answer shows it read the case", hello.code === 1 && /doesn't count/.test(hello.out), tail(hello, 1));

console.log("rules-file.yml, with overmydeadbot.yaml from this folder and the real filesystem server");
const rules = join(here, "overmydeadbot.yaml");
const good = run("rules-file.yml", { repo: repo({ "overmydeadbot.yaml": rules }) });
check("good rules: the job passes", good.code === 0 && /needs approval/.test(good.out), tail(good, 0));
const typo = repo({ "overmydeadbot.yaml": rules });
writeFileSync(join(typo, "overmydeadbot.yaml"), readFileSync(rules, "utf8").replace("approve: [write_file", "approve: [write_flie"));
const bad = run("rules-file.yml", { repo: typo });
check("approve says write_flie instead of write_file: the job fails and names it", bad.code === 1 && bad.out.includes('Did you mean "write_file"'), tail(bad, 1));

console.log("claude-code.yml");
const cc = yaml(join(here, "claude-code.yml"));
check("the key comes from a secret, and it doesn't run on every push", JSON.stringify(cc).includes("secrets.ANTHROPIC_API_KEY") && !("push" in cc.on) && !("pull_request" in cc.on));
console.log("       Not run: it needs a key. The README says what was.");

console.log("the action, set up wrong");
const both = spawnSync("bash", ["-c", action.runs.steps[1].run], { env: { ...process.env, GITHUB_ACTION_PATH: actionPath, GITHUB_STEP_SUMMARY: join(box, "s.md"), OMDB_REPEAT: "1", OMDB_TIMEOUT: "60", OMDB_CONCURRENCY: "4" }, encoding: "utf8" });
check("neither agent nor url: it says so and stops", both.status === 2 && both.stdout.includes("Set agent to the command that runs yours"));
console.log(`\nLeft in ${box}`);
done();
