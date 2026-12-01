// Fix cascata-seguimento — AC-5: a `not ok` line inside a failing test's TAP
// diagnostic block (error text) is never a failed test.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import * as gm from './gate-mechanic.mjs';
import { mutationRepo, wf, write } from './test-kit.mjs';
import { scrubEnv, childEnv, tmp } from './heavy-kit.mjs';
import { withoutTestReporter } from './red-check.mjs';

scrubEnv();
const made = [];
after(() => {
  for (const d of made) rmSync(d, { recursive: true, force: true });
});

test('cascata-seguimento AC-5 not ok inside the error text is not a failed test', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pf-yaml-'));
  const file = join(dir, 'a.test.mjs');
  writeFileSync(
    file,
    `import { describe, it } from 'node:test';
describe('grupo', () => { describe('inner', () => { it('deep', () => { throw new Error('not ok 5 - fake\\nok 6 - x'); }); }); });
`,
  );
  const run = spawnSync(process.execPath, ['--test', '--test-reporter=tap', file], { encoding: 'utf8', env: { ...withoutTestReporter(process.env), NODE_TEST_CONTEXT: undefined } });
  const out = gm.nodeTestsTail({ pkg: 'hooks', exit: 1, output: run.stdout, root: dir });
  const text = Array.isArray(out) ? out.join('\n') : String(out);
  assert.doesNotMatch(text, /fake/);
  assert.match(text, /deep/);
  assert.match(text, /\(1\)/);
});

// Whether an entry is a parent (a suite, a test whose subtests failed) or was
// cancelled is read from its own YAML keys only: the lines two spaces in from
// its `not ok`. An error or actual value that quotes such a key, deeper inside
// a block scalar, is text. Synthetic TAP, synthetic root.
const SYNTHETIC_ROOT = '/tmp/synthetic-root';
const quote = (s) => `'${s}'`;
const tapOf = (...parts) => `TAP version 13\n${parts.join('\n')}\n1..1\n`;
function entryOf({ title, indent = 0, location, type, failureType, extra = [] }) {
  const pad = ' '.repeat(indent);
  return [
    `${pad}not ok 1 - ${title}`,
    `${pad}  ---`,
    `${pad}  duration_ms: 0.5`,
    ...(type ? [`${pad}  type: ${quote(type)}`] : []),
    `${pad}  location: ${quote(location)}`,
    `${pad}  failureType: ${quote(failureType)}`,
    ...extra.map((l) => `${pad}  ${l}`),
    `${pad}  ...`,
  ].join('\n');
}

test('cascata-seguimento AC-5 (R-1): a failed test whose actual value quotes a suite fixture is still listed', () => {
  const out = tapOf(
    '# Subtest: quotes a suite fixture',
    entryOf({
      title: 'quotes a suite fixture',
      type: 'test',
      location: `${SYNTHETIC_ROOT}/x.test.mjs:3:1`,
      failureType: 'testCodeFailure',
      extra: [
        'error: |-',
        '  Expected values to be strictly equal:',
        `code: ${quote('ERR_ASSERTION')}`,
        `expected: ${quote('x')}`,
        'actual: |-',
        '  a',
        `    type: ${quote('suite')}`,
        `    failureType: ${quote('subtestsFailed')}`,
        '  b',
        `operator: ${quote('strictEqual')}`,
      ],
    }),
  );
  assert.deepEqual(gm.failedNodeTests(out, SYNTHETIC_ROOT), ['x.test.mjs:3 › quotes a suite fixture']);
});

// Node prints a path holding a single quote double-quoted (util.inspect).
test('cascata-seguimento AC-5: a double-quoted location (a path with a single quote) is unquoted', () => {
  const out = tapOf(
    '# Subtest: quoted path',
    [
      'not ok 1 - quoted path',
      '  ---',
      '  duration_ms: 0.5',
      `  type: ${quote('test')}`,
      `  location: "${SYNTHETIC_ROOT}/it's.test.mjs:3:1"`,
      `  failureType: ${quote('testCodeFailure')}`,
      '  ...',
    ].join('\n'),
  );
  assert.deepEqual(gm.failedNodeTests(out, SYNTHETIC_ROOT), ["it's.test.mjs:3 › quoted path"]);
});

test('cascata-seguimento AC-5 (R-1): a failed test whose error text quotes cancelledByParent is still listed', () => {
  const out = tapOf(
    '# Subtest: quotes a cancelled fixture',
    entryOf({
      title: 'quotes a cancelled fixture',
      type: 'test',
      location: `${SYNTHETIC_ROOT}/x.test.mjs:6:1`,
      failureType: 'testCodeFailure',
      extra: ['error: |-', '  prefix', `  failureType: ${quote('cancelledByParent')}`, '  suffix', `code: ${quote('ERR_ASSERTION')}`],
    }),
  );
  assert.deepEqual(gm.failedNodeTests(out, SYNTHETIC_ROOT), ['x.test.mjs:6 › quotes a cancelled fixture']);
});

test('cascata-seguimento AC-5: a test() whose subtests failed is a parent whatever its type, so only the subtest is listed', () => {
  const out = tapOf(
    '# Subtest: pai',
    '    # Subtest: filho',
    entryOf({ title: 'filho', indent: 4, location: `${SYNTHETIC_ROOT}/t.test.mjs:2:5`, failureType: 'testCodeFailure' }),
    entryOf({ title: 'pai', type: 'test', location: `${SYNTHETIC_ROOT}/t.test.mjs:1:1`, failureType: 'subtestsFailed' }),
  );
  assert.deepEqual(gm.failedNodeTests(out, SYNTHETIC_ROOT), ['t.test.mjs:2 › pai › filho']);
});

test('cascata-seguimento AC-5: a directory named ..x is inside the root (a lexical check, not a prefix test of ..)', () => {
  const out = tapOf(entryOf({ title: 'soma', location: `${SYNTHETIC_ROOT}/..x/t.test.mjs:3:1`, failureType: 'testCodeFailure' }));
  assert.deepEqual(gm.failedNodeTests(out, SYNTHETIC_ROOT), ['..x/t.test.mjs:3 › soma']);
});

// Node's TAP reporter escapes a hash and a backslash in a title; the name
// listed is the title as written in the test file.
const HASH_TITLE = '## Mutantes equivalentes a\\b';
const HASH_ESCAPED = '\\#\\# Mutantes equivalentes a\\\\b';

test('cascata-seguimento AC-5 (R-1): a failed test title with hash and backslash comes out unaltered', () => {
  const out = tapOf(
    `# Subtest: ${HASH_ESCAPED}`,
    entryOf({ title: HASH_ESCAPED, type: 'test', location: `${SYNTHETIC_ROOT}/x.test.mjs:3:1`, failureType: 'testCodeFailure', extra: [`error: ${quote('boom')}`] }),
  );
  assert.deepEqual(gm.failedNodeTests(out, SYNTHETIC_ROOT), [`x.test.mjs:3 › ${HASH_TITLE}`]);
});

test('cascata-seguimento AC-5 (R-1): a subtest under a suite titled with hash and backslash keeps the suite title unaltered', () => {
  const out = tapOf(
    `# Subtest: ${HASH_ESCAPED}`,
    '    # Subtest: inner',
    entryOf({ title: 'inner', indent: 4, type: 'test', location: `${SYNTHETIC_ROOT}/x.test.mjs:10:3`, failureType: 'testCodeFailure', extra: [`error: ${quote('boom')}`] }),
    entryOf({ title: HASH_ESCAPED, type: 'suite', location: `${SYNTHETIC_ROOT}/x.test.mjs:9:1`, failureType: 'subtestsFailed', extra: [`error: ${quote('1 subtest failed')}`] }),
  );
  assert.deepEqual(gm.failedNodeTests(out, SYNTHETIC_ROOT), [`x.test.mjs:10 › ${HASH_TITLE} › inner`]);
});

test('cascata-seguimento AC-5 (R-1): a real node --test TAP run gives back titles with hash and backslash as written, and a TODO inside a title is no directive', async () => {
  const { rmSync } = await import('node:fs');
  const dir = mkdtempSync(join(tmpdir(), 'pf-esc-'));
  try {
    writeFileSync(
      join(dir, 'esc.test.mjs'),
      [
        "import { test, describe } from 'node:test';",
        "import assert from 'node:assert/strict';",
        String.raw`describe('grupo # 1 a\\b', () => {`,
        String.raw`  test('caso # x \\ y', () => assert.equal(1, 2));`,
        '});',
        "test('falha # TODO não', () => assert.equal(1, 2));",
        "test('pendente', { todo: true }, () => assert.equal(1, 2));",
        '',
      ].join('\n'),
    );
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    delete env.NODE_OPTIONS;
    const run = spawnSync(process.execPath, ['--test', '--test-reporter=tap', 'esc.test.mjs'], { cwd: dir, env, encoding: 'utf8' });
    assert.equal(run.status, 1, `the fixture run fails: ${run.stderr}`);
    assert.deepEqual(gm.failedNodeTests(run.stdout, dir), ['esc.test.mjs:4 › grupo # 1 a\\b › caso # x \\ y', 'esc.test.mjs:6 › falha # TODO não']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// Sibling describes at the second level: the second must not nest under the first.
test('cascata-seguimento AC-5 sibling describes at the second level do not nest under each other', () => {
  const out = tapOf(
    '# Subtest: A',
    '    # Subtest: B',
    entryOf({ title: 'x', indent: 8, location: `${SYNTHETIC_ROOT}/t.test.mjs:3:9`, failureType: 'testCodeFailure' }),
    entryOf({ title: 'B', indent: 4, type: 'suite', location: `${SYNTHETIC_ROOT}/t.test.mjs:2:5`, failureType: 'subtestsFailed' }),
    '    # Subtest: C',
    entryOf({ title: 'y', indent: 8, location: `${SYNTHETIC_ROOT}/t.test.mjs:6:9`, failureType: 'testCodeFailure' }),
    entryOf({ title: 'C', indent: 4, type: 'suite', location: `${SYNTHETIC_ROOT}/t.test.mjs:5:5`, failureType: 'subtestsFailed' }),
    entryOf({ title: 'A', type: 'suite', location: `${SYNTHETIC_ROOT}/t.test.mjs:1:1`, failureType: 'subtestsFailed' }),
  );
  assert.deepEqual(gm.failedNodeTests(out, SYNTHETIC_ROOT), ['t.test.mjs:3 › A › B › x', 't.test.mjs:6 › A › C › y']);
});

// The result of a real `hooks` / `scripts` step of the mechanic: the named-failures tail
// reaches the step's result (AC-6) and the scripts step runs under nodeTestEnv too (AC-7).
function failingStep(kind) {
  const inHooks = kind === 'hooks';
  const file = inHooks ? '.claude/hooks/probe.test.mjs' : 'scripts/probe.test.mjs';
  const up = inHooks ? '../../probe.json' : '../probe.json';
  const root = mutationRepo({ 'README.md': 'x\n' });
  made.push(root);
  const started = wf(root, ['start', 'x', 'fix', 'auto']);
  assert.equal(started.status, 0, started.stderr + started.stdout);
  write(
    root,
    file,
    `import { writeFileSync } from 'node:fs';\nimport { test } from 'node:test';\ntest('probe-fails', () => { writeFileSync(new URL('${up}', import.meta.url), JSON.stringify(process.env.NODE_OPTIONS ?? null)); throw new Error('boom'); });\n`,
  );
  const run = spawnSync(process.execPath, [join(root, '.claude', 'hooks', 'gate-mechanic.mjs'), '--scope', 'specific', '--json'], {
    cwd: root,
    encoding: 'utf8',
    timeout: 150000,
    env: childEnv({ HEAVY_SLOT_DIR: tmp('gmn-slot-'), CLAUDE_CODE_SESSION_ID: 's-1', CLAUDE_CODE_CHILD_SESSION: '', NODE_OPTIONS: undefined }),
  });
  const facts = JSON.parse(run.stdout);
  const step = facts.commands.find((c) => c.pkg === kind);
  assert.ok(step, `a ${kind} step ran: ${run.stdout.slice(0, 400)}${run.stderr.slice(-400)}`);
  return { step, probe: JSON.parse(readFileSync(join(root, 'probe.json'), 'utf8')), file };
}

for (const kind of ['hooks', 'scripts']) {
  test(`cascata-seguimento AC-${kind === 'hooks' ? 6 : 7}: the ${kind} step of the mechanic names the failed test in its tail and runs under nodeTestEnv`, { timeout: 170000 }, () => {
    const { step, probe, file } = failingStep(kind);
    assert.notEqual(step.exit, 0);
    const lines = step.tail.split('\n');
    assert.equal(lines[0], `${kind}: testes que falharam (1):`);
    assert.ok(lines[1].startsWith(`  - ${file}:`) && lines[1].endsWith(' › probe-fails'), lines[1]);
    assert.equal(probe, '--test-reporter=tap');
  });
}
