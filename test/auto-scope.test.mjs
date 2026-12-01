// Feature pipeline-exemplos-autonomia AC-33 — the test scope `none` is gone:
// it cannot be set any more, and a `none` that is already stored counts as
// `specific` (the mechanic runs the tests, the premutate is still required).
// Run: node --test .claude/hooks/auto-scope.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { mutationRepo, strykerEnv, mutantAt, wf, write, read, walkTo, FIXTURE_WAIVER } from './test-kit.mjs';
import { scrubEnv, killAll, childEnv, tmp, existsSync, readFileSync } from './heavy-kit.mjs';

scrubEnv();
after(killAll);

const PREFS = '.claude/state/prefs.json';
const state = (root) => JSON.parse(read(root, '.claude/state/current.json'));
const rm = (root) => rmSync(root, { recursive: true, force: true });
const w = (root, args, env = {}) => wf(root, args, strykerEnv(root, env));
function ok(r, what) {
  assert.equal(r.status, 0, `${what}: ${r.stderr}${r.stdout}`);
  return r;
}

// A preference written before this change: `none` is already on disk.
const storeScope = (root, scope) => write(root, PREFS, JSON.stringify({ testScope: scope }, null, 2) + '\n');

test('AC-33: pref-set testScope none is refused and stores nothing; specific and all are still accepted', () => {
  const root = mutationRepo();
  walkTo(root, 'specs', 'fix', strykerEnv(root));
  ok(w(root, ['pref-set', 'testScope', 'specific']), 'pref-set testScope specific');
  const before = read(root, PREFS);
  const r = w(root, ['pref-set', 'testScope', 'none']);
  assert.equal(r.status, 1, `none must be refused: ${r.stdout}`);
  assert.ok(r.stderr.trim().length > 0, 'the refusal says why');
  assert.equal(read(root, PREFS), before, 'the stored preference is untouched');
  assert.equal(state(root).testScope, 'specific');
  ok(w(root, ['pref-set', 'testScope', 'all']), 'pref-set testScope all');
  assert.equal(state(root).testScope, 'all');
  rm(root);
});

const NO_TEST = { 'server/src/a.ts': 'export const a = 1;\n', 'notes.txt': 'one\n' };
const A2 = 'export const a = 1;\nexport const z = 2;\n';

test('AC-33: a stored testScope none does not waive the premutate — stage validation still asks for it', () => {
  const root = mutationRepo(NO_TEST);
  storeScope(root, 'none');
  walkTo(root, 'implementation', 'fix', strykerEnv(root));
  ok(w(root, ['model', 'preflight', 'fixture-model']), 'model preflight');
  write(root, 'server/src/a.ts', A2);
  const refused = w(root, ['stage', 'validation']);
  assert.equal(refused.status, 1, `a stored none must not open validation without a premutate: ${refused.stdout}`);
  assert.match(refused.stderr, /round premutate/);
  assert.equal(state(root).stage, 'implementation');
  // The premutate is what opens it (the unguarded line is a NoTest survivor).
  assert.equal(w(root, ['round', 'premutate']).status, 1);
  ok(w(root, ['stage', 'validation', '--survivors', FIXTURE_WAIVER]), 'stage validation after the premutate');
  rm(root);
});

// --- the mechanic -----------------------------------------------------------

// Every npm script of the fake package logs its name and exits 0.
const MLOG = [
  "import { appendFileSync } from 'node:fs';",
  "appendFileSync(process.env.MECH_LOG, JSON.stringify({ step: process.argv[2] }) + '\\n');",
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
const KILLED = JSON.stringify({ server: { files: { 'src/a.ts': { mutants: [mutantAt(2, 'Killed')] } } } });

// A fix at round 1 whose change touches server source and its spec, in a
// repo where the preference `stored` was on disk before the item started.
function mechRepo(stored) {
  const root = mutationRepo({
    'mlog.mjs': MLOG,
    'server/package.json': pkgJson('server'),
    'server/src/a.ts': 'export const a = 1;\n',
    'server/src/a.spec.ts': "it('a', () => {});\n",
  });
  const log = join(tmp('scope-log-'), 'mech.log');
  const env = { FAKE_REPORTS: KILLED, MECH_LOG: log };
  storeScope(root, stored);
  walkTo(root, 'implementation', 'fix', strykerEnv(root, env));
  write(root, 'server/src/a.ts', A2);
  write(root, 'server/src/a.spec.ts', "it('a', () => {});\nit('z', () => {});\n");
  ok(w(root, ['model', 'preflight', 'fixture-model'], env), 'model preflight');
  ok(w(root, ['round', 'premutate'], env), 'round premutate');
  ok(w(root, ['stage', 'validation'], env), 'stage validation');
  ok(w(root, ['round', 'premutate'], env), 'round premutate');
  ok(w(root, ['round', 'start'], env), 'round start');
  return { root, log };
}

function mechanic(root, log) {
  const r = spawnSync(process.execPath, [join(root, '.claude', 'hooks', 'gate-mechanic.mjs')], {
    cwd: root,
    encoding: 'utf8',
    timeout: 120000,
    env: childEnv({
      CLAUDE_CODE_SESSION_ID: 's-1',
      CLAUDE_CODE_CHILD_SESSION: '',
      ...strykerEnv(root),
      FAKE_REPORTS: KILLED,
      MECH_LOG: log,
      HEAVY_SLOT_DIR: tmp('scope-queue-'),
    }),
  });
  return { status: r.status, signal: r.signal, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
}

const steps = (file) =>
  existsSync(file)
    ? readFileSync(file, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l).step)
    : [];

test('AC-33: with testScope none stored, the mechanic runs the tests exactly as it does for specific', () => {
  const runs = {};
  for (const stored of ['specific', 'none']) {
    const { root, log } = mechRepo(stored);
    const before = steps(log).length;
    const r = mechanic(root, log);
    assert.equal(r.signal, null, `${stored}: ${r.stderr}`);
    runs[stored] = steps(log).slice(before);
    rm(root);
  }
  assert.ok(runs.specific.includes('server-test'), `control: scope specific runs the server tests: ${runs.specific}`);
  assert.ok(runs.none.includes('server-test'), `a stored none must still run the server tests: ${runs.none}`);
  assert.deepEqual(runs.none, runs.specific, 'a stored none plans what specific plans');
});
