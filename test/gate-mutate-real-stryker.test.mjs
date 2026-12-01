// Item gate-mutate-reuse-speedup — AC-20: with the REAL Stryker 10.1.1 (core, jest-runner and jest
// resolved from packages/contracts/node_modules) on a minimal synthetic fixture package, every
// shortcut gives the same (killed, alive) sets as the full run of the same window. The fixture is
// synthetic (2 source files, 2 tests), made with mkdtemp under the system temp dir and removed at
// the end, pass or fail. Each case has a 600 s ceiling; a timeout, an out-of-memory or a Stryker
// that exits with an error is a red test, never a skip; a missing Stryker fails with the reason.
// Run: node --test .claude/hooks/gate-mutate-real-stryker.test.mjs
import { specRows } from './mutate-incremental-kit.test.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { rowsOf } from './gate-mutate-reuse-t6-kit.test.mjs';
import { mutationRepo, walkTo, write, read, HOOKS } from './test-kit.mjs';
import { STRYKER_IGNORES } from './test-kit.mjs';
import { gateMutate, wfRun, patchState, state, mutantsOf, reportOf, FIXTURE_WAIVER, cleanup } from './mutate-incremental-kit.test.mjs';

const STRYKER_VERSION = '10.1.1';
const CONTRACTS = join(HOOKS, '..', '..', 'packages', 'contracts');
const CEILING = 600000;

// Core, jest-runner and jest of `dir/node_modules`; throws when Stryker 10.1.1 is not there.
export function realStrykerFrom(dir) {
  const lib = join(dir, 'node_modules');
  const core = join(lib, '@stryker-mutator', 'core');
  const jestRunner = join(lib, '@stryker-mutator', 'jest-runner');
  const jest = join(lib, 'jest');
  const versionOf = (p) => {
    try {
      return JSON.parse(readFileSync(join(p, 'package.json'), 'utf8')).version;
    } catch {
      return null;
    }
  };
  const found = versionOf(core) === STRYKER_VERSION && versionOf(jestRunner) === STRYKER_VERSION && versionOf(jest) !== null;
  if (!found) throw new Error(`Stryker ${STRYKER_VERSION} not found in ${dir}`);
  return { core, jestRunner, jest };
}

// ------------------------------------------------------------------- fixture

const TAIL = ' // contaId';
const SOURCES = {
  'server/src/a.ts': [`export const inc = (n: number): number => n + 1;${TAIL}`, `export const big = (n: number): boolean => n > 10;${TAIL}`, ''].join('\n'),
  'server/src/b.ts': [`export const dec = (n: number): number => n - 1;${TAIL}`, `export const neg = (v: boolean): boolean => !v;${TAIL}`, ''].join('\n'),
};
const TESTS = {
  'server/src/a.spec.ts': "import { inc, big } from './a';\nit('inc', () => expect(inc(1)).toBe(2));\nit('big', () => { expect(big(20)).toBe(true); expect(big(1)).toBe(false); });\n",
  'server/src/b.spec.ts': "import { dec, neg } from './b';\nit('dec', () => expect(dec(5)).toBe(4));\nit('neg', () => expect(neg(true)).toBe(false));\n",
};
const JEST_CONFIG = [
  'module.exports = {',
  "  testEnvironment: 'node',",
  "  rootDir: 'src',",
  "  testRegex: '.*\\\\.spec\\\\.ts$',",
  "  moduleNameMapper: { '^@src/(.*)$': '<rootDir>/$1' },",
  "  transform: { '^.+\\\\.ts$': ['@swc/jest', { jsc: { parser: { syntax: 'typescript' }, target: 'es2023' }, module: { type: 'commonjs' } }] },",
  '};',
  '',
].join('\n');

// A throwaway repo (mkdtemp under the system temp dir) with the fixture package `server`; removed
// when the case ends, whatever happened. Stryker comes from the contracts package's node_modules.
async function withFixture(body) {
  let stryker;
  try {
    stryker = realStrykerFrom(CONTRACTS);
  } catch (e) {
    assert.fail(`the real Stryker is required (this test never skips): ${e.message}`);
  }
  const config = readFileSync(join(CONTRACTS, 'stryker.config.mjs'), 'utf8').replace('../../.claude/hooks/', '../.claude/hooks/');
  const root = mutationRepo({
    '.gitignore': `${STRYKER_IGNORES}node_modules\n`,
    'server/package.json': '{ "name": "fixture", "version": "1.0.0" }\n',
    'server/jest.config.js': JEST_CONFIG,
    'server/stryker.config.mjs': config,
    ...TESTS,
  });
  try {
    symlinkSync(join(CONTRACTS, 'node_modules'), join(root, 'server', 'node_modules'), 'dir');
    return await body({ root, stryker, env: { GATE_STRYKER_CMD: join(stryker.core, 'bin', 'stryker.js') } });
  } finally {
    rmSync(root, { recursive: true, force: true });
    cleanup();
  }
}

const KILLED = new Set(['Killed', 'Timeout', 'CompileError']);
const ALIVE = new Set(['Survived', 'NoCoverage']);
function conjunto(root) {
  const rep = reportOf(root) ?? JSON.parse(read(root, 'server/reports/mutation/mutation.pre-run.json') ?? 'null');
  assert.ok(rep, 'the run left a mutation report');
  const mutants = mutantsOf(rep);
  const at = (set) => mutants.filter((m) => set.has(m.status)).map((m) => `${m.file}:${m.location.start.line}:${m.mutatorName}`).sort();
  return { killed: at(KILLED), alive: at(ALIVE) };
}
const strykerRuns = (r) => (r.stderr.match(/^--- stryker /gm) ?? []).length;
const okRun = (r, what) => {
  assert.ok(r.status === 0 || r.status === 1, `${what} (exit ${r.status}): ${r.stderr.slice(-1500)}${r.stdout.slice(-500)}`);
  return r;
};

// The tree of the item: the two sources written, the premutate recorded and measured.
async function prepare(fx) {
  const { root, env } = fx;
  const doc = walkTo(root, 'implementation', 'fix', env);
  for (const [rel, text] of Object.entries(SOURCES)) write(root, rel, text);
  return { doc, wf: (args) => wfRun(root, args, { env }), mutate: (args) => gateMutate(root, args, { env }) };
}
// What the full run of the same tree gives: no premutate record, no mark, no report.
function fullRun(fx, mutate, args, drop = []) {
  patchState(fx.root, (s) => {
    delete s.gate.premutate;
    for (const k of drop) delete s.gate[k];
  });
  rmSync(join(fx.root, 'server', 'reports', 'mutation'), { recursive: true, force: true });
  okRun(mutate(args), 'the full run');
  return conjunto(fx.root);
}
// A bare `gate-mutate.mjs --pending` records nothing in the state; `wf.mjs round premutate` stores
// `gate.premutate` from that run's JSON output. Store it the same way, so the next `--pending` (and
// the full run that drops it) see the record a real premutate leaves.
function recordPremutate(fx, r) {
  const out = r.json;
  assert.ok(out, `the premutate printed its JSON result: ${r.stdout.slice(0, 600)}`);
  patchState(fx.root, (s) => {
    s.gate = {
      ...s.gate,
      premutate: {
        round: out.round,
        tree: out.tree,
        exit: r.status,
        rewinds: 0,
        strykerVersions: out.strykerVersions,
        configHash: out.configHash,
        result: out,
      },
    };
  });
  return r;
}
function openWith(fx, p, waiveFor) {
  okRun(p.wf(['round', 'premutate']), 'round premutate');
  const waive = state(fx.root).gate.premutate.exit === 1 ? ['--survivors', waiveFor] : [];
  assert.equal(p.wf(['model', 'preflight', 'fixture-model']).status, 0, 'model preflight');
  assert.equal(p.wf(['stage', 'validation', ...waive]).status, 0, 'stage validation');
  assert.equal(p.wf(['round', 'start', ...waive]).status, 0, 'round start');
}

// ---------------------------------------------------------------------- cases

const rows = Object.fromEntries(specRows('gate-mutate-reuse-speedup', 'AC-20').map((r) => [r.ex, r]));
const title = (ex) => `AC-20.${ex}: ${rows[ex]?.['atalho']} → ${rows[ex]?.['esperado']}`;

test(title('a'), { timeout: CEILING }, () =>
  withFixture(async (fx) => {
    const p = await prepare(fx);
    openWith(fx, p, FIXTURE_WAIVER);
    const shortcut = okRun(p.mutate([]), 'the round');
    assert.equal(strykerRuns(shortcut), 0, 'the round reuses the premutate (exit 1): no Stryker call');
    const got = conjunto(fx.root);
    assert.deepEqual(got, fullRun(fx, p.mutate, []), 'same (killed, alive) as the full run');
  })
);

// A thin wrapper over the real Stryker (same argv, cwd, env and stdio, same exit) that appends, per
// call, the pass the gate gave it: `GATE_MUTATE_STATIC=ignore` marks pass 1 (premutate-server-rapido
// AC-3), `GATE_MUTATE_PASS` carries the pass number.
function strykerPassLogging(real) {
  const dir = mkdtempSync(join(tmpdir(), 'real-stryker-pass-'));
  const log = join(dir, 'calls.jsonl');
  const wrapper = join(dir, 'stryker-wrap.mjs');
  writeFileSync(
    wrapper,
    [
      '#!/usr/bin/env node',
      "import { spawnSync } from 'node:child_process';",
      "import { appendFileSync } from 'node:fs';",
      `appendFileSync(${JSON.stringify(log)}, JSON.stringify({ static: process.env.GATE_MUTATE_STATIC ?? null, pass: process.env.GATE_MUTATE_PASS ?? null }) + '\\n');`,
      `const r = spawnSync(process.execPath, [${JSON.stringify(real)}, ...process.argv.slice(2)], { stdio: 'inherit', env: process.env });`,
      'if (r.signal) process.kill(process.pid, r.signal);',
      'process.exit(r.status ?? 1);',
      '',
    ].join('\n')
  );
  chmodSync(wrapper, 0o755);
  const calls = () => (existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
  return { wrapper, calls, dispose: () => rmSync(dir, { recursive: true, force: true }) };
}
const isPass1 = (c) => c.static === 'ignore' || c.pass === '1';

test(title('b'), { timeout: CEILING }, () =>
  withFixture(async (fx) => {
    const logged = strykerPassLogging(fx.env.GATE_STRYKER_CMD);
    try {
      const p = await prepare({ ...fx, env: { ...fx.env, GATE_STRYKER_CMD: logged.wrapper } });
      recordPremutate(fx, okRun(p.mutate(['--pending']), 'the premutate of both files'));
      const before = logged.calls().length;
      write(fx.root, 'server/src/b.ts', `${SOURCES['server/src/b.ts']}export const twice = (n: number): number => n * 2;${TAIL}\n`);
      const shortcut = recordPremutate(fx, okRun(p.mutate(['--pending']), 'the premutate after changing one of two files'));
      const calls = logged.calls().slice(before);
      assert.ok(calls.filter(isPass1).length <= 1, `pass 1 calls Stryker once, for the changed file only: ${JSON.stringify(calls)}`);
      assert.ok(strykerRuns(shortcut) <= 4, `at most 4 Stryker calls in all (pass 1, two static groups, pass 3): ${strykerRuns(shortcut)}`);
      const got = conjunto(fx.root);
      assert.deepEqual(got, fullRun(fx, p.mutate, ['--pending']), 'same (killed, alive) as the full run');
    } finally {
      logged.dispose();
    }
  })
);

test(title('c'), { timeout: CEILING }, () =>
  withFixture(async (fx) => {
    const p = await prepare(fx);
    openWith(fx, p, FIXTURE_WAIVER);
    patchState(fx.root, (s) => {
      delete s.gate.premutate;
    });
    rmSync(join(fx.root, 'server', 'reports', 'mutation'), { recursive: true, force: true });
    okRun(p.mutate([]), 'the first run of the round');
    const again = okRun(p.mutate([]), 'the second run of the round, same tree');
    assert.equal(strykerRuns(again), 0, 'the second run does not call Stryker');
    const got = conjunto(fx.root);
    assert.deepEqual(got, fullRun(fx, p.mutate, []), 'same (killed, alive) as the full run');
  })
);

test(title('d'), { timeout: CEILING }, () =>
  withFixture(async (fx) => {
    const p = await prepare(fx);
    recordPremutate(fx, okRun(p.mutate(['--pending']), 'the premutate'));
    write(fx.root, p.doc, `${read(fx.root, p.doc)}\nUma linha nova de prosa.\n`);
    const again = recordPremutate(fx, okRun(p.mutate(['--pending']), 'the premutate after a doc-only change'));
    assert.equal(strykerRuns(again), 0, 'a doc-only change calls no Stryker');
    const got = conjunto(fx.root);
    assert.deepEqual(got, fullRun(fx, p.mutate, ['--pending']), 'same (killed, alive) as the full run');
  })
);

test(title('e'), { timeout: CEILING }, () =>
  withFixture(async (fx) => {
    const p = await prepare(fx);
    patchState(fx.root, (s) => {
      s.gate = { ...s.gate, mutateChunks: { server: 1 } };
    });
    const split = recordPremutate(fx, okRun(p.mutate(['--pending']), 'the run split beforehand'));
    assert.match(split.stdout, /"remembered"/, `split.reason is "remembered": ${split.stdout.slice(0, 600)}`);
    const got = conjunto(fx.root);
    assert.deepEqual(got, fullRun(fx, p.mutate, ['--pending'], ['mutateChunks']), 'same (killed, alive) as the whole run');
  })
);

test(title('f'), () => {
  const empty = mkdtempSync(join(tmpdir(), 'real-stryker-empty-'));
  try {
    assert.throws(() => realStrykerFrom(empty), { message: `Stryker ${STRYKER_VERSION} not found in ${empty}` });
  } finally {
    rmSync(empty, { recursive: true, force: true });
  }
});

test(title('g'), { timeout: CEILING }, async () => {
  let seen = null;
  await assert.rejects(
    withFixture(async (fx) => {
      seen = fx.root;
      assert.ok(existsSync(fx.root), 'the fixture exists while the case runs');
      throw new Error('the case fails');
    }),
    /the case fails/
  );
  assert.ok(seen, 'the fixture was made');
  assert.ok(!existsSync(seen), 'the fixture dir is gone from the disk after a failed case');
});

// The shortcuts of a, c and d write no report, so their verdict is read from the run's own stdout JSON
// and compared with the verdict of the full run of the same window.
function verdictOf(r) {
  assert.ok(r.json, `the run printed its JSON verdict: ${r.stdout.slice(0, 400)}`);
  const at = (list) => (list ?? []).map((s) => `${s.path}:${s.line}`).sort();
  return { exit: r.status, survivors: at(r.json.survivors), unjustified: at(r.json.unjustified) };
}
function fullVerdict(fx, mutate, args, drop = []) {
  patchState(fx.root, (s) => {
    delete s.gate.premutate;
    for (const k of drop) delete s.gate[k];
  });
  rmSync(join(fx.root, 'server', 'reports', 'mutation'), { recursive: true, force: true });
  return verdictOf(okRun(mutate(args), 'the full run'));
}

test('gate-mutate-reuse-speedup AC-20.a verdict: the reuse verdict = the full run verdict', { timeout: CEILING }, () =>
  withFixture(async (fx) => {
    const p = await prepare(fx);
    openWith(fx, p, FIXTURE_WAIVER);
    const shortcut = okRun(p.mutate([]), 'the round');
    assert.equal(shortcut.json?.reused, 'premutate', 'the premutate was reused');
    const got = verdictOf(shortcut);
    assert.deepEqual(got, fullVerdict(fx, p.mutate, []), 'exit, survivors and unjustified = the full run');
  })
);

test('gate-mutate-reuse-speedup AC-20.c verdict: the repeat verdict = the full run verdict', { timeout: CEILING }, () =>
  withFixture(async (fx) => {
    const p = await prepare(fx);
    openWith(fx, p, FIXTURE_WAIVER);
    patchState(fx.root, (s) => {
      delete s.gate.premutate;
    });
    rmSync(join(fx.root, 'server', 'reports', 'mutation'), { recursive: true, force: true });
    okRun(p.mutate([]), 'the first run of the round');
    const again = okRun(p.mutate([]), 'the second run of the round, same tree');
    assert.equal(again.json?.incremental?.base, 'round-1', 'the repeat carries from round-1');
    assert.equal(again.json?.incremental?.remutated, 0, 'nothing was remutated');
    const got = verdictOf(again);
    assert.deepEqual(got, fullVerdict(fx, p.mutate, []), 'exit, survivors and unjustified = the full run');
  })
);

test('gate-mutate-reuse-speedup AC-20.d verdict: the doc-only verdict = the full run survivors', { timeout: CEILING }, () =>
  withFixture(async (fx) => {
    const p = await prepare(fx);
    recordPremutate(fx, okRun(p.mutate(['--pending']), 'the premutate'));
    write(fx.root, p.doc, `${read(fx.root, p.doc)}\nUma linha nova de prosa.\n`);
    const again = recordPremutate(fx, okRun(p.mutate(['--pending']), 'the premutate after a doc-only change'));
    assert.equal(again.json?.incremental?.remutated, 0, 'nothing was remutated');
    const got = verdictOf(again);
    const full = fullVerdict(fx, p.mutate, ['--pending']);
    assert.deepEqual(got.survivors, full.survivors, 'survivors = the full run');
    assert.deepEqual(got.unjustified, full.unjustified, 'unjustified = the full run');
  })
);

// ------------------------------------------------- premutate-server-rapido AC-16
// The 3 static passes with the real Stryker: same (killed, alive) as the full run of today (no
// `ignoreStatic`) on the same window, compared by file:line:mutator; the restricted pass runs only the
// guards of the file itself. The module constant `TAG` is the static mutant (a string literal, evaluated
// when the module loads).
const SLUG16 = 'premutate-server-rapido';
const rows16 = Object.fromEntries(specRows('premutate-server-rapido', 'AC-16').map((r) => [r.ex, r]));
const title16 = (ex) => `${SLUG16} AC-16.${ex}: ${rows16[ex]?.['fixture']} → ${rows16[ex]?.['esperado: comparação com a completa']} (${rows16[ex]?.['esperado: veredito do estático']}; ${rows16[ex]?.['esperado: execução restrita']})`;
const SPEC_A_ONLY = (reads) =>
  [
    "import { TAG, inc } from './a';",
    "it('inc', () => expect(inc(1)).toBe(2));",
    reads ? "it('tag', () => expect(TAG).toBe('tag'));" : "it('inc again', () => expect(inc(2)).toBe(3));",
    '',
  ].join('\n');
const A_TS = `export const TAG = 'tag';${TAIL}\nexport const inc = (n: number): number => n + 1;${TAIL}\n`;
// b.ts reaches a.ts through the `@src/*` path alias (jest `moduleNameMapper`), as a Nest server does
// with tsconfig `paths`: `testsByFile` follows relative specifiers only, so src/b.spec.ts is an own
// guard of src/b.ts but not of src/a.ts — a.ts's own guards (src/a.spec.ts) are strictly smaller than
// the full guard, and only src/b.spec.ts kills the constant.
const B_USES_A = `import { TAG } from '@src/a';\nexport const label = (): string => \`\${TAG}!\`;${TAIL}\nexport const dec = (n: number): number => n - 1;${TAIL}\n`;
const B_SPEC_LABEL = "import { label, dec } from './b';\nit('label', () => expect(label()).toBe('tag!'));\nit('dec', () => expect(dec(5)).toBe(4));\n";

// AC-12 deletes `mutate-progress.json` when the run ends with exit 0 or 1, so the per-pass entries are
// read from copies: `GATE_STRYKER_CMD` is a thin wrapper that runs the real Stryker (same argv, cwd,
// env and stdio, same exit) and, when each Stryker call ends, copies the progress file to `snaps`.
function strykerSnapshotting(real, root) {
  const dir = mkdtempSync(join(tmpdir(), 'real-stryker-snap-'));
  const snaps = join(dir, 'snaps');
  const wrapper = join(dir, 'stryker-wrap.mjs');
  const fallback = join(root, '.claude', 'state', 'mutate-progress.json');
  writeFileSync(
    wrapper,
    [
      '#!/usr/bin/env node',
      "import { spawnSync } from 'node:child_process';",
      "import { copyFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs';",
      "import { join } from 'node:path';",
      `const r = spawnSync(process.execPath, [${JSON.stringify(real)}, ...process.argv.slice(2)], { stdio: 'inherit', env: process.env });`,
      `const src = process.env.GATE_MUTATE_PROGRESS || ${JSON.stringify(fallback)};`,
      `mkdirSync(${JSON.stringify(snaps)}, { recursive: true });`,
      `if (existsSync(src)) copyFileSync(src, join(${JSON.stringify(snaps)}, String(readdirSync(${JSON.stringify(snaps)}).length).padStart(4, '0') + '.json'));`,
      'if (r.signal) process.kill(process.pid, r.signal);',
      'process.exit(r.status ?? 1);',
      '',
    ].join('\n')
  );
  chmodSync(wrapper, 0o755);
  return { wrapper, snaps, dispose: () => rmSync(dir, { recursive: true, force: true }) };
}
// Every entry the progress file held at the end of some Stryker call, the latest copy winning per
// (mutant, pass).
const entries16 = (snaps) => {
  const byKey = new Map();
  for (const name of existsSync(snaps) ? readdirSync(snaps).sort() : []) {
    for (const e of JSON.parse(readFileSync(join(snaps, name), 'utf8')).entries ?? []) byKey.set(`${e.key}|${e.pass}`, e);
  }
  return [...byKey.values()];
};
const tagEntries = (snaps, pass) => entries16(snaps).filter((e) => String(e.file).endsWith('src/a.ts') && e.mutatorName === 'StringLiteral' && e.location?.start?.line === 1 && e.pass === pass);
const deepKey = (obj, key) => {
  if (obj && typeof obj === 'object') {
    if (key in obj) return obj[key];
    for (const v of Object.values(obj)) {
      const got = deepKey(v, key);
      if (got !== undefined) return got;
    }
  }
  return undefined;
};

// The 3-pass gate run, then the full run of today (the same Stryker, no `ignoreStatic`, whole files),
// capped to one mutant per line (`GATE_MUTATE_PER_LINE=on`) like the gate run, so both judge the same
// population.
async function staticCase(fx, { a, b, specA, specB }) {
  const snap = strykerSnapshotting(fx.env.GATE_STRYKER_CMD, fx.root);
  try {
    return await staticCaseWith(fx, snap, { a, b, specA, specB });
  } finally {
    snap.dispose();
  }
}
async function staticCaseWith(fx, snap, { a, b, specA, specB }) {
  const p = await prepare({ ...fx, env: { ...fx.env, GATE_STRYKER_CMD: snap.wrapper } });
  write(fx.root, 'server/src/a.ts', a);
  write(fx.root, 'server/src/b.ts', b);
  write(fx.root, 'server/src/a.spec.ts', specA);
  write(fx.root, 'server/src/b.spec.ts', specB);
  const run = okRun(p.mutate(['--pending']), 'the premutate with the 3 passes');
  const got = conjunto(fx.root);
  const progress = { pass2: tagEntries(snap.snaps, 2), pass3: tagEntries(snap.snaps, 3) };
  const env = { ...process.env, FAKE_PLAN: undefined };
  for (const k of Object.keys(env)) if (k.startsWith('GATE_MUTATE_')) delete env[k];
  env.GATE_MUTATE_PER_LINE = 'on';
  rmSync(join(fx.root, 'server', 'reports', 'mutation'), { recursive: true, force: true });
  const full = spawnSync(process.execPath, [join(fx.stryker.core, 'bin', 'stryker.js'), 'run', '--mutate', 'src/a.ts,src/b.ts'], {
    cwd: join(fx.root, 'server'),
    env,
    encoding: 'utf8',
    timeout: CEILING,
  });
  assert.ok(full.status === 0 || full.status === 1, `the full run of today (exit ${full.status}): ${(full.stderr ?? '').slice(-1500)}${(full.stdout ?? '').slice(-500)}`);
  assert.deepEqual(got, conjunto(fx.root), 'same (killed, alive) as the full run');
  return { run, progress };
}

test(title16('a'), { timeout: CEILING }, () =>
  withFixture(async (fx) => {
    const { progress } = await staticCase(fx, { a: A_TS, b: SOURCES['server/src/b.ts'], specA: SPEC_A_ONLY(true), specB: TESTS['server/src/b.spec.ts'] });
    assert.equal(progress.pass2.length, 1, 'the restricted pass judged the static mutant');
    const [e] = progress.pass2;
    assert.equal(e.status, 'Killed', 'killed by the guards of its own file');
    assert.ok(e.killedBy.length > 0 && e.killedBy.every((n) => String(n).includes('src/a.spec.ts')), `killedBy only src/a.spec.ts tests: ${JSON.stringify(e.killedBy)}`);
    assert.equal(e.testsCompleted, 2, 'the restricted run completed the tests of src/a.spec.ts only');
    assert.equal(progress.pass3.length, 0, 'no pass 3: the mutant did not survive the restricted run');
  })
);

test(title16('b'), { timeout: CEILING }, () =>
  withFixture(async (fx) => {
    const { run, progress } = await staticCase(fx, { a: A_TS, b: B_USES_A, specA: SPEC_A_ONLY(false), specB: B_SPEC_LABEL });
    assert.equal(progress.pass2[0]?.status, 'Survived', 'the restricted pass survives');
    assert.equal(progress.pass3[0]?.status, 'Killed', 'killed in the full guard (pass 3)');
    assert.ok(progress.pass3[0].killedBy.some((n) => String(n).includes('src/b.spec.ts')), 'by a test of src/b.spec.ts');
    assert.equal(deepKey(run.json, 'killedInFullGuard'), 1, `killedInFullGuard is 1 in the output: ${run.stdout.slice(0, 600)}`);
  })
);

test(title16('c'), { timeout: CEILING }, () =>
  withFixture(async (fx) => {
    const { run, progress } = await staticCase(fx, { a: A_TS, b: SOURCES['server/src/b.ts'], specA: SPEC_A_ONLY(false), specB: TESTS['server/src/b.spec.ts'] });
    assert.equal(progress.pass2[0]?.status, 'Survived', 'pass 2 survives');
    assert.equal(progress.pass3[0]?.status, 'Survived', 'pass 3 survives');
    assert.ok((run.json?.survivors ?? []).some((s) => String(s.path).endsWith('src/a.ts') && s.line === 1), `the constant is a survivor: ${run.stdout.slice(0, 600)}`);
  })
);

test(title16('d'), () => {
  const empty = mkdtempSync(join(tmpdir(), 'real-stryker-empty-'));
  try {
    assert.throws(() => realStrykerFrom(empty), (e) => e.message.startsWith([...rows16.d['esperado: comparação com a completa'].matchAll(/`([^`]+)`/g)].map((m) => m[1]).find((s) => s.startsWith('Stryker'))) && e.message.includes(empty));
  } finally {
    rmSync(empty, { recursive: true, force: true });
  }
});

// ------------------------------------------- premutate-server-rapido AC-12, AC-13: resume with the real Stryker
// A thin wrapper over the real Stryker (same argv, cwd, env and stdio) whose first `times` calls exit 1
// after the real run ended: every mutant is judged and in the progress file, and gate-mutate exits 2.
function strykerFailingFirst(real, times) {
  const dir = mkdtempSync(join(tmpdir(), 'real-stryker-fail-'));
  const count = join(dir, 'calls');
  const wrapper = join(dir, 'stryker-wrap.mjs');
  writeFileSync(
    wrapper,
    [
      '#!/usr/bin/env node',
      "import { spawnSync } from 'node:child_process';",
      "import { existsSync, readFileSync, writeFileSync } from 'node:fs';",
      `const r = spawnSync(process.execPath, [${JSON.stringify(real)}, ...process.argv.slice(2)], { stdio: 'inherit', env: process.env });`,
      `const n = existsSync(${JSON.stringify(count)}) ? Number(readFileSync(${JSON.stringify(count)}, 'utf8')) : 0;`,
      `writeFileSync(${JSON.stringify(count)}, String(n + 1));`,
      `if (n < ${times}) process.exit(1);`,
      'if (r.signal) process.kill(process.pid, r.signal);',
      'process.exit(r.status ?? 1);',
      '',
    ].join('\n')
  );
  chmodSync(wrapper, 0o755);
  return { wrapper, dispose: () => rmSync(dir, { recursive: true, force: true }) };
}
function progressOf(root) {
  const file = join(root, '.claude', 'state', 'mutate-progress.json');
  assert.ok(existsSync(file), 'the progress file is kept after exit 2');
  return { file, data: JSON.parse(readFileSync(file, 'utf8')) };
}
function interrupted(r, what) {
  assert.equal(r.status, 2, `${what} exits 2 (stryker exited 1): ${r.stderr.slice(-1500)}${r.stdout.slice(-500)}`);
  return r;
}
// The Stryker calls of a run that are not a static pass 2 or 3: pass 1 and its phantom retry. The
// fixture's module-level arrow functions are static, so a resumed pass 1 still leaves passes 2 and 3.
function pass1Runs(r) {
  return (r.stderr.match(/^--- stryker .*/gm) ?? []).filter((l) => !/\(static pass [23]\)/.test(l));
}

test('premutate-server-rapido AC-12.f: with the real Stryker, an exit-2 pass 1 whose verdicts are all in the progress file is resumed with no Stryker call', { timeout: CEILING }, () =>
  withFixture(async (fx) => {
    const failing = strykerFailingFirst(fx.env.GATE_STRYKER_CMD, 1);
    try {
      const p = await prepare({ ...fx, env: { ...fx.env, GATE_STRYKER_CMD: failing.wrapper } });
      interrupted(p.mutate(['--pending']), 'the first run');
      const { data } = progressOf(fx.root);
      const judged = data.entries.filter((e) => e.pass === 1);
      assert.ok(judged.length > 0, 'pass 1 judged mutants');
      const again = okRun(p.mutate(['--pending']), 'the same --pending');
      assert.deepEqual(again.json?.progress, { resumed: data.entries.length }, 'every verdict of the progress file is resumed');
      assert.deepEqual(pass1Runs(again), [], 'with every pass-1 verdict resumed no pass-1 Stryker runs (only the static passes 2 and 3 still owed)');
    } finally {
      failing.dispose();
    }
  })
);

test('premutate-server-rapido AC-13.h: with the real Stryker, a resume on a changed tree asks Stryker for the planned mutant with no verdict under the key Stryker gives it', { timeout: CEILING }, () =>
  withFixture(async (fx) => {
    const failing = strykerFailingFirst(fx.env.GATE_STRYKER_CMD, 2);
    try {
      const p = await prepare({ ...fx, env: { ...fx.env, GATE_STRYKER_CMD: failing.wrapper } });
      interrupted(p.mutate(['--pending']), 'the first run');
      // One killed verdict of src/b.ts goes: its mutant stays in the plan with no verdict.
      const first = progressOf(fx.root);
      const gone = first.data.entries.find((e) => String(e.file).endsWith('src/b.ts') && e.pass === 1 && e.status === 'Killed');
      assert.ok(gone, `a killed mutant of src/b.ts: ${JSON.stringify(first.data.entries.map((e) => [e.file, e.status]))}`);
      writeFileSync(first.file, JSON.stringify({ ...first.data, entries: first.data.entries.filter((e) => e !== gone) }));
      // The tree changes in another file: src/b.ts is untouched.
      write(fx.root, 'server/src/a.ts', `${SOURCES['server/src/a.ts']}// end\n`);
      interrupted(p.mutate(['--pending']), 'the resume on the changed tree');
      const second = progressOf(fx.root).data;
      const back = second.entries.filter((e) => e.file === gone.file && e.mutatorName === gone.mutatorName && e.replacement === gone.replacement && JSON.stringify(e.location) === JSON.stringify(gone.location));
      assert.equal(back.length, 1, `Stryker judged the mutant with no verdict again: ${JSON.stringify(second.entries.map((e) => [e.file, e.location.start, e.mutatorName]))}`);
      const last = okRun(p.mutate(['--pending']), 'the same --pending on the same tree');
      assert.deepEqual(last.json?.progress, { resumed: second.entries.length }, 'every verdict is resumed');
      assert.deepEqual(pass1Runs(last), [], 'its plan key is the key of its verdict: nothing is left to judge in pass 1');
    } finally {
      failing.dispose();
    }
  })
);
