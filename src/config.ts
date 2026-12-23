import { readFileSync, existsSync } from "node:fs";
import { resolve, extname, dirname, isAbsolute } from "node:path";
import { parse as parseYaml } from "yaml";
import { validateRules, type PermitConfig } from "./permit.js";

export type Limit = {
  min?: number;
  max?: number;
  enum?: unknown[];
  pattern?: string;
  within?: string | string[];
};

export type ScopeConfig = {
  /** read_only: show only the tools the server marks read-only. It narrows allow and deny, never widens them. */
  tools?: { allow?: string[]; deny?: string[]; read_only?: boolean };
  lock?: Record<string, Record<string, unknown>>;
  limit?: Record<string, Record<string, Limit>>;
  approve?: string[];
  approve_destructive?: boolean;
  /** Per tool: ask a person unless each listed argument has one of the listed values. */
  approve_unless?: Record<string, Record<string, unknown[]>>;
  /** Work permits: a person approves a whole job once. Replaces the approve settings. */
  permit?: PermitConfig;
  log?: { file?: string; redact?: string[]; args?: boolean };
};

export const DEFAULT_CONFIG_NAMES = ["mcp-scope.yaml", "mcp-scope.yml", "mcp-scope.json"];

export function findConfig(explicit?: string): string | undefined {
  if (explicit) return resolve(explicit);
  if (process.env.MCP_SCOPE_CONFIG) return resolve(process.env.MCP_SCOPE_CONFIG);
  for (const name of DEFAULT_CONFIG_NAMES) {
    if (existsSync(name)) return resolve(name);
  }
  return undefined;
}

export function loadConfig(path: string | undefined): ScopeConfig {
  if (!path) return {};
  const text = readFileSync(path, "utf8");
  const raw = extname(path) === ".json" ? JSON.parse(text) : parseYaml(text);
  const config = validate(raw ?? {}, path);
  // A relative log path is relative to the config file, not to wherever the client started us.
  if (config.log?.file && !isAbsolute(config.log.file)) {
    config.log.file = resolve(dirname(path), config.log.file);
  }
  if (config.permit) config.permit.files = config.permit.files.map((f) => resolve(dirname(path), f));
  return config;
}

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const isStrList = (v: unknown): v is string[] =>
  Array.isArray(v) && v.every((s) => typeof s === "string");

export function validate(raw: unknown, where = "config"): ScopeConfig {
  const fail = (msg: string): never => {
    throw new Error(`${where}: ${msg}`);
  };
  if (!isObj(raw)) fail("must be an object");
  const c = raw as Record<string, unknown>;
  const known = new Set(["tools", "lock", "limit", "approve", "approve_destructive", "approve_unless", "permit", "log"]);
  for (const k of Object.keys(c)) if (!known.has(k)) fail(`unknown key "${k}"`);

  if (c.tools !== undefined) {
    if (!isObj(c.tools)) fail("tools must be an object with allow, deny or read_only");
    const t = c.tools as Record<string, unknown>;
    for (const k of Object.keys(t)) {
      if (k === "read_only") {
        if (typeof t[k] !== "boolean") fail("tools.read_only must be true or false");
        continue;
      }
      if (k !== "allow" && k !== "deny") fail(`tools: unknown key "${k}"`);
      if (!isStrList(t[k])) fail(`tools.${k} must be a list of tool names or patterns`);
    }
  }
  for (const section of ["lock", "limit"] as const) {
    const s = c[section];
    if (s === undefined) continue;
    if (!isObj(s)) fail(`${section} must map tool names to arguments`);
    for (const [tool, args] of Object.entries(s as object)) {
      if (!isObj(args)) fail(`${section}.${tool} must map argument names to values`);
      if (section === "limit") {
        for (const [arg, lim] of Object.entries(args as object)) {
          if (!isObj(lim)) fail(`limit.${tool}.${arg} must be an object (min, max, enum, pattern, within)`);
          for (const k of Object.keys(lim as object)) {
            if (!["min", "max", "enum", "pattern", "within"].includes(k))
              fail(`limit.${tool}.${arg}: unknown key "${k}"`);
          }
          const l = lim as Limit;
          if (l.min !== undefined && typeof l.min !== "number") fail(`limit.${tool}.${arg}.min must be a number`);
          if (l.max !== undefined && typeof l.max !== "number") fail(`limit.${tool}.${arg}.max must be a number`);
          if (l.enum !== undefined && !Array.isArray(l.enum)) fail(`limit.${tool}.${arg}.enum must be a list`);
          if (l.within !== undefined && typeof l.within !== "string" && !isStrList(l.within))
            fail(`limit.${tool}.${arg}.within must be a folder path or a list of them`);
          if (l.pattern !== undefined) {
            if (typeof l.pattern !== "string") fail(`limit.${tool}.${arg}.pattern must be a string`);
            try {
              new RegExp(l.pattern as string);
            } catch {
              fail(`limit.${tool}.${arg}.pattern is not a valid regular expression`);
            }
          }
        }
      }
    }
  }
  if (c.approve !== undefined && !isStrList(c.approve)) fail("approve must be a list of tool names or patterns");
  if (c.approve_destructive !== undefined && typeof c.approve_destructive !== "boolean")
    fail("approve_destructive must be true or false");
  if (c.approve_unless !== undefined) {
    if (!isObj(c.approve_unless)) fail("approve_unless must map tool names to arguments");
    for (const [tool, args] of Object.entries(c.approve_unless as object)) {
      if (!isObj(args) || Object.keys(args).length === 0)
        fail(`approve_unless.${tool} must map argument names to lists of safe values`);
      for (const [arg, vals] of Object.entries(args as object)) {
        if (!Array.isArray(vals) || vals.length === 0)
          fail(`approve_unless.${tool}.${arg} must be a list of the values that don't need a person`);
      }
    }
  }
  if (c.permit !== undefined) {
    if (!isObj(c.permit)) fail("permit must be an object with files");
    const p = c.permit as Record<string, unknown>;
    for (const k of Object.keys(p)) if (k !== "files" && k !== "always") fail(`permit: unknown key "${k}"`);
    if (!isStrList(p.files) || p.files.length === 0) fail("permit.files must list at least one work permit file");
    if (p.always !== undefined) validateRules(p.always, `${where}: permit.always`);
    for (const k of ["approve", "approve_destructive", "approve_unless"])
      if (c[k] !== undefined) fail(`use permit or ${k}, not both: a permit is the approval`);
  }
  if (c.log !== undefined) {
    if (!isObj(c.log)) fail("log must be an object");
    const l = c.log as Record<string, unknown>;
    for (const k of Object.keys(l)) if (!["file", "redact", "args"].includes(k)) fail(`log: unknown key "${k}"`);
    if (l.file !== undefined && typeof l.file !== "string") fail("log.file must be a path");
    if (l.redact !== undefined && !isStrList(l.redact)) fail("log.redact must be a list of argument names or patterns");
    if (l.args !== undefined && typeof l.args !== "boolean") fail("log.args must be true or false");
  }
  return c as ScopeConfig;
}
