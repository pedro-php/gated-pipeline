// Item logout-cliente-morto-e-agenda-e2e AC-3, R-2, R-3, R-5, R-6, R-7: when the e2e step of
// the mechanic does not end well, the gate saves the whole scrubbed output and a copy of
// e2e/test-results into its own folder of the state out dir, and the FACTS name the failed
// tests and the path.
// Run: node --test .claude/hooks/gate-mechanic-e2e-evidence.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scrubEnv, tmp } from './heavy-kit.mjs';
import { flowRepo, startOwner, exitOf, cleanup as cleanupGate } from './heavy-preempt-gate-kit.mjs';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { chmodSync } from 'node:fs';

const require = createRequire(import.meta.url);
const { specRows } = require('../../spec-rows/load.cjs');
const HERE = dirname(fileURLToPath(import.meta.url));
const REAL_ROOT = join(HERE, '..', '..');
const SLUG = 'logout-cliente-morto-e-agenda-e2e';

// Names added by this item; imported dynamically, a missing name is an assertion, not a SyntaxError.
const mech = await import('./gate-mechanic.mjs');
const need = (name) => assert.equal(typeof mech[name], 'function', `gate-mechanic.mjs exports ${name}`);

// ---- cell readers: the row's own words, mapped to behaviour
const bt = (cell) => [...cell.matchAll(/`([^`]*)`/g)].map((m) => m[1]);
const exitOfCell = (cell) => {
  const m = cell.match(/^exit (\d+)/);
  if (m) return m[1];
  return /morto por timeout/.test(cell) ? 'kill' : '0';
};
const failedCountOfCell = (cell) => {
  if (/sem `failed`/.test(cell)) return 0;
  const m = cell.match(/(\d+) testes/);
  if (m) return Number(m[1]);
  return /um (teste|`✘`)/.test(cell) ? 1 : 0;
};
const resultsOfCell = (cell) => (/anterior/.test(cell) ? 'old' : /desta/.test(cell) ? 'fresh' : 'none');
const listedLogs = (cell) => (cell === 'nenhum' ? [] : bt(cell).filter((t) => t.includes('/')));
const intactDirs = (cell) => (cell === 'nenhum' ? [] : bt(cell).filter((t) => !t.includes('/')));

const caseName = (ex, i) => `[chromium] › tests/${ex}.spec.ts:10:5 › suite › case-${ex}-${String(i).padStart(2, '0')}`;
function e2eOutput({ ex, failed, partial, build }) {
  const lines = ['Running e2e', '  ✔  1 [chromium] › tests/ok.spec.ts:3:1 › suite › fine (1.0s)'];
  if (partial) lines.push(`PARTIAL-MARK-${ex}`);
  if (build) lines.push('Error: build failed: cannot compile the web image');
  for (let i = 0; i < failed; i++) lines.push(`  ✘  ${i + 2} ${caseName(ex, i)} (3.2s)`);
  // A run killed by timeout never reaches the reporter's end: no `N failed` summary, no `N passed` trailer.
  if (partial) return lines.join('\n') + '\n';
  if (failed > 0) {
    lines.push('', `  ${failed} failed`);
    for (let i = 0; i < failed; i++) lines.push(`    ${caseName(ex, i)}`);
  }
  lines.push('  1 passed (10s)');
  return lines.join('\n') + '\n';
}

// ---- the mechanic fixture: a validation repo, `--scope all`, a fake scripts/e2e/run.mjs
let repo = null;
after(() => {
  if (repo) cleanupGate(repo);
});
const fakeRun = `import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
const o = process.env;
if (o.FAKE_E2E_RESULTS === 'fresh') {
  mkdirSync('e2e/test-results', { recursive: true });
  writeFileSync('e2e/test-results/' + o.FAKE_E2E_MARK + '.txt', 'trace');
}
const finish = () => {
  if (o.FAKE_E2E_EXIT === 'kill') process.kill(process.pid, 'SIGKILL');
  process.exit(Number(o.FAKE_E2E_EXIT));
};
process.stdout.write(readFileSync(o.FAKE_E2E_OUT_FILE, 'utf8'), finish);
`;
function fixture() {
  if (repo) return repo;
  scrubEnv();
  repo = flowRepo('mechanic');
  mkdirSync(join(repo.root, 'scripts', 'e2e'), { recursive: true });
  writeFileSync(join(repo.root, 'scripts', 'e2e', 'run.mjs'), fakeRun);
  return repo;
}
const outDir = (root) => join(root, '.claude', 'state', 'out');
const evidenceDir = (root) => join(outDir(root), 'e2e-evidence');
const filesUnder = (dir) =>
  !existsSync(dir) || !statSync(dir).isDirectory()
    ? []
    : readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? filesUnder(join(dir, e.name)).map((f) => `${e.name}/${f}`) : [e.name]));

// One mechanic run on the shared fixture. `fresh` clears the previous case first.
async function mechanicRun({ output, exit, results, mark, tweak, fresh = true }) {
  const r = fixture();
  if (fresh) {
    rmSync(evidenceDir(r.root), { recursive: true, force: true });
    rmSync(join(r.root, 'e2e', 'test-results'), { recursive: true, force: true });
  }
  if (results === 'old') {
    mkdirSync(join(r.root, 'e2e', 'test-results'), { recursive: true });
    const f = join(r.root, 'e2e', 'test-results', 'old-run.txt');
    writeFileSync(f, 'old');
    const past = Date.now() / 1000 - 86400;
    utimesSync(f, past, past);
    utimesSync(join(r.root, 'e2e', 'test-results'), past, past);
  }
  if (tweak) tweak(r.root);
  const outFile = join(r.root, 'fake-e2e-output.txt');
  writeFileSync(outFile, output);
  const owner = startOwner(r, 'mechanic', { FAKE_E2E_EXIT: exit, FAKE_E2E_RESULTS: results, FAKE_E2E_MARK: mark, FAKE_E2E_OUT_FILE: outFile }, ['--scope', 'all']);
  const exited = await exitOf(owner, 240000);
  assert.ok(exited, `the mechanic exits: ${owner.stderr().slice(-1200)}`);
  const factsFile = mech.factsFilePath(r.root, 1);
  const facts = `${owner.stdout()}\n${existsSync(factsFile) ? readFileSync(factsFile, 'utf8') : ''}`;
  return { root: r.root, code: owner.code, stdout: owner.stdout(), stderr: owner.stderr(), facts };
}
const logOf = (root, rel) => readFileSync(join(evidenceDir(root), rel), 'utf8');

// ---- AC-3: one test per approved row
for (const row of specRows('logout-cliente-morto-e-agenda-e2e', 'AC-3')) {
  test(`${SLUG} AC-3.${row.ex}: ${row['saída do passo e2e']} (${row['execução na rodada']}, test-results ${row['test-results']})`, { timeout: 600000 }, async () => {
    need('saveE2eEvidence');
    need('failedE2eTests');
    const ex = row.ex;
    const exitKind = exitOfCell(row['saída do passo e2e']);
    const results = resultsOfCell(row['test-results']);
    const failed = failedCountOfCell(row['saída do passo e2e']);
    const output = e2eOutput({
      ex,
      failed,
      partial: /parcial/.test(row['saída do passo e2e']) || /parcial/.test(row['esperado: log']),
      build: /build/.test(row['saída do passo e2e']),
    });
    const recordingFails = /gravação da evidência falha/.test(row['saída do passo e2e']);
    const mark = `mark-${ex}`;
    const args = { output, exit: exitKind, results, mark, tweak: recordingFails ? (root) => { mkdirSync(outDir(root), { recursive: true }); writeFileSync(evidenceDir(root), 'a regular file'); } : undefined };

    let run = await mechanicRun(args);
    let r1Log = null;
    if (/2ª/.test(row['execução na rodada'])) {
      r1Log = existsSync(join(evidenceDir(run.root), 'r1-1', 'output.log')) ? logOf(run.root, 'r1-1/output.log') : null;
      run = await mechanicRun({ ...args, fresh: false });
    }
    const { root, facts } = run;

    // esperado: log
    const logs = listedLogs(row['esperado: log']);
    if (logs.length === 0) {
      assert.deepEqual(filesUnder(evidenceDir(root)).filter((f) => f.endsWith('output.log')), [], 'no output.log written');
    }
    for (const l of logs) {
      assert.ok(existsSync(join(evidenceDir(root), l)), `${l} exists under e2e-evidence`);
      const text = logOf(root, l);
      if (/parcial/.test(row['esperado: log'])) assert.ok(text.includes(`PARTIAL-MARK-${ex}`), 'the partial output is in the log');
      if (failed > 0) assert.ok(text.includes(caseName(ex, 0)), 'the log holds the failed test');
    }
    for (const d of intactDirs(row['esperado: log'])) {
      assert.ok(existsSync(join(evidenceDir(root), d, 'output.log')), `${d} is still there`);
      assert.equal(logOf(root, `${d}/output.log`), r1Log, `${d} is intact`);
    }

    // esperado: cópia
    const copied = logs.flatMap((l) => filesUnder(join(evidenceDir(root), dirname(l))).filter((f) => f !== 'output.log'));
    if (row['esperado: cópia'] === 'sim') assert.ok(copied.some((f) => f.endsWith(`${mark}.txt`)), `the test-results file is copied: ${copied}`);
    else assert.deepEqual(copied, [], 'nothing of test-results is copied');

    // esperado: FACTS
    const cell = row['esperado: FACTS'];
    if (/como hoje/.test(cell)) {
      assert.equal(run.code, Number(exitKind), 'the e2e step ended by memory ends the mechanic with its exit');
      assert.equal(run.stdout, '', 'no FACTS printed');
      return;
    }
    if (/sem linha de evidência/.test(cell)) {
      assert.ok(!facts.includes('e2e-evidence'), 'no evidence line in the FACTS');
      return;
    }
    const evidenceLine = bt(cell).find((t) => t.includes('<motivo>'));
    if (evidenceLine) {
      assert.ok(facts.includes(evidenceLine.split('<motivo>')[0]), `FACTS carry the prefix of: ${evidenceLine}`);
      assert.equal(run.code, 1, 'the e2e (hence the mechanic) stays failed');
      return;
    }
    const pathDir = dirname(logs[0]);
    if (/caminho/.test(cell)) assert.ok(facts.includes(`e2e-evidence/${pathDir}`), `FACTS cite the path of ${pathDir}`);
    for (const t of bt(cell).filter((x) => !x.startsWith('r1-'))) {
      if (t.startsWith('+')) assert.ok(facts.includes(t), `FACTS carry ${t}`);
      else assert.ok(facts.includes(t), `FACTS carry ${t}`);
    }
    if (/20 nomes/.test(cell)) {
      const shown = Array.from({ length: failed }, (_, i) => caseName(ex, i)).filter((n) => facts.includes(n));
      assert.equal(shown.length, Number(cell.match(/(\d+) nomes/)[1]), 'exactly that many names');
    } else if (/nome do teste/.test(cell)) {
      assert.ok(facts.includes(caseName(ex, 0)), 'FACTS name the failed test');
    }
  });
}

// ---- one rich run for R-2, R-6 (mechanic side) and the whole-output requirement
const HOME = '/home/lia-sintetica';
const SECRET = 'SECRET-ERROR-TEXT-7d1c';
let rich = null;
async function richRun() {
  if (rich) return rich;
  const r = fixture();
  const filler = Array.from({ length: 40000 }, (_, i) => `progress line ${i} ........................................`).join('\n');
  const output = [
    'WHOLE-OUTPUT-START-MARKER',
    `cwd ${r.root} and ${HOME}/proj and /home/zeca/work/app`,
    `  ✘  1 [chromium] › ${r.root}/tests/a.spec.ts:10:5 › ${HOME}/suite › R2NAME (3.2s)`,
    `Error: ${SECRET}`,
    filler,
    '',
    '  1 failed',
    `    [chromium] › ${r.root}/tests/a.spec.ts:10:5 › ${HOME}/suite › R2NAME`,
    '',
  ].join('\n');
  assert.ok(output.length > 2_000_000, 'the output is much longer than any tail');
  rich = await mechanicRun({ output, exit: '1', results: 'fresh', mark: 'rich' });
  return rich;
}
const lineOfName = (facts) => facts.split('\n').filter((l) => l.includes('R2NAME') || l.includes('e2e-evidence'));

test(`${SLUG} AC-3: the log keeps the whole output, not the tail`, { timeout: 600000 }, async () => {
  const run = await richRun();
  assert.ok(existsSync(join(evidenceDir(run.root), 'r1-1', 'output.log')), 'output.log exists');
  assert.ok(logOf(run.root, 'r1-1/output.log').includes('WHOLE-OUTPUT-START-MARKER'), 'the start of the output is in the log');
});

test(`${SLUG} R-2: no machine path in output.log or the FACTS, not even inside a test name (mechanic)`, { timeout: 600000 }, async () => {
  const run = await richRun();
  assert.ok(existsSync(join(evidenceDir(run.root), 'r1-1', 'output.log')), 'output.log exists');
  const log = logOf(run.root, 'r1-1/output.log');
  for (const p of [run.root, HOME, '/home/zeca']) {
    assert.ok(!log.includes(p), `output.log has no ${p}`);
    for (const l of lineOfName(run.facts)) assert.ok(!l.includes(p), `FACTS line has no ${p}: ${l}`);
  }
  assert.ok(log.includes('R2NAME'), 'the test name stays, scrubbed');
  assert.ok(run.facts.includes('R2NAME'), 'the FACTS name the test');
});

test(`${SLUG} R-6: the error text stays in output.log and never reaches the FACTS (mechanic)`, { timeout: 600000 }, async () => {
  const run = await richRun();
  assert.ok(existsSync(join(evidenceDir(run.root), 'r1-1', 'output.log')), 'output.log exists');
  assert.ok(logOf(run.root, 'r1-1/output.log').includes(`Error: ${SECRET}`), 'the error is in the log');
  assert.ok(!run.facts.includes(SECRET), 'the FACTS carry names and path only');
});

// ---- direct calls
const directRoot = () => {
  const root = tmp('e2e-evidence-direct-');
  mkdirSync(outDir(root), { recursive: true });
  return root;
};
const mkEvidence = (root, names) => {
  for (const n of names) {
    mkdirSync(join(evidenceDir(root), n), { recursive: true });
    writeFileSync(join(evidenceDir(root), n, 'output.log'), n);
  }
};
const kept = (root) => readdirSync(evidenceDir(root)).sort();

test(`${SLUG} R-2: saveE2eEvidence scrubs the root and the home from output.log`, () => {
  need('saveE2eEvidence');
  const root = directRoot();
  const res = mech.saveE2eEvidence({ root, round: 1, output: `at ${root}/e2e/a.spec.ts\nin ${HOME}/x and /home/zeca/y\nok\n`, startedAt: Date.now() });
  assert.equal(res.error ?? null, null);
  const log = readFileSync(join(res.dir, 'output.log'), 'utf8');
  for (const p of [root, HOME, '/home/zeca']) assert.ok(!log.includes(p), `no ${p}`);
  assert.ok(log.includes('ok'));
});

test(`${SLUG} R-3: the next free n of the round, numeric order, prune to the 5 most recent after writing`, () => {
  need('saveE2eEvidence');
  const root = directRoot();
  mkEvidence(root, ['r1-3', 'r1-10', 'r1-1', 'r2-1', 'r1-9', 'r1-2', 'r1-8', 'r1-5', 'r1-4', 'r1-7', 'r1-6']);
  writeFileSync(join(outDir(root), 'facts-round-1.md'), 'facts');
  mkdirSync(join(outDir(root), 'sibling-dir'), { recursive: true });
  writeFileSync(join(outDir(root), 'sibling-dir', 'f.txt'), 'x');
  const a = mech.saveE2eEvidence({ root, round: 1, output: 'one', startedAt: Date.now() });
  assert.equal(basename(a.dir), 'r1-11', 'r1-10 is the highest of round 1');
  assert.deepEqual(kept(root), ['r1-10', 'r1-11', 'r1-8', 'r1-9', 'r2-1'], '5 most recent by (round, n) numeric');
  const b = mech.saveE2eEvidence({ root, round: 2, output: 'two', startedAt: Date.now() });
  assert.equal(basename(b.dir), 'r2-2');
  assert.deepEqual(kept(root), ['r1-10', 'r1-11', 'r2-1', 'r2-2'].concat('r1-9').sort(), 'r2-1 is newer than r1-11');
  assert.ok(existsSync(join(outDir(root), 'facts-round-1.md')), 'a sibling file survives');
  assert.ok(existsSync(join(outDir(root), 'sibling-dir', 'f.txt')), 'a sibling dir survives');
});

test(`${SLUG} R-3: a write that happens with more than 5 present keeps the new one`, () => {
  need('saveE2eEvidence');
  const root = directRoot();
  mkEvidence(root, ['r1-1', 'r1-2', 'r1-3', 'r1-4', 'r1-5', 'r1-6', 'r1-7', 'r1-8']);
  const res = mech.saveE2eEvidence({ root, round: 1, output: 'new', startedAt: Date.now() });
  assert.equal(basename(res.dir), 'r1-9');
  assert.deepEqual(kept(root), ['r1-5', 'r1-6', 'r1-7', 'r1-8', 'r1-9']);
  assert.equal(readFileSync(join(res.dir, 'output.log'), 'utf8'), 'new');
});

test(`${SLUG} R-5: test-results is of this execution when its mtime is not before the step start`, () => {
  need('saveE2eEvidence');
  const t = Math.floor(Date.now() / 1000) * 1000 - 60000;
  for (const [delta, expected] of [[1000, false], [0, true], [-1000, true]]) {
    const root = directRoot();
    const results = join(root, 'e2e', 'test-results');
    mkdirSync(results, { recursive: true });
    writeFileSync(join(results, 'trace.txt'), 'x');
    utimesSync(join(results, 'trace.txt'), t / 1000, t / 1000);
    utimesSync(results, t / 1000, t / 1000);
    assert.equal(statSync(results).mtimeMs, t, 'fixture: the mtime is the one set');
    const res = mech.saveE2eEvidence({ root, round: 1, output: 'o', startedAt: t + delta });
    assert.equal(res.copied, expected, `startedAt = mtime + ${delta}`);
    assert.equal(filesUnder(res.dir).some((f) => f.endsWith('trace.txt')), expected);
  }
});

// ---- R-6: failedE2eTests over the list reporter
function seeded(seed) {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) % 4294967296;
    return s / 4294967296;
  };
}
test(`${SLUG} R-6: failedE2eTests reads ✘ lines and the numbered summary, no repeats, flaky and skipped excluded`, () => {
  need('failedE2eTests');
  for (let seed = 1; seed <= 40; seed++) {
    const rnd = seeded(seed);
    const nF = Math.floor(rnd() * 8);
    const nFlaky = Math.floor(rnd() * 3);
    const nSkip = Math.floor(rnd() * 3);
    const name = (kind, i) => `[${rnd() < 0.5 ? 'chromium' : 'chromium'}] › tests/${kind}${seed}.spec.ts:${10 + i}:5 › suite ${seed} › ${kind} ${i}`;
    const failed = Array.from({ length: nF }, (_, i) => name('fail', i));
    const flaky = Array.from({ length: nFlaky }, (_, i) => name('flaky', i));
    const skipped = Array.from({ length: nSkip }, (_, i) => name('skip', i));
    const lines = ['Running tests', `  ✔  1 ${name('ok', 0)} (1.1s)`];
    const withLines = failed.filter(() => rnd() < 0.8);
    withLines.forEach((n, i) => lines.push(`  ✘  ${i + 2} ${n} (3.2s)`));
    lines.push('');
    if (nF) lines.push(`  ${nF} failed`, ...failed.map((n) => `    ${n}`));
    if (nFlaky) lines.push(`  ${nFlaky} flaky`, ...flaky.map((n) => `    ${n}`));
    if (nSkip) lines.push(`  ${nSkip} skipped`, ...skipped.map((n) => `    ${n}`));
    lines.push('  4 passed (20s)');
    const got = mech.failedE2eTests(lines.join('\n') + '\n');
    assert.ok(Array.isArray(got), 'an array');
    assert.deepEqual([...got].sort(), [...failed].sort(), `seed ${seed}`);
    assert.equal(new Set(got).size, got.length, 'no repeats');
  }
  assert.deepEqual(mech.failedE2eTests('  3 passed (1s)\n'), []);
});

const RULE = '─'.repeat(52);
test(`${SLUG} R-6: failedE2eTests dedupes summary names that end in the ────── rule`, () => {
  need('failedE2eTests');
  const out = [
    '  ✘  3 tests/a.spec.js:4:3 › suite › fail one AC-1 (5ms)',
    '  ✘  5 tests/a.spec.js:5:3 › suite › fail two (2ms)',
    '',
    '  2 failed',
    `    tests/a.spec.js:4:3 › suite › fail one AC-1 ${RULE}`,
    `    tests/a.spec.js:5:3 › suite › fail two ${RULE}`,
    '  1 passed (934ms)',
  ].join('\n');
  assert.deepEqual(mech.failedE2eTests(out), ['tests/a.spec.js:4:3 › suite › fail one AC-1', 'tests/a.spec.js:5:3 › suite › fail two']);
});
test(`${SLUG} R-6: failedE2eTests drops a test that failed and then passed on retry`, () => {
  need('failedE2eTests');
  const out = [
    '  ✘  3 tests/a.spec.js:4:3 › suite › fail one (1ms)',
    '  ✘  4 tests/a.spec.js:7:3 › suite › flaky (1ms)',
    '  ✓  5 tests/a.spec.js:7:3 › suite › flaky (retry #1) (1ms)',
    '  ✘  6 tests/a.spec.js:4:3 › suite › fail one (retry #1) (2ms)',
    '',
    '  1 failed',
    `    tests/a.spec.js:4:3 › suite › fail one ${RULE}`,
    '  1 flaky',
    `    tests/a.spec.js:7:3 › suite › flaky ${RULE}`,
  ].join('\n');
  assert.deepEqual(mech.failedE2eTests(out), ['tests/a.spec.js:4:3 › suite › fail one']);
});
test(`${SLUG} R-6: failedE2eTests takes only the name lines right after the failed header`, () => {
  need('failedE2eTests');
  const out = [
    '  2 failed',
    '    tests/a.spec.js:4:3 › suite › fail one',
    '    tests/a.spec.js:5:3 › suite › fail two',
    '    Worker teardown reported an error',
    '    received: step › error › text',
    '  1 passed (1s)',
  ].join('\n');
  assert.deepEqual(mech.failedE2eTests(out), ['tests/a.spec.js:4:3 › suite › fail one', 'tests/a.spec.js:5:3 › suite › fail two']);
});

test(`${SLUG} R-6: failedE2eTests ignores a "N failed" inside an error text and the › lines after it`, () => {
  need('failedE2eTests');
  const out = [
    '    2 failed rows of the table',
    '    at tests/x.spec.js:9:1 › not a name',
    '  1 failed',
    '    tests/a.spec.js:4:3 › suite › fail one',
    '    at tests/b.spec.js:1:1 › error › text',
    '  1 passed (1s)',
  ].join('\n');
  assert.deepEqual(mech.failedE2eTests(out), ['tests/a.spec.js:4:3 › suite › fail one']);
});

// ---- R-7: the evidence lives only in the ignored state dir
test(`${SLUG} R-7: the evidence dir is under .claude/state and ignored by git`, () => {
  need('saveE2eEvidence');
  const root = directRoot();
  const res = mech.saveE2eEvidence({ root, round: 1, output: 'o', startedAt: Date.now() });
  const rel = relative(root, res.dir).split('\\').join('/');
  assert.ok(rel.startsWith('.claude/state/'), `under the state dir: ${rel}`);
  const ignored = spawnSync('git', ['check-ignore', '-q', `${rel}/output.log`], { cwd: REAL_ROOT });
  assert.equal(ignored.status, 0, 'git check-ignore: ignored by the repo rules');
});

// ---- AC-3.f, direct: a run killed before the reporter's end leaves only `✘` lines to read
test(`${SLUG} AC-3: failedE2eTests reads a ✘ line of a killed run, with no summary`, () => {
  need('failedE2eTests');
  assert.deepEqual(mech.failedE2eTests('Running\n  ✘  2 [chromium] › tests/a.spec.ts:1:1 › s › killed-case (3.2s)\n'), ['[chromium] › tests/a.spec.ts:1:1 › s › killed-case']);
});

// ---- AC-3.i, R-6: evidence that could not be written
const FAILED_NAME = '[chromium] › tests/w.spec.ts:1:1 › s › named-case';
const failingOutput = `Running e2e\n  ✘  1 ${FAILED_NAME} (1.0s)\n\n  Error: ${SECRET}\n    expected something\n\n  1 failed\n    ${FAILED_NAME}\n`;
const lineWith = (facts, text) => facts.split('\n').find((l) => l.includes(text)) ?? '';

test(`${SLUG} AC-3.i: a failed write leaves the names and the reason in the FACTS, never the error text`, { timeout: 600000 }, async () => {
  const run = await mechanicRun({
    output: failingOutput,
    exit: '1',
    results: 'fresh',
    mark: 'write-fails',
    tweak: (root) => {
      mkdirSync(outDir(root), { recursive: true });
      writeFileSync(evidenceDir(root), 'a regular file');
    },
  });
  assert.equal(run.code, 1, 'the e2e stays failed');
  const reason = lineWith(run.facts, 'evidência não gravada: ');
  assert.ok(reason, 'the FACTS say the evidence was not saved');
  assert.ok(!reason.includes(run.root), 'the reason carries no machine path');
  assert.ok(run.facts.includes(FAILED_NAME), 'the FACTS still name the failed test');
  assert.ok(!run.facts.includes(SECRET), 'the FACTS carry names and path only, never the error text');
  assert.ok(!run.facts.includes('expected something'), 'no line of the failure text');
});

// ---- AC-3: the log is on disk, so a later failure names itself and loses no path
const withResults = (root) => {
  const results = join(root, 'e2e', 'test-results');
  mkdirSync(results, { recursive: true });
  return results;
};

test(`${SLUG} AC-3: a failed prune keeps the new evidence and its path, the failure named`, (t) => {
  need('saveE2eEvidence');
  const root = directRoot();
  writeFileSync(join(withResults(root), 'trace.txt'), 'x');
  mkEvidence(root, ['r1-1', 'r1-2', 'r1-3', 'r1-4', 'r1-5', 'r1-6']);
  // A mocked rmSync fails for any uid, as a chmod would not for root.
  const denied = t.mock.method(fs, 'rmSync', () => {
    throw new Error(`EACCES: permission denied, rm '${root}/gone'`);
  });
  syncBuiltinESMExports();
  let res;
  try {
    res = mech.saveE2eEvidence({ root, round: 1, output: 'the log', startedAt: 0 });
  } finally {
    denied.mock.restore();
    syncBuiltinESMExports();
  }
  assert.ok(denied.mock.callCount() > 0, 'the prune ran');
  assert.equal(basename(res.dir ?? ''), 'r1-7', 'the path of the saved log is returned');
  assert.equal(readFileSync(join(res.dir, 'output.log'), 'utf8'), 'the log');
  assert.equal(res.copied, true, 'the copy before the prune still counts');
  assert.match(res.error, /^poda: /, 'the failure is named');
  assert.ok(!res.error.includes(root), 'no machine path in the failure');
  rmSync(root, { recursive: true, force: true });
});

test(`${SLUG} AC-3: a log that could not be written returns no path`, () => {
  need('saveE2eEvidence');
  const root = directRoot();
  writeFileSync(evidenceDir(root), 'a regular file');
  const res = mech.saveE2eEvidence({ root, round: 1, output: 'the log', startedAt: 0 });
  assert.equal(res.dir, null);
  assert.equal(res.copied, false);
  assert.ok(res.error, 'the reason is returned');
  assert.ok(!res.error.includes(root), 'no machine path in the reason');
  rmSync(root, { recursive: true, force: true });
});

// A chmod does not fail for root, so the direct tests fail the fs call itself and pin the behaviour
// under any uid. The named ESM imports of the mechanic follow the builtin after the sync.
function saveWith(t, denied, args) {
  const mocks = denied.map((name) =>
    t.mock.method(fs, name, () => {
      throw new Error(`EACCES: permission denied, ${name} '${args.root}/gone'`);
    }),
  );
  syncBuiltinESMExports();
  try {
    const res = mech.saveE2eEvidence(args);
    mocks.forEach((m, i) => assert.ok(m.mock.callCount() > 0, `${denied[i]} ran`));
    return res;
  } finally {
    mocks.forEach((m) => m.mock.restore());
    syncBuiltinESMExports();
  }
}

test(`${SLUG} AC-3: a copy that throws keeps the log and its path, copied false, the failure named`, (t) => {
  need('saveE2eEvidence');
  const root = directRoot();
  writeFileSync(join(withResults(root), 'trace.zip'), 'x');
  const res = saveWith(t, ['cpSync'], { root, round: 1, output: 'the log', startedAt: 0 });
  assert.equal(basename(res.dir ?? ''), 'r1-1', 'the path of the saved log is returned');
  assert.equal(readFileSync(join(res.dir, 'output.log'), 'utf8'), 'the log');
  assert.equal(res.copied, false);
  assert.match(res.error, /^cópia de test-results: /, 'the failure is named');
  assert.ok(!res.error.includes(root), 'no machine path in the failure');
  rmSync(root, { recursive: true, force: true });
});

test(`${SLUG} AC-3: a copy and a prune that throw are both named, and the path stays`, (t) => {
  need('saveE2eEvidence');
  const root = directRoot();
  writeFileSync(join(withResults(root), 'trace.zip'), 'x');
  mkEvidence(root, ['r1-1', 'r1-2', 'r1-3', 'r1-4', 'r1-5', 'r1-6']);
  const res = saveWith(t, ['cpSync', 'rmSync'], { root, round: 1, output: 'the log', startedAt: 0 });
  assert.equal(basename(res.dir ?? ''), 'r1-7');
  assert.equal(res.copied, false);
  assert.match(res.error, /^cópia de test-results: .*; poda: /s);
  rmSync(root, { recursive: true, force: true });
});

// The real failure, through the real mechanic. Root reads a chmod 000 file: this test says so and
// skips by name, and the direct tests above still hold under root.
const lastLineWith = (facts, text) => facts.split('\n').filter((l) => l.includes(text)).at(-1) ?? '';

// The real failure, through the real mechanic, with e2e/test-results ignored as it is in the repo:
// the mechanic reads every untracked file. Root reads a chmod 000 file: this test says so and skips
// by name, and the direct tests above still hold under root.
test(`${SLUG} AC-3: a copy refused by the filesystem still cites the log path in the FACTS, never "não gravada" (mechanic)`, { timeout: 600000 }, async (t) => {
  if (process.getuid?.() === 0) return t.skip('chmod 000 does not bind root');
  let unreadable = null;
  let run;
  try {
    run = await mechanicRun({
      output: failingOutput,
      exit: '1',
      results: 'fresh',
      mark: 'copy-refused',
      tweak: (root) => {
        fs.appendFileSync(join(root, '.git', 'info', 'exclude'), '\ne2e/test-results/\n');
        unreadable = join(withResults(root), 'trace.zip');
        writeFileSync(unreadable, 'x');
        chmodSync(unreadable, 0o000);
      },
    });
  } finally {
    if (unreadable) chmodSync(unreadable, 0o644);
  }
  assert.equal(run.code, 1, 'the e2e stays failed');
  const where = lastLineWith(run.facts, 'e2e: evidência em ');
  assert.ok(where.includes('e2e-evidence/r1-1/output.log'), `the FACTS cite the log: ${where}`);
  assert.ok(!where.includes('test-results'), 'the copy is not claimed');
  assert.ok(!run.facts.includes('evidência não gravada'), 'the log was written');
  const failure = lastLineWith(run.facts, 'cópia de test-results: ');
  assert.ok(failure, 'the FACTS name the failed copy');
  assert.ok(!failure.includes(run.root), 'no machine path in the failure');
  assert.ok(run.facts.includes(FAILED_NAME), 'the FACTS still name the failed test');
  assert.ok(!run.facts.includes(SECRET), 'never the error text');
});
