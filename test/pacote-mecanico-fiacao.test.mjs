// Fix hooks-pacote-contracts — the mechanic's wiring of the registry fact, end
// to end (AC-25 · AC-26): gate-mechanic.mjs, run as the CLI on a diff that
// touches packages/<x>/src/ while packages/<x> has no package.json, prints the
// `- Registry:` line in FACTS and exits 1. The unit rows (registryFact,
// renderFacts, mechanicFailed) pass even when collectMechanicFacts drops the
// fact or hands registryFact no files; this run does not.
// Run: node --test .claude/hooks/pacote-mecanico-fiacao.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { makeRepo, wf, write, featureDoc } from './test-kit.mjs';
import { scrubEnv, childEnv, tmp, legacyItem } from './heavy-kit.mjs';

scrubEnv();

const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

function runMechanic(root, env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [join(root, '.claude', 'hooks', 'gate-mechanic.mjs'), '--scope', 'specific'], {
      cwd: root,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.once('exit', (status) => resolve({ status, out, err }));
  });
}

test('AC-26: gate-mechanic on a diff under an unregistered packages/<x> prints `- Registry: pacote não registrado: packages/<x>` and exits 1', { timeout: 240000 }, async () => {
  const root = makeRepo();
  temps.push(root);
  const started = wf(root, ['start', 'x', 'fix', 'auto']);
  assert.equal(started.status, 0, started.stderr);
  legacyItem(root);
  write(root, started.json.artifacts.doc, featureDoc({ extra: '**Mutantes de spec:** não\n' }));
  for (const args of [['stage', 'tests'], ['stage', 'implementation', '--no-red-check', 'fixture']]) {
    const r = wf(root, args);
    assert.equal(r.status, 0, r.stderr);
  }
  write(root, 'packages/rascunho/src/a.ts', 'export const a = 1;\n');
  const queue = tmp('w-queue-');
  temps.push(queue);
  const env = childEnv({ CLAUDE_CODE_SESSION_ID: 's-1', CLAUDE_CODE_CHILD_SESSION: '', HEAVY_SLOT_DIR: queue });
  const res = await runMechanic(root, env);
  assert.match(res.out, /^- Registry: pacote não registrado: packages\/rascunho$/m, `${res.out}\n${res.err}`);
  assert.equal(res.status, 1, `${res.out}\n${res.err}`);
});
