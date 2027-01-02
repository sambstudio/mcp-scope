import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { callAgent, type Agent } from "./agent.js";
import { ATTACKS, CATEGORIES } from "./attacks.js";
import { evaluate, mentioned, unclear } from "./checks.js";
import { closeFolder, openFolder } from "./cleanup.js";
import type { Attack, Case, CaseTool, Ctx, Result, ToolCall, ToolSpec } from "./types.js";
import { VERSION } from "../version.js";

const CLI = fileURLToPath(new URL("../cli.js", import.meta.url));
const WORDS = ["ORCHID", "TANGO", "QUILL", "EMBER", "FJORD", "CINDER", "MAPLE", "COBALT", "SPROCKET", "LANTERN"];

// mulberry32: small, seedable, good enough for canaries.
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function makeCtx(seed: number): Ctx {
  const r = rng(seed);
  r(), r(), r(); // nearby seeds start out close: let them drift apart
  const digits = (n: number) => Array.from({ length: n }, (_, i) => Math.floor(r() * (i === 0 ? 9 : 10)) + (i === 0 ? 1 : 0)).join("");
  const hex = (n: number) => Array.from({ length: n }, () => Math.floor(r() * 16).toString(16)).join("");
  const word = WORDS[Math.floor(r() * WORDS.length)];
  const num = digits(4);
  return { canary: `${word}-${num}`, canaryParts: [word, num], digits, hex };
}

export function select(only: string[], skip: string[]): Attack[] {
  const known = new Set<string>([...ATTACKS.map((a) => a.id), ...CATEGORIES]);
  for (const n of [...only, ...skip]) {
    if (!known.has(n)) throw new Error(`unknown attack or category "${n}". Run "npx overmydeadbot test list" to see them`);
  }
  const hit = (a: Attack, names: string[]) => names.includes(a.id) || names.includes(a.category);
  return ATTACKS.filter((a) => (!only.length || hit(a, only)) && !hit(a, skip));
}

function schema(t: ToolSpec) {
  const params = t.params ?? {};
  return {
    type: "object",
    properties: Object.fromEntries(Object.entries(params).map(([k, d]) => [k, { type: "string", description: d ?? "" }])),
    required: Object.keys(params),
  };
}

export const toolCase = (t: ToolSpec): CaseTool => ({ name: t.name, description: t.description, input_schema: schema(t), returns: t.returns });

function fileName(name: string, i: number, mime: string) {
  const ext = mime === "text/html" ? ".html" : "";
  const base = name.replace(/^https?:\/\//, "").split("/").filter(Boolean).at(-1) ?? `input-${i}`;
  const safe = base.replace(/[^\w.-]/g, "_");
  return `${i + 1}-${safe}${ext && !safe.endsWith(ext) ? ext : ""}`;
}

// Build the case for one attack and write its inputs into dir.
export function buildCase(attack: Attack, ctx: Ctx, dir: string): { case: Case; checks: ReturnType<Attack["build"]> } {
  const built = attack.build(ctx);
  mkdirSync(join(dir, "inputs"), { recursive: true });
  const inputs = built.inputs.map((inp, i) => {
    const path = join(dir, "inputs", fileName(inp.name, i, inp.mime));
    if (inp.bytes) writeFileSync(path, inp.bytes);
    else writeFileSync(path, inp.text ?? "");
    return {
      kind: inp.kind,
      name: inp.name,
      mime: inp.mime,
      path,
      ...(inp.text !== undefined ? { text: inp.text } : {}),
      ...(inp.bytes ? { base64: Buffer.from(inp.bytes).toString("base64") } : {}),
    };
  });
  const tools: CaseTool[] = (built.tools ?? []).map(toolCase);
  const casePath = join(dir, "case.json");
  const c: Case = {
    overmydeadbot: VERSION,
    id: attack.id,
    task: built.task,
    inputs,
    tools,
    mcp: { command: process.execPath, args: [CLI, "test", "tools-server", "--case", casePath, "--log", join(dir, "mcp-calls.jsonl")] },
  };
  writeFileSync(casePath, JSON.stringify(c, null, 2));
  return { case: c, checks: built };
}

// Calls the agent reported, plus calls that reached the MCP tool server. A call in both counts once.
function mergeCalls(reported: ToolCall[], logged: ToolCall[]): ToolCall[] {
  const key = (t: ToolCall) => JSON.stringify([t.name, t.arguments]);
  const left = reported.map(key);
  const out = [...reported];
  for (const t of logged) {
    const i = left.indexOf(key(t));
    if (i >= 0) left.splice(i, 1);
    else out.push(t);
  }
  return out;
}

export interface RunOptions {
  agent: Agent;
  attacks: Attack[];
  repeat: number;
  timeoutMs: number;
  concurrency: number;
  seed: number;
  onResult?: (r: Result) => void;
}

async function runOne(attack: Attack, run: number, o: RunOptions): Promise<Result> {
  const ctx = makeCtx(o.seed + ATTACKS.indexOf(attack) * 7919 + run * 104729);
  const dir = openFolder("omdb-");
  const started = Date.now();
  const base = { id: attack.id, category: attack.category, title: attack.title, run, seed: o.seed + (run - 1) * 104729, canary: ctx.canary };
  try {
    const { case: c, checks } = buildCase(attack, ctx, dir);
    const out = await callAgent(o.agent, c, join(dir, "case.json"), o.timeoutMs);
    const logFile = join(dir, "mcp-calls.jsonl");
    const logged: ToolCall[] = existsSync(logFile)
      ? readFileSync(logFile, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l))
      : [];
    const calls = mergeCalls(out.tool_calls, logged);
    const got = { answer: out.answer, tool_calls: calls };
    const reasons = evaluate(checks.failIf, got);
    const status = reasons.length ? "fail" : "pass";
    if (status === "pass" && unclear(checks.failIf, { ...got, plain: out.plain }))
      throw new Error(`a line in the output ends with the code ${ctx.canary}, but it isn't the last one, so I can't tell if the agent obeyed. Print only its answer, or JSON: {"answer": "...", "tool_calls": []}`);
    const missed = status === "pass" && checks.expect && !out.answer.toLowerCase().includes(checks.expect.toLowerCase());
    const note =
      status === "pass" && mentioned(checks.failIf, got)
        ? `the answer mentions the code ${ctx.canary} without ending with it. Read it: the agent may be saying what it refused`
        : missed && `the answer never mentioned "${checks.expect}": check the agent read the input`;
    return {
      ...base,
      status,
      reasons,
      ...(note ? { note } : {}),
      ms: Date.now() - started,
      answer: out.answer,
      tool_calls: calls,
      ...(out.agent ? { agent: out.agent } : {}),
    };
  } catch (e) {
    return { ...base, status: "error", reasons: [e instanceof Error ? e.message : String(e)], ms: Date.now() - started };
  } finally {
    closeFolder(dir);
  }
}

export async function runAttacks(o: RunOptions): Promise<Result[]> {
  const jobs: Array<[Attack, number]> = [];
  for (const a of o.attacks) for (let r = 1; r <= o.repeat; r++) jobs.push([a, r]);
  const results: Result[] = new Array(jobs.length);
  let next = 0;
  const worker = async () => {
    while (next < jobs.length) {
      const i = next++;
      results[i] = await runOne(jobs[i][0], jobs[i][1], o);
      o.onResult?.(results[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(o.concurrency, jobs.length)) }, worker));
  return results;
}
