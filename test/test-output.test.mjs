// Feature agent-split-token-cut — the test-output filter.
//   AC-2  `test-output.mjs run --b64 <payload>`: full output to a log, filtered
//         output to stdout, the command's exit code, logs in out/test-output
//   AC-3  testOutputRewrite(command, env): which Bash commands are rewritten
//   AC-4  the PreToolUse(Bash) test-output rewrite, now done by bash-output-filter.mjs
//         (merged there by pipeline-essencial AC-5)
//   AC-5  `test-output.mjs wait [--tag] [--max]`: blocks on the newest run
//   R-1   ∀ exit e ∈ 0..255: `run` exits with e
//   R-2   ∀ output: ≤ 200 failure lines + 1 omitted + summary + the log line,
//         the log holds the whole output
//
// Runners over the approved rows (spec-rows/agent-split-token-cut.json); the
// prose rows map their `ex` to a synthetic fixture below.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/test-output.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { HOOKS, makeRepo, write } from './test-kit.mjs';
import { testOutputRewrite } from './test-output.mjs';
import { factsFilePath } from './gate-mechanic.mjs';
import { withoutTestReporter } from './red-check.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');

const REPO = join(HOOKS, '..', '..');
const SLUG = 'agent-split-token-cut';
const PREFIX = 'node .claude/hooks/test-output.mjs run --b64 ';

// ------------------------------------------------------------------ fixtures

// A fake test runner: prints FAKE_SPEC's lines ([fd, text]) after sleepMs,
// then exits with `exit` or kills itself with `signal`. Dynamic import, so the
// same source runs as `jest.js` (CommonJS) and as `*.mjs`.
const FAKE = [
  "import('node:fs').then((fs) => {",
  "  const spec = JSON.parse(fs.readFileSync(process.env.FAKE_SPEC, 'utf8'));",
  '  const go = () => {',
  "    for (const [fd, line] of spec.out || []) fs.writeSync(fd, line + '\\n');",
  '    if (spec.signal) process.kill(process.pid, spec.signal);',
  '    else process.exit(spec.exit || 0);',
  '  };',
  '  if (spec.sleepMs) setTimeout(go, spec.sleepMs);',
  '  else go();',
  '});',
  '',
].join('\n');

// A real failing node:test file for AC-2.d.
const NODE_TEST = [
  "import { test } from 'node:test';",
  "import assert from 'node:assert/strict';",
  "test('adds', () => assert.equal(1 + 1, 3));",
  "test('passes', () => {});",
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
  const root = makeRepo({
    'fake/jest.js': FAKE,
    'fake/vitest.mjs': FAKE,
    'fake/heavy-slot.mjs': FAKE,
    'fake/n.test.mjs': NODE_TEST,
    'sub/.keep': '',
  });
  temps.push(root);
  return root;
}

// The code spans of a table cell, in order.
const spans = (cell) => [...String(cell).matchAll(/`([^`]*)`/g)].map((m) => m[1]);
const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');
const exitOf = (cell) => Number.parseInt(String(cell), 10);
const linesOf = (text) => {
  const t = String(text ?? '');
  if (t === '') return [];
  const ls = t.split('\n');
  if (ls.at(-1) === '') ls.pop();
  return ls;
};
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// The test-output directory of a worktree: `test-output/` beside the FACTS.
const outDir = (root) => join(dirname(factsFilePath(root, 1)), 'test-output');
const logsIn = (root) => (existsSync(outDir(root)) ? readdirSync(outDir(root)).filter((f) => f.endsWith('.log')) : []);

// No reporter from NODE_OPTIONS: the gate runs this file with
// `--test-reporter=tap` there, and AC-2.d's inner `node --test
// --test-reporter=tap` would get two and refuse to start.
function cleanEnv(extra = {}) {
  const env = withoutTestReporter({ ...process.env, ...extra });
  delete env.NODE_TEST_CONTEXT;
  delete env.FULL_OUTPUT;
  delete env.TEST_TAG;
  return env;
}

let specSeq = 0;
function specFile(root, spec) {
  specSeq += 1;
  return write(root, `fake/spec-${specSeq}.json`, JSON.stringify(spec));
}

const CLI = (root) => join(root, '.claude', 'hooks', 'test-output.mjs');

// `test-output.mjs run --b64 <base64 of cmd>`, synchronous.
function run(root, cmd, { spec = {}, cwd = root, payload = b64(cmd) } = {}) {
  const r = spawnSync('node', [CLI(root), 'run', '--b64', payload], {
    cwd,
    encoding: 'utf8',
    env: cleanEnv({ FAKE_SPEC: specFile(root, spec) }),
    timeout: 60_000,
  });
  return { ...r, lines: linesOf(r.stdout) };
}

// The last stdout line names the log; returns its absolute path, checked.
function logOf(root, res, cwd = root) {
  const last = res.lines.at(-1) ?? '';
  const m = last.match(/^test-output: log (.+)$/);
  assert.ok(m, `the last stdout line names the log: ${JSON.stringify(last)} (stderr: ${res.stderr})`);
  const abs = resolve(cwd, m[1]);
  assert.equal(dirname(abs), outDir(root), 'the log lives in out/test-output of the worktree');
  assert.ok(existsSync(abs), `the log ${abs} exists`);
  return abs;
}

// `sub` holds `rest` in order, not necessarily contiguous.
function inOrder(sub, rest, what) {
  let i = 0;
  for (const line of sub) {
    if (i < rest.length && line === rest[i]) i += 1;
  }
  assert.equal(i, rest.length, `${what}: missing in order from ${rest[i]}`);
}

// Filtered failure lines: from the first `●` to the line before the summary.
const isJestSummary = (l) => /^(Test Suites:|Tests:|Snapshots:|Time:)/.test(l.trimStart());

const JEST_PASS_NOISE = ['> server@0.0.1 test', '> jest', '', 'PASS src/a.spec.ts', 'PASS src/b.spec.ts', ''];

function jestBlock(i, stackLines) {
  return [
    `  ● math › case ${i}`,
    '',
    '    expect(received).toBe(expected) // Object.is equality',
    '',
    `    Expected: ${i + 1}`,
    `    Received: ${i}`,
    '',
    `      ${i} | it('case ${i}', () => {`,
    `    > ${i + 1} |   expect(add(${i}, 0)).toBe(${i + 1});`,
    ...Array.from({ length: stackLines }, (_, k) => `      at Object.<anonymous> (src/math.spec.ts:${k + 3}:${i + 1})`),
    '',
  ];
}

function jestSummary(failed, passed) {
  return [
    `Test Suites: ${failed ? '1 failed, ' : ''}2 passed, ${failed ? 3 : 2} total`,
    `Tests:       ${failed ? `${failed} failed, ` : ''}${passed} passed, ${failed + passed} total`,
    'Snapshots:   0 total',
    'Time:        2.104 s',
    'Ran all test suites.',
  ];
}

// AC-2 rows are prose: each `ex` → { cmd, spec, check }.
const AC2 = {
  a: (row) => {
    // jest without Snapshots: the row lists exactly Test Suites/Tests/Time.
    const out = [...JEST_PASS_NOISE, ...jestSummary(0, 6).filter((l) => !l.startsWith('Snapshots:'))];
    const want = spans(row['expected: filtered stdout']);
    return {
      cmd: 'node fake/jest.js',
      spec: { out: out.map((l) => [1, l]), exit: Number(row['command exit']) },
      printed: out,
      check: (body) => {
        assert.ok(want.length > 0, 'the row names summary lines');
        assert.deepEqual(body, out.filter((l) => want.some((p) => l.trimStart().startsWith(p))));
      },
    };
  },
  b: (row) => {
    const stack = Number(String(row['runner / command output']).match(/(\d+) stack lines/)?.[1]);
    assert.ok(stack > 0, 'the row names the stack length');
    const block = jestBlock(1, stack);
    const summary = jestSummary(1, 4);
    const out = ['PASS src/ok.spec.ts', '  console.log', '    hello from a passing test', '', ...block, ...summary];
    return {
      cmd: 'node fake/jest.js',
      spec: { out: out.map((l) => [1, l]), exit: Number(row['command exit']) },
      printed: out,
      check: (body) => {
        assert.ok(spans(row['expected: filtered stdout']).includes('●'));
        assert.deepEqual(body, [...block, ...summary.filter(isJestSummary)]);
      },
    };
  },
  c: (row) => {
    const fail = ' FAIL  src/a.test.tsx > Card > renders the title';
    const cross = ' × Card > renders the title 8ms';
    const error = ["AssertionError: expected 'a' to be 'b' // Object.is equality", '- Expected: "b"', '+ Received: "a"', ' ❯ src/a.test.tsx:12:30'];
    const noise = [' RUN  v3.2.4 /repo/frontend', ' ✓ src/ok.test.tsx (3 tests) 12ms', ' ⎯⎯⎯ after the blank line ⎯⎯⎯', '   Start at  10:00:00'];
    const summary = [' Test Files  1 failed | 1 passed (2)', '      Tests  1 failed | 3 passed (4)'];
    const out = [noise[0], '', noise[1], fail, cross, ...error, '', noise[2], noise[3], ...summary, '   Duration  1.20s'];
    return {
      cmd: 'node fake/vitest.mjs',
      spec: { out: out.map((l) => [1, l]), exit: Number(row['command exit']) },
      printed: out,
      check: (body) => {
        const want = spans(row['expected: filtered stdout']);
        for (const p of want) assert.ok(body.some((l) => l.trimStart().startsWith(p)), `a filtered line starts with ${p}`);
        inOrder(body, [fail, cross, ...error, ...summary], 'FAIL, ×, its error, the summary');
        for (const n of noise) assert.ok(!body.includes(n), `noise filtered out: ${n}`);
      },
    };
  },
  d: (row) => ({
    cmd: 'unset NODE_TEST_CONTEXT; node --test --test-reporter=tap fake/n.test.mjs',
    spec: {},
    printed: null,
    check: (body, logText) => {
      const full = linesOf(logText);
      const at = full.findIndex((l) => /^\s*not ok\b/.test(l));
      assert.ok(at >= 0, 'the log holds the `not ok` line');
      const end = full.findIndex((l, i) => i > at && l.trim() === '...');
      assert.ok(end > at, 'the log holds the YAML block of the `not ok`');
      const yaml = full.slice(at, end + 1).filter((l) => l.trim() !== '');
      const [, ...summaries] = spans(row['expected: filtered stdout']);
      const summary = summaries.map((p) => full.find((l) => l.startsWith(p)));
      for (const [i, p] of summaries.entries()) assert.ok(summary[i], `the log holds a ${p} line`);
      inOrder(body, [...yaml, ...summary], 'the `not ok`, its YAML block, # pass, # fail');
      assert.ok(!body.some((l) => /^\s*ok \d/.test(l)), 'the passing test is filtered out');
      assert.ok(!body.includes('TAP version 13'), 'the TAP header is filtered out');
    },
  }),
  e: (row) => {
    const n = Number(String(row['runner / command output']).match(/(\d+) tests fail/)?.[1]);
    assert.ok(n > 0, 'the row names the failure count');
    const failures = Array.from({ length: n }, (_, i) => jestBlock(i + 1, 12)).flat();
    const summary = jestSummary(n, 3);
    const out = ['PASS src/ok.spec.ts', '', ...failures, ...summary];
    const [omittedSpan] = spans(row['expected: filtered stdout']);
    const omitted = new RegExp('^' + escapeRe(omittedSpan).replace('…', '.*?').replace('<n>', '(\\d+)') + '$');
    return {
      cmd: 'node fake/jest.js',
      spec: { out: out.map((l) => [1, l]), exit: Number(row['command exit']) },
      printed: out,
      check: (body) => {
        assert.ok(failures.length > 200, `the fixture has more than 200 failure lines (${failures.length})`);
        assert.deepEqual(body.slice(0, 200), failures.slice(0, 200), 'the first 200 filtered lines');
        const m = String(body[200]).match(omitted);
        assert.ok(m, `line 201 is the omitted line: ${body[200]}`);
        assert.equal(Number(m[1]), failures.length - 200, 'the omitted count');
        assert.deepEqual(body.slice(201), summary.filter(isJestSummary), 'the summary, uncut, after the omitted line');
      },
    };
  },
  f: (row) => {
    const last = Number(String(row['expected: filtered stdout']).match(/last (\d+) lines/)?.[1]);
    assert.ok(last > 0, 'the row names how many lines');
    const out = [
      'file:///repo/server/src/x.spec.ts:3',
      '  const = 1;',
      '        ^',
      "SyntaxError: Unexpected token '='",
      ...Array.from({ length: 96 }, (_, i) => `    at loader frame ${i} (node:internal/modules/esm/loader:${100 + i}:7)`),
    ];
    return {
      cmd: 'node fake/jest.js',
      spec: { out: out.map((l) => [2, l]), exit: Number(row['command exit']) },
      printed: out,
      check: (body) => assert.deepEqual(body, out.slice(-last)),
    };
  },
  h: (row) => {
    const [heavySpan] = spans(row['expected: filtered stdout']);
    const heavyPrefix = heavySpan.replace(/\s*…$/, '');
    const heavy = `${heavyPrefix} by hotfix hf-1 — slot released`;
    return {
      cmd: 'node fake/heavy-slot.mjs run -- node fake/jest.js',
      spec: { out: [[1, 'PASS src/a.spec.ts'], [1, 'running suite 2 of 9'], [2, heavy]], exit: Number(row['command exit']) },
      printed: ['PASS src/a.spec.ts', 'running suite 2 of 9', heavy],
      check: (body) => assert.deepEqual(body, [heavy]),
    };
  },
  i: (row) => ({
    cmd: 'node fake/jest.js',
    spec: { out: [], exit: Number(row['command exit']) },
    printed: [],
    check: (body) => assert.deepEqual(body, []),
  }),
  j: (row) => {
    const last = Number(String(row['expected: filtered stdout']).match(/last (\d+) lines/)?.[1]);
    assert.ok(last > 0, 'the row names how many lines');
    const out = Array.from({ length: 80 }, (_, i) => `progress ${i}: compiling module ${i}`);
    return {
      cmd: 'node fake/jest.js',
      spec: { out: out.map((l) => [1, l]), signal: 'SIGKILL' },
      printed: out,
      check: (body) => assert.deepEqual(body, out.slice(-last)),
    };
  },
  l: (row) => {
    const [line] = spans(row['runner / command output']);
    const password = new URL(line.slice(line.indexOf('=') + 1)).password;
    assert.ok(password, 'the row carries a password');
    const out = ['booting test database', line, 'PASS src/db.spec.ts'];
    return {
      cmd: 'node fake/jest.js',
      spec: { out: out.map((l) => [1, l]), exit: Number(row['command exit']) },
      printed: out.filter((l) => l !== line),
      check: (body, logText, logPath) => {
        const [mask] = spans(row['expected: filtered stdout']);
        assert.ok(!logText.includes(password), 'the password is not in the log');
        assert.ok(logText.includes(mask), `the log carries the mask ${mask}`);
        assert.equal(statSync(logPath).mode & 0o777, 0o600, 'the log is written with mode 0600');
      },
    };
  },
};

// ---------------------------------------------------------------------- AC-2

for (const row of specRows('agent-split-token-cut', 'AC-2')) {
  test(`AC-2.${row.ex}: ${row['runner / command output']} → exit ${row['expected: exit']}`, () => {
    const root = temp();
    const expectedExit = exitOf(row['expected: exit']);

    if (row.ex === 'g' || row.ex === 'k') {
      // Refusals: nothing runs, the message goes to stderr.
      const [message] = spans(row['expected: filtered stdout']);
      let res;
      if (row.ex === 'g') {
        res = run(root, '', { payload: '%%%not-base64%%%' });
      } else {
        const [cmd] = spans(row['runner / command output']);
        const target = cmd.split(/\s+/).at(-1);
        write(root, target, 'must survive\n');
        res = run(root, cmd);
        assert.ok(existsSync(join(root, target)), `nothing ran: ${target} still exists`);
      }
      assert.equal(res.status, expectedExit, `exit (stderr: ${res.stderr})`);
      assert.ok(res.stderr.includes(message), `stderr carries ${message}: ${res.stderr}`);
      assert.equal(res.stdout.trim(), '', 'nothing on stdout');
      assert.deepEqual(logsIn(root), [], 'no log: nothing ran');
      return;
    }

    const build = AC2[row.ex];
    assert.ok(build, `AC-2: no fixture for row ${row.ex}`);
    const fx = build(row);
    const res = run(root, fx.cmd, { spec: fx.spec });
    assert.equal(res.status, expectedExit, `exit (stderr: ${res.stderr})`);
    const logPath = logOf(root, res);
    const logText = readFileSync(logPath, 'utf8');
    if (fx.printed) inOrder(linesOf(logText), fx.printed.filter((l) => !fx.spec.out?.some(([fd, t]) => fd === 2 && t === l)), 'the log holds the stdout');
    if (fx.printed) {
      const errLines = (fx.spec.out ?? []).filter(([fd]) => fd === 2).map(([, t]) => t);
      inOrder(linesOf(logText), errLines, 'the log holds the stderr');
    }
    fx.check(res.lines.slice(0, -1), logText, logPath);
  });
}

test('AC-2: each run has its own <iso>-<pid>.log and a .exit with { exit, tag, pid, started, ended }', () => {
  const root = temp();
  const res = run(root, 'TEST_TAG=L7 node fake/jest.js', { spec: { out: [[1, 'hello']], exit: 3 } });
  assert.equal(res.status, 3, res.stderr);
  const logPath = logOf(root, res);
  assert.match(basename(logPath), /^.+-\d+\.log$/, 'named <iso>-<pid>.log');
  const exitPath = logPath.replace(/\.log$/, '.exit');
  assert.ok(existsSync(exitPath), `${exitPath} exists`);
  const rec = JSON.parse(readFileSync(exitPath, 'utf8'));
  assert.deepEqual(Object.keys(rec).sort(), ['ended', 'exit', 'pid', 'started', 'tag']);
  assert.equal(rec.exit, 3);
  assert.equal(rec.tag, 'L7');
  assert.equal(String(rec.pid), basename(logPath).match(/-(\d+)\.log$/)[1], 'the pid of the name');
  assert.ok(Date.parse(rec.started) <= Date.parse(rec.ended), 'started ≤ ended');
  const second = run(root, 'node fake/jest.js', { spec: { out: [], exit: 0 } });
  assert.notEqual(logOf(root, second), logPath, 'a second run has its own log');
});

test('AC-2: the log directory is the worktree’s out/test-output, never the cwd of the command', () => {
  const root = temp();
  const cwd = join(root, 'sub');
  const res = run(root, 'node ../fake/jest.js', { spec: { out: [[1, 'from sub']], exit: 0 }, cwd });
  assert.equal(res.status, 0, res.stderr);
  logOf(root, res, cwd);
  assert.deepEqual(readdirSync(cwd), ['.keep'], 'nothing written in the cwd');
});

test('AC-2: only the 20 newest logs are kept', () => {
  const root = temp();
  const dir = outDir(root);
  mkdirSync(dir, { recursive: true });
  const seeded = [];
  for (let i = 0; i < 25; i++) {
    const iso = new Date(Date.UTC(2020, 0, 1, 0, 0, i)).toISOString();
    const name = `${iso}-${1000 + i}`;
    writeFileSync(join(dir, `${name}.log`), `old ${i}\n`);
    writeFileSync(join(dir, `${name}.exit`), JSON.stringify({ exit: 0, tag: null, pid: 1000 + i, started: iso, ended: iso }));
    const t = new Date(Date.UTC(2020, 0, 1, 0, 0, i));
    utimesSync(join(dir, `${name}.log`), t, t);
    utimesSync(join(dir, `${name}.exit`), t, t);
    seeded.push(`${name}.log`);
  }
  const res = run(root, 'node fake/jest.js', { spec: { out: [[1, 'new']], exit: 0 } });
  assert.equal(res.status, 0, res.stderr);
  const newest = basename(logOf(root, res));
  const kept = logsIn(root).sort();
  assert.equal(kept.length, 20, `20 logs kept: ${kept.length}`);
  assert.ok(kept.includes(newest), 'the new log is kept');
  assert.deepEqual(kept.filter((f) => f !== newest).sort(), seeded.slice(-19).sort(), 'the oldest are the ones removed');
});

// stage-runner-sem-espera-longa: the settle and the budget of `wait-agent`. These
// sit here, not with the other wait-agent tests at the end of the file, because
// the test lock's line scanner reads the regex of envOf below as a bracket left
// open up to the end of the file, and so refuses any line inserted after it.
// Nothing here reads the helpers of that section: they are not declared yet.
function swDir() {
  const d = mkdtempSync(join(tmpdir(), 'wait-agent-settle-'));
  temps.push(d);
  return d;
}

function swWait(file, args, unitMs) {
  const env = { ...process.env };
  for (const k of ['NODE_TEST_CONTEXT', 'FULL_OUTPUT', 'TEST_TAG', 'TEST_OUTPUT_SECOND_MS']) delete env[k];
  if (unitMs !== undefined) env.TEST_OUTPUT_SECOND_MS = String(unitMs);
  const t0 = Date.now();
  const child = spawn('node', [join(HOOKS, 'test-output.mjs'), 'wait-agent', file, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (d) => (stdout += d));
  child.stderr.on('data', (d) => (stderr += d));
  const killer = setTimeout(() => child.kill('SIGKILL'), 60_000);
  return new Promise((res) =>
    child.on('close', (status) => {
      clearTimeout(killer);
      res({ status, stdout, stderr, ms: Date.now() - t0 });
    }),
  );
}

const swLines = (...lines) => lines.map((l) => JSON.stringify(l) + '\n').join('');
const SW_TOOL = { type: 'assistant', message: { stop_reason: 'tool_use', content: [{ type: 'tool_use', name: 'Bash', input: { command: 'ls' } }] } };
const SW_RESULT = { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'x', content: 'ok' }] } };
const SW_REMINDER = { type: 'user', message: { content: 'Your report has not been delivered' } };
const SW_MARK = { type: 'user', toolEndsTurn: true };
const swDraft = (text) => ({ type: 'assistant', message: { stop_reason: 'end_turn', content: [{ type: 'text', text }] } });
const swHandback = (message) => ({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'SubagentHandback', input: { message } }] } });
const swFile = (...lines) => {
  const file = join(swDir(), 'agent.jsonl');
  writeFileSync(file, swLines(...lines));
  return file;
};
const swAppendAt = (file, steps) => steps.map(([ms, line]) => setTimeout(() => writeFileSync(file, swLines(line), { flag: 'a' }), ms));

test('stage-runner-sem-espera-longa AC-5: a draft by end_turn followed by a reminder, tool calls and a handback gives the handback, not the draft', async () => {
  const file = swFile(SW_TOOL, swDraft('draft'));
  const timers = swAppendAt(file, [[400, SW_REMINDER], [800, SW_TOOL], [1200, SW_RESULT], [1600, swHandback('final')], [1650, SW_MARK]]);
  const r = await swWait(file, ['--max', '20']);
  timers.forEach(clearTimeout);
  assert.equal(r.status, 0, `stdout: ${r.stdout}, stderr: ${r.stderr}`);
  assert.equal(r.stdout, 'final\n');
});

test('stage-runner-sem-espera-longa AC-5: an end by stop_reason waits 2 wait seconds of an unchanged file; the mark of toolEndsTurn waits for nothing', async () => {
  const soft = swFile(SW_TOOL, swDraft('R'));
  const hard = swFile(SW_TOOL, swHandback('R'), SW_MARK);
  // A 5 s clock: a settle of the mark would show as 10 s, far above any startup.
  const [settled, marked] = await Promise.all([swWait(soft, ['--max', '20'], 1000), swWait(hard, ['--max', '20'], 5000)]);
  assert.equal(settled.status, 0, settled.stderr);
  assert.equal(settled.stdout, 'R\n');
  assert.ok(settled.ms >= 2000, `settled after ${settled.ms} ms`);
  assert.equal(marked.status, 0, marked.stderr);
  assert.equal(marked.stdout, 'R\n');
  assert.ok(marked.ms < 10_000, `marked after ${marked.ms} ms`);
});

test('stage-runner-sem-espera-longa AC-6: a settle open at the deadline finishes past it, and a line after the deadline that reopens the worker is 124 without the draft', async () => {
  const quiet = swFile(SW_TOOL, swDraft('draft'));
  const reopened = swFile(SW_TOOL, swDraft('draft'));
  const timers = swAppendAt(reopened, [[1500, SW_TOOL]]);
  const [q, o] = await Promise.all([swWait(quiet, ['--max', '1'], 1000), swWait(reopened, ['--max', '1'], 1000)]);
  timers.forEach(clearTimeout);
  assert.equal(q.status, 0, q.stderr);
  assert.equal(q.stdout, 'draft\n');
  assert.ok(q.ms >= 2000, `settled after ${q.ms} ms`);
  assert.equal(o.status, 124, `stdout: ${o.stdout}`);
  assert.match(o.stdout, /^test-output: worker still running — idle 0 min — /);
  assert.ok(!o.stdout.includes('draft'));
});

test('stage-runner-sem-espera-longa AC-6: a file that keeps growing on stop_reason lines cannot extend the wait past deadline + settle', async () => {
  const file = swFile(SW_TOOL, swDraft('draft'));
  const grow = setInterval(() => writeFileSync(file, swLines(swDraft('draft')), { flag: 'a' }), 100);
  const r = await swWait(file, ['--max', '1'], 1000);
  clearInterval(grow);
  assert.equal(r.status, 124, `stdout: ${r.stdout}, after ${r.ms} ms`);
  assert.match(r.stdout, /^test-output: worker still running — idle 0 min — /);
  assert.ok(r.ms >= 3000, `stopped after ${r.ms} ms`);
  // The size of the settle against the 180 s cut is R-4, in test-output-gate.test.mjs.
  assert.ok(r.ms < 7000, `stopped after ${r.ms} ms`);
});

// The budgets of wait-agent, from the rows of stage-wait-under-180s AC-1:
// d is the default and e the cap selected by `--max 900`.
function swBudget(ex) {
  const row = specRows('stage-wait-under-180s', 'AC-1').find((r) => r.ex === ex);
  assert.ok(row, `AC-1 row ${ex} exists`);
  const max = /--max (\d+)/.exec(row.arguments);
  return { seconds: Number.parseInt(row['expected: returns after'], 10), args: max ? ['--max', max[1]] : [] };
}
const SW_BUDGETS = [['without --max: the default', swBudget('d')], ['with --max 900: the cap', swBudget('e')]];

// The worker ends at 600 wait seconds, long after both budgets and well before a
// budget of 900, on a 20 ms-per-second clock.
for (const [name, { args }] of SW_BUDGETS) {
  test(`stage-wait-under-180s AC-1: a worker that ends at 600 s, ${name} → 124 before it ends`, async () => {
    const file = swFile(SW_RESULT, SW_TOOL);
    const timers = swAppendAt(file, [[600 * 20, swHandback('R')], [600 * 20 + 1, SW_MARK]]);
    const r = await swWait(file, args, 20);
    timers.forEach(clearTimeout);
    assert.equal(r.status, 124, `stdout: ${r.stdout}`);
    assert.match(r.stdout, /^test-output: worker still running/);
  });
}

// The size of the budget, on a 40 ms-per-second clock: a worker that never ends
// gives 124 at the deadline, whatever else happens. The floor is exact, as the wait
// starts after t0. The ceiling is 260 wait seconds (10.4 s), over 3 s above the
// budget, so a loaded machine stays under it while any budget of 260 s or more,
// like the old 270/280, is over it by arithmetic.
for (const [name, { seconds: budget, args }] of SW_BUDGETS) {
  test(`stage-wait-under-180s AC-1: a worker that never ends, ${name} → 124 at that budget, neither before it nor at 260 s`, async () => {
    const r = await swWait(swFile(SW_RESULT, SW_TOOL), args, 40);
    assert.equal(r.status, 124, `stdout: ${r.stdout}, after ${r.ms} ms`);
    assert.match(r.stdout, /^test-output: worker still running/);
    assert.ok(r.ms >= budget * 40, `124 after ${r.ms} ms, before the budget of ${budget} s (${budget * 40} ms)`);
    assert.ok(r.ms < 260 * 40, `124 after ${r.ms} ms, the budget of ${budget} s is ${budget * 40} ms`);
  });
}

// ---------------------------------------------------------------------- AC-3

// `{ FULL_OUTPUT: "1" }` (a JS literal in the row) → an object.
function envOf(cell) {
  const s = String(cell).replace(/`/g, '').trim();
  return JSON.parse(s.replace(/([{,]\s*)([A-Za-z_]\w*)\s*:/g, '$1"$2":'));
}

function commandOf(cell) {
  const c = String(cell);
  if (c === '(empty)') return '';
  const [cmd] = spans(c);
  assert.ok(cmd !== undefined, `AC-3: a command in the row: ${c}`);
  return cmd;
}

for (const row of specRows('agent-split-token-cut', 'AC-3')) {
  test(`AC-3.${row.ex}: ${row.command || '(empty)'} with env ${row.env} → rewrite ${row['expected: rewrite']}`, () => {
    const command = commandOf(row.command);
    const env = envOf(row.env);
    const verdict = String(row['expected: rewrite']).match(/^(true|false)\b/)?.[1];
    assert.ok(verdict, `AC-3: a verdict in the row: ${row['expected: rewrite']}`);
    const got = testOutputRewrite(command, env);
    if (verdict === 'true') {
      assert.deepEqual(got, { rewrite: true, command: PREFIX + b64(command) });
    } else {
      assert.deepEqual(got, { rewrite: false });
    }
  });
}

test('AC-3: a test command joined by |, ||, a lone &, $(, backticks, a subshell or bash -c, e2e or over 64 KiB is never rewritten', () => {
  const runners = ['npm --prefix server test', 'npx jest src/a.spec.ts', 'npx vitest run src/a.test.tsx', 'node --test x.test.mjs', 'npm run test:db'];
  for (const c of runners) {
    assert.deepEqual(testOutputRewrite(c, {}), { rewrite: true, command: PREFIX + b64(c) }, `the bare runner is rewritten: ${c}`);
    const never = [
      `${c} | cat`,
      `${c} || true`,
      `${c} &`,
      `${c} & echo started`,
      `echo $(${c})`,
      `echo \`${c}\``,
      `(${c})`,
      `bash -c "${c}"`,
      `${c} -- ${'a'.repeat(64 * 1024)}`,
    ];
    for (const n of never) assert.deepEqual(testOutputRewrite(n, {}), { rewrite: false }, n.slice(0, 80));
  }
  for (const e2e of ['npx playwright test', 'node scripts/e2e/run.mjs', 'cd e2e && npx playwright test smoke.spec.ts']) {
    assert.deepEqual(testOutputRewrite(e2e, {}), { rewrite: false }, e2e);
  }
});

test('AC-3: separators inside quotes do not split segments', () => {
  const c = 'npm --prefix server test -- -t "adds; subtracts && divides"';
  assert.deepEqual(testOutputRewrite(c, {}), { rewrite: true, command: PREFIX + b64(c) });
  const nl = 'cd server\nexport CI=1\nnpx jest src/y.spec.ts';
  assert.deepEqual(testOutputRewrite(nl, {}), { rewrite: true, command: PREFIX + b64(nl) });
});

// ---------------------------------------------------------------------- AC-4

// The test-output rewrite of PreToolUse(Bash) lives in bash-output-filter.mjs
// (pipeline-essencial AC-5): the rows of AC-4 are run against that hook.
function filterHook(input) {
  const cwd = mkdtempSync(join(tmpdir(), 'to-hook-'));
  temps.push(cwd);
  return spawnSync('node', [join(HOOKS, 'bash-output-filter.mjs')], {
    cwd,
    input,
    encoding: 'utf8',
    env: cleanEnv(),
    timeout: 30_000,
  });
}

const bash = (command) => JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, cwd: REPO });

// Each `ex` → the hook inputs it stands for.
const AC4 = {
  a: (cell) => [bash(spans(cell)[0])],
  b: (cell) => [bash(spans(cell)[0])],
  c: () => ['{ this is not json'],
  d: (cell) => [
    JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: spans(cell)[1], tool_input: { file_path: '/x', command: 'npm --prefix socket test' } }),
  ],
  e: () => [
    JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { description: 'no command' } }),
    JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 42 } }),
  ],
};

// Row b (`git status`) checked the source repository's own run, not the engine.
for (const row of specRows('agent-split-token-cut', 'AC-4').filter((r) => r.ex !== 'b')) {
  const cell = row['hook input (`tool_input.command`)'];
  test(`AC-4.${row.ex}: ${cell} → ${row['expected: hook stdout']}, exit ${row['expected: exit']}`, () => {
    const inputs = AC4[row.ex]?.(cell);
    assert.ok(inputs, `AC-4: no fixture for row ${row.ex}`);
    const expected = String(row['expected: hook stdout']);
    for (const input of inputs) {
      const r = filterHook(input);
      assert.equal(r.status, exitOf(row['expected: exit']), `exit (stderr: ${r.stderr})`);
      if (expected === 'empty') {
        assert.equal(r.stdout.trim(), '', 'nothing on stdout');
        continue;
      }
      const [, eventName, , prefix] = spans(expected);
      let out = null;
      try {
        out = JSON.parse(r.stdout);
      } catch {
        assert.fail(`the hook prints JSON: ${r.stdout}`);
      }
      const hso = out?.hookSpecificOutput;
      assert.ok(hso && typeof hso === 'object', 'hookSpecificOutput is an object');
      assert.equal(hso.hookEventName, eventName);
      assert.ok(!('permissionDecision' in hso), 'the hook decides no permission');
      const cmd = hso.updatedInput?.command;
      assert.ok(typeof cmd === 'string' && cmd.startsWith(prefix), `updatedInput.command starts with ${prefix}: ${cmd}`);
      assert.equal(Buffer.from(cmd.slice(prefix.length), 'base64').toString('utf8'), spans(cell)[0], 'the payload is the original command');
    }
  });
}

// The registration order against the guards is pipeline-essencial AC-5, in
// pipeline-essencial.test.mjs; here only that the hook runs on Bash and the
// wrapper it rewrites to is allowed.
test('AC-4: settings.json registers bash-output-filter.mjs on PreToolUse(Bash) and allows test-output.mjs', () => {
  const settings = JSON.parse(readFileSync(join(REPO, '.claude', 'settings.json'), 'utf8'));
  const entries = settings.hooks?.PreToolUse ?? [];
  const hit = entries.find(
    (e) => new RegExp(`^(?:${e.matcher ?? ''})$`).test('Bash') && (e.hooks ?? []).some((h) => String(h.command).includes('.claude/hooks/bash-output-filter.mjs')),
  );
  assert.ok(hit, 'a PreToolUse entry whose matcher takes Bash runs bash-output-filter.mjs');
  assert.ok((settings.permissions?.allow ?? []).includes('Bash(node .claude/hooks/test-output.mjs *)'), 'permissions.allow lets test-output.mjs run');
});

// ---------------------------------------------------------------------- AC-5

// `run` in the background, in its own process group; resolves on exit.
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
  const done = new Promise((res) => child.on('close', (code, signal) => res({ code, signal, stdout, stderr })));
  let exited = false;
  done.then(() => (exited = true));
  return { child, done, exited: () => exited, stderr: () => stderr };
}

const pause = (ms) => new Promise((r) => setTimeout(r, ms));

// Waits until the background run has a log in out/test-output.
async function started(root, bg, before = []) {
  for (let i = 0; i < 200; i++) {
    const fresh = logsIn(root).filter((f) => !before.includes(f));
    if (fresh.length) return join(outDir(root), fresh[0]);
    if (bg.exited()) assert.fail(`the background run exited before writing a log: ${bg.stderr()}`);
    await pause(50);
  }
  return assert.fail('the background run wrote no log in 10 s');
}

function waitCli(root, args, timeout = 60_000) {
  return spawnSync('node', [CLI(root), 'wait', ...args], { cwd: root, encoding: 'utf8', env: cleanEnv(), timeout });
}

const RUNNING = { out: [[1, 'still running']], sleepMs: 120_000 };
const FAILED = { out: [[1, '  ● math › fails'], [1, '    Expected: 1'], [1, ''], [1, 'Tests:       1 failed, 1 total']], exit: 1 };

// Each `ex` → the state of the newest run, set up through `run` itself.
const AC5 = {
  a: async (root) => ({ ref: run(root, 'node fake/jest.js', { spec: FAILED }) }),
  b: async (root) => {
    const bg = runBg(root, 'node fake/jest.js', { out: [[1, 'Tests:       2 passed, 2 total']], exit: 0, sleepMs: 2000 });
    await started(root, bg);
    return { bg };
  },
  c: async (root) => ({ log: await started(root, runBg(root, 'node fake/jest.js', RUNNING)) }),
  d: async () => ({}),
  e: async (root) => ({ log: await started(root, runBg(root, 'node fake/jest.js', RUNNING)) }),
  f: async (root) => ({ log: await started(root, runBg(root, 'node fake/jest.js', RUNNING)) }),
  g: async (root) => ({ log: await started(root, runBg(root, 'node fake/jest.js', RUNNING)) }),
  h: async (root) => {
    const bg = runBg(root, 'node fake/jest.js', RUNNING);
    const log = await started(root, bg);
    process.kill(-bg.child.pid, 'SIGKILL');
    await bg.done;
    assert.ok(!existsSync(log.replace(/\.log$/, '.exit')), 'the killed run left no .exit');
    return { log };
  },
  i: async (root) => {
    const ref = run(root, 'TEST_TAG=L1 node fake/jest.js', { spec: FAILED });
    const before = logsIn(root);
    await started(root, runBg(root, 'TEST_TAG=L2 node fake/jest.js', RUNNING), before);
    return { ref, args: ['--tag', 'L1'] };
  },
};

for (const row of specRows('agent-split-token-cut', 'AC-5')) {
  const max = String(row['`--max`']).replace(/`/g, '');
  test(`AC-5.${row.ex}: ${row['state of the latest run']}, --max ${max} → ${row['expected: stdout']}, exit ${row['expected: exit']}`, async () => {
    const root = temp();
    const setup = AC5[row.ex];
    assert.ok(setup, `AC-5: no fixture for row ${row.ex}`);
    const st = await setup(root);
    const args = [...(st.args ?? []), '--max', max];
    const expected = String(row['expected: stdout']);
    const expectedExit = exitOf(row['expected: exit']);

    if (/^the deadline becomes (\d+)/.test(expected)) {
      // e: 900 is accepted and clamped; a 590 s wait is out of reach of a test,
      // so the row is pinned as far as "still blocking, not refused" (see report).
      const r = waitCli(root, args, 3000);
      assert.equal(r.signal, 'SIGTERM', `wait --max ${max} still blocks after 3 s (status ${r.status}, stderr ${r.stderr})`);
      assert.ok(!r.stderr.includes('invalid --max'), `--max ${max} is not refused`);
      assert.ok(expectedExit === 124, 'the row ends like c');
      return;
    }

    const r = waitCli(root, args);
    assert.equal(r.status, expectedExit, `exit (stdout: ${r.stdout}, stderr: ${r.stderr})`);

    if (/filtered output/.test(expected)) {
      const ref = st.ref ?? (await st.bg.done);
      const refOut = st.ref ? st.ref.stdout : ref.stdout;
      assert.ok(linesOf(refOut).at(-1)?.startsWith('test-output: log '), `the run itself printed its filtered output: ${refOut}`);
      assert.equal(r.stdout, refOut, 'the filtered output of that run');
      return;
    }
    const [message] = spans(expected);
    assert.ok(message, `AC-5: a message in the row: ${expected}`);
    if (/\(stderr\)/.test(expected)) {
      assert.ok(r.stderr.includes(message), `stderr carries ${message}: ${r.stderr}`);
      assert.equal(r.stdout.trim(), '', 'nothing on stdout');
      return;
    }
    const re = new RegExp('^' + escapeRe(message).replace('<log>', '(.+)') + '$');
    const line = linesOf(r.stdout).at(-1) ?? '';
    const m = line.match(re);
    assert.ok(m, `stdout is ${message}: ${r.stdout}`);
    assert.equal(resolve(root, m[1]), st.log, 'it names the log of that run');
  });
}

// ----------------------------------------------------------------------- R-1

// Seeded PRNG (mulberry32): the generated cases are the same on every run.
function prng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test('R-1: for every exit code e in 0..255 of the wrapped command, `test-output.mjs run` exits with e', () => {
  const rand = prng(0x5eed1);
  const codes = new Set([0, 1, 2, 75, 124, 125, 126, 127, 128, 137, 254, 255]);
  while (codes.size < 32) codes.add(Math.floor(rand() * 256));
  const root = temp();
  for (const e of codes) {
    const res = run(root, 'node fake/jest.js', { spec: { out: [[1, `exiting with ${e}`]], exit: e } });
    assert.equal(res.status, e, `exit ${e} (stderr: ${res.stderr})`);
  }
});

// ----------------------------------------------------------------------- R-2

const SUMMARY_LINES = [
  'Test Suites: 1 failed, 3 passed, 4 total',
  'Tests:       2 failed, 9 passed, 11 total',
  'Snapshots:   0 total',
  'Time:        3.2 s',
  ' Test Files  1 failed | 2 passed (3)',
  '      Tests  1 failed | 5 passed (6)',
  '   Duration  2.31s',
  '# tests 4',
  '# pass 3',
  '# fail 1',
  '# cancelled 0',
  '# skipped 0',
  '# todo 0',
];

// A random test output: noise, failure blocks of every runner, heavy: lines
// and summary lines. Returns the lines and the summary lines among them.
function genOutput(rand) {
  const pick = (n) => Math.floor(rand() * n);
  const lines = [];
  const summary = [];
  const parts = pick(40);
  for (let p = 0; p < parts; p++) {
    const kind = pick(7);
    const k = pick(60);
    if (kind === 0) for (let i = 0; i < k; i++) lines.push(`noise ${p}.${i} compiling chunk`);
    else if (kind === 1) lines.push(...jestBlock(p, k));
    else if (kind === 2) lines.push(` FAIL  src/f${p}.test.tsx > case`, ` × case ${p} 3ms`, ...Array.from({ length: k }, (_, i) => `AssertionError line ${i}`), '');
    else if (kind === 3) lines.push(`not ok ${p} - case ${p}`, '  ---', ...Array.from({ length: k }, (_, i) => `  field${i}: ${i}`), '  ...');
    else if (kind === 4) lines.push(`heavy: waiting for the slot (${p})`);
    else if (kind === 5) lines.push('', `ok ${p} - passing ${p}`);
    else {
      const s = SUMMARY_LINES[pick(SUMMARY_LINES.length)];
      lines.push(s);
      summary.push(s);
    }
  }
  return { lines, summary };
}

test('R-2: for any output, stdout has ≤ 200 failure lines + 1 omitted + the summary lines + 1, the last naming a log that holds the whole output', () => {
  const rand = prng(0xc0ffee);
  const root = temp();
  for (let c = 0; c < 24; c++) {
    const { lines, summary } = genOutput(rand);
    const res = run(root, 'node fake/jest.js', { spec: { out: lines.map((l) => [1, l]), exit: c % 3 } });
    assert.equal(res.status, c % 3, `case ${c}: exit (stderr: ${res.stderr})`);
    const logPath = logOf(root, res);
    assert.ok(res.lines.length <= 200 + 1 + summary.length + 1, `case ${c}: ${res.lines.length} stdout lines for ${summary.length} summary lines`);
    for (const s of summary) assert.ok(res.lines.includes(s), `case ${c}: the summary line ${s} is kept`);
    inOrder(linesOf(readFileSync(logPath, 'utf8')), lines, `case ${c}: the log holds the whole output`);
  }
});

// ------------------------------------------- stage-runner-sem-espera-longa
// `wait-agent <file> [--max <s>]`: AC-5, AC-6, R-3, R-4, R-6, R-7, R-8.
// Black box: the CLI is spawned over transcript fixtures in OS temp dirs.

const { appendFileSync, chmodSync } = await import('node:fs');
const WA_CLI = join(HOOKS, 'test-output.mjs');
const WA_REL = 'sub/agent-x.jsonl'; // the path as passed: relative, with a directory
const waTemps = [];
after(() => {
  for (const d of waTemps) rmSync(d, { recursive: true, force: true });
});

function waDir() {
  const d = mkdtempSync(join(tmpdir(), 'wait-agent-'));
  waTemps.push(d);
  mkdirSync(join(d, 'sub'));
  return d;
}

function waEnv(unitMs) {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  delete env.FULL_OUTPUT;
  delete env.TEST_TAG;
  if (unitMs === undefined) delete env.TEST_OUTPUT_SECOND_MS;
  else env.TEST_OUTPUT_SECOND_MS = String(unitMs);
  return env;
}

function waSync(cwd, args, unitMs = 100) {
  return spawnSync('node', [WA_CLI, 'wait-agent', ...args], { cwd, encoding: 'utf8', env: waEnv(unitMs), timeout: 60_000 });
}

function waAsync(cwd, args, unitMs, killMs = 120_000) {
  const child = spawn('node', [WA_CLI, 'wait-agent', ...args], { cwd, env: waEnv(unitMs), stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (d) => (stdout += d));
  child.stderr.on('data', (d) => (stderr += d));
  const timer = setTimeout(() => child.kill('SIGKILL'), killMs);
  return new Promise((res) =>
    child.on('close', (status) => {
      clearTimeout(timer);
      res({ status, stdout, stderr });
    }),
  );
}

// Transcript lines (R-6).
const waHandback = (m) => JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'SubagentHandback', input: { message: m } }] } });
const WA_MARK = JSON.stringify({ type: 'user', toolEndsTurn: true });
const waEnd = (texts, stop = 'end_turn') => JSON.stringify({ type: 'assistant', message: { stop_reason: stop, content: texts.map((text) => ({ type: 'text', text })) } });
const WA_TOOL = JSON.stringify({ type: 'assistant', message: { stop_reason: 'tool_use', content: [{ type: 'tool_use', name: 'Bash', input: { command: 'ls' } }] } });
const WA_RESULT = JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'x', content: 'ok' }] } });
const WA_ATTACH = JSON.stringify({ type: 'attachment', attachment: { type: 'x' } });
const WA_SYSTEM = JSON.stringify({ type: 'system', subtype: 'x' });
const WA_BIG = 'x'.repeat(24_999) + '\n' + 'y'.repeat(25_000); // 50000 chars, with a line break

const waFile = (dir, lines, tail = '\n') => writeFileSync(join(dir, WA_REL), lines.length ? lines.join('\n') + tail : '');
const waRunning = (rel = WA_REL) => `test-output: worker still running — idle 0 min — ${rel}`;
const waNoReport = (rel = WA_REL) => `test-output: worker ended without a report — ${rel}`;

// AC-5: the end of the transcript, keyed by `ex` (the table cell is prose).
const WA_AC5 = {
  a: { lines: [WA_TOOL, waHandback('R'), WA_MARK] },
  b: { lines: [WA_TOOL, waEnd(['R'])] },
  c: { lines: [WA_TOOL, waEnd(['R'], 'stop_sequence')] },
  d: { lines: [WA_TOOL, waEnd(['R']), WA_ATTACH] },
  e: { lines: [WA_TOOL, waHandback('R1'), waEnd(['R2'])] },
  f: { lines: [WA_TOOL, waEnd([])] },
  g: { lines: [WA_TOOL, waHandback(WA_BIG), WA_MARK], msg: WA_BIG },
  h: { lines: [WA_RESULT, WA_TOOL] },
  i: { lines: [WA_TOOL, WA_RESULT] },
  j: { lines: [WA_TOOL], tail: '\n{"type":"assistant","message":{"stop_reason":"end_', cut: true },
  k: { lines: [] },
  l: { lines: [WA_TOOL, waHandback('R')] },
  m: { lines: [WA_TOOL, waHandback('R1'), waHandback('R3'), WA_MARK] },
  n: { lines: [WA_TOOL, waHandback(''), WA_MARK] },
  o: { lines: [WA_TOOL, WA_MARK] },
  p: { lines: [WA_TOOL, waEnd(['A', 'B'])] },
  q: { lines: [WA_TOOL, waEnd([], 'max_tokens')] },
  r: { lines: [WA_TOOL, waEnd(['R']), WA_SYSTEM] },
  s: { lines: [WA_TOOL, waHandback('report ✓ 日本語'), WA_MARK] },
};

// "`R`" → R; "`… — <file>`" → with the path as passed; the two prose
// cells (two blocks, the whole message) come from the fixture.
function waExpectedText(cell, rel, fx) {
  if (cell.includes('line break')) return 'A\nB';
  if (cell.includes('whole message')) return fx.msg;
  const m = /`([^`]*)`/.exec(cell);
  return (m ? m[1] : cell).replaceAll('<file>', rel);
}

for (const row of specRows('stage-runner-sem-espera-longa', 'AC-5')) {
  test(`stage-runner-sem-espera-longa AC-5.${row.ex}: ${row['end of the transcript']} → exit ${row['expected: exit']}`, () => {
    const fx = WA_AC5[row.ex];
    assert.ok(fx, `fixture for row ${row.ex}`);
    const dir = waDir();
    if (fx.cut) writeFileSync(join(dir, WA_REL), fx.lines.join('\n') + fx.tail);
    else waFile(dir, fx.lines);
    const r = waSync(dir, [WA_REL, '--max', '1']);
    assert.equal(r.status, Number(row['expected: exit']), `stdout: ${r.stdout}, stderr: ${r.stderr}`);
    assert.equal(r.stdout, waExpectedText(row['expected: output'], WA_REL, fx) + '\n');
  });
}

// AC-6: fast rows. Setup keyed by `ex`; the args may name the file as `F`.
const WA_F = WA_REL;
const waAgo = (s) => new Date(Date.now() - s * 1000);
const WA_RUN_LINES = [WA_RESULT, WA_TOOL];
const WA_AC6_QUICK = {
  e: { prep: (d) => { waFile(d, WA_RUN_LINES); utimesSync(join(d, WA_F), waAgo(25 * 60), waAgo(25 * 60)); }, args: [WA_F, '--max', '1'] },
  f: { prep: (d) => { waFile(d, WA_RUN_LINES); utimesSync(join(d, WA_F), waAgo(48 * 3600), waAgo(48 * 3600)); }, args: [WA_F, '--max', '1'] },
  g: { prep: () => {}, args: [WA_F, '--max', '1'] },
  h: { prep: () => {}, args: [] },
  i: { prep: (d) => waFile(d, WA_RUN_LINES), args: [WA_F, '--max', '0'] },
  j: { prep: (d) => waFile(d, WA_RUN_LINES), args: [WA_F, '--max', 'abc'] },
  k: { prep: (d) => waFile(d, WA_RUN_LINES), args: [WA_F, '--max', '1.5'] },
  l: { prep: (d) => waFile(d, WA_RUN_LINES), args: [WA_F, '--max', '-5'] },
  m: { prep: (d) => waFile(d, WA_RUN_LINES), args: [WA_F, '--max'] },
  n: { prep: (d) => mkdirSync(join(d, WA_F)), args: [WA_F, '--max', '1'] },
  o: { prep: (d) => { waFile(d, WA_RUN_LINES); utimesSync(join(d, WA_F), waAgo(-3600), waAgo(-3600)); }, args: [WA_F, '--max', '1'] },
  p: { prep: (d) => { waFile(d, WA_RUN_LINES); utimesSync(join(d, WA_F), waAgo(24 * 60 + 50), waAgo(24 * 60 + 50)); }, args: [WA_F, '--max', '1'] },
  q: { prep: (d) => { waFile(d, WA_RUN_LINES); waFile(d, WA_RUN_LINES); writeFileSync(join(d, 'sub/other.jsonl'), ''); }, args: [WA_F, 'sub/other.jsonl', '--max', '1'] },
};

// Rows a and c of the previous item's frozen table end the worker at 260 and 275 s,
// past the budgets of stage-wait-under-180s AC-1 (`## Substitui` of that spec). The
// `inside-*` cases below keep their assertion, at the new budgets.
const WA_AC6_REPLACED = new Set(['a', 'c']);

// One batch on a 100 ms-per-second clock. The inside-cap worker ends past the
// default budget, so it only reports if `--max 900` selected the cap.
const WA_UNIT = 100;
const WA_AC6_LONG = {
  b: { endAt: null, args: [] },
  d: { endAt: null, args: ['--max', '900'] },
  'inside-default': { endAt: swBudget('d').seconds - 10, args: swBudget('d').args },
  'inside-cap': { endAt: swBudget('e').seconds - 2.5, args: swBudget('e').args },
};
let waLongMemo;
function waLongBatch() {
  waLongMemo ??= (async () => {
    const out = {};
    await Promise.all(
      Object.entries(WA_AC6_LONG).map(async ([ex, fx]) => {
        const dir = waDir();
        waFile(dir, WA_RUN_LINES);
        if (fx.endAt !== null) setTimeout(() => appendFileSync(join(dir, WA_REL), [waHandback('R'), WA_MARK].join('\n') + '\n'), fx.endAt * WA_UNIT);
        out[ex] = await waAsync(dir, [WA_REL, ...fx.args], WA_UNIT, 1000 * WA_UNIT);
      }),
    );
    return out;
  })();
  return waLongMemo;
}

for (const [ex, name] of [['inside-default', 'without --max, inside the default budget'], ['inside-cap', 'with --max 900, past the default and inside the cap']]) {
  test(`stage-wait-under-180s AC-1: a worker that ends ${name} → exit 0 with the report`, async () => {
    const r = (await waLongBatch())[ex];
    assert.equal(r.status, 0, `stdout: ${r.stdout}, stderr: ${r.stderr}`);
    assert.equal(r.stdout, 'R\n');
  });
}

for (const row of specRows('stage-runner-sem-espera-longa', 'AC-6').filter((r) => !WA_AC6_REPLACED.has(r.ex))) {
  test(`stage-runner-sem-espera-longa AC-6.${row.ex}: ${row['file state']}, ${row['arguments']} → exit ${row['expected: exit']}`, async () => {
    const cell = row['expected: output'];
    let r;
    if (WA_AC6_LONG[row.ex]) {
      r = (await waLongBatch())[row.ex];
    } else {
      const fx = WA_AC6_QUICK[row.ex];
      assert.ok(fx, `fixture for row ${row.ex}`);
      const dir = waDir();
      fx.prep(dir);
      r = waSync(dir, fx.args);
    }
    assert.equal(r.status, Number(row['expected: exit']), `stdout: ${r.stdout}, stderr: ${r.stderr}`);
    if (cell.startsWith('stderr')) {
      if (cell.includes("command's usage")) assert.match(r.stderr, /wait-agent/);
      else assert.ok(r.stderr.includes(waExpectedText(cell, WA_F, {})), `stderr: ${r.stderr}`);
      assert.equal(r.stdout, '');
    } else if (cell.includes('the report')) {
      assert.equal(r.stdout, 'R\n');
    } else {
      assert.ok(r.stdout.includes(waExpectedText(cell, WA_F, {})), `stdout: ${r.stdout}`);
    }
  });
}

// R-3: while running, exactly one line, no transcript text, the path as passed.
test('stage-runner-sem-espera-longa R-3: a running transcript prints one line without any of its text, with the path as passed', () => {
  const SECRET = 'SECRET-of-the-user-';
  const variants = [
    [waEnd([SECRET + 1], 'max_tokens')],
    [WA_TOOL.replace('ls', SECRET + 2)],
    [JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'x', content: SECRET + 3 }] } })],
    [WA_TOOL, waHandback(SECRET + 4)],
    [WA_TOOL, waEnd([SECRET + 5])],
  ];
  const cuts = [`{"type":"assistant","message":{"stop_reason":"end_turn","content":[{"type":"text","text":"${SECRET}6`];
  const dir = waDir();
  variants.forEach((lines, i) => {
    const last = lines.length - 1;
    // the ended variants are made running by a later tool call
    const run = i >= 3 ? [...lines, WA_TOOL.replace('ls', SECRET + 7)] : lines;
    waFile(dir, run);
    const r = waSync(dir, [WA_REL, '--max', '1']);
    assert.equal(r.status, 124, `variant ${i} (${last}): ${r.stderr}`);
    assert.equal(r.stdout, waRunning() + '\n', `variant ${i}`);
    assert.ok(!r.stdout.includes(SECRET) && !r.stderr.includes(SECRET), `variant ${i}: no transcript text`);
  });
  writeFileSync(join(dir, WA_REL), WA_TOOL + '\n' + cuts[0]);
  const r = waSync(dir, [WA_REL, '--max', '1']);
  assert.equal(r.status, 124);
  assert.equal(r.stdout, waRunning() + '\n');
  assert.ok(!r.stderr.includes(SECRET));
});

// R-4: nothing is created or changed in the tree the file lives in.
function waSnapshot(root) {
  const out = [];
  const walk = (d) => {
    for (const name of readdirSync(d).sort()) {
      const p = join(d, name);
      const st = statSync(p);
      if (st.isDirectory()) {
        out.push(`d ${p}`);
        walk(p);
      } else out.push(`f ${p} ${st.mtimeMs} ${readFileSync(p).toString('base64')}`);
    }
  };
  walk(root);
  return out;
}

test('stage-runner-sem-espera-longa R-4: wait-agent leaves the tree it reads identical (list and bytes), ended, running or failing', () => {
  const cases = [
    { exit: 0, lines: [WA_TOOL, waHandback('R'), WA_MARK], args: [WA_REL, '--max', '1'] },
    { exit: 124, lines: [WA_TOOL], args: [WA_REL, '--max', '1'] },
    { exit: 0, lines: [WA_TOOL, waEnd([])], args: [WA_REL, '--max', '1'] },
    { exit: 2, lines: [WA_TOOL], args: [WA_REL, '--max', 'abc'] },
    { exit: 2, lines: [WA_TOOL], args: ['sub/missing.jsonl', '--max', '1'] },
  ];
  for (const [i, c] of cases.entries()) {
    const dir = waDir();
    waFile(dir, c.lines);
    writeFileSync(join(dir, 'sub/sibling.jsonl'), 'sibling\n');
    const before = waSnapshot(dir);
    const r = waSync(dir, c.args);
    assert.equal(r.status, c.exit, `case ${i}: wait-agent ran (stdout: ${r.stdout}, stderr: ${r.stderr})`);
    assert.deepEqual(waSnapshot(dir), before, `case ${i}: tree unchanged`);
  }
});

// R-6: the end is the last complete assistant/user line; the report is the
// last handback, else the final text. A seeded generator against an oracle.
function waPrng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function waGenerate(rand, n) {
  const events = [];
  const count = 1 + Math.floor(rand() * 6);
  for (let i = 0; i < count; i++) {
    const k = Math.floor(rand() * 8);
    const id = `${n}-${i}`;
    if (k === 0) events.push({ kind: 'handback', msg: `H${id}`, line: waHandback(`H${id}`) });
    else if (k === 1) events.push({ kind: 'mark', line: WA_MARK });
    else if (k === 2) events.push({ kind: 'end', text: `T${id}`, line: waEnd([`T${id}`]) });
    else if (k === 3) events.push({ kind: 'end', text: `S${id}`, line: waEnd([`S${id}`], 'stop_sequence') });
    else if (k === 4) events.push({ kind: 'open', line: WA_TOOL });
    else if (k === 5) events.push({ kind: 'open', line: WA_RESULT });
    else if (k === 6) events.push({ kind: 'noise', line: WA_ATTACH });
    else events.push({ kind: 'noise', line: WA_SYSTEM });
  }
  return events;
}

function waOracle(events) {
  const decisive = [...events].reverse().find((e) => e.kind !== 'noise');
  if (!decisive) return { ended: false };
  const ended = decisive.kind === 'mark' || decisive.kind === 'end';
  if (!ended) return { ended: false };
  const handback = [...events].reverse().find((e) => e.kind === 'handback');
  if (handback) return { ended: true, text: handback.msg };
  if (decisive.kind === 'end') return { ended: true, text: decisive.text };
  return { ended: true, text: null, skip: events.some((e) => e.kind === 'end') };
}

test('stage-runner-sem-espera-longa R-6: ∀ transcript, the last complete assistant/user line decides and the last handback (else the final text) is the report; noise and a cut last line are ignored', () => {
  const rand = waPrng(0x5eed);
  for (let n = 0; n < 40; n++) {
    const events = waGenerate(rand, n);
    const cut = rand() < 0.3;
    const want = waOracle(events);
    if (want.skip) continue;
    const dir = waDir();
    const body = events.map((e) => e.line).join('\n') + '\n' + (cut ? '{"type":"assistant","message":{"stop_reason":"end_turn","content":[{"type":"te' : '');
    writeFileSync(join(dir, WA_REL), body);
    const r = waSync(dir, [WA_REL, '--max', '1']);
    const label = `case ${n}: ${body}`;
    if (!want.ended) {
      assert.equal(r.status, 124, label);
      assert.equal(r.stdout, waRunning() + '\n', label);
    } else {
      assert.equal(r.status, 0, label);
      assert.equal(r.stdout, (want.text === null ? waNoReport() : want.text) + '\n', label);
    }
  }
});

// R-7: idle = whole minutes, floored, between the real clock and the mtime;
// never negative; always `min`; TEST_OUTPUT_SECOND_MS only counts the deadline.
test('stage-runner-sem-espera-longa R-7: idle is floor(real minutes since mtime), never negative, always in `min`, whatever the TEST_OUTPUT_SECOND_MS unit', () => {
  const cases = [
    [5, 0],
    [61, 1],
    [119, 1],
    [121, 2],
    [25 * 60 + 5, 25],
    [48 * 3600, 2880],
    [-30, 0],
    [-7200, 0],
  ];
  for (const unit of [100, 1]) {
    for (const [ago, mins] of cases) {
      const dir = waDir();
      waFile(dir, WA_RUN_LINES);
      utimesSync(join(dir, WA_REL), waAgo(ago), waAgo(ago));
      const r = waSync(dir, [WA_REL, '--max', '1'], unit);
      assert.equal(r.status, 124, `${ago}s unit ${unit}: ${r.stderr}`);
      assert.equal(r.stdout, `test-output: worker still running — idle ${mins} min — ${WA_REL}\n`, `${ago}s unit ${unit}`);
    }
  }
});

// R-8: --max takes only a positive integer in digits; above the cap it is
// cut silently; a missing, unreadable or vanishing file is exit 2.
test('stage-runner-sem-espera-longa R-8: --max other than a positive integer in ASCII digits is exit 2 `invalid --max`, nothing on stdout', () => {
  for (const bad of ['0', 'abc', '1.5', '-5', '+5', '1e3', ' 5', '5 ', '0x10', '٥', '']) {
    const dir = waDir();
    waFile(dir, WA_RUN_LINES);
    const r = waSync(dir, [WA_REL, '--max', bad]);
    assert.equal(r.status, 2, `--max '${bad}': ${r.stdout}`);
    assert.ok(r.stderr.includes('test-output: invalid --max'), `--max '${bad}': ${r.stderr}`);
    assert.equal(r.stdout, '', `--max '${bad}'`);
  }
});

test('stage-runner-sem-espera-longa R-8: a valid --max is accepted, and one above the cap is reduced in silence (still 124 at the cap, empty stderr)', () => {
  const dir = waDir();
  waFile(dir, WA_RUN_LINES);
  for (const ok of ['1', '2']) {
    const r = waSync(dir, [WA_REL, '--max', ok], 20);
    assert.equal(r.status, 124, `--max ${ok}: ${r.stderr}`);
    assert.equal(r.stderr, '');
  }
  const big = waSync(dir, [WA_REL, '--max', '99999999'], 20);
  assert.equal(big.status, 124, big.stderr);
  assert.equal(big.stderr, '');
  assert.equal(big.stdout, waRunning() + '\n');
});

test('stage-runner-sem-espera-longa R-8: a file that vanishes during the wait is exit 2 with `worker without a file — <file>`', async () => {
  const dir = waDir();
  waFile(dir, WA_RUN_LINES);
  setTimeout(() => rmSync(join(dir, WA_REL), { force: true }), 200);
  const r = await waAsync(dir, [WA_REL, '--max', '30'], 100, 30_000);
  assert.equal(r.status, 2, `stdout: ${r.stdout}, stderr: ${r.stderr}`);
  assert.ok(r.stderr.includes(`test-output: worker without a file — ${WA_REL}`), r.stderr);
});

test('stage-runner-sem-espera-longa R-8: an unreadable file is exit 2 with `worker without a file — <file>`', { skip: typeof process.getuid === 'function' && process.getuid() === 0 }, () => {
  const dir = waDir();
  waFile(dir, WA_RUN_LINES);
  chmodSync(join(dir, WA_REL), 0o000);
  const r = waSync(dir, [WA_REL, '--max', '1']);
  assert.equal(r.status, 2, `stdout: ${r.stdout}, stderr: ${r.stderr}`);
  assert.ok(r.stderr.includes(`test-output: worker without a file — ${WA_REL}`), r.stderr);
});

// ------------------------------------------------ stage-wait-under-180s
// AC-5, AC-6, R-1, R-2, R-3, R-5, R-6, R-7: stopped / paused workers.
const SWE_META = WA_REL.replace(/\.jsonl$/, '.meta.json');
const SWE_INT = 'user-int';
const sweUserText = (text) => JSON.stringify({ type: 'user', message: { content: [{ type: 'text', text }] } });
const sweSynth = (stop, text) => JSON.stringify({ type: 'assistant', message: { model: '<synthetic>', stop_reason: stop, content: [{ type: 'text', text }] } });
const sweReal = (stop, text) => JSON.stringify({ type: 'assistant', message: { model: 'claude-real', stop_reason: stop, content: [{ type: 'text', text }] } });
const sweResult = (content, id = 'x') => JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content }] } });
const SWE_I1 = '[Request interrupted by user]';
const SWE_I2 = '[Request interrupted by user for tool use]';
const SWE_VAL = { R: 'R', D: 'DRAFT-D', E: 'SYNTHETIC-ERROR-E' };

// Write transcript + .meta.json (meta: undefined = none) and age the mtime on the real clock.
function sweMake(dir, lines, meta, ageS, tail = '\n') {
  waFile(dir, lines, tail);
  if (meta !== undefined) writeFileSync(join(dir, SWE_META), meta);
  const t = waAgo(ageS);
  utimesSync(join(dir, WA_REL), t, t);
}

const sweMetaOf = (cell) => {
  if (cell.includes('does not exist')) return undefined;
  if (cell.includes('invalid')) return '{not json';
  if (cell.startsWith('text ')) return '{"finished":"true"}';
  if (cell.includes('`true`')) return '{"finished":true}';
  return '{}';
};

const SWE_AC5 = {
  a: [WA_TOOL, sweUserText(SWE_I1)],
  b: [WA_TOOL, sweUserText(SWE_I2)],
  c: [WA_TOOL, sweSynth('stop_sequence', SWE_VAL.E)],
  d: [WA_TOOL, waHandback('R'), sweSynth('stop_sequence', SWE_VAL.E)],
  e: [WA_TOOL, waHandback('R'), sweUserText(SWE_I1)],
  f: [WA_TOOL, WA_RESULT],
  g: [WA_TOOL],
  h: [WA_TOOL, WA_RESULT],
  i: [WA_TOOL, WA_RESULT],
  j: [WA_TOOL, WA_RESULT],
  k: [WA_TOOL, WA_RESULT],
  l: [WA_TOOL, WA_RESULT],
  m: [WA_TOOL, sweResult(`output ${SWE_I1}`)],
  n: [WA_TOOL, sweReal('stop_sequence', 'R')],
  o: [WA_TOOL, WA_RESULT],
  p: [WA_TOOL, sweUserText(SWE_I1), WA_TOOL],
  q: [WA_TOOL, sweUserText(`he said ${SWE_I1} and left`)],
  r: [WA_TOOL, sweSynth('end_turn', SWE_VAL.E)],
  s: [],
};

for (const row of specRows('stage-wait-under-180s', 'AC-5')) {
  test(`stage-wait-under-180s AC-5.${row.ex}: ${row['transcript end']} → exit ${row['expected: exit']}`, () => {
    const lines = SWE_AC5[row.ex];
    assert.ok(lines, `fixture for row ${row.ex}`);
    const dir = waDir();
    const age = Number.parseInt(row['file unchanged for'], 10);
    sweMake(dir, lines, sweMetaOf(row['`finished` in `.meta.json`']), age);
    const r = waSync(dir, [WA_REL, '--max', '1']);
    const cell = row['expected: output'];
    assert.equal(r.status, Number(row['expected: exit']), `stdout: ${r.stdout}, stderr: ${r.stderr}`);
    const reason = /reason `([^`]*)`/.exec(cell);
    if (reason) {
      assert.equal(r.stdout, `test-output: worker stopped — ${reason[1]} — ${WA_REL}\n`);
      if (cell.includes('without `E`')) assert.ok(!(r.stdout + r.stderr).includes(SWE_VAL.E), 'synthetic text absent');
    } else {
      const want = /`([^`]*)`/.exec(cell)[1];
      if (r.status === 124) assert.ok(r.stdout.includes(want), r.stdout);
      else assert.equal(r.stdout, want + '\n');
    }
  });
}

// AC-6: the launch / notice shapes, then the end_turn draft D.
const sweLaunchBash = (id, tuid) => [
  JSON.stringify({ type: 'assistant', message: { stop_reason: 'tool_use', content: [{ type: 'tool_use', id: tuid, name: 'Bash', input: { command: 'sleep 999', run_in_background: true } }] } }),
  sweResult(`Command running in background with ID: ${id}`, tuid),
];
const sweLaunchMoved = (id, tuid) => [
  JSON.stringify({ type: 'assistant', message: { stop_reason: 'tool_use', content: [{ type: 'tool_use', id: tuid, name: 'Bash', input: { command: 'sleep 999' } }] } }),
  sweResult(`Command was moved to the background (ID: ${id}) after running for 180s`, tuid),
];
const sweLaunchAgent = (id, tuid) => [
  JSON.stringify({ type: 'assistant', message: { stop_reason: 'tool_use', content: [{ type: 'tool_use', id: tuid, name: 'Agent', input: { prompt: 'go' } }] } }),
  sweResult(`Async agent launched successfully\nagentId: ${id}\nThe agent works in the background.`, tuid),
];
const sweNotice = (id) => JSON.stringify({ type: 'user', origin: { kind: 'task-notification' }, message: { content: `<task-notification>\n<task-id>${id}</task-id>\n<status>completed</status>\n</task-notification>` } });
const sweDraft = () => sweReal('end_turn', SWE_VAL.D);
const SWE_X = 'bx';
const SWE_AC6 = {
  a: [...sweLaunchBash(SWE_X, 't1'), sweDraft()],
  b: [...sweLaunchMoved(SWE_X, 't1'), sweDraft()],
  c: [...sweLaunchAgent(SWE_X, 't1'), sweDraft()],
  d: [...sweLaunchBash(SWE_X, 't1'), sweNotice(SWE_X), sweDraft()],
  e: [...sweLaunchBash(SWE_X, 't1'), ...sweLaunchBash('by', 't2'), sweNotice(SWE_X), sweDraft()],
  f: [...sweLaunchBash(SWE_X, 't1'), sweNotice('bz'), sweDraft()],
  g: [WA_TOOL, WA_RESULT, sweDraft()],
  h: [...sweLaunchBash(SWE_X, 't1'), waHandback('R'), sweDraft()],
  i: [
    JSON.stringify({ type: 'assistant', message: { stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't1', name: 'Read', input: { file_path: '/x' } }] } }),
    sweResult(`Command running in background with ID: ${SWE_X}`, 't1'),
    sweDraft(),
  ],
  j: [
    JSON.stringify({ type: 'assistant', message: { stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'cat log' } }] } }),
    sweResult(`log: Command was moved to the background (ID: ${SWE_X}) earlier`, 't1'),
    sweDraft(),
  ],
  k: [...sweLaunchBash(`${SWE_X}1`, 't1'), sweNotice(SWE_X), sweDraft()],
  l: [WA_TOOL, waHandback(''), sweDraft()],
  m: [
    JSON.stringify({ type: 'assistant', message: { stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't1', name: 'Agent', input: { prompt: 'go' } }] } }),
    sweResult('Async agent launched successfully', 't1'),
    sweDraft(),
  ],
  n: [
    JSON.stringify({ type: 'assistant', message: { stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'x', run_in_background: true } }] } }),
    sweResult('Error: could not start the command', 't1'),
    sweDraft(),
  ],
};

for (const row of specRows('stage-wait-under-180s', 'AC-6')) {
  test(`stage-wait-under-180s AC-6.${row.ex}: ${row['before the `end_turn` with text `D`']} → exit ${row['expected: exit']}`, () => {
    const lines = SWE_AC6[row.ex];
    assert.ok(lines, `fixture for row ${row.ex}`);
    const dir = waDir();
    sweMake(dir, lines, undefined, 0);
    const r = waSync(dir, [WA_REL, '--max', '1']);
    assert.equal(r.status, Number(row['expected: exit']), `stdout: ${r.stdout}, stderr: ${r.stderr}`);
    const want = /`([^`]*)`/.exec(row['expected: output'])[1];
    if (r.status === 124) {
      assert.ok(r.stdout.includes(want), r.stdout);
      assert.ok(!r.stdout.includes(SWE_VAL.D), 'draft not shown while paused');
    } else {
      assert.equal(r.stdout, (SWE_VAL[want] ?? want) + '\n');
    }
  });
}

// R-1: idleness alone never ends a run; the same transcript with finished past the
// grace does, and then R-2 decides: a non-empty handback is the report, none is exit 3.
test('stage-wait-under-180s R-1: ∀ generated transcript without mark, synthetic or finished, the exit is never 3; with finished past the grace a running one is 3, or exit 0 with its last handback (R-2)', () => {
  const rand = waPrng(0x1d1e);
  let running = 0;
  let stopped = 0;
  let reported = 0;
  for (let n = 0; n < 24; n++) {
    const events = waGenerate(rand, n);
    const lines = events.map((e) => e.line);
    const age = [0, 700, 7200, 86400][Math.floor(rand() * 4)];
    const meta = [undefined, '{}', '{"finished":false}', '{bad'][Math.floor(rand() * 4)];
    const dir = waDir();
    sweMake(dir, lines, meta, age);
    const r = waSync(dir, [WA_REL, '--max', '1']);
    assert.notEqual(r.status, 3, `case ${n} idle ${age}s: ${lines.join('|')} → ${r.stdout}`);
    if (r.status === 124) {
      running++;
      const d2 = waDir();
      sweMake(d2, lines, '{"finished":true}', 7200);
      const r2 = waSync(d2, [WA_REL, '--max', '1']);
      const handback = events.findLast((e) => e.kind === 'handback');
      if (handback) {
        reported++;
        assert.equal(r2.status, 0, `case ${n} finished, handback: ${lines.join('|')} → ${r2.stdout} ${r2.stderr}`);
        assert.equal(r2.stdout, `${handback.msg}\n`, `case ${n} finished, handback`);
      } else {
        stopped++;
        assert.equal(r2.status, 3, `case ${n} finished: ${r2.stdout} ${r2.stderr}`);
        assert.match(r2.stdout, /^test-output: worker stopped — /);
      }
    }
  }
  assert.ok(running > 0, 'the generator produced running transcripts');
  assert.ok(stopped > 0, 'the generator produced running transcripts without a handback');
  assert.ok(reported > 0, 'the generator produced running transcripts with a handback');
  const d3 = waDir();
  sweMake(d3, [WA_TOOL, WA_RESULT], '{"finished":true}', 7200);
  assert.equal(waSync(d3, [WA_REL, '--max', '1']).status, 3);
});

// R-2
test('stage-wait-under-180s R-2: after a non-empty last handback, whatever the stop, the output is that message and the exit 0', () => {
  const stops = [
    { tail: [sweSynth('stop_sequence', 'ERR')], meta: '{"finished":true}', age: 0 },
    { tail: [sweUserText(SWE_I1)], meta: '{"finished":true}', age: 0 },
    { tail: [sweUserText(SWE_I2)], meta: undefined, age: 0 },
    { tail: [WA_RESULT], meta: '{"finished":true}', age: 7200 },
    { tail: [WA_TOOL], meta: '{"finished":true}', age: 7200 },
    { tail: [sweSynth('end_turn', 'ERR')], meta: undefined, age: 3 },
  ];
  for (const [i, s] of stops.entries()) {
    for (const hb of [[waHandback('LAST-ONE')], [waHandback('FIRST-ONE'), waHandback('LAST-ONE')]]) {
      const dir = waDir();
      sweMake(dir, [WA_TOOL, ...hb, ...s.tail], s.meta, s.age);
      const r = waSync(dir, [WA_REL, '--max', '1']);
      assert.equal(r.status, 0, `stop ${i}: ${r.stdout} ${r.stderr}`);
      assert.equal(r.stdout, 'LAST-ONE\n', `stop ${i}`);
    }
  }
});

// R-3
test('stage-wait-under-180s R-3: wait-agent leaves the tree (names, bytes, transcript mtime) identical on an exit 3 case with .meta.json and on a running case', () => {
  const cases = [
    { exit: 3, lines: [WA_TOOL, WA_RESULT], meta: '{"finished":true}', age: 700 },
    { exit: 3, lines: [WA_TOOL, sweUserText(SWE_I1)], meta: '{}', age: 0 },
    { exit: 124, lines: [WA_TOOL, WA_RESULT], meta: '{"finished":true}', age: 590 },
    { exit: 124, lines: [WA_TOOL, WA_RESULT], meta: undefined, age: 7200 },
  ];
  for (const [i, c] of cases.entries()) {
    const dir = waDir();
    sweMake(dir, c.lines, c.meta, c.age);
    const before = waSnapshot(dir);
    const r = waSync(dir, [WA_REL, '--max', '1']);
    assert.equal(r.status, c.exit, `case ${i}: ${r.stdout} ${r.stderr}`);
    assert.deepEqual(waSnapshot(dir), before, `case ${i}: tree unchanged`);
  }
});

// R-5
test('stage-wait-under-180s R-5: WAIT_STOPPED_GRACE_S is 600', async () => {
  const ns = await import('./test-output.mjs');
  assert.equal(ns.WAIT_STOPPED_GRACE_S, 600);
});

test('stage-wait-under-180s R-5: the grace is on the real clock: a fast test clock does not change the outcome around it', () => {
  const mk = (age) => {
    const dir = waDir();
    sweMake(dir, [WA_TOOL, WA_RESULT], '{"finished":true}', age);
    const t = statSync(join(dir, WA_REL)).mtimeMs;
    const r = waSync(dir, [WA_REL, '--max', '1'], 1);
    assert.equal(statSync(join(dir, WA_REL)).mtimeMs, t, 'mtime untouched');
    return r;
  };
  const below = mk(590);
  assert.equal(below.status, 124, `${below.stdout} ${below.stderr}`);
  assert.ok(below.stdout.includes('worker still running'));
  const over = mk(601);
  assert.equal(over.status, 3, `${over.stdout} ${over.stderr}`);
  assert.equal(over.stdout, `test-output: worker stopped — no end in the transcript — ${WA_REL}\n`);
  const slow = (() => {
    const dir = waDir();
    sweMake(dir, [WA_TOOL, WA_RESULT], '{"finished":true}', 601);
    return waSync(dir, [WA_REL, '--max', '1'], 1000);
  })();
  assert.equal(slow.status, 3, `${slow.stdout} ${slow.stderr}`);
});

// R-6
test('stage-wait-under-180s R-6: stdout never shows tool_result content, user text or <synthetic> text', () => {
  const S = 'SECRET-sk-live-12345';
  const cases = [
    { lines: [WA_TOOL, sweResult(`token ${S}`)], meta: '{"finished":true}', age: 700 },
    { lines: [WA_TOOL, sweUserText(`password ${S}`)], meta: '{"finished":true}', age: 700 },
    { lines: [WA_TOOL, sweSynth('stop_sequence', `API error ${S}`)], meta: '{}', age: 0 },
    { lines: [WA_TOOL, sweResult(`token ${S}`), sweUserText(SWE_I1)], meta: '{}', age: 0 },
  ];
  for (const [i, c] of cases.entries()) {
    const dir = waDir();
    sweMake(dir, c.lines, c.meta, c.age);
    const r = waSync(dir, [WA_REL, '--max', '1']);
    assert.equal(r.status, 3, `case ${i}: ${r.stdout} ${r.stderr}`);
    assert.match(r.stdout, /^test-output: worker stopped — /, `case ${i}`);
    assert.ok(!(r.stdout + r.stderr).includes(S), `case ${i}: secret leaked`);
  }
  const dir = waDir();
  sweMake(dir, [WA_TOOL, sweResult(`token ${S}`), waHandback('report'), sweSynth('stop_sequence', S)], '{"finished":true}', 0);
  const r = waSync(dir, [WA_REL, '--max', '1']);
  assert.equal(r.stdout, 'report\n');
});

// R-7
test('stage-wait-under-180s R-7: the mark counts only on the last complete line and only as an identical text block', () => {
  const run = (lines, tail) => {
    const dir = waDir();
    sweMake(dir, lines, undefined, 0, tail);
    return waSync(dir, [WA_REL, '--max', '1']);
  };
  const cutLine = '{"type":"user","message":{"content":[{"type":"te';
  const last = run([WA_TOOL, sweUserText(SWE_I1)], '\n' + cutLine);
  assert.equal(last.status, 3, `${last.stdout} ${last.stderr}`);
  assert.equal(last.stdout, `test-output: worker stopped — interrupted — ${WA_REL}\n`);
  for (const [i, lines] of [
    [WA_TOOL, sweUserText(SWE_I1), WA_RESULT],
    [WA_TOOL, sweUserText(`${SWE_I1} extra`)],
    [WA_TOOL, sweUserText(` ${SWE_I1}`)],
    [WA_TOOL, sweUserText('[Request interrupted by user for tool use')],
  ].entries()) {
    const r = run(lines);
    assert.equal(r.status, 124, `negative ${i}: ${r.stdout} ${r.stderr}`);
  }
  const other = run([WA_TOOL, JSON.stringify({ type: 'user', message: { content: SWE_I1 } })]);
  assert.equal(other.status, 124, `a string content is not a text block: ${other.stdout}`);
});

test('stage-wait-under-180s R-7: <synthetic> is decided by the model field only', () => {
  const dir = waDir();
  sweMake(dir, [WA_TOOL, sweReal('stop_sequence', '<synthetic>')], '{"finished":true}', 3);
  const real = waSync(dir, [WA_REL, '--max', '1']);
  assert.equal(real.status, 0, `${real.stdout} ${real.stderr}`);
  assert.equal(real.stdout, '<synthetic>\n');
  const d2 = waDir();
  sweMake(d2, [WA_TOOL, sweSynth('stop_sequence', 'plain text')], undefined, 3);
  const syn = waSync(d2, [WA_REL, '--max', '1']);
  assert.equal(syn.status, 3, `${syn.stdout} ${syn.stderr}`);
  assert.equal(syn.stdout, `test-output: worker stopped — API error — ${WA_REL}\n`);
});

test('stage-wait-under-180s R-7: a pending task matches by the exact id', () => {
  const run = (lines) => {
    const dir = waDir();
    sweMake(dir, lines, undefined, 0);
    return waSync(dir, [WA_REL, '--max', '1']);
  };
  const prefix = run([...sweLaunchBash('bx1', 't1'), sweNotice('bx'), sweDraft()]);
  assert.equal(prefix.status, 124, prefix.stdout);
  const longer = run([...sweLaunchBash('bx', 't1'), sweNotice('bx1'), sweDraft()]);
  assert.equal(longer.status, 124, longer.stdout);
  const exact = run([...sweLaunchBash('bx', 't1'), sweNotice('bx'), sweDraft()]);
  assert.equal(exact.status, 0, exact.stdout);
  assert.equal(exact.stdout, SWE_VAL.D + '\n');
});

test('stage-wait-under-180s R-7: .meta.json and the transcript are re-read during the wait', async () => {
  const dir = waDir();
  sweMake(dir, [WA_TOOL, WA_RESULT], '{}', 7200);
  setTimeout(() => writeFileSync(join(dir, SWE_META), '{"finished":true}'), 400);
  const a = await waAsync(dir, [WA_REL, '--max', '60'], 100, 30_000);
  assert.equal(a.status, 3, `meta: ${a.stdout} ${a.stderr}`);
  assert.equal(a.stdout, `test-output: worker stopped — no end in the transcript — ${WA_REL}\n`);

  const d2 = waDir();
  sweMake(d2, [WA_TOOL, WA_RESULT], undefined, 0);
  setTimeout(() => appendFileSync(join(d2, WA_REL), sweUserText(SWE_I1) + '\n'), 400);
  const b = await waAsync(d2, [WA_REL, '--max', '60'], 100, 30_000);
  assert.equal(b.status, 3, `transcript: ${b.stdout} ${b.stderr}`);
  assert.equal(b.stdout, `test-output: worker stopped — interrupted — ${WA_REL}\n`);
});

// What the harness really writes: the whole launch sentences, the output file as a
// symlink, the notices as queued_command attachments, thinking lines of their own.
const { symlinkSync, lstatSync } = await import('node:fs');
const SWE_OUT = (id) => `/tmp/claude-1000/project/session/tasks/${id}.output`;
const SWE_REAL_RUNNING = (id) => `Command running in background with ID: ${id}. Output is being written to: ${SWE_OUT(id)} You will be notified when it completes — do not poll that file or sleep while waiting.`;
const SWE_REAL_MOVED = (id) => `Command was moved to the background (ID: ${id}) after running for 180s. Output is being written to: ${SWE_OUT(id)} You will be notified when it completes.`;
const SWE_REAL_TIMEOUT = (id) => `Command did not complete within its 175s timeout and was moved to the background (ID: ${id}). Output is being written to: ${SWE_OUT(id)} You will be notified when it completes.`;
const SWE_CWD_NOTE = 'Session cwd remains /tmp/w: directory changes made by the backgrounded command do not apply to subsequent commands.';
const SWE_REAL_FORMS = [SWE_REAL_RUNNING, SWE_REAL_MOVED, SWE_REAL_TIMEOUT];
const sweBash = (text, tuid = 't1') => [
  JSON.stringify({ type: 'assistant', message: { stop_reason: 'tool_use', content: [{ type: 'tool_use', id: tuid, name: 'Bash', input: { command: 'x' } }] } }),
  sweResult(text, tuid),
];
const sweNoticeBody = (ids, extra = '') => `<task-notification>\n${ids.map((id) => `<task-id>${id}</task-id>`).join('\n')}\n<status>completed</status>\n<summary>${extra}</summary>\n</task-notification>`;
const sweUserNotice = (ids) => JSON.stringify({ type: 'user', origin: { kind: 'task-notification', producer: 'session-task' }, message: { content: sweNoticeBody(ids) } });
const sweQueued = (attachment) => JSON.stringify({ type: 'attachment', attachment: { type: 'queued_command', ...attachment } });
const sweAttNotice = (ids, extra) => sweQueued({ prompt: sweNoticeBody(ids, extra), commandMode: 'task-notification', origin: { kind: 'task-notification', producer: 'session-task' } });
const sweRun = (lines, meta, age = 0) => {
  const dir = waDir();
  sweMake(dir, lines, meta, age);
  return waSync(dir, [WA_REL, '--max', '1']);
};
const swePaused = (r, what) => {
  assert.equal(r.status, 124, `${what}: ${r.stdout} ${r.stderr}`);
  assert.ok(r.stdout.includes('worker still running'), `${what}: ${r.stdout}`);
  assert.ok(!r.stdout.includes(SWE_VAL.D), `${what}: draft not shown`);
};
const sweDelivered = (r, what) => {
  assert.equal(r.status, 0, `${what}: ${r.stdout} ${r.stderr}`);
  assert.equal(r.stdout, `${SWE_VAL.D}\n`, what);
};
const sweStopped = (r, reason, shown = WA_REL) => {
  assert.equal(r.status, 3, `${r.stdout} ${r.stderr}`);
  assert.equal(r.stdout, `test-output: worker stopped — ${reason} — ${shown}\n`);
};

test('stage-wait-under-180s AC-6: the id of a real launch sentence stops before its closing dot, so the notice of that id clears the task', () => {
  swePaused(sweRun([...sweBash(SWE_REAL_RUNNING(SWE_X)), sweDraft()]), 'no notice');
  sweDelivered(sweRun([...sweBash(SWE_REAL_RUNNING(SWE_X)), sweUserNotice([SWE_X]), sweDraft()]), 'its notice');
  sweDelivered(sweRun([...sweBash(SWE_REAL_RUNNING('b.1')), sweUserNotice(['b.1']), sweDraft()]), 'a dot inside the id is part of it');
  swePaused(sweRun([...sweBash(SWE_REAL_RUNNING('b.1')), sweUserNotice(['b']), sweDraft()]), 'the id is matched whole');
});

test('stage-wait-under-180s AC-5: through the symlink the Agent tool hands out, the .meta.json beside the real file decides; the path shown is the one passed and nothing is touched (R-3)', () => {
  const LINK = 'tasks/x.output';
  const viaLink = (lines, meta, age, target = (dir) => join(dir, WA_REL)) => {
    const dir = waDir();
    sweMake(dir, lines, meta, age);
    mkdirSync(join(dir, 'tasks'));
    symlinkSync(target(dir), join(dir, LINK));
    return dir;
  };
  const FIN = '{"finished":true}';
  for (const [ex, lines, age] of [['f', [WA_TOOL, WA_RESULT], 601], ['g', [WA_TOOL], 601], ['o', [WA_TOOL, WA_RESULT], 600]]) {
    const dir = viaLink(lines, FIN, age);
    const before = waSnapshot(dir);
    sweStopped(waSync(dir, [LINK, '--max', '1']), 'no end in the transcript', LINK);
    assert.deepEqual(waSnapshot(dir), before, `row ${ex}: tree unchanged`);
    assert.ok(lstatSync(join(dir, LINK)).isSymbolicLink(), `row ${ex}: still a link`);
  }
  sweStopped(waSync(viaLink([WA_TOOL, WA_RESULT], FIN, 601, () => '../sub/agent-x.jsonl'), [LINK, '--max', '1']), 'no end in the transcript', LINK);
  for (const [what, meta, age] of [['no meta', undefined, 7200], ['not finished', '{}', 7200], ['inside the grace', FIN, 590]]) {
    const r = waSync(viaLink([WA_TOOL, WA_RESULT], meta, age), [LINK, '--max', '1']);
    assert.equal(r.status, 124, `${what}: ${r.stdout} ${r.stderr}`);
  }
  const beside = viaLink([WA_TOOL, WA_RESULT], undefined, 7200);
  writeFileSync(join(beside, 'tasks/x.meta.json'), FIN);
  assert.equal(waSync(beside, [LINK, '--max', '1']).status, 124, 'a meta beside the link is not the meta of the real file');
  const dangling = waDir();
  mkdirSync(join(dangling, 'tasks'));
  symlinkSync(join(dangling, 'sub/none.jsonl'), join(dangling, LINK));
  const gone = waSync(dangling, [LINK, '--max', '1']);
  assert.equal(gone.status, 2, gone.stderr);
  assert.ok(gone.stderr.includes(`test-output: worker without a file — ${LINK}`), gone.stderr);
});

test('stage-wait-under-180s AC-6: a paused worker stays 124 with finished true past the grace, as the harness sets it while the worker is paused (Scope)', () => {
  const FIN = '{"finished":true}';
  swePaused(sweRun([...sweBash(SWE_REAL_RUNNING(SWE_X)), sweDraft()], FIN, 601), 'text end_turn');
  swePaused(sweRun([...sweBash(SWE_REAL_RUNNING(SWE_X)), sweDraft()], FIN, 86400), 'a day idle');
  swePaused(sweRun([...sweBash(SWE_REAL_RUNNING(SWE_X)), sweReal('stop_sequence', SWE_VAL.D)], FIN, 601), 'stop_sequence');
  const hb = sweRun([...sweBash(SWE_REAL_RUNNING(SWE_X)), waHandback('R'), sweDraft()], FIN, 601);
  assert.equal(hb.status, 0, hb.stdout);
  assert.equal(hb.stdout, 'R\n', 'a handback is no pause');
  sweStopped(sweRun([...sweBash(SWE_REAL_RUNNING(SWE_X)), WA_TOOL, WA_RESULT], FIN, 601), 'no end in the transcript');
  const synth = sweRun([...sweBash(SWE_REAL_RUNNING(SWE_X)), sweSynth('end_turn', SWE_VAL.E)], undefined, 3);
  sweStopped(synth, 'API error');
});

test('stage-wait-under-180s AC-6: a queued_command attachment of a task notice clears the task, stays out of the last line and of the output (R-6)', () => {
  const SECRET = 'SECRET-of-the-attachment';
  const launch = sweBash(SWE_REAL_RUNNING(SWE_X));
  sweDelivered(sweRun([...launch, sweAttNotice([SWE_X], SECRET), sweDraft()]), 'notice before the end');
  const after = sweRun([...launch, sweDraft(), sweAttNotice([SWE_X], SECRET)]);
  sweDelivered(after, 'notice after the end: the last line is still the end');
  assert.ok(!(after.stdout + after.stderr).includes(SECRET), 'attachment content absent');
  swePaused(sweRun([...launch, ...sweBash(SWE_REAL_RUNNING('by'), 't2'), sweAttNotice([SWE_X]), sweDraft()]), 'one of two');
  swePaused(sweRun([...launch, sweAttNotice(['bz']), sweDraft()]), 'another id');
  for (const [what, line] of [
    ['a queued command typed by the user', sweQueued({ prompt: `<task-id>${SWE_X}</task-id>` })],
    ['a queued message from a peer', sweQueued({ prompt: `<task-id>${SWE_X}</task-id>`, origin: { kind: 'peer' } })],
    ['another attachment type', JSON.stringify({ type: 'attachment', attachment: { type: 'file', prompt: sweNoticeBody([SWE_X]), origin: { kind: 'task-notification' } } })],
  ]) swePaused(sweRun([...launch, line, sweDraft()]), what);
  const notice = sweAttNotice([SWE_X], SECRET);
  const running = sweRun([WA_TOOL, WA_RESULT, notice]);
  assert.equal(running.status, 124, 'an attachment is no end');
  assert.ok(!running.stdout.includes(SECRET));
  sweStopped(sweRun([WA_TOOL, sweUserText(SWE_I1), notice]), 'interrupted');
});

test('stage-wait-under-180s AC-6: the launch sentence counts on the last line of a Bash result, in every form, after stdout and above the cwd note; anywhere else it is quoted output', () => {
  const OUT = 'line of real output\nmore output\n';
  for (const form of SWE_REAL_FORMS) {
    for (const text of [form(SWE_X), OUT + form(SWE_X), `${form(SWE_X)}\n${SWE_CWD_NOTE}`, `${OUT}${form(SWE_X)}\n\n${SWE_CWD_NOTE}\n`]) {
      swePaused(sweRun([...sweBash(text), sweDraft()]), text);
      sweDelivered(sweRun([...sweBash(text), sweAttNotice([SWE_X]), sweDraft()]), text);
    }
  }
  for (const text of [
    `log: ${SWE_REAL_MOVED(SWE_X)}`,
    `${SWE_REAL_RUNNING(SWE_X)}\nmore output`,
    `${SWE_REAL_RUNNING(SWE_X)}\n${SWE_REAL_RUNNING('by')}\nend of the log`,
    `${SWE_CWD_NOTE}\n${SWE_CWD_NOTE}`,
    '',
  ]) sweDelivered(sweRun([...sweBash(text), sweDraft()]), text);
});

test('stage-wait-under-180s AC-6: one notice line clears every task-id it holds', () => {
  const launch = [...sweBash(SWE_REAL_RUNNING(SWE_X)), ...sweBash(SWE_REAL_RUNNING('by'), 't2')];
  sweDelivered(sweRun([...launch, sweUserNotice([SWE_X, 'by']), sweDraft()]), 'user line');
  sweDelivered(sweRun([...launch, sweAttNotice([SWE_X, 'by']), sweDraft()]), 'attachment');
  swePaused(sweRun([...launch, sweUserNotice([SWE_X, 'bz']), sweDraft()]), 'one still lacks its notice');
});

test('stage-wait-under-180s AC-5: an assistant line holding only thinking is no end, whatever its stop_reason; an end_turn with no content is', () => {
  const line = (stop, content) => JSON.stringify({ type: 'assistant', message: { model: 'claude-real', stop_reason: stop, content } });
  const THINK = { type: 'thinking', thinking: 'SECRET-thought' };
  const onlyThink = [
    ['end_turn', [THINK]],
    ['stop_sequence', [THINK]],
    ['end_turn', [{ type: 'redacted_thinking', data: 'x' }]],
    ['end_turn', [THINK, THINK]],
  ];
  for (const [stop, content] of onlyThink) {
    const r = sweRun([WA_TOOL, WA_RESULT, line(stop, content)]);
    assert.equal(r.status, 124, `${stop}: ${r.stdout}`);
    assert.ok(r.stdout.includes('worker still running'), r.stdout);
  }
  const FIN = '{"finished":true}';
  sweStopped(sweRun([WA_TOOL, WA_RESULT, line('end_turn', [THINK])], FIN, 601), 'no end in the transcript');
  const hb = sweRun([WA_TOOL, waHandback('R'), line('end_turn', [THINK])], FIN, 601);
  assert.equal(hb.stdout, 'R\n', 'R-2 once the grace lapsed');
  swePaused(sweRun([...sweBash(SWE_REAL_RUNNING(SWE_X)), line('end_turn', [THINK])], FIN, 601), 'a pause closed by thinking');
  const empty = sweRun([WA_TOOL, WA_RESULT, line('end_turn', [])]);
  assert.equal(empty.status, 0, empty.stdout);
  assert.equal(empty.stdout, `${waNoReport()}\n`);
  const mixed = sweRun([WA_TOOL, WA_RESULT, line('end_turn', [THINK, { type: 'text', text: 'R' }])]);
  assert.equal(mixed.status, 0, mixed.stdout);
  assert.equal(mixed.stdout, 'R\n');
});
