#!/usr/bin/env node
// The repo adapter: `gated.config.json` at the project root says what the
// engine cannot know by itself — the apps and their commands, the risk axes,
// the base branch. Read synchronously (every hook reads it once) and checked
// on load: a malformed file fails loud, never silently drops a package from
// the gate.
//
// Regular expressions are written as `{ "regex": "<source>", "flags": "…" }`
// objects anywhere in the file; the loader turns them into RegExp.
//
//   gated config check     validate the project's file, print the problems
//   gated config show      print the effective config (regexes as objects)
//   gated config init      print a starter config for this project (--write: create it)

import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { findProjectRoot } from "./plugin-root.mjs";

export const CONFIG_FILE = "gated.config.json";

// What a project without a config file gets: no declared apps (packages under
// packages/ are still discovered), generic risk axes, `development` as base.
export const DEFAULTS = Object.freeze({
  branches: { base: "development", mainline: ["development", "main"] },
  packages: [],
  riskAxes: [
    ["schema", []],
    ["perms", [/(^|\/)perms\//, /\.guard\.ts$/, /(^|\/)guards\//]],
    ["money", []],
    ["socket", []],
    ["ingestion", []],
    ["native", []],
    ["pipeline", [/^\.claude\//, /^gated\.config\.json$/]],
  ],
  concurrency: [/@Cron\(/, /\bsetInterval\(/, /\bsetNx\(/, /FOR UPDATE/, /\$transaction\(/],
  permsContent: [],
});

const isRecord = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

// JSON value → value with every { regex, flags? } object compiled.
export function revive(value, path = "$", problems = []) {
  if (Array.isArray(value)) return value.map((v, i) => revive(v, `${path}[${i}]`, problems));
  if (!isRecord(value)) return value;
  const keys = Object.keys(value);
  if (keys.includes("regex") && keys.every((k) => k === "regex" || k === "flags")) {
    try {
      return new RegExp(value.regex, value.flags ?? "");
    } catch (e) {
      problems.push(`${path}: regex inválida (${e.message})`);
      return /(?!)/;
    }
  }
  return Object.fromEntries(keys.map((k) => [k, revive(value[k], `${path}.${k}`, problems)]));
}

// RegExp → { regex, flags? }: the inverse, for `show` and for generating a
// config from code.
export function serialize(value) {
  if (value instanceof RegExp) return value.flags ? { regex: value.source, flags: value.flags } : { regex: value.source };
  if (Array.isArray(value)) return value.map(serialize);
  if (isRecord(value)) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, serialize(v)]));
  return value;
}

const ID = /^[a-z0-9-]+$/;
const isRegExp = (v) => v instanceof RegExp;
const axisList = (v) => Array.isArray(v) && v.every((a) => Array.isArray(a) && a.length === 2 && typeof a[0] === "string" && isRegExp(a[1]));

// Problems of a revived config, in file order. Empty = valid.
export function checkConfig(cfg) {
  const p = [];
  if (!isRecord(cfg)) return ["o arquivo não é um objeto JSON"];
  if (cfg.branches !== undefined) {
    if (!isRecord(cfg.branches)) p.push("branches: esperado um objeto");
    else {
      if (cfg.branches.base !== undefined && typeof cfg.branches.base !== "string") p.push("branches.base: esperado texto");
      if (cfg.branches.mainline !== undefined && !(Array.isArray(cfg.branches.mainline) && cfg.branches.mainline.every((b) => typeof b === "string")))
        p.push("branches.mainline: esperada lista de textos");
    }
  }
  if (cfg.packages !== undefined) {
    if (!Array.isArray(cfg.packages)) p.push("packages: esperada uma lista");
    else {
      const seen = new Set();
      cfg.packages.forEach((e, i) => {
        const at = `packages[${i}]`;
        if (!isRecord(e)) return p.push(`${at}: esperado um objeto`);
        if (typeof e.id !== "string" || !ID.test(e.id)) p.push(`${at}.id: esperado [a-z0-9-]+`);
        else if (seen.has(e.id)) p.push(`${at}.id: '${e.id}' repetido`);
        else seen.add(e.id);
        if (e.dir !== undefined && typeof e.dir !== "string") p.push(`${at}.dir: esperado texto`);
        if (!isRecord(e.commands)) p.push(`${at}.commands: esperado um objeto`);
        else for (const k of ["lint", "build", "typecheck", "test"])
          if (e.commands[k] !== null && typeof e.commands[k] !== "string") p.push(`${at}.commands.${k}: esperado texto ou null`);
        if (typeof e.runner !== "string") p.push(`${at}.runner: esperado texto`);
        if (!isRegExp(e.testFile)) p.push(`${at}.testFile: esperado { "regex": … }`);
        if (e.riskAxes !== undefined && !axisList(e.riskAxes)) p.push(`${at}.riskAxes: esperada lista de [eixo, { "regex": … }]`);
        if (e.contentAxes !== undefined && !axisList(e.contentAxes)) p.push(`${at}.contentAxes: esperada lista de [eixo, { "regex": … }]`);
        if (!Array.isArray(e.postMerge)) p.push(`${at}.postMerge: esperada uma lista`);
      });
    }
  }
  if (cfg.riskAxes !== undefined) {
    if (!Array.isArray(cfg.riskAxes) || !cfg.riskAxes.every((a) => Array.isArray(a) && a.length === 2 && typeof a[0] === "string" && Array.isArray(a[1]) && a[1].every(isRegExp)))
      p.push("riskAxes: esperada lista de [eixo, [{ \"regex\": … }, …]]");
  }
  if (cfg.okf !== undefined && typeof cfg.okf !== "boolean") p.push("okf: esperado true ou false");
  for (const k of ["concurrency", "permsContent"])
    if (cfg[k] !== undefined && !(Array.isArray(cfg[k]) && cfg[k].every(isRegExp))) p.push(`${k}: esperada lista de { "regex": … }`);
  return p;
}

const cache = new Map();

// The effective config of project `root`: the file merged over DEFAULTS.
// Throws on an unreadable or invalid file (`gated.config.json: …`).
// GATED_DEFAULT_CONFIG names a file read when the project has none: the
// engine's own test suite points it at its fixture monorepo's config.
export function loadConfig(root) {
  const own = join(root, CONFIG_FILE);
  const fallback = process.env.GATED_DEFAULT_CONFIG;
  const file = !existsSync(own) && fallback ? fallback : own;
  let raw = null;
  if (existsSync(file)) {
    const text = readFileSync(file, "utf8");
    const hit = cache.get(file);
    if (hit && hit.text === text) return hit.cfg;
    let json;
    try {
      json = JSON.parse(text);
    } catch (e) {
      throw new Error(`${CONFIG_FILE}: JSON inválido (${e.message})`);
    }
    const problems = [];
    raw = revive(json, "$", problems);
    problems.push(...checkConfig(raw));
    if (problems.length) throw new Error(`${CONFIG_FILE}: ${problems.join("; ")}`);
    const cfg = Object.freeze({ ...DEFAULTS, ...raw, branches: { ...DEFAULTS.branches, ...(raw.branches ?? {}) }, file });
    cache.set(file, { text, cfg });
    return cfg;
  }
  return Object.freeze({ ...DEFAULTS, file: null });
}

// A starter config for project `root`: every top-level directory holding a
// package.json becomes an app, with the commands its scripts offer (never a
// plain `lint` when `lint:ci` exists: `lint` may rewrite the tree).
export function starterConfig(root) {
  const packages = [];
  let dirs = [];
  try {
    dirs = readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory() && !d.name.startsWith(".") && d.name !== "node_modules" && d.name !== "packages");
  } catch {
    /* unreadable root: no apps */
  }
  for (const d of dirs.sort((x, y) => (x.name < y.name ? -1 : 1))) {
    const file = join(root, d.name, "package.json");
    if (!existsSync(file) || !ID.test(d.name)) continue;
    let json;
    try {
      json = JSON.parse(readFileSync(file, "utf8"));
    } catch {
      continue;
    }
    const scripts = isRecord(json?.scripts) ? json.scripts : {};
    const has = (k) => Object.hasOwn(scripts, k);
    const run = (k) => `npm --prefix ${d.name} run ${k}`;
    const deps = { ...(json.dependencies ?? {}), ...(json.devDependencies ?? {}) };
    const runner = deps.vitest ? "vitest" : "jest";
    const build = has("build") ? run("build") : null;
    packages.push({
      id: d.name,
      commands: {
        lint: has("lint:ci") ? run("lint:ci") : has("lint") ? run("lint") : null,
        build,
        typecheck: has("typecheck") ? run("typecheck") : null,
        test: `npm --prefix ${d.name} test`,
      },
      runner,
      testFile: { regex: runner === "vitest" ? "\\.test\\.tsx?$" : "\\.(spec|test)\\.[jt]sx?$" },
      riskAxes: [],
      postMerge: build ? [build] : [],
      sourceDirs: ["src"],
      searchDirs: ["src"],
    });
  }
  return { branches: { base: "development", mainline: ["development", "main"] }, packages };
}

import { runAsMain } from "./run-as-main.mjs";
if (runAsMain(process.argv[1], import.meta.url)) {
  const [cmd] = process.argv.slice(2);
  const root = findProjectRoot(process.cwd());
  try {
    const cfg = loadConfig(root);
    if (cmd === "show") process.stdout.write(JSON.stringify(serialize(cfg), null, 2) + "\n");
    else if (cmd === "init") {
      const file = join(root, CONFIG_FILE);
      const text = JSON.stringify(starterConfig(root), null, 2) + "\n";
      if (process.argv.includes("--write")) {
        if (existsSync(file)) throw new Error(`${file} já existe: edite-o, init não o sobrescreve`);
        writeFileSync(file, text, { flag: "wx" });
        loadConfig(root);
        process.stdout.write(`${file} escrito\n`);
      } else process.stdout.write(text);
    } else if (cmd === "check" || cmd === undefined) process.stdout.write(cfg.file ? `${cfg.file}: ok\n` : `${CONFIG_FILE} ausente em ${root}: valem os padrões\n`);
    else {
      process.stderr.write("usage: gated config [check|show|init [--write]]\n");
      process.exitCode = 64;
    }
  } catch (e) {
    process.stderr.write(`${e.message}\n`);
    process.exitCode = 1;
  }
}
