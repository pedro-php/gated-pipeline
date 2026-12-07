// GATED_ENGINE on the Stryker child (plugin-root.mjs › ENGINE_ENV): a
// project's stryker.config.mjs loads stryker-gate-options.mjs from the engine
// directory the variable names, so gate-mutate hands it to every Stryker run,
// whatever the environment it was started from.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/engine-env.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { HOOK_MODULES, walkToValidation, openRound } from './test-kit.mjs';

const HOOKS = dirname(fileURLToPath(import.meta.url));
const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

const FAKE = `import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
appendFileSync(process.env.FAKE_LOG, JSON.stringify({ cwd: process.cwd(), engine: process.env.GATED_ENGINE ?? null }) + '\\n');
const reports = JSON.parse(process.env.FAKE_REPORTS || '{}');
const pkg = process.cwd().split('/').pop();
if (reports[pkg]) {
  mkdirSync('reports/mutation', { recursive: true });
  writeFileSync('reports/mutation/mutation.json', JSON.stringify(reports[pkg]));
}
`;

const put = (root, rel, text) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
};
const git = (root, ...args) => {
  const r = spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], { cwd: root, encoding: 'utf8' });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
};

const mutants = [1, 2, 3].map((line) => ({ id: `s${line}`, mutatorName: 'Fixture', replacement: 'x', status: 'Survived', location: { start: { line, column: 1 }, end: { line, column: 2 } } }));

test('gate-mutate gives every Stryker run GATED_ENGINE = its own engine directory, over any inherited value', () => {
  const root = mkdtempSync(join(tmpdir(), 'wt-engine-env-'));
  temps.push(root);
  for (const f of HOOK_MODULES) {
    mkdirSync(join(root, '.claude', 'hooks'), { recursive: true });
    copyFileSync(join(HOOKS, f), join(root, '.claude', 'hooks', f));
  }
  put(root, '.gitignore', '.claude/state/\nreports/\n.stryker-tmp/\nfake-stryker.mjs\nfake.log\n');
  put(root, 'server/src/a.ts', 'export const a = 1; // accountId\n');
  // The test that guards a.ts: without one the lines are NoTest and Stryker never runs.
  put(root, 'server/src/a.spec.ts', "import { a } from './a';\nit('a', () => expect(a).toBeTruthy());\n");
  put(root, 'fake-stryker.mjs', FAKE);
  git(root, 'init', '-q', '-b', 'development');
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'base');
  git(root, 'checkout', '-qb', 'fix/x');
  // The change the round mutates.
  put(root, 'server/src/a.ts', 'export const a = 2; // accountId\nexport const b = a > 1; // accountId\n');
  git(root, 'commit', '-qam', 'change');
  const env = {
    ...process.env,
    CLAUDE_CODE_SESSION_ID: 's-1',
    CLAUDE_CODE_CHILD_SESSION: '',
    GATE_STRYKER_CMD: join(root, 'fake-stryker.mjs'),
    FAKE_LOG: join(root, 'fake.log'),
    FAKE_REPORTS: JSON.stringify({ server: { files: { 'src/a.ts': { mutants } } } }),
    // A stale value from the caller's environment never reaches Stryker.
    GATED_ENGINE: '/stale/engine',
  };
  const wf = (args) => spawnSync('node', [join(root, '.claude', 'hooks', 'wf.mjs'), ...args], { cwd: root, encoding: 'utf8', env });
  const started = JSON.parse(wf(['start', 'x', 'fix', 'auto']).stdout);
  walkToValidation(root, wf, started.artifacts.doc);
  const round = openRound(wf);
  assert.equal(round.status, 0, `round 1: ${round.stderr}`);
  assert.ok(existsSync(join(root, 'fake.log')), `the round premutate ran Stryker: ${round.stdout} ${round.stderr} ${JSON.stringify(JSON.parse(wf(['get']).stdout).gate)}`);
  const calls = readFileSync(join(root, 'fake.log'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.ok(calls.length > 0);
  for (const c of calls) assert.equal(c.engine, join(root, '.claude', 'hooks'), JSON.stringify(c));
});
