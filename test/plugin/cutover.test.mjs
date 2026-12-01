// examples/vendored-cutover/cutover.mjs: what it writes into a project's stryker.config.mjs,
// and its refusal when the project's vendored pipeline is not the imported one.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import { PLUGIN } from './kit.mjs';
import { GATED_ENGINE_UNSET, engineDrift, importedFrom, strykerImport } from '../../examples/vendored-cutover/cutover.mjs';

// A stryker.config.mjs as the cut-over leaves it, next to a stand-in engine.
function strykerConfig() {
  const dir = mkdtempSync(join(tmpdir(), 'gp-cutover-'));
  const engine = join(dir, 'engine');
  mkdirSync(engine);
  writeFileSync(join(engine, 'stryker-gate-options.mjs'), 'export const gateStrykerOptions = () => "from-engine"; export const RUNNER_HEAP = 1;\n');
  const config = join(dir, 'stryker.config.mjs');
  writeFileSync(config, `${strykerImport('gateStrykerOptions, RUNNER_HEAP')}\nconsole.log(gateStrykerOptions(), RUNNER_HEAP);\n`);
  return { engine, config };
}
const node = (file, env) => {
  const e = { ...process.env, ...env };
  delete e.NODE_TEST_CONTEXT;
  if (!('GATED_ENGINE' in env)) delete e.GATED_ENGINE;
  return spawnSync(process.execPath, [file], { encoding: 'utf8', env: e });
};

test('a stryker.config.mjs run without GATED_ENGINE fails loud and names the command that works', () => {
  assert.equal(
    GATED_ENGINE_UNSET,
    'GATED_ENGINE is not set. Run Stryker through `gated gate-mutate`, or by hand: GATED_ENGINE="$(gated path)" npx stryker run',
  );
  const { config } = strykerConfig();
  const r = node(config, {});
  assert.notEqual(r.status, 0);
  assert.ok(r.stderr.includes(`Error: ${GATED_ENGINE_UNSET}`), r.stderr);
});

test('a stryker.config.mjs run with GATED_ENGINE loads the engine options from there', () => {
  const { engine, config } = strykerConfig();
  const r = node(config, { GATED_ENGINE: engine });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), 'from-engine 1');
});

test('IMPORTED_FROM names the Acme commit the engine came from', () => {
  assert.equal(importedFrom(PLUGIN), '9440fc4fa45e78ac86d83e000c94bc6aaed7e5e4');
});

test('the cut-over refuses a vendored pipeline that changed since the imported commit, committed or not', () => {
  const root = mkdtempSync(join(tmpdir(), 'gp-drift-'));
  const git = (...a) => spawnSync('git', a, { cwd: root, encoding: 'utf8' });
  git('init', '-q');
  git('config', 'user.email', 't@t');
  git('config', 'user.name', 't');
  mkdirSync(join(root, '.claude', 'hooks'), { recursive: true });
  writeFileSync(join(root, '.claude', 'hooks', 'wf.mjs'), '1\n');
  writeFileSync(join(root, 'app.js'), '1\n');
  git('add', '-A');
  git('commit', '-qm', 'imported');
  const sha = git('rev-parse', 'HEAD').stdout.trim();

  assert.equal(engineDrift(root, sha), null);
  writeFileSync(join(root, 'app.js'), '2\n');
  git('commit', '-qam', 'app only');
  assert.equal(engineDrift(root, sha), null, 'a change outside .claude/{hooks,agents,skills} is no drift');

  writeFileSync(join(root, '.claude', 'hooks', 'wf.mjs'), '2\n');
  assert.match(engineDrift(root, sha), /in the working tree differ from/);
  git('commit', '-qam', 'engine edit');
  assert.match(engineDrift(root, sha), /in HEAD differ from/);
  assert.match(engineDrift(root, '0'.repeat(40)), /is not in this repository/);
});

test('cutover.mjs run as a script on a tree whose engine drifted changes nothing and exits 1', () => {
  const root = mkdtempSync(join(tmpdir(), 'gp-drift-'));
  const git = (...a) => spawnSync('git', a, { cwd: root, encoding: 'utf8' });
  git('init', '-q');
  mkdirSync(join(root, '.claude', 'hooks'), { recursive: true });
  writeFileSync(join(root, '.claude', 'hooks', 'wf.mjs'), '1\n');
  const r = spawnSync(process.execPath, [join(PLUGIN, 'examples', 'vendored-cutover', 'cutover.mjs'), root], { encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /^cutover: the vendored pipeline is not the one this plugin imported: 9440fc4fa45e78ac86d83e000c94bc6aaed7e5e4 is not in this repository/);
  assert.equal(git('status', '--porcelain').stdout, '?? .claude/\n');
});
