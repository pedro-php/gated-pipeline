// Fix retire-stryker-sem-guarda-de-texto — every Stryker run `retire.mjs` starts (`batches` dry run,
// `measure`, `verify`) gets only the test files of the batch whose current text does not read source
// as text (AC-1..AC-3, AC-5, R-1), an empty list never runs the suite (AC-4), and a failed Stryker
// leaves the tail of its output in a log beside the report (AC-6).
// Every AC with an example table is a runner over the approved rows
// (spec-rows/retire-stryker-sem-guarda-de-texto.json); the setup is derived from the row's cells
// (`n.spec.ts` = ordinary spec, `g.spec.ts` = reads a `.ts` of src/ as text, `m.spec.ts` = reads only
// a migration, `gm.spec.ts` = both) and every expected value is read from the row's cells.
// The CLI runs in kit repos with a fake Stryker that logs GATE_MUTATE_TESTS and fails like the real
// instrumented dry run when a listed test reads source as text, and a fake jest that logs the tests
// a coverage run got. Paths seen by Stryker and jest are package-relative (`src/fx/...`).
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/retire-lane-text.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as retire from './retire.mjs';
import * as gateMutate from './gate-mutate.mjs';
import { write } from './test-kit.mjs';
import { measureRepo } from './retire-lane-kit.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');

const RETIRE = 'limpa-demo';
const FX_SRC = 'server/src/fx/fx.service.ts';
const REPORT_REL = `reports/mutation/dedupe/${RETIRE}/L-1.json`;

const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});
const tempDir = () => {
  const d = mkdtempSync(join(tmpdir(), 'retire-text-'));
  temps.push(d);
  return d;
};

const byBytes = (a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b));
const frags = (cell) => [...String(cell).matchAll(/`([^`]+)`/g)].map((m) => m[1]);

// ------------------------------------------------------------------ fixtures

// `n.spec.ts` -> the test file of the fixture subject; the same file package-relative.
const repoPath = (name) => `server/src/fx/fx.${name}`;
const pkgPath = (name) => `src/fx/fx.${name}`;
const kindOf = (name) => name.replace(/\.spec\.ts$/, '');
const titleOf = (name, n) => `Fx${kindOf(name).toUpperCase()} ${kindOf(name)}${n}`;

const MIGRATION = "readFileSync('prisma/migrations/20240101000000_x/migration.sql', 'utf8')";
const SOURCE = "readFileSync('src/fx/fx.service.ts', 'utf8')";
const READS = { n: '', g: `const text = ${SOURCE};\n`, m: `const sql = ${MIGRATION};\n`, gm: `const sql = ${MIGRATION};\nconst text = ${SOURCE};\n` };
const READS_SOURCE = { n: false, g: true, m: false, gm: true };

// A spec of kind n|g|m|gm with the tests `<k>1`..; `omit` leaves some of them out.
function specText(name, omit = []) {
  const k = kindOf(name);
  const body = [1, 2].filter((i) => !omit.includes(i)).map((i) => `  it('${k}${i}', () => {});\n`).join('');
  const text = `import { readFileSync } from 'node:fs';\n${READS[k]}describe('Fx${k.toUpperCase()}', () => {\n${body}});\n`;
  assert.equal(gateMutate.readsSourceAsText(text), READS_SOURCE[k], `fixture: ${name} ${READS_SOURCE[k] ? 'reads' : 'does not read'} source as text`);
  return text;
}

const FAKE_STRYKER = [
  '#!/usr/bin/env node',
  "const fs = require('node:fs');",
  "const path = require('node:path');",
  'const args = process.argv.slice(2);',
  "if (process.env.FAKE_LOG) fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({ kind: 'stryker', cwd: process.cwd(), args, tests: process.env.GATE_MUTATE_TESTS }) + '\\n');",
  "let rel = 'reports/mutation/mutation.json';",
  "try { const m = fs.readFileSync(args[1], 'utf8').match(/fileName:\\s*(\"[^\"]*\")/); if (m) rel = JSON.parse(m[1]); } catch {}",
  // The real run instruments the sources in place: a listed test that reads them as text fails the dry run.
  "let tests = []; try { tests = JSON.parse(process.env.GATE_MUTATE_TESTS || '[]'); } catch {}",
  "for (const t of tests) { let text = ''; try { text = fs.readFileSync(path.resolve(t), 'utf8'); } catch {} if (/readFileSync\\s*\\(\\s*'src\\//.test(text)) { process.stderr.write('There were failed tests in the initial test run\\n'); process.exit(1); } }",
  "if (process.env.FAKE_STDOUT) process.stdout.write(process.env.FAKE_STDOUT + '\\n');",
  "if (process.env.FAKE_STDERR) process.stderr.write(process.env.FAKE_STDERR + '\\n');",
  "if (process.env.FAKE_STDOUT_LINES) { const w = Number(process.env.FAKE_LINE_WIDTH || 0); for (let i = 1; i <= Number(process.env.FAKE_STDOUT_LINES); i++) process.stdout.write(('OUT-' + String(i).padStart(3, '0')).padEnd(w, 'x') + '\\n'); }",
  "if (process.env.FAKE_SIGNAL) process.kill(process.pid, process.env.FAKE_SIGNAL);",
  'const exit = Number(process.env.FAKE_EXIT || 0);',
  "if (exit === 0 && process.env.FAKE_REPORT) { fs.mkdirSync(path.dirname(rel), { recursive: true }); fs.writeFileSync(rel, process.env.FAKE_REPORT); }",
  'process.exitCode = exit;',
  '',
].join('\n');

const FAKE_JEST = [
  "const fs = require('node:fs');",
  "const path = require('node:path');",
  'const args = process.argv.slice(2);',
  "const at = args.indexOf('--runTestsByPath');",
  "if (process.env.FAKE_LOG) fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({ kind: 'jest', tests: at < 0 ? [] : args.slice(at + 1) }) + '\\n');",
  "const dir = (args.find((a) => a.startsWith('--coverageDirectory=')) || '').slice('--coverageDirectory='.length);",
  "if (dir) { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, 'coverage-final.json'), JSON.stringify({ [path.resolve('src/fx/fx.service.ts')]: { s: { 0: 1 }, statementMap: { 0: { start: { line: 1, column: 0 }, end: { line: 1, column: 5 } } } } })); }",
  'process.exit(0);',
  '',
].join('\n');

const PRETEST = [
  "const fs = require('node:fs');",
  "if (process.env.FAKE_LOG) fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({ kind: 'pretest' }) + '\\n');",
  '',
].join('\n');

// A Stryker report: one mutant killed by every test of `files` ([{ name, titles }], package-relative).
function reportOf(files) {
  const testFiles = {};
  const ids = [];
  for (const f of files) {
    testFiles[pkgPath(f.name)] = {
      tests: f.titles.map((name, i) => {
        const id = String(ids.length);
        ids.push(id);
        return { id, name, location: { start: { line: i + 2, column: 1 } } };
      }),
    };
  }
  const mutant = { id: 'm1', mutatorName: 'ConditionalExpression', replacement: 'true', status: 'Killed', location: { start: { line: 1, column: 1 }, end: { line: 1, column: 5 } }, killedBy: ids, coveredBy: ids };
  return JSON.stringify({ schemaVersion: '1', files: { 'src/fx/fx.service.ts': { language: 'typescript', source: 'export const fx = 1;\n', mutants: [mutant] } }, testFiles });
}
const fullReport = (names) => reportOf(names.map((name) => ({ name, titles: [titleOf(name, 1), titleOf(name, 2)] })));

// A kit repo (fake Stryker of the server, fake jest on demand) holding the fixture subject `fx`.
function fxRepo(names, { jest = true } = {}) {
  const files = { [FX_SRC]: 'export const fx = 1;\n', 'server/package.json': JSON.stringify({ scripts: { pretest: 'node pretest-marker.cjs' } }) + '\n', 'server/pretest-marker.cjs': PRETEST };
  for (const name of names) files[repoPath(name)] = specText(name);
  const root = measureRepo(files);
  temps.push(root);
  write(root, 'server/node_modules/.bin/stryker', FAKE_STRYKER);
  chmodSync(join(root, 'server/node_modules/.bin/stryker'), 0o755);
  if (jest) write(root, 'server/node_modules/jest/bin/jest.js', FAKE_JEST);
  return root;
}

const logOf = (root) => {
  const file = join(root, 'fake.log');
  return existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
};
const strykerRuns = (root) => logOf(root).filter((l) => l.kind === 'stryker').map((l) => ({ ...l, tests: JSON.parse(l.tests ?? '[]') }));

const sortedRepo = (names) => names.map(repoPath).sort(byBytes);

// ------------------------------------------------------------------ AC-4 and AC-6: runMutation

// The slot the CLI would give, minus the queue: one command, its output, how it ended.
function slotWith(extraEnv = {}) {
  return {
    calls: 0,
    async run(cmd, args, opts = {}) {
      this.calls += 1;
      const env = { ...process.env, ...opts.env, ...extraEnv };
      delete env.NODE_TEST_CONTEXT;
      const r = spawnSync(cmd, args, { cwd: opts.cwd, env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
      return { status: r.status, signal: r.signal, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
    },
  };
}

function mutationRepo() {
  const root = tempDir();
  write(root, FX_SRC, 'export const fx = 1;\n');
  write(root, repoPath('n.spec.ts'), specText('n.spec.ts'));
  write(root, 'server/node_modules/.bin/stryker', FAKE_STRYKER);
  chmodSync(join(root, 'server/node_modules/.bin/stryker'), 0o755);
  return root;
}

const RUN = { mutate: ['src/fx/fx.service.ts'], reportRel: REPORT_REL };
const LOG_REL = `server/${REPORT_REL.replace(/\.json$/, '')}.stryker.log`;
const OK_REPORT = fullReport(['n.spec.ts']);

for (const row of specRows('retire-stryker-sem-guarda-de-texto', 'AC-4')) {
  test(`AC-4.${row.ex}: runMutation with tests ${row['`tests`']}`, async () => {
    const root = mutationRepo();
    const tests = frags(row['`tests`']).map(pkgPath);
    const slot = slotWith({ FAKE_LOG: join(root, 'fake.log'), FAKE_REPORT: OK_REPORT });
    const got = await retire.retireDeps.runMutation(root, { dir: 'server' }, { ...RUN, tests }, slot);
    if (row['esperado: Stryker chamado'] === 'não') {
      assert.deepEqual(got, { error: /error: "([^"]+)"/.exec(row['esperado: retorno'])[1] });
      assert.equal(slot.calls, 0, 'no process was started');
      assert.deepEqual(strykerRuns(root), [], 'the Stryker did not run');
      assert.equal(existsSync(join(root, 'server/.stryker-tmp')), false, 'no backup of the sources either (its folder is never made)');
    } else {
      assert.equal(slot.calls, 1);
      assert.notEqual(got.error, 'sem teste para o Stryker');
      assert.deepEqual(strykerRuns(root).map((x) => x.tests), [tests]);
      assert.ok(got.report, 'the run result');
    }
  });
}

for (const row of specRows('retire-stryker-sem-guarda-de-texto', 'AC-6')) {
  test(`AC-6.${row.ex}: runMutation — ${row['saída do Stryker']}`, async () => {
    const root = mutationRepo();
    const out = row['saída do Stryker'];
    const env = { FAKE_LOG: join(root, 'fake.log'), FAKE_EXIT: String(/exit (\d+)/.exec(out)?.[1] ?? 0) };
    if (env.FAKE_EXIT === '0') env.FAKE_REPORT = OK_REPORT;
    const signal = /sinal `(\w+)`/.exec(out)?.[1];
    if (signal) env.FAKE_SIGNAL = signal;
    const stdout = /stdout `([^`]+)`/.exec(out)?.[1];
    if (stdout) env.FAKE_STDOUT = stdout;
    const stderr = /stderr `([^`]+)`/.exec(out)?.[1];
    if (stderr) env.FAKE_STDERR = stderr;
    const lines = /stdout de (\d+) linhas/.exec(out)?.[1];
    if (lines) env.FAKE_STDOUT_LINES = lines;
    if (row['log anterior'] === 'existe') write(root, LOG_REL, 'old log of another run\n');
    const got = await retire.retireDeps.runMutation(root, { dir: 'server' }, { ...RUN, tests: [pkgPath('n.spec.ts')] }, slotWith(env));
    const wantError = row['esperado: erro'];
    if (/^nenhum/.test(wantError)) assert.equal(got.error, undefined, 'no error');
    else assert.equal(got.error, frags(wantError)[0].replace('«relatório do lote sem .json».stryker.log', LOG_REL).replace('…', LOG_REL));
    const want = row['esperado: log'];
    const logFile = join(root, LOG_REL);
    if (/apagado/.test(want)) {
      assert.equal(existsSync(logFile), false, 'the log of the earlier run is gone');
      return;
    }
    assert.ok(existsSync(logFile), 'the log exists beside the report');
    const log = readFileSync(logFile, 'utf8');
    const named = frags(want);
    if (named.length === 2) assert.ok(log.indexOf(named[0]) >= 0 && log.indexOf(named[0]) < log.indexOf(named[1]), `${named[0]} before ${named[1]}`);
    if (/últimas 200/.test(want)) {
      const kept = log.split('\n').filter((l) => l.startsWith('OUT-'));
      assert.equal(kept.length, 200, 'the last 200 lines of stdout');
      assert.ok(log.includes('OUT-500') && log.includes('OUT-301'), 'the tail');
      assert.equal(log.includes('OUT-300'), false, 'not the head');
      assert.ok(statSync(logFile).size <= 64 * 1024, '64 KB at most');
    }
  });
}

test('AC-6: the log is capped at 64 KB, keeping the end of the output', async () => {
  const root = mutationRepo();
  const env = { FAKE_LOG: join(root, 'fake.log'), FAKE_EXIT: '1', FAKE_STDOUT_LINES: '500', FAKE_LINE_WIDTH: '600' };
  const got = await retire.retireDeps.runMutation(root, { dir: 'server' }, { ...RUN, tests: [pkgPath('n.spec.ts')] }, slotWith(env));
  assert.equal(got.error, `Stryker saiu 1 (log: ${LOG_REL})`);
  const logFile = join(root, LOG_REL);
  assert.ok(existsSync(logFile), 'the log exists');
  assert.ok(statSync(logFile).size <= 64 * 1024, '64 KB at most');
  assert.ok(readFileSync(logFile, 'utf8').includes('OUT-500'), 'the end of the output is what stays');
});

// ------------------------------------------------------------------ R-1 and strykerTestSet

test('R-1: strykerTestSet splits the files by their current text — repo-relative, no duplicate, byBytes order', () => {
  const names = ['n.spec.ts', 'g.spec.ts', 'm.spec.ts', 'gm.spec.ts'];
  const root = fxRepo(names);
  assert.equal(typeof retire.strykerTestSet, 'function', 'strykerTestSet is exported by retire.mjs');
  const files = [...names.map(repoPath).reverse(), repoPath('n.spec.ts'), repoPath('g.spec.ts')];
  const { tests, excluded } = retire.strykerTestSet(root, files);
  assert.deepEqual(tests, sortedRepo(['m.spec.ts', 'n.spec.ts']));
  assert.deepEqual(excluded, sortedRepo(['g.spec.ts', 'gm.spec.ts']));
});

test('R-1: strykerTestSet judges the text of the file now, not an earlier one', () => {
  const root = fxRepo(['n.spec.ts', 'g.spec.ts']);
  assert.equal(typeof retire.strykerTestSet, 'function', 'strykerTestSet is exported by retire.mjs');
  write(root, repoPath('n.spec.ts'), specText('g.spec.ts').replace('FxG', 'FxN'));
  write(root, repoPath('g.spec.ts'), specText('n.spec.ts').replace('FxN', 'FxG'));
  const { tests, excluded } = retire.strykerTestSet(root, [repoPath('n.spec.ts'), repoPath('g.spec.ts')]);
  assert.deepEqual(tests, [repoPath('g.spec.ts')]);
  assert.deepEqual(excluded, [repoPath('n.spec.ts')]);
});

test('R-1: strykerTestSet keeps an unreadable file in tests, so the Stryker fails the measurement with a reason', () => {
  const root = fxRepo(['n.spec.ts', 'g.spec.ts']);
  assert.equal(typeof retire.strykerTestSet, 'function', 'strykerTestSet is exported by retire.mjs');
  const gone = repoPath('gone.spec.ts');
  const { tests, excluded } = retire.strykerTestSet(root, [repoPath('g.spec.ts'), gone, repoPath('n.spec.ts')]);
  assert.deepEqual(tests, [gone, repoPath('n.spec.ts')].sort(byBytes));
  assert.deepEqual(excluded, [repoPath('g.spec.ts')]);
});
