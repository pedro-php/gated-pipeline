// Shared fixture kit of fix retire-lane-llm-speedup for the `prove` suite (retire-llm-prove.test.mjs).
// Not a test file: `node --test` only picks up `*.test.mjs`.
//
// It builds a throwaway git repo with one subject (spec + source), the plan lines in the retire doc, the
// applied tree (removed tests, fused test, changed harness), and fake `jest` / `stryker` binaries driven
// by JSON files kept outside the repo. `runProve` calls `retire.retireCommand(root, ['prove', subject],
// deps)` with deps that wrap the real `runCoverage` / `runMutation`, count the calls and keep their
// arguments, and runs it under a frozen clock the wrapper moves by the minutes a fake run "took".
//
// WORLD (the descriptor every test passes to buildWorld):
//   kind     'billing' (every candidate is a risk candidate by path) | 'demo' (risk only by tenancy title)
//   tests    [{ k, title, lines, file?: 'main'|'extra', body? }]  base tests; `lines` = lines of the source they cover
//   plan     [{ id: 'P-1', key, action: 'delete'|'combine G-1', risk }]
//   removed  keys of the tests deleted from the tree
//   fuse     { k, title, lines }   the fused test present in the tree (it.each)
//   treeLines { key: lines }       tree coverage that differs from the base one (non determinism)
//   harness  { id, path, forFile, risk }  a `harness` plan line (the support file is changed in the tree)
//   killsBase / killsTree  { mutantId: [keys] }   who kills each mutant in the base / tree Stryker report
//   mutLine  line of every mutant
//   jest     { base|tree|owner: { exit, sleepMs } }
//   stryker  [{ exit, sleepMs, minutes }]  per Stryker run (index = call number)
//   pretestExit, spent { slug: minutes }, textReader
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import * as retire from './retire.mjs';
import { makeRepo, wf, write } from './test-kit.mjs';
import { approvePlan, planLine, readAllSubjects, retireDoc, retireDocPath, writeSpent } from './retire-lane-kit.mjs';
import { ROOMY_MEMINFO } from './heavy-kit.mjs';

export const SLUG = 'demo-cleanup';
export const COVERAGE_TIMEOUT = 1200000;

export const KINDS = {
  billing: { dir: 'billing', mod: 'billing.service', describe: 'BillingService', subject: 'server/src/billing/billing' },
  demo: { dir: 'demo', mod: 'demo.service', describe: 'DemoService', subject: 'server/src/demo/demo' },
};

export const needCommand = () => assert.equal(typeof retire.retireCommand, 'function', 'retire.mjs exports retireCommand(root, argv, deps) (Interface)');

const FAKE_JEST = String.raw`
const fs = require('node:fs');
const path = require('node:path');
const args = process.argv.slice(2);
const cfg = JSON.parse(fs.readFileSync(process.env.FAKE_COVER, 'utf8'));
const at = args.indexOf('--runTestsByPath');
const tests = at < 0 ? [] : args.slice(at + 1).filter((a) => !a.startsWith('-') && fs.existsSync(a));
let pattern = null;
let dir = '';
args.forEach((a, i) => {
  if (a.startsWith('--testNamePattern=')) pattern = a.slice('--testNamePattern='.length);
  else if ((a === '--testNamePattern' || a === '-t') && args[i + 1]) pattern = args[i + 1];
  if (a.startsWith('--coverageDirectory=')) dir = a.slice('--coverageDirectory='.length);
  else if (a === '--coverageDirectory' && args[i + 1]) dir = args[i + 1];
});
const base = tests.some((t) => t.includes('.retire-base.'));
const kind = base ? (pattern ? 'owner' : 'base') : 'tree';
if (process.env.FAKE_LOG) fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({ kind: 'jest', run: kind, tests, pattern }) + '\n');
const mine = (cfg.jest || {})[kind] || {};
const linesOf = (name) => {
  const tree = cfg.lines.tree || {};
  if (kind === 'tree' && Object.prototype.hasOwnProperty.call(tree, name)) return tree[name];
  return cfg.lines.base[name] || {};
};
const cov = {};
for (const f of tests) {
  const text = fs.readFileSync(f, 'utf8');
  const d = (/describe\(\s*'([^']*)'/.exec(text) || [])[1] || '';
  const re = /\bit(?:\.each\([^)]*\))?\(\s*'([^']*)'/g;
  let m;
  while ((m = re.exec(text))) {
    const name = d + ' ' + m[1].replace(/ %i$/, '');
    if (pattern !== null) {
      let ok;
      try { ok = new RegExp(pattern).test(name); } catch { ok = name.includes(pattern); }
      if (!ok) continue;
    }
    for (const [rel, ls] of Object.entries(linesOf(name))) for (const l of ls) { const abs = path.resolve(rel); cov[abs] = cov[abs] || {}; cov[abs][l] = 1; }
  }
}
const finish = () => {
  const exit = mine.exit === undefined ? 0 : mine.exit;
  if (exit === 0 && dir) {
    const out = {};
    for (const [abs, ls] of Object.entries(cov)) {
      const s = {}; const sm = {};
      Object.keys(ls).forEach((l, i) => { s[i] = 1; sm[i] = { start: { line: Number(l), column: 0 }, end: { line: Number(l), column: 5 } }; });
      out[abs] = { s, statementMap: sm };
    }
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'coverage-final.json'), JSON.stringify(out));
  }
  process.exit(exit);
};
if (mine.sleepMs) setTimeout(finish, mine.sleepMs); else finish();
`;

const FAKE_STRYKER = String.raw`#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const args = process.argv.slice(2);
const scen = JSON.parse(fs.readFileSync(process.env.FAKE_SCENARIO, 'utf8'));
const counter = process.env.FAKE_SCENARIO + '.count';
let n = 0;
try { n = Number(fs.readFileSync(counter, 'utf8')); } catch {}
fs.writeFileSync(counter, String(n + 1));
const run = (scen.runs || [])[n] || {};
const mi = args.indexOf('--mutate');
const mutate = mi < 0 ? [] : String(args[mi + 1]).split(',');
if (process.env.FAKE_LOG) fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({ kind: 'stryker', n, args, mutate, tests: process.env.GATE_MUTATE_TESTS, staticSet: 'GATE_MUTATE_STATIC' in process.env, progressSet: 'GATE_MUTATE_PROGRESS' in process.env }) + '\n');
let rel = 'reports/mutation/mutation.json';
try { const m = fs.readFileSync(args[1], 'utf8').match(/fileName:\s*("[^"]*")/); if (m) rel = JSON.parse(m[1]); } catch {}
if (process.env.FAKE_CLOBBER) for (const m of mutate) { try { fs.writeFileSync(m.replace(/:\d+-\d+$/, ''), 'CLOBBERED\n'); } catch {} }
const finish = () => {
  const exit = run.exit === undefined ? 0 : run.exit;
  if (exit === 0 && run.report) { fs.mkdirSync(path.dirname(rel), { recursive: true }); fs.writeFileSync(rel, run.report); }
  process.exit(exit);
};
if (run.sleepMs) setTimeout(finish, run.sleepMs); else finish();
`;

const PRETEST = String.raw`
const fs = require('node:fs');
if (process.env.FAKE_LOG) fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({ kind: 'pretest' }) + '\n');
process.exit(Number(process.env.FAKE_PRETEST_EXIT || 0));
`;

// ------------------------------------------------------------------ the world
const nameOf = (K, t) => `${t.file === 'extra' ? 'DemoExtra' : K.describe} ${t.title}`;

function specText(w, K, file, tree) {
  const inFile = (t) => (t.file ?? 'main') === file;
  const tests = w.tests.filter((t) => inFile(t) && !(tree && w.removed.includes(t.k)));
  const own = file === 'main' ? `./${K.mod}` : `./extra.harness`;
  const head = [];
  if (w.textReader) head.push("import { readFileSync } from 'node:fs';", `const text = readFileSync('src/${K.dir}/${K.mod}.ts', 'utf8');`);
  head.push(`import { v } from '${own}';`);
  if (w.harness && w.harness.forFile === file) {
    const rel = relative(`server/src/${K.dir}`, w.harness.path.replace(/\.ts$/, ''));
    head.push(`import '${rel.startsWith('.') ? rel : `./${rel}`}';`);
  }
  const lines = [...head, '', `describe('${file === 'extra' ? 'DemoExtra' : K.describe}', () => {`];
  for (const t of tests) lines.push(`  it('${t.title}', () => {${t.body ?? ''}});`);
  if (tree && w.fuse && file === 'main') lines.push(`  it.each([[1], [2], [3]])('${w.fuse.title} %i', () => {});`);
  lines.push('});', '');
  return lines.join('\n');
}

const srcText = () => Array.from({ length: 12 }, (_, i) => `export const v${i + 1} = ${i + 1};`).join('\n') + '\n';

function reportOf(w, K, mode) {
  const kills = mode === 'base' ? w.killsBase : w.killsTree;
  const present = w.tests.filter((t) => mode === 'base' || !w.removed.includes(t.k));
  const all = [...present.map((t) => ({ k: t.k, name: nameOf(K, t), file: t.file ?? 'main' })), ...(mode === 'tree' && w.fuse ? [{ k: w.fuse.k, name: `${K.describe} ${w.fuse.title}`, file: 'main' }] : [])];
  const testFiles = {};
  all.forEach((t, i) => {
    const key = `src/${K.dir}/${t.file === 'extra' ? `${K.dir}.extra` : K.mod}.spec.ts`;
    testFiles[key] ??= { tests: [] };
    testFiles[key].tests.push({ id: String(i), name: t.name, location: { start: { line: i + 2, column: 1 } } });
  });
  const mutants = Object.keys(w.killsBase).map((id) => {
    const killers = all.map((t, i) => ((kills[id] ?? []).includes(t.k) ? String(i) : null)).filter((x) => x !== null);
    const covered = all.map((t, i) => String(i));
    return { id, mutatorName: 'ConditionalExpression', replacement: 'true', status: killers.length ? 'Killed' : 'Survived', location: { start: { line: w.mutLine ?? 4, column: 1 }, end: { line: w.mutLine ?? 4, column: 5 } }, killedBy: killers, coveredBy: covered };
  });
  return JSON.stringify({ schemaVersion: '1', files: { [`src/${K.dir}/${K.mod}.ts`]: { language: 'typescript', source: srcText(), mutants } }, testFiles });
}

// The candidates the plan puts in risk and the lines of `src/` they cover: [[key, ...]] groups -> lines.
export function expectedMutate(w) {
  const K = KINDS[w.kind];
  const linesOf = (k) => w.tests.find((t) => t.k === k)?.lines ?? [];
  const groups = new Map();
  for (const e of w.plan) {
    const g = /^combine (\S+)/.exec(e.action)?.[1] ?? `solo:${e.id}`;
    groups.set(g, [...(groups.get(g) ?? []), e]);
  }
  const lines = new Set();
  for (const members of groups.values()) {
    if (!members.some((e) => e.risk)) continue;
    for (const e of members) for (const l of linesOf(e.key)) lines.add(l);
  }
  if (w.harness?.risk) for (const t of w.tests.filter((x) => (x.file ?? 'main') === w.harness.forFile)) for (const l of t.lines) lines.add(l);
  return rangesOf(`src/${K.dir}/${K.mod}.ts`, [...lines]);
}

export function rangesOf(file, lineList) {
  const sorted = [...new Set(lineList)].sort((a, b) => a - b);
  const out = [];
  let a = null;
  let b = null;
  for (const l of sorted) {
    if (a !== null && l === b + 1) b = l;
    else {
      if (a !== null) out.push(`${file}:${a}-${b}`);
      a = l;
      b = l;
    }
  }
  if (a !== null) out.push(`${file}:${a}-${b}`);
  return out;
}

export function buildWorld(input) {
  const w = { removed: [], fuse: null, treeLines: {}, harness: null, killsBase: {}, killsTree: {}, jest: {}, stryker: [], spent: {}, textReader: false, pretestExit: 0, plan: [], ...input };
  const K = KINDS[w.kind];
  const dir = `server/src/${K.dir}`;
  const mainSpec = `${dir}/${K.mod}.spec.ts`;
  const extraSpec = `${dir}/${K.dir}.extra.spec.ts`;
  const hasExtra = w.tests.some((t) => t.file === 'extra');
  const files = {
    '.gitignore': '.claude/state/\nnode_modules/\nreports/\n.stryker-tmp/\ncoverage/\n',
    'server/package.json': JSON.stringify({ scripts: { pretest: 'node pretest-marker.cjs' } }) + '\n',
    'server/pretest-marker.cjs': PRETEST,
    'server/stryker.config.mjs': 'export default {};\n',
    '.claude/test-harness.json': '{}\n',
    'docs/knowledge/pipeline.md': '# pipeline\n',
    [`${dir}/${K.mod}.ts`]: srcText(),
    [mainSpec]: specText(w, K, 'main', false),
  };
  if (hasExtra) {
    files[extraSpec] = specText(w, K, 'extra', false);
    files[`${dir}/extra.harness.ts`] = 'export const v = 1;\n';
  }
  if (w.harness) files[w.harness.path] = 'export const h = 1;\n';
  const root = makeRepo(files);
  const aux = mkdtempSync(join(tmpdir(), 'wt-prove-aux-'));

  write(root, 'server/node_modules/jest/bin/jest.js', FAKE_JEST);
  write(root, 'server/node_modules/.bin/stryker', FAKE_STRYKER);
  chmodSync(join(root, 'server/node_modules/.bin/stryker'), 0o755);

  const started = wf(root, ['start', SLUG, 'retire', `${dir}/**`]);
  assert.equal(started.status, 0, `fixture: wf start: ${started.stderr}`);
  const specRepo = (file) => (file === 'extra' ? extraSpec : mainSpec);
  const planLines = w.plan.map((e) => {
    const t = w.tests.find((x) => x.k === e.key);
    return planLine({ id: e.id, action: e.action, file: specRepo(t.file ?? 'main'), title: nameOf(K, t), risk: e.risk ? 'yes' : 'no' });
  });
  if (w.harness) planLines.push(planLine({ id: w.harness.id, action: 'harness', harness: w.harness.path, file: specRepo(w.harness.forFile), origin: 'found', risk: w.harness.risk ? 'yes' : 'no', proof: 'the support goes away' }));
  write(root, retireDocPath(SLUG), retireDoc({ target: `${dir}/**`, plan: planLines, scope: false }));

  // `prove` runs only in `tests` (AC-17.g): read every subject on the base tree, approve the plan
  // (the only question, AC-10/AC-11) and leave `specs` (AC-12) before the test-owner's tree exists,
  // the way a real run does.
  readAllSubjects(root);
  approvePlan(root);
  const moved = wf(root, ['stage', 'tests']);
  assert.equal(moved.status, 0, `fixture: wf stage tests: ${moved.stderr}`);

  // the applied tree
  write(root, mainSpec, specText(w, K, 'main', true));
  if (hasExtra) write(root, extraSpec, specText(w, K, 'extra', true));
  if (w.harness) write(root, w.harness.path, 'export const h = 2;\n');

  // the fake binaries' configuration (outside the repo)
  const srcRel = `src/${K.dir}/${K.mod}.ts`;
  const base = {};
  for (const t of w.tests) base[nameOf(K, t)] = { [srcRel]: t.lines };
  const tree = {};
  if (w.fuse) tree[`${K.describe} ${w.fuse.title}`] = { [srcRel]: w.fuse.lines };
  for (const [k, lines] of Object.entries(w.treeLines)) tree[nameOf(K, w.tests.find((t) => t.k === k))] = { [srcRel]: lines };
  write(aux, 'cover.json', JSON.stringify({ lines: { base, tree }, jest: w.jest }));
  const baseReport = reportOf(w, K, 'base');
  const treeReport = reportOf(w, K, 'tree');
  write(aux, 'scenario.json', JSON.stringify({ runs: [0, 1].map((i) => ({ report: i === 0 ? baseReport : treeReport, ...(w.stryker[i] ?? {}) })) }));
  for (const [slug, minutes] of Object.entries(w.spent)) writeSpent(root, slug, minutes);
  return { root, aux, w, K, subject: K.subject, mainSpec, extraSpec, srcFile: `${dir}/${K.mod}.ts`, strykerCount: () => readCount(aux) };
}

const readCount = (aux) => (existsSync(join(aux, 'scenario.json.count')) ? Number(readFileSync(join(aux, 'scenario.json.count'), 'utf8')) : 0);

// ------------------------------------------------------------------ the run
async function frozenClock(fn) {
  const realNow = Date.now;
  const realPerf = performance.now.bind(performance);
  const realHr = process.hrtime;
  const t0 = realNow();
  const p0 = realPerf();
  const n0 = realHr.bigint();
  let off = 0;
  Date.now = () => t0 + off;
  performance.now = () => p0 + off;
  const ns = () => n0 + BigInt(Math.round(off)) * 1000000n;
  process.hrtime = Object.assign(
    (prev) => {
      const t = [Number(ns() / 1000000000n), Number(ns() % 1000000000n)];
      return prev ? [t[0] - prev[0], t[1] - prev[1]] : t;
    },
    { bigint: () => ns() },
  );
  try {
    return await fn({ advance: (ms) => (off += ms) });
  } finally {
    Date.now = realNow;
    performance.now = realPerf;
    process.hrtime = realHr;
  }
}

export const spentPath = (root, slug = SLUG) => join(root, 'server/reports/mutation/dedupe', slug, '@spent.json');
export const spentLines = (root, slug = SLUG) => (existsSync(spentPath(root, slug)) ? JSON.parse(readFileSync(spentPath(root, slug), 'utf8')) : []);
export const spentTotal = (root, slug = SLUG) => spentLines(root, slug).reduce((s, l) => s + Number(l.minutes ?? 0), 0);

export function evidenceOf(root) {
  const f = retire.retireEvidencePath(root);
  return existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : null;
}

export function listFiles(root, pred, dirRel = '') {
  const out = [];
  for (const f of readdirSync(join(root, dirRel))) {
    if (f === 'node_modules' || f === '.git') continue;
    const rel = dirRel ? `${dirRel}/${f}` : f;
    if (statSync(join(root, rel)).isDirectory()) out.push(...listFiles(root, pred, rel));
    else if (pred(rel)) out.push(rel);
  }
  return out;
}

export const logOf = (x) => {
  const f = join(x.aux, 'fake.log');
  return existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
};

// opts: { leakEnv, clobber, argv }. Returns what the command did.
export async function runProve(x, opts = {}) {
  needCommand();
  const { root, aux, w } = x;
  const mutCalls = [];
  const covCalls = [];
  const sleepsCoverage = Object.values(w.jest).some((r) => r.sleepMs);
  const real = retire.retireDeps;
  const env = {
    CLAUDE_CODE_SESSION_ID: 's-1',
    CLAUDE_CODE_CHILD_SESSION: '',
    HEAVY_SLOT_DIR: mkdtempSync(join(tmpdir(), 'wt-prove-slot-')),
    HEAVY_SLOT_ID: '',
    HEAVY_MEMINFO: ROOMY_MEMINFO,
    GATE_STRYKER_CMD: join(root, 'server/node_modules/.bin/stryker'),
    FAKE_LOG: join(aux, 'fake.log'),
    FAKE_COVER: join(aux, 'cover.json'),
    FAKE_SCENARIO: join(aux, 'scenario.json'),
    FAKE_PRETEST_EXIT: String(w.pretestExit),
    ...(opts.clobber ? { FAKE_CLOBBER: '1' } : {}),
    ...(opts.leakEnv ? { GATE_MUTATE_STATIC: '1', GATE_MUTATE_PROGRESS: '1' } : {}),
  };
  const saved = {};
  for (const k of [...Object.keys(env), 'NODE_TEST_CONTEXT', 'GATE_MUTATE_STATIC', 'GATE_MUTATE_PROGRESS', 'FAKE_CLOBBER']) saved[k] = process.env[k];
  for (const k of ['NODE_TEST_CONTEXT', 'GATE_MUTATE_STATIC', 'GATE_MUTATE_PROGRESS', 'FAKE_CLOBBER']) delete process.env[k];
  Object.assign(process.env, env);
  const cwd = process.cwd();
  process.chdir(root);
  try {
    return await frozenClock(async (clock) => {
      const deps = {
        ...real,
        async runCoverage(r, entry, tests, slot, o = {}) {
          covCalls.push({ tests, pattern: o.pattern, timeoutMs: o.timeoutMs, has: o.timeoutMs !== undefined });
          return real.runCoverage(r, entry, tests, slot, sleepsCoverage ? { ...o, timeoutMs: 1500 } : o);
        },
        async runMutation(r, entry, run, slot) {
          const i = mutCalls.length;
          mutCalls.push({ mutate: run.mutate, tests: run.tests, timeoutMs: run.timeoutMs, has: run.timeoutMs !== undefined, spentBefore: spentTotal(root), reportRel: run.reportRel });
          const cfg = w.stryker[i] ?? {};
          const eff = cfg.sleepMs && run.timeoutMs !== undefined ? { ...run, timeoutMs: 1500 } : run;
          const out = await real.runMutation(r, entry, eff, slot);
          if (cfg.minutes) clock.advance(cfg.minutes * 60000);
          return out;
        },
      };
      const res = await retire.retireCommand(root, opts.argv ?? ['prove', x.subject], deps);
      let json = null;
      try {
        json = JSON.parse(res.stdout);
      } catch {
        /* a refusal prints to stderr */
      }
      return { res, json, mutCalls, covCalls, log: logOf(x), evidence: evidenceOf(root) };
    });
  } finally {
    process.chdir(cwd);
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

export const cleanup = (x) => {
  rmSync(x.root, { recursive: true, force: true });
  rmSync(x.aux, { recursive: true, force: true });
};

// ------------------------------------------------------------------ small helpers
export const frags = (cell) => [...String(cell).matchAll(/`([^`]+)`/g)].map((m) => m[1]);

export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
export const pick = (rng, list) => list[Math.floor(rng() * list.length)];
export const int = (rng, lo, hi) => lo + Math.floor(rng() * (hi - lo + 1));
export const subset = (rng, list, min = 0) => {
  const out = list.filter(() => rng() < 0.5);
  while (out.length < min) {
    const c = pick(rng, list);
    if (!out.includes(c)) out.push(c);
  }
  return out;
};
