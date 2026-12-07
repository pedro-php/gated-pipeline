// Feature agent-split-token-cut — gate findings on the test-output wrapper.
//   AC-5  `wait`: parallel callers never get each other's result (an untagged
//         wait with a second live run refuses), a run is handed out once (a
//         launch that never reached the wrapper is never answered with an
//         older run), a launch gets a grace to register, and the default budget
//         / cap of `--max` run on the TEST_OUTPUT_SECOND_MS clock (pinned by
//         stage-wait-under-180s AC-1, at the end of this file)
//   AC-2  filterTestOutput: a heavy-slot notice alone is no recognised output
//         (AC-2.f's tail still shows the crash, AC-2.h stays); a jest
//         --verbose run's passing-suite console blocks end a `●` block; the
//         error block under a vitest 4 ` FAIL  file > … > test` header is kept
//   AC-3  testOutputRewrite: a `|` between two runners is never rewritten
//
// Real runner fixtures (paths rewritten to /repo): fixtures/test-output/
// jest30-verbose-console.txt — jest 30.4.2, agent reporter, --verbose, a.test.js
// fails, 300 passing suites console.log, z.test.js fails; and
// vitest4-failed-tests.txt — vitest 4.1.9, two failing files.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/test-output-gate.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { HOOKS, makeRepo, write } from './test-kit.mjs';
import { filterTestOutput, testOutputRewrite } from './test-output.mjs';
import { factsFilePath } from './gate-mechanic.mjs';

const FIXTURES = join(HOOKS, 'fixtures', 'test-output');

// A fake test runner: prints FAKE_SPEC's lines ([fd, text]) after sleepMs,
// then exits with `exit`. Dynamic import, so the same source runs as
// `jest.js` and as `*.mjs`.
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
  const root = makeRepo({ 'fake/jest.js': FAKE, 'fake/heavy-slot.mjs': FAKE });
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
const exitsIn = (root) => (existsSync(outDir(root)) ? readdirSync(outDir(root)).filter((f) => f.endsWith('.exit')) : []);
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const linesOf = (text) => {
  const ls = String(text ?? '').split('\n');
  if (ls.at(-1) === '') ls.pop();
  return ls;
};

function runSync(root, cmd, spec) {
  return spawnSync('node', [CLI(root), 'run', '--b64', b64(cmd)], { cwd: root, encoding: 'utf8', env: cleanEnv({ FAKE_SPEC: specFile(root, spec) }), timeout: 60_000 });
}

// `run` in the background, in its own process group: `done` resolves on exit.
function runBg(root, cmd, spec) {
  const child = spawn('node', [CLI(root), 'run', '--b64', b64(cmd)], {
    cwd: root,
    env: cleanEnv({ FAKE_SPEC: specFile(root, spec) }),
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  groups.push(child.pid);
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (d) => (stdout += d));
  child.stderr.on('data', (d) => (stderr += d));
  return { done: new Promise((res) => child.on('close', (code) => res({ code, stdout, stderr }))) };
}

function waitSync(root, args, env = {}) {
  return spawnSync('node', [CLI(root), 'wait', ...args], { cwd: root, encoding: 'utf8', env: cleanEnv(env), timeout: 60_000 });
}

// `wait` as a child of its own: resolves with { status, stdout, stderr, ms };
// killed past `killMs` (status null then).
function waitAsync(root, args, env = {}, killMs = 60_000) {
  const t0 = Date.now();
  const child = spawn('node', [CLI(root), 'wait', ...args], { cwd: root, env: cleanEnv(env), stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (d) => (stdout += d));
  child.stderr.on('data', (d) => (stderr += d));
  const timer = setTimeout(() => child.kill('SIGKILL'), killMs);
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

const FAILING = { out: [[1, '  ● scratch › finding reproduces'], [1, '    Expected: 1'], [1, ''], [1, 'Tests:       1 failed, 1 total']], exit: 1 };
const PASSING = { out: [[1, 'Tests:       4 passed, 4 total']], exit: 0 };

// ------------------------------------------------------------ AC-5: crosstalk

test('AC-5: an untagged wait while a second run of the worktree is alive refuses (exit 2, names wait --tag) — never another caller’s result', async () => {
  const root = temp();
  const other = runBg(root, 'node fake/jest.js', { ...FAILING, sleepMs: 4000 });
  await until(() => logsIn(root).length === 1, 'the first run to register');
  const mine = runBg(root, 'node fake/jest.js', { ...PASSING, sleepMs: 300 });
  await until(() => logsIn(root).length === 2, 'the second run to register');

  const both = await waitAsync(root, []);
  assert.equal(both.status, 2, `two live runs: refused (stdout: ${both.stdout}, stderr: ${both.stderr})`);
  assert.match(both.stderr, /wait --tag/, 'the refusal names wait --tag');
  assert.equal(both.stdout, '', 'no run’s output is handed out');

  // The newest has ended, the older one still runs: the newest may be the
  // other caller's — still refused.
  assert.equal((await mine.done).code, 0);
  const newestEnded = await waitAsync(root, []);
  assert.equal(newestEnded.status, 2, `newest ended, an older one alive: refused (stdout: ${newestEnded.stdout})`);

  // Alone again: the untagged wait of AC-5 answers with the newest run.
  const theirs = await other.done;
  assert.equal(theirs.code, 1);
  const alone = waitSync(root, []);
  assert.equal(alone.status, 0, `no other live run: the newest run’s exit (stderr: ${alone.stderr})`);
});

test('AC-5: parallel callers that tag their launches each get their own run', async () => {
  const root = temp();
  const b = runBg(root, 'TEST_TAG=judge-b node fake/jest.js', { ...FAILING, sleepMs: 800 });
  await until(() => logsIn(root).length === 1, 'run b to register');
  const a = runBg(root, 'TEST_TAG=judge-a node fake/jest.js', { ...PASSING, sleepMs: 300 });
  await until(() => logsIn(root).length === 2, 'run a to register');
  const [wb, wa] = await Promise.all([waitAsync(root, ['--tag', 'judge-b']), waitAsync(root, ['--tag', 'judge-a'])]);
  const [rb, ra] = await Promise.all([b.done, a.done]);
  assert.equal(wb.status, 1, wb.stderr);
  assert.equal(wb.stdout, rb.stdout, 'judge b gets its own filtered output');
  assert.equal(wa.status, 0, wa.stderr);
  assert.equal(wa.stdout, ra.stdout, 'judge a gets its own filtered output');
});

test('AC-5: once a wait handed out a run, a launch that never reached the wrapper (`2>&1`, not rewritten) gets exit 2 — never that older result', () => {
  const root = temp();
  const first = runSync(root, 'TEST_TAG=L1 node fake/jest.js', PASSING);
  assert.equal(first.status, 0, first.stderr);
  const handed = waitSync(root, ['--tag', 'L1']);
  assert.equal(handed.status, 0, handed.stderr);
  assert.equal(handed.stdout, first.stdout, 'the first wait hands out the run');

  const launched = 'TEST_TAG=L1 node fake/jest.js 2>&1';
  assert.equal(testOutputRewrite(launched, {}).rewrite, false, 'fixture: the hook leaves this launch alone');
  const raw = spawnSync('bash', ['-c', launched], { cwd: root, encoding: 'utf8', env: cleanEnv({ FAKE_SPEC: specFile(root, FAILING) }) });
  assert.equal(raw.status, 1, 'fixture: the launch that bypassed the wrapper fails');

  const tagged = waitSync(root, ['--tag', 'L1'], { TEST_OUTPUT_SECOND_MS: '100' });
  assert.equal(tagged.status, 2, `no run of L1 newer than the one handed out (stdout: ${tagged.stdout})`);
  assert.match(tagged.stderr, /test-output: no new run/);
  assert.equal(tagged.stdout, '', 'the older green run is not handed out again');

  const untagged = waitSync(root, [], { TEST_OUTPUT_SECOND_MS: '100' });
  assert.equal(untagged.status, 2, `untagged too (stdout: ${untagged.stdout})`);
  assert.equal(untagged.stdout, '');
});

test('AC-5: a wait issued before its launch registers waits for it — a reused tag and a tag never seen', async () => {
  const root = temp();
  assert.equal(runSync(root, 'TEST_TAG=L1 node fake/jest.js', PASSING).status, 0);
  assert.equal(waitSync(root, ['--tag', 'L1']).status, 0, 'the earlier L1 run is handed out');

  const early = waitAsync(root, ['--tag', 'L1']);
  await pause(400);
  const relaunch = runBg(root, 'TEST_TAG=L1 node fake/jest.js', FAILING);
  const [got, ran] = await Promise.all([early, relaunch.done]);
  assert.equal(ran.code, 1, 'fixture: the relaunch fails');
  assert.equal(got.status, 1, `the wait reports the relaunch, not the earlier green run (stdout: ${got.stdout}, stderr: ${got.stderr})`);
  assert.equal(got.stdout, ran.stdout);

  const fresh = waitAsync(root, ['--tag', 'L9']);
  await pause(400);
  const first = runBg(root, 'TEST_TAG=L9 node fake/jest.js', { ...FAILING, exit: 3 });
  const [gotFresh, ranFresh] = await Promise.all([fresh, first.done]);
  assert.equal(ranFresh.code, 3);
  assert.equal(gotFresh.status, 3, `a tag with no run yet waits for its launch (stderr: ${gotFresh.stderr})`);
});

test('AC-5: the .waited mark of a run leaves with its log when the 20 newest are kept', () => {
  const root = temp();
  const dir = outDir(root);
  mkdirSync(dir, { recursive: true });
  for (let i = 0; i < 25; i++) {
    const iso = new Date(Date.UTC(2020, 0, 1, 0, 0, i)).toISOString();
    const name = `${iso}-${1000 + i}`;
    writeFileSync(join(dir, `${name}.log`), `old ${i}\n`);
    writeFileSync(join(dir, `${name}.exit`), JSON.stringify({ exit: 0, tag: null, pid: 1000 + i, started: iso, ended: iso }));
    writeFileSync(join(dir, `${name}.waited`), '');
  }
  assert.equal(runSync(root, 'node fake/jest.js', PASSING).status, 0);
  const left = readdirSync(dir);
  const bases = new Set(left.filter((f) => f.endsWith('.log')).map((f) => f.slice(0, -4)));
  assert.equal(bases.size, 20);
  for (const f of left.filter((x) => x.endsWith('.waited'))) assert.ok(bases.has(f.slice(0, -'.waited'.length)), `${f} has its log`);
});

// ------------------------------------------------- AC-2: heavy-slot notices

const CRASH = [
  'file:///repo/server/src/x.spec.ts:3',
  '  const = 1;',
  '        ^',
  'SyntaxError: Unexpected token =',
  '    at loader frame 0 (node:internal/modules/esm/loader:100:7)',
];
const QUEUE = 'heavy: #1 in queue, behind wt-other (test, 0:12)';
const NO_SYSTEMD = 'heavy: systemd-run --user unavailable — running without memory containment';

test('AC-2.f: a heavy-slot notice before a crash with no summary is no recognised output — the last 60 lines, crash included', () => {
  const root = temp();
  const out = [[2, QUEUE], [2, NO_SYSTEMD], ...CRASH.map((l) => [2, l])];
  const r = runSync(root, 'node fake/heavy-slot.mjs run -- node fake/jest.js', { out, exit: 1 });
  assert.equal(r.status, 1, r.stderr);
  assert.deepEqual(linesOf(r.stdout).slice(0, -1), [QUEUE, NO_SYSTEMD, ...CRASH], 'the tail of the output, crash included');
  const long = Array.from({ length: 80 }, (_, i) => `    at frame ${i}`);
  assert.deepEqual(filterTestOutput([QUEUE, ...CRASH, ...long].join('\n')), [...CRASH, ...long].slice(-60), 'past 60 lines, the notice is cut, the tail stays');
});

test('AC-2: a heavy-slot notice stays among the failure lines of a recognised output, and the preempted line alone is still AC-2.h', () => {
  const block = ['  ● a › fails', '', '    Expected: 1'];
  const summary = ['Tests:       1 failed, 1 total'];
  assert.deepEqual(filterTestOutput([QUEUE, 'PASS src/b.spec.ts', ...block, ...summary].join('\n')), [QUEUE, ...block, ...summary]);
  const preempted = 'heavy: preempted by hotfix hf-1, requeued';
  assert.deepEqual(filterTestOutput(['PASS src/a.spec.ts', 'running suite 2 of 9', preempted].join('\n')), [preempted]);
  assert.deepEqual(filterTestOutput([QUEUE, 'PASS src/a.spec.ts', preempted].join('\n')), [QUEUE, preempted]);
});

// ------------------------------------------------- AC-2: jest --verbose

const JEST_VERBOSE = readFileSync(join(FIXTURES, 'jest30-verbose-console.txt'), 'utf8');

test('AC-2: jest --verbose — passing suites’ console blocks after a first `●` failure end it, so a later failure stays in the 200 lines', () => {
  assert.ok(JEST_VERBOSE.split('\n').length > 1000, 'fixture: over a thousand lines of passing-suite console between the failures');
  const got = filterTestOutput(JEST_VERBOSE);
  assert.ok(got.includes('  ● a › fails early'), 'the first failure');
  assert.ok(got.includes('  ● z › fails late'), `the late failure: ${JSON.stringify(got.slice(-8))}`);
  assert.ok(got.includes('    Received: "late"'), 'the late failure’s block');
  assert.ok(got.includes('FAIL /repo/jestverb/src/z.test.js'), 'the FAIL suite line of the late failure');
  assert.ok(!got.some((l) => /debug decision|console\.log|Object\.log/.test(l)), 'no passing-suite console line');
  assert.ok(!got.some((l) => /lines omitted/.test(l)), 'under the cap');
  assert.deepEqual(got.slice(-4), ['Test Suites: 2 failed, 300 passed, 302 total', 'Tests:       2 failed, 300 passed, 302 total', 'Snapshots:   0 total', 'Time:        2.931 s']);
});

test('AC-2: a jest `●` block ends at a line at its own indent or less that is no `●`, and keeps its deeper and blank lines', () => {
  const block = ['  ● a › fails', '', '    expect(received).toBe(expected)', '', '    > 3 | expect(1).toBe(2);', '        |           ^', '', '      at Object.toBe (src/a.test.js:3:11)', ''];
  const consoleBlock = ['  console.log', '    hello', '', '      at Object.log (src/b.test.js:1:9)', ''];
  const got = filterTestOutput([...block, ...consoleBlock, 'PASS src/b.test.js', '  b', '    ✓ passes (2 ms)', '', 'Tests:       1 failed, 1 passed, 2 total'].join('\n'));
  assert.deepEqual(got, [...block, 'Tests:       1 failed, 1 passed, 2 total']);
});

// ---------------------------------------------------- AC-2: vitest 4 errors

const VITEST4 = readFileSync(join(FIXTURES, 'vitest4-failed-tests.txt'), 'utf8');

test('AC-2.c: vitest 4 — the error under each ` FAIL  file > … > test` header (assertion, expected/received, the ❯ frame) reaches the filtered output', () => {
  const got = filterTestOutput(VITEST4);
  const fixture = linesOf(VITEST4);
  for (const name of ['a', 'z']) {
    const at = fixture.findIndex((l) => l.startsWith(` FAIL  src/${name}.test.js > ${name} > `));
    assert.ok(at >= 0, `fixture: the FAIL header of ${name}`);
    const end = fixture.findIndex((l, i) => i > at && l.trimStart().startsWith('⎯'));
    const errorBlock = fixture.slice(at, end).filter((l) => l.trim() !== '');
    assert.ok(errorBlock.some((l) => l.startsWith('AssertionError')), `fixture: an AssertionError under ${name}`);
    assert.ok(errorBlock.some((l) => l.startsWith(' ❯ src/')), `fixture: a ❯ frame under ${name}`);
    let i = 0;
    for (const l of got) if (i < errorBlock.length && l === errorBlock[i]) i += 1;
    assert.equal(i, errorBlock.length, `the error of ${name} in order, missing from: ${errorBlock[i]}`);
  }
  assert.ok(!got.some((l) => l.trimStart().startsWith('⎯')), 'the ⎯ separators go');
  assert.ok(!got.some((l) => /^ RUN |Start at/.test(l)), 'the header and the start time go');
  assert.deepEqual(got.slice(-3), [' Test Files  2 failed | 300 passed (302)', '      Tests  2 failed | 300 passed (302)', '   Duration  2.76s (transform 11.69s, setup 0ms, import 17.46s, tests 782ms, environment 30ms)']);
});

test('AC-2: vitest 4 error blocks count toward the 200-line cap; the summary comes after, uncut', () => {
  const blocks = [];
  for (let n = 0; n < 30; n++) {
    blocks.push(` FAIL  src/f${n}.test.ts > s > t${n}`, `AssertionError: expected ${n} to be ${n + 1}`, '', '- Expected', '+ Received', '', ` ❯ src/f${n}.test.ts:1:1`, '      1| x', '', `⎯⎯⎯[${n + 1}/30]⎯`, '');
  }
  const summary = [' Test Files  30 failed (30)', '      Tests  30 failed (30)'];
  const got = filterTestOutput([...blocks, ...summary].join('\n'));
  assert.equal(got.length, 200 + 1 + summary.length);
  assert.match(got[200], /^test-output: .* (\d+) lines omitted$/);
  assert.deepEqual(got.slice(-2), summary);
});

// ------------------------------------------------------------- AC-3: pipes

test('AC-3: a `|` or `||` joining two runners (each segment a runner alone) is never rewritten', () => {
  for (const cmd of ['npm test | npm test', 'npm --prefix server test || npm --prefix server test', 'cd server | npx jest src/a.spec.ts', 'npx vitest run a | node --test b.test.mjs']) {
    assert.deepEqual(testOutputRewrite(cmd, {}), { rewrite: false }, cmd);
  }
});

test('AC-2.k: run --b64 refuses a piped pair of runners with exit 2 and runs nothing', () => {
  const root = temp();
  const r = spawnSync('node', [CLI(root), 'run', '--b64', b64('node fake/jest.js | node fake/jest.js')], {
    cwd: root,
    encoding: 'utf8',
    env: cleanEnv({ FAKE_SPEC: specFile(root, PASSING) }),
    timeout: 60_000,
  });
  assert.equal(r.status, 2, r.stderr);
  assert.match(r.stderr, /test-output: command is not a test command/);
  assert.deepEqual(logsIn(root), [], 'nothing ran');
  assert.deepEqual(exitsIn(root), []);
});

// ------------- stage-wait-under-180s AC-1: a run that ends around the budgets

const { createRequire: srCreateRequire } = await import('node:module');
const specRows = srCreateRequire(import.meta.url)('../../spec-rows/load.cjs').specRows;
const SR_UNIT = 200; // ms per wait second (TEST_OUTPUT_SECOND_MS)
const SR_RUN_EXIT = 3;
let srBudgetMemo;

// `--max N` out of the prose cell: "none" → [], "`--max 900`" → ['--max', '900'].
function srMaxArgs(cell) {
  const m = /--max (\d+)/.exec(cell);
  return m ? ['--max', m[1]] : [];
}

// The budget of a row of the AC-1 table, and the args that select it: AC-1.a is
// the default budget, AC-1.b the cap.
function srBudget(ex) {
  const row = specRows('stage-wait-under-180s', 'AC-1').find((r) => r.ex === ex);
  assert.ok(row, `row ${ex} exists`);
  return { seconds: Number(/^(\d+) s$/.exec(row['expected: returns after'])[1]), args: srMaxArgs(row.arguments) };
}

const SR_CASES = [
  { id: 'inside-default', title: 'a run that ends inside the default budget hands out its exit', ex: 'a', delta: -10, gaveUp: false },
  { id: 'past-default', title: 'a run that ends past the default budget gets 124 and the still-running line', ex: 'a', delta: 5, gaveUp: true },
  { id: 'inside-cap', title: 'a run that ends past the default but inside the cap of `--max` hands out its exit', ex: 'b', delta: -2.5, gaveUp: false },
  { id: 'past-cap', title: 'a run that ends past the cap of `--max` gets 124 and the still-running line', ex: 'b', delta: 5, gaveUp: true },
];

// All cases run at once, so the batch costs one longest case.
function srBudgetBatch() {
  srBudgetMemo ??= (async () => {
    const root = temp();
    const runs = SR_CASES.map((c) =>
      runBg(root, `TEST_TAG=sr${c.id} node fake/jest.js`, { ...PASSING, exit: SR_RUN_EXIT, sleepMs: (srBudget(c.ex).seconds + c.delta) * SR_UNIT }),
    );
    await until(() => logsIn(root).length === SR_CASES.length, 'the runs to register');
    const logOf = (tag) => {
      const base = readdirSync(outDir(root))
        .filter((f) => f.endsWith('.run'))
        .map((f) => f.slice(0, -4))
        .find((x) => JSON.parse(readFileSync(join(outDir(root), `${x}.run`), 'utf8')).tag === tag);
      assert.ok(base, `the run of ${tag} is registered`);
      return join(outDir(root), `${base}.log`);
    };
    const logs = SR_CASES.map((c) => logOf(`sr${c.id}`));
    const results = await Promise.all(
      SR_CASES.map((c) => waitAsync(root, ['--tag', `sr${c.id}`, ...srBudget(c.ex).args], { TEST_OUTPUT_SECOND_MS: String(SR_UNIT) }, 400 * SR_UNIT)),
    );
    await Promise.all(runs.map((r) => r.done));
    return Object.fromEntries(SR_CASES.map((c, i) => [c.id, { ...results[i], log: logs[i] }]));
  })();
  return srBudgetMemo;
}

for (const c of SR_CASES) {
  test(`stage-wait-under-180s AC-1: ${c.title}`, async () => {
    const got = (await srBudgetBatch())[c.id];
    assert.equal(got.status, c.gaveUp ? 124 : SR_RUN_EXIT, `ms ${got.ms}, stdout: ${got.stdout}, stderr: ${got.stderr}`);
    // Giving up on the default budget or on the cap prints the same line.
    if (c.gaveUp) assert.equal(linesOf(got.stdout).at(-1), `test-output: still running — ${got.log}`);
  });
}

test('stage-runner-sem-espera-longa R-13: wait that gives up still prints `test-output: still running — <log>` and exits 124', async () => {
  const root = temp();
  const bg = runBg(root, 'TEST_TAG=srlong node fake/jest.js', { ...PASSING, sleepMs: 6000 });
  await until(() => logsIn(root).length === 1, 'the run to register');
  const log = join(outDir(root), logsIn(root)[0]);
  const w = await waitAsync(root, ['--tag', 'srlong', '--max', '1'], { TEST_OUTPUT_SECOND_MS: '20' });
  assert.equal(w.status, 124, w.stderr);
  assert.equal(linesOf(w.stdout).at(-1), `test-output: still running — ${log}`);
  await bg.done;
});

// ------------- stage-wait-under-180s: AC-1 (170 s default, 175 s cap), R-4

const SW_UNIT = 100; // ms per wait second
const SW_SLACK_MS = 1500;
let swAc1Memo;

// All rows at once, each in its own root; a run/worker that never ends.
function swAc1Batch() {
  swAc1Memo ??= (async () => {
    const rows = specRows('stage-wait-under-180s', 'AC-1');
    const results = await Promise.all(
      rows.map(async (row) => {
        const args = srMaxArgs(row.arguments);
        const env = { TEST_OUTPUT_SECOND_MS: String(SW_UNIT) };
        const killMs = 400 * SW_UNIT;
        if (row.command.includes('wait-agent')) {
          const root = temp();
          const file = write(root, 'agent.jsonl', JSON.stringify({ type: 'assistant', message: { stop_reason: 'tool_use', content: [{ type: 'tool_use', name: 'Bash', input: { command: 'ls' } }] } }) + '\n');
          const child = spawn('node', [CLI(root), 'wait-agent', file, ...args], { cwd: root, env: cleanEnv(env), stdio: ['ignore', 'pipe', 'pipe'] });
          const t0 = Date.now();
          let stdout = '';
          let stderr = '';
          child.stdout.on('data', (d) => (stdout += d));
          child.stderr.on('data', (d) => (stderr += d));
          const timer = setTimeout(() => child.kill('SIGKILL'), killMs);
          return new Promise((res) =>
            child.on('close', (status) => {
              clearTimeout(timer);
              res({ status, stdout, stderr, ms: Date.now() - t0 });
            }),
          );
        }
        const root = temp();
        runBg(root, `TEST_TAG=sw${row.ex} node fake/jest.js`, { ...PASSING, sleepMs: 500 * SW_UNIT });
        await until(() => logsIn(root).length === 1, 'the run to register');
        return waitAsync(root, ['--tag', `sw${row.ex}`, ...args], env, killMs);
      }),
    );
    return Object.fromEntries(rows.map((row, i) => [row.ex, results[i]]));
  })();
  return swAc1Memo;
}

for (const row of specRows('stage-wait-under-180s', 'AC-1')) {
  test(`stage-wait-under-180s AC-1.${row.ex}: ${row.command} ${row.arguments} → exit ${row['expected: exit']}, back in ${row['expected: returns after']}`, async () => {
    const got = (await swAc1Batch())[row.ex];
    assert.equal(got.status, Number(row['expected: exit']), `ms ${got.ms}, stdout: ${got.stdout}, stderr: ${got.stderr}`);
    const budget = /^(\d+) s$/.exec(row['expected: returns after']);
    if (budget) {
      const ms = Number(budget[1]) * SW_UNIT;
      assert.ok(got.ms >= ms, `back after ${got.ms} ms, before ${ms} ms`);
      assert.ok(got.ms < ms + SW_SLACK_MS, `back after ${got.ms} ms, budget ${ms} ms`);
    } else {
      assert.ok(got.ms < 10 * SW_UNIT * 10, `"${row['expected: returns after']}": back after ${got.ms} ms`);
    }
  });
}

test('stage-wait-under-180s AC-1: WAIT_DEFAULT_S and WAIT_CAP_S are the budgets of the rows', async () => {
  const ns = await import('./test-output.mjs');
  const rows = specRows('stage-wait-under-180s', 'AC-1');
  const secondsOf = (ex) => {
    const row = rows.find((r) => r.ex === ex);
    assert.ok(row, `row ${ex} exists`);
    const m = /^(\d+) s$/.exec(row['expected: returns after']);
    assert.ok(m, `row ${ex} has a seconds budget`);
    return Number(m[1]);
  };
  assert.equal(ns.WAIT_DEFAULT_S, secondsOf('a'));
  assert.equal(ns.WAIT_DEFAULT_S, secondsOf('d'));
  assert.equal(ns.WAIT_CAP_S, secondsOf('b'));
  assert.equal(ns.WAIT_CAP_S, secondsOf('e'));
  assert.equal(ns.WAIT_CAP_S, secondsOf('h'));
});

test('stage-wait-under-180s R-4: WAIT_CAP_S + WAIT_SETTLE_S < hook limit / 1000 < 180, with a hook limit of 178000', async () => {
  const ns = await import('./test-output.mjs');
  assert.equal(typeof ns.WAIT_CAP_S, 'number');
  assert.equal(typeof ns.WAIT_SETTLE_S, 'number');
  assert.equal(typeof ns.WAIT_DEFAULT_S, 'number');
  assert.ok(ns.WAIT_DEFAULT_S <= ns.WAIT_CAP_S);
  const limit = 178000 / 1000;
  assert.ok(limit < 180);
  assert.ok(ns.WAIT_CAP_S + ns.WAIT_SETTLE_S < limit, `${ns.WAIT_CAP_S} + ${ns.WAIT_SETTLE_S} must stay under ${limit}`);
});
