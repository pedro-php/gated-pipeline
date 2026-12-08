// examples/vendored-cutover/cutover.mjs: what it writes into a project's stryker.config.mjs,
// and its refusal when the project's vendored pipeline is not the imported one.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import { PLUGIN } from './kit.mjs';
import { GATED_ENGINE_UNSET, engineDrift, importedFrom, readPlan, releaseCommit, strykerImport } from '../../examples/vendored-cutover/cutover.mjs';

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

test('IMPORTED_FROM names the commit the engine came from', () => {
  assert.equal(importedFrom(PLUGIN), '30d0efec3ed801d591bd6dc3d621db0934492446');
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
  assert.match(r.stderr, /^cutover: the vendored pipeline is not the one this plugin imported: 30d0efec3ed801d591bd6dc3d621db0934492446 is not in this repository/);
  assert.equal(git('status', '--porcelain').stdout, '?? .claude/\n');
});

test('the snippet is pinned to the release commit: the plugin checkout must be at tag v<version>', () => {
  const plugin = mkdtempSync(join(tmpdir(), 'gp-release-'));
  const git = (...a) => spawnSync('git', a, { cwd: plugin, encoding: 'utf8' });
  git('init', '-q');
  git('config', 'user.email', 't@t');
  git('config', 'user.name', 't');
  mkdirSync(join(plugin, '.claude-plugin'));
  writeFileSync(join(plugin, '.claude-plugin', 'plugin.json'), JSON.stringify({ version: '9.8.7' }));
  git('add', '-A');
  git('commit', '-qm', 'one');
  const one = git('rev-parse', 'HEAD').stdout.trim();
  assert.throws(() => releaseCommit(plugin), /is not at v9\.8\.7 .*no v9\.8\.7 tag/);
  assert.equal(releaseCommit(plugin, { allowUntagged: true }), one);
  git('tag', 'v9.8.7');
  assert.equal(releaseCommit(plugin), one);
  writeFileSync(join(plugin, '.claude-plugin', 'plugin.json'), JSON.stringify({ version: '9.8.7', x: 1 }));
  assert.throws(() => releaseCommit(plugin), /uncommitted changes/);
  git('commit', '-qam', 'two');
  assert.throws(() => releaseCommit(plugin), new RegExp(`v9\\.8\\.7 is ${one.slice(0, 7)}`));
});

test('the settings snippet names the plugin marketplace by github repo; cutover.mjs sets its ref', () => {
  const snippet = JSON.parse(readFileSync(join(PLUGIN, 'examples', 'vendored-cutover', 'settings.snippet.json'), 'utf8'));
  const { source } = snippet.extraKnownMarketplaces['pedro-php-gated'];
  assert.deepEqual({ source: source.source, repo: source.repo }, { source: 'github', repo: 'pedro-php/gated-pipeline' });
});

// A vendored project the example plan fits, committed: the plan's importedFrom is that commit.
function vendoredProject() {
  const root = mkdtempSync(join(tmpdir(), 'gp-cutover-run-'));
  const git = (...a) => spawnSync('git', a, { cwd: root, encoding: 'utf8' });
  const put = (rel, text) => {
    mkdirSync(join(root, rel, '..'), { recursive: true });
    writeFileSync(join(root, rel), text);
  };
  git('init', '-q');
  git('config', 'user.email', 't@t');
  git('config', 'user.name', 't');
  for (const f of ['wf.mjs', 'state.mjs', 'run-as-main.mjs', 'stryker-gate-options.mjs', 'wf.test.mjs', 'own-docs.test.mjs']) put(`.claude/hooks/${f}`, '// engine\n');
  put('.claude/agents/implementer.md', 'x\n');
  put('.claude/skills/fix/SKILL.md', 'x\n');
  put('.claude/skills/deploy/SKILL.md', 'On failure run `node .claude/hooks/worktree-env.mjs --prepare`.\n');
  put('.claude/settings.json', JSON.stringify({ env: { A: '1' }, hooks: { PreToolUse: [] }, permissions: { allow: ['Bash(node .claude/hooks/wf.mjs *)', 'Bash(npm test)'] } }));
  put('gated.config.json', '{}\n');
  for (const app of ['api', 'web']) put(`${app}/stryker.config.mjs`, "import { gateStrykerOptions } from '../.claude/hooks/stryker-gate-options.mjs';\nexport default gateStrykerOptions();\n");
  put('web/vitest.stryker.config.mjs', '// run by .claude/hooks/gate-mutate.mjs\n');
  put('scripts/ci/find-tested-ancestor.mjs', "import { runAsMain } from '../../.claude/hooks/run-as-main.mjs';\nif (runAsMain(process.argv[1], import.meta.url)) console.log('main');\n");
  put('scripts/e2e/run-queue.test.mjs', "import { kit } from '../../.claude/hooks/heavy-kit.mjs';\n");
  git('add', '-A');
  git('commit', '-qm', 'vendored');
  const plan = join(root, '..', `${root.split('/').pop()}-plan.json`);
  const example = JSON.parse(readFileSync(join(PLUGIN, 'examples', 'vendored-cutover', 'cutover.example.json'), 'utf8'));
  writeFileSync(plan, JSON.stringify({ ...example, importedFrom: git('rev-parse', 'HEAD').stdout.trim() }));
  return { root, plan, git };
}

test('cutover.mjs with the example plan rewrites the project for the plugin; --dry-run changes nothing', () => {
  const { root, plan, git } = vendoredProject();
  const script = join(PLUGIN, 'examples', 'vendored-cutover', 'cutover.mjs');
  const dry = spawnSync(process.execPath, [script, root, '--plan', plan, '--dry-run'], { encoding: 'utf8' });
  assert.equal(dry.status, 0, dry.stderr);
  assert.equal(git('status', '--porcelain').stdout, '');
  const r = spawnSync(process.execPath, [script, root, '--plan', plan, '--allow-untagged'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const read = (rel) => readFileSync(join(root, rel), 'utf8');
  assert.match(read('api/stryker.config.mjs'), /process\.env\.GATED_ENGINE/);
  assert.match(read('web/vitest.stryker.config.mjs'), /`gated gate-mutate`/);
  assert.match(read('.claude/skills/deploy/SKILL.md'), /`gated worktree-env --prepare`/);
  assert.match(read('scripts/ci/find-tested-ancestor.mjs'), /^function runAsMain\(/m);
  assert.equal(read('.claude/hooks/run-queue.test.mjs'), "import { kit } from './heavy-kit.mjs';\n");
  const settings = JSON.parse(read('.claude/settings.json'));
  assert.equal(settings.hooks, undefined);
  assert.deepEqual(settings.permissions.allow, ['Bash(npm test)', 'Bash(gated *)']);
  assert.deepEqual(settings.env, { A: '1' });
  assert.match(settings.extraKnownMarketplaces['pedro-php-gated'].source.ref, /^[0-9a-f]{40}$/);
  const left = git('status', '--porcelain').stdout.split('\n').filter(Boolean).sort();
  for (const gone of ['.claude/hooks/wf.mjs', '.claude/hooks/wf.test.mjs', '.claude/skills/fix/SKILL.md', 'scripts/e2e/run-queue.test.mjs']) assert.ok(left.includes(` D ${gone}`), `${gone} removed: ${left}`);
  assert.ok(!left.some((l) => l.includes('own-docs.test.mjs')), 'a kept test stays untouched');
});

test('readPlan: every field optional, the four item templates by default; a malformed edit is refused', () => {
  assert.deepEqual(readPlan(null).templates, ['feature.md', 'fix.md', 'hotfix.md', 'retire.md']);
  const bad = join(mkdtempSync(join(tmpdir(), 'gp-plan-')), 'p.json');
  writeFileSync(bad, JSON.stringify({ edits: [{ file: 'a' }] }));
  assert.throws(() => readPlan(bad), /each edit needs file, from and to/);
  assert.equal(readPlan(null).locale, 'en');
  writeFileSync(bad, JSON.stringify({ locale: 'fr' }));
  assert.throws(() => readPlan(bad), /plan: locale must be "en" or "pt-BR", not "fr"/);
});

test('cutover.mjs with locale pt-BR writes it to gated.config.json and takes the Portuguese templates', () => {
  const { root, plan, git } = vendoredProject();
  // The project's templates, unedited since the import.
  for (const t of ['feature.md', 'fix.md']) {
    mkdirSync(join(root, 'docs', 'templates'), { recursive: true });
    writeFileSync(join(root, 'docs', 'templates', t), `# old ${t}\n`);
  }
  git('add', '-A');
  git('commit', '-qm', 'templates');
  writeFileSync(plan, JSON.stringify({ ...JSON.parse(readFileSync(plan, 'utf8')), importedFrom: git('rev-parse', 'HEAD').stdout.trim(), locale: 'pt-BR' }));
  const script = join(PLUGIN, 'examples', 'vendored-cutover', 'cutover.mjs');
  const dry = spawnSync(process.execPath, [script, root, '--plan', plan, '--dry-run'], { encoding: 'utf8' });
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout + dry.stderr, /set locale pt-BR in gated\.config\.json/);
  assert.equal(git('status', '--porcelain').stdout, '');
  const r = spawnSync(process.execPath, [script, root, '--plan', plan, '--allow-untagged'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(readFileSync(join(root, 'gated.config.json'), 'utf8')).locale, 'pt-BR');
  for (const t of ['feature.md', 'fix.md'])
    assert.equal(readFileSync(join(root, 'docs', 'templates', t), 'utf8'), readFileSync(join(PLUGIN, 'templates', 'pt-BR', t), 'utf8'));
  assert.ok(!existsSync(join(root, 'docs', 'templates', 'hotfix.md')), 'a template the project did not keep is not added');
});
