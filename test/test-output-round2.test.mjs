// Feature agent-split-token-cut — gate round 2 findings on the test-output wrapper.
//   AC-2  filterTestOutput: a jest `●` block ends at a line indented no deeper
//         than its own `●` (jest-validate prints `● Validation Error:` /
//         `● Unrecognized CLI Parameter:` at indent 0, the reason at indent 2);
//         vitest 4's `Errors  <n> error` is a summary line and its
//         `⎯ Unhandled Errors|Error|Rejection ⎯` blocks are failure lines (an
//         unhandled error exits 1 with every test green); a run that exits
//         non-zero with no failure line also gets the last 60 lines of its
//         output, through `run` and `wait` alike
//   AC-5  `wait`: a run that ended and was never handed out is taken only when
//         no newer run of the selection registers within the grace (a launch
//         of the same breath, after a foreground run of the same tag); without
//         --tag, a newest run still running beside an older run that ended and
//         was never handed out is ambiguous (exit 2); a launch with a new tag
//         that never reached the wrapper gets exit 2 — what the fresh tag per
//         launch of the agent texts relies on
//
// Real runner fixtures (paths rewritten to /repo), fixtures/test-output/:
// jest30-validation-error.txt — jest 30.4.2, a config naming a missing
// transformer; jest30-unrecognized-cli.txt — jest 30.4.2, `--testNamePatern`;
// vitest4-unhandled-agent.txt / vitest4-unhandled-default.txt — vitest 4.1.9
// (agent reporter under CLAUDECODE=1 / default reporter, colours on), one
// passing test and an unhandled rejection, exit 1.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/test-output-round2.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { HOOKS, makeRepo, write } from './test-kit.mjs';
import { filterTestOutput, testOutputRewrite } from './test-output.mjs';
import { factsFilePath } from './gate-mechanic.mjs';

const FIXTURES = join(HOOKS, 'fixtures', 'test-output');
const fixture = (name) => readFileSync(join(FIXTURES, name), 'utf8');
const linesOf = (text) => {
  const ls = String(text ?? '').split('\n');
  if (ls.at(-1) === '') ls.pop();
  return ls;
};

// A fake test runner: prints FAKE_SPEC's lines ([fd, text]) after sleepMs,
// then exits with `exit`.
const FAKE = [
  "import('node:fs').then((fs) => {",
  "  const spec = JSON.parse(fs.readFileSync(process.env.FAKE_SPEC, 'utf8'));",
  '  const go = () => {',
  "    for (const [fd, line] of spec.out || []) fs.writeSync(fd, line + '\\n');",
  '    process.exit(spec.exit || 0);',
  '  };',
  '  if (spec.sleepMs) setTimeout(go, spec.sleepMs);',
  '  else go();',
  '});',
  '',
].join('\n');

const temps = [];
const groups = [];
after(() => {
  for (const pid of groups) {
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {
      /* already gone */
    }
  }
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

function temp() {
  const root = makeRepo({ 'fake/jest.js': FAKE });
  temps.push(root);
  return root;
}

function cleanEnv(extra = {}) {
  const env = { ...process.env, ...extra };
  delete env.NODE_TEST_CONTEXT;
  delete env.FULL_OUTPUT;
  delete env.TEST_TAG;
  if (!('TEST_OUTPUT_SECOND_MS' in extra)) delete env.TEST_OUTPUT_SECOND_MS;
  return env;
}

let specSeq = 0;
const specFile = (root, spec) => write(root, `fake/spec-${++specSeq}.json`, JSON.stringify(spec));
const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');
const CLI = (root) => join(root, '.claude', 'hooks', 'test-output.mjs');
const outDir = (root) => join(dirname(factsFilePath(root, 1)), 'test-output');
const logsIn = (root) => (existsSync(outDir(root)) ? readdirSync(outDir(root)).filter((f) => f.endsWith('.log')) : []);
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

function runSync(root, cmd, spec) {
  return spawnSync('node', [CLI(root), 'run', '--b64', b64(cmd)], { cwd: root, encoding: 'utf8', env: cleanEnv({ FAKE_SPEC: specFile(root, spec) }), timeout: 60_000 });
}

function runBg(root, cmd, spec) {
  const child = spawn('node', [CLI(root), 'run', '--b64', b64(cmd)], {
    cwd: root,
    env: cleanEnv({ FAKE_SPEC: specFile(root, spec) }),
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  groups.push(child.pid);
  let stdout = '';
  child.stdout.on('data', (d) => (stdout += d));
  return { done: new Promise((res) => child.on('close', (code) => res({ code, stdout }))) };
}

function waitSync(root, args, env = {}) {
  return spawnSync('node', [CLI(root), 'wait', ...args], { cwd: root, encoding: 'utf8', env: cleanEnv(env), timeout: 60_000 });
}

function waitAsync(root, args, env = {}) {
  const t0 = Date.now();
  const child = spawn('node', [CLI(root), 'wait', ...args], { cwd: root, env: cleanEnv(env), stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (d) => (stdout += d));
  child.stderr.on('data', (d) => (stderr += d));
  const timer = setTimeout(() => child.kill('SIGKILL'), 60_000);
  return new Promise((res) =>
    child.on('close', (status) => {
      clearTimeout(timer);
      res({ status, stdout, stderr, ms: Date.now() - t0 });
    }),
  );
}

async function until(pred, what, ms = 15_000) {
  const end = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > end) assert.fail(`timed out waiting for ${what}`);
    await pause(20);
  }
}

const PASSING = { out: [[1, 'Tests:       4 passed, 4 total']], exit: 0 };
const FAILING = { out: [[1, '  ● scratch › fails'], [1, '    Expected: 1'], [1, ''], [1, 'Tests:       1 failed, 1 total']], exit: 1 };

// ------------------------------------------------ AC-2: jest bullet at indent 0

test('AC-2: jest-validate `● Validation Error:` at indent 0 keeps its reason at indent 2 — the whole block (real jest 30 output)', () => {
  const text = fixture('jest30-validation-error.txt');
  const got = filterTestOutput(text);
  assert.ok(got.includes('  Module no-such-transformer in the transform option was not found.'), `the reason: ${JSON.stringify(got)}`);
  assert.ok(got.includes('         <rootDir> is: /repo/jv'), 'its deeper line');
  assert.deepEqual(got, linesOf(text), 'the block runs to the end of the output');
});

test('AC-2: jest-validate `● Unrecognized CLI Parameter:` at indent 0 keeps its reason (real jest 30 output)', () => {
  const got = filterTestOutput(fixture('jest30-unrecognized-cli.txt'));
  assert.equal(got[0], '● Unrecognized CLI Parameter:');
  assert.ok(got.includes('  Unrecognized option "testNamePatern". Did you mean "testNamePattern"?'), `the reason: ${JSON.stringify(got)}`);
});

test('AC-2: a `●` block ends at the first non-blank line indented no deeper than its own `●` — indent 0 and indent 2 alike', () => {
  const block0 = ['● Deprecation Warning:', '', '  Option "testPathPattern" was replaced by "--testPathPatterns".', '', '  Please update your configuration.'];
  const got0 = filterTestOutput([...block0, 'Determining test suites to run...', '  indented noise after the block', '', 'Test Suites: 1 passed, 1 total'].join('\n'));
  assert.deepEqual(got0, [...block0, 'Test Suites: 1 passed, 1 total'], 'an indent-0 bullet: its indent-2 body stays, the next indent-0 line ends it');
  const block2 = ['  ● a › fails', '', '    Expected: 1', '    Received: 2'];
  const got2 = filterTestOutput([...block2, '  console.log', '    passing-suite noise', 'Tests:       1 failed, 1 total'].join('\n'));
  assert.deepEqual(got2, [...block2, 'Tests:       1 failed, 1 total'], 'an indent-2 bullet: an indent-2 line ends it, as before');
});

// ------------------------------------------- AC-2: vitest 4 unhandled errors

const VITEST_SUMMARY = [' Test Files  1 passed (1)', '      Tests  1 passed (1)', '     Errors  1 error'];

for (const name of ['vitest4-unhandled-agent.txt', 'vitest4-unhandled-default.txt']) {
  test(`AC-2: vitest 4 exit 1 by an unhandled error, every test green — the Errors summary line and the unhandled blocks reach the output (${name})`, () => {
    const got = filterTestOutput(fixture(name));
    for (const want of ['Vitest caught 1 unhandled error during the test run.', 'Error: boom unhandled', ' ❯ src/u.test.ts:2:18', '- The error was thrown, while Vitest was running this test.']) {
      assert.ok(got.includes(want), `kept: ${want} — in ${JSON.stringify(got)}`);
    }
    assert.ok(got.some((l) => /^⎯+ Unhandled Rejection ⎯+$/.test(l)), 'the block header says what it is');
    assert.ok(!got.some((l) => /^⎯+$/.test(l)), 'the closing ⎯ separator goes');
    assert.ok(!got.some((l) => /^ RUN |Start at/.test(l)), 'the header and the start time go');
    assert.deepEqual(got.slice(-4, -1), VITEST_SUMMARY, 'the summary, the Errors line included');
    assert.match(got.at(-1), /^ {3}Duration {2}\d+ms/);
  });
}

test('AC-2: a vitest `⎯ Unhandled Error ⎯` block runs, blank lines included, to the closing ⎯, which goes with what follows it', () => {
  const block = ['⎯⎯⎯⎯ Unhandled Error ⎯⎯⎯⎯', 'TypeError: x is not a function', ' ❯ src/a.ts:1:1', '', 'This error originated in "src/a.test.ts" test file.'];
  const got = filterTestOutput([' RUN  v4.1.9 /repo', '', ...block, '⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯', 'noise after the block', '', ...VITEST_SUMMARY].join('\n'));
  assert.deepEqual(got, [...block, ...VITEST_SUMMARY]);
});

// ------------------------------------- AC-2: a non-zero exit never comes blind

const COVERAGE = [
  'PASS src/a.spec.ts',
  '----------|---------|----------|---------|---------|',
  'File      | % Stmts | % Branch | % Funcs | % Lines |',
  '----------|---------|----------|---------|---------|',
  'All files |    72.5 |       50 |     100 |    72.5 |',
  '----------|---------|----------|---------|---------|',
  'Jest: "global" coverage threshold for lines (90%) not met: 72.5%',
];
const JEST_GREEN = ['Test Suites: 1 passed, 1 total', 'Tests:       3 passed, 3 total', 'Snapshots:   0 total', 'Time:        1.2 s'];

test('AC-2: exit non-zero with no failure line (a jest coverage threshold) → the last 60 lines too, the summary after them, once', () => {
  const text = [...COVERAGE, ...JEST_GREEN, 'Ran all test suites.'].join('\n');
  assert.deepEqual(filterTestOutput(text, 0), JEST_GREEN, 'exit 0: the summary alone');
  assert.deepEqual(filterTestOutput(text), JEST_GREEN, 'no exit given: as exit 0');
  assert.deepEqual(filterTestOutput(text, 1), [...COVERAGE, 'Ran all test suites.', ...JEST_GREEN], 'exit 1: the tail without the summary lines, then the summary');
  const noise = Array.from({ length: 100 }, (_, i) => `noise ${i}`);
  const long = filterTestOutput([...noise, ...COVERAGE, ...JEST_GREEN].join('\n'), 1);
  assert.deepEqual(long, [...[...noise, ...COVERAGE, ...JEST_GREEN].slice(-60).filter((l) => !JEST_GREEN.includes(l)), ...JEST_GREEN], 'only the last 60 lines');
});

test('AC-2: a heavy-slot notice is no failure line — with exit 1 the tail still comes; the preempted line alone (exit 75) stays alone (AC-2.h)', () => {
  const queue = 'heavy: #1 in queue, behind wt-other (test, 0:12)';
  const text = [queue, ...COVERAGE, ...JEST_GREEN].join('\n');
  assert.deepEqual(filterTestOutput(text, 1), [queue, ...COVERAGE, ...JEST_GREEN]);
  const preempted = 'heavy: preempted by hotfix hf-1, requeued';
  assert.deepEqual(filterTestOutput(['PASS src/a.spec.ts', 'running suite 2 of 9', preempted].join('\n'), 75), [preempted]);
  const failing = ['  ● a › fails', '', '    Expected: 1'];
  assert.deepEqual(filterTestOutput([...COVERAGE, ...failing, 'Tests:       1 failed, 1 total'].join('\n'), 1), [...failing, 'Tests:       1 failed, 1 total'], 'a failure line: no tail');
});

test('AC-2 / AC-5: `run` and `wait` print the same tail for a non-zero exit with every test green', async () => {
  const root = temp();
  const out = [...COVERAGE, ...JEST_GREEN].map((l) => [1, l]);
  const fg = runSync(root, 'node fake/jest.js', { out, exit: 1 });
  assert.equal(fg.status, 1, fg.stderr);
  assert.deepEqual(linesOf(fg.stdout).slice(0, -1), [...COVERAGE, ...JEST_GREEN]);
  const bg = runBg(root, 'TEST_TAG=cov-1 node fake/jest.js', { out, exit: 1, sleepMs: 300 });
  const w = await waitAsync(root, ['--tag', 'cov-1']);
  const ran = await bg.done;
  assert.equal(ran.code, 1);
  assert.equal(w.status, 1, w.stderr);
  assert.equal(w.stdout, ran.stdout, 'the wait prints what the run printed');
  assert.ok(linesOf(w.stdout).includes('Jest: "global" coverage threshold for lines (90%) not met: 72.5%'));
});

// --------------------------------------------- AC-5: older results never win

test('AC-5: a launch of the same breath after a foreground run of the same tag (never handed out) — the wait reports the new launch', async () => {
  const root = temp();
  assert.equal(runSync(root, 'TEST_TAG=impl-1 node fake/jest.js', PASSING).status, 0, 'fixture: a green foreground run');
  const waiting = waitAsync(root, ['--tag', 'impl-1']);
  await pause(400);
  const relaunch = runBg(root, 'TEST_TAG=impl-1 node fake/jest.js', FAILING);
  const [got, ran] = await Promise.all([waiting, relaunch.done]);
  assert.equal(ran.code, 1, 'fixture: the new launch fails');
  assert.equal(got.status, 1, `the new (failing) run, not the older green one (${got.ms} ms, stdout: ${got.stdout}, stderr: ${got.stderr})`);
  assert.equal(got.stdout, ran.stdout);
});

test('AC-5: a run that ended and was never handed out is still the answer when no newer run registers within the grace', () => {
  const root = temp();
  const fg = runSync(root, 'TEST_TAG=impl-1 node fake/jest.js', FAILING);
  const w = waitSync(root, ['--tag', 'impl-1'], { TEST_OUTPUT_SECOND_MS: '100' });
  assert.equal(w.status, 1, w.stderr);
  assert.equal(w.stdout, fg.stdout);
});

test('AC-5: an untagged wait while the newest run still runs and an older run ended without being handed out refuses (exit 2, names wait --tag)', async () => {
  const root = temp();
  assert.equal(runSync(root, 'node fake/jest.js', FAILING).status, 1, 'fixture: an earlier run, ended, never handed out');
  const theirs = runBg(root, 'node fake/jest.js', { ...PASSING, sleepMs: 3000 });
  await until(() => logsIn(root).length === 2, 'the newer run to register');
  const w = await waitAsync(root, ['--max', '30']);
  assert.equal(w.status, 2, `ambiguous: refused (${w.ms} ms, stdout: ${w.stdout})`);
  assert.match(w.stderr, /wait --tag/);
  assert.equal(w.stdout, '', 'no run’s output is handed out');
  assert.equal((await theirs.done).code, 0);
});

test('AC-5: an untagged wait blocks on the newest run when every older run was handed out', async () => {
  const root = temp();
  assert.equal(runSync(root, 'node fake/jest.js', FAILING).status, 1);
  assert.equal(waitSync(root, [], { TEST_OUTPUT_SECOND_MS: '100' }).status, 1, 'the earlier run is handed out');
  const mine = runBg(root, 'node fake/jest.js', { ...PASSING, exit: 3, sleepMs: 1500 });
  await until(() => logsIn(root).length === 2, 'the newer run to register');
  const w = await waitAsync(root, ['--max', '30']);
  const ran = await mine.done;
  assert.equal(w.status, 3, `the newest run’s exit (stderr: ${w.stderr})`);
  assert.equal(w.stdout, ran.stdout);
});

test('AC-5: a launch with a new tag that never reached the wrapper gets exit 2 — never the result of an earlier tag’s run', () => {
  const root = temp();
  assert.equal(runSync(root, 'TEST_TAG=impl-1 node fake/jest.js', PASSING).status, 0, 'fixture: a green run of the first launch');
  const launched = 'TEST_TAG=impl-2 node fake/jest.js 2>&1';
  assert.equal(testOutputRewrite(launched, {}).rewrite, false, 'fixture: the hook leaves this launch alone');
  const raw = spawnSync('bash', ['-c', launched], { cwd: root, encoding: 'utf8', env: cleanEnv({ FAKE_SPEC: specFile(root, FAILING) }) });
  assert.equal(raw.status, 1, 'fixture: the bypassing launch fails');
  const w = waitSync(root, ['--tag', 'impl-2'], { TEST_OUTPUT_SECOND_MS: '100' });
  assert.equal(w.status, 2, `no run of impl-2 (stdout: ${w.stdout})`);
  assert.match(w.stderr, /test-output: nenhuma execução/);
  assert.equal(w.stdout, '');
});
