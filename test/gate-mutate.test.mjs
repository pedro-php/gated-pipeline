// Fix: gate-rodadas-convergencia — gate-mutate turns "revert the fix, see RED"
// into Stryker runs over the lines each gate round's fixes changed.
// Run: node --test .claude/hooks/gate-mutate.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, copyFileSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { HOOK_MODULES, walkToValidation, openRound } from './test-kit.mjs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HOOKS = dirname(fileURLToPath(import.meta.url));
const REPO = join(HOOKS, '..', '..');
const lib = () => import(join(HOOKS, 'gate-mutate.mjs'));

function git(root, ...args) {
  const r = spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], {
    cwd: root,
    encoding: 'utf8',
  });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout;
}

function put(root, rel, text) {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
}

// A stand-in for the Stryker binary: logs how it was called, writes whatever
// report the test hands it, exits with the code the test asks for.
const FAKE = `import { appendFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
appendFileSync(
  process.env.FAKE_LOG,
  JSON.stringify({
    cwd: process.cwd(),
    args: process.argv.slice(2),
    tests: process.env.GATE_MUTATE_TESTS,
    backup: existsSync('.stryker-tmp/gate-backup.json'),
  }) + '\\n'
);
const reports = JSON.parse(process.env.FAKE_REPORTS || '{}');
const pkg = process.cwd().split('/').pop();
if (process.env.FAKE_MUTATE) writeFileSync(process.env.FAKE_MUTATE, 'export const a = -1; // mutant\\n');
if (process.env.FAKE_SETUP) writeFileSync('stryker-setup-7.js', '// vitest runner leftover\\n');
if (reports[pkg]) {
  mkdirSync('reports/mutation', { recursive: true });
  writeFileSync('reports/mutation/mutation.json', JSON.stringify(reports[pkg]));
}
process.exit(Number(process.env.FAKE_EXIT || 0));
`;

function makeRepo() {
  const root = mkdtempSync(join(tmpdir(), 'wt-gmut-'));
  mkdirSync(join(root, '.claude', 'hooks'), { recursive: true });
  // pipeline-pl-1-33: wf imports its sibling check modules, so copy them all.
  for (const f of HOOK_MODULES) {
    copyFileSync(join(HOOKS, f), join(root, '.claude', 'hooks', f));
  }
  put(root, '.gitignore', '.claude/state/\nreports/\n.stryker-tmp/\nfake-stryker.mjs\nfake.log\n');
  // pipeline-exemplos-autonomia AC-41: a survivor only fails the gate in a file
  // with a risk axis, so every fixture source carries one on line 1 — `contaId`
  // (perms, server) and `setInterval(` (concurrency, any package).
  put(root, 'server/src/a.ts', 'export const a = 1; // contaId\n');
  put(root, 'frontend/src/b.tsx', 'export const b = 1; // setInterval(\n');
  put(root, 'fake-stryker.mjs', FAKE);
  // gate-convergencia-v2: the round-0 premutate diffs from the fork point with
  // `development`. The repo stays on development so a test can land more base
  // commits; `onBranch` starts the item's branch.
  git(root, 'init', '-q', '-b', 'development');
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'base');
  return root;
}

const onBranch = (root) => git(root, 'checkout', '-qb', 'fix/x');

// gate-convergencia-v2 AC-4: a round opens on a premutate of its tree. The
// fixture premutate sees a survivor on lines 1–5 of each source, so the round
// opens with `--survivors` and — the premutate being unclean — the round's own
// run still calls Stryker (AC-5 reuse off).
const fixtureMutants = (tag) =>
  [1, 2, 3, 4, 5].map((line) => ({
    id: `${tag}${line}`,
    mutatorName: 'Fixture',
    replacement: 'x',
    status: 'Survived',
    location: { start: { line, column: 1 }, end: { line, column: 2 } },
  }));
const FIXTURE_SURVIVORS = JSON.stringify({
  server: { files: { 'src/a.ts': { mutants: fixtureMutants('s') } } },
  frontend: { files: { 'src/b.tsx': { mutants: fixtureMutants('f') } } },
});

function run(root, args, env = {}) {
  const r = spawnSync('node', [join(root, '.claude', 'hooks', 'gate-mutate.mjs'), ...args], {
    cwd: root,
    encoding: 'utf8',
    env: {
      ...process.env,
      CLAUDE_CODE_SESSION_ID: 's-1',
      CLAUDE_CODE_CHILD_SESSION: '',
      GATE_STRYKER_CMD: join(root, 'fake-stryker.mjs'),
      FAKE_LOG: join(root, 'fake.log'),
      ...env,
    },
  });
  let json = null;
  try {
    json = JSON.parse(r.stdout);
  } catch {
    /* non-JSON output */
  }
  return { json, status: r.status, stdout: r.stdout, stderr: r.stderr };
}

// gate-convergencia-v2: `round premutate` runs gate-mutate through wf, so wf
// carries the fake Stryker and the fixture report too.
function wf(root, args) {
  return spawnSync('node', [join(root, '.claude', 'hooks', 'wf.mjs'), ...args], {
    cwd: root,
    encoding: 'utf8',
    env: {
      ...process.env,
      CLAUDE_CODE_SESSION_ID: 's-1',
      CLAUDE_CODE_CHILD_SESSION: '',
      GATE_STRYKER_CMD: join(root, 'fake-stryker.mjs'),
      FAKE_LOG: join(root, 'fake.log'),
      FAKE_REPORTS: FIXTURE_SURVIVORS,
    },
  });
}

// Round 1 photographs the base, then `change` edits the tree, round 2 photographs it.
// Each round opens on a premutate (gate-convergencia-v2); the fixture's own
// Stryker calls are cleared, so `calls()` sees only the test's run.
function toRound2(root, change) {
  onBranch(root);
  // pipeline-pl-1-33: a complete spec, red check and spec mutants waived.
  const started = JSON.parse(wf(root, ['start', 'x', 'fix', 'auto']).stdout);
  walkToValidation(root, (args) => wf(root, args), started.artifacts.doc);
  assert.equal(openRound((args) => wf(root, args)).status, 0, 'round 1');
  change();
  const r2 = openRound((args) => wf(root, args));
  assert.equal(r2.status, 0, `round 2: ${r2.stderr}`);
  rmSync(join(root, 'fake.log'), { force: true });
  return JSON.parse(wf(root, ['get']).stdout).artifacts.doc;
}

const premutateResult = (root) => JSON.parse(wf(root, ['get']).stdout).gate?.premutate?.result;

// gate-mutate-reuse-speedup AC-7/AC-10: the round run reuses (or carries from)
// the premutate when each package's `mutation.json` is still the one its mark
// names. Tests about what Stryker does on a round run drop those reports, so
// every package resets (`report-mismatch`) and Stryker really runs its window.
const forgetPremutateReports = (root) => {
  for (const pkg of ['server', 'frontend']) {
    rmSync(join(root, pkg, 'reports', 'mutation', 'mutation.json'), { force: true });
  }
};

const calls = (root) =>
  existsSync(join(root, 'fake.log'))
    ? readFileSync(join(root, 'fake.log'), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
    : [];

test('gate-rodadas AC-9: the plan mutates only src lines, per package, in Stryker range syntax', async () => {
  const { planMutation } = await lib();
  const plan = planMutation([
    { path: 'server/src/a.ts', class: 'src', status: 'modified', ranges: [[3, 3], [10, 12]] },
    { path: 'server/src/a.spec.ts', class: 'test', status: 'modified', ranges: [[1, 2]] },
    { path: 'frontend/src/b.tsx', class: 'src', status: 'added', ranges: [[1, 5]] },
    { path: '.claude/hooks/x.mjs', class: 'other', status: 'modified', ranges: [[4, 4]] },
    { path: 'docs/fixes/d.md', class: 'docs', status: 'modified', ranges: [[1, 1]] },
    { path: 'server/src/gone.ts', class: 'src', status: 'deleted', ranges: [] },
    { path: 'socket/src/c.ts', class: 'src', status: 'modified', ranges: [] },
    // Stryker has nothing to mutate in these, and would fail on them.
    { path: 'frontend/src/styles.css', class: 'src', status: 'modified', ranges: [[2, 2]] },
    { path: 'server/src/types.d.ts', class: 'src', status: 'modified', ranges: [[1, 1]] },
  ]);
  assert.deepEqual(plan.packages, {
    server: ['src/a.ts:3-3', 'src/a.ts:10-12'],
    frontend: ['src/b.tsx:1-5'],
  });
  // Gate round 1 (conformance + adversarial): nothing a fix touched may vanish
  // silently — whatever Stryker cannot mutate needs the manual proof, by name.
  assert.deepEqual(plan.notMutated, [
    { path: '.claude/hooks/x.mjs', reason: 'outside-packages' },
    { path: 'server/src/gone.ts', reason: 'deleted' },
    { path: 'socket/src/c.ts', reason: 'deletion-only' },
    { path: 'frontend/src/styles.css', reason: 'non-code' },
    { path: 'server/src/types.d.ts', reason: 'non-code' },
  ]);
});

test('gate-rodadas AC-9: a test changed without its source is listed for the manual proof', async () => {
  const { planMutation } = await lib();
  const plan = planMutation([
    { path: 'server/src/a.ts', class: 'src', status: 'modified', ranges: [[1, 1]] },
    { path: 'server/src/a.spec.ts', class: 'test', status: 'modified', ranges: [[3, 3]] },
    { path: 'server/src/b.spec.ts', class: 'test', status: 'modified', ranges: [[3, 3]] },
    { path: 'docs/fixes/d.md', class: 'docs', status: 'modified', ranges: [[1, 1]] },
  ]);
  assert.deepEqual(plan.packages, { server: ['src/a.ts:1-1'] });
  // a.spec.ts guards a mutated a.ts: the mutation run is its proof.
  assert.deepEqual(plan.notMutated, [{ path: 'server/src/b.spec.ts', reason: 'test-only' }]);
});

test('gate-rodadas AC-9: a deletion-only fix is not "nothing to mutate"', () => {
  const root = makeRepo();
  put(root, 'server/src/a.ts', 'export const a = 1; // contaId\nif (x) throw new Error();\n');
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'guard');
  toRound2(root, () => put(root, 'server/src/a.ts', 'export const a = 1; // contaId\n'));
  // gate-convergencia-v2: the fix window's premutate (the same planner, on
  // the same tree) is what the fixer read; it is clean, so the round reuses it.
  const pre = premutateResult(root);
  assert.match(pre?.note ?? '', /manual proof/);
  assert.deepEqual(pre?.notMutated, [{ path: 'server/src/a.ts', reason: 'deletion-only' }]);
  const res = run(root, []);
  assert.equal(res.status, 0, res.stderr);
  assert.doesNotMatch(res.stdout, /nothing to mutate/);
  assert.deepEqual(res.json?.notMutated, [{ path: 'server/src/a.ts', reason: 'deletion-only' }]);
  assert.deepEqual(calls(root), []);
  rmSync(root, { recursive: true, force: true });
});

// gate-convergencia-v2 AC-1: an empty window is `packages: {}` with exit 0; the
// round then reuses that clean premutate (AC-5) — Stryker never runs.
test('gate-rodadas AC-9: nothing to mutate never invokes Stryker', () => {
  const root = makeRepo();
  toRound2(root, () => put(root, 'docs/only.md', 'text\n'));
  assert.deepEqual(premutateResult(root)?.packages, {});
  const res = run(root, []);
  assert.equal(res.status, 0, res.stderr);
  assert.deepEqual(calls(root), []);
  rmSync(root, { recursive: true, force: true });
});

test('gate-rodadas AC-9: --dry-run prints the plan and does not run', () => {
  const root = makeRepo();
  toRound2(root, () => put(root, 'server/src/a.ts', 'export const a = 1; // contaId\nexport const z = 2;\n'));
  const res = run(root, ['--dry-run']);
  assert.equal(res.status, 0, res.stderr);
  assert.deepEqual(res.json.packages, { server: ['src/a.ts:2-2'] });
  assert.deepEqual(calls(root), []);
  rmSync(root, { recursive: true, force: true });
});

const mutant = (line, status, extra = {}) => ({
  id: `${line}-${status}`,
  mutatorName: 'ConditionalExpression',
  replacement: 'true',
  status,
  location: { start: { line, column: 1 }, end: { line, column: 5 } },
  ...extra,
});

// heavy-step-queue AC-30: RuntimeError (worker killed by memory) is never killed.
test('gate-rodadas AC-10: Survived, NoCoverage, Ignored and RuntimeError survive; the rest are killed', async () => {
  const { survivors } = await lib();
  const report = {
    files: {
      'src/a.ts': {
        mutants: [
          mutant(3, 'Killed'),
          mutant(10, 'Survived'),
          mutant(11, 'NoCoverage'),
          mutant(12, 'Timeout'),
          mutant(13, 'CompileError'),
          mutant(14, 'RuntimeError'),
          mutant(15, 'Ignored'),
        ],
      },
    },
  };
  const got = survivors(report, 'server').map((s) => `${s.path}:${s.line}:${s.status}`);
  assert.deepEqual(got, [
    'server/src/a.ts:10:Survived',
    'server/src/a.ts:11:NoCoverage',
    'server/src/a.ts:14:RuntimeError',
    'server/src/a.ts:15:Ignored',
  ]);
});

test('gate-rodadas AC-10: a survivor fails the gate until the doc marks it equivalent', () => {
  const root = makeRepo();
  const doc = toRound2(root, () => {
    put(root, 'server/src/a.ts', 'export const a = 1; // contaId\nexport const z = 2;\n');
    put(root, 'server/src/a.spec.ts', "it('z', () => {});\n");
    put(root, 'frontend/src/b.tsx', 'export const b = 1; // setInterval(\nexport const y = 2;\n');
    put(root, 'frontend/src/b.test.tsx', "it('y', () => {});\n");
  });
  const reports = JSON.stringify({
    server: { files: { 'src/a.ts': { mutants: [mutant(2, 'Survived'), mutant(2, 'Killed')] } } },
    frontend: { files: { 'src/b.tsx': { mutants: [mutant(2, 'Killed')] } } },
  });
  forgetPremutateReports(root);

  const fail = run(root, [], { FAKE_REPORTS: reports });
  assert.equal(fail.status, 1, fail.stdout + fail.stderr);
  assert.deepEqual(
    fail.json.unjustified.map((s) => `${s.path}:${s.line}`),
    ['server/src/a.ts:2']
  );
  const invoked = calls(root);
  assert.deepEqual(invoked.map((c) => c.cwd.split('/').pop()).sort(), ['frontend', 'server']);
  const server = invoked.find((c) => c.cwd.endsWith('/server'));
  assert.deepEqual(server.args, ['run', '--mutate', 'src/a.ts:2-2']);

  put(root, doc, '## Mutantes equivalentes\n- `server/src/a.ts:2` — `z` nunca é lido; trocar o valor não muda nada observável\n');
  forgetPremutateReports(root);
  const pass = run(root, [], { FAKE_REPORTS: reports });
  assert.equal(pass.status, 0, pass.stdout + pass.stderr);
  assert.equal(pass.json.justified.length, 1);
  rmSync(root, { recursive: true, force: true });
});

test('gate-rodadas AC-10: Stryker failing, or leaving no fresh report, is a mechanical failure', () => {
  const root = makeRepo();
  toRound2(root, () => {
    put(root, 'server/src/a.ts', 'export const a = 2; // contaId\n');
    put(root, 'server/src/a.spec.ts', "it('a', () => {});\n");
  });
  const ok = JSON.stringify({ server: { files: { 'src/a.ts': { mutants: [mutant(1, 'Killed')] } } } });
  forgetPremutateReports(root);
  assert.equal(run(root, [], { FAKE_REPORTS: ok, FAKE_EXIT: '1' }).status, 2);

  // A report left over from an older run must not be read as this run's.
  put(root, 'server/reports/mutation/mutation.json', ok);
  const stale = run(root, [], { FAKE_REPORTS: '{}' });
  assert.equal(stale.status, 2, 'a stale report is not evidence');
  rmSync(root, { recursive: true, force: true });
});

test('gate-rodadas AC-9: Stryker runs only the guarding tests — fix-diff tests plus siblings of the mutated file', () => {
  const root = makeRepo();
  // An old sibling spec of the mutated file, and an unrelated spec that must not run.
  put(root, 'server/src/a.spec.ts', "it('a', () => {});\n");
  put(root, 'server/src/a.guard.spec.ts', "it('a guard', () => {});\n");
  put(root, 'server/src/far.spec.ts', "it('far', () => {});\n");
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'specs');
  toRound2(root, () => {
    put(root, 'server/src/a.ts', 'export const a = 1; // contaId\nexport const z = 2;\n');
    // The regression test written for the fix lives elsewhere: it is in the fix diff.
    put(root, 'server/src/deep/z.regression.spec.ts', "it('z', () => {});\n");
  });
  const ok = JSON.stringify({ server: { files: { 'src/a.ts': { mutants: [mutant(2, 'Killed')] } } } });
  forgetPremutateReports(root);
  const res = run(root, [], { FAKE_REPORTS: ok });
  assert.equal(res.status, 0, res.stdout + res.stderr);
  const [call] = calls(root);
  assert.deepEqual(JSON.parse(call.tests).sort(), [
    'src/a.guard.spec.ts',
    'src/a.spec.ts',
    'src/deep/z.regression.spec.ts',
  ]);
  assert.deepEqual(res.json.tests.server.sort(), JSON.parse(call.tests).sort());
  rmSync(root, { recursive: true, force: true });
});

test('gate-rodadas AC-9: a package with no guarding test fails without running Stryker', () => {
  const root = makeRepo();
  toRound2(root, () => put(root, 'server/src/a.ts', 'export const a = 1; // contaId\nexport const z = 2;\n'));
  const res = run(root, []);
  assert.equal(res.status, 1, res.stdout + res.stderr);
  assert.deepEqual(calls(root), [], 'no test to kill a mutant: do not spend a Stryker run');
  assert.deepEqual(
    res.json.unjustified.map((s) => `${s.path}:${s.line}:${s.status}`),
    ['server/src/a.ts:2:NoTest']
  );
  rmSync(root, { recursive: true, force: true });
});

test('gate-rodadas AC-10: source Stryker leaves mutated is restored and fails the round', () => {
  const root = makeRepo();
  toRound2(root, () => {
    put(root, 'server/src/a.ts', 'export const a = 2; // contaId\n');
    put(root, 'server/src/a.spec.ts', "it('a', () => {});\n");
  });
  const ok = JSON.stringify({ server: { files: { 'src/a.ts': { mutants: [mutant(1, 'Killed')] } } } });
  // An in-place run that dies mid-mutant leaves the mutant in the real file.
  forgetPremutateReports(root);
  const res = run(root, [], { FAKE_REPORTS: ok, FAKE_MUTATE: 'src/a.ts' });
  assert.equal(res.status, 2, res.stdout);
  assert.match(JSON.stringify(res.json.errors), /restored/);
  assert.equal(readFileSync(join(root, 'server/src/a.ts'), 'utf8'), 'export const a = 2; // contaId\n');
  rmSync(root, { recursive: true, force: true });
});

// --- fix gate-adiados -------------------------------------------------------

test('gate-adiados AC-1: a test is guarded only by the source its name starts with', async () => {
  const { planMutation } = await lib();
  const nest = planMutation([
    { path: 'server/src/conversa/conversa.service.ts', class: 'src', status: 'modified', ranges: [[10, 10]] },
    { path: 'server/src/conversa/conversa.controller.spec.ts', class: 'test', status: 'modified', ranges: [[5, 5]] },
    { path: 'server/src/conversa/conversa.service.spec.ts', class: 'test', status: 'modified', ranges: [[5, 5]] },
  ]);
  // The controller spec guards conversa.controller.ts, which was not mutated.
  assert.deepEqual(nest.notMutated, [{ path: 'server/src/conversa/conversa.controller.spec.ts', reason: 'test-only' }]);
  const dotted = planMutation([
    { path: 'server/src/a.b.ts', class: 'src', status: 'modified', ranges: [[1, 1]] },
    { path: 'server/src/a.spec.ts', class: 'test', status: 'modified', ranges: [[1, 1]] },
  ]);
  assert.deepEqual(dotted.notMutated, [{ path: 'server/src/a.spec.ts', reason: 'test-only' }]);
});

test('gate-adiados AC-6: a non-source file inside a package is listed as not-source', async () => {
  const { planMutation } = await lib();
  const plan = planMutation([{ path: 'server/package.json', class: 'other', status: 'modified', ranges: [[1, 1]] }]);
  assert.deepEqual(plan.notMutated, [{ path: 'server/package.json', reason: 'not-source' }]);
});

test('gate-adiados AC-5: a justified survivor carries its doc line and whether it is new this round', () => {
  const line = '- `server/src/a.ts:2` — `z` nunca é lido; trocar o valor não muda nada observável';
  const reports = JSON.stringify({ server: { files: { 'src/a.ts': { mutants: [mutant(2, 'Survived')] } } } });
  for (const early of [true, false]) {
    const root = makeRepo();
    onBranch(root);
    // pipeline-pl-1-33: a complete spec, red check and spec mutants waived.
    const started = JSON.parse(wf(root, ['start', 'x', 'fix', 'auto']).stdout);
    walkToValidation(root, (args) => wf(root, args), started.artifacts.doc);
    const doc = JSON.parse(wf(root, ['get']).stdout).artifacts.doc;
    // early: the justification was already in the doc at the round-1 photograph.
    if (early) put(root, doc, `## Mutantes equivalentes\n${line}\n`);
    // gate-convergencia-v2: each round opens on a premutate of its tree.
    assert.equal(openRound((args) => wf(root, args)).status, 0, 'round 1');
    put(root, 'server/src/a.ts', 'export const a = 1; // contaId\nexport const z = 2;\n');
    put(root, 'server/src/a.spec.ts', "it('z', () => {});\n");
    assert.equal(openRound((args) => wf(root, args)).status, 0, 'round 2');
    if (!early) put(root, doc, `## Mutantes equivalentes\n${line}\n`);
    forgetPremutateReports(root);
    const res = run(root, [], { FAKE_REPORTS: reports });
    assert.equal(res.status, 0, res.stdout + res.stderr);
    assert.equal(res.json.justified[0].justification, line);
    assert.equal(res.json.justified[0].newThisRound, !early, `early=${early}`);
    rmSync(root, { recursive: true, force: true });
  }
});

test('gate-adiados AC-7: gate-mutate refuses a tree that changed after round start', () => {
  const root = makeRepo();
  toRound2(root, () => {
    put(root, 'server/src/a.ts', 'export const a = 2; // contaId\n');
    put(root, 'server/src/a.spec.ts', "it('a', () => {});\n");
  });
  put(root, 'server/src/a.ts', 'export const a = 3;\n');
  const res = run(root, []);
  assert.equal(res.status, 2, res.stdout);
  assert.match(res.stdout + res.stderr, /changed after round start/);
  assert.deepEqual(calls(root), []);
  rmSync(root, { recursive: true, force: true });
});

test('gate-adiados AC-9: the in-place backup exists while Stryker runs and is gone after', () => {
  const root = makeRepo();
  toRound2(root, () => {
    put(root, 'server/src/a.ts', 'export const a = 2; // contaId\n');
    put(root, 'server/src/a.spec.ts', "it('a', () => {});\n");
  });
  const ok = JSON.stringify({ server: { files: { 'src/a.ts': { mutants: [mutant(1, 'Killed')] } } } });
  forgetPremutateReports(root);
  const res = run(root, [], { FAKE_REPORTS: ok });
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.equal(calls(root)[0].backup, true, 'backup must be on disk before Stryker starts');
  assert.ok(!existsSync(join(root, 'server/.stryker-tmp/gate-backup.json')));
  rmSync(root, { recursive: true, force: true });
});

test('gate-adiados AC-9: a backup left by a dead run is restored first, and the round fails', () => {
  const root = makeRepo();
  toRound2(root, () => {
    put(root, 'server/src/a.ts', 'export const a = 2; // contaId\n');
    put(root, 'server/src/a.spec.ts', "it('a', () => {});\n");
  });
  // A killed in-place run: the backup is on disk and the source still holds the mutant.
  put(root, 'server/.stryker-tmp/gate-backup.json', JSON.stringify({ 'src/a.ts': 'export const a = 2; // contaId\n' }));
  put(root, 'server/src/a.ts', 'export const a = stryMutAct_9fa48("1") ? 0 : 2;\n');
  const res = run(root, []);
  assert.equal(res.status, 2, res.stdout);
  assert.match(res.stdout + res.stderr, /previous gate-mutate run died/);
  assert.equal(readFileSync(join(root, 'server/src/a.ts'), 'utf8'), 'export const a = 2; // contaId\n');
  assert.ok(!existsSync(join(root, 'server/.stryker-tmp/gate-backup.json')));
  assert.deepEqual(calls(root), []);
  rmSync(root, { recursive: true, force: true });
});

// Gate round 1 (adversarial, survived refute): a stale backup overwrote the
// fixer's later edit of the same file, and --dry-run wrote to disk.
test('gate-adiados AC-9: a stale backup never overwrites a clean file the fixer edited', () => {
  const root = makeRepo();
  toRound2(root, () => {
    put(root, 'server/src/a.ts', 'export const a = 2; // contaId\n');
    put(root, 'server/src/a.spec.ts', "it('a', () => {});\n");
  });
  // Left by a run that died; Stryker had already put its mutant back, and
  // the file now holds the round-2 fix.
  put(root, 'server/.stryker-tmp/gate-backup.json', JSON.stringify({ 'src/a.ts': 'export const a = 1; // older\n' }));
  const ok = JSON.stringify({ server: { files: { 'src/a.ts': { mutants: [mutant(1, 'Killed')] } } } });
  forgetPremutateReports(root);
  const res = run(root, [], { FAKE_REPORTS: ok });
  assert.equal(readFileSync(join(root, 'server/src/a.ts'), 'utf8'), 'export const a = 2; // contaId\n', 'the fix must survive');
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.match(JSON.stringify(res.json), /stale backup/);
  assert.ok(!existsSync(join(root, 'server/.stryker-tmp/gate-backup.json')));
  rmSync(root, { recursive: true, force: true });
});

test('gate-adiados AC-9: --dry-run never writes, even with a dead-run backup on disk', () => {
  const root = makeRepo();
  toRound2(root, () => {
    put(root, 'server/src/a.ts', 'export const a = 2; // contaId\n');
    put(root, 'server/src/a.spec.ts', "it('a', () => {});\n");
  });
  const mutated = 'export const a = stryMutAct_9fa48("1") ? 0 : 2;\n';
  put(root, 'server/.stryker-tmp/gate-backup.json', JSON.stringify({ 'src/a.ts': 'export const a = 2; // contaId\n' }));
  put(root, 'server/src/a.ts', mutated);
  run(root, ['--dry-run']);
  assert.equal(readFileSync(join(root, 'server/src/a.ts'), 'utf8'), mutated);
  assert.ok(existsSync(join(root, 'server/.stryker-tmp/gate-backup.json')));
  assert.deepEqual(calls(root), []);
  rmSync(root, { recursive: true, force: true });
});

// gate-convergencia-v2 AC-4: an instrumented target now stops the round from
// opening (its premutate exits 2), so the refusal is pinned on the fixer's
// `--pending` run of the fix window — and on the round that cannot open.
test('gate-adiados AC-9: a target still holding Stryker instrumentation is refused', () => {
  const root = makeRepo();
  onBranch(root);
  const started = JSON.parse(wf(root, ['start', 'x', 'fix', 'auto']).stdout);
  walkToValidation(root, (args) => wf(root, args), started.artifacts.doc);
  assert.equal(openRound((args) => wf(root, args)).status, 0, 'round 1');
  put(root, 'server/src/a.ts', 'export const a = stryMutAct_9fa48("1") ? 0 : 2;\n');
  put(root, 'server/src/a.spec.ts', "it('a', () => {});\n");
  rmSync(join(root, 'fake.log'), { force: true });
  const res = run(root, ['--pending']);
  assert.equal(res.status, 2, res.stdout);
  assert.match(res.stdout + res.stderr, /stryMutAct_/);
  assert.deepEqual(calls(root), []);
  assert.equal(wf(root, ['round', 'premutate']).status, 2);
  const r2 = wf(root, ['round', 'start', '--survivors', 'fixture']);
  assert.notEqual(r2.status, 0, 'a round never opens on an instrumented target');
  assert.deepEqual(calls(root), []);
  rmSync(root, { recursive: true, force: true });
});

// Gate round 2 (dogfood): in-place vitest runs left stryker-setup-<n>.js in
// frontend/, and the next round's photograph carried them as new files.
test('gate-rodadas AC-10: runner leftovers are removed after every Stryker run', () => {
  const root = makeRepo();
  toRound2(root, () => {
    put(root, 'frontend/src/b.tsx', 'export const b = 2; // setInterval(\n');
    put(root, 'frontend/src/b.test.tsx', "it('b', () => {});\n");
  });
  const ok = JSON.stringify({ frontend: { files: { 'src/b.tsx': { mutants: [mutant(1, 'Killed')] } } } });
  forgetPremutateReports(root);
  const res = run(root, [], { FAKE_REPORTS: ok, FAKE_SETUP: '1' });
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.ok(!existsSync(join(root, 'frontend/stryker-setup-7.js')), 'leftover must be gone');
  rmSync(root, { recursive: true, force: true });
});

test('gate-rodadas AC-11: Stryker is pinned in every package with the right runner and config', async () => {
  const runners = { server: 'jest-runner', socket: 'jest-runner', frontend: 'vitest-runner' };
  for (const [pkg, runner] of Object.entries(runners)) {
    const dev = JSON.parse(readFileSync(join(REPO, pkg, 'package.json'), 'utf8')).devDependencies;
    // gate-mutate-reuse-speedup AC-1 replaces gate-rodadas AC-11's pin.
    assert.equal(dev['@stryker-mutator/core'], '10.1.1', pkg);
    assert.equal(dev[`@stryker-mutator/${runner}`], '10.1.1', pkg);

    const file = join(REPO, pkg, 'stryker.config.mjs');
    assert.ok(existsSync(file), `${pkg}/stryker.config.mjs`);
    const config = (await import(pathToFileURL(file).href)).default;
    // hotfix stryker-jest-teste-por-arquivo: `gate-jest` wraps the stock jest runner; the stock package pin above is still what it loads.
    assert.equal(config.testRunner, runner === 'jest-runner' ? 'gate-jest' : 'vitest', pkg);
    assert.ok(config.reporters.includes('json'), pkg);
    // gate-mutate reads exactly this path.
    assert.equal(config.jsonReporter.fileName, 'reports/mutation/mutation.json', pkg);
    if (pkg === 'socket') assert.ok(config.testRunnerNodeArgs.includes('--experimental-vm-modules'));
    // Gate round 1 (contract, reproduced with real Stryker): all three packages
    // read the repo-root shared/ catalogs by relative path (socket perm-bits.ts,
    // frontend perms/catalog.ts, server verticais), which a sandbox copy under
    // .stryker-tmp/ cannot resolve — the initial run dies and burns a round.
    assert.equal(config.inPlace, true, `${pkg} must mutate in place`);
  }
  // Ask git, not the text: `reports/mutation/` reads right but is anchored to
  // the repo root and never matched the reports inside the packages.
  for (const pkg of Object.keys(runners)) {
    for (const rel of [
      `${pkg}/reports/mutation/mutation.json`,
      `${pkg}/.stryker-tmp/sandbox-x/a.ts`,
      `${pkg}/stryker-setup-3.js`,
    ]) {
      const r = spawnSync('git', ['check-ignore', '-q', rel], { cwd: REPO });
      assert.equal(r.status, 0, `${rel} must be gitignored`);
    }
  }
});
