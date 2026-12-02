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
    TZ: 'America/Argentina/Buenos_Aires',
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
  test(`AC-1.${row.ex}: status ${row['entry status']} root ${row['`root`']} reason ${row['recorded `reason`']}`, () => {
    const e = env();
    const root = join(tmp('wt'), 'wt');
    if (clean(row['`root`']) === 'exists') mkdirSync(root);
    const entry = {
      slug: 'alpha',
      root,
      status: clean(row['entry status']),
      nudges: 0,
      at: '2026-10-29T05:30:00.000Z',
    };
    const stored = clean(row['recorded `reason`']);
    if (stored !== '—') entry.reason = stored;
    writeQ(e, [entry]);
    const r = cli(['status'], e);
    assert.equal(r.code, 0, r.err);
    const line = JSON.parse(r.out).entries[0];
    const expected = clean(row['expected: `reason` in status']);
    if (expected === 'absent') assert.equal('reason' in line, false, `reason: ${line.reason}`);
    else assert.equal(line.reason, expected);
  });
}

const USAGE = 'usage: queue move <slug> <n> | queue at <slug> <time> | queue cancel <slug>';
for (const row of specRows('night-run-minors-e2e-teardown', 'AC-2')) {
  test(`AC-2.${row.ex}: ${row.argv}`, () => {
    const e = env();
    writeQ(e, [{ slug: 'alpha', root: '/r/alpha', status: 'queued', nudges: 0, at: '2026-10-29T05:30:00.000Z' }]);
    const before = queueBytes(e);
    const argv = clean(row.argv).replace(/""$/, '\u0000').split(/\s+/).map((a) => (a === '\u0000' ? '' : a));
    const r = cli(argv, e);
    assert.equal(String(r.code), clean(row['expected: exit']));
    const stderrExp = clean(row['expected: stderr']);
    if (stderrExp === 'empty') {
      assert.equal(r.err.trim(), '');
    } else if (/usage line/.test(stderrExp)) {
      assert.ok(r.err.includes(USAGE), r.err);
      assert.ok(!r.err.includes('TypeError') && !/\n\s+at /.test(r.err), r.err);
    } else {
      assert.fail(`unmapped expected: stderr: ${stderrExp}`);
    }
    const queueExp = clean(row['expected: queue']);
    if (queueExp === 'same') assert.equal(queueBytes(e), before);
    else if (/^without\s+alpha$/.test(queueExp)) assert.ok(!queueBytes(e).includes('alpha'), 'alpha still queued');
    else assert.fail(`unmapped expected: queue: ${queueExp}`);
  });
}

for (const row of specRows('night-run-minors-e2e-teardown', 'AC-7')) {
  test(`AC-7.${row.ex}: ${row.value} ${row.call}`, () => {
    const value = clean(row.value);
    const args = clean(row.call) === '--bg' ? ['--bg', 'x'] : [clean(row.call)];
    const ms = claudeTimeoutMs(args, { NIGHT_RUN_CLAUDE_TIMEOUT_MS: value });
    assert.equal(ms, Number(row['expected (ms)']));
  });
}
