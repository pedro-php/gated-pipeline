// Feature retire-lane — `verify` (AC-13), the coverage loss (AC-14), the group/harness
// proof (AC-15), the witness (AC-16), `restore` (AC-17) and the rules R-3, R-4, R-5, R-7, R-10
// over `.claude/hooks/retire.mjs`.
// Every AC with an example table is a runner over the approved rows (spec-rows/retire-lane.json);
// setup the prose cannot give is keyed by the row's `ex`, every expected value comes from the
// row's cells. The CLI is driven in kit repos with the fake Stryker (retire-lane-kit.mjs).
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/retire-lane-verify.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import * as retire from './retire.mjs';
import { commitAll, git, write, wf, read } from './test-kit.mjs';
import { openRound } from './test-kit.mjs';
import { DEMO_SPEC, DEMO_SRC, measureEnv, measureRepo, planLine, walkRetireTo } from './retire-lane-kit.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');

const byBytes = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const frags = (cell) => [...String(cell).matchAll(/`([^`]+)`/g)].map((m) => m[1]);
const isEmpty = (cell) => /^(\[\]|none)/.test(String(cell).trim());

function run(root, args, env = {}) {
  const e = { ...process.env, CLAUDE_CODE_SESSION_ID: 's-1', ...env };
  delete e.NODE_TEST_CONTEXT;
  return spawnSync('node', [join(root, '.claude/hooks/retire.mjs'), ...args], { cwd: root, encoding: 'utf8', env: e, timeout: 120000 });
}
const outputOf = (r) => `${r.stdout ?? ''}${r.stderr ?? ''}`;

function findFile(dir, name) {
  if (!existsSync(dir)) return null;
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (f === name) return p;
    if (statSync(p).isDirectory() && f !== 'node_modules') {
      const hit = findFile(p, name);
      if (hit) return hit;
    }
  }
  return null;
}
const evidenceOf = (root) => {
  const f = findFile(join(root, '.claude/state'), 'retire-evidence.json');
  return f ? JSON.parse(readFileSync(f, 'utf8')) : null;
};
const roundOf = (root) => wf(root, ['get']).json?.gate?.round ?? 0;

function treeHash(root, rel) {
  const h = createHash('sha256');
  const walk = (d) => {
    if (!existsSync(join(root, d))) return;
    for (const f of readdirSync(join(root, d)).sort()) {
      const p = `${d}/${f}`;
      if (statSync(join(root, p)).isDirectory()) walk(p);
      else h.update(`${p}\0${readFileSync(join(root, p))}\0`);
    }
  };
  walk(rel);
  return h.digest('hex');
}

// ------------------------------------------------------------------ spec builder
const specOf = (items, { describeName = 'DemoService', body = '{}' } = {}) => `describe('${describeName}', () => {\n${items.join('')}});\n`;
const itLine = (title, body = '{}') => `  it('${title}', () => ${body});\n`;

// ------------------------------------------------------------------ AC-14
function parseLines(cell) {
  const out = {};
  const text = String(cell);
  if (/^(no line|none)/.test(text)) return out;
  for (const part of text.split(' · ')) {
    const m = part.match(/`([^`]+)`\s*(.*)$/);
    if (!m || /absent/.test(m[2])) continue;
    const lines = [];
    for (const r of m[2].split(',')) {
      const [a, b] = r.trim().split('–').map(Number);
      for (let n = a; n <= (b ?? a); n++) lines.push(n);
    }
    out[m[1]] = lines;
  }
  return out;
}
for (const row of specRows('retire-lane', 'AC-14')) {
  test(`AC-14.${row.ex}: coverageLoss ${String(row['expected: lost']).slice(0, 50)}`, () => {
    const loss = retire.coverageLoss(parseLines(row['before: covered lines']), parseLines(row['after: covered lines']));
    const cell = String(row['expected: lost']);
    assert.deepEqual(loss, isEmpty(cell) ? [] : frags(cell));
    // the restored column needs verify's coverage input: see the report (Interface gap)
    assert.ok(Array.isArray(loss));
  });
}

// ------------------------------------------------------------------ AC-16
const SRC20 = Array.from({ length: 20 }, (_, i) => `export const v${i + 1} = ${i + 1};`).join('\n') + '\n';
const hunk = (n, bad = false) => `@@ -${n - 1},3 +${n - 1},3 @@\n export const v${n - 1} = ${n - 1};\n-export const v${n} = ${bad ? 999 : n};\n+export const v${n} = ${n * 100};\n export const v${n + 1} = ${n + 1};\n`;
const headerFor = (p) => `diff --git a/${p} b/${p}\n--- a/${p}\n+++ b/${p}\n`;
const goodPatch = (p = DEMO_SRC) => headerFor(p) + hunk(5);

function witnessRepo() {
  const root = measureRepo({ [DEMO_SRC]: SRC20, 'server/src/other/other.ts': SRC20 });
  walkRetireTo(root, 'tests');
  return root;
}

// ------------------------------------------------------------------ AC-17
const T17 = ['two', 'three', 'four'];
const t17 = (i) => `  it('adds ${T17[i]} values', () => { expect(${i + 1}).toBe(${i + 1}); });\n`;
const W17 = `  it.each([[1], [2]])('adds W %i', () => {});\n`;
const spec17 = (present, { edited = null, w = false, imp = false } = {}) =>
  `${imp ? "import { h } from './test-utils/demo-harness';\n" : ''}describe('DemoService', () => {\n${[0, 1, 2].filter((i) => present.includes(i)).map((i) => (edited === i ? `  it('adds ${T17[i]} values', () => { expect(${i + 1}).toBe(99); });\n` : t17(i))).join('')}${w ? W17 : ''}});\n`;
const title17 = (i) => `DemoService adds ${T17[i]} values`;
const plan17 = (lines) => lines.map(([id, i, action]) => planLine({ id, action: action ?? 'delete', title: title17(i) }));
const HARNESS = 'server/src/demo/test-utils/demo-harness.ts';
const argsOf = (cell) => {
  const inner = frags(cell)[0];
  return [...inner.matchAll(/"([^"]*)"|(\S+)/g)].map((m) => m[1] ?? m[2]);
};

function restoreSetup(ex) {
  const base = spec17([0, 1, 2]);
  const all = [['P-1', 0], ['P-2', 1], ['P-3', 2]];
  const setups = {
    a: { plan: plan17(all), tree: spec17([2]) },
    b: { plan: plan17(all), tree: spec17([2]) },
    c: { plan: plan17(all), tree: spec17([2]), seed: [['P-3', 2]] },
    d: { plan: plan17([['P-1', 0, 'combine G-1'], ['P-2', 1, 'combine G-1'], ['P-3', 2]]), tree: spec17([2], { w: true }) },
    e: { plan: plan17(all), tree: spec17([0, 2]), validation: true },
    f: { plan: plan17(all), tree: spec17([0, 2]) },
    g: { plan: plan17(all), tree: spec17([0, 2]) },
    h: { plan: plan17([['P-1', 0], ['P-2', 1, 'combine G-1'], ['P-3', 2, 'combine G-1']]), tree: spec17([0, 1], { w: true }), seed: [['P-2', 1]] },
    i: { plan: [planLine({ id: 'P-4', action: 'harness', harness: HARNESS, file: DEMO_SPEC })], tree: spec17([0, 1, 2], { imp: true }), harness: true },
    j: { plan: plan17(all), tree: base },
    k: { plan: plan17(all), tree: spec17([0, 1, 2], { edited: 1 }) },
  };
  return { base, ...setups[ex] };
}

for (const row of specRows('retire-lane', 'AC-17')) {
  test(`AC-17.${row.ex}: ${String(row['situation']).slice(0, 60)}`, () => {
    const s = restoreSetup(row.ex);
    const root = measureRepo({ [DEMO_SPEC]: s.base });
    walkRetireTo(root, s.validation ? 'validation' : 'tests', { plan: s.plan });
    if (s.validation) assert.equal(openRound((a) => wf(root, a)).status, 0);
    write(root, DEMO_SPEC, s.tree);
    if (s.harness) write(root, HARNESS, 'export const h = 1;\n');
    if (s.seed) {
      // the new flow's evidence (with its `subjects`) is already there: only `kept` is seeded
      const evPath = retire.retireEvidencePath(root);
      const ev = existsSync(evPath) ? JSON.parse(readFileSync(evPath, 'utf8')) : {};
      write(root, evPath.replace(`${root}/`, ''), JSON.stringify({ slug: 'cleanup-demo', verdicts: {}, testLines: {}, ...ev, kept: s.seed.map(([id, i]) => ({ id, key: `${DEMO_SPEC} › ${title17(i)}`, reason: 'gate' })) }));
    }
    const specBefore = read(root, DEMO_SPEC);
    const roundBefore = roundOf(root);
    const r = run(root, argsOf(row['command']), measureEnv(root));
    const evid = String(row['expected: evidence']);
    const exit1 = /^exit 1/.test(evid);
    const keptIds = (evidenceOf(root)?.kept ?? []).map((k) => k.id);
    if (exit1) {
      assert.equal(r.status, 1, outputOf(r));
      assert.ok(outputOf(r).includes(frags(evid)[0]), `output has ${frags(evid)[0]}`);
      assert.equal(read(root, DEMO_SPEC), specBefore, 'files unchanged');
    } else {
      assert.equal(r.status, 0, outputOf(r));
      const expectSpec = {
        a: spec17([1, 2]), c: s.tree, d: s.base, e: s.base, h: s.base, i: s.base, j: s.base, k: s.base,
      }[row.ex];
      assert.equal(read(root, DEMO_SPEC), expectSpec);
      const wantKept = { a: ['P-2'], c: ['P-3'], d: ['P-1', 'P-2'], e: ['P-2'], h: ['P-2', 'P-3'], i: ['P-4'], j: ['P-2'], k: ['P-2'] }[row.ex];
      assert.deepEqual(keptIds.slice().sort(byBytes), wantKept, 'one kept entry per candidate, no repeats');
      const reasonCell = argsOf(row['command'])[3];
      for (const k of evidenceOf(root).kept) {
        assert.deepEqual(Object.keys(k).sort(), ['id', 'key', 'reason']);
        assert.ok(k.reason.startsWith(reasonCell.split(':')[0]), `reason ${k.reason}`);
      }
      if (row.ex === 'a') assert.equal(evidenceOf(root).kept[0].reason, reasonCell);
      if (row.ex === 'i') assert.equal(existsSync(join(root, HARNESS)), false, 'new harness deleted');
    }
    const filesCell = String(row['expected: files']);
    if (/^unchanged/.test(filesCell)) assert.equal(read(root, DEMO_SPEC), specBefore, 'files unchanged');
    if (/stays deleted/.test(filesCell)) assert.ok(!read(root, DEMO_SPEC).includes(title17(0).replace('DemoService ', '')), 'P-1 still deleted');
    if (/harness deleted/.test(filesCell)) assert.equal(existsSync(join(root, HARNESS)), false, 'harness deleted');
    if (/equal to the base/.test(filesCell) && !/stays deleted/.test(filesCell)) assert.equal(read(root, DEMO_SPEC), s.base, 'block equal to base');
    assert.equal(roundOf(root), Number(row['expected: `gate.round`']));
    assert.equal(roundOf(root), roundBefore);
  });
}

// ------------------------------------------------------------------ rules
function prng(seed) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test('R-4: coverageLoss is exactly the set difference of covered lines, in byte order (seeded)', () => {
  const rnd = prng(4242);
  for (let n = 0; n < 200; n++) {
    const files = ['a.ts', 'b.ts', 'demo.service.ts'].filter(() => rnd() < 0.8);
    const before = {};
    const after = {};
    const want = [];
    for (const f of files) {
      before[f] = Array.from({ length: 12 }, (_, i) => i + 1).filter(() => rnd() < 0.6);
      if (rnd() < 0.85) after[f] = Array.from({ length: 14 }, (_, i) => i + 1).filter(() => rnd() < 0.7);
      for (const l of before[f]) if (!(after[f] ?? []).includes(l)) want.push(`${f}:${l}`);
    }
    assert.deepEqual(retire.coverageLoss(before, after), want.sort(byBytes));
  }
  assert.deepEqual(retire.coverageLoss({ 'a.ts': [1, 2] }, { 'a.ts': [1, 2], 'b.ts': [1] }), []);
});

test('R-7: src/ is byte-identical and nothing outside it is written after refused or failed witness runs (seeded)', () => {
  const root = witnessRepo();
  mkdirSync(join(root, 'server/src/demo'), { recursive: true });
  symlinkSync('/etc/hosts', join(root, 'server/src/demo/link.ts'));
  const kinds = [
    () => `${headerFor('server/src/demo/../other/other.ts')}@@ -1,1 +1,1 @@\n-x\n+y\n`,
    () => `--- /etc/hosts\n+++ /etc/hosts\n@@ -1,1 +1,1 @@\n-x\n+y\n`,
    () => `${headerFor('server/src/demo/link.ts')}@@ -1,1 +1,1 @@\n-x\n+y\n`,
    () => `${headerFor('server/src/other/other.ts')}${hunk(5)}`,
    () => `${headerFor('server/src/demo/demo.service.spec.ts')}${hunk(5)}`,
    () => headerFor(DEMO_SRC) + hunk(5, true),
    () => goodPatch() + hunk(15, true),
  ];
  const rnd = prng(77);
  write(root, 'seed.patch', '');
  const status = () => git(root, ['status', '--porcelain']);
  const srcBefore = treeHash(root, 'server/src');
  const statusBefore = status();
  for (let n = 0; n < 7; n++) {
    write(root, 'seed.patch', kinds[Math.floor(rnd() * kinds.length)]());
    run(root, ['witness', 'P-1', 'seed.patch'], measureEnv(root));
    assert.equal(treeHash(root, 'server/src'), srcBefore, `run ${n}: src/ untouched`);
    assert.equal(status(), statusBefore, `run ${n}: nothing else written`);
  }
});

// ------------------------------------------------------------------ fixes of the validation round

test('R-10: restore --reason refuses free text after a closed-list reason, and takes ids, keys and paths', () => {
  const root = measureRepo();
  walkRetireTo(root, 'tests');
  const env = measureEnv(root);
  for (const reason of ['gate: expect(sum(1, 2)).toBe(3) with token 123.456.789-00', 'gate: any free text', 'witness: m1\nsecond line']) {
    const r = run(root, ['restore', 'P-1', '--reason', reason], env);
    assert.equal(r.status, 1, `${reason}: ${outputOf(r)}`);
    assert.ok(outputOf(r).includes('reason not in the list'), outputOf(r));
    assert.equal(evidenceOf(root)?.kept?.length ?? 0, 0, 'nothing kept');
  }
  for (const reason of ['risk floor: m1 (1 of 2)', 'lost coverage: server/src/demo/demo.service.ts:1-10', `witness: ${DEMO_SPEC} › DemoService adds two values`, 'mutant no longer killed: m1, m2']) {
    const r = run(root, ['restore', 'P-1', '--reason', reason], env);
    assert.equal(r.status, 0, `${reason}: ${outputOf(r)}`);
  }
  assert.deepEqual(evidenceOf(root).kept.map((k) => k.id), ['P-1']);
});

// ------------------------------------------------------------------ fixes of validation round 1, group B

// A demo spec with `adds two values` (optional) and an `it.each` table whose row n is the test `DemoService line n`.
const eachSpecOf = (rows, withSum = true) => `describe('DemoService', () => {\n${withSum ? "  it('adds two values', () => {});\n" : ''}  it.each([\n${rows.map((r) => `    [${r}],\n`).join('')}  ])('line %s', () => {});\n});\n`;

// A fake jest for the slot's memory kill: on the run of a `.retire-base.` copy it records whether
// the copy is on disk and the source as it stands, counts an oom_kill in its own fake scope and dies
// by SIGKILL — the way the kernel's OOM killer leaves a command (heavy-slot exits 76).
const oomJest = (seen, src) =>
  [
    "const fs = require('node:fs');",
    "const path = require('node:path');",
    "const copy = process.argv.find((a) => a.includes('.retire-base.'));",
    'if (!copy) process.exit(1);',
    `fs.writeFileSync(${JSON.stringify(seen)}, JSON.stringify({ copy: fs.existsSync(copy), src: fs.readFileSync(${JSON.stringify(src)}, 'utf8') }));`,
    "const cg = path.join(process.env.HEAVY_CGROUP_FS, 'fake');",
    "for (const d of fs.readdirSync(cg)) if (d.startsWith('gated-heavy-' + process.env.HEAVY_SLOT_ID + '-')) fs.writeFileSync(path.join(cg, d, 'memory.events'), 'oom_kill 1\\n');",
    "process.kill(process.pid, 'SIGKILL');",
    '',
  ].join('\n');

// The lane CLI in a real heavy slot (own queue, fake systemd) whose test runner the slot ends for memory.
async function oomRun(root, args, env) {
  const { childEnv, fakeSystemd, tmp } = await import('./heavy-kit.mjs');
  const seen = join(tmp('retire-oom-'), 'seen.json');
  write(root, 'server/node_modules/jest/bin/jest.js', oomJest(seen, join(root, DEMO_SRC)));
  const e = childEnv({ ...env, ...fakeSystemd().env, HEAVY_SLOT_DIR: tmp('retire-oom-q-'), HEAVY_SLOT_KILL_GRACE_MS: '300', CLAUDE_CODE_SESSION_ID: 's-1' });
  const r = spawnSync('node', [join(root, '.claude/hooks/retire.mjs'), ...args], { cwd: root, encoding: 'utf8', env: e, timeout: 120000 });
  return { r, seen: existsSync(seen) ? JSON.parse(readFileSync(seen, 'utf8')) : null };
}
const baseCopiesIn = (root) => readdirSync(join(root, 'server/src/demo')).filter((f) => f.includes('.retire-base.'));

test('AC-17: restore of one `it.each` row puts back that row only — another removed candidate of the file stays removed', () => {
  const root = measureRepo({ [DEMO_SPEC]: eachSpecOf([1, 2]) });
  walkRetireTo(root, 'tests', { plan: [planLine({ id: 'P-1', title: 'DemoService line 2' }), planLine({ id: 'P-2', title: 'DemoService adds two values' })] });
  write(root, DEMO_SPEC, eachSpecOf([1], false));
  commitAll(root, 'retire P-1 P-2');
  const r = run(root, ['restore', 'P-1', '--reason', 'gate'], measureEnv(root));
  assert.equal(r.status, 0, outputOf(r));
  assert.equal(read(root, DEMO_SPEC), eachSpecOf([1, 2], false), 'row 2 back, P-2 still removed');
  assert.deepEqual(evidenceOf(root).kept.map((k) => k.id), ['P-1']);
});

test('AC-17: restore refuses a unit it cannot isolate in the file, and writes nothing — never the whole base', () => {
  // P-2 stays out and its title is twice in the base (AC-2.f): it cannot be cut, so the base is never written
  const base = "describe('DemoService', () => {\n  it('adds two values', () => {});\n  it('adds three values', () => {});\n  it('adds three values', () => {});\n});\n";
  const root = measureRepo({ [DEMO_SPEC]: base });
  walkRetireTo(root, 'tests', { plan: [planLine({ id: 'P-1' }), planLine({ id: 'P-2', title: 'DemoService adds three values' })] });
  const tree = "describe('OtherService', () => {\n  it('other case', () => {});\n});\n";
  write(root, DEMO_SPEC, tree);
  commitAll(root, 'retire P-1 P-2');
  const r = run(root, ['restore', 'P-1', '--reason', 'gate'], measureEnv(root));
  assert.equal(r.status, 1, outputOf(r));
  assert.ok(outputOf(r).includes(`restore refused: P-2 does not cut out in ${DEMO_SPEC}`), outputOf(r));
  assert.equal(read(root, DEMO_SPEC), tree, 'file unchanged');
  assert.deepEqual(evidenceOf(root)?.kept ?? [], [], 'nothing kept');
});

test('AC-16: a witness whose run the slot ends for memory (exit 76) leaves the source byte-identical and no base copy behind', async () => {
  const root = witnessRepo();
  write(root, 'witness.patch', goodPatch());
  const { r, seen } = await oomRun(root, ['witness', 'P-1', 'witness.patch'], measureEnv(root));
  assert.equal(r.status, 76, outputOf(r));
  assert.ok(seen?.copy, 'the run read the base copy');
  assert.notEqual(seen.src, SRC20, 'the patch was on the source when the run died');
  assert.equal(read(root, DEMO_SRC), SRC20, 'source back byte for byte');
  assert.deepEqual(baseCopiesIn(root), []);
});

// ------------------------------------------------------------------ retire-restore-completo (fix)
// SHARED HELPERS of the restore fixture (module-level, reused by every `retire-restore-completo` test below):
//   fixtureBase()                    the common fixture: base text of DEMO_SPEC (import + T U V X Y, blank line between)
//   cutBlock(text, title)            the cut rule: block lines + the blank line after it (else the one before)
//   restoreSetupOf(row)              builds the repo of a row from its `plan` and `current file` cells -> { root, base, ids, seeded }
//   runRestore(root, target)         runs `retire.mjs restore <target> --reason "gate"` -> { status, stdout, stderr, kept, fileText, restored }
//   keptIdsOf(row)                   the ids of the row's `expected: kept` cell, in order
//   expectCellOf(row, part)          the row's `expected…` cell of the column named by `part` (EXPECT_COLS)
// The expected columns of the AC-1, AC-2 and AC-3 tables, by the short name the runners use.
const EXPECT_COLS = { file: 'expected: file', kept: 'expected: `kept`', output: 'expected: output' };
const LETTERS = ['T', 'U', 'V', 'X', 'Y'];
const SUM_WORD = { T: 'two', U: 'three', V: 'four', X: 'five', Y: 'six' };
const titleRR = (l) => `DemoService adds ${SUM_WORD[l]} values`;
const rrIt = (l) => `  it('adds ${SUM_WORD[l]} values', () => {${l === 'V' ? ' extra(); ' : ''}});\n`;

function fixtureBase() {
  return `import { extra } from './extra';\n\ndescribe('DemoService', () => {\n${LETTERS.map(rrIt).join('\n')}});\n`;
}

// The cut rule of the fixture: the block of the `it('<title>'` (up to the line that closes it) plus the
// blank line right after it; when none follows, the one right before.
function cutBlock(text, title) {
  const lines = text.split('\n');
  let start = lines.findIndex((l) => l.includes(`it('${title}'`));
  if (start < 0) return text;
  let end = start;
  while (!/\)\s*;\s*$/.test(lines[end]) && end < lines.length - 1) end++;
  if (lines[end + 1] === '') end++;
  else if (start > 0 && lines[start - 1] === '') start--;
  lines.splice(start, end - start + 1);
  return lines.join('\n');
}
const tableOf = (titles) => `  it.each([\n${titles.map((t) => `    ['${t.replace('DemoService ', '')}'],\n`).join('')}  ])('%s', () => {});\n`;

const expectCellOf = (row, part) => {
  assert.ok(EXPECT_COLS[part] in row, `the row has the column ${EXPECT_COLS[part]}`);
  return String(row[EXPECT_COLS[part]]);
};
const keptIdsOf = (row) => expectCellOf(row, 'kept').split(',').map((s) => s.trim());

function restoreSetupOf(row) {
  const plan = String(row['plan']);
  const current = String(row['current file']);
  const letters = /all five/.test(plan) ? LETTERS : [...plan.matchAll(/\b([TUVXY])\b/g)].map((m) => m[1]);
  const group = plan.match(/`combine (G-\d+)`/)?.[1] ?? null;
  const ids = letters.map((_, i) => `P-${i + 1}`);
  const planLines = letters.map((l, i) => planLine({ id: ids[i], action: group ? `combine ${group}` : 'delete', title: titleRR(l) }));
  const seeded = [];
  for (const m of plan.matchAll(/P-(\d+)(?: to P-(\d+))? already in/g)) {
    for (let n = Number(m[1]); n <= Number(m[2] ?? m[1]); n++) seeded.push(`P-${n}`);
  }
  const base = fixtureBase();
  let cur = base;
  const cutLetters = [...current.matchAll(/\bwithout ([TUVXY](?: and [TUVXY])*)(?![\w])/g)].flatMap((m) => m[1].split(' and '));
  for (const l of cutLetters) cur = cutBlock(cur, `adds ${SUM_WORD[l]} values`);
  if (/without the import/.test(current)) cur = cur.replace("import { extra } from './extra';\n", '');
  if (/without the blank line after U/.test(current)) cur = cur.replace(`${rrIt('U')}\n`, rrIt('U'));
  if (/two blank lines before it/.test(current)) cur = cur.replace(rrIt('U'), `\n\n${rrIt('U')}`);
  const comment = current.match(/new comment `([^`]+)` at the top/)?.[1];
  if (comment) cur = `${comment}\n${cur}`;
  if (/table of G-\d+/.test(current)) {
    const t = tableOf(letters.map(titleRR));
    cur = cutLetters.length ? cur.replace("describe('DemoService', () => {\n", `describe('DemoService', () => {\n${t}\n`) : cur.replace(/\}\);\n$/, `\n${t}});\n`);
  }
  const root = measureRepo({ [DEMO_SPEC]: base });
  walkRetireTo(root, 'tests', { plan: planLines });
  if (/file deleted/.test(current)) rmSync(join(root, DEMO_SPEC));
  else write(root, DEMO_SPEC, cur);
  if (seeded.length) {
    const evPath = retire.retireEvidencePath(root);
    const ev = existsSync(evPath) ? JSON.parse(readFileSync(evPath, 'utf8')) : {};
    const kept = seeded.map((id) => ({ id, key: `${DEMO_SPEC} › ${titleRR(letters[ids.indexOf(id)])}`, reason: 'gate' }));
    write(root, evPath.replace(`${root}/`, ''), JSON.stringify({ slug: 'cleanup-demo', verdicts: {}, testLines: {}, ...ev, kept }));
  }
  commitAll(root, 'retire applied');
  return { root, base, ids, seeded };
}

function runRestore(root, target) {
  const r = run(root, ['restore', target, '--reason', 'gate'], measureEnv(root));
  let restored = null;
  try { restored = JSON.parse(r.stdout).restored; } catch { /* asserted by the callers */ }
  return {
    status: r.status,
    stdout: r.stdout,
    stderr: r.stderr,
    kept: (evidenceOf(root)?.kept ?? []).map((k) => k.id),
    fileText: existsSync(join(root, DEMO_SPEC)) ? readFileSync(join(root, DEMO_SPEC), 'utf8') : null,
    restored,
  };
}

for (const row of specRows('retire-restore-completo', 'AC-1')) {
  test(`retire-restore-completo AC-1.${row.ex}: ${String(row['current file']).slice(0, 60)}`, () => {
    const { root, base, seeded } = restoreSetupOf(row);
    const res = runRestore(root, String(row['target']));
    assert.equal(res.status, 0, `${res.stdout}${res.stderr}`);
    assert.equal(res.fileText, base, 'the file is the base, byte for byte');
    if (/without the table/.test(expectCellOf(row, 'file'))) assert.ok(!String(res.fileText).includes('it.each'), 'no G table left');
    assert.deepEqual(res.kept, keptIdsOf(row), 'kept: each member once, in writing order');
    assert.deepEqual(res.restored, keptIdsOf(row).filter((id) => !seeded.includes(id)), 'stdout { restored: [ids] }');
  });
}

test(`retire-restore-completo AC-5: restore swaps the file by rename (new inode), leaves no temporary behind, prints { restored }`, () => {
  const row = specRows('retire-restore-completo', 'AC-1').find((r) => r.ex === 'd');
  const { root, base } = restoreSetupOf(row);
  const dir = join(root, dirname(DEMO_SPEC));
  const inoBefore = statSync(join(root, DEMO_SPEC)).ino;
  const namesBefore = readdirSync(dir).sort();
  const res = runRestore(root, String(row['target']));
  assert.equal(res.status, 0, `${res.stdout}${res.stderr}`);
  assert.equal(res.fileText, base, 'the file is the base');
  assert.notEqual(statSync(join(root, DEMO_SPEC)).ino, inoBefore, 'new inode: written to a temporary, renamed over the file');
  assert.deepEqual(readdirSync(dir).sort(), namesBefore, 'no temporary left in the directory');
  assert.deepEqual(res.restored, keptIdsOf(row), 'AC-1 stdout holds');
});

test(`retire-restore-completo R-2: an accepted restore run again changes neither the file nor kept (AC-1 rows and seeded variations)`, () => {
  const rnd = prng(2026);
  const cases = specRows('retire-restore-completo', 'AC-1').map((r) => ({ ...r }));
  const d = cases.find((r) => r.ex === 'd');
  for (let n = 0; n < 4; n++) {
    const extraTop = ['// review', '// other', '// x'][Math.floor(rnd() * 3)];
    cases.push({ ...d, ex: `d~${n}`, 'current file': String(d['current file']).replace('// review', extraTop) });
  }
  for (const row of cases) {
    const { root } = restoreSetupOf(row);
    const first = runRestore(root, String(row['target']));
    assert.equal(first.status, 0, `${row.ex}: first restore accepted: ${first.stdout}${first.stderr}`);
    const second = runRestore(root, String(row['target']));
    assert.equal(second.fileText, first.fileText, `${row.ex}: file unchanged by the second run`);
    assert.deepEqual(second.kept, first.kept, `${row.ex}: kept unchanged by the second run`);
  }
});

test('R-2: an `it.each` row removed, added or edited outside the plan is `outside the plan` by its own key, and only the planned row is credited to the plan (AC-19)', () => {
  const eachSpec = (rows) => eachSpecOf(rows);
  const base = eachSpec([1, 2, 3]);
  const root = measureRepo({ [DEMO_SPEC]: base });
  walkRetireTo(root, 'tests', { plan: [planLine({ id: 'P-1', title: 'DemoService line 2' })] });
  const state = JSON.parse(read(root, '.claude/state/current.json'));
  const outside = (rows) => {
    write(root, DEMO_SPEC, eachSpec(rows));
    commitAll(root);
    return retire.retireProblems(root, state, retire.retireDeps).filter((p) => p.startsWith('outside the plan: ')).sort(byBytes);
  };
  assert.deepEqual(outside([1, 3]), [], 'the planned row 2 leaves, rows 1 and 3 stay');
  assert.deepEqual(outside([1]), [`outside the plan: ${DEMO_SPEC} › DemoService line 3`], 'row 3 leaves without a P-line');
  assert.deepEqual(outside([1, 3, 4]), [`outside the plan: ${DEMO_SPEC} › DemoService line 4`], 'a row the base never had');
  assert.deepEqual(outside(['1.0', 3]), [`outside the plan: ${DEMO_SPEC} › DemoService line 1`], 'row 1 edited under the same name');
  const justify = retire.retireJustifier(root, state);
  const lineOf = (needle) => base.split('\n').findIndex((l) => l.includes(needle)) + 1;
  assert.equal(justify({ kind: 'test-removed', path: DEMO_SPEC, line: lineOf('[2],') }, base), 'retired by the plan: P-1');
  assert.equal(justify({ kind: 'test-removed', path: DEMO_SPEC, line: lineOf('[3],') }, base), null, 'row 3 is no test of the plan');
  assert.equal(justify({ kind: 'test-removed', path: DEMO_SPEC, line: lineOf('it.each(') }, base), null, 'the call line touches rows 1 and 3 too');
});

test('R-2: a `combine G-n` merged into one test excuses that test only — another test added in the file is still `outside the plan` (AC-18.i)', () => {
  const [a, b, c, w] = ['adds two values', 'adds three values', 'other case', 'adds values'];
  const root = measureRepo({ [DEMO_SPEC]: specOf([a, b, c].map((t) => itLine(t))) });
  walkRetireTo(root, 'tests', { plan: [planLine({ id: 'P-1', action: 'combine G-1', title: `DemoService ${a}` }), planLine({ id: 'P-2', action: 'combine G-1', title: `DemoService ${b}` })] });
  const state = JSON.parse(read(root, '.claude/state/current.json'));
  const outside = (lines) => {
    write(root, DEMO_SPEC, specOf(lines));
    commitAll(root);
    return retire.retireProblems(root, state, retire.retireDeps).filter((p) => p.startsWith('outside the plan')).sort(byBytes);
  };
  const added = [`outside the plan: ${DEMO_SPEC} › DemoService new case`];
  assert.deepEqual(outside([w, c].map((t) => itLine(t))), [], 'W stands where the group stood');
  assert.deepEqual(outside([w, c, 'new case'].map((t) => itLine(t))), added, 'W, then a new test after c');
  assert.deepEqual(outside([c, w, 'new case'].map((t) => itLine(t))), added, 'W after c, then a new test');
  assert.deepEqual(outside([a, c, 'new case'].map((t) => itLine(t))), added, 'the merged test keeps the title of a member: no new test is the group');
  const template = outside([itLine(w), itLine(c), '  it(`case ${1 + 1}`, () => {});\n']);
  assert.equal(template.length, 1, JSON.stringify(template));
  assert.ok(template[0].startsWith(`outside the plan: ${DEMO_SPEC} › DemoService case`), template[0]);
});

// A fake jest that writes its pid to `pidFile`, then stays up until `goFile` exists (60 s at most).
const parkedJest = (pidFile, goFile) =>
  `const fs = require('node:fs');\nfs.writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));\nconst t0 = Date.now();\nconst iv = setInterval(() => { if (fs.existsSync(${JSON.stringify(goFile)}) || Date.now() - t0 > 60000) { clearInterval(iv); process.exit(0); } }, 50);\n`;
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const pidAlive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
// The witness CLI as a live child in its own heavy queue: { child, exited, out(), env }.
async function liveWitness(root, args, env = {}) {
  const { childEnv, tmp } = await import('./heavy-kit.mjs');
  const { spawn } = await import('node:child_process');
  const e = childEnv({ ...measureEnv(root), HEAVY_SLOT_DIR: tmp('retire-live-q-'), HEAVY_SLOT_KILL_GRACE_MS: '300', CLAUDE_CODE_SESSION_ID: 's-1', ...env });
  const child = spawn('node', [join(root, '.claude/hooks/retire.mjs'), ...args], { cwd: root, env: e });
  let text = '';
  child.stdout.on('data', (d) => (text += d));
  child.stderr.on('data', (d) => (text += d));
  const exited = new Promise((r) => child.on('exit', (code) => r(code)));
  return { child, exited, out: () => text, env: e };
}
async function waitForFile(file, what) {
  for (const t0 = Date.now(); !existsSync(file) && Date.now() - t0 < 30000; ) await pause(50);
  assert.ok(existsSync(file), what);
}

test('AC-16: SIGTERM to a witness while its slot runs the runner ends the runner, frees the slot and leaves the source byte-identical (R-7)', async () => {
  const { tmp } = await import('./heavy-kit.mjs');
  const root = witnessRepo();
  const d = tmp('retire-term-');
  const pidFile = join(d, 'jest.pid');
  write(root, 'server/node_modules/jest/bin/jest.js', parkedJest(pidFile, join(d, 'never')));
  write(root, 'witness.patch', goodPatch());
  const w = await liveWitness(root, ['witness', 'P-1', 'witness.patch']);
  await waitForFile(pidFile, 'the runner started');
  const runner = Number(readFileSync(pidFile, 'utf8'));
  const queue = () => JSON.parse(readFileSync(join(w.env.HEAVY_SLOT_DIR, 'queue.json'), 'utf8')).entries;
  try {
    assert.equal(queue().length, 1, 'the witness holds its slot while the runner runs');
    w.child.kill('SIGTERM');
    const code = await w.exited;
    for (const t0 = Date.now(); pidAlive(runner) && Date.now() - t0 < 5000; ) await pause(50);
    assert.equal(pidAlive(runner), false, `the runner ended with the witness: ${w.out()}`);
    assert.deepEqual(queue(), [], 'the slot entry left the queue');
    assert.equal(code, 143, w.out());
    assert.equal(read(root, DEMO_SRC), SRC20, 'source back byte for byte');
    assert.deepEqual(baseCopiesIn(root), []);
    assert.equal(evidenceOf(root)?.verdicts?.['P-1'], undefined, 'an interrupted witness records no verdict');
  } finally {
    try {
      process.kill(runner, 'SIGKILL');
    } catch {
      /* gone */
    }
  }
});

test('R-7: a witness killed with no cleanup (SIGKILL) is undone by the next witness of its package — a link found at a path of its journal is replaced, never written through (AC-16)', async () => {
  const { tmp } = await import('./heavy-kit.mjs');
  const { lstatSync, unlinkSync, writeFileSync } = await import('node:fs');
  const EXTRA = 'server/src/demo/extra.ts';
  // EXTRA is a source of the subject through the spec's direct import (retire-lane-llm-speedup AC-1, AC-18)
  const spec = "import { v1 } from './extra';\ndescribe('DemoService', () => {\n  it('adds two values', () => { expect(v1).toBe(1); });\n  it('adds three values', () => {});\n});\n";
  const root = measureRepo({ [DEMO_SRC]: SRC20, [EXTRA]: SRC20, [DEMO_SPEC]: spec });
  walkRetireTo(root, 'tests');
  write(root, 'outside.txt', 'SECRET\n');
  const d = tmp('retire-kill-');
  const pidFile = join(d, 'jest.pid');
  const go = join(d, 'go');
  write(root, 'server/node_modules/jest/bin/jest.js', parkedJest(pidFile, go));
  write(root, 'a.patch', goodPatch());
  write(root, 'b.patch', goodPatch(EXTRA));
  const a = await liveWitness(root, ['witness', 'P-1', 'a.patch']);
  try {
    await waitForFile(pidFile, `witness A reached its runner: ${a.out()}`);
    assert.notEqual(read(root, DEMO_SRC), SRC20, 'A has its patch on the source');
    a.child.kill('SIGKILL');
    await a.exited;
  } finally {
    writeFileSync(go, '1');
  }
  unlinkSync(join(root, DEMO_SRC));
  symlinkSync('../../../outside.txt', join(root, DEMO_SRC));
  const b = await liveWitness(root, ['witness', 'P-1', 'b.patch']);
  const code = await b.exited;
  assert.equal(code, 0, b.out());
  assert.equal(read(root, 'outside.txt'), 'SECRET\n', 'the link target outside the batch is untouched');
  assert.equal(lstatSync(join(root, DEMO_SRC)).isSymbolicLink(), false, 'the link is gone');
  assert.equal(read(root, DEMO_SRC), SRC20, 'the source of the dead run is back byte for byte');
  assert.equal(read(root, EXTRA), SRC20, 'B put its own source back');
});

// ------------------------------------------------------------------ retire-lane-hooks-red AC-1
// The witness that gets a signal in the `outside` phase (here: reentrant, under the slot of a
// parent that holds it) cleans up and ends through exitAfterFlush with the code of the FIRST signal.

// A parent that holds a heavy slot and runs the witness as its child (so the witness is reentrant).
const slotParent = (root, args, outFile, pidFile) =>
  [
    "import { spawn } from 'node:child_process';",
    "import { writeFileSync } from 'node:fs';",
    `import { withHeavySlot } from ${JSON.stringify(join(dirname(new URL(import.meta.url).pathname), 'heavy-slot.mjs'))};`,
    `await withHeavySlot('run', async (slot) => {`,
    `  const child = spawn('node', ${JSON.stringify(args)}, { cwd: ${JSON.stringify(root)}, env: { ...process.env, HEAVY_SLOT_ID: slot.id }, stdio: 'ignore' });`,
    `  writeFileSync(${JSON.stringify(pidFile)}, String(child.pid));`,
    `  const code = await new Promise((r) => child.on('exit', (c, s) => r(c ?? s)));`,
    `  writeFileSync(${JSON.stringify(outFile)}, String(code));`,
    `}, { root: ${JSON.stringify(root)} });`,
    '',
  ].join('\n');

const SIGNAL_COL = 'signal received in the `outside` phase';
// Resolves once `sig` is no longer pending for `pid` (/proc/<pid>/status ShdPnd and SigPnd), or
// at once where there is no /proc; 5 s at most.
async function signalTaken(pid, sig) {
  const { constants } = await import('node:os');
  const bit = 1n << BigInt(constants.signals[sig] - 1);
  const end = Date.now() + 5000;
  while (Date.now() < end) {
    let status;
    try {
      status = readFileSync(`/proc/${pid}/status`, 'utf8');
    } catch {
      return;
    }
    const pending = [...status.matchAll(/^(?:ShdPnd|SigPnd):\s*([0-9a-f]+)$/gm)].reduce((acc, m) => acc | BigInt(`0x${m[1]}`), 0n);
    if (!(pending & bit)) return;
    await new Promise((r) => setTimeout(r, 1));
  }
}
const rows1 = specRows('retire-lane-hooks-red', 'AC-1');
for (const row of rows1) {
  test(`retire-lane-hooks-red AC-1.${row.ex}: ${String(row[SIGNAL_COL])} → ${String(row['expected: exit code'])}`, async () => {
    if (row.ex === 'e') {
      const e = { ...process.env };
      delete e.NODE_TEST_CONTEXT;
      const r = spawnSync('node', ['--test', join(dirname(new URL(import.meta.url).pathname), 'hooks-sem-process-exit.test.mjs')], { encoding: 'utf8', env: e, timeout: 120000 });
      const hits = outputOf(r).split('\n').filter((l) => /retire\.mjs:\d+: /.test(l));
      assert.deepEqual(hits, [], 'retire.mjs has no process.exit in code');
      return;
    }
    const { tmp, childEnv } = await import('./heavy-kit.mjs');
    const { writeFileSync } = await import('node:fs');
    const { spawn } = await import('node:child_process');
    const root = witnessRepo();
    const d = tmp('retire-outside-');
    const pidFile = join(d, 'jest.pid');
    const witnessPid = join(d, 'witness.pid');
    const outFile = join(d, 'exit');
    write(root, 'server/node_modules/jest/bin/jest.js', parkedJest(pidFile, join(d, 'never')));
    write(root, 'witness.patch', goodPatch());
    const script = join(d, 'parent.mjs');
    writeFileSync(script, slotParent(root, [join(root, '.claude/hooks/retire.mjs'), 'witness', 'P-1', 'witness.patch'], outFile, witnessPid));
    const env = childEnv({ ...measureEnv(root), HEAVY_SLOT_DIR: tmp('retire-outside-q-'), HEAVY_SLOT_KILL_GRACE_MS: '300', CLAUDE_CODE_SESSION_ID: 's-1' });
    const parent = spawn('node', [script], { cwd: root, env });
    let text = '';
    parent.stdout.on('data', (x) => (text += x));
    parent.stderr.on('data', (x) => (text += x));
    const parentDone = new Promise((r) => parent.on('exit', r));
    let runner = null;
    try {
      await waitForFile(pidFile, `the runner started under the reentrant slot: ${text}`);
      runner = Number(readFileSync(pidFile, 'utf8'));
      const w = Number(readFileSync(witnessPid, 'utf8'));
      assert.notEqual(read(root, DEMO_SRC), SRC20, 'the patch is on the source while the runner runs');
      // "and right after": the next signal goes once the previous one left the process's pending set
      // (taken by one of its threads, so libuv has queued it). Two signals sent back to back may be
      // taken by two threads in either order, and the second would then be handled first.
      let prev = null;
      for (const sig of String(row[SIGNAL_COL]).match(/SIG[A-Z]+/g)) {
        if (prev) await signalTaken(w, prev);
        try {
          process.kill(w, sig);
        } catch (e) {
          // A later signal may find the witness already gone: the exit code below still answers.
          if (!prev || e.code !== 'ESRCH') throw e;
        }
        prev = sig;
      }
      await waitForFile(outFile, `the witness ended: ${text}`);
      await parentDone;
      assert.equal(Number(readFileSync(outFile, 'utf8')), Number(row['expected: exit code']), text);
      assert.match(String(row['expected: source']), /byte-for-byte identical/);
      assert.equal(read(root, DEMO_SRC), SRC20, 'source byte for byte');
      assert.deepEqual(baseCopiesIn(root), []);
      assert.equal(findFile(join(root, '.claude/state'), 'witness-journal-server.json'), null, 'the journal is removed');
      assert.equal(evidenceOf(root)?.verdicts?.['P-1'], undefined, 'an interrupted witness records no verdict');
    } finally {
      if (runner) {
        try {
          process.kill(runner, 'SIGKILL');
        } catch {
          /* gone */
        }
      }
      parent.kill('SIGKILL');
    }
  });
}

// ------------------------------------------------------------------ retire-restore-completo AC-2, AC-3, R-1
// Setup of the AC-2/AC-3 rows: several candidates, groups (`combine G-n`), a `harness` line, kept seeds,
// a base with a title twice. Returns the repo plus what the expected file is built from.
const HARNESS_RR = 'server/src/demo/test-utils/demo-harness.ts';
const U_WITH_EXPECT = "  it('adds three values', () => { expect(1).toBe(1); });\n";
const idsIn = (cell) => [...String(cell).matchAll(/P-\d+/g)].map((m) => m[0]);
const blockEnd = (lines, start) => {
  let end = start;
  while (!/\)\s*;\s*$/.test(lines[end]) && end < lines.length - 1) end++;
  return end;
};
function replaceBlock(text, title, replacement) {
  const lines = text.split('\n');
  const start = lines.findIndex((l) => l.includes(`it('${title}'`));
  if (start < 0) return text;
  lines.splice(start, blockEnd(lines, start) - start + 1, ...replacement.replace(/\n$/, '').split('\n'));
  return lines.join('\n');
}
const blockOf = (text, title) => {
  const lines = text.split('\n');
  const start = lines.findIndex((l) => l.includes(`it('${title}'`));
  return lines.slice(start, blockEnd(lines, start) + 1).join('\n') + '\n';
};
const shortTitle = (l) => `adds ${SUM_WORD[l]} values`;

function setupRR(row) {
  const plan = String(row['plan']);
  const current = String(row['current file']);
  const keptCell = Object.keys(row).find((k) => k.includes('before'));
  const seeded = keptCell ? idsIn(row[keptCell]) : [];
  const items = [];
  for (const m of plan.matchAll(/([TUVXY](?: and [TUVXY])*) `(delete|combine (G-\d+))`/g)) {
    for (const l of m[1].split(' and ')) items.push({ letter: l, group: m[3] ?? null });
  }
  items.forEach((it, i) => (it.id = `P-${i + 1}`));
  const harnessId = plan.match(/`harness` line (P-\d+)/)?.[1] ?? null;
  const groups = [...new Set(items.filter((i) => i.group).map((i) => i.group))];
  const membersOf = (g) => items.filter((i) => i.group === g);
  const twice = /twice/.test(plan);
  let base = fixtureBase();
  if (/emptied/.test(current)) base = base.replace(rrIt('U'), U_WITH_EXPECT);
  if (twice) base = base.replace(rrIt('U'), `${rrIt('U')}\n${rrIt('U')}`);
  let cur = base;
  const cutLetters = [...current.matchAll(/without ([TUVXY](?:(?:, | and )[TUVXY])*)(?![\w])/g)].flatMap((m) => m[1].split(/, | and /));
  for (const l of cutLetters) cur = cutBlock(cur, shortTitle(l));
  if (/without one of the U/.test(current)) cur = cutBlock(cur, shortTitle('U'));
  if (/U emptied/.test(current)) cur = cur.replace(U_WITH_EXPECT, rrIt('U'));
  if (/without the import/.test(current)) cur = cur.replace("import { extra } from './extra';\n", '');
  const comment = current.match(/new comment `([^`]+)` at the top/)?.[1];
  if (comment) cur = `${comment}\n${cur}`;
  if (/beforeEach/.test(current)) cur = cur.replace("describe('DemoService', () => {\n", "describe('DemoService', () => {\n  beforeEach(() => { setup(); });\n");
  const tables = new Map(groups.map((g) => [g, tableOf(membersOf(g).map((i) => titleRR(i.letter)))]));
  if (/tables? of G-/.test(current)) {
    cur = cur.replace("describe('DemoService', () => {\n", `describe('DemoService', () => {\n${groups.map((g) => `${tables.get(g)}\n`).join('')}`);
  }
  const planLines = items.map((i) => planLine({ id: i.id, action: i.group ? `combine ${i.group}` : 'delete', title: titleRR(i.letter) }));
  if (harnessId) planLines.push(planLine({ id: harnessId, action: 'harness', harness: HARNESS_RR, file: DEMO_SPEC }));
  const root = measureRepo({ [DEMO_SPEC]: base });
  walkRetireTo(root, 'tests', { plan: planLines });
  if (harnessId) write(root, HARNESS_RR, 'export const h = 1;\n');
  write(root, DEMO_SPEC, cur);
  if (seeded.length) {
    const evPath = retire.retireEvidencePath(root);
    const ev = existsSync(evPath) ? JSON.parse(readFileSync(evPath, 'utf8')) : {};
    const kept = seeded.map((id) => ({ id, key: `${DEMO_SPEC} › ${titleRR(items.find((i) => i.id === id).letter)}`, reason: 'gate' }));
    write(root, evPath.replace(`${root}/`, ''), JSON.stringify({ slug: 'cleanup-demo', verdicts: {}, testLines: {}, ...ev, kept }));
  }
  commitAll(root, 'retire applied');
  return { root, base, cur, items, groups, tables, seeded };
}

// The file `restore <target>` must leave when the rest of the plan stays out (AC-2): the base, the blocks of
// the candidates still out cut, a still-fused group's table (from the current file) in the place of its first
// member, a hollowed candidate with the current block.
function expectedFileRR(s, target) {
  const targetIds = new Set(target.startsWith('G-') ? s.items.filter((i) => i.group === target).map((i) => i.id) : [target]);
  const out = s.items.filter((i) => !targetIds.has(i.id) && !s.seeded.includes(i.id));
  let text = s.base;
  const seen = new Set();
  for (const it of out.filter((i) => i.group)) {
    if (seen.has(it.group)) continue;
    seen.add(it.group);
    text = replaceBlock(text, shortTitle(it.letter), s.tables.get(it.group));
  }
  for (const it of out) {
    const t = shortTitle(it.letter);
    if (it.group) {
      if (text.includes(`it('${t}'`)) text = cutBlock(text, t);
    } else if (s.cur.includes(`it('${t}'`)) text = replaceBlock(text, t, blockOf(s.cur, t));
    else text = cutBlock(text, t);
  }
  return text;
}

const runRestoreCmd = (root, target, reason = 'gate') => {
  const r = run(root, ['restore', target, '--reason', reason], measureEnv(root));
  let out = null;
  try { out = JSON.parse(r.stdout); } catch { /* asserted by the callers */ }
  return { status: r.status, text: outputOf(r), out, kept: (evidenceOf(root)?.kept ?? []).map((k) => k.id), fileText: existsSync(join(root, DEMO_SPEC)) ? readFileSync(join(root, DEMO_SPEC), 'utf8') : null };
};
const fragmentOf = (cell) => String(cell).match(/`([^`]+)`/)?.[1] ?? String(cell);

for (const row of specRows('retire-restore-completo', 'AC-2')) {
  test(`retire-restore-completo AC-2.${row.ex}: ${String(row['current file']).slice(0, 60)}`, () => {
    const s = setupRR(row);
    const before = read(s.root, DEMO_SPEC);
    const target = String(row['target']);
    const res = runRestoreCmd(s.root, target);
    const fileCell = expectCellOf(row, 'file');
    if (/^exit 1/.test(fileCell)) {
      assert.equal(res.status, 1, res.text);
      assert.ok(res.text.includes(fragmentOf(fileCell)), res.text);
      assert.equal(res.fileText, before, 'file unchanged');
      assert.deepEqual(res.kept, [], 'nothing kept');
      return;
    }
    assert.equal(res.status, 0, res.text);
    assert.equal(res.fileText, expectedFileRR(s, target), 'base without the blocks of the candidates still out');
    if (/without the table of G-\d+/.test(fileCell)) assert.ok(!String(res.fileText).includes(s.tables.get('G-1')), 'the restored group table is gone');
    assert.deepEqual(res.kept, keptIdsOf(row), 'kept in writing order');
    assert.deepEqual(res.out?.restored, keptIdsOf(row), 'stdout restored');
  });
}

for (const row of specRows('retire-restore-completo', 'AC-3')) {
  test(`retire-restore-completo AC-3.${row.ex}: ${String(row['command']).slice(0, 60)}`, () => {
    const s = setupRR(row);
    const [, target, reason] = String(row['command']).match(/restore (\S+) --reason "([^"]*)"/);
    const cell = expectCellOf(row, 'output');
    const pathOf = join(s.root, DEMO_SPEC);
    const st = statSync(pathOf);
    const before = read(s.root, DEMO_SPEC);
    const res = runRestoreCmd(s.root, target, reason);
    const exit = Number(cell.match(/exit (\d)/)[1]);
    assert.equal(res.status, exit, res.text);
    const keptCell = expectCellOf(row, 'kept');
    assert.deepEqual(res.kept, keptCell === 'empty' ? [] : idsIn(keptCell), 'kept, each id once, in writing order');
    if (exit === 1) {
      assert.ok(res.text.includes(fragmentOf(cell.split('·').find((p) => /`/.test(p)))), res.text);
    } else {
      const list = (name) => cell.match(new RegExp(`\`${name}\` = \\[([^\\]]*)\\]`))?.[1].split(',').map((x) => x.trim()).filter(Boolean);
      assert.deepEqual(res.out?.restored, list('restored'), 'stdout restored');
      if (list('alreadyKept')) assert.deepEqual(res.out?.alreadyKept, list('alreadyKept'), 'stdout alreadyKept');
      else assert.ok(res.out && !('alreadyKept' in res.out), 'alreadyKept only when not empty');
    }
    if (/untouched/.test(cell)) {
      assert.equal(res.fileText, before, 'file untouched');
      const after = statSync(pathOf);
      assert.equal(after.ino, st.ino, 'same inode: nothing written');
      assert.equal(after.mtimeMs, st.mtimeMs, 'same mtime: nothing written');
    }
    if (/same as the base/.test(cell)) assert.equal(res.fileText, s.base, 'file is the base');
  });
}

const titlesIn = (text) => {
  const count = new Map();
  for (const l of text.split('\n')) {
    const t = l.match(/\bit\('([^']+)'/)?.[1] ?? l.match(/^\s*\['([^']+)'\],/)?.[1];
    if (t) count.set(t, (count.get(t) ?? 0) + 1);
  }
  return count;
};

test(`retire-restore-completo R-1: after an accepted restore no test title appears twice in the file unless the base has it twice (AC-2 rows and varied targets)`, () => {
  const rnd = prng(31);
  const cases = specRows('retire-restore-completo', 'AC-2').map((r) => ({ ...r }));
  const e = cases.find((r) => r.ex === 'e');
  for (let n = 0; n < 3; n++) cases.push({ ...e, ex: `e~${n}`, 'current file': String(e['current file']).replace('// review', ['// a', '// b', '// c'][Math.floor(rnd() * 3)]) });
  cases.push({ ...cases.find((r) => r.ex === 'b'), ex: 'b~G-2', target: 'G-2' });
  cases.push({ ...cases.find((r) => r.ex === 'c'), ex: 'c~G-1', target: 'G-1' });
  for (const target of ['P-1', 'P-3']) cases.push({ ...cases.find((r) => r.ex === 'h'), ex: `h~${target}`, target });
  // the AC-3 rows: a group with only part of its members kept, restored over its table (row g)
  for (const r of specRows('retire-restore-completo', 'AC-3')) {
    const [, target, reason] = String(r['command']).match(/restore (\S+) --reason "([^"]*)"/);
    if (reason === 'gate') cases.push({ ...r, ex: `AC-3.${r.ex}`, target });
  }
  const accepted = new Set();
  for (const row of cases) {
    const s = setupRR(row);
    const res = runRestoreCmd(s.root, String(row['target']));
    if (res.status !== 0) continue;
    accepted.add(row.ex);
    const baseCount = titlesIn(s.base);
    for (const [title, n] of titlesIn(res.fileText)) assert.ok(n <= Math.max(1, baseCount.get(title) ?? 0), `${row.ex}: "${title}" appears ${n} times`);
  }
  // the AC-1 rows too: a group restored over its own table (rows b, f) is where a title used to come back twice
  for (const row of specRows('retire-restore-completo', 'AC-1')) {
    const { root, base } = restoreSetupOf(row);
    const res = runRestore(root, String(row['target']));
    if (res.status !== 0) continue;
    accepted.add(`AC-1.${row.ex}`);
    const baseCount = titlesIn(base);
    for (const [title, n] of titlesIn(String(res.fileText ?? ''))) assert.ok(n <= Math.max(1, baseCount.get(title) ?? 0), `AC-1.${row.ex}: "${title}" appears ${n} times`);
  }
  // Not vacuous: the restores of a group over a fused table — where a title came back twice (G-53, G-80) — are
  // accepted ones (AC-1.b, AC-1.f, AC-2.b, AC-3.g and the varied targets b~G-2, c~G-1), so the property is
  // checked on them; refusing them would keep R-1 true by never writing.
  const risky = ['AC-1.b', 'AC-1.f', 'b', 'b~G-2', 'c~G-1', 'AC-3.g'];
  assert.deepEqual(risky.filter((ex) => !accepted.has(ex)), [], `group restores over a table are accepted (${[...accepted].join(', ')})`);
  assert.ok(accepted.size >= 14, `the restores of the AC-1, AC-2 and AC-3 rows are accepted (${accepted.size})`);
});

// ------------------------------------------------------------------ retire-restore-completo: the replacement search of restore
// Every call of the current file stands for one group at most — the restored group's own table included —
// and a group still out whose replacement cannot be found, or cannot stand in the rebuilt file, is refused.
function replacementRepo(plan, cur, base = fixtureBase()) {
  const root = measureRepo({ [DEMO_SPEC]: base });
  walkRetireTo(root, 'tests', { plan });
  write(root, DEMO_SPEC, cur);
  commitAll(root, 'retire applied');
  return root;
}
const lineRR = (id, l, action = 'delete') => planLine({ id, action, title: titleRR(l) });
const withTables = (text, tables) => text.replace("describe('DemoService', () => {\n", `describe('DemoService', () => {\n${tables.map((t) => `${t}\n`).join('')}`);
const cutAll = (text, letters) => letters.reduce((t, l) => cutBlock(t, shortTitle(l)), text);

test(`retire-restore-completo R-1 restore of a fused group takes its own table out and leaves the other group's table where that group's first member stood`, () => {
  // spelled rows whose titles are not the members', and tables the lane cannot spell (titles only at run time)
  const styles = {
    spelled: (ls) => `  it.each([${ls.map((l) => `['${SUM_WORD[l]}']`).join(', ')}])('table ${ls.join('')} %s', () => {});\n`,
    mapped: (ls) => `  it.each([${ls.map((l) => `'${shortTitle(l)}'`).join(', ')}].map((n) => [n]))('%s', () => {});\n`,
  };
  const plan = [lineRR('P-1', 'T', 'combine G-1'), lineRR('P-2', 'U', 'combine G-2'), lineRR('P-3', 'V', 'combine G-1'), lineRR('P-4', 'X', 'combine G-2')];
  const base = fixtureBase();
  for (const [s1, s2] of [['spelled', 'spelled'], ['mapped', 'mapped'], ['mapped', 'spelled']]) {
    const g1 = styles[s1](['T', 'V']);
    const g2 = styles[s2](['U', 'X']);
    const root = replacementRepo(plan, withTables(cutAll(base, ['T', 'U', 'V', 'X']), [g1, g2]), base);
    const res = runRestoreCmd(root, 'G-1');
    assert.equal(res.status, 0, `${s1}/${s2}: ${res.text}`);
    assert.equal(res.fileText, replaceBlock(cutBlock(base, shortTitle('X')), shortTitle('U'), g2), `${s1}/${s2}: G-2's table where U stood, G-1's table gone`);
    for (const [title, n] of titlesIn(res.fileText)) assert.ok(n <= 1, `${s1}/${s2}: "${title}" appears ${n} times`);
    assert.deepEqual(res.kept, ['P-1', 'P-3'], `${s1}/${s2}: kept`);
  }
});

test(`retire-restore-completo AC-2 restore of another candidate keeps a fused group whose merged test is the base block of a member`, () => {
  const base = fixtureBase();
  const plan = [lineRR('P-1', 'T', 'combine G-1'), lineRR('P-2', 'U', 'combine G-1'), lineRR('P-3', 'V')];
  for (const [merged, gone] of [['T', 'U'], ['U', 'T']]) {
    const root = replacementRepo(plan, cutAll(base, [gone, 'V']), base);
    const res = runRestoreCmd(root, 'P-3');
    assert.equal(res.status, 0, `${merged}: ${res.text}`);
    assert.equal(res.fileText, replaceBlock(cutBlock(base, shortTitle('U')), shortTitle('T'), rrIt(merged)), `${merged}: the merged test stands where T stood, V is back`);
    assert.deepEqual(res.kept, ['P-3'], `${merged}: kept`);
  }
});

test(`retire-restore-completo AC-2 restore refuses, writing nothing, a fused group whose merged test reads a top-level name the base does not have`, () => {
  const plan = [lineRR('P-1', 'T'), lineRR('P-2', 'U', 'combine G-1'), lineRR('P-3', 'V', 'combine G-1')];
  for (const title of ['%s', 'case %#']) {
    const cases = "const CASES = [['adds three values'], ['adds four values']];\n";
    const cur = withTables(cutAll(fixtureBase(), ['T', 'U', 'V']), [`  it.each(CASES)('${title}', () => {});\n`]).replace("from './extra';\n", `from './extra';\n${cases}`);
    const root = replacementRepo(plan, cur);
    const res = runRestoreCmd(root, 'P-1');
    assert.equal(res.status, 1, `${title}: ${res.text}`);
    assert.ok(res.text.includes(`restore refused: G-1 depends on CASES outside the base in ${DEMO_SPEC}`), `${title}: ${res.text}`);
    assert.equal(res.fileText, cur, `${title}: file unchanged`);
    assert.deepEqual(res.kept, [], `${title}: nothing kept`);
  }
});

test(`retire-restore-completo AC-2 restore refuses, writing nothing, a fused group still out whose replacement the current file does not show`, () => {
  const plan = [lineRR('P-1', 'T'), lineRR('P-2', 'U', 'combine G-1'), lineRR('P-3', 'V', 'combine G-1')];
  const gone = cutAll(fixtureBase(), ['T', 'U', 'V']);
  // no test in the group's place; the group merged into X, a test of the base outside the plan
  for (const cur of [gone, replaceBlock(gone, shortTitle('X'), "  it('adds five values', () => { expect(3).toBe(3); expect(4).toBe(4); });\n")]) {
    const root = replacementRepo(plan, cur);
    const res = runRestoreCmd(root, 'P-1');
    assert.equal(res.status, 1, res.text);
    assert.ok(res.text.includes(`restore refused: G-1 no replacement found in ${DEMO_SPEC}`), res.text);
    assert.equal(res.fileText, cur, 'file unchanged');
    assert.deepEqual(res.kept, [], 'nothing kept');
  }
});

test(`retire-restore-completo R-1 restore refuses, writing nothing, a fused group whose table also renders a title the base keeps`, () => {
  const plan = [lineRR('P-1', 'T'), lineRR('P-2', 'U', 'combine G-1'), lineRR('P-3', 'V', 'combine G-1')];
  const cur = withTables(cutAll(fixtureBase(), ['T', 'U', 'V', 'X']), [tableOf(['U', 'V', 'X'].map(titleRR))]);
  const root = replacementRepo(plan, cur);
  const res = runRestoreCmd(root, 'P-1');
  assert.equal(res.status, 1, res.text);
  assert.ok(res.text.includes(`restore refused: G-1 repeats a title in ${DEMO_SPEC}`), res.text);
  assert.equal(res.fileText, cur, 'file unchanged');
  assert.deepEqual(res.kept, [], 'nothing kept');
});

// ------------------------------------------------------------------ retire-restore-completo: a table is tied to its group by what it names
// Tables whose rendered titles are not the members' (spelled rows) or cannot be spelled (`.map`): which group
// a table is comes from the titles and words it carries, never from where it stands in the file.
const fusedStyles = {
  spelled: (ls) => `  it.each([${ls.map((l) => `['${SUM_WORD[l]}']`).join(', ')}])('table ${ls.join('')} %s', () => {});\n`,
  mapped: (ls) => `  it.each([${ls.map((l) => `'${shortTitle(l)}'`).join(', ')}].map((n) => [n]))('%s', () => {});\n`,
};
const crossPlan = () => [lineRR('P-1', 'T', 'combine G-1'), lineRR('P-2', 'U', 'combine G-2'), lineRR('P-3', 'V', 'combine G-1'), lineRR('P-4', 'X', 'combine G-2')];

test(`retire-restore-completo R-1 restore of a fused group whose members are back by hand next to its lingering table keeps the other group's table, not its own`, () => {
  const base = fixtureBase();
  const fails = [];
  for (const s of ['spelled', 'mapped']) {
    const g1 = fusedStyles[s](['T', 'V']);
    const g2 = fusedStyles[s](['U', 'X']);
    // merged: g1 where T stood, g2 where U stood; then T and V put back by hand around them (AC-1.f state for G-1)
    const merged = replaceBlock(replaceBlock(cutAll(base, ['V', 'X']), shortTitle('T'), g1), shortTitle('U'), g2);
    const cur = merged.replace(g1, rrIt('T') + g1).replace(g2, g2 + '\n' + rrIt('V'));
    const root = replacementRepo(crossPlan(), cur, base);
    const res = runRestoreCmd(root, 'G-1');
    const want = replaceBlock(cutBlock(base, shortTitle('X')), shortTitle('U'), g2);
    if (res.status !== 0 || res.fileText !== want) fails.push(`${s}: status ${res.status} ${res.text}\n--- cur\n${cur}\n--- got\n${res.fileText}\n--- want\n${want}`);
  }
  assert.deepEqual(fails, []);
});

test(`retire-restore-completo R-1 restore of a fused group keeps the other group's table and drops its own when the other group's table comes first in the file`, () => {
  const base = fixtureBase();
  const fails = [];
  for (const s of ['spelled', 'mapped']) {
    const g1 = fusedStyles[s](['T', 'V']);
    const g2 = fusedStyles[s](['U', 'X']);
    const root = replacementRepo(crossPlan(), withTables(cutAll(base, ['T', 'U', 'V', 'X']), [g2, g1]), base);
    const res = runRestoreCmd(root, 'G-1');
    if (!(res.status === 1 || (res.status === 0 && res.fileText.includes(g2) && !res.fileText.includes(g1)))) fails.push(`${s}: exit ${res.status}\n${res.fileText}`);
  }
  assert.deepEqual(fails, []);
});

test(`retire-restore-completo R-1 restore of a fused group keeps the other group's table when each table stands where a member other than its group's first stood`, () => {
  // G-1 = T, X (its table where X stood), G-2 = U, V (its table where U stood)
  const plan = [lineRR('P-1', 'T', 'combine G-1'), lineRR('P-2', 'U', 'combine G-2'), lineRR('P-3', 'V', 'combine G-2'), lineRR('P-4', 'X', 'combine G-1')];
  const base = fixtureBase();
  const g1 = `  it.each([['two'], ['five']])('table TX %s', () => {});\n`;
  const g2 = `  it.each([['three'], ['four']])('table UV %s', () => {});\n`;
  const cur = replaceBlock(replaceBlock(cutAll(base, ['T', 'V']), shortTitle('U'), g2), shortTitle('X'), g1);
  const root = replacementRepo(plan, cur, base);
  const res = runRestoreCmd(root, 'G-1');
  assert.ok(res.status === 1 || (res.fileText.includes(g2) && !res.fileText.includes(g1)), `cur:\n${cur}\nexit ${res.status}\n${res.fileText}`);
});

test(`retire-restore-completo AC-2 restore refuses, writing nothing, a fused group whose table reads a top-level name only inside a template interpolation`, () => {
  const plan = [lineRR('P-1', 'T'), lineRR('P-2', 'U', 'combine G-1'), lineRR('P-3', 'V', 'combine G-1')];
  const table = "  it.each([['adds three values'], ['adds four values']])('%s', (n) => { expect(`${n}${SUFFIX}`).toContain('!'); });\n";
  const cur = withTables(cutAll(fixtureBase(), ['T', 'U', 'V']), [table]).replace("from './extra';\n", "from './extra';\nconst SUFFIX = '!';\n");
  const root = replacementRepo(plan, cur);
  const res = runRestoreCmd(root, 'P-1');
  assert.equal(res.status, 1, res.text);
  assert.ok(res.text.includes(`restore refused: G-1 depends on SUFFIX outside the base in ${DEMO_SPEC}`), res.text);
  assert.equal(res.fileText, cur, 'file unchanged');
  assert.deepEqual(res.kept, [], 'nothing kept');
});

// ------------------------------------------------------------------ retire-restore-completo: what a fused table reads
// A top-level name a table holds as text — a template's text, a string inside a `${…}`, a comment, a regex — is
// not read; the same name in code — past a nested brace, a regex, a comment, a division — is.
const uvPlan = () => [lineRR('P-1', 'T'), lineRR('P-2', 'U', 'combine G-1'), lineRR('P-3', 'V', 'combine G-1')];
const suffixTable = (body) => `  it.each([['adds three values'], ['adds four values']])('%s', (n) => {\n${body}\n  });\n`;
const suffixCur = (table, decl = "const SUFFIX = '!';\n") => withTables(cutAll(fixtureBase(), ['T', 'U', 'V']), [table]).replace("from './extra';\n", `from './extra';\n${decl}`);

test(`retire-restore-completo AC-2 restore keeps a fused group whose table holds a top-level name only as text: template text, a string inside an interpolation, a comment, a regex`, () => {
  const table = suffixTable([
    '    // SUFFIX',
    '    /* SUFFIX */',
    "    expect(`${n} SUFFIX`).toBe(`${n} ${'SUFFIX'}`);",
    '    expect(`${n}\nSUFFIX`).toContain(n);',
    "    expect('it\\'s SUFFIX').toMatch(/SUFFIX/);",
  ].join('\n'));
  const root = replacementRepo(uvPlan(), suffixCur(table));
  const res = runRestoreCmd(root, 'P-1');
  assert.equal(res.status, 0, res.text);
  assert.equal(res.fileText, replaceBlock(cutBlock(fixtureBase(), shortTitle('V')), shortTitle('U'), table), 'the table where U stood, T back, no SUFFIX line');
  assert.deepEqual(res.kept, ['P-1']);
});

test(`retire-restore-completo AC-2 restore refuses, writing nothing, a fused group whose table reads a top-level name in code past a nested brace, a regex, a comment or a division`, () => {
  const bodies = [
    '    expect(`${{ k: 1 }.k + SUFFIX}`).toBeTruthy();',
    '    expect(`${n}`).toBe(n + SUFFIX);',
    "    expect(String.raw`${/'/.test(n) ? SUFFIX : ''}`).toBe('');",
    "    expect(/[/]'/.test(n) ? SUFFIX : '').toBe('');",
    '    /* c */ expect(n + SUFFIX).toBeTruthy();',
    '    // c\n    expect(n + SUFFIX).toBeTruthy();',
    '    const range = { of: 4 };\n    const half = range.of / 2;\n    expect(n + SUFFIX).toBe(half);',
    '    const half = 4 / 2; expect(n + SUFFIX).toBe(half);',
    "    const half = '4' / 2; expect(n + SUFFIX).toBe(half);",
  ];
  const fails = [];
  for (const body of bodies) {
    const cur = suffixCur(suffixTable(body));
    const res = runRestoreCmd(replacementRepo(uvPlan(), cur), 'P-1');
    const refused = res.status === 1 && res.text.includes(`restore refused: G-1 depends on SUFFIX outside the base in ${DEMO_SPEC}`);
    if (!refused || res.fileText !== cur || res.kept.length) fails.push(`${body}: exit ${res.status} ${res.text}`);
  }
  assert.deepEqual(fails, []);
});

test(`retire-restore-completo AC-2 restore refuses, writing nothing, a fused group whose table reads a top-level name declared after a template whose interpolation holds a backtick`, () => {
  const cur = suffixCur(suffixTable('    expect(n + SUFFIX).toBeTruthy();'), "const TICK = `${'`'}`; const SUFFIX = '!';\n");
  const root = replacementRepo(uvPlan(), cur);
  const res = runRestoreCmd(root, 'P-1');
  assert.equal(res.status, 1, res.text);
  assert.ok(res.text.includes(`restore refused: G-1 depends on SUFFIX outside the base in ${DEMO_SPEC}`), res.text);
  assert.equal(res.fileText, cur, 'file unchanged');
  assert.deepEqual(res.kept, [], 'nothing kept');
});

// ------------------------------------------------------------------ retire-restore-completo: whose call it is
// A call is a group's when it names its members (or carries a word of each) and no other group's; a call no group
// claims stands in only for the one group that lacks a call, when nothing else could be that group's.
const caseTable = (title, rows) => `  it.each([${rows.join(', ')}])('${title} %s', () => {});\n`;

test(`retire-restore-completo R-1 restore puts a fused group's table in place of the member block left next to it, so the member's title is there once`, () => {
  const base = fixtureBase();
  const table = tableOf(['U', 'V'].map(titleRR));
  const root = replacementRepo(uvPlan(), withTables(cutAll(base, ['T', 'V']), [table]), base);
  const res = runRestoreCmd(root, 'P-1');
  assert.equal(res.status, 0, res.text);
  assert.equal(res.fileText, replaceBlock(cutBlock(base, shortTitle('V')), shortTitle('U'), table), 'the table where U stood, U once');
  assert.deepEqual(res.kept, ['P-1']);
});

test(`retire-restore-completo R-1 restore puts back the one new table no group names for the one fused group that lacks a call`, () => {
  const base = fixtureBase();
  const table = caseTable('case', ['[1]', '[2]']);
  const root = replacementRepo(uvPlan(), withTables(cutAll(base, ['T', 'U', 'V']), [table]), base);
  const res = runRestoreCmd(root, 'P-1');
  assert.equal(res.status, 0, res.text);
  assert.equal(res.fileText, replaceBlock(cutBlock(base, shortTitle('V')), shortTitle('U'), table), 'the table where U stood');
  assert.deepEqual(res.kept, ['P-1']);
});

test(`retire-restore-completo AC-2 restore of another candidate keeps a fused group whose merged test bears a member's title over a new body`, () => {
  const base = fixtureBase();
  const plan = [lineRR('P-1', 'T', 'combine G-1'), lineRR('P-2', 'U', 'combine G-1'), lineRR('P-3', 'V')];
  const merged = "  it('adds two values', () => { expect(2).toBe(2); expect(3).toBe(3); });\n";
  const root = replacementRepo(plan, replaceBlock(cutAll(base, ['U', 'V']), shortTitle('T'), merged), base);
  const res = runRestoreCmd(root, 'P-3');
  assert.equal(res.status, 0, res.text);
  assert.equal(res.fileText, replaceBlock(cutBlock(base, shortTitle('U')), shortTitle('T'), merged), 'the merged test where T stood, V back');
  assert.deepEqual(res.kept, ['P-3']);
});

test(`retire-restore-completo R-1 restore refuses, writing nothing, a fused group still out that more than one call of the file could stand for`, () => {
  const base = fixtureBase();
  const tuPlan = [lineRR('P-1', 'T', 'combine G-1'), lineRR('P-2', 'U', 'combine G-1'), lineRR('P-3', 'V')];
  const allOut = cutAll(base, ['T', 'U', 'V', 'X']);
  const cases = [
    ['two new tables no group names', uvPlan(), withTables(cutAll(base, ['T', 'U', 'V']), [caseTable('case', ['[1]', '[2]']), caseTable('other', ['[3]', '[4]'])]), 'P-1', 'G-1'],
    ['one such table while the restored group lacks a call too', crossPlan(), withTables(allOut, [caseTable('case', ['[1]', '[2]'])]), 'G-1', 'G-2'],
    ['one such test while the group kept a member block', tuPlan, withTables(cutAll(base, ['U', 'V']), ["  it('new case', () => {});\n"]), 'P-3', 'G-1'],
    ['one such table carrying a word of the restored group', crossPlan(), withTables(allOut, [tableOf(['T', 'V'].map(titleRR)), caseTable('case', ["['two']", '[5]'])]), 'G-1', 'G-2'],
    ['two tests each with the word of one member only', uvPlan(), withTables(cutAll(base, ['T', 'U', 'V']), ["  it('counts three items', () => {});\n", "  it('counts four items', () => {});\n"]), 'P-1', 'G-1'],
    ['one table naming the members of two groups', crossPlan(), withTables(allOut, [tableOf(['T', 'U', 'V', 'X'].map(titleRR))]), 'G-2', 'G-1'],
  ];
  const fails = [];
  for (const [what, plan, cur, target, unsure] of cases) {
    const res = runRestoreCmd(replacementRepo(plan, cur, base), target);
    const refused = res.status === 1 && res.text.includes(`restore refused: ${unsure} has no certain replacement in ${DEMO_SPEC}`);
    if (!refused || res.fileText !== cur || res.kept.length) fails.push(`${what}: exit ${res.status} ${res.text}`);
  }
  assert.deepEqual(fails, []);
});

test(`retire-restore-completo R-1 restore refuses a fused group with no call of its own rather than take a base test whose body carries a member's word`, () => {
  const base = fixtureBase().replace("it('adds six values', () => {});", "it('adds six values', () => { expect('two').toBeTruthy(); });");
  const plan = [lineRR('P-1', 'T', 'combine G-1'), lineRR('P-2', 'U', 'combine G-1'), lineRR('P-3', 'V')];
  const cur = cutAll(base, ['T', 'U', 'V']);
  const root = replacementRepo(plan, cur, base);
  const res = runRestoreCmd(root, 'P-3');
  assert.equal(res.status, 1, res.text);
  assert.ok(res.text.includes(`restore refused: G-1 no replacement found in ${DEMO_SPEC}`), res.text);
  assert.equal(res.fileText, cur, 'file unchanged');
  assert.deepEqual(res.kept, [], 'nothing kept');
});

test(`retire-restore-completo R-1 restore of a fused group keeps the other group's table whose rows share with every title the words they all have`, () => {
  const plan = [lineRR('P-1', 'T', 'combine G-1'), lineRR('P-2', 'V', 'combine G-1'), lineRR('P-3', 'X', 'combine G-2'), lineRR('P-4', 'Y', 'combine G-2')];
  const base = fixtureBase();
  const g1 = fusedStyles.mapped(['T', 'V']);
  const g2 = fusedStyles.mapped(['X', 'Y']);
  const root = replacementRepo(plan, withTables(cutAll(base, ['T', 'V', 'X', 'Y']), [g1, g2]), base);
  const res = runRestoreCmd(root, 'G-2');
  assert.equal(res.status, 0, res.text);
  assert.equal(res.fileText, replaceBlock(cutBlock(base, shortTitle('V')), shortTitle('T'), g1), "G-1's table where T stood, G-2's table gone");
  assert.deepEqual(res.kept, ['P-3', 'P-4']);
});

test(`retire-restore-completo R-1 restore refuses, writing nothing, a fused group still out whose only lead is a test outside the plan changed to carry a member's word`, () => {
  const base = fixtureBase();
  const changed = "  it('adds five values', () => { expect('three').toBeTruthy(); });\n";
  const fails = [];
  for (const extra of [[], [caseTable('case', ['[1]', '[2]'])]]) {
    const cur = withTables(replaceBlock(cutAll(base, ['T', 'U', 'V']), shortTitle('X'), changed), extra);
    const res = runRestoreCmd(replacementRepo(uvPlan(), cur, base), 'P-1');
    const refused = res.status === 1 && res.text.includes(`restore refused: G-1 has no certain replacement in ${DEMO_SPEC}`);
    if (!refused || res.fileText !== cur || res.kept.length) fails.push(`${extra.length} new table(s): exit ${res.status} ${res.text}`);
  }
  assert.deepEqual(fails, []);
});

test(`retire-restore-completo R-1 restore of a fused group keeps the other group's table whose code, not its text, holds a word of the restored group's member`, () => {
  const base = fixtureBase();
  const g1 = fusedStyles.spelled(['T', 'V']);
  const g2 = "  it.each([['three'], ['five']])('table UX %s', (n) => { const two = n; expect(two).toBe(n); });\n";
  const root = replacementRepo(crossPlan(), withTables(cutAll(base, ['T', 'U', 'V', 'X']), [g1, g2]), base);
  const res = runRestoreCmd(root, 'G-1');
  assert.equal(res.status, 0, res.text);
  assert.equal(res.fileText, replaceBlock(cutBlock(base, shortTitle('X')), shortTitle('U'), g2), "G-2's table where U stood, G-1's table gone");
  assert.deepEqual(res.kept, ['P-1', 'P-3']);
});
