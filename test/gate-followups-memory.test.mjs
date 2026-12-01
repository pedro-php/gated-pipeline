// Fix gate-followups — Defeito 2, AC-5: the hook suite does not depend on the
// user's memory index. `node --test .claude/hooks/pl-docs.test.mjs` with HOME
// pointing at a throwaway directory exits 0 whatever that directory's memory
// folder holds.
//
// Runner over the approved rows (spec-rows/gate-followups.json). The folder is
// the one the table's column names, under the throwaway HOME.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/gate-followups-memory.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { withoutTestReporter } from './red-check.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
const HOOKS = dirname(fileURLToPath(import.meta.url));
const REPO = join(HOOKS, '..', '..');

const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

const spans = (cell) => [...String(cell).matchAll(/`([^`]*)`/g)].map((m) => m[1]);

// The memory folder the column names, relative to $HOME.
function memoryDirOf(row) {
  const key = Object.keys(row).find((k) => k.startsWith('`MEMORY.md` em '));
  assert.ok(key, `a "MEMORY.md em <pasta>" column: ${Object.keys(row).join(' | ')}`);
  const folder = spans(key)[1];
  assert.ok(folder && folder.startsWith('$HOME/'), `the column names a folder under $HOME: ${key}`);
  return { key, rel: folder.slice('$HOME/'.length) };
}

// `n` bytes of text holding `content` (UTF-8 counted).
function bytes(n, content = '') {
  const head = Buffer.from(content, 'utf8');
  assert.ok(head.length <= n, `fixture: ${content} fits in ${n} bytes`);
  return Buffer.concat([head, Buffer.alloc(n - head.length, 'x')]);
}

// The MEMORY.md cell → the folder's content.
function fill(dir, cell) {
  const c = String(cell).trim();
  if (c === 'ausente') return;
  const m = /^(\d+) bytes/.exec(c);
  assert.ok(m, `cell understood: ${cell}`);
  const n = Number(m[1]);
  const containing = /contendo `([^`]+)`/.exec(c)?.[1] ?? '';
  writeFileSync(join(dir, 'MEMORY.md'), bytes(n, containing));
  const noHub = /sem `([^`]+)` na mesma pasta/.exec(c)?.[1];
  // Every other row keeps the hub file the old check looked for.
  if (!noHub) writeFileSync(join(dir, 'entregues.md'), '# entregues\n');
}

for (const row of specRows('gate-followups', 'AC-5')) {
  const { key, rel } = memoryDirOf(row);
  test(`AC-5.${row.ex}: MEMORY.md ${row[key]} → pl-docs.test.mjs exit ${row['esperado: exit']}`, { timeout: 120000 }, () => {
    const home = mkdtempSync(join(tmpdir(), 'gf-home-'));
    temps.push(home);
    const dir = join(home, rel);
    mkdirSync(dir, { recursive: true });
    fill(dir, row[key]);
    const env = { ...withoutTestReporter(process.env), HOME: home };
    delete env.NODE_TEST_CONTEXT;
    const r = spawnSync(process.execPath, ['--test', '--test-reporter=tap', join(HOOKS, 'pl-docs.test.mjs')], { cwd: REPO, env, encoding: 'utf8', timeout: 110000 });
    const failing = (r.stdout ?? '').split('\n').filter((l) => /^not ok /.test(l));
    assert.equal(r.status, Number(row['esperado: exit']), `pl-docs.test.mjs exit — failing: ${failing.join(' | ') || '(none)'}\n${(r.stderr ?? '').slice(-500)}`);
  });
}
