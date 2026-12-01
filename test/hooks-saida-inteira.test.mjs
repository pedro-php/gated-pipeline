// Fix gate-mutate-stdout-cortado — the hooks that print a result and end
// deliver all of it through a pipe: `wf round premutate` records and relays the
// whole gate-mutate JSON (AC-5), each printing hook keeps its whole output and
// exit code above the size that used to be cut (AC-6), and heavy-slot releases
// its slot before waiting for a stalled reader (AC-8). Big outputs are made at
// test time (fake Stryker, padding files, generated docs) — no big fixtures.
// Run: node --test .claude/hooks/hooks-saida-inteira.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync, readFileSync, openSync, closeSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import {
  makeRepo,
  mutationRepo,
  wf,
  write,
  featureDoc,
  approveSpec,
  walkToValidation,
  openRound,
  FIXTURE_WAIVER,
  recordLots,
} from './test-kit.mjs';
import { scrubEnv, killAll, childEnv, tmp, gitRepo, entriesOf, readQueue, legacyItem, sleep } from './heavy-kit.mjs';
import { snapshotTree } from './gate-diff.mjs';

const HOOKS = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const { specRows } = require('../../spec-rows/load.cjs');

scrubEnv();
after(killAll);

const num = (s) => Number(String(s).replace(/[\s  ]/g, ''));
const STACK = /Unhandled 'error'|EPIPE|^\s+at /m;
const tail = (s) => (s.length > 600 ? `…${s.slice(-600)}` : s);
// "~2 000 000 bytes, …" → 2000000.
const bytesIn = (text) => {
  const m = /([\d][\d\s  ]*?)\s*bytes/.exec(text);
  if (!m) throw new Error(`no byte count in "${text}"`);
  return num(m[1]);
};

function hookEnv(root, extra = {}) {
  const env = childEnv({
    CLAUDE_CODE_SESSION_ID: 's-1',
    CLAUDE_CODE_CHILD_SESSION: '',
    GATE_STRYKER_CMD: root ? join(root, 'fake-stryker.mjs') : undefined,
    HOOK_FLUSH_TIMEOUT_MS: undefined,
    ...extra,
  });
  return env;
}

// Deterministic, order-sensitive ASCII content of exactly n bytes.
function pattern(n, tag) {
  const parts = [];
  let len = 0;
  for (let i = 0; len < n; i++) {
    const line = `${tag}${String(i).padStart(9, '0')}\n`;
    parts.push(line);
    len += line.length;
  }
  return parts.join('').slice(0, n);
}

const READ = { mode: 'read' };
const STALL = { mode: 'stall' };
const closeAfter = (bytes) => ({ mode: 'close', after: bytes });

// Run `node <script> …args` with both pipes handled concurrently: read to the
// end (a little slower than the writer, like a real consumer), close after N
// bytes, or stall. Resolves once the process ended or was killed at limitMs.
function runPiped(script, args, { cwd, env, out = READ, err = READ, limitMs = 120000, onSpawn } = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [script, ...args], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
    const got = { out: [], err: [] };
    const handle = (stream, how, key) => {
      stream.on('error', () => {});
      if (how.mode === 'stall') {
        stream.pause();
        return;
      }
      let n = 0;
      stream.on('data', (d) => {
        got[key].push(d);
        n += d.length;
        if (how.mode === 'close' && n >= how.after) {
          stream.destroy();
          return;
        }
        stream.pause();
        setTimeout(() => stream.resume(), 1);
      });
    };
    handle(child.stdout, out, 'out');
    handle(child.stderr, err, 'err');
    if (onSpawn) onSpawn(child, got);
    let killed = false;
    const timer = setTimeout(() => {
      killed = true;
      child.kill('SIGKILL');
    }, limitMs);
    child.once('close', (code, signal) => {
      clearTimeout(timer);
      resolve({
        code,
        signal,
        killed,
        out: Buffer.concat(got.out).toString('utf8'),
        err: Buffer.concat(got.err).toString('utf8'),
      });
    });
  });
}

// The same command with stdout written to a file outside the repo: the
// reference for "the whole output" (a file is never cut).
function runToFile(script, args, { cwd, env }) {
  const file = join(tmp('saida-ref-'), 'stdout');
  const fd = openSync(file, 'w');
  const r = spawnSync(process.execPath, [script, ...args], { cwd, env, stdio: ['ignore', fd, 'pipe'], maxBuffer: 1 << 28 });
  closeSync(fd);
  return { code: r.status, out: readFileSync(file, 'utf8'), err: String(r.stderr ?? '') };
}

const hookPath = (root, name) => join(root, '.claude', 'hooks', name);

// ------------------------------------------------------------ fixtures: mutate

// A Stryker stand-in that writes, for src/a.ts line 2, one mutant whose status
// is FAKE_STATUS, and exits with FAKE_EXIT.
const FAKE_STRYKER = [
  "import { mkdirSync, writeFileSync } from 'node:fs';",
  "const status = process.env.FAKE_STATUS || 'Killed';",
  "const mutant = { id: 'gen-1', mutatorName: 'ConditionalExpression', replacement: 'true', status, location: { start: { line: 2, column: 1 }, end: { line: 2, column: 5 } } };",
  "mkdirSync('reports/mutation', { recursive: true });",
  "writeFileSync('reports/mutation/mutation.json', JSON.stringify({ files: { 'src/a.ts': { mutants: [mutant] } } }));",
  'process.exitCode = Number(process.env.FAKE_EXIT || 0);',
  '',
].join('\n');

// Grow the gate-mutate JSON towards `target` bytes: every file outside the
// packages in the window is listed in `notMutated` by its path, so long paths
// add up fast without any large file.
const PAD_DIR = ['pad', 'a'.repeat(200), 'b'.repeat(200), 'c'.repeat(200)].join('/');
function padWindow(root, target) {
  const perEntry = PAD_DIR.length + 60;
  const count = Math.max(0, Math.ceil((target - 1000) / perEntry));
  mkdirSync(join(root, PAD_DIR), { recursive: true });
  for (let i = 0; i < count; i++) writeFileSync(join(root, PAD_DIR, `f${String(i).padStart(5, '0')}.txt`), `${i}\n`);
}

// An item in implementation whose window touches server/src/a.ts line 2 (a
// file with a risk axis: `contaId`) and its spec, padded to `target` bytes.
function mutateFixture(target) {
  const root = mutationRepo({
    'fake-stryker.mjs': FAKE_STRYKER,
    'server/package.json': '{}\n',
    'server/src/a.ts': 'export const a = 1; // contaId\n',
    'server/src/a.spec.ts': "it('a', () => {});\n",
  });
  const w = (args) => wf(root, args, { GATE_STRYKER_CMD: join(root, 'fake-stryker.mjs') });
  const started = w(['start', 'x', 'fix', 'auto']);
  assert.equal(started.status, 0, `fixture: wf start: ${started.stderr}`);
  write(root, started.json.artifacts.doc, featureDoc());
  approveSpec(root, w);
  for (const args of [['stage', 'tests'], ['stage', 'implementation', '--no-red-check', 'fixture']]) {
    // agent-split-token-cut AC-7: `stage implementation` needs the test-writer's plan.
    if (args[1] === 'implementation') recordLots(w, 'test-writer', featureDoc());
    const r = w(args);
    assert.equal(r.status, 0, `fixture: wf ${args.join(' ')}: ${r.stderr}`);
  }
  write(root, 'server/src/a.ts', 'export const a = 1; // contaId\nexport const z = 2;\n');
  write(root, 'server/src/a.spec.ts', "it('a', () => {});\nit('z', () => {});\n");
  padWindow(root, target);
  return root;
}

// "~2 000 000 bytes, 1 sobrevivente…" / "…, limpo" / "…, Stryker falso sai com erro".
function strykerFor(text) {
  if (/sobrevivente/.test(text)) return { FAKE_STATUS: 'Survived', FAKE_EXIT: '0' };
  if (/sai com erro/.test(text)) return { FAKE_STATUS: 'Killed', FAKE_EXIT: '1' };
  if (/limpo/.test(text)) return { FAKE_STATUS: 'Killed', FAKE_EXIT: '0' };
  throw new Error(`no fake Stryker for "${text}"`);
}

function readerFor(text) {
  const close = /fecha após\s+([\d\s]+?)\s*bytes/.exec(text);
  if (close) return closeAfter(num(close[1]));
  if (/lê tudo/.test(text)) return READ;
  throw new Error(`no reader for "${text}"`);
}

async function wfGet(root) {
  const r = await runPiped(hookPath(root, 'wf.mjs'), ['get'], { cwd: root, env: hookEnv(root) });
  assert.equal(r.code, 0, `wf get: ${tail(r.err)}`);
  return JSON.parse(r.out);
}

// ---------------------------------------------------------------------- AC-5

for (const row of specRows('gate-mutate-stdout-cortado', 'AC-5')) {
  test(`AC-5.${row.ex}: round premutate with a gate-mutate JSON of ${row['JSON do gate-mutate']}, reader "${row['leitor do wf']}"`, { timeout: 300000 }, async () => {
    const root = mutateFixture(bytesIn(row['JSON do gate-mutate']));
    const r = await runPiped(hookPath(root, 'wf.mjs'), ['round', 'premutate'], {
      cwd: root,
      env: hookEnv(root, strykerFor(row['JSON do gate-mutate'])),
      out: readerFor(row['leitor do wf']),
    });
    assert.equal(r.killed, false, `wf round premutate ended on its own: ${tail(r.err)}`);
    assert.equal(r.code, num(row['código do gate-mutate']), `wf relays the gate-mutate code: ${tail(r.err)}`);

    const pre = (await wfGet(root)).gate?.premutate;
    const result = pre?.result;
    assert.ok(result && typeof result === 'object', `gate.premutate.result recorded (got ${JSON.stringify(result)})`);
    const expected = row['esperado: result gravado'];
    const survivors = /com\s+(\d+)\s+sobrevivente/.exec(expected);
    if (survivors) assert.equal(result.survivors?.length, Number(survivors[1]), 'survivors in the recorded result');
    else if (/sem sobrevivente/.test(expected)) assert.deepEqual(result.survivors, [], 'no survivor in the recorded result');
    else if (/`errors` não vazio/.test(expected)) assert.ok(result.errors?.length > 0, `errors in the recorded result: ${JSON.stringify(result.errors)}`);
    else assert.fail(`AC-5.${row.ex}: no check for "${expected}"`);

    assert.match(row['esperado: tree gravada'], /foto da árvore/);
    assert.equal(pre.tree, snapshotTree(root), 'gate.premutate.tree is the photograph of the tree');
    assert.equal(pre.exit, num(row['esperado: exit gravado']), 'gate.premutate.exit');

    const stdout = row['esperado: stdout do wf'];
    if (/JSON inteiro, válido/.test(stdout)) {
      let printed = null;
      assert.doesNotThrow(() => (printed = JSON.parse(r.out)), `wf stdout is valid JSON (${r.out.length} bytes)`);
      assert.deepEqual(printed, result, 'wf relays the same JSON it recorded');
    } else if (/começo do JSON, sem pilha de erro/.test(stdout)) {
      assert.ok(r.out.startsWith('{'), `the reader got the start of the JSON: ${r.out.slice(0, 80)}`);
      assert.equal(STACK.test(r.err), false, `no error stack on stderr: ${tail(r.err)}`);
    } else assert.fail(`AC-5.${row.ex}: no check for stdout "${stdout}"`);
    rmSync(root, { recursive: true, force: true });
  });
}

// ---------------------------------------------------------------------- AC-6

// gate-mutate --pending, one survivor in a risk-axis file, JSON padded to target.
async function scenarioMutate(target) {
  const root = mutateFixture(target);
  const env = hookEnv(root, { FAKE_STATUS: 'Survived', FAKE_EXIT: '0' });
  const r = await runPiped(hookPath(root, 'gate-mutate.mjs'), ['--pending'], { cwd: root, env });
  return { ...r, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

// wf get on a state of about `target` bytes.
async function scenarioWfGet(target) {
  const root = makeRepo();
  const started = wf(root, ['start', 'x', 'fix', 'auto']);
  assert.equal(started.status, 0, `fixture: wf start: ${started.stderr}`);
  const file = join(root, '.claude', 'state', 'current.json');
  const state = JSON.parse(readFileSync(file, 'utf8'));
  state.fixturePadding = 'p'.repeat(target);
  writeFileSync(file, JSON.stringify(state, null, 2) + '\n');
  const r = await runPiped(hookPath(root, 'wf.mjs'), ['get'], { cwd: root, env: hookEnv(root) });
  return { ...r, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

// gate-mechanic --json at round 1, `server test` failing after printing half
// of `target` on each stream (the FACTS keep the failing command's output).
const MLOG = [
  'const step = process.argv[2];',
  'if (step === process.env.MECH_FAIL) {',
  "  process.stdout.write('o'.repeat(Number(process.env.MECH_BYTES)));",
  "  process.stderr.write('e'.repeat(Number(process.env.MECH_BYTES)));",
  '  process.exitCode = 1;',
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
async function scenarioMechanic(target) {
  const root = mutationRepo({
    'fake-stryker.mjs': FAKE_STRYKER,
    'mlog.mjs': MLOG,
    'server/package.json': pkgJson('server'),
    'server/src/a.ts': 'export const a = 1;\n',
    'server/src/a.spec.ts': "it('a', () => {});\n",
  });
  const queue = tmp('saida-mech-q-');
  const w = (args) => wf(root, args, { GATE_STRYKER_CMD: join(root, 'fake-stryker.mjs'), HEAVY_SLOT_DIR: queue });
  const ok = (args) => {
    const r = w(args);
    assert.ok(r.status === 0 || (args[1] === 'premutate' && r.status === 1), `fixture: wf ${args.join(' ')}: ${r.stderr}${r.stdout}`);
    return r;
  };
  const started = ok(['start', 'x', 'fix', 'auto']);
  legacyItem(root);
  write(root, started.json.artifacts.doc, featureDoc({ extra: '**Mutantes de spec:** não\n' }));
  ok(['stage', 'tests']);
  ok(['stage', 'implementation', '--no-red-check', 'fixture']);
  write(root, 'server/src/a.ts', 'export const a = 1;\nexport const z = 2;\n');
  write(root, 'server/src/a.spec.ts', "it('a', () => {});\nit('z', () => {});\n");
  ok(['model', 'preflight', 'fixture-model']);
  const p1 = ok(['round', 'premutate']);
  ok(p1.status === 1 ? ['stage', 'validation', '--survivors', FIXTURE_WAIVER] : ['stage', 'validation']);
  const p2 = ok(['round', 'premutate']);
  ok(p2.status === 1 ? ['round', 'start', '--survivors', FIXTURE_WAIVER] : ['round', 'start']);
  const env = hookEnv(root, { HEAVY_SLOT_DIR: queue, MECH_FAIL: 'server-test', MECH_BYTES: Math.ceil(target / 2) });
  const r = await runPiped(hookPath(root, 'gate-mechanic.mjs'), ['--scope', 'specific', '--json'], { cwd: root, env });
  return { ...r, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

// gate-diff weakened at round 2: 21 test files deleted between rounds, 20 of
// them justified in the doc by lines that add up to `target` bytes, 1 not.
async function scenarioWeakened(target) {
  const JUSTIFIED = 20;
  const files = { 'server/src/x.spec.ts': "it('x', () => { expect(1).toBe(1); });\n" };
  for (let i = 0; i < JUSTIFIED; i++) files[`server/src/j${i}.spec.ts`] = "it('j', () => { expect(1).toBe(1); });\n";
  const root = makeRepo(files, { branch: 'fix/x' });
  const run = (args) => wf(root, args);
  const doc = run(['start', 'x', 'fix', 'auto']).json.artifacts.doc;
  walkToValidation(root, run, doc);
  assert.equal(openRound(run).status, 0, 'fixture: round 1');
  for (const rel of Object.keys(files)) rmSync(join(root, rel));
  assert.equal(openRound(run).status, 0, 'fixture: round 2');
  const reason = 'r'.repeat(Math.ceil(target / JUSTIFIED));
  const lines = Array.from({ length: JUSTIFIED }, (_, i) => `- \`server/src/j${i}.spec.ts\` — removido por decisão do usuário ${reason}`);
  write(root, doc, `${readFileSync(join(root, doc), 'utf8')}\n## Testes alterados entre rodadas\n${lines.join('\n')}\n`);
  const env = hookEnv(null);
  const script = hookPath(root, 'gate-diff.mjs');
  const ref = runToFile(script, ['weakened'], { cwd: root, env });
  const r = await runPiped(script, ['weakened'], { cwd: root, env });
  return { ...r, ref: { out: ref.out }, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

// heavy-slot run -- <node child printing outBytes / errBytes, exiting `code`>.
async function scenarioHeavy(outBytes, errBytes, code) {
  const root = gitRepo('wt-saida-inteira');
  const src = [
    `const pattern = ${pattern.toString()};`,
    `process.stdout.write(pattern(${outBytes}, 'o'));`,
    errBytes ? `process.stderr.write(pattern(${errBytes}, 'e'));` : '',
    `process.exitCode = ${code};`,
  ].join('\n');
  const env = hookEnv(null, { HEAVY_SLOT_DIR: tmp('saida-heavy-q-') });
  const r = await runPiped(join(HOOKS, 'heavy-slot.mjs'), ['run', '--', process.execPath, '-e', src], { cwd: root, env });
  return {
    ...r,
    ref: { out: pattern(outBytes, 'o'), err: errBytes ? pattern(errBytes, 'e') : undefined },
    contains: true,
    cleanup: () => {},
  };
}

// spec-extract on a doc whose Especificações add up to `target` bytes.
async function scenarioExtract(target) {
  const dir = tmp('saida-extract-');
  const acs = [];
  let size = 0;
  for (let i = 1; size < target; i++) {
    const line = `- [ ] **AC-${i}** — critério ${i} ${'texto '.repeat(12)}· **Sem tabela:** gerado · **Falha:** não acontece`;
    acs.push(line);
    size += Buffer.byteLength(line) + 1;
  }
  const doc = ['# Fix: grande', '', '## Especificações', '**Critérios de aceitação**', ...acs, '', '## Regras', '- **R-1** — fim', '', '## Interface', '- novo: `x`', ''].join('\n');
  writeFileSync(join(dir, 'doc.md'), doc);
  const env = hookEnv(null);
  const script = join(HOOKS, 'spec-extract.mjs');
  const ref = runToFile(script, [join(dir, 'doc.md')], { cwd: dir, env });
  const r = await runPiped(script, [join(dir, 'doc.md')], { cwd: dir, env });
  return { ...r, ref: { out: ref.out }, exact: true, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

function scenarioFor(row) {
  const call = row['script e chamada'];
  const target = /bytes/.test(row['saída provocada']) ? bytesIn(row['saída provocada']) : null;
  if (/gate-mutate\.mjs --pending/.test(call)) return () => scenarioMutate(target);
  if (/wf\.mjs get/.test(call)) return () => scenarioWfGet(target);
  if (/gate-mechanic\.mjs --json/.test(call)) return () => scenarioMechanic(target);
  if (/gate-diff\.mjs weakened/.test(call)) return () => scenarioWeakened(target);
  if (/spec-extract\.mjs/.test(call)) return () => scenarioExtract(target);
  if (/heavy-slot\.mjs run --/.test(call)) {
    const out = /imprime\s+([\d\s]+?)\s*bytes/.exec(call);
    const err = /e\s+([\d\s]+?)\s*no stderr/.exec(call);
    const code = /sai\s+(\d+)/.exec(call);
    assert.ok(out && code, `AC-6: cannot read the child of "${call}"`);
    return () => scenarioHeavy(num(out[1]), err ? num(err[1]) : 0, Number(code[1]));
  }
  throw new Error(`AC-6: no scenario for "${call}"`);
}

for (const row of specRows('gate-mutate-stdout-cortado', 'AC-6')) {
  test(`AC-6.${row.ex}: ${row['script e chamada']} — ${row['saída provocada']} arrives ${row['esperado: saída recebida']}`, { timeout: 300000 }, async () => {
    const s = await scenarioFor(row)();
    assert.equal(s.killed, false, `ended on its own: ${tail(s.err)}`);
    assert.equal(s.code, num(row['esperado: código de saída']), `exit code; stderr: ${tail(s.err)}`);
    const expected = row['esperado: saída recebida'];
    assert.match(expected, /inteira/, `AC-6.${row.ex}: no check for "${expected}"`);
    if (/JSON válido/.test(expected)) {
      assert.doesNotThrow(() => JSON.parse(s.out), `stdout is whole, valid JSON (${s.out.length} bytes received)`);
      const target = bytesIn(row['saída provocada']);
      assert.ok(s.out.length >= target / 2, `fixture: the output reached the provoked size (${s.out.length} of ~${target})`);
    }
    if (/contagem de bytes e marcador final/.test(expected)) {
      assert.equal(s.out.length, s.ref.out.length, 'byte count equals the output written to a file');
      assert.equal(s.out.slice(-64), s.ref.out.slice(-64), 'the final marker arrived');
      assert.ok(s.ref.out.length >= bytesIn(row['saída provocada']) / 2, `fixture: the report reached the provoked size (${s.ref.out.length})`);
    }
    if (s.ref && !/contagem de bytes/.test(expected)) {
      if (s.exact) assert.equal(s.out, s.ref.out, `stdout equals the output written to a file (${s.out.length} of ${s.ref.out.length} bytes)`);
      else assert.ok(s.out.includes(s.ref.out), `the child's whole stdout arrived in order (${s.out.length} bytes received)`);
      if (s.ref.err !== undefined) {
        assert.match(expected, /dois fluxos/, 'stderr is checked when the row names both streams');
        assert.ok(s.err.includes(s.ref.err), `the child's whole stderr arrived in order (${s.err.length} bytes received)`);
      }
    }
    s.cleanup();
  });
}

// ---------------------------------------------------------------------- AC-8

test('AC-8: heavy-slot releases the slot before waiting for a stalled reader to drain the forwarded output', { timeout: 120000 }, async () => {
  const root = gitRepo('wt-saida-ac8');
  const dir = tmp('saida-ac8-q-');
  const N = 2_000_000;
  const src = [`const pattern = ${pattern.toString()};`, `process.stdout.write(pattern(${N}, 'o'));`, 'process.exitCode = 0;'].join('\n');
  let child = null;
  let got = null;
  const done = runPiped(join(HOOKS, 'heavy-slot.mjs'), ['run', '--', process.execPath, '-e', src], {
    cwd: root,
    env: hookEnv(null, { HEAVY_SLOT_DIR: dir, HOOK_FLUSH_TIMEOUT_MS: '30000' }),
    out: STALL,
    onSpawn: (c, g) => {
      child = c;
      got = g;
    },
  });
  // The slot is taken (queue.json exists) and then released while nobody reads.
  const deadline = Date.now() + 30000;
  let released = false;
  while (Date.now() < deadline) {
    if (readQueue(dir) && entriesOf(dir).length === 0) {
      released = true;
      break;
    }
    if (child.exitCode !== null || child.signalCode !== null) break;
    await sleep(20);
  }
  const aliveAtRelease = child.exitCode === null && child.signalCode === null;
  // Now read: whatever heavy-slot still holds must arrive.
  child.stdout.on('data', (d) => got.out.push(d));
  child.stdout.resume();
  const r = await done;
  assert.equal(released, true, `the slot was released while the reader stalled (queue: ${JSON.stringify(readQueue(dir))}; stderr: ${tail(r.err)})`);
  assert.equal(aliveAtRelease, true, 'heavy-slot was still waiting for the reader when it released the slot');
  assert.equal(r.code, 0, `exit code; stderr: ${tail(r.err)}`);
  assert.ok(r.out.includes(pattern(N, 'o')), `the forwarded output arrived whole once the reader resumed (${r.out.length} bytes)`);
});
