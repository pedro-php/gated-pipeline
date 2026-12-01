// Shared harness of the cascata-seguimento wait tests (AC-14..16, AC-23): an
// item at validation with a fake Stryker, a fake "other live gate-mutate run"
// (a sleeper process plus its liveness mark) and async child runners.
// Not a test file itself: `node --test` only picks up `*.test.mjs`.
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { scrubEnv } from './heavy-kit.mjs';
import { pidStartOf } from './heavy-slot.mjs';
import { mutationRepo, strykerEnv, wf, write, read, walkTo, openRound, mutantAt, HOOKS } from './test-kit.mjs';

scrubEnv();
export { HOOKS, strykerEnv, write, read };
export const STATE = '.claude/state/current.json';
export const SRC = 'server/src/plain.ts';
export const TITLE = 'proof title';
export const PASSING = `import { test } from 'node:test';\nimport assert from 'node:assert/strict';\ntest('${TITLE}', () => {\n  assert.equal(1, 1);\n});\n`;
export const body = (n) => Array.from({ length: n }, (_, i) => `export const v${i + 1} = ${i + 1};`).join('\n') + '\n';
export const reportOf = (specs) => ({
  FAKE_REPORTS: JSON.stringify({ server: { files: { 'src/plain.ts': { mutants: specs.map(([l, s]) => mutantAt(l, s)) } } } }),
});
export const clean = (cell) => String(cell).replace(/`/g, '').trim();

// A repo walked to validation, round 1 open (as cascade-proof.test.mjs does).
export function item(temps, { fake } = {}) {
  const root = mutationRepo({
    [SRC]: 'export {};\n',
    'server/package.json': '{}\n',
    'server/src/plain.spec.ts': "it('p', () => {});\n",
    ...(fake ? { 'fake-stryker.mjs': fake } : {}),
  });
  temps.push(root);
  walkTo(root, 'validation', 'feature');
  write(root, SRC, body(20));
  const r = openRound((args) => wf(root, args, strykerEnv(root, reportOf([[1, 'Killed']]))));
  assert.equal(r.status, 0, `fixture round start: ${r.stderr}${r.stdout}`);
  write(root, 'fake.log', ''); // the fixture's own Stryker calls are not the test's
  return root;
}

// "Another live run": a sleeper process holding the package's run mark.
export function liveRun(root, pkg = 'server') {
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 600000)'], { stdio: 'ignore' });
  mkdirSync(join(root, pkg, '.stryker-tmp'), { recursive: true });
  writeFileSync(join(root, pkg, '.stryker-tmp', 'gate-run.json'), JSON.stringify({ pid: child.pid, pidStart: pidStartOf(child.pid) }));
  let timer = null;
  return {
    endAfter(ms) {
      timer = setTimeout(() => child.kill('SIGKILL'), ms);
    },
    stop() {
      if (timer) clearTimeout(timer);
      child.kill('SIGKILL');
    },
  };
}

// Env of a child: process.env + extras; undefined deletes.
export function envOf(extra) {
  const env = { ...process.env, CLAUDE_CODE_SESSION_ID: 's-1', CLAUDE_CODE_CHILD_SESSION: '', ...extra };
  delete env.NODE_TEST_CONTEXT;
  for (const k of Object.keys(env)) if (env[k] === undefined) delete env[k];
  return env;
}

// Async child: { status, stdout, stderr, json, ms }.
export function spawnAsync(args, { cwd, env }) {
  const t0 = Date.now();
  return new Promise((resolve) => {
    const c = spawn(process.execPath, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    c.stdout.on('data', (d) => (stdout += d));
    c.stderr.on('data', (d) => (stderr += d));
    c.on('close', (status) => {
      let json = null;
      try {
        json = JSON.parse(stdout);
      } catch {
        /* not JSON */
      }
      resolve({ status, stdout, stderr, json, ms: Date.now() - t0 });
    });
  });
}
export const gateMutateAsync = (root, args, extraEnv) => spawnAsync([join(root, '.claude', 'hooks', 'gate-mutate.mjs'), ...args], { cwd: root, env: envOf(extraEnv) });
export const wfAsync = (root, args, extraEnv) => spawnAsync([join(root, '.claude', 'hooks', 'wf.mjs'), ...args], { cwd: root, env: envOf(extraEnv) });

// 'termina 3 s depois' -> 3000, 'não termina' -> null, 'nenhuma' -> undefined.
export function liveOf(cell) {
  const m = /termina (\d+) s depois/.exec(cell);
  if (m) return Number(m[1]) * 1000;
  return /não termina/.test(cell) ? null : undefined;
}

// 'refute: {1/R1: sonnet}, fix: {1/S-1: sonnet}' -> { refute: {...}, fix: {...} }
export function parseCascade(cell) {
  const out = {};
  for (const m of cell.matchAll(/(\w+): \{([^}]*)\}/g)) {
    out[m[1]] = Object.fromEntries(
      m[2]
        .split(',')
        .map((p) => p.trim())
        .filter(Boolean)
        .map((p) => p.split(/:\s*/)),
    );
  }
  return out;
}
