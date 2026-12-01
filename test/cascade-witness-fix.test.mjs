// Item cascata-modelo-barato-primeiro — AC-7 (`wf.mjs cascade witness|fix`) and R-2 seen
// through the `fix` CLI (round 3 has no Sonnet).
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/cascade-witness-fix.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { rmSync } from 'node:fs';
import { scrubEnv } from './heavy-kit.mjs';
import { mutationRepo, strykerEnv, makeRepo, wf, write, read, walkTo, openRound, mutantAt } from './test-kit.mjs';
import { retireRepo, walkRetireTo } from './retire-lane-kit.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
scrubEnv();
const STATE = '.claude/state/current.json';
const EVIDENCE = '.claude/state/retire-evidence.json';
const SRC = 'server/src/plain.ts';

const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});
const stateOf = (root) => JSON.parse(read(root, STATE));
const patch = (root, fn) => {
  const s = stateOf(root);
  fn(s);
  write(root, STATE, `${JSON.stringify(s, null, 2)}\n`);
};
const body = (n) => Array.from({ length: n }, (_, i) => `export const v${i + 1} = ${i + 1};`).join('\n') + '\n';

// Feature item walked to `stage`; in validation with round `round` open.
function feature({ stage = 'validation', round = 1 }) {
  const root = mutationRepo({ [SRC]: 'export {};\n', 'server/package.json': '{}\n', 'server/src/plain.spec.ts': "it('p', () => {});\n" });
  temps.push(root);
  walkTo(root, stage, 'feature');
  if (stage === 'validation') {
    write(root, SRC, body(20));
    const killed = { FAKE_REPORTS: JSON.stringify({ server: { files: { 'src/plain.ts': { mutants: [mutantAt(1, 'Killed')] } } } }) };
    const r = openRound((args) => wf(root, args, strykerEnv(root, killed)));
    assert.equal(r.status, 0, `fixture round start: ${r.stderr}${r.stdout}`);
    if (round > 1) patch(root, (s) => (s.gate.round = round));
  }
  return root;
}

// Retire item at `stage` with the verdict the `veredito gravado` column names stored in the
// evidence file, in the shape `retire.mjs witness` writes it (`—` = no verdict).
function retire(stage, pid, verdict) {
  const root = retireRepo();
  temps.push(root);
  walkRetireTo(root, stage);
  if (verdict !== '—') {
    write(
      root,
      EVIDENCE,
      JSON.stringify({ slug: 'limpa-demo', batches: {}, verdicts: { [pid]: { verdict, batch: 'L-1' } }, kept: [], testLines: { before: 0, after: 0 } }),
    );
  }
  return root;
}

function setupOf(row) {
  const argv = row.comando.trim().split(/\s+/);
  const estado = row.estado;
  if (estado.startsWith('retire')) return { root: retire(estado.includes('validation') ? 'validation' : 'tests', argv[1], row['veredito gravado']), argv };
  if (estado === 'feature, tests') {
    const root = makeRepo({ 'server/package.json': '{}\n' });
    temps.push(root);
    walkTo(root, 'tests', 'feature');
    return { root, argv };
  }
  if (estado.includes('implementation')) return { root: feature({ stage: 'implementation' }), argv };
  return { root: feature({ round: Number(/rodada (\d)/.exec(estado)[1]) }), argv };
}

const parseMap = (cell) =>
  Object.fromEntries(
    cell
      .replace(/^\w+:\s*/, '')
      .replace(/^\{|\}$/g, '')
      .split(',')
      .map((p) => p.trim())
      .filter(Boolean)
      .map((p) => p.split(/:\s*/)),
  );

for (const row of specRows('cascata-modelo-barato-primeiro', 'AC-7')) {
  test(`AC-7 ${row.ex}: ${row.comando} (${row.estado}; veredito: ${row['veredito gravado']})`, () => {
    const { root, argv } = setupOf(row);
    const before = JSON.stringify(stateOf(root).cascade ?? null);
    const r = wf(root, ['cascade', ...argv]);
    assert.equal(r.status, Number(row['esperado: exit']), `exit: ${r.stderr}${r.stdout}`);
    const after = stateOf(root).cascade ?? null;
    const expected = row['esperado: state.cascade'];
    if (expected === 'inalterado') assert.equal(JSON.stringify(after), before, 'state.cascade untouched');
    else {
      const key = expected.split(':')[0];
      assert.deepEqual(after?.[key], parseMap(expected));
    }
  });
}

// The printed route is fixRoute's answer (AC-3 rows are the oracle of fixRoute).
test('AC-7 fix prints JSON { route } equal to the fixRoute answer of the AC-3 row', () => {
  const rows = specRows('cascata-modelo-barato-primeiro', 'AC-3').filter((x) => ['survivor', 'C'].includes(x.kind) && Number(x.round) < 3 && x.sonnet !== 'again');
  assert.ok(rows.length >= 4);
  for (const row of rows) {
    const root = feature({ round: Number(row.round) });
    const r = wf(root, ['cascade', 'fix', 'S-9', row.kind, row.sonnet]);
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.deepEqual(Object.keys(r.json ?? {}), ['route']);
    assert.equal(r.json.route, row.esperado, `${row.kind} ${row.sonnet}`);
  }
});

test('AC-7 fix: an invalid argument exits 1 and writes nothing', () => {
  const root = feature({});
  for (const args of [['S-3', 'survivor', 'maybe'], ['S-3', 'E', 'untried'], ['S-3', 'survivor'], ['__proto__', 'survivor', 'passed']]) {
    const r = wf(root, ['cascade', 'fix', ...args]);
    assert.equal(r.status, 1, `${args.join(' ')}: ${r.stdout}`);
  }
  assert.equal(stateOf(root).cascade ?? null, null);
});

test('AC-7 witness: an invalid argument exits 1 and writes nothing', () => {
  const root = retire('tests', 'P-2', 'testemunha');
  for (const args of [['P-2', 'stands'], ['X-2', 'found'], ['P-2']]) {
    const r = wf(root, ['cascade', 'witness', ...args]);
    assert.equal(r.status, 1, `${args.join(' ')}: ${r.stdout}`);
  }
  assert.equal(stateOf(root).cascade ?? null, null);
});

test('R-2 through the CLI: cascade fix in round 3 routes none and writes nothing', () => {
  for (const kind of ['survivor', 'C', 'A', 'B', 'G']) {
    for (const sonnet of ['untried', 'passed', 'failed']) {
      if (['A', 'B', 'G'].includes(kind) && sonnet !== 'untried') continue;
      const root = feature({ round: 3 });
      const r = wf(root, ['cascade', 'fix', 'S-1', kind, sonnet]);
      assert.equal(r.status, 0, `${kind} ${sonnet}: ${r.stderr}${r.stdout}`);
      assert.equal(r.json?.route, 'none', `${kind} ${sonnet}`);
      assert.equal(stateOf(root).cascade ?? null, null);
    }
  }
});

test('cascata-modelo-barato-primeiro AC-7 cascade fix outside validation (round >= 1, rewound to implementation) exits 1 and writes nothing', () => {
  const root = feature({});
  patch(root, (s) => (s.stage = 'implementation'));
  const r = wf(root, ['cascade', 'fix', 'S-3', 'survivor', 'passed']);
  assert.equal(r.status, 1, r.stderr + r.stdout);
  assert.equal(stateOf(root).cascade ?? null, null);
});

import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

// The two `retire check` tests of AC-7 (verdict routed to the Opus owes the next one) were replaced
// by retire-lane-llm-speedup AC-20 (docs/fixes/2026-11-23-retire-lane-llm-speedup.md › ## Substitui).

test('cascata-modelo-barato-primeiro AC-7 a witness routed to the Sonnet (found + confirmed) leaves the recorded verdict as it was', () => {
  const root = retire('tests', 'P-2', 'testemunha');
  const before = read(root, EVIDENCE);
  const r = wf(root, ['cascade', 'witness', 'P-2', 'found']);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.deepEqual(r.json, { route: 'sonnet', proof: 'confirmed' });
  assert.equal(read(root, EVIDENCE), before, 'evidence untouched');
});

test('cascata-modelo-barato-primeiro AC-7 witness: when marking the verdict as owed fails, it exits 1 with that message and records nothing', async () => {
  const { chmodSync } = await import('node:fs');
  const root = retire('tests', 'P-2', 'testemunha');
  const dir = join(root, '.claude/state');
  chmodSync(dir, 0o555);
  try {
    const r = wf(root, ['cascade', 'witness', 'P-2', 'none']);
    assert.equal(r.status, 1, r.stderr + r.stdout);
    assert.match(r.stderr, /could not mark the verdict of P-2 as owed to the Opus/);
  } finally {
    chmodSync(dir, 0o755);
  }
  assert.equal(stateOf(root).cascade ?? null, null);
  assert.equal(JSON.parse(read(root, EVIDENCE)).verdicts['P-2'].escalated, undefined);
});

import { spawn } from 'node:child_process';
import { openSync, writeSync, closeSync, renameSync, constants as fsConstants } from 'node:fs';

// The evidence file turned into a FIFO holds `cascade witness` on its read of the recorded verdict
// until the test closes the writing end — a window in which another item replaces this one.
test('cascata-modelo-barato-primeiro AC-7 cascade witness neither marks the verdict owed nor records when its item is replaced while it reads the verdict', async () => {
  const root = retire('tests', 'P-2', 'sem testemunha');
  const file = join(root, EVIDENCE);
  const evidence = read(root, EVIDENCE);
  rmSync(file);
  const mk = spawnSync('mkfifo', [file], { encoding: 'utf8' });
  assert.equal(mk.status, 0, `mkfifo: ${mk.stderr}`);
  const child = spawn('node', [join(root, '.claude', 'hooks', 'wf.mjs'), 'cascade', 'witness', 'P-2', 'none'], {
    cwd: root,
    env: { ...process.env, CLAUDE_CODE_SESSION_ID: 's-1', CLAUDE_CODE_CHILD_SESSION: '' },
  });
  let stdout = '';
  let stderr = '';
  let code = null;
  child.stdout.on('data', (d) => (stdout += d));
  child.stderr.on('data', (d) => (stderr += d));
  const closed = new Promise((res) => child.on('close', (c) => res((code = c))));
  // The writing end opens (non-blocking) once the command holds the reading end.
  let fd = null;
  const until = Date.now() + 60000;
  while (fd === null && code === null && Date.now() < until) {
    try {
      fd = openSync(file, fsConstants.O_WRONLY | fsConstants.O_NONBLOCK);
    } catch (e) {
      if (e.code !== 'ENXIO') throw e;
      await new Promise((r) => setTimeout(r, 20));
    }
  }
  assert.ok(fd !== null, `the command reads the recorded verdict: ${stderr}${stdout}`);
  try {
    writeSync(fd, evidence);
    // Another item of the same name replaces this one; the evidence is a plain file again.
    patch(root, (s) => {
      delete s.cascade;
      s.created = '2000-01-01';
    });
    write(root, `${EVIDENCE}.next`, evidence);
    renameSync(join(root, `${EVIDENCE}.next`), file);
  } finally {
    closeSync(fd);
  }
  const status = await closed;
  assert.equal(status, 0, stderr + stdout);
  assert.deepEqual(JSON.parse(stdout), { route: 'opus', proof: 'rejected' });
  assert.match(stderr, /no longer active/);
  const s = stateOf(root);
  assert.equal(s.created, '2000-01-01');
  assert.equal(s.cascade ?? null, null, 'the replacing item gets no cascade record');
  assert.equal(JSON.parse(read(root, EVIDENCE)).verdicts['P-2'].escalated, undefined, 'the verdict is not marked owed');
});
