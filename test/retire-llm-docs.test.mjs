// Fix retire-lane-llm-speedup — pins AC-21 (what leaves the code), AC-22 (the `retire` key of
// summary-facts and its cost line) and AC-24 (the docs tell the new flow). Each AC with a table is a
// runner over the approved rows (spec-rows/retire-lane-llm-speedup.json): the setup the prose cannot
// give is keyed by the row's `ex` or read from its cells; every expected value comes from a cell.
// Rules of the old lane are never cited by id here (the new-flow rules are named by AC-23's owner).
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/retire-llm-docs.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { commitAll, git, makeRepo, read, wf, write, HOOKS } from './test-kit.mjs';
import { approvePlan, DEMO_SPEC, retireDoc, retireDocPath, retireRepo, planLine, startRetire, walkRetireTo } from './retire-lane-kit.mjs';
import { retireEvidencePath } from './retire.mjs';
import * as retireMod from './retire.mjs';
import * as gd from './gate-diff.mjs';
import { ROOMY_MEMINFO } from './heavy-kit.mjs';
import { buildWorld, cleanup as cleanWorld, listFiles, needCommand, runProve } from './retire-llm-prove-kit.mjs';
import * as page from './summary-page.mjs';
import { collectFacts } from './summary-facts.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
const SLUG = 'retire-lane-llm-speedup';
const REPO = join(HOOKS, '..', '..');

const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});
const track = (root) => {
  temps.push(root);
  return root;
};

const codes = (cell) => [...String(cell).matchAll(/`([^`]+)`/g)].map((m) => m[1]);

function childEnv() {
  const e = { ...process.env, CLAUDE_CODE_SESSION_ID: 's-1', CLAUDE_CODE_CHILD_SESSION: '' };
  delete e.NODE_TEST_CONTEXT;
  return e;
}
function runRetire(root, args) {
  const r = spawnSync('node', [join(root, '.claude/hooks/retire.mjs'), ...args], { cwd: root, encoding: 'utf8', env: childEnv(), timeout: 60000 });
  return { status: r.status, text: `${r.stdout}\n${r.stderr}` };
}

// The usage line of the new flow, as AC-21 writes it.
const USAGE =
  'usage: node .claude/hooks/retire.mjs collect | subjects | plan <subject> <file> | prove <subject> | witness <P-n> <patch> | restore <P-n|G-n> --reason <reason> | check';

// ------------------------------------------------------------------ AC-21
for (const row of specRows('retire-lane-llm-speedup', 'AC-21')) {
  test(`retire-lane-llm-speedup AC-21.${row.ex}: ${row.command} → ${row.expected}`, async () => {
    const [first] = codes(row.command);
    if ('abcd'.includes(row.ex)) {
      const root = track(retireRepo());
      assert.equal(startRetire(root).status, 0);
      const args = first.replace(/^retire\.mjs\s*/, '').split(/\s+/);
      const r = runRetire(root, args);
      assert.match(row.expected, /exit 2/);
      assert.equal(r.status, 2, r.text);
      assert.ok(r.text.includes(USAGE), `the new usage line is printed: ${r.text}`);
      return;
    }
    if (row.ex === 'e' || row.ex === 'i') {
      const names = codes(row.command).filter((c) => /^[a-z]+[A-Z]\w*$/.test(c) && c !== 'import');
      assert.ok(names.length >= 1);
      const ns = row.ex === 'e' ? await import('./retire.mjs') : await import('./state.mjs');
      assert.ok(Object.keys(ns).length > 3, 'guard: the module loaded');
      for (const name of names) assert.equal(ns[name], undefined, `${name} is gone from the exports`);
      assert.match(row.expected, /undefined/);
      return;
    }
    if (row.ex === 'f') {
      const root = track(retireRepo());
      assert.equal(startRetire(root).status, 0);
      write(root, retireDocPath(), retireDoc());
      const args = codes(row.command)[1].replace(/^retire\.mjs\s*/, '').split(/\s+/);
      const r = runRetire(root, args);
      assert.equal(r.status, 1, r.text);
      assert.ok(r.text.includes(codes(row.expected)[0]), r.text);
      return;
    }
    if (row.ex === 'g') {
      const root = track(retireRepo());
      assert.equal(startRetire(root).status, 0);
      write(root, retireDocPath(), retireDoc());
      const r = wf(root, [codes(row.command)[1].replace(/^wf\.mjs\s*/, '')]);
      assert.equal(r.status, 1, `${r.stdout}${r.stderr}`);
      assert.ok(`${r.stdout}${r.stderr}`.includes(codes(row.expected)[0]), `${r.stdout}${r.stderr}`);
      return;
    }
    assert.equal(row.ex, 'h');
    const ns = await import('./retire.mjs');
    assert.equal(typeof ns.parseScope, 'function');
    const doc = ['## Retirement scope', '', 'Target: `server/src/demo/**`', '', '<!--', '- **L-1** — server · 5 min · `server/src/demo/a.spec.ts`', '-->', '', '## Published plan', ''].join('\n');
    const got = ns.parseScope(doc);
    assert.deepEqual(got.problems, []);
    assert.equal(got.target, 'server/src/demo/**');
  });
}

// ------------------------------------------------------------------ AC-22
const SUBJECTS = ['demo', 'other', 'third'].map((n) => ({ name: `server/src/${n}/${n}`, spec: `server/src/${n}/${n}.service.spec.ts` }));
const WORDS = { one: 1, two: 2, three: 3 };

function subjectCount(cell) {
  const m = String(cell).match(/(\d+|one|two|three) (?:no-risk |risk )?subjects?/);
  if (!m) return 1;
  return WORDS[m[1]] ?? Number(m[1]);
}

// [{ minutes, slug }] lines of `@spent.json` the cell describes.
function spentLines(cell) {
  const text = String(cell).replace(/`/g, '');
  const slug = /other-retire/.test(text) ? 'other-retire' : 'cleanup-demo';
  const each = text.match(/each line of ([\d.]+) min/);
  if (each) {
    const n = [...text.matchAll(/(\d+) lines?/g)].reduce((s, m) => s + Number(m[1]), 0);
    return Array.from({ length: n }, () => ({ slug, minutes: Number(each[1]) }));
  }
  const out = [];
  for (const m of text.matchAll(/(\d+) lines? (?:in @spent\.json )?of ([\d.]+)(?: and ([\d.]+))? min/g)) {
    const mins = [m[2], m[3]].filter(Boolean).map(Number);
    for (let i = 0; i < Number(m[1]); i += 1) out.push({ slug, minutes: mins[i % mins.length] });
  }
  return out;
}

function retireItem(row) {
  const cell = row['evidence and spend'];
  const n = subjectCount(cell);
  const emptyPlan = /empty plan/.test(cell);
  const risk = /(?<!no-)risk/.test(cell) ? 'yes' : 'no';
  const subs = SUBJECTS.slice(0, n);
  const files = {};
  for (const s of subs) files[s.spec] = "describe('S', () => {\n  it('adds two values', () => {});\n  it('adds three values', () => {});\n});\n";
  const root = track(retireRepo(files));
  assert.equal(startRetire(root).status, 0);
  const lines = emptyPlan
    ? []
    : subs.map((s, i) => {
        const id = `P-${i + 1}`;
        if (/harness/.test(cell) && i === 1) return planLine({ id, action: 'harness', harness: 'server/src/other/test-utils/h.ts', file: s.spec, origin: 'found', risk });
        if (/combine/.test(cell) && i === 0) return planLine({ id, action: 'combine G-1', file: s.spec, title: 'S adds two values', risk });
        return planLine({ id, file: s.spec, title: 'S adds two values', risk });
      });
  const doc = ['---', 'type: Retire', '---', '# Retire: cleanup-demo', '', '## Retirement scope', '', 'Target: `server/src/**`', '', '## Specifications', ...lines, '', '## Published plan', '- https://claude.ai/public/artifacts/fixture-plan', ''].join('\n');
  write(root, retireDocPath(), doc);
  const kept = /in `kept`/.test(cell) ? [{ id: codes(cell)[0], key: `${subs[0].spec} › S adds two values`, reason: codes(cell)[2] }] : [];
  if (/deleted/.test(cell)) {
    write(root, subs[0].spec, "describe('S', () => {\n  it('adds three values', () => {});\n});\n");
    commitAll(root);
  }
  const subjects = Object.fromEntries(
    subs.map((s, i) => [s.name, { fingerprint: 'a'.repeat(64), accepted: lines.length ? 1 : 0, refused: 0, testLines: { before: 10 * (i + 1), after: 7 * (i + 1) }, proof: { tree: 'b'.repeat(40), route: 'coverage', strykerRuns: 0 } }]),
  );
  const verdicts = Object.fromEntries(lines.map((_, i) => [`P-${i + 1}`, { verdict: 'no witness', subject: subs[i].name }]).filter(([id]) => !kept.some((k) => k.id === id)));
  return { root, evidence: { slug: 'cleanup-demo', subjects, verdicts, kept, testLines: { before: 10 * n, after: 7 * n } } };
}

function placeEvidence(root, evidence) {
  writeFileSync(retireEvidencePath(root), JSON.stringify(evidence, null, 2));
}

function facts(root) {
  return collectFacts({ cwd: root });
}

for (const row of specRows('retire-lane-llm-speedup', 'AC-22')) {
  test(`retire-lane-llm-speedup AC-22.${row.ex}: ${row['evidence and spend']} → ${row['expected: `retire`']}`, () => {
    if (row.ex === 'f') {
      const root = track(makeRepo());
      const s = wf(root, ['start', 'x', 'feature']);
      assert.equal(s.status, 0, s.stderr);
      write(root, s.json.artifacts.doc, '# Feature: x\n');
      const f = facts(root);
      assert.equal('retire' in f, false);
      assert.equal(typeof page.retireCostLine, 'function', 'summary-page.mjs exports retireCostLine');
      assert.ok(!page.visibleText(page.renderPage(f)).includes('Subjects read'), 'no cost line for a feature');
      return;
    }
    const { root, evidence } = retireItem(row);
    placeEvidence(root, evidence);
    for (const l of spentLines(row['evidence and spend'])) {
      const file = `server/reports/mutation/dedupe/${l.slug}/@spent.json`;
      const prev = read(root, file);
      const lines = prev ? JSON.parse(prev) : [];
      lines.push({ subject: 'server/src/demo/demo', command: 'prove', minutes: l.minutes });
      write(root, file, JSON.stringify(lines));
    }
    const f = facts(root);
    assert.equal(typeof f.retire, 'object');
    assert.equal(typeof page.retireCostLine, 'function', 'summary-page.mjs exports retireCostLine');
    const want = Object.fromEntries([...row['expected: `retire`'].matchAll(/`(\w+)` (-?[\d.]+)/g)].map((m) => [m[1], Number(m[2])]));
    for (const [k, v] of Object.entries(want)) {
      if (k === 'testLines') continue;
      assert.equal(f.retire[k], v, `${k} in ${JSON.stringify(f.retire)}`);
    }
    if (row.ex === 'e') {
      const [id, reason] = codes(row['expected: `retire`']).slice(1, 3);
      assert.deepEqual(f.retire.kept, [{ id, reason }]);
    }
    if (row.ex === 'g') {
      assert.deepEqual(f.retire.testLines, { before: 30, after: 21 });
    }
    const cell = row['expected: page line'];
    if (cell !== '—') {
      // `…` in the cell stands for the elided rest of the line: a leading one leaves a tail the line
      // ends with, a trailing one leaves a piece the line holds in the middle.
      const open = / …$/.test(codes(cell)[0]);
      const tail = codes(cell)[0].replace(/^… /, '').replace(/ …$/, '');
      const line = page.retireCostLine(f.retire);
      if (open) assert.ok(line.includes(` · ${tail} · `), `${line} holds ${tail}`);
      else assert.ok(line.endsWith(tail), `${line} ends with ${tail}`);
      if (!codes(cell)[0].startsWith('…')) assert.equal(line, codes(cell)[0]);
      assert.ok(page.visibleText(page.renderPage(f)).includes(line), 'the page shows the line');
    }
  });
}

// ------------------------------------------------------------------ AC-24
function sectionOf(text, title) {
  const lines = text.split('\n');
  const at = lines.findIndex((l) => /^#{1,6} /.test(l) && l.includes(title));
  assert.ok(at >= 0, `section ${title} exists`);
  const level = lines[at].match(/^#+/)[0].length;
  let end = lines.length;
  for (let i = at + 1; i < lines.length; i += 1) {
    const m = lines[i].match(/^(#+) /);
    if (m && m[1].length <= level) {
      end = i;
      break;
    }
  }
  return lines.slice(at, end).join('\n');
}

// Rows b and e read docs of the source project, not the plugin's: not run here (test/not-run.txt).
for (const row of specRows('retire-lane-llm-speedup', 'AC-24').filter((r) => r.ex !== 'b' && r.ex !== 'e')) {
  test(`retire-lane-llm-speedup AC-24.${row.ex}: ${row.file}`, () => {
    let text;
    if (row.ex === 'f') {
      const root = track(retireRepo({ 'docs/templates/retire.md': readFileSync(join(REPO, 'docs/templates/retire.md'), 'utf8') }));
      const s = startRetire(root, 'server/src/demo/**', 'cleanup-demo');
      assert.equal(s.status, 0, s.stderr);
      text = read(root, s.json.artifacts.doc);
      assert.ok(text, 'start seeds the doc');
    } else {
      const [file, section] = codes(row.file);
      text = readFileSync(join(REPO, file), 'utf8');
      if (section) text = sectionOf(text, section);
    }
    const contains = codes(row['expected: contains']);
    const lacks = row['expected: does not contain'] === '—' ? [] : codes(row['expected: does not contain']);
    assert.ok(contains.length >= 1);
    for (const c of contains) assert.ok(text.includes(c), `contains ${c}`);
    for (const c of lacks) assert.ok(!text.includes(c), `does not contain ${c}`);
  });
}

// ------------------------------------------------------------------ AC-23
// The inherited retire-lane rules (diff scope, only the plan, coverage, file with a test, clean
// witness, keys only, gate justification) hold on `prove`, `witness` and `check` of the new flow.
// Worlds come from the prove kit (fake jest / stryker, doc with plan lines, applied tree).
const tidy23 = [];
after(() => {
  for (const x of tidy23) cleanWorld(x);
});
const T23 = (k, title, lines, extra = {}) => ({ k, title, lines, ...extra });
const delete23 = (n, key, risk = false) => ({ id: `P-${n}`, key, action: 'delete', risk });
const combine23 = (n, key, risk = false) => ({ id: `P-${n}`, key, action: 'combine G-1', risk });
const out23 = (r) => `${r.stdout ?? ''}${r.stderr ?? ''}`;
const state23 = (root) => JSON.parse(read(root, '.claude/state/current.json'));
const world23 = (x) => {
  tidy23.push(x);
  return x;
};
const demoWorld23 = (over = {}) => ({
  kind: 'demo',
  tests: [T23('P1', 'adds two values', [1, 2]), T23('T3', 'adds three values', [1, 2, 3])],
  plan: [delete23(1, 'P1')],
  removed: ['P1'],
  ...over,
});
const restoredOf23 = (p) => {
  assert.ok(Array.isArray(p.json?.restored), `prove prints { restored }: ${out23(p.res)}`);
  return p.json.restored;
};

async function problems23(world, change) {
  needCommand();
  assert.equal(typeof retireMod.retireProblems, 'function', 'retire.mjs exports retireProblems');
  const x = world23(buildWorld(world));
  const p = await runProve(x);
  if (change) change(x);
  commitAll(x.root, 'ac23 tree');
  try {
    approvePlan(x.root);
  } catch {
    /* the row's own assertions tell what is missing */
  }
  const got = await retireMod.retireProblems(x.root, state23(x.root), retireMod.retireDeps);
  return { x, p, got };
}

function runnerResult23({ fail = false, timedOut = false, sigterm = false, text = '' } = {}) {
  const dead = timedOut || sigterm;
  return {
    ok: !fail && !dead,
    status: dead ? null : fail ? 1 : 0,
    code: dead ? null : fail ? 1 : 0,
    exitCode: dead ? null : fail ? 1 : 0,
    failed: fail || dead,
    timedOut,
    killed: dead,
    signal: sigterm ? 'SIGTERM' : null,
    stdout: text,
    stderr: text,
  };
}

// `witness <id> <patch>` with a fake runner; the patch is written outside the repo.
async function witness23(x, target, patchText, runTests) {
  needCommand();
  const patch = join(x.aux, 'witness.patch');
  writeFileSync(patch, patchText);
  const env = { CLAUDE_CODE_SESSION_ID: 's-1', CLAUDE_CODE_CHILD_SESSION: '', HEAVY_SLOT_DIR: mkdtempSync(join(tmpdir(), 'wt-ac23-slot-')), HEAVY_SLOT_ID: '', HEAVY_MEMINFO: ROOMY_MEMINFO };
  const saved = {};
  for (const k of [...Object.keys(env), 'NODE_TEST_CONTEXT']) saved[k] = process.env[k];
  delete process.env.NODE_TEST_CONTEXT;
  Object.assign(process.env, env);
  const cwd = process.cwd();
  process.chdir(x.root);
  try {
    const res = await retireMod.retireCommand(x.root, ['witness', target, patch], { ...retireMod.retireDeps, runTests });
    let json = null;
    try {
      json = JSON.parse(res.stdout);
    } catch {
      /* a refusal prints to stderr */
    }
    return { res, json };
  } finally {
    process.chdir(cwd);
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

const hunk23 = (n) => `@@ -${n - 1},3 +${n - 1},3 @@\n export const v${n - 1} = ${n - 1};\n-export const v${n} = ${n};\n+export const v${n} = ${n * 100};\n export const v${n + 1} = ${n + 1};\n`;
const patch23 = (p) => `diff --git a/${p} b/${p}\n--- a/${p}\n+++ b/${p}\n${hunk23(5)}`;
const optionsOf23 = (args) => args.find((a) => a && typeof a === 'object' && !Array.isArray(a) && ('pattern' in a || 'timeoutMs' in a));
const srcSnapshot23 = (root) => Object.fromEntries(listFiles(root, () => true, 'server/src').map((f) => [f, read(root, f)]));
const baseCopies23 = (root) => listFiles(root, (f) => f.includes('.retire-base.'));

// A run of every channel that could carry the secret: what the commands printed, the doc, the evidence.
function leaks23(x, secret, outputs) {
  const evidence = retireMod.retireEvidencePath(x.root);
  const docs = listFiles(x.root, (f) => f.startsWith('docs/') && f.endsWith('.md'), 'docs');
  return {
    outputs: outputs.some((o) => String(o).includes(secret)),
    evidence: existsSync(evidence) && readFileSync(evidence, 'utf8').includes(secret),
    doc: docs.some((f) => read(x.root, f).includes(secret)),
  };
}

// The real jest / stryker of the world, behind a wrapper that prints the secret like a failing assertion diff.
function leakWrap23(x, failTree) {
  const wrap = (orig, fail) => `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
const secret = process.env.AC23_SECRET;
const base = args.some((a) => a.includes('.retire-base.'));
fs.appendFileSync(process.env.AC23_MARKER, 'ran\\n');
process.stdout.write('- Expected  - 1\\n+ Received  + 1\\n' + secret + '\\n');
process.stderr.write('expect(received).toBe(expected)\\n  ' + secret + '\\n');
if (${fail ? 'true' : 'false'} && !base) process.exit(1);
require('./${orig}');
`;
  const jest = join(x.root, 'server/node_modules/jest/bin');
  const bin = join(x.root, 'server/node_modules/.bin');
  writeFileSync(join(jest, 'jest-orig.js'), readFileSync(join(jest, 'jest.js'), 'utf8'));
  writeFileSync(join(jest, 'jest.js'), wrap('jest-orig.js', failTree));
  writeFileSync(join(bin, 'stryker-orig'), readFileSync(join(bin, 'stryker'), 'utf8'));
  writeFileSync(join(bin, 'stryker'), wrap('stryker-orig', false));
}

async function proveLeaking23(world, secret, failTree) {
  needCommand();
  const x = world23(buildWorld(world));
  leakWrap23(x, failTree);
  const marker = join(x.aux, 'leak.marker');
  process.env.AC23_SECRET = secret;
  process.env.AC23_MARKER = marker;
  try {
    const p = await runProve(x);
    return { x, p, ran: existsSync(marker) };
  } finally {
    delete process.env.AC23_SECRET;
    delete process.env.AC23_MARKER;
  }
}

const BILLING_TESTS23 = (line) => [T23('P1', 'archives a record', [3, 4, 5, line]), T23('T2', 'saves a record', [3, 4, 5]), T23('T3', 'lists records', [3, 4, 5])];

// weakened (gate-diff) over a proved world: the base snapshot is the committed base tree.
function weakened23(x, spec) {
  const applied = read(x.root, spec);
  git(x.root, ['checkout', '--', spec]);
  const snap = gd.snapshotTree(x.root);
  write(x.root, spec, applied);
  const state = state23(x.root);
  state.stage = 'validation';
  state.testLock = { files: [spec], snapshot: snap };
  state.gate = { round: 1, snapshots: [gd.snapshotTree(x.root)] };
  write(x.root, '.claude/state/current.json', `${JSON.stringify(state, null, 2)}\n`);
  const r = spawnSync('node', [join(x.root, '.claude/hooks/gate-diff.mjs'), 'weakened'], { cwd: x.root, encoding: 'utf8', env: { ...childEnv(), CLAUDE_CODE_SESSION_ID: 's-1' } });
  try {
    return JSON.parse(r.stdout);
  } catch {
    return assert.fail(`gate-diff printed no JSON (exit ${r.status}): ${r.stderr}`);
  }
}

// Row k checks the source project's .gitignore, not the plugin: not run here (test/not-run.txt).
for (const row of specRows('retire-lane-llm-speedup', 'AC-23').filter((r) => r.ex !== 'k')) {
  const sit = row['situation in the new flow'];
  test(`retire-lane-llm-speedup AC-23.${row.ex}: (${row.rule}) ${sit} → ${row.expected}`, async () => {
    const wanted = codes(row.expected);
    if (row.ex === 'a') {
      const touched = codes(sit)[0];
      const { got } = await problems23(demoWorld23(), (x) => write(x.root, touched, `${read(x.root, touched)}// touched\n`));
      assert.ok(got.includes(wanted[1]), `${wanted[1]} in ${JSON.stringify(got)}`);
      return;
    }
    if (row.ex === 'b') {
      const [file, name] = wanted[1].replace(/^[^:]+: /, '').split(' › ');
      const title = name.replace(/^DemoService /, '');
      const world = demoWorld23({ tests: [T23('P1', 'adds two values', [1, 2]), T23('X', title, [1]), T23('T3', 'adds three values', [1, 2, 3])], removed: ['P1', 'X'] });
      const { x, got } = await problems23(world);
      assert.equal(x.mainSpec, file, 'the fixture file is the one of the row');
      assert.ok(got.includes(wanted[1]), `${wanted[1]} in ${JSON.stringify(got)}`);
      return;
    }
    if (row.ex === 'c') {
      needCommand();
      const line = Number(codes(sit)[1].split(':')[1]);
      const x = world23(buildWorld({ kind: 'billing', tests: BILLING_TESTS23(line), plan: [delete23(1, 'P1', true)], removed: ['P1'], killsBase: { m1: ['P1', 'T2', 'T3'] }, mutLine: 4 }));
      const p = await runProve(x);
      const back = restoredOf23(p).find((e) => e.id === wanted[0]);
      assert.ok(back, `${wanted[0]} goes back: ${out23(p.res)}`);
      assert.ok(String(back.reason).includes(wanted[1]), `${back.reason} has ${wanted[1]}`);
      return;
    }
    if (row.ex === 'd') {
      needCommand();
      // A test of another file of the subject keeps lines 1-2 covered: nothing is lost (coverage), so
      // only the emptied file can bring a test back, not an `unowned loss` of both (AC-15.f).
      const x = world23(buildWorld({ kind: 'demo', tests: [T23('P1', 'adds two values', [1, 2]), T23('P2', 'adds four values', [1, 2]), T23('E1', 'extends values', [1, 2], { file: 'extra' })], plan: [delete23(1, 'P1'), delete23(2, 'P2')], removed: ['P1', 'P2'] }));
      const p = await runProve(x);
      assert.equal(p.res.code, 0, out23(p.res));
      assert.equal(restoredOf23(p).length, 1, 'one goes back');
      assert.equal((read(x.root, x.mainSpec).match(/\bit\(/g) ?? []).length, Number(String(row.expected).match(/(\d+) test/)[1]), 'the file keeps one test');
      return;
    }
    if (row.ex === 'e') {
      needCommand();
      const id = codes(sit)[1];
      const x = world23(buildWorld({ kind: 'demo', tests: [T23('P1', `${id} adds two values`, [1, 2]), T23('T3', 'adds three values', [1, 2, 3])], plan: [delete23(1, 'P1')], removed: ['P1'] }));
      const p = await runProve(x);
      const back = restoredOf23(p).find((e) => e.id === wanted[0]);
      assert.ok(back, `${wanted[0]} goes back: ${out23(p.res)}`);
      assert.ok(String(back.reason).includes(wanted[1]), `${back.reason} has ${wanted[1]}`);
      return;
    }
    if (row.ex === 'f') {
      for (const variant of ['refused', 'fails', 'sigterm']) {
        needCommand();
        const x = world23(buildWorld(demoWorld23()));
        const p = await runProve(x);
        assert.equal(p.res.code, 0, out23(p.res));
        const before = srcSnapshot23(x.root);
        let applied = false;
        const runTests = async (...a) => {
          applied = applied || JSON.stringify(srcSnapshot23(x.root)) !== JSON.stringify(before);
          const retiredRun = optionsOf23(a)?.pattern !== undefined && optionsOf23(a)?.pattern !== null;
          if (variant === 'sigterm') return runnerResult23({ sigterm: true });
          return runnerResult23({ fail: variant === 'fails' || retiredRun });
        };
        const target = variant === 'refused' ? 'server/src/other/other.ts' : x.srcFile;
        const r = await witness23(x, 'P-1', patch23(target), runTests);
        assert.equal(typeof r.res.code, 'number', `${variant}: the command returns`);
        if (variant === 'refused') assert.equal(r.res.code, 1, out23(r.res));
        else assert.ok(applied, `${variant}: the patch was applied while the runner ran`);
        assert.match(row.expected, /byte for byte/);
        assert.deepEqual(srcSnapshot23(x.root), before, `${variant}: src/ byte for byte equal`);
        assert.match(row.expected, /no base copy/);
        assert.deepEqual(baseCopies23(x.root), [], `${variant}: no base copy is left`);
      }
      return;
    }
    if (row.ex === 'g') {
      needCommand();
      const secret = codes(sit)[0];
      const body = ` const data = '${secret}'; `;
      const outputs = [];
      // plan runs in `specs` (before the plan question): an item of its own, still in `specs`, whose doc
      // has no line yet; the picker's lines come from a file with the fingerprint `subjects` printed.
      const planRoot = track(retireRepo({ [DEMO_SPEC]: `describe('DemoService', () => {\n  it('adds two values', () => {${body}});\n  it('adds three values', () => {});\n});\n` }));
      assert.ok(read(planRoot, DEMO_SPEC).includes(secret), 'guard: the body of the test carries the secret (plan)');
      assert.equal(startRetire(planRoot).status, 0);
      write(planRoot, retireDocPath(), retireDoc({ plan: [], scope: false }));
      const pickerDir = track(mkdtempSync(join(tmpdir(), 'wt-ac23-picker-')));
      const cwd = process.cwd();
      process.chdir(planRoot);
      try {
        const listed = await retireMod.retireCommand(planRoot, ['subjects'], retireMod.retireDeps);
        outputs.push(out23(listed));
        assert.equal(listed.code, 0, `subjects: ${out23(listed)}`);
        const demo = JSON.parse(listed.stdout).subjects.find((s) => (s.tests ?? []).includes(DEMO_SPEC));
        assert.ok(demo, `the demo subject is listed: ${listed.stdout}`);
        const linesFile = join(pickerDir, 'picker.md');
        // the picker's form (AC-4, AC-5.a): no id, no origin, no risk — `plan` adds them
        writeFileSync(linesFile, `fingerprint: ${demo.fingerprint}\n- delete · \`${DEMO_SPEC}\` › \`DemoService adds two values\` · duplicate · covered by \`${DEMO_SPEC}\` › \`DemoService adds three values\`\n`);
        const pl = await retireMod.retireCommand(planRoot, ['plan', demo.subject, linesFile], retireMod.retireDeps);
        outputs.push(out23(pl));
        assert.equal(pl.code, 0, `plan: ${out23(pl)}`);
      } finally {
        process.chdir(cwd);
      }
      assert.ok(read(planRoot, retireDocPath()).includes('**P-1**'), 'guard: plan wrote the line into the doc');
      // prove and witness run in `tests`: the kit's world, whose base tree carries the secret in P1's body.
      const x = world23(buildWorld(demoWorld23({ tests: [T23('P1', 'adds two values', [1, 2], { body }), T23('T3', 'adds three values', [1, 2, 3])] })));
      assert.ok(git(x.root, ['show', `HEAD:${x.mainSpec}`]).includes(secret), 'guard: the body of the test carries the secret (base tree)');
      const p = await runProve(x);
      outputs.push(out23(p.res));
      const w = await witness23(x, 'P-1', patch23(x.srcFile), async (...a) => runnerResult23({ fail: optionsOf23(a)?.pattern != null, text: `Received: ${secret}\n` }));
      outputs.push(out23(w.res));
      assert.deepEqual(leaks23(x, secret, outputs), { outputs: false, evidence: false, doc: false });
      assert.deepEqual(leaks23({ root: planRoot }, secret, outputs), { outputs: false, evidence: false, doc: false }, 'plan item');
      return;
    }
    if (row.ex === 'h' || row.ex === 'i') {
      needCommand();
      const fused = row.ex === 'i';
      const world = fused
        ? { kind: 'demo', tests: [T23('P1', 'AC-1 a', [1, 2]), T23('P2', 'AC-1 b', [3, 4]), T23('T3', 'adds three values', [1, 2, 3, 4])], plan: [combine23(1, 'P1'), combine23(2, 'P2')], removed: ['P1', 'P2'], fuse: T23('W', 'AC-1 W', [1, 2, 3, 4]) }
        : demoWorld23();
      const x = world23(buildWorld(world));
      const p = await runProve(x);
      assert.equal(p.res.code, 0, out23(p.res));
      assert.deepEqual(restoredOf23(p), [], 'the proved lines stay retired');
      const out = weakened23(x, x.mainSpec);
      assert.ok(out.justified.some((h) => h.justification === wanted[0]), `${wanted[0]} in ${JSON.stringify(out)}`);
      assert.deepEqual(out.unjustified.filter((h) => h.kind === 'test-removed'), [], 'no unjustified removal');
      return;
    }
    if (row.ex === 'j') {
      const secret = codes(sit)[0];
      const outputs = [];
      const jestRun = await proveLeaking23(demoWorld23({ tests: [T23('P1', 'adds two values', [1, 2]), T23('T3', 'adds three values', [1, 2, 3], { body: ` const data = '${secret}'; ` })] }), secret, true);
      assert.ok(jestRun.ran, 'guard: the wrapped runner ran');
      outputs.push(out23(jestRun.p.res));
      const back = restoredOf23(jestRun.p).find((e) => e.id === wanted[0]);
      assert.ok(back, `${wanted[0]} goes back: ${out23(jestRun.p.res)}`);
      assert.ok(String(back.reason).includes(wanted[1]), `${back.reason} has ${wanted[1]}`);
      const strykerRun = await proveLeaking23({ kind: 'billing', tests: BILLING_TESTS23(9), plan: [delete23(1, 'P1', true)], removed: ['P1'], killsBase: { m1: ['P1', 'T2', 'T3'] }, mutLine: 4, stryker: [{ exit: 1 }] }, secret, false);
      assert.ok(strykerRun.ran, 'guard: a wrapped runner ran on the Stryker route');
      outputs.push(out23(strykerRun.p.res));
      const clean = world23(buildWorld(demoWorld23()));
      const proved = await runProve(clean);
      assert.equal(proved.res.code, 0, out23(proved.res));
      outputs.push(out23(proved.res));
      const w = await witness23(clean, 'P-1', patch23(clean.srcFile), async () => runnerResult23({ timedOut: true, text: `Received: ${secret}\n` }));
      outputs.push(out23(w.res));
      const gone = String(w.json?.restored ?? '');
      assert.ok(gone.includes(wanted[2]), `witness restores with ${wanted[2]}: ${out23(w.res)}`);
      for (const [name, x] of [['jest', jestRun.x], ['stryker', strykerRun.x], ['witness', clean]]) {
        assert.deepEqual(leaks23(x, secret, outputs), { outputs: false, evidence: false, doc: false }, name);
      }
      return;
    }
    assert.fail(`no runner for row ${row.ex}`);
  });
}

// ------------------------------------------------------------------ retire-picker-titulo-completo AC-7
// The template and the seeded doc of a /retire carry no P-n line; the first `plan` writes P-1.
// Setup the prose cannot give is keyed by the row's `ex`; every expected value comes from a cell.

function templateSpecs() {
  const lines = readFileSync(join(REPO, 'docs/templates/retire.md'), 'utf8').split('\n');
  const start = lines.indexOf('## Specifications');
  assert.ok(start >= 0, 'the template has ## Specifications');
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((l) => /^## /.test(l));
  return (end === -1 ? rest : rest.slice(0, end)).map((l) => l.trim());
}

function planOnSeeded(root, lines) {
  const listed = runRetire(root, ['subjects']);
  assert.equal(listed.status, 0, listed.text);
  const subject = JSON.parse(listed.text.slice(listed.text.indexOf('{'))).subjects.find((s) => s.subject === 'server/src/demo/demo');
  assert.ok(subject, `subject server/src/demo/demo listed: ${listed.text}`);
  const dir = track(mkdtempSync(join(tmpdir(), 'retire-title-')));
  const file = join(dir, 'picker.txt');
  writeFileSync(file, [`fingerprint: ${subject.fingerprint}`, ...lines].join('\n') + '\n');
  const got = runRetire(root, ['plan', subject.subject, file]);
  assert.equal(got.status, 0, got.text);
  return JSON.parse(got.text.slice(got.text.indexOf('{')));
}

for (const row of specRows('retire-picker-titulo-completo', 'AC-7')) {
  test(`retire-picker-titulo-completo AC-7.${row.ex}: ${row['what is read']} → ${row.expected}`, () => {
    const want = codes(row.expected);
    if (row.ex === 'a') {
      for (const l of templateSpecs()) assert.ok(!l.startsWith(want[0]), `no line starts with ${want[0]}: ${l}`);
      return;
    }
    if (row.ex === 'b' || row.ex === 'c') {
      const kept = templateSpecs().filter((l) => l !== '');
      const joined = kept.join('\n');
      assert.ok(kept.length > 0 && kept[0].startsWith('<!--') && kept.at(-1).endsWith('-->'), `one HTML comment: ${joined}`);
      assert.equal((joined.match(/<!--/g) ?? []).length, 1, 'a single comment');
      if (row.ex === 'b') for (const f of want) assert.ok(joined.includes(f), `the comment has ${f}`);
      else assert.ok(!/G-\d/.test(joined), 'no G-<digit> in the comment');
      return;
    }
    // The seeded doc is the real template's (a tree without it gets a bare skeleton).
    const root = track(retireRepo({ 'docs/templates/retire.md': readFileSync(join(REPO, 'docs/templates/retire.md'), 'utf8') }));
    assert.equal(startRetire(root).status, 0);
    if (row.ex === 'd') {
      assert.deepEqual(retireMod.planOf(read(root, retireDocPath())), { entries: [], problems: [], empty: true });
      return;
    }
    if (row.ex === 'e') {
      const r = wf(root, ['plan-question']);
      assert.match(row.expected, /exit 1/);
      assert.equal(r.status, 1, `${r.stdout}${r.stderr}`);
      assert.ok(`${r.stdout}${r.stderr}`.includes(want[0]), `${r.stdout}${r.stderr}`);
      return;
    }
    const spec = 'server/src/demo/demo.service.spec.ts';
    const k = (t) => `\`${spec}\` › \`${t}\``;
    const TWO = 'DemoService adds two values';
    const THREE = 'DemoService adds three values';
    const lines =
      row.ex === 'f'
        ? [`- delete · ${k(TWO)} · duplicate · covered by ${k(THREE)}`]
        : [`- combine G-1 · ${k(TWO)} · same branch, other data · covered by G-1`, `- combine G-1 · ${k(THREE)} · same branch, other data · covered by G-1`];
    const out = planOnSeeded(root, lines);
    const ids = JSON.parse(String(row.expected).match(/added: (\[[^\]]*\])/)[1]);
    assert.deepEqual(out.added, ids);
    const doc = read(root, retireDocPath());
    if (row.ex === 'f') assert.deepEqual(retireMod.parsePlan(doc).problems, []);
    else {
      const group = want.at(-1);
      for (const id of ids) assert.ok(doc.split('\n').some((l) => l.startsWith(`- **${id}** — ${group} `)), `${id} is a "${group}" line:\n${doc}`);
    }
  });
}

// ------------------------------------------------------------------ retire-restore-completo AC-7 / AC-11
// The common fixture of the item: a base spec of five tests T U V X Y, a retire plan over them, an
// evidence `kept`, and the old/new texts the row describes. Everything is derived from the row cells.
const RRC_TITLES = { T: 'adds two values', U: 'adds three values', V: 'adds four values', X: 'adds five values', Y: 'adds six values' };
const RRC_ORDER = ['T', 'U', 'V', 'X', 'Y'];
const rrcBlock = (k) => (k === 'V' ? `  it('${RRC_TITLES.V}', () => {\n    extra();\n  });\n` : `  it('${RRC_TITLES[k]}', () => {});\n`);
const rrcTable = (members) => `  it.each([\n${members.map((k) => `    '${RRC_TITLES[k]}',\n`).join('')}  ])('%s', (t) => {\n    expect(t).toBeTruthy();\n  });\n`;
const rrcSpec = (parts) => `import { extra } from './extra';\n\ndescribe('DemoService', () => {\n${parts.join('\n')}});\n`;
const rrcLetters = (s) => String(s).match(/\b[A-Z]\b/g) ?? [];

function rrcPlan(cell) {
  const groups = {};
  const lines = [];
  for (const m of String(cell).matchAll(/([A-Z](?: and [A-Z])*) `combine (G-\d+)` \(([^)]*)\)/g)) {
    const ids = m[3].match(/P-\d+/g);
    const ks = rrcLetters(m[1]);
    groups[m[2]] = ks;
    ks.forEach((k, i) => lines.push(planLine({ id: ids[i], action: `combine ${m[2]}`, title: `DemoService ${RRC_TITLES[k]}` })));
  }
  for (const m of String(cell).matchAll(/([A-Z]) `delete` (P-\d+)/g)) lines.push(planLine({ id: m[2], title: `DemoService ${RRC_TITLES[m[1]]}` }));
  return { groups, lines };
}

// "without T and U, with the table of G-1" / "without T, U, X and Y; tables of G-1 and G-2" / "same as the base" / "base without U".
function rrcText(cell, groups) {
  const text = String(cell);
  if (/no argument/.test(text)) return undefined;
  if (/null|deleted/.test(text)) return null;
  const seg = text.match(/without ([^;]*?)(?:,\s*with|;|$)/)?.[1] ?? '';
  const gone = new Set(/^same/.test(text) ? [] : rrcLetters(seg));
  const tables = text.match(/tables? of ((?:G-\d+(?: and )?)+)/)?.[1].match(/G-\d+/g) ?? [];
  const parts = [];
  const placed = new Set();
  for (const k of RRC_ORDER) {
    const g = tables.find((id) => groups[id]?.includes(k));
    if (g && !placed.has(g)) {
      placed.add(g);
      parts.push(rrcTable(groups[g]));
    }
    if (!gone.has(k) && (!g || /^base/.test(text))) parts.push(rrcBlock(k));
  }
  return rrcSpec(parts);
}

function rrcWorld(row, oldCell, newCell) {
  const { groups, lines } = rrcPlan(row.plan);
  const base = rrcSpec(RRC_ORDER.map(rrcBlock));
  const root = track(retireRepo({ [DEMO_SPEC]: base }));
  walkRetireTo(root, 'tests', { plan: lines });
  const kept = (String(row['`kept`']).match(/P-\d+/g) ?? []).map((id) => ({ id, key: `${DEMO_SPEC} › ${id}`, reason: 'gate' }));
  mkdirSync(dirname(retireEvidencePath(root)), { recursive: true });
  writeFileSync(retireEvidencePath(root), JSON.stringify({ slug: 'cleanup-demo', subjects: {}, verdicts: {}, kept }, null, 2));
  return { root, base, groups, oldText: rrcText(oldCell, groups), newText: rrcText(newCell, groups) };
}

for (const row of specRows('retire-restore-completo', 'AC-7')) {
  test(`retire-restore-completo AC-7.${row.ex}: ${row.plan} · ${row.change} → ${row.expected}`, () => {
    const w = rrcWorld(row, row['old text (previous round)'], row['new text']);
    const state = JSON.parse(read(w.root, '.claude/state/current.json'));
    const oldLines = w.oldText.split('\n');
    const change = String(row.change);
    const table = change.match(/the (G-\d+) table/)?.[1];
    const letter = change.match(/line of ([A-Z])\b/)?.[1];
    let line;
    if (table) {
      const first = w.groups[table][0];
      const eachAt = oldLines.findIndex((l, i) => l.includes('it.each(') && oldLines[i + 1]?.includes(RRC_TITLES[first]));
      line = /assertion/.test(change) ? oldLines.findIndex((l, i) => i > eachAt && l.includes('expect(')) + 1 : eachAt + 1;
    } else {
      line = oldLines.findIndex((l) => l.includes(`it('${RRC_TITLES[letter]}'`)) + 1;
    }
    assert.ok(line > 0, `the fixture finds the line of "${change}" in the old text`);
    const hit = { path: DEMO_SPEC, kind: /assertion/.test(change) ? 'assertion-removed' : 'test-removed', line, text: oldLines[line - 1].trim() };
    let got;
    try {
      const justify = retireMod.retireJustifier(w.root, state);
      got = w.newText === undefined ? justify(hit, w.oldText) : justify(hit, w.oldText, w.newText);
    } catch (e) {
      assert.fail(`retireJustifier threw: ${e?.message}`);
    }
    const want = codes(row.expected)[0] ?? null;
    assert.equal(got || null, want, `${JSON.stringify(got)} for ${row.expected}`);
  });
}

for (const row of specRows('retire-restore-completo', 'AC-11')) {
  test(`retire-restore-completo AC-11.${row.ex}: ${row.plan} · ${row['new round']} · kept ${row['`kept`']} → ${row.expected}`, () => {
    const w = rrcWorld(row, row['previous round'], row['new round']);
    const state = JSON.parse(read(w.root, '.claude/state/current.json'));
    const lock = gd.snapshotTree(w.root);
    write(w.root, DEMO_SPEC, w.oldText);
    const before = gd.snapshotTree(w.root);
    if (w.newText === null) rmSync(join(w.root, DEMO_SPEC));
    else write(w.root, DEMO_SPEC, w.newText);
    const after = gd.snapshotTree(w.root);
    state.stage = 'validation';
    state.testLock = { files: [DEMO_SPEC], snapshot: lock };
    state.gate = { round: 2, snapshots: [before, after] };
    write(w.root, '.claude/state/current.json', `${JSON.stringify(state, null, 2)}\n`);
    const r = spawnSync('node', [join(w.root, '.claude/hooks/gate-diff.mjs'), 'weakened'], { cwd: w.root, encoding: 'utf8', env: { ...childEnv(), CLAUDE_CODE_SESSION_ID: 's-1' } });
    let out;
    try {
      out = JSON.parse(r.stdout);
    } catch {
      return assert.fail(`gate-diff printed no JSON (exit ${r.status}): ${r.stderr}`);
    }
    const wantExit = Number(String(row.expected).match(/exit (\d)/)[1]);
    assert.equal(r.status, wantExit, `exit in ${JSON.stringify(out)}`);
    const merged = codes(row.expected)[0];
    if (merged) {
      assert.ok(out.justified.some((h) => h.justification === merged), `${merged} in ${JSON.stringify(out.justified)}`);
      assert.deepEqual(out.unjustified.filter((h) => h.kind === 'test-removed'), [], 'no unjustified removal');
    } else {
      assert.ok(out.unjustified.length > 0, `an unjustified removal in ${JSON.stringify(out)}`);
      assert.ok(!out.justified.some((h) => String(h.justification).startsWith('merge undone')), 'no merge-undone justification');
    }
  });
}
