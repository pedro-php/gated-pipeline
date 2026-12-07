// Feature dedupe-redundant-tests — hardening of test-dedupe.mjs after the
// preflight: a removed test still alive afterwards is a problem of the
// evidence (AC-14); a Stryker run of the tool takes the package's run mark,
// refuses a live one and puts back what a dead one left (AC-21); every run's
// minutes count against the budget, and measure refuses a new batch once it is
// spent (AC-21). The CLI cases run the hook in a throwaway git repo (its own
// heavy queue under HEAVY_SLOT_DIR) where no test runner is installed, so a run
// that gets past the guards fails at its coverage step.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/test-dedupe-hardening.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkEvidence } from './test-dedupe.mjs';
import { pidStartOf } from './heavy-slot.mjs';
import { ROOMY_MEMINFO } from './heavy-kit.mjs';

const HOOK = fileURLToPath(new URL('./test-dedupe.mjs', import.meta.url));
const PKG = 'server';
const FILE = `${PKG}/src/a/x.spec.ts`;
const SOURCE = 'export const x = 1;\n';
const tkey = (name) => `${FILE} › ${name}`;
const mkey = (line) => JSON.stringify([`${PKG}/src/a/x.ts`, line, 1, line, 2, 'ConditionalExpression', 'true']);

const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});
const tempDir = (prefix) => {
  const d = mkdtempSync(join(tmpdir(), prefix));
  temps.push(d);
  return d;
};

// ------------------------------------------------------------------ AC-14

function evidence() {
  const loc = (before, after) => ({ before: { testLoc: before, srcLoc: 50 }, after: { testLoc: after, srcLoc: 50 } });
  return {
    budgetMinutes: 1800,
    fileCap: 60,
    packages: { server: loc(100, 91), frontend: loc(100, 100), socket: loc(100, 100) },
    skipped: [],
    batches: [
      {
        pkg: PKG,
        subject: 'src/a/x',
        verified: true,
        mutatedFiles: 3,
        spentBeforeMinutes: 0,
        minutes: 10,
        reverted: false,
        reason: null,
        lost: [],
        coverageDrops: [],
        countProblems: [],
        afterTests: [tkey('t1')],
        entries: [
          { file: FILE, test: 't2', action: 'removed', twins: [tkey('t1')], kills: 2, ids: [], axis: null, deltaLines: -9 },
        ],
      },
    ],
  };
}

test('AC-14: a removed test whose key is still in afterTests is a problem of the evidence', () => {
  const ev = evidence();
  assert.deepEqual(checkEvidence(ev), [], 'the base is clean');
  ev.batches[0].afterTests.push(tkey('t2'));
  assert.deepEqual(checkEvidence(ev), [`removed but still present afterwards: ${tkey('t2')}`]);
});

test('AC-14: a merged test whose old key is still in afterTests is not that problem (the .each row may keep the name)', () => {
  const ev = evidence();
  Object.assign(ev.batches[0].entries[0], { action: 'merged' });
  ev.batches[0].afterTests.push(tkey('t2'));
  assert.deepEqual(checkEvidence(ev), []);
});

// ------------------------------------------------------------------ AC-21

function repo() {
  const root = tempDir('test-dedupe-hard-');
  mkdirSync(join(root, '.claude'), { recursive: true });
  const r = spawnSync('git', ['init', '-q'], { cwd: root, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  mkdirSync(join(root, PKG, 'src', 'a'), { recursive: true });
  writeFileSync(join(root, FILE), "it('t1', () => {});\nit('t2', () => {});\n");
  writeFileSync(join(root, PKG, 'src', 'a', 'x.ts'), SOURCE);
  mkdirSync(join(root, PKG, 'reports', 'mutation', 'dedupe'), { recursive: true });
  return root;
}

const dedupeDir = (root, pkg = PKG) => join(root, pkg, 'reports', 'mutation', 'dedupe');
const measureFile = (root) => join(dedupeDir(root), 'src__a__x@measure.json');
const spentFile = (root, pkg = PKG) => join(dedupeDir(root, pkg), '@spent.json');
const markFile = (root) => join(root, PKG, '.stryker-tmp', 'gate-run.json');
const backupFile = (root) => join(root, PKG, '.stryker-tmp', 'gate-backup.json');

function run(root, args) {
  // Roomy fake meminfo: the run's heavy slot admits by free memory
  // (heavy-step-oom-auto-resume AC-7), which must not depend on the host's RAM.
  const env = {
    ...process.env,
    HEAVY_SLOT_DIR: tempDir('test-dedupe-heavy-'),
    HEAVY_SLOT_ID: '',
    HEAVY_MEMINFO: ROOMY_MEMINFO,
  };
  return spawnSync(process.execPath, [HOOK, ...args], { cwd: root, encoding: 'utf8', env, timeout: 120000 });
}

function measurement(over = {}) {
  return {
    pkg: PKG,
    subject: 'src/a/x',
    minutes: 5,
    skipped: null,
    failed: false,
    testFiles: [FILE],
    testFileLines: { [FILE]: 2 },
    coveredFiles: [`${PKG}/src/a/x.ts`],
    mutatedFiles: [`${PKG}/src/a/x.ts`],
    before: { mutants: { [mkey(1)]: 'Killed' }, coverage: {}, tests: { [FILE]: 2 } },
    kills: { [tkey('t1')]: [mkey(1)], [tkey('t2')]: [mkey(1)] },
    unattributed: [],
    coversUnattributed: [],
    files: { [FILE]: { readsSourceAsText: false, callsSpecRows: false } },
    testFacts: {},
    ...over,
  };
}

// A mark held by this test process: alive, and never the hook's own pid.
function liveMark(root) {
  mkdirSync(join(root, PKG, '.stryker-tmp'), { recursive: true });
  writeFileSync(markFile(root), JSON.stringify({ pid: process.pid, pidStart: pidStartOf(process.pid) }));
}

test('AC-21: measure is refused, exit 2, while another live Stryker run holds the package — nothing measured, the mark kept', () => {
  const root = repo();
  liveMark(root);
  const r = run(root, ['measure', PKG, 'src/a/x']);
  assert.equal(r.status, 2, r.stderr);
  assert.match(r.stderr, new RegExp(`live Stryker run in ${PKG} \\(pid ${process.pid}\\)`));
  assert.ok(!existsSync(measureFile(root)), 'no measurement written');
  assert.equal(JSON.parse(readFileSync(markFile(root), 'utf8')).pid, process.pid);
});

test('AC-21: verify is refused, exit 2, while another live Stryker run holds the package — nothing recorded', () => {
  const root = repo();
  writeFileSync(measureFile(root), JSON.stringify(measurement()));
  liveMark(root);
  const ev = join(root, 'ev.json');
  const r = run(root, ['verify', PKG, 'src/a/x', '--evidence', ev]);
  assert.equal(r.status, 2, r.stderr);
  assert.match(r.stderr, new RegExp(`live Stryker run in ${PKG} \\(pid ${process.pid}\\)`));
  assert.ok(!existsSync(ev), 'no evidence written');
});

test('AC-21: what a dead run left instrumented is put back from its backup before measure runs', () => {
  const root = repo();
  const target = join(root, PKG, 'src', 'a', 'x.ts');
  writeFileSync(target, '// @ts-nocheck\nfunction stryMutAct_9fa48() {}\nexport const x = 1;\n');
  mkdirSync(join(root, PKG, '.stryker-tmp'), { recursive: true });
  writeFileSync(backupFile(root), JSON.stringify({ 'src/a/x.ts': SOURCE }));
  writeFileSync(markFile(root), JSON.stringify({ pid: 2147483646, pidStart: 1 }));
  run(root, ['measure', PKG, 'src/a/x']);
  assert.equal(readFileSync(target, 'utf8'), SOURCE);
  assert.ok(!existsSync(backupFile(root)), 'the dead backup is gone');
});

test('AC-21: measure refuses a new batch, exit 2, once the minutes of every package reach the budget', () => {
  const root = repo();
  mkdirSync(dedupeDir(root, 'socket'), { recursive: true });
  writeFileSync(spentFile(root, 'socket'), JSON.stringify([{ subject: 'src/http', command: 'measure', minutes: 1000 }]));
  writeFileSync(spentFile(root), JSON.stringify([{ subject: 'src/b/y', command: 'verify', minutes: 800 }]));
  const r = run(root, ['measure', PKG, 'src/a/x']);
  assert.equal(r.status, 2, r.stderr);
  assert.match(r.stderr, /budget spent \(1800 ≥ 1800 min\)/);
  assert.ok(!existsSync(measureFile(root)), 'no measurement written');
});

test('AC-21: a measure whose run failed still adds its minutes to the spent tally of its package', () => {
  const root = repo();
  const r = run(root, ['measure', PKG, 'src/a/x']);
  assert.equal(r.status, 2, r.stderr);
  assert.ok(existsSync(spentFile(root)), 'the tally is written');
  const spent = JSON.parse(readFileSync(spentFile(root), 'utf8'));
  assert.equal(spent.length, 1);
  assert.equal(spent[0].subject, 'src/a/x');
  assert.equal(spent[0].command, 'measure');
  assert.ok(Number.isFinite(spent[0].minutes) && spent[0].minutes >= 0, JSON.stringify(spent));
});

test('AC-21: a verify whose run failed still adds its minutes to the spent tally of its package', () => {
  const root = repo();
  writeFileSync(measureFile(root), JSON.stringify(measurement()));
  const r = run(root, ['verify', PKG, 'src/a/x', '--evidence', join(root, 'ev.json')]);
  assert.equal(r.status, 2, r.stderr);
  assert.ok(existsSync(spentFile(root)), 'the tally is written');
  const spent = JSON.parse(readFileSync(spentFile(root), 'utf8'));
  assert.deepEqual(spent.map((s) => [s.subject, s.command]), [['src/a/x', 'verify']]);
});

test('AC-21: verify takes the batch\'s spent-before from its measure, and a batch measured past the budget is not analysed, exit 2', () => {
  const root = repo();
  writeFileSync(measureFile(root), JSON.stringify(measurement({ spentBeforeMinutes: 1800 })));
  const ev = join(root, 'ev.json');
  const r = run(root, ['verify', PKG, 'src/a/x', '--evidence', ev]);
  assert.equal(r.status, 2, r.stderr);
  const recorded = JSON.parse(readFileSync(ev, 'utf8'));
  assert.deepEqual(recorded.skipped.map((s) => s.reason), ['budget spent (1800 ≥ 1800 min)']);
});
