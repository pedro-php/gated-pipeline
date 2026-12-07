// Feature agent-split-token-cut — preflight findings on the test-output filter.
//   AC-3  testOutputRewrite: a payload where bash reads a command the segment
//         parser does not see (a word-start `#` comment holding a quote, a
//         heredoc, ANSI-C `$'…'`) is never rewritten, and `test-output.mjs run`
//         refuses it (AC-2.k) without running anything; `--prefix e2e` anywhere
//         among the npm args is e2e.
//   AC-2  filterTestOutput: a jest `● Console` block is logs, not a failure.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/test-output-preflight.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { makeRepo } from './test-kit.mjs';
import { filterTestOutput, testOutputRewrite } from './test-output.mjs';

const roots = [];
after(() => {
  for (const r of roots) rmSync(r, { recursive: true, force: true });
});

function cleanEnv() {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  delete env.FULL_OUTPUT;
  delete env.TEST_TAG;
  return env;
}

// A command bash runs as `npm test` plus `touch MARK`, but whose `touch MARK`
// the quote-aware segment parser would read as text.
const HIDDEN = {
  'comment with "': 'npm test # "\ntouch MARK\n# "',
  "comment with '": "npm test # '\ntouch MARK\n# '",
  'comment after ;': 'npm test;# "\ntouch MARK\n# "',
  'comment at start': '# "\ntouch MARK\nnpm test # "',
  heredoc: "npm test <<X\nnpm test '\nX\ntouch MARK\nnpm test '",
  "ANSI-C $'…'": "npm test $'\\''\ntouch MARK\necho '",
};

for (const [name, cmd] of Object.entries(HIDDEN)) {
  test(`AC-3 — ${name}: not rewritten`, () => {
    assert.deepEqual(testOutputRewrite(cmd, {}), { rewrite: false });
  });

  test(`AC-2.k / AC-3 — ${name}: run --b64 refuses with exit 2 and runs nothing`, () => {
    const root = makeRepo();
    roots.push(root);
    const r = spawnSync('node', [join(root, '.claude', 'hooks', 'test-output.mjs'), 'run', '--b64', Buffer.from(cmd, 'utf8').toString('base64')], {
      cwd: root,
      encoding: 'utf8',
      env: cleanEnv(),
      timeout: 60_000,
    });
    assert.equal(r.status, 2, `exit 2 (stderr: ${r.stderr})`);
    assert.match(r.stderr, /test-output: command is not a test command/);
    assert.equal(existsSync(join(root, 'MARK')), false, 'the hidden command never ran');
  });
}

test('AC-3 — an unquoted newline splits segments: a non-test line after it is refused', () => {
  assert.deepEqual(testOutputRewrite('npm test\ntouch MARK', {}), { rewrite: false });
  assert.equal(testOutputRewrite('cd server\nnpm test', {}).rewrite, true);
});

test('AC-3 — a `#` that is not a word start, or is quoted, is no comment: still rewritten', () => {
  for (const cmd of ['npm test -- -t "a # b"', "npm test -- -t 'x #y'", 'npm test -- issue#12']) {
    assert.equal(testOutputRewrite(cmd, {}).rewrite, true, cmd);
  }
});

// Unquoted redirection writes or reads a file through the allow rule of
// `test-output.mjs`, with no permission prompt: never rewritten, refused by run.
const REDIRECTS = ['npm test > x.txt', 'npm test >> x', 'npm test < in', 'npm test >| x', 'npm test 1>x', 'npm test 2> err.log', 'npm test &> all.log'];

for (const cmd of REDIRECTS) {
  test(`AC-3 — redirection \`${cmd}\`: not rewritten`, () => {
    assert.deepEqual(testOutputRewrite(cmd, {}), { rewrite: false });
  });
}

test('AC-2.k / AC-3 — run --b64 refuses a redirected test command with exit 2 and writes nothing', () => {
  const root = makeRepo();
  roots.push(root);
  const r = spawnSync('node', [join(root, '.claude', 'hooks', 'test-output.mjs'), 'run', '--b64', Buffer.from('npm test > MARK', 'utf8').toString('base64')], {
    cwd: root,
    encoding: 'utf8',
    env: cleanEnv(),
    timeout: 60_000,
  });
  assert.equal(r.status, 2, `exit 2 (stderr: ${r.stderr})`);
  assert.match(r.stderr, /test-output: command is not a test command/);
  assert.equal(existsSync(join(root, 'MARK')), false, 'the redirection target was never created');
});

test('AC-3 — `<` / `>` inside quotes is text, not redirection: still rewritten', () => {
  for (const cmd of ['npm test -- -t "a > b"', "npm test -- -t 'x < y >> z'"]) {
    assert.equal(testOutputRewrite(cmd, {}).rewrite, true, cmd);
  }
});

test('AC-3 — `--prefix e2e` anywhere among the npm args is e2e: not rewritten', () => {
  for (const cmd of ['npm test --prefix e2e', 'npm test --prefix=e2e', 'npm run test --prefix ./e2e/', 'npx jest --prefix e2e', 'npm test --prefix']) {
    assert.deepEqual(testOutputRewrite(cmd, {}), { rewrite: false }, cmd);
  }
  for (const cmd of ['npm test --prefix server', 'npm run test:db --prefix=server']) {
    assert.equal(testOutputRewrite(cmd, {}).rewrite, true, cmd);
  }
});

const SUMMARY = ['Test Suites: 1 passed, 1 total', 'Tests:       1 passed, 1 total', 'Snapshots:   0 total', 'Time:        0.512 s'];

test('AC-2 — a passing jest suite with `● Console` keeps only the summary', () => {
  const out = [
    'PASS src/a.spec.ts',
    '  ● Console',
    '',
    '    console.log',
    '      hello',
    '',
    '      at Object.<anonymous> (src/a.spec.ts:3:11)',
    '',
    ...SUMMARY,
  ].join('\n');
  assert.deepEqual(filterTestOutput(out), SUMMARY);
});

test('AC-2 — `● Console` before a real failure: the logs go, the failure block stays', () => {
  const failure = ['  ● a › fails', '', '    expect(received).toBe(expected)', '', '    Expected: 2', '    Received: 1'];
  const summary = ['Test Suites: 1 failed, 1 total', 'Tests:       1 failed, 1 total', 'Time:        0.7 s'];
  const out = [
    'PASS src/b.spec.ts',
    '  ● Console',
    '',
    '    console.warn',
    '      careful',
    '',
    'FAIL src/a.spec.ts',
    '  ● Console',
    '',
    '    console.log',
    '      noise',
    ...failure,
    '',
    ...summary,
  ].join('\n');
  const got = filterTestOutput(out);
  assert.ok(!got.some((l) => /Console|careful|noise/.test(l)), `no console lines: ${JSON.stringify(got)}`);
  assert.ok(got.includes('FAIL src/a.spec.ts'), 'the FAIL suite line stays');
  for (const l of failure) assert.ok(got.includes(l), `failure line kept: ${l}`);
  assert.deepEqual(got.slice(-summary.length), summary);
});
