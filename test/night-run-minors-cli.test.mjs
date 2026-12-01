// night-run minors — status reason, queue usage line, claude timeout override (AC-1, AC-2, AC-7).
// Run: node --test .claude/hooks/night-run-minors-cli.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { claudeTimeoutMs } from './night-run.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
const SLUG = 'night-run-minors-e2e-teardown';
const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPT = join(HERE, 'night-run.mjs');
const REPO = resolve(HERE, '..', '..');
const clean = (s) => s.replaceAll('`', '').trim();
const tmp = (p) => mkdtempSync(join(tmpdir(), `nrm-${p}-`));

function env() {
  return {
    PATH: process.env.PATH,
    HOME: tmp('home'),
    TZ: 'America/Sao_Paulo',
    NIGHT_RUN_NOW: '2026-10-28T18:00:00.000Z',
    NIGHT_QUEUE_DIR: join(tmp('q'), 'night'),
  };
}
function cli(args, e) {
  const r = spawnSync('node', [SCRIPT, ...args], { cwd: REPO, env: e, encoding: 'utf8' });
  return { code: r.status, out: r.stdout ?? '', err: r.stderr ?? '' };
}
function writeQ(e, entries) {
  mkdirSync(e.NIGHT_QUEUE_DIR, { recursive: true });
  writeFileSync(join(e.NIGHT_QUEUE_DIR, 'queue.json'), JSON.stringify({ entries }));
}
const queueBytes = (e) => readFileSync(join(e.NIGHT_QUEUE_DIR, 'queue.json'), 'utf8');

for (const row of specRows('night-run-minors-e2e-teardown', 'AC-1')) {
  test(`AC-1.${row.ex}: status ${row['status da entrada']} root ${row['`root`']} reason ${row['`reason` gravado']}`, () => {
    const e = env();
    const root = join(tmp('wt'), 'wt');
    if (clean(row['`root`']) === 'existe') mkdirSync(root);
    const entry = {
      slug: 'alfa',
      root,
      status: clean(row['status da entrada']),
      nudges: 0,
      at: '2026-10-29T05:30:00.000Z',
    };
    const stored = clean(row['`reason` gravado']);
    if (stored !== '—') entry.reason = stored;
    writeQ(e, [entry]);
    const r = cli(['status'], e);
    assert.equal(r.code, 0, r.err);
    const line = JSON.parse(r.out).entries[0];
    const expected = clean(row['esperado: `reason` no status']);
    if (expected === 'ausente') assert.equal('reason' in line, false, `reason: ${line.reason}`);
    else assert.equal(line.reason, expected);
  });
}

const USAGE = 'uso: queue move <slug> <n> | queue at <slug> <hora> | queue cancel <slug>';
for (const row of specRows('night-run-minors-e2e-teardown', 'AC-2')) {
  test(`AC-2.${row.ex}: ${row.argv}`, () => {
    const e = env();
    writeQ(e, [{ slug: 'alfa', root: '/r/alfa', status: 'queued', nudges: 0, at: '2026-10-29T05:30:00.000Z' }]);
    const before = queueBytes(e);
    const argv = clean(row.argv).replace(/""$/, '\u0000').split(/\s+/).map((a) => (a === '\u0000' ? '' : a));
    const r = cli(argv, e);
    assert.equal(String(r.code), clean(row['esperado: saída']));
    const stderrExp = clean(row['esperado: stderr']);
    if (stderrExp === 'vazio') {
      assert.equal(r.err.trim(), '');
    } else if (/linha de uso/.test(stderrExp)) {
      assert.ok(r.err.includes(USAGE), r.err);
      assert.ok(!r.err.includes('TypeError') && !/\n\s+at /.test(r.err), r.err);
    } else {
      assert.fail(`unmapped esperado: stderr: ${stderrExp}`);
    }
    const filaExp = clean(row['esperado: fila']);
    if (filaExp === 'igual') assert.equal(queueBytes(e), before);
    else if (/^sem\s+alfa$/.test(filaExp)) assert.ok(!queueBytes(e).includes('alfa'), 'alfa still queued');
    else assert.fail(`unmapped esperado: fila: ${filaExp}`);
  });
}

for (const row of specRows('night-run-minors-e2e-teardown', 'AC-7')) {
  test(`AC-7.${row.ex}: ${row['valor']} ${row['chamada']}`, () => {
    const value = clean(row.valor);
    const args = clean(row.chamada) === '--bg' ? ['--bg', 'x'] : [clean(row.chamada)];
    const ms = claudeTimeoutMs(args, { NIGHT_RUN_CLAUDE_TIMEOUT_MS: value });
    assert.equal(ms, Number(row['esperado (ms)']));
  });
}
