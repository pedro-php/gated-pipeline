// Feature dedupe-redundant-tests, AC-21 — the CLI paths of test-dedupe.mjs
// that run no Stryker: `pick` over a recorded measurement, `verify` recording
// a batch that was not analysed or met a spent budget, `ledger` keeping the
// OKF frontmatter of its output. The Stryker paths are proven by the real run
// (AC-15). Each case runs the hook in a throwaway root (`.claude/` marks it).
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/test-dedupe-cli.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ledgerMarkdown, checkEvidence } from './test-dedupe.mjs';

const HOOK = fileURLToPath(new URL('./test-dedupe.mjs', import.meta.url));
const PKG = 'server';
const FILE = `${PKG}/src/a/x.spec.ts`;
const tkey = (name) => `${FILE} › ${name}`;
const mkey = (line) => JSON.stringify([`${PKG}/src/a/x.ts`, line, 1, line, 2, 'ConditionalExpression', 'true']);

const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

function repo() {
  const root = mkdtempSync(join(tmpdir(), 'test-dedupe-cli-'));
  temps.push(root);
  mkdirSync(join(root, '.claude'), { recursive: true });
  mkdirSync(join(root, PKG, 'reports', 'mutation', 'dedupe'), { recursive: true });
  return root;
}

const measureFile = (root, name) => join(root, PKG, 'reports', 'mutation', 'dedupe', `${name}@measure.json`);

function measurement(over = {}) {
  return {
    pkg: PKG,
    subject: 'src/a/x',
    minutes: 5,
    skipped: null,
    failed: false,
    testFiles: [FILE],
    testFileLines: { [FILE]: 30 },
    coveredFiles: [`${PKG}/src/a/x.ts`],
    mutatedFiles: [`${PKG}/src/a/x.ts`],
    before: { mutants: { [mkey(1)]: 'Killed' }, coverage: {}, tests: { [FILE]: 3 } },
    kills: { [tkey('t1')]: [mkey(1)], [tkey('t2')]: [mkey(1)], [tkey('t3')]: [mkey(2)] },
    unattributed: [],
    coversUnattributed: [],
    files: { [FILE]: { readsSourceAsText: false, callsSpecRows: false } },
    testFacts: {
      [tkey('t1')]: { ids: [], deltaLines: -4, axis: null },
      [tkey('t2')]: { ids: ['AC-9'], deltaLines: -6, axis: null },
    },
    ...over,
  };
}

const run = (root, args) => spawnSync(process.execPath, [HOOK, ...args], { cwd: root, encoding: 'utf8', timeout: 60000 });

// t2 visits first (descending key) but is the only test naming AC-9: t1 leaves.
test('AC-21: pick over a recorded measurement writes the plan of pickRedundant — removals, twins, entries — and exits 0', () => {
  const root = repo();
  writeFileSync(measureFile(root, 'src__a__x'), JSON.stringify(measurement()));
  const r = run(root, ['pick', PKG, 'src/a/x']);
  assert.equal(r.status, 0, r.stderr);
  const plan = JSON.parse(readFileSync(join(root, PKG, 'reports', 'mutation', 'dedupe', 'src__a__x@pick.json'), 'utf8'));
  assert.deepEqual(JSON.parse(r.stdout), plan);
  assert.deepEqual(plan.removed, [tkey('t1')]);
  assert.deepEqual(plan.entries, [
    { file: FILE, test: 't1', action: 'removed', twins: [tkey('t2')], kills: 1, ids: [], axis: null, deltaLines: -4 },
  ]);
});

test('AC-21: pick and verify with no measurement of the subject exit 2 and write nothing', () => {
  const root = repo();
  const ev = join(root, 'ev.json');
  assert.equal(run(root, ['pick', PKG, 'src/a/x']).status, 2);
  assert.equal(run(root, ['verify', PKG, 'src/a/x', '--evidence', ev]).status, 2);
  assert.ok(!existsSync(ev));
});

test('AC-21: verify of a measure that was not analysed records the "não analisado" item and the line counts of the four packages, exit 0', () => {
  const root = repo();
  writeFileSync(measureFile(root, 'src__a__x'), JSON.stringify(measurement({ skipped: 'acima do teto (61 > 60)' })));
  const ev = join(root, 'ev.json');
  const r = run(root, ['verify', PKG, 'src/a/x', '--evidence', ev]);
  assert.equal(r.status, 0, r.stderr);
  const evidence = JSON.parse(readFileSync(ev, 'utf8'));
  assert.deepEqual(evidence.skipped, [{ pkg: PKG, subject: 'src/a/x', reason: 'acima do teto (61 > 60)' }]);
  assert.deepEqual(evidence.batches, []);
  assert.deepEqual(Object.keys(evidence.packages).sort(), ['frontend', 'mobile', 'server', 'socket']);
  assert.deepEqual(checkEvidence(evidence), []);
});

test('AC-21: verify with the budget already spent by the other batches records the batch as not analysed and exits 2', () => {
  const root = repo();
  writeFileSync(measureFile(root, 'src__a__x'), JSON.stringify(measurement()));
  const ev = join(root, 'ev.json');
  const spent = {
    pkg: PKG,
    subject: 'src/b/y',
    verified: true,
    mutatedFiles: 2,
    spentBeforeMinutes: 0,
    minutes: 1800,
    reverted: false,
    reason: null,
    lost: [],
    coverageDrops: [],
    countProblems: [],
    afterTests: [],
    entries: [],
  };
  writeFileSync(ev, JSON.stringify({ budgetMinutes: 1800, fileCap: 60, packages: {}, skipped: [], batches: [spent] }));
  const r = run(root, ['verify', PKG, 'src/a/x', '--evidence', ev]);
  assert.equal(r.status, 2, r.stderr);
  const evidence = JSON.parse(readFileSync(ev, 'utf8'));
  assert.deepEqual(evidence.skipped.map((s) => [s.subject, s.reason]), [['src/a/x', 'orçamento gasto (1800 ≥ 1800 min)']]);
  assert.deepEqual(evidence.batches, [spent]);
});

test('AC-21: verify with a cut evidence JSON exits 2 and leaves the file as it was', () => {
  const root = repo();
  writeFileSync(measureFile(root, 'src__a__x'), JSON.stringify(measurement({ skipped: 'sem arquivo mutado' })));
  const ev = join(root, 'ev.json');
  writeFileSync(ev, '{"budgetMinutes": 1800, "batc');
  assert.equal(run(root, ['verify', PKG, 'src/a/x', '--evidence', ev]).status, 2);
  assert.equal(readFileSync(ev, 'utf8'), '{"budgetMinutes": 1800, "batc');
});

test('AC-21: ledger keeps the OKF frontmatter already at the top of --out and puts ledgerMarkdown below it', () => {
  const root = repo();
  const evidence = {
    budgetMinutes: 1800,
    fileCap: 60,
    packages: {},
    skipped: [{ pkg: PKG, subject: 'src/b/y', reason: 'acima do teto (61 > 60)' }],
    batches: [],
  };
  const ev = join(root, 'ev.json');
  const out = join(root, 'livro.md');
  writeFileSync(ev, JSON.stringify(evidence));
  const front = '---\ntype: Report\ntitle: "Livro"\n---\n';
  writeFileSync(out, `${front}\ntexto antigo\n`);
  const r = run(root, ['ledger', '--evidence', ev, '--out', out]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(readFileSync(out, 'utf8'), `${front}\n${ledgerMarkdown(evidence)}`);
});
