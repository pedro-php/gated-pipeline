// premutate-server-rapido AC-11 / R-2: every judged mutant is durable the moment it is reported, also in a
// later Stryker process that loads the file (pass 2 group, next package), and an in-place write that fails
// halfway leaves the file whole. Spec: "grava no arquivo, a cada mutante julgado"; Falha "um arquivo meio
// escrito derruba a retomada".
// Run: env -u NODE_TEST_CONTEXT node --test .claude/hooks/stryker-progress-reporter-durable.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = process.env.HOOKS_DIR ?? dirname(fileURLToPath(import.meta.url));
const REPORTER = join(HERE, 'stryker-progress-reporter.mjs');
const temps = [];
after(() => temps.forEach((d) => rmSync(d, { recursive: true, force: true })));
const dir = () => {
  const d = mkdtempSync(join(tmpdir(), 'gp-durable-'));
  temps.push(d);
  return d;
};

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

// A child Stryker-like process: loads the file, reports `count` mutants, then ends as `end` says.
const child = (count, end) => `
  process.on('SIGXFSZ', () => {});
  const { strykerPlugins } = await import(${JSON.stringify(REPORTER)});
  const C = strykerPlugins.find((p) => p.name === 'gate-progress').injectableClass;
  const r = new C({ debug() {}, info() {}, warn(m) { process.stdout.write(m + '\\n'); }, error() {}, trace() {} });
  r.onDryRunCompleted({ result: { status: 'Complete', tests: [{ id: 't1', name: 'tag', fileName: 'src/a.spec.ts' }] } });
  for (let i = 0; i < ${count}; i++) {
    r.onMutantTested({ id: String(i), fileName: 'src/a.ts', mutatorName: 'M', replacement: 'x' + i,
      location: { start: { line: i + 1, column: 1 }, end: { line: i + 1, column: 2 } },
      status: 'Killed', static: false, testsCompleted: 1, coveredBy: ['t1'], killedBy: ['t1'], duration: 1 });
  }
  ${end}`;

test('premutate-server-rapido AC-11: a later Stryker process that loads the file keeps each mutant it judges through a SIGKILL', () => {
  const file = join(dir(), 'mutate-progress.json');
  writeFileSync(file, JSON.stringify({ ...HEADER, entries: Array.from({ length: 490 }, (_, i) => entry(i)) }));
  const p = spawnSync(process.execPath, ['--input-type=module', '-e', child(5, "process.kill(process.pid, 'SIGKILL');")], {
    env: { ...process.env, GATE_MUTATE_PROGRESS: file, GATE_MUTATE_PASS: '2', NODE_TEST_CONTEXT: '' },
    encoding: 'utf8',
  });
  assert.equal(p.signal, 'SIGKILL', p.stderr);
  const got = JSON.parse(readFileSync(file, 'utf8')).entries;
  assert.equal(got.length, 495, 'the 490 earlier entries and the 5 judged before the kill');
  assert.deepEqual(got.slice(0, 490), Array.from({ length: 490 }, (_, i) => entry(i)), 'the 490 intact');
  assert.deepEqual(got.slice(490).map((e) => [e.replacement, e.pass]), [0, 1, 2, 3, 4].map((i) => ['x' + i, 2]));
});

test('premutate-server-rapido AC-11: an in-place write cut short (file size limit) leaves the file whole with the entries written before it', () => {
  const file = join(dir(), 'mutate-progress.json');
  writeFileSync(file, JSON.stringify({ ...HEADER, entries: [] }));
  // Room for about 3.5 entries past the header: the 4th in-place write is cut halfway by RLIMIT_FSIZE.
  const one = JSON.stringify({ ...entry(0), key: 'f'.repeat(64), file: 'src/a.ts', mutatorName: 'M', replacement: 'x0', location: { start: { line: 1, column: 1 }, end: { line: 1, column: 2 } } }).length + 40;
  const limit = statSync(file).size + Math.floor(one * 3.5);
  const p = spawnSync('prlimit', [`--fsize=${limit}`, process.execPath, '--input-type=module', '-e', child(8, '')], {
    env: { ...process.env, GATE_MUTATE_PROGRESS: file, GATE_MUTATE_PASS: '1', NODE_TEST_CONTEXT: '' },
    encoding: 'utf8',
  });
  assert.equal(p.status, 0, p.stderr);
  assert.match(p.stdout, /progress write failed: EFBIG/, 'the failed write is reported, Stryker goes on');
  let got;
  assert.doesNotThrow(() => (got = JSON.parse(readFileSync(file, 'utf8')).entries), 'the file is readable JSON');
  assert.ok(got.length >= 1 && got.length < 8, `some entries written, the rest lost: ${got.length}`);
  assert.deepEqual(
    got.map((e) => e.replacement),
    Array.from({ length: got.length }, (_, i) => 'x' + i),
    'the entries before the failed write, in order'
  );
});

const { existsSync, mkdirSync, readdirSync, renameSync } = await import('node:fs');
const FILE_NAME = 'mutate-progress.json';
const judged = (i) => ({
  id: String(i),
  fileName: 'src/a.ts',
  mutatorName: 'M',
  replacement: 'x' + i,
  location: { start: { line: i + 1, column: 1 }, end: { line: i + 1, column: 2 } },
  status: 'Killed',
  static: false,
  testsCompleted: 1,
  coveredBy: ['t1'],
  killedBy: ['t1'],
  duration: 1,
});
const mineIn = (file) => JSON.parse(readFileSync(file, 'utf8')).entries.map((e) => e.replacement).filter((r) => r.startsWith('x'));

// A child that dies by SIGKILL in the middle of its k-th write to a file, half of it written (the kernel cuts a
// write so when a SIGKILL is pending), whether the reporter writes through fs.writeSync or fs.writeFileSync. It
// gives the plan, reports 4 mutants (stderr `returned i` after each) and is SIGKILLed after the last.
const cutChild = (k) => `
  import { createRequire, syncBuiltinESMExports } from 'node:module';
  const fs = createRequire(import.meta.url)('node:fs');
  const realWrite = fs.writeSync;
  const realWriteFile = fs.writeFileSync;
  let n = 0;
  let inner = false;
  const half = (d) => d.slice(0, Math.max(1, d.length >> 1));
  const die = () => { process.stderr.write('cut\\n'); process.kill(process.pid, 'SIGKILL'); };
  fs.writeSync = (fd, buf, ...rest) => {
    if (!inner && fd > 2 && ++n === ${k}) {
      if (typeof buf === 'string') realWrite(fd, half(buf), ...rest);
      else {
        const off = rest[0] ?? 0;
        const len = rest[1] ?? buf.length - off;
        realWrite(fd, buf, off, Math.max(1, len >> 1), rest[2] ?? null);
      }
      die();
    }
    return realWrite(fd, buf, ...rest);
  };
  fs.writeFileSync = (file, data, ...rest) => {
    if (inner || (typeof file === 'number' && file <= 2)) return realWriteFile(file, data, ...rest);
    inner = true;
    try {
      if (++n === ${k}) {
        realWriteFile(file, half(typeof data === 'string' ? data : Buffer.from(data)), ...rest);
        die();
      }
      return realWriteFile(file, data, ...rest);
    } finally {
      inner = false;
    }
  };
  syncBuiltinESMExports();
  const { strykerPlugins } = await import(${JSON.stringify(REPORTER)});
  const C = strykerPlugins.find((p) => p.name === 'gate-progress').injectableClass;
  const r = new C({ debug() {}, info() {}, warn(m) { process.stderr.write(m + '\\n'); }, error() {}, trace() {} });
  r.onDryRunCompleted({ result: { status: 'Complete', tests: [{ id: 't1', name: 'tag', fileName: 'src/a.spec.ts' }] } });
  r.onMutationTestingPlanReady({ mutantPlans: [0, 1, 2, 3].map((i) => ({ plan: 'Run', mutant: { id: String(i), fileName: 'src/a.ts',
    mutatorName: 'M', replacement: 'x' + i, location: { start: { line: i, column: 0 }, end: { line: i, column: 1 } } } })) });
  const judged = ${judged.toString()};
  for (let i = 0; i < 4; i++) {
    r.onMutantTested(judged(i));
    process.stderr.write('returned ' + (i + 1) + '\\n');
  }
  process.stderr.write('done\\n');
  process.kill(process.pid, 'SIGKILL');`;

test('premutate-server-rapido AC-11: a SIGKILL that cuts any write halfway leaves the file whole, with every mutant whose report returned', () => {
  const seeded = [0, 1, 2].map((i) => entry(i));
  let cuts = 0;
  for (let k = 1; k <= 14; k++) {
    const file = join(dir(), FILE_NAME);
    writeFileSync(file, JSON.stringify({ ...HEADER, entries: seeded }));
    const p = spawnSync(process.execPath, ['--input-type=module', '-e', cutChild(k)], {
      env: { ...process.env, GATE_MUTATE_PROGRESS: file, GATE_MUTATE_PASS: '1', NODE_TEST_CONTEXT: '' },
      encoding: 'utf8',
    });
    assert.equal(p.signal, 'SIGKILL', `k=${k}: ${p.stderr}`);
    if (/^cut$/m.test(p.stderr)) cuts++;
    const returned = Math.max(0, ...[...p.stderr.matchAll(/^returned (\d+)$/gm)].map((m) => Number(m[1])));
    let doc;
    assert.doesNotThrow(() => (doc = JSON.parse(readFileSync(file, 'utf8'))), `k=${k}: the file is whole JSON after the cut write`);
    assert.deepEqual(doc.entries.slice(0, 3), seeded, `k=${k}: the earlier entries intact`);
    const mine = doc.entries.slice(3).map((e) => e.replacement);
    assert.deepEqual(mine, Array.from({ length: mine.length }, (_, i) => 'x' + i), `k=${k}: in order, none twice`);
    assert.ok(mine.length >= returned, `k=${k}: every mutant whose report returned is in the file (${mine.length} of ${returned})`);
    assert.ok(mine.length <= returned + 1, `k=${k}: at most the one being reported besides (${mine.length} for ${returned})`);
  }
  // One write at least for the plan and for each of the 4 mutants: each could be cut.
  assert.ok(cuts >= 5, `the kill cut a write of the reporter in ${cuts} children`);
});

test('premutate-server-rapido AC-11: a file another writer changed, or whose companions went, is written whole again with every mutant this process judged', async () => {
  const { strykerPlugins } = await import(REPORTER);
  const C = strykerPlugins.find((p) => p.name === 'gate-progress').injectableClass;
  const other = JSON.stringify({ ...HEADER, entries: [entry(900)] });
  const meddles = [
    ['replaced through a rename', (file) => (writeFileSync(`${file}.other`, other), renameSync(`${file}.other`, file))],
    ['rewritten in place', (file) => writeFileSync(file, other)],
    ['every name beside it removed', (file) => readdirSync(dirname(file)).filter((n) => n !== FILE_NAME).forEach((n) => rmSync(join(dirname(file), n)))],
  ];
  const saved = { file: process.env.GATE_MUTATE_PROGRESS, pass: process.env.GATE_MUTATE_PASS };
  try {
    for (const [how, meddle] of meddles) {
      const file = join(dir(), FILE_NAME);
      writeFileSync(file, JSON.stringify({ ...HEADER, entries: [] }));
      process.env.GATE_MUTATE_PROGRESS = file;
      process.env.GATE_MUTATE_PASS = '1';
      const r = new C({ debug() {}, info() {}, warn() {}, error() {}, trace() {} });
      r.onDryRunCompleted({ result: { status: 'Complete', tests: [{ id: 't1', name: 'tag', fileName: 'src/a.spec.ts' }] } });
      for (const i of [0, 1, 2]) await r.onMutantTested(judged(i));
      meddle(file);
      for (const i of [3, 4, 5]) {
        await r.onMutantTested(judged(i));
        assert.deepEqual(mineIn(file), Array.from({ length: i + 1 }, (_, j) => 'x' + j), `${how}: every mutant judged so far, after x${i}`);
      }
      await r.wrapUp();
    }
  } finally {
    for (const [k, v] of [['GATE_MUTATE_PROGRESS', saved.file], ['GATE_MUTATE_PASS', saved.pass]]) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test('premutate-server-rapido AC-11: what a killed writer left beside the file is replaced on the first write, and the end of the run leaves the file alone', async () => {
  const { strykerPlugins } = await import(REPORTER);
  const C = strykerPlugins.find((p) => p.name === 'gate-progress').injectableClass;
  const d = dir();
  const file = join(d, FILE_NAME);
  const start = JSON.stringify({ ...HEADER, entries: [entry(0)] });
  writeFileSync(file, start);
  // A broken temp copy, a broken shadow and a shadow that is a second name of the file (a kill between the link
  // and the rename leaves that).
  const broken = '{"format":1,"entr';
  writeFileSync(`${file}.tmp`, broken);
  writeFileSync(`${file}.shadow-b`, broken);
  const { linkSync } = await import('node:fs');
  linkSync(file, `${file}.shadow-a`);
  const left = [
    [`${file}.tmp`, broken],
    [`${file}.shadow-a`, start],
    [`${file}.shadow-b`, broken],
  ];
  const saved = { file: process.env.GATE_MUTATE_PROGRESS, pass: process.env.GATE_MUTATE_PASS };
  try {
    process.env.GATE_MUTATE_PROGRESS = file;
    process.env.GATE_MUTATE_PASS = '1';
    const r = new C({ debug() {}, info() {}, warn() {}, error() {}, trace() {} });
    r.onDryRunCompleted({ result: { status: 'Complete', tests: [{ id: 't1', name: 'tag', fileName: 'src/a.spec.ts' }] } });
    await r.onMutantTested(judged(0));
    for (const [name, bytes] of left) {
      assert.ok(!existsSync(name) || readFileSync(name, 'utf8') !== bytes, `${name.slice(d.length + 1)}: the leftover is gone or replaced after the first write`);
    }
    for (const i of [1, 2]) await r.onMutantTested(judged(i));
    const doc = JSON.parse(readFileSync(file, 'utf8'));
    assert.deepEqual(doc.entries[0], entry(0), 'the entry the file had is kept');
    assert.deepEqual(mineIn(file), ['x0', 'x1', 'x2'], 'and the 3 judged after it');
    await r.wrapUp();
    assert.deepEqual(readdirSync(d), [FILE_NAME], 'after the run only the progress file is left');
  } finally {
    for (const [k, v] of [['GATE_MUTATE_PROGRESS', saved.file], ['GATE_MUTATE_PASS', saved.pass]]) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test('premutate-server-rapido AC-12: a gate-mutate run that ends with exit 0 or 1 removes, with the progress file, the shadows a killed reporter left beside it', async (t) => {
  const kit = await import(join(HERE, 'gate-mutate-resume-kit.mjs'));
  const { cleanupAll } = await import(join(HERE, 'gate-mutate-split-kit.mjs'));
  t.after(() => {
    kit.cleanup();
    cleanupAll();
  });
  const sc = kit.scene({ a: 3 });
  const progress = kit.progressPath(sc.root);
  mkdirSync(dirname(progress), { recursive: true });
  const shadows = [`${progress}.shadow-a`, `${progress}.shadow-b`];
  for (const s of shadows) writeFileSync(s, '{"format":1,"entr');
  const res = kit.runGate(sc.root, kit.plan({ mutants: { 'src/a.ts': kit.mutantsOf(kit.range(1, 3), { T: 7 }) }, tests: kit.TESTS }));
  assert.ok(res.status === 0 || res.status === 1, `the run ends 0 or 1, not ${res.status}: ${res.stderr.slice(-500)}${res.stdout.slice(0, 300)}`);
  assert.ok(res.calls.length > 0, 'Stryker ran');
  assert.ok(!existsSync(progress), 'the progress file is deleted');
  assert.deepEqual(shadows.filter((s) => existsSync(s)), [], 'and so are the shadows beside it');
});
