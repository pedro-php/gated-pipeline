// Gate fixtures of the hotfix-preemption tests (fix
// heavy-queue-hotfix-priority-preempt): repos whose Stryker is the fake of
// heavy-preempt-kit.mjs (FAKE_STRYKER_ON_TERM) and whose package scripts are
// loggers, walked to the stage a row needs; and the owners of a heavy slot
// (`wf.mjs round premutate`, `gate-mutate.mjs`, `gate-mechanic.mjs`,
// `heavy-slot.mjs run --`) started in the background on a throwaway queue.
// Not a test file itself.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { mutantAt } from './test-kit.mjs';
import { tmp, sleep } from './heavy-kit.mjs';
import { hookRegistry } from './packages.mjs';
import {
  makeRepoAt,
  toImplementation,
  toValidation,
  wfRun,
  gateEnv,
  spawnNode,
  PREEMPT_FAKE_STRYKER,
  fakeLog,
  readQueueFile,
  requestPreempt,
  waitingRequester,
  until,
  killTree,
  editQueue,
  trackPid,
  HEAVY_LIB,
  within,
} from './heavy-preempt-kit.mjs';

// Every npm script of the fake packages: logs to MECH_LOG and exits with
// MECH_EXITS[step]; the step named by MECH_BLOCK writes MECH_READY and waits.
export const MLOG = [
  "import { appendFileSync, writeFileSync } from 'node:fs';",
  'const step = process.argv[2];',
  "if (process.env.MECH_LOG) appendFileSync(process.env.MECH_LOG, JSON.stringify({ step, t: Date.now(), pid: process.pid }) + '\\n');",
  'if (process.env.MECH_BLOCK === step) {',
  "  writeFileSync(process.env.MECH_READY, String(process.pid));",
  '  setInterval(() => {}, 1000);',
  '} else {',
  "  process.exit(Number(JSON.parse(process.env.MECH_EXITS || '{}')[step] || 0));",
  '}',
  '',
].join('\n');

const pkgJson = (name) =>
  JSON.stringify({
    name,
    version: '1.0.0',
    scripts: {
      'lint:ci': `node ../mlog.mjs ${name}-lint`,
      lint: `node ../mlog.mjs ${name}-lint`,
      build: `node ../mlog.mjs ${name}-build`,
      typecheck: `node ../mlog.mjs ${name}-typecheck`,
      test: `node ../mlog.mjs ${name}-test`,
    },
  });

// The two apps the fixtures build, read from the registry — only packages.mjs
// names the apps (package-docs R-1): the Jest app with a test:db (`*.spec.ts`,
// the default package of every flow) and the first Vitest app (`*.test.tsx`,
// the second package of the two-package rows).
const DECLARED = hookRegistry().filter((e) => e.kind === 'app');
const JEST_APP = DECLARED.find((e) => e.runner === 'jest' && e.dbTests).id;
const VITEST_APP = DECLARED.find((e) => e.runner === 'vitest').id;

// The sources: line 3 carries a risk axis (`setInterval(` → concurrency), so
// a survivor there fails a premutate (exit 1). An unclean premutate alone no
// longer makes the round run Stryker (gate-mutate-reuse-speedup AC-7 reuses
// it): the 'mechanic' flow also rewrites each package's mutation.json after
// `round start`, so the round runs Stryker itself.
const BASE = {
  [JEST_APP]: [`${JEST_APP}/src/a.ts`, 'export const a = 1;\nexport const tick = () => setInterval(() => {}, 1000);\n', `${JEST_APP}/src/a.spec.ts`],
  [VITEST_APP]: [`${VITEST_APP}/src/b.tsx`, 'export const b = 1;\nexport const tick = () => setInterval(() => {}, 1000);\n', `${VITEST_APP}/src/b.test.tsx`],
};
const CHANGED = {
  [JEST_APP]: 'export const a = 1;\nexport const z = 2;\nexport const tick = () => setInterval(() => {}, 1000);\n',
  [VITEST_APP]: 'export const b = 1;\nexport const y = 2;\nexport const tick = () => setInterval(() => {}, 1000);\n',
};
const SRC = { [JEST_APP]: 'src/a.ts', [VITEST_APP]: 'src/b.tsx' };

export const reportsFor = (pkgs, status) =>
  JSON.stringify(Object.fromEntries(pkgs.map((p) => [p, { files: { [SRC[p]]: { mutants: [mutantAt(2, status)] } } }])));

const PLAIN = `${JEST_APP}/src/plain.ts`;
const plainBody = (n, v = 0) => Array.from({ length: n }, (_, i) => `export const v${i} = ${i + v};`).join('\n') + '\n';

// A repo for a gate flow. kind: 'mutate' (implementation, pending change),
// 'mechanic' (validation, round 1 open on an unclean premutate), 'target'
// (validation, a sampled run done: a hunt can follow).
// Returns { root, dir (its queue), targets: [repo-relative], pkgs, env }.
export function flowRepo(kind, { pkgs = [JEST_APP] } = {}) {
  const parent = tmp('heavy-pre-flow-');
  const dir = tmp('heavy-pre-flowq-');
  const files = { 'fake-stryker.mjs': PREEMPT_FAKE_STRYKER, 'mlog.mjs': MLOG };
  if (kind === 'target') {
    Object.assign(files, { [PLAIN]: plainBody(40), [`${JEST_APP}/src/plain.spec.ts`]: "it('p', () => {});\n", [`${JEST_APP}/package.json`]: pkgJson(JEST_APP) });
    writeFileSync(join(dir, 'config.json'), JSON.stringify({ mutateSample: 20 }));
    const root = makeRepoAt(parent, 'wt', files);
    writeFileSync(join(root, PLAIN), plainBody(40, 100));
    const env = { HEAVY_SLOT_DIR: dir, FAKE_REPORTS: JSON.stringify({ [JEST_APP]: { files: { 'src/plain.ts': { mutants: [mutantAt(1, 'Killed'), mutantAt(2, 'Survived')] } } } }) };
    toValidation(root, env);
    const sample = JSON.parse(readFileSync(join(root, JEST_APP, 'reports/mutation/gate-sample.json'), 'utf8'));
    const left = sample.leftOut?.[0];
    assert.ok(left, `fixture: a sampled run left lines out: ${JSON.stringify(sample).slice(0, 300)}`);
    const prediction = join(tmp('heavy-pre-pred-'), 'prediction.txt');
    writeFileSync(prediction, `${left} — same shape as the survivor\n`);
    const line = Number(left.slice(left.lastIndexOf(':') + 1));
    return {
      root,
      dir,
      pkgs: [JEST_APP],
      targets: [PLAIN],
      prediction,
      killed: JSON.stringify({ [JEST_APP]: { files: { 'src/plain.ts': { mutants: [mutantAt(line, 'Killed')] } } } }),
    };
  }
  for (const p of pkgs) {
    const [src, body, spec] = BASE[p];
    files[src] = body;
    files[spec] = "it('x', () => {});\n";
    files[`${p}/package.json`] = pkgJson(p);
  }
  const root = makeRepoAt(parent, 'wt', files);
  for (const p of pkgs) {
    writeFileSync(join(root, BASE[p][0]), CHANGED[p]);
    writeFileSync(join(root, BASE[p][2]), "it('x', () => {});\nit('y', () => {});\n");
  }
  if (kind === 'mechanic') {
    toValidation(root, { HEAVY_SLOT_DIR: dir, FAKE_REPORTS: reportsFor(pkgs, 'Survived') });
    // Each package's mutation.json rewritten after the premutate: its mark no
    // longer binds the current report, so the round cannot reuse the premutate
    // (gate-mutate-reuse-speedup AC-7, `report-mismatch`) and the reentrant
    // gate-mutate runs (fake) Stryker — the run the preemption tests act on.
    for (const p of pkgs) writeFileSync(join(root, p, 'reports', 'mutation', 'mutation.json'), JSON.stringify({ files: {} }));
  } else {
    toImplementation(root, { HEAVY_SLOT_DIR: dir });
    // Recorded up front: `stage validation` needs it, and it is not under test.
    const m = wfRun(root, ['model', 'preflight', 'fixture-model']);
    assert.equal(m.status, 0, `fixture: model preflight: ${m.stderr}`);
  }
  return { root, dir, pkgs, targets: pkgs.map((p) => BASE[p][0]), killed: reportsFor(pkgs, 'Killed') };
}

export const readText = (root, rel) => (existsSync(join(root, rel)) ? readFileSync(join(root, rel), 'utf8') : null);
export const stateOf = (root) => JSON.parse(readFileSync(join(root, '.claude', 'state', 'current.json'), 'utf8'));
export const carryFile = (root, pkg = JEST_APP) => join(root, pkg, 'reports', 'mutation', 'gate-carry.json');
export const dropCarry = (repo) => {
  for (const p of repo.pkgs) rmSync(carryFile(repo.root, p), { force: true });
};

// The Stryker leftovers of the repo's packages: backups and runner files.
export function leftovers(repo) {
  const out = [];
  for (const p of repo.pkgs) {
    if (existsSync(join(repo.root, p, '.stryker-tmp', 'gate-backup.json'))) out.push(`${p}/.stryker-tmp/gate-backup.json`);
    for (const f of existsSync(join(repo.root, p)) ? readdirSync(join(repo.root, p)) : []) if (/^stryker-setup-\d+\.js$/.test(f)) out.push(`${p}/${f}`);
  }
  return out;
}

// The owner of a slot, started in the background. `how`:
//   'premutate' → wf.mjs round premutate        'mutate' → gate-mutate.mjs --pending
//   'mechanic'  → gate-mechanic.mjs [args]      'hunt'   → heavy-slot.mjs run -- node gate-mutate.mjs --target <file>
export function startOwner(repo, how, extra = {}, args = []) {
  rmSync(join(repo.root, 'fake.log'), { force: true });
  const env = gateEnv(repo.root, { HEAVY_SLOT_DIR: repo.dir, HEAVY_SLOT_KILL_GRACE_MS: '300', FAKE_REPORTS: repo.killed, ...extra });
  const hooks = join(repo.root, '.claude', 'hooks');
  if (how === 'premutate') return spawnNode('wf premutate', join(hooks, 'wf.mjs'), ['round', 'premutate'], { cwd: repo.root, env });
  if (how === 'mutate') return spawnNode('gate-mutate', join(hooks, 'gate-mutate.mjs'), ['--pending'], { cwd: repo.root, env });
  if (how === 'mechanic') return spawnNode('gate-mechanic', join(hooks, 'gate-mechanic.mjs'), args, { cwd: repo.root, env });
  if (how === 'hunt') return spawnNode('hunt', HEAVY_LIB, ['run', '--', 'node', '.claude/hooks/gate-mutate.mjs', '--target', repo.prediction], { cwd: repo.root, env });
  throw new Error(`no owner ${how}`);
}

// The running entry of the queue (the owner of the slot).
export async function runningEntry(repo, owners) {
  return until(() => (readQueueFile(repo.dir)?.entries ?? []).find((e) => e.state === 'running'), { owners, what: 'the owner holds a slot' });
}

// Preempts the running entry on behalf of a live waiting hotfix fixture.
export async function preemptRunning(repo, owners) {
  const e = await runningEntry(repo, owners);
  const req = waitingRequester();
  await requestPreempt(repo.dir, e.id, req.e);
  return { entry: e, requester: req };
}

// Waits for the owner to exit (null on timeout).
export const exitOf = (o, ms = 12000) => within(o.exited, ms);

// Kills what a timed-out flow left behind: every queue owner and command
// group, and the fake Strykers of the repo.
export function cleanup(repo) {
  for (const e of readQueueFile(repo.dir)?.entries ?? []) {
    if (e.pgid) killTree(e.pgid);
    if (e.pid && e.pid !== process.pid) killTree(e.pid);
  }
  for (const l of fakeLog(join(repo.root, 'fake.log'))) if (l.pid) killTree(l.pid);
}

// Runs the owner until the request is on disk; returns what the checks need.
export async function preemptFlow(o, mode) {
  const repo = flowRepo(o.kind, { pkgs: o.pkgs });
  const before = Object.fromEntries(repo.targets.map((t) => [t, readText(repo.root, t)]));
  const ready = join(tmp('heavy-pre-ready-'), 'ready');
  const go = join(tmp('heavy-pre-go-'), 'go');
  const env = {};
  if (mode) Object.assign(env, { FAKE_STRYKER_ON_TERM: mode, FAKE_BLOCK: '*' });
  if (o.when === 'tests') Object.assign(env, { MECH_BLOCK: `${JEST_APP}-test`, MECH_READY: ready });
  if (o.when === 'between') env.FAKE_HOLD_FIRST = go;
  const owner = startOwner(repo, o.how, env);
  const log = () => fakeLog(join(repo.root, 'fake.log'));
  if (o.when === 'stryker') await until(() => log().some((l) => l.ev === 'instrumented'), { owners: [owner], timeout: 30000, what: 'Stryker running on an instrumented target' });
  if (o.when === 'tests') await until(() => existsSync(ready), { owners: [owner], timeout: 30000, what: 'the test phase running' });
  if (o.when === 'between') await until(() => log().some((l) => l.ev === 'finishing'), { owners: [owner], timeout: 30000, what: 'the first Stryker finishing' });
  if (mode === 'ignore-mutated' && o.when === 'stryker') {
    assert.ok(repo.targets.some((t) => readText(repo.root, t)?.includes('stryMutAct_')), 'fixture: the target is instrumented');
  }
  const asked = await preemptRunning(repo, [owner]);
  if (o.when === 'between') writeFileSync(go, '');
  const exited = await exitOf(owner);
  return { repo, owner, before, exited, asked };
}

// Kept for the rerun file: a requester fixture that never takes the slot
// must not keep a rerun waiting behind it.
export async function dropRequester(repo, req) {
  await req.s.kill();
  await editQueue(repo.dir, (q) => {
    q.entries = q.entries.filter((e) => e.id !== req.e.id);
  });
}

export const RESTORE_MESSAGES = ['previous gate-mutate run died mid-Stryker', 'target still holds Stryker instrumentation', 'stale backup discarded'];

export { trackPid, fakeLog };
