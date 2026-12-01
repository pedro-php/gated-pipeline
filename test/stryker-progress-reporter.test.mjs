// Item premutate-server-rapido — AC-11: the `gate-progress` Stryker reporter
// (.claude/hooks/stryker-progress-reporter.mjs) records every judged mutant in
// GATE_MUTATE_PROGRESS, atomically (temp copy + rename).
// Rows come from spec-rows/premutate-server-rapido.json.
// Assumptions the spec leaves open (reported as Interface gaps): the pass comes from
// env GATE_MUTATE_PASS ('1'|'2'|'3'); test names come from the `onDryRunCompleted`
// tests (id -> `<fileName> › <name>`); the temp copy is `<progress file>.tmp`; the class
// is constructible with a logger as its only argument.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/stryker-progress-reporter.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
const HERE = dirname(fileURLToPath(import.meta.url));
const REPORTER = join(HERE, 'stryker-progress-reporter.mjs');
const temps = [];
after(() => temps.forEach((d) => rmSync(d, { recursive: true, force: true })));
const dir = () => {
  const d = mkdtempSync(join(tmpdir(), 'gp-reporter-'));
  temps.push(d);
  return d;
};

const logger = { debug() {}, info() {}, warn() {}, error() {}, trace() {}, isDebugEnabled: () => false };

async function pluginClass() {
  let mod;
  try {
    mod = await import(REPORTER);
  } catch (e) {
    assert.fail(`NotImplemented: stryker-progress-reporter.mjs is not there yet (${e.code})`);
  }
  const plugin = (mod.strykerPlugins ?? []).find((p) => p.name === 'gate-progress');
  assert.ok(plugin, 'the module exports strykerPlugins with a reporter named gate-progress');
  assert.ok(plugin.injectableClass, 'plugin declared by declareClassPlugin (injectableClass)');
  return plugin.injectableClass;
}

// Run `fn` with the variables set; undefined unsets.
async function withEnv(vars, fn) {
  const saved = {};
  for (const [k, v] of Object.entries(vars)) {
    saved[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    return await fn();
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

const HEADER = {
  format: 1,
  root: '/tmp/fixture-root',
  item: 'item-x',
  window: { round: 1, from: 'abc', rewinds: 0, toBase: 'def', mode: '--pending' },
  tree: 'tree1',
  configHash: 'cfg1',
  strykerVersions: { server: '10.1.1' },
  plan: { server: [] },
};
const entry = (i) => ({
  key: `k${String(i).padStart(4, '0')}`.padEnd(64, '0'),
  pkg: 'server',
  file: `src/f${i}.ts`,
  location: { start: { line: i + 1, column: 1 }, end: { line: i + 1, column: 5 } },
  mutatorName: 'ConditionalExpression',
  replacement: 'true',
  status: 'Killed',
  statusReason: null,
  static: false,
  testsCompleted: 1,
  killedBy: ['src/a.spec.ts › tag'],
  coveredBy: ['src/a.spec.ts › tag'],
  duration: 5,
  pass: 1,
});
const seed = (file, n) => writeFileSync(file, JSON.stringify({ ...HEADER, entries: Array.from({ length: n }, (_, i) => entry(i)) }));
const readBack = (file) => JSON.parse(readFileSync(file, 'utf8'));

const nameOf = (full) => {
  const at = full.indexOf(' › ');
  return { fileName: full.slice(0, at), name: full.slice(at + 3) };
};
function dryRun(names) {
  return { result: { status: 'Complete', tests: names.map((n, i) => ({ id: `t${i + 1}`, ...nameOf(n) })) } };
}
function mutantResult({ status, killed = [], replacement = 'true', i = 900, names }) {
  return {
    id: String(i),
    fileName: 'src/a.ts',
    mutatorName: 'ConditionalExpression',
    replacement,
    location: { start: { line: 3, column: 1 }, end: { line: 3, column: 9 } },
    status,
    statusReason: undefined,
    static: false,
    testsCompleted: killed.length || 1,
    coveredBy: names.map((_, k) => `t${k + 1}`),
    killedBy: killed.map((n) => `t${names.indexOf(n) + 1}`),
    duration: 12,
  };
}

// Feed one judged mutant through a fresh reporter instance.
async function judge(file, pass, { status, killed, replacement, names }) {
  const Reporter = await pluginClass();
  await withEnv({ GATE_MUTATE_PROGRESS: file, GATE_MUTATE_PASS: String(pass) }, async () => {
    const r = new Reporter(logger);
    r.onDryRunCompleted?.(dryRun(names));
    await r.onMutantTested(mutantResult({ status, killed, replacement, names }));
    await r.onAllMutantsTested?.([]);
  });
}

const count = (text) => (/(\d+) entradas?/.exec(text) ? Number(/(\d+) entradas?/.exec(text)[1]) : 0);
const jsonCell = (text, name) => {
  const m = new RegExp('`' + name + '` `(.*?)`(?:,| e |$)').exec(text);
  return m ? JSON.parse(m[1]) : undefined;
};

for (const row of specRows('premutate-server-rapido', 'AC-11')) {
  const title = `AC-11.${row.ex}: ${row.evento} — ${row['estado do arquivo']}`;
  const ev = row.evento;
  const before = row['estado do arquivo'];
  const after_ = row['esperado: arquivo depois'];

  if (row.ex === 'e') {
    test(title, async () => {
      const d = dir();
      const Reporter = await pluginClass();
      const names = ['src/a.spec.ts › tag'];
      await withEnv({ GATE_MUTATE_PROGRESS: undefined, GATE_MUTATE_PASS: '1' }, async () => {
        const r = new Reporter(logger);
        r.onDryRunCompleted?.(dryRun(names));
        await r.onMutantTested(mutantResult({ status: 'Killed', killed: names, names }));
      });
      assert.deepEqual(readdirSync(d), [], 'no file anywhere in the scratch dir');
    });
    continue;
  }

  if (row.ex === 'f') {
    test(title, async () => {
      const file = join(dir(), 'mutate-progress.json');
      const Reporter = await pluginClass();
      const plans = Array.from({ length: 486 }, (_, i) => ({
        plan: 'Run',
        mutant: {
          id: String(i),
          fileName: `src/f${i % 20}.ts`,
          mutatorName: 'ConditionalExpression',
          replacement: 'true',
          location: { start: { line: i + 1, column: 1 }, end: { line: i + 1, column: 5 } },
          static: false,
        },
        runOptions: {},
      }));
      await withEnv({ GATE_MUTATE_PROGRESS: file, GATE_MUTATE_PASS: '1' }, async () => {
        const r = new Reporter(logger);
        await r.onMutationTestingPlanReady({ mutantPlans: plans });
      });
      assert.ok(existsSync(file), 'the plan alone creates the file (header + plan)');
      const got = readBack(file);
      assert.equal(got.format, 1);
      const keys = Object.values(got.plan).flat();
      assert.equal(keys.length, 486, 'plan carries 486 keys');
      assert.equal(new Set(keys).size, 486, 'keys are distinct');
      assert.ok(keys.every((k) => /^[0-9a-f]{64}$/.test(k)), 'key = sha256 hex');
      assert.deepEqual(got.entries, []);
    });
    continue;
  }

  if (row.ex === 'd') {
    test(title, async () => {
      const file = join(dir(), 'mutate-progress.json');
      seed(file, 5);
      const original = readBack(file).entries;
      const child = `
        const { strykerPlugins } = await import(${JSON.stringify(REPORTER)});
        const C = strykerPlugins.find((p) => p.name === 'gate-progress').injectableClass;
        const r = new C({ debug() {}, info() {}, warn() {}, error() {}, trace() {} });
        r.onDryRunCompleted?.({ result: { status: 'Complete', tests: [{ id: 't1', name: 'tag', fileName: 'src/a.spec.ts' }] } });
        for (let i = 0; ; i++) {
          await r.onMutantTested({ id: String(i), fileName: 'src/a.ts', mutatorName: 'M', replacement: 'x' + i,
            location: { start: { line: i + 1, column: 1 }, end: { line: i + 1, column: 2 } },
            status: 'Killed', static: false, testsCompleted: 1, coveredBy: ['t1'], killedBy: ['t1'], duration: 1 });
        }`;
      for (let round = 0; round < 4; round++) {
        const p = spawn(process.execPath, ['--input-type=module', '-e', child], {
          env: { ...process.env, GATE_MUTATE_PROGRESS: file, GATE_MUTATE_PASS: '1', NODE_TEST_CONTEXT: '' },
          stdio: 'ignore',
        });
        const gone = new Promise((r) => p.on('exit', r));
        await new Promise((r) => setTimeout(r, 400 + round * 150));
        p.kill('SIGKILL');
        await gone;
        let parsed;
        assert.doesNotThrow(() => (parsed = readBack(file)), 'the file is readable JSON after the kill');
        assert.ok(parsed.entries.length >= 5, 'no entry lost');
        assert.deepEqual(parsed.entries.slice(0, 5), original, 'the 5 entries are intact');
      }
    });
    continue;
  }

  if (row.ex === 'i') {
    test(title, async () => {
      const d = dir();
      const file = join(d, 'mutate-progress.json');
      seed(file, 2);
      writeFileSync(`${file}.tmp`, '{"format":1,"entr');
      await judge(file, 1, { status: 'Killed', killed: ['src/a.spec.ts › tag'], names: ['src/a.spec.ts › tag'] });
      assert.equal(readBack(file).entries.length, count(after_));
      for (const n of readdirSync(d)) {
        if (n !== 'mutate-progress.json') assert.notEqual(readFileSync(join(d, n), 'utf8'), '{"format":1,"entr', `stale temp ${n} was replaced`);
      }
    });
    continue;
  }

  if (row.ex === 'j') {
    test(title, async () => {
      const file = join(dir(), 'mutate-progress.json');
      seed(file, 2);
      const original = readFileSync(file, 'utf8');
      // The temp copy is a symlink to /dev/full: writing it fails with ENOSPC.
      symlinkSync('/dev/full', `${file}.tmp`);
      await assert.doesNotReject(
        () => judge(file, 1, { status: 'Killed', killed: ['src/a.spec.ts › tag'], names: ['src/a.spec.ts › tag'] }),
        'Stryker keeps going'
      );
      assert.equal(readFileSync(file, 'utf8'), original, 'the 2 entries stay as they were (entry lost)');
      assert.equal(readBack(file).entries.length, count(after_));
    });
    continue;
  }

  // a, b, c, g, h — one judged mutant through a fresh reporter instance.
  test(title, async () => {
    const file = join(dir(), 'mutate-progress.json');
    const had = count(before);
    if (!/sem arquivo/.test(before)) seed(file, had);
    const original = existsSync(file) ? readBack(file).entries : [];
    const status = /`(Killed|Survived)`/.exec(ev)[1];
    const pass = Number(/passada (\d)/.exec(ev)?.[1] ?? 1);
    const wantKilledBy = jsonCell(after_, 'killedBy');
    const named = /por `([^`]+ › [^`]+)`/.exec(ev)?.[1];
    const killed = status === 'Killed' ? (wantKilledBy ?? [named ?? 'src/a.spec.ts › tag']) : [];
    const names = killed.length ? killed : ['src/a.spec.ts › tag'];
    const replacement = /`replacement` `(.*)`/.exec(ev) ? JSON.parse(/`replacement` `(.*)`/.exec(ev)[1]) : 'true';
    await judge(file, pass, { status, killed, replacement, names });
    const got = readBack(file);
    assert.equal(got.entries.length, count(after_), 'entries after');
    assert.deepEqual(got.entries.slice(0, original.length), original, 'earlier entries intact');
    const mine = got.entries[got.entries.length - 1];
    assert.equal(mine.status, status);
    assert.equal(mine.pass, pass);
    assert.deepEqual(mine.killedBy, killed);
    assert.equal(mine.replacement, replacement);
    assert.equal(mine.file, 'src/a.ts');
    assert.match(mine.key, /^[0-9a-f]{64}$/);
    assert.equal(typeof mine.duration, 'number');
    assert.deepEqual(mine.coveredBy, names);
    const r = jsonCell(after_, 'replacement');
    if (r !== undefined) assert.equal(mine.replacement, r);
    if (row.ex === 'h') {
      assert.equal(mine.killedBy[0], 'src/a.spec.ts › aceita "ç" ✓');
      assert.equal(mine.replacement, 'a"b\n—');
    }
    for (const k of ['mutatorName', 'location', 'statusReason', 'static', 'testsCompleted', 'pkg']) assert.ok(k in mine, `entry has ${k}`);
  });
}

test('AC-11 key: an entry has the key its plan listed (same identity)', async () => {
  const file = join(dir(), 'mutate-progress.json');
  const Reporter = await pluginClass();
  const names = ['src/a.spec.ts › tag'];
  const res = mutantResult({ status: 'Killed', killed: names, names });
  await withEnv({ GATE_MUTATE_PROGRESS: file, GATE_MUTATE_PASS: '1' }, async () => {
    const r = new Reporter(logger);
    r.onDryRunCompleted?.(dryRun(names));
    await r.onMutationTestingPlanReady({
      mutantPlans: [
        {
          plan: 'Run',
          mutant: { id: res.id, fileName: res.fileName, mutatorName: res.mutatorName, replacement: res.replacement, location: res.location, static: false },
          runOptions: {},
        },
      ],
    });
    await r.onMutantTested(res);
  });
  const got = readBack(file);
  assert.deepEqual(Object.values(got.plan).flat(), [got.entries[0].key]);
});

test('premutate-server-rapido AC-11: with GATE_MUTATE_PROGRESS set the Stryker options carry the gate-progress reporter and its plugin', async () => {
  const { gateReporterOptions } = await import(join(HERE, 'stryker-gate-options.mjs'));
  const on = gateReporterOptions({ GATE_MUTATE_PROGRESS: '/tmp/x/mutate-progress.json' });
  assert.deepEqual(on.reporters, ['json', 'clear-text', 'gate-progress']);
  assert.deepEqual(on.appendPlugins, [REPORTER]);
  const off = gateReporterOptions({});
  assert.deepEqual(off.reporters, ['json', 'clear-text']);
  assert.ok(!('appendPlugins' in off), 'no plugin without the progress file');
});

test('premutate-server-rapido AC-11: a mutant reported twice in one pass leaves one entry for that key and pass', async () => {
  const file = join(dir(), 'mutate-progress.json');
  const names = ['src/a.spec.ts › tag'];
  await judge(file, 1, { status: 'Survived', killed: [], names });
  await judge(file, 1, { status: 'Killed', killed: names, names });
  const got = readBack(file).entries.filter((e) => e.file === 'src/a.ts' && e.pass === 1);
  assert.equal(got.length, 1, `one entry for the key in pass 1: ${JSON.stringify(got.map((e) => e.status))}`);
  assert.equal(got[0].status, 'Killed', 'the later report stands');
  await judge(file, 2, { status: 'Killed', killed: names, names });
  const both = readBack(file).entries.filter((e) => e.file === 'src/a.ts');
  assert.deepEqual(both.map((e) => e.pass).sort(), [1, 2], 'another pass keeps its own entry');
});

// ------------------------------------------- premutate-server-rapido: the forms Stryker 10.1.1 really uses
// The plan hands the reporter Stryker's own mutant (zero-based position); a judged mutant comes through
// MutationTestReportHelper in report form (`toSchemaLocation`, one-based); the dry run names test files
// by absolute path, while the report's `testFiles` keys are package-relative.
import { spawnSync } from 'node:child_process';

test('premutate-server-rapido AC-11: a mutant Stryker plans and then reports keeps its plan key and report position, so progressPlan resumes it', async () => {
  const core = join(HERE, '..', '..', 'packages', 'contracts', 'node_modules', '@stryker-mutator', 'core', 'dist', 'src');
  const { MutantTestPlanner } = await import(join(core, 'mutants', 'mutant-test-planner.js'));
  const { MutationTestReportHelper } = await import(join(core, 'reporters', 'mutation-test-report-helper.js'));
  const { progressPlan } = await import(join(HERE, 'gate-mutate.mjs'));
  const Reporter = await pluginClass();
  const file = join(dir(), 'mutate-progress.json');
  await withEnv({ GATE_MUTATE_PROGRESS: file, GATE_MUTATE_PASS: '1' }, async () => {
    const reporter = new Reporter(logger);
    // What the instrumenter hands the planner: positions zero-based.
    const mutant = { id: '0', fileName: '/x/server/src/a.ts', mutatorName: 'StringLiteral', replacement: '""', location: { start: { line: 0, column: 20 }, end: { line: 0, column: 25 } } };
    const planner = { options: { disableBail: true, timeoutMS: 0, timeoutFactor: 1 }, timeOverheadMS: 0, testCoverage: { hitsByMutantId: new Map() }, sandbox: { sandboxFileFor: (f) => f } };
    const runPlan = MutantTestPlanner.prototype.createMutantRunPlan.call(planner, mutant, { netTime: 1, testFilter: ['1'], isStatic: false, coveredBy: ['1'] });
    await reporter.onMutationTestingPlanReady({ mutantPlans: [runPlan] });
    const helper = Object.assign(Object.create(MutationTestReportHelper.prototype), { reporter, partialResults: [] });
    helper.reportMutantRunResult(runPlan.mutant, { status: 'killed', nrOfTests: 1, killedBy: ['1'], duration: 1, failureMessage: 'x' });
    await reporter.wrapUp?.();
  });
  const saved = readBack(file);
  const [key] = Object.values(saved.plan).flat();
  assert.deepEqual(saved.entries.map((e) => e.key), [key], 'the entry key is the plan key');
  assert.deepEqual(saved.mutants[key].location, { start: { line: 1, column: 21 }, end: { line: 1, column: 26 } }, 'the plan position is written in report form');
  assert.deepEqual(saved.mutants[key].location, saved.entries[0].location, 'plan and entry name the same position');
  const now = { root: '/r', item: 'i', window: { round: 1, from: 'f', rewinds: 0, toBase: null, mode: '--pending' }, tree: 't', configHash: 'h', strykerVersions: {} };
  const decided = progressPlan({ progress: { ...saved, ...now }, current: { ...now, plan: saved.plan } });
  assert.equal(decided.resume?.length, 1, `the judged mutant is resumed, not discarded: ${JSON.stringify(decided)}`);
});

test('premutate-server-rapido AC-11: killedBy and coveredBy name a test by its package-relative file, as the report testFiles key it', async () => {
  const file = join(dir(), 'mutate-progress.json');
  const Reporter = await pluginClass();
  await withEnv({ GATE_MUTATE_PROGRESS: file, GATE_MUTATE_PASS: '1' }, async () => {
    const r = new Reporter(logger);
    r.onDryRunCompleted({ result: { status: 'Complete', tests: [{ id: 't1', name: 'tag', fileName: join(process.cwd(), 'src', 'a.spec.ts') }] } });
    await r.onMutantTested(mutantResult({ status: 'Killed', killed: ['only'], names: ['only'] }));
  });
  const [e] = readBack(file).entries;
  assert.deepEqual(e.killedBy, ['src/a.spec.ts › tag']);
  assert.deepEqual(e.coveredBy, ['src/a.spec.ts › tag']);
});

test('premutate-server-rapido AC-11: mutants reported in one burst are all in the file once wrapUp resolves', async () => {
  const file = join(dir(), 'mutate-progress.json');
  seed(file, 3);
  const Reporter = await pluginClass();
  const names = ['src/a.spec.ts › tag'];
  await withEnv({ GATE_MUTATE_PROGRESS: file, GATE_MUTATE_PASS: '1' }, async () => {
    const r = new Reporter(logger);
    r.onDryRunCompleted(dryRun(names));
    for (let i = 0; i < 400; i++) r.onMutantTested({ ...mutantResult({ status: 'Killed', killed: names, names, replacement: `r${i}` }), id: String(i) });
    await r.wrapUp();
  });
  const got = readBack(file).entries;
  assert.equal(got.length, 403, 'the 3 earlier entries and the 400 of the burst');
  assert.equal(new Set(got.slice(3).map((e) => e.replacement)).size, 400, 'one entry per mutant');
});

test('premutate-server-rapido AC-11: a Stryker ended by a stop (process.exit from its signal handler) keeps every mutant it reported', () => {
  const file = join(dir(), 'mutate-progress.json');
  seed(file, 2);
  const child = `
    const { strykerPlugins } = await import(${JSON.stringify(REPORTER)});
    const C = strykerPlugins.find((p) => p.name === 'gate-progress').injectableClass;
    const r = new C({ debug() {}, info() {}, warn() {}, error() {}, trace() {} });
    r.onDryRunCompleted({ result: { status: 'Complete', tests: [{ id: 't1', name: 'tag', fileName: 'src/a.spec.ts' }] } });
    for (let i = 0; i < 300; i++) {
      r.onMutantTested({ id: String(i), fileName: 'src/a.ts', mutatorName: 'M', replacement: 'x' + i,
        location: { start: { line: i + 1, column: 1 }, end: { line: i + 1, column: 2 } },
        status: 'Killed', static: false, testsCompleted: 1, coveredBy: ['t1'], killedBy: ['t1'], duration: 1 });
    }
    process.exit(143);`;
  const p = spawnSync(process.execPath, ['--input-type=module', '-e', child], {
    env: { ...process.env, GATE_MUTATE_PROGRESS: file, GATE_MUTATE_PASS: '1', NODE_TEST_CONTEXT: '' },
    encoding: 'utf8',
  });
  assert.equal(p.status, 143, p.stderr);
  assert.equal(readBack(file).entries.length, 302, 'the 2 earlier entries and the 300 reported before the stop');
});
