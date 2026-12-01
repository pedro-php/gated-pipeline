// Fix retire-stryker-sem-guarda-de-texto (AC-6): a Stryker that exits non-zero AND leaves a source
// file mutated still leaves the tail of its output in the log beside the report, and the error names it.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/retire-lane-text-left.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as retire from './retire.mjs';
import { write } from './test-kit.mjs';

const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

const SRC = 'server/src/fx/fx.service.ts';
const REPORT_REL = 'reports/mutation/dedupe/limpa-demo/L-1.json';
const LOG_REL = `server/${REPORT_REL.replace(/\.json$/, '')}.stryker.log`;
const FAKE = [
  '#!/usr/bin/env node',
  "const fs = require('node:fs');",
  "fs.writeFileSync('src/fx/fx.service.ts', 'MUTATED\\n');",
  "console.log('BOOM-CAUSE');",
  'process.exit(Number(process.env.FAKE_EXIT));',
  '',
].join('\n');

const slotWith = (exit) => ({
  async run(cmd, args, opts = {}) {
    const env = { ...process.env, ...opts.env, FAKE_EXIT: String(exit) };
    delete env.NODE_TEST_CONTEXT;
    const r = spawnSync(cmd, args, { cwd: opts.cwd, env, encoding: 'utf8' });
    return { status: r.status, signal: r.signal, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
  },
});

function repo() {
  const root = mkdtempSync(join(tmpdir(), 'retire-left-'));
  temps.push(root);
  write(root, SRC, 'export const fx = 1;\n');
  write(root, 'server/node_modules/.bin/stryker', FAKE);
  chmodSync(join(root, 'server/node_modules/.bin/stryker'), 0o755);
  return root;
}

const run = (root, exit) =>
  retire.retireDeps.runMutation(root, { dir: 'server' }, { tests: ['src/fx/fx.spec.ts'], mutate: ['src/fx/fx.service.ts'], reportRel: REPORT_REL }, slotWith(exit));

test('AC-6: a failed Stryker that left a source mutated still writes the log and the error names it', async () => {
  const root = repo();
  write(root, LOG_REL, 'old log of another run\n');
  const got = await run(root, 1);
  assert.equal(got.error, `o Stryker deixou 1 arquivo(s) de fonte mutado(s): restaurados (log: ${LOG_REL})`);
  assert.equal(readFileSync(join(root, SRC), 'utf8'), 'export const fx = 1;\n', 'the source is restored');
  assert.ok(existsSync(join(root, LOG_REL)), 'the log exists');
  const log = readFileSync(join(root, LOG_REL), 'utf8');
  assert.ok(log.includes('BOOM-CAUSE'), 'the cause is in the log');
  assert.equal(log.includes('old log'), false, 'not the older log');
});

test('AC-6: a Stryker that exits 0 but left a source mutated keeps the error without a log', async () => {
  const root = repo();
  const got = await run(root, 0);
  assert.equal(got.error, 'o Stryker deixou 1 arquivo(s) de fonte mutado(s): restaurados');
  assert.equal(existsSync(join(root, LOG_REL)), false);
});

test('retire-stryker-sem-guarda-de-texto AC-6: a Stryker that exits 0 deletes the log of an earlier run even when it left a source mutated', async () => {
  const root = repo();
  write(root, LOG_REL, 'old log of an earlier failed run\n');
  const got = await run(root, 0);
  assert.equal(got.error, 'o Stryker deixou 1 arquivo(s) de fonte mutado(s): restaurados');
  assert.equal(readFileSync(join(root, SRC), 'utf8'), 'export const fx = 1;\n', 'the source is restored');
  assert.equal(existsSync(join(root, LOG_REL)), false, 'the log of the earlier run is gone');
});
