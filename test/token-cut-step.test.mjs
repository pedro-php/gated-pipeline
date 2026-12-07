// Feature token-cut-stage-session-slices-effort — pipeline steps with a TEST_TAG.
//   AC-8  bashOutputRewrite rewrites a heavy pipeline step to `test-output.mjs step --b64`
//   AC-9  `step --b64` runs the step like `run`, `wait --tag` prints the whole output
//   R-8   the step runs <=> isPipelineStep(decode(payload))
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/token-cut-step.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import * as filter from './bash-output-filter.mjs';
import * as testOutput from './test-output.mjs';
import { SLUG, capRoot, cleanEnv, hookInput, put } from './token-cut-kit.test.mjs';
import { cleanup, pick, rng } from './token-diet-kit.test.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
after(cleanup);

const spans = (cell) => [...String(cell).matchAll(/`([^`]*)`/g)].map((m) => m[1]);
const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');
const CLI = (root) => join(root, '.claude', 'hooks', 'test-output.mjs');
const OUT = (root) => join(root, '.claude', 'state', 'out', 'test-output');
const logs = (root) => (existsSync(OUT(root)) ? readdirSync(OUT(root)).filter((f) => f.endsWith('.log')) : []);

// A fake gate-mechanic / gate-mutate: prints what fake/spec.json says, then exits;
// it also drops a flag file so a test sees that the step ran.
const FAKE = [
  "import { readFileSync, writeFileSync, existsSync } from 'node:fs';",
  "writeFileSync('ran.flag', process.argv.slice(2).join(' '));",
  "const s = existsSync('fake/spec.json') ? JSON.parse(readFileSync('fake/spec.json', 'utf8')) : {};",
  'if (s.out) process.stdout.write(s.out);',
  'if (s.err) process.stderr.write(s.err);',
  'process.exit(s.exit || 0);',
  '',
].join('\n');

// A fixture tree whose test-output.mjs carries the `step` marker too.
function stepRoot(spec) {
  const root = capRoot({ marker: true });
  put(root, '.claude/hooks/test-output.mjs', `${readFileSync(CLI(root), 'utf8')}\n// bash-output-filter:step\n`);
  put(root, '.claude/hooks/gate-mechanic.mjs', FAKE);
  put(root, '.claude/hooks/gate-mutate.mjs', FAKE);
  if (spec) put(root, 'fake/spec.json', JSON.stringify(spec));
  return root;
}
const stepCli = (root, payload, tag = 't1') =>
  spawnSync('node', [CLI(root), 'step', '--b64', payload], { cwd: root, encoding: 'utf8', env: cleanEnv({ TEST_TAG: tag }), timeout: 60_000 });
const waitCli = (root, tag = 't1') =>
  spawnSync('node', [CLI(root), 'wait', '--tag', tag], { cwd: root, encoding: 'utf8', env: cleanEnv(), timeout: 60_000, maxBuffer: 64 * 1024 * 1024 });

test(`${SLUG} AC-8: isPipelineStep is exported from test-output.mjs`, () => {
  assert.equal(typeof testOutput.isPipelineStep, 'function');
});

// Rows of this older table superseded by pipeline-essentials:
//   i — pipeline-essentials AC-5: bashOutputRewrite now returns testOutputRewrite's own
//       rewrite for a test command (one hook filters Bash output), so this row's
//       "not rewritten" no longer holds. It still must NOT become a pipeline step.
const SUPERSEDED = new Set(['i']);
const rows8 = specRows('token-cut-stage-session-slices-effort', 'AC-8');
const rowA = rows8.find((r) => r.ex === 'a');
for (const row of rows8) {
  test(`${SLUG} AC-8.${row.ex}: ${row.command}`, () => {
    const noMarker = /without the .*marker/.test(row.command);
    const command = noMarker ? spans(rowA.command)[0] : spans(row.command)[0];
    const root = noMarker ? capRoot({ marker: false }) : stepRoot();
    const res = filter.bashOutputRewrite(command, hookInput(command, { root }));
    if (SUPERSEDED.has(row.ex)) {
      // pipeline-essentials AC-5: exactly the testOutputRewrite command, never a `step`.
      const own = testOutput.testOutputRewrite(command, process.env);
      assert.equal(own?.rewrite, true, `${command} is a test command`);
      assert.equal(res?.rewrite, true, `${command} is rewritten by bash-output-filter`);
      assert.equal(res.command, own.command);
      assert.ok(!/test-output\.mjs step\b/.test(res.command), `${command} is not a pipeline step: ${res.command}`);
      assert.notEqual(res.kind, 'step');
      return;
    }
    const kind = spans(row['expected: `kind`'])[0];
    if (kind === undefined) {
      assert.ok(!res || res.rewrite !== true, `${command} is not rewritten`);
      return;
    }
    assert.equal(res.rewrite, true);
    assert.equal(res.kind, kind);
    const start = spans(row['expected: start of the new command'])[0];
    assert.ok(res.command.startsWith(start), res.command);
    const payload = res.command.slice(start.length);
    assert.equal(Buffer.from(payload, 'base64').toString('utf8'), command.replace(/^TEST_TAG=\S+ /, ''));
  });
}

// Bodies of the fake step per AC-9 row.
const BODY = {
  a: { out: 'l1\nl2\nl3\n', exit: 0 },
  b: { out: 'FACTS file: 3 lines\n', exit: 2 },
  c: { err: 'heavy: preempted by hotfix h1, requeued\n', exit: 75 },
  d: { out: 'x'.repeat(20000), exit: 0 },
  e: { out: 'postgresql://u:s3cret@h/db\n', exit: 0 },
};
for (const row of specRows('token-cut-stage-session-slices-effort', 'AC-9')) {
  test(`${SLUG} AC-9.${row.ex}: ${row.step}`, () => {
    const expOut = row['expected: output of `wait --tag t1`'];
    const expExit = Number.parseInt(row['expected: exit'], 10);
    if (BODY[row.ex]) {
      const root = stepRoot(BODY[row.ex]);
      const st = stepCli(root, b64('node .claude/hooks/gate-mechanic.mjs'));
      const wt = waitCli(root);
      const all = wt.stdout + wt.stderr;
      assert.equal(wt.status, expExit, `${st.stderr}${all}`);
      const log = join(OUT(root), logs(root)[0] ?? 'none.log');
      assert.ok(existsSync(log), 'a log was written');
      if (row.ex === 'e') {
        const txt = readFileSync(log, 'utf8');
        assert.ok(txt.includes('***') && !txt.includes('s3cret'), txt);
        assert.equal(statSync(log).mode & 0o777, 0o600);
        return;
      }
      if (row.ex === 'd') assert.ok(wt.stdout.includes('x'.repeat(20000)), 'whole output');
      else for (const s of spans(expOut)) assert.ok(all.includes(s), `${s} in ${all}`);
      return;
    }
    const given = spans(row.step)[0];
    const root = stepRoot();
    const st = stepCli(root, row.ex === 'h' ? given : b64(given));
    assert.equal(st.status, expExit);
    assert.ok(st.stderr.includes('test-output: step refuses'), st.stderr);
    assert.ok(!existsSync(join(root, 'ran.flag')), 'nothing ran');
    assert.deepEqual(logs(root), []);
  });
}

test(`${SLUG} R-8: the step runs iff isPipelineStep(decode(payload))`, () => {
  assert.equal(typeof testOutput.isPipelineStep, 'function');
  const r = rng(8008);
  const word = () => pick(r, ['--scope', 'all', '--json', '--target', '/tmp/x.json', 'a=b', '@x', '50%', 'x;y', '"q"', '$(id)', '`id`', '>o', '|cat', 'a b', 'ü', '*']);
  let ran = 0;
  let refused = 0;
  for (let i = 0; i < 30; i++) {
    const script = pick(r, ['gate-mechanic', 'gate-mutate', 'gate-mechanic', 'other-script']);
    const args = Array.from({ length: Math.floor(r() * 3) }, word).join(' ');
    const command = `node .claude/hooks/${script}.mjs ${args}`.trim();
    const expected = testOutput.isPipelineStep(command) === true;
    const root = stepRoot();
    const st = stepCli(root, b64(command), `p${i}`);
    rmSync(OUT(root), { recursive: true, force: true });
    assert.equal(existsSync(join(root, 'ran.flag')), expected, `${command} -> ${st.stderr}`);
    if (!expected) assert.equal(st.status, 2, command);
    if (expected) ran += 1;
    else refused += 1;
  }
  assert.ok(ran > 0 && refused > 0, `both classes generated (${ran}/${refused})`);
});
