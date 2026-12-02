// premutate-server-rapido, run ENV: R-3 (strykerChildEnv over generated envs). The AC-1 rows
// (ignoreStatic of the source repository's own stryker.config.mjs files) are not run here; the
// AC-2 runner was replaced by retire-lane-llm-speedup AC-16
// (docs/fixes/2026-11-23-retire-lane-llm-speedup.md › ## Replaces).
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/gate-mutate-env-child.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { SLUG, cleanupAll } from './gate-mutate-static-kit.mjs';

const HOOKS = dirname(fileURLToPath(import.meta.url));
const GATE_OPTIONS_URL = pathToFileURL(join(HOOKS, 'stryker-gate-options.mjs')).href;
const STATIC = 'GATE_MUTATE_STATIC';
const PROGRESS = 'GATE_MUTATE_PROGRESS';

after(cleanupAll);

// ------------------------------------------------------------------------------ R-3
// A small seeded generator (fast-check is not installed for the hooks).
function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}
const pickOf = (r, list) => list[Math.floor(r() * list.length)];
const word = (r) => Array.from({ length: 1 + Math.floor(r() * 8) }, () => pickOf(r, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ_abcdefghij0123456789'.split(''))).join('');
const valueOf = (r) => pickOf(r, ['', 'ignore', 'IGNORE', '1', '/tmp/p.json', word(r), '=x= y']);
function genEnv(r) {
  const env = {};
  const n = Math.floor(r() * 12);
  for (let i = 0; i < n; i++) env[`K_${word(r)}`] = valueOf(r);
  if (r() < 0.7) env[STATIC] = valueOf(r);
  if (r() < 0.7) env[PROGRESS] = valueOf(r);
  if (r() < 0.3) env.GATE_MUTATE_TESTS = valueOf(r);
  if (r() < 0.3) env.PATH = valueOf(r);
  return env;
}
function genExtra(r) {
  const extra = {};
  const n = Math.floor(r() * 6);
  for (let i = 0; i < n; i++) extra[`X_${word(r)}`] = valueOf(r);
  if (r() < 0.3) extra.GATE_MUTATE_TESTS = valueOf(r);
  return extra;
}

test(`${SLUG} R-3: strykerChildEnv(e, extra) has neither GATE_MUTATE_STATIC nor GATE_MUTATE_PROGRESS and keeps every other key of e and extra`, async () => {
  const mod = await import(GATE_OPTIONS_URL);
  assert.equal(typeof mod.strykerChildEnv, 'function', 'stryker-gate-options.mjs exports strykerChildEnv');
  const r = rng(20261118);
  for (let i = 0; i < 300; i++) {
    const env = genEnv(r);
    const extra = r() < 0.15 ? undefined : genExtra(r);
    const envBefore = JSON.stringify(env);
    const out = mod.strykerChildEnv(env, extra);
    const ctx = `#${i} env=${envBefore} extra=${JSON.stringify(extra)}`;
    assert.equal(STATIC in out, false, `no ${STATIC}: ${ctx}`);
    assert.equal(PROGRESS in out, false, `no ${PROGRESS}: ${ctx}`);
    for (const [k, v] of Object.entries(env)) if (k !== STATIC && k !== PROGRESS) assert.equal(out[k], extra && k in extra ? extra[k] : v, `keeps ${k}: ${ctx}`);
    for (const [k, v] of Object.entries(extra ?? {})) if (k !== STATIC && k !== PROGRESS) assert.equal(out[k], v, `keeps extra ${k}: ${ctx}`);
    const expectedKeys = new Set([...Object.keys(env), ...Object.keys(extra ?? {})].filter((k) => k !== STATIC && k !== PROGRESS));
    assert.deepEqual(new Set(Object.keys(out)), expectedKeys, `no other key appears: ${ctx}`);
    assert.equal(JSON.stringify(env), envBefore, `the parent env is not mutated: ${ctx}`);
  }
});

test(`${SLUG} R-3: extra that names GATE_MUTATE_STATIC or GATE_MUTATE_PROGRESS does not bring them back`, async () => {
  const mod = await import(GATE_OPTIONS_URL);
  assert.equal(typeof mod.strykerChildEnv, 'function');
  const out = mod.strykerChildEnv({ A: '1', [STATIC]: 'ignore' }, { [PROGRESS]: '/x', B: '2' });
  assert.deepEqual(out, { A: '1', B: '2' });
});
