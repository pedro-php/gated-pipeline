// Fix hooks-tests-red-development — AC-1: red-on-development hook test files pass as child processes,
// with or without an inherited FULL_OUTPUT. Rows come from spec-rows/hooks-tests-red-development.json.
// Run: node --test .claude/hooks/hooks-suite-env.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { dirname, resolve, join } from 'node:path';
import { readFileSync, readdirSync } from 'node:fs';
import { withoutTestReporter } from './red-check.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

function runChild(file, fullOutput) {
  // The child names its own reporter (argv); an inherited NODE_OPTIONS --test-reporter (the gate's
  // nodeTestEnv) would give it two, which Node refuses with ERR_INVALID_ARG_VALUE.
  const env = withoutTestReporter(process.env);
  delete env.FULL_OUTPUT;
  delete env.TEST_TAG;
  delete env.NODE_TEST_CONTEXT; // otherwise the child node:test run() thinks it is nested and runs nothing
  if (fullOutput !== 'absent') env.FULL_OUTPUT = fullOutput;
  return new Promise((done) => {
    const p = spawn(process.execPath, ['--test', '--test-reporter=tap', `.claude/hooks/${file}`], { cwd: ROOT, env });
    let out = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { out += d; });
    const timer = setTimeout(() => p.kill('SIGKILL'), 280_000);
    p.on('close', (code) => { clearTimeout(timer); done({ code, out }); });
  });
}
const count = (out, name) => {
  const m = out.match(new RegExp(`^# ${name} (\\d+)`, 'm'));
  return m ? Number(m[1]) : null;
};

// heavy-docs and okf-pipeline check the source repository's own docs: their rows are not run here.
const SOURCE_REPO_FILES = new Set(['heavy-docs.test.mjs', 'okf-pipeline.test.mjs']);
for (const row of specRows('hooks-tests-red-development', 'AC-1')) {
  const file = row.file.replaceAll('`', '');
  if (SOURCE_REPO_FILES.has(file)) continue;
  const fo = row.FULL_OUTPUT.replaceAll('`', '');
  test(`AC-1.${row.ex}: ${file} with FULL_OUTPUT=${fo} passes`, { timeout: 300_000 }, async (t) => {
    const { code, out } = await runChild(file, fo);
    const n = { tests: count(out, 'tests'), fail: count(out, 'fail'), cancelled: count(out, 'cancelled'), skipped: count(out, 'skipped') };
    const tail = out.trim().split('\n').slice(-15).join('\n');
    // Raw child output stays out of the assertion message (red-check classifies by it); it goes to diagnostics.
    t.diagnostic(`child tail:\n${tail}`);
    const mask = (s) => s.replace(/Test suite failed to run|Cannot find (module|package)|ERR_MODULE_NOT_FOUND|SyntaxError|ReferenceError|TypeError|error TS\d+/gi, '[masked]');
    const failed = [...out.matchAll(/^\s*not ok \d+ - (.+?)(?:\s+#.*)?$/gm)].map((m) => mask(m[1]));
    const msg = `${file} FULL_OUTPUT=${fo} exit=${code} ${JSON.stringify(n)} failing: ${JSON.stringify(failed)}`;
    assert.notEqual(n.tests, null, `no TAP summary: ${msg}`);
    assert.ok(n.tests > 0, msg);
    assert.equal(n.fail, Number(row['expected: failures']), msg);
    assert.equal(n.cancelled, 0, msg);
    assert.equal(n.skipped, 0, msg);
    assert.equal(code, 0, msg);
  });
}

// hooks-tests-vermelhos AC-3 and R-1: every child `node --test` whose output is read as TAP asks for the tap reporter.
const HOOKS_DIR = join(ROOT, '.claude', 'hooks');
const textOf = (file) => readFileSync(join(HOOKS_DIR, file), 'utf8');
for (const row of specRows('hooks-tests-vermelhos', 'AC-3')) {
  const file = row.file.match(/`([^`]+\.mjs)`/)[1];
  test(`hooks-tests-vermelhos AC-3.${row.ex}: ${file} child args carry the tap reporter`, () => {
    const text = textOf(file);
    assert.ok(row['expected: child arguments'].includes('--test-reporter=tap'), 'the row asks for the tap reporter');
    assert.ok(row['expected: result'].length > 0, 'the row states a result');
    assert.ok(text.includes('--test-reporter=tap'), `${file} passes the tap reporter to its node --test child`);
    if (row.ex === 'a') {
      assert.match(text, /spawn\(process\.execPath, \[[^\]]*'--test-reporter=tap'/, 'runChild spawn args');
    }
    if (row.ex === 'b') {
      assert.match(text, /spawnSync\(process\.execPath, \[[^\]]*'--test-reporter=tap'[^\]]*pl-docs\.test\.mjs/, 'pl-docs child args');
      assert.match(text, /failing: \$\{failing\.join/, 'the failure message lists the not ok lines');
    }
  });
}

test('hooks-tests-vermelhos R-1: every hooks test file that spawns node --test and reads TAP passes --test-reporter=tap', () => {
  const offenders = readdirSync(HOOKS_DIR)
    .filter((f) => f.endsWith('.test.mjs'))
    .filter((f) => {
      const text = textOf(f);
      return text.includes("'--test'") &&/# (tests|pass|fail|cancelled|skipped)|not ok/.test(text) && !text.includes('--test-reporter=tap');
    });
  assert.deepEqual(offenders, []);
});

// hooks-tests-vermelhos AC-5: the gate runs the hook suite as `node --test <files>` with env
// nodeTestEnv(process.env) (gate-mechanic.mjs), so the tap reporter comes from NODE_OPTIONS and every
// nested `node --test` inherits it. Each file whose nested child names `--test-reporter=tap` runs here
// the same way and must end with exit 0 and `# fail 0`. This file runs itself with its own AC-5 tests
// skipped, so the check does not recurse, and only AC-1.e and AC-1.k (the same child file, with and
// without FULL_OUTPUT) plus AC-3 and R-1: enough to prove runChild under the gate env without
// re-running every AC-1 row against the kill timer.
const AC5 = 'hooks-tests-vermelhos AC-5';
const lastCount = (out, name) => {
  const all = [...out.matchAll(new RegExp(`^# ${name} (\\d+)$`, 'gm'))];
  return all.length ? Number(all.at(-1)[1]) : null;
};
function runUnderGateEnv(file, env) {
  const args = ['--test'];
  if (file === 'hooks-suite-env.test.mjs') {
    args.push(`--test-skip-pattern=${AC5}`, '--test-name-pattern=^AC-1\\.[ek]: ', '--test-name-pattern=^hooks-tests-vermelhos (AC-3|R-1)');
  }
  if (file === 'test-output.test.mjs') args.push('--test-name-pattern=^AC-2\\.d: ');
  args.push(`.claude/hooks/${file}`);
  return new Promise((done) => {
    const p = spawn(process.execPath, args, { cwd: ROOT, env });
    let out = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { out += d; });
    const timer = setTimeout(() => p.kill('SIGKILL'), 580_000);
    p.on('close', (code) => { clearTimeout(timer); done({ code, out }); });
  });
}
for (const file of ['hooks-suite-env.test.mjs', 'test-output.test.mjs']) {
  test(`${AC5}: ${file} passes under the gate env`, { timeout: 600_000 }, async (t) => {
    const { nodeTestEnv } = await import('./gate-mechanic.mjs');
    const env = nodeTestEnv(process.env);
    delete env.FULL_OUTPUT;
    delete env.TEST_TAG;
    delete env.NODE_TEST_CONTEXT; // otherwise the child node:test run() thinks it is nested and runs nothing
    assert.match(env.NODE_OPTIONS, /(?:^|\s)--test-reporter=tap(?:\s|$)/, 'the gate env carries the tap reporter');
    const { code, out } = await runUnderGateEnv(file, env);
    t.diagnostic(`child tail:\n${out.trim().split('\n').slice(-15).join('\n')}`);
    const mask = (s) => s.replace(/Test suite failed to run|Cannot find (module|package)|ERR_MODULE_NOT_FOUND|ERR_INVALID_ARG_VALUE|SyntaxError|ReferenceError|TypeError|error TS\d+/gi, '[masked]');
    const failed = [...out.matchAll(/^not ok \d+ - (.+?)(?:\s+#.*)?$/gm)].map((m) => mask(m[1]));
    const n = { tests: lastCount(out, 'tests'), fail: lastCount(out, 'fail') };
    const msg = `${file} under the gate env exit=${code} ${JSON.stringify(n)} failing: ${JSON.stringify(failed)}`;
    assert.notEqual(n.tests, null, `no TAP summary: ${msg}`);
    assert.ok(n.tests > 0, msg);
    assert.equal(n.fail, 0, msg);
    assert.equal(code, 0, msg);
  });
}
