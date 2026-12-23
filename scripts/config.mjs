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
  moneyContent: [],
  tenancyWords: [],
  okfTechDomains: [],
  worktreePorts: null,
  designSystem: null,
  locale: "en",
});

// The doc languages (locale.mjs keeps the table; it imports this module, so
// the list is repeated here rather than imported).
const LOCALES = ["en", "pt-BR"];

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
      problems.push(`${path}: invalid regex (${e.message})`);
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
const ARTIFACT = /^https:\/\/claude\.ai\/(?:public\/|code\/)?artifacts?\/[A-Za-z0-9-]+$/;
const isRegExp = (v) => v instanceof RegExp;
const axisList = (v) => Array.isArray(v) && v.every((a) => Array.isArray(a) && a.length === 2 && typeof a[0] === "string" && isRegExp(a[1]));

// Problems of a revived config, in file order. Empty = valid.
export function checkConfig(cfg) {
  const p = [];
  if (!isRecord(cfg)) return ["the file is not a JSON object"];
  if (cfg.branches !== undefined) {
    if (!isRecord(cfg.branches)) p.push("branches: expected an object");
    else {
      if (cfg.branches.base !== undefined && typeof cfg.branches.base !== "string") p.push("branches.base: expected text");
      if (cfg.branches.mainline !== undefined && !(Array.isArray(cfg.branches.mainline) && cfg.branches.mainline.every((b) => typeof b === "string")))
        p.push("branches.mainline: expected a list of texts");
      // The branches a /hotfix may fork from and merge back into (asked per item, `wf base-question`),
      // and the hint printed after a merge into a base. Every name must be a mainline branch.
      const mainline = Array.isArray(cfg.branches.mainline) ? cfg.branches.mainline : DEFAULTS.branches.mainline;
      const hb = cfg.branches.hotfixBases;
      if (hb !== undefined) {
        if (!(Array.isArray(hb) && hb.length > 0 && hb.every((b) => typeof b === "string"))) p.push("branches.hotfixBases: expected a non-empty list of texts");
        else {
          for (const b of hb) if (!mainline.includes(b)) p.push(`branches.hotfixBases: '${b}' is not in branches.mainline`);
          if (new Set(hb).size !== hb.length) p.push("branches.hotfixBases: a branch is repeated");
        }
      }
      const hint = cfg.branches.afterMergeHint;
      if (hint !== undefined) {
        if (!isRecord(hint)) p.push('branches.afterMergeHint: expected an object { "<branch>": "<hint>" }');
        else
          for (const [b, text] of Object.entries(hint)) {
            if (!mainline.includes(b)) p.push(`branches.afterMergeHint: '${b}' is not in branches.mainline`);
            if (typeof text !== "string" || text.trim() === "") p.push(`branches.afterMergeHint.${b}: expected text`);
          }
      }
    }
  }
  if (cfg.packages !== undefined) {
    if (!Array.isArray(cfg.packages)) p.push("packages: expected a list");
    else {
      const seen = new Set();
      cfg.packages.forEach((e, i) => {
        const at = `packages[${i}]`;
        if (!isRecord(e)) return p.push(`${at}: expected an object`);
        if (typeof e.id !== "string" || !ID.test(e.id)) p.push(`${at}.id: expected [a-z0-9-]+`);
        else if (seen.has(e.id)) p.push(`${at}.id: '${e.id}' repeated`);
        else seen.add(e.id);
        if (e.dir !== undefined && typeof e.dir !== "string") p.push(`${at}.dir: expected text`);
        if (!isRecord(e.commands)) p.push(`${at}.commands: expected an object`);
        else for (const k of ["lint", "build", "typecheck", "test"])
          if (e.commands[k] !== null && typeof e.commands[k] !== "string") p.push(`${at}.commands.${k}: expected text or null`);
        if (typeof e.runner !== "string") p.push(`${at}.runner: expected text`);
        if (!isRegExp(e.testFile)) p.push(`${at}.testFile: expected { "regex": … }`);
        if (e.riskAxes !== undefined && !axisList(e.riskAxes)) p.push(`${at}.riskAxes: expected a list of [axis, { "regex": … }]`);
        if (e.contentAxes !== undefined && !axisList(e.contentAxes)) p.push(`${at}.contentAxes: expected a list of [axis, { "regex": … }]`);
        if (!Array.isArray(e.postMerge)) p.push(`${at}.postMerge: expected a list`);
        if (e.nestedModules !== undefined && !(Array.isArray(e.nestedModules) && e.nestedModules.every((d) => typeof d === "string")))
          p.push(`${at}.nestedModules: expected a list of texts`);
        if (e.mounts !== undefined && !(isRecord(e.mounts) && Object.entries(e.mounts).every(([k, v]) => ["specRows", "shared"].includes(k) && typeof v === "string")))
          p.push(`${at}.mounts: expected { "specRows"?: text, "shared"?: text }`);
      });
    }
  }
  if (cfg.riskAxes !== undefined) {
    if (!Array.isArray(cfg.riskAxes) || !cfg.riskAxes.every((a) => Array.isArray(a) && a.length === 2 && typeof a[0] === "string" && Array.isArray(a[1]) && a[1].every(isRegExp)))
      p.push("riskAxes: expected a list of [axis, [{ \"regex\": … }, …]]");
  }
  if (cfg.okf !== undefined && typeof cfg.okf !== "boolean") p.push("okf: expected true or false");
  if (cfg.locale !== undefined && !LOCALES.includes(cfg.locale)) p.push(`locale: expected ${LOCALES.map((l) => `"${l}"`).join(" or ")}`);
  if (cfg.origin !== undefined) {
    if (!isRecord(cfg.origin)) p.push("origin: expected an object");
    else {
      const day = cfg.origin.pipelineStart;
      if (day !== undefined && !(typeof day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(day) && !Number.isNaN(Date.parse(`${day}T00:00:00Z`))))
        p.push("origin.pipelineStart: expected a date YYYY-MM-DD");
      const tz = cfg.origin.timeZone;
      let zoneOk = typeof tz === "string";
      if (zoneOk) {
        try {
          new Intl.DateTimeFormat("en-CA", { timeZone: tz });
        } catch {
          zoneOk = false;
        }
      }
      if (tz !== undefined && !zoneOk) p.push("origin.timeZone: expected an IANA time zone (e.g. \"America/Sao_Paulo\")");
    }
  }
  for (const k of ["concurrency", "permsContent", "moneyContent"])
    if (cfg[k] !== undefined && !(Array.isArray(cfg[k]) && cfg[k].every(isRegExp))) p.push(`${k}: expected a list of { "regex": … }`);
  if (cfg.sessionClient !== undefined) {
    const sc = cfg.sessionClient;
    if (!isRecord(sc)) p.push("sessionClient: expected an object");
    else {
      for (const k of ["dir", "client"]) if (typeof sc[k] !== "string") p.push(`sessionClient.${k}: expected text`);
      if (sc.sessionDirs !== undefined && !(Array.isArray(sc.sessionDirs) && sc.sessionDirs.every((d) => typeof d === "string")))
        p.push("sessionClient.sessionDirs: expected a list of texts");
      if (sc.header !== undefined && !isRegExp(sc.header)) p.push('sessionClient.header: expected { "regex": … }');
    }
  }
  // The design system the UI packages follow (design-system.mjs): a directory or a claude.ai artifact.
  if (cfg.designSystem !== undefined && cfg.designSystem !== null) {
    const ds = cfg.designSystem;
    if (!isRecord(ds)) p.push('designSystem: expected { "dir": "<directory>", "packages": ["<id>", …] }, or "artifact": "<claude.ai link>" in place of dir');
    else {
      if ((ds.dir === undefined) === (ds.artifact === undefined)) p.push("designSystem: expected one of dir and artifact");
      if (ds.dir !== undefined) {
        const parts = typeof ds.dir === "string" ? ds.dir.split("/") : [""];
        if (parts.some((x) => !/^[\w@ .-]+$/.test(x) || x === "." || x === ".." || x === ".git")) p.push("designSystem.dir: expected a directory of the repository (e.g. \"design-system\")");
        // The OKF bundle is regenerated and checked: an export's md files would break it.
        else if (cfg.okf === true && parts[0] === "docs") p.push("designSystem.dir: docs/ is the OKF bundle, keep the design system outside it");
      }
      if (ds.artifact !== undefined && (typeof ds.artifact !== "string" || !ARTIFACT.test(ds.artifact))) p.push("designSystem.artifact: expected the link of a claude.ai artifact (https://claude.ai/artifact/…)");
      if (!(Array.isArray(ds.packages) && ds.packages.length > 0 && ds.packages.every((d) => typeof d === "string"))) p.push("designSystem.packages: expected a non-empty list of package ids");
      else {
        // A misspelt id would switch the rule off in silence. A discovered package is known by its directory.
        const ids = Array.isArray(cfg.packages) ? cfg.packages.map((e) => e?.id) : [];
        const found = `${cfg.discover?.packagesDir ?? "packages"}/`;
        for (const d of ds.packages) if (!ids.includes(d) && !(d.startsWith(found) && ID.test(d.slice(found.length)))) p.push(`designSystem.packages: '${d}' is not one of the packages`);
      }
    }
  }
  if (cfg.worktreePorts !== undefined && !(Array.isArray(cfg.worktreePorts) && cfg.worktreePorts.length > 0 && cfg.worktreePorts.every((k) => typeof k === "string" && /^[A-Z][A-Z0-9_]*$/.test(k))))
    p.push("worktreePorts: expected a non-empty list of env keys");
  if (cfg.tenancyWords !== undefined && !(Array.isArray(cfg.tenancyWords) && cfg.tenancyWords.every((w) => typeof w === "string" && /^[a-z0-9]+(?: [a-z0-9]+)*$/.test(w))))
    p.push("tenancyWords: expected a list of lower-case words");
  if (cfg.okfTechDomains !== undefined && !(Array.isArray(cfg.okfTechDomains) && cfg.okfTechDomains.every((d) => typeof d === "string" && /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(d))))
    p.push("okfTechDomains: expected a list of lower-case domains (e.g. \"s.whatsapp.net\")");
  return p;
}

// ------------------------------------------------------- hotfix base branch
// A /hotfix forks from and merges back into one of `branches.hotfixBases` (default: only
// `branches.base`), chosen per item by the user's answer to `wf.mjs base-question` and recorded
// in the item state as `base`. Every other item — and a hotfix with no `base` — uses
// `branches.base`. A `base` on another lane, or one the config does not offer, is never used.
export const configBase = (cfg) => (typeof cfg?.branches?.base === "string" ? cfg.branches.base : "development");
export function hotfixBasesOf(cfg) {
  const hb = cfg?.branches?.hotfixBases;
  return Array.isArray(hb) && hb.length ? [...hb] : [configBase(cfg)];
}
// Every branch an item may merge into: the base, then the other hotfix bases.
export const allBasesOf = (cfg) => [...new Set([configBase(cfg), ...hotfixBasesOf(cfg)])];
// Why the `base` recorded in `state` cannot be used; null = it can (or there is none).
export function itemBaseProblem(state, cfg) {
  if (!state || state.base === undefined || state.base === null) return null;
  if (state.type !== "hotfix") return `a ${state.type ?? "?"} item has no base of its own (its state records base '${String(state.base)}') — only a /hotfix chooses one`;
  if (!hotfixBasesOf(cfg).includes(state.base))
    return `the base '${String(state.base)}' of this hotfix is not in branches.hotfixBases (${hotfixBasesOf(cfg).join(", ")})`;
  return null;
}
// The branch the item forks from and merges back into.
export function itemBase(state, cfg) {
  return state?.base != null && !itemBaseProblem(state, cfg) ? state.base : configBase(cfg);
}
// The base the item of tree `top` forks from (its active state, read here so the light modules —
// okf-check, okf-migrate — need no state module).
export function treeBase(top) {
  let cfg = null;
  try {
    cfg = loadConfig(top);
  } catch {
    /* an unreadable config: the default base */
  }
  let state = null;
  try {
    state = JSON.parse(readFileSync(join(top, ".claude", "state", "current.json"), "utf8"));
  } catch {
    /* no active item */
  }
  return itemBase(state, cfg);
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
      throw new Error(`${CONFIG_FILE}: invalid JSON (${e.message})`);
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
        if (existsSync(file)) throw new Error(`${file} already exists: edit it, init does not overwrite it`);
        writeFileSync(file, text, { flag: "wx" });
        loadConfig(root);
        process.stdout.write(`${file} written\n`);
      } else process.stdout.write(text);
    } else if (cmd === "check" || cmd === undefined) process.stdout.write(cfg.file ? `${cfg.file}: ok\n` : `${CONFIG_FILE} missing in ${root}: the defaults apply\n`);
    else {
      process.stderr.write("usage: gated config [check|show|init [--write]]\n");
      process.exitCode = 64;
    }
  } catch (e) {
    process.stderr.write(`${e.message}\n`);
    process.exitCode = 1;
  }
}
