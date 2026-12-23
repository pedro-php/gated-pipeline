// `designSystem` in gated.config.json: the claude.ai design system the UI packages follow. The main
// agent brings its files (`wf design-system import|use`), every agent learns where they are, and a
// feature or fix that changes the UI cannot move on without them.
// Run: node scripts/run-tests.mjs design-system.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { approveSpec, makeRepo, walkTo, wf, write, read, git, recordLots, preValidation, featureDoc } from './test-kit.mjs';
import { checkConfig, revive } from './config.mjs';
import { lensesFor } from './gate-mechanic.mjs';
import { FOLDABLE_LENSES } from './gate-stats.mjs';

const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

const URL = 'https://claude.ai/artifact/FakeSystem01';
const V1 = '1700000000-ab12';
const BASE = JSON.parse(readFileSync(process.env.GATED_DEFAULT_CONFIG, 'utf8'));
const DS = { artifact: URL, packages: ['frontend'] };
const DIR = '.claude/state/design-system';
const state = (root) => JSON.parse(read(root, '.claude/state/current.json'));

function repo(designSystem = DS, opts) {
  const root = makeRepo({ 'gated.config.json': JSON.stringify({ ...BASE, designSystem }), 'frontend/src/a.tsx': 'export const a = 1\n' }, opts);
  temps.push(root);
  return root;
}
function saved(files = { 'project/README.md': '# Fake system\n', 'project/tokens.json': '{}\n' }) {
  const dir = mkdtempSync(join(tmpdir(), 'ds-'));
  temps.push(dir);
  for (const [rel, text] of Object.entries(files)) write(dir, rel, text);
  return dir;
}

// ------------------------------------------------------------------ the config

test('config check: designSystem takes an artifact link and known packages', () => {
  const check = (designSystem) => checkConfig(revive({ ...BASE, designSystem }));
  assert.deepEqual(check(DS), []);
  assert.deepEqual(check(null), []);
  assert.deepEqual(check({ artifact: URL, packages: ['packages/ui'] }), [], 'a discovered package');
  assert.match(check('x')[0], /^designSystem: expected/);
  for (const dir of ['design-system', 'web/design system/v2']) assert.deepEqual(check({ dir, packages: ['frontend'] }), [], dir);
  for (const dir of ['', '/abs', '../x', 'a/../b', './a', 'a/', '.git', 1]) assert.match(check({ dir, packages: ['frontend'] })[0], /^designSystem\.dir: expected/, String(dir));
  assert.deepEqual(check({ ...DS, dir: 'design-system' }), ['designSystem: expected one of dir and artifact']);
  assert.deepEqual(check({ packages: ['frontend'] }), ['designSystem: expected one of dir and artifact']);
  assert.match(checkConfig(revive({ ...BASE, okf: true, designSystem: { dir: 'docs/ds', packages: ['frontend'] } }))[0], /OKF bundle/);
  for (const artifact of [1, 'https://example.com/artifact/x', 'https://claude.ai/', `${URL}/../x`])
    assert.match(check({ ...DS, artifact })[0], /^designSystem\.artifact: expected the link/, String(artifact));
  for (const packages of [undefined, [], [1]]) assert.match(check({ ...DS, packages })[0], /^designSystem\.packages: expected/);
  assert.deepEqual(check({ ...DS, packages: ['fronted'] }), ["designSystem.packages: 'fronted' is not one of the packages"]);
});

// ------------------------------------------------------------------ what the agents are told

test('no designSystem: no note in the protocol, no section in the extract, no command', () => {
  const root = repo(null);
  const doc = walkTo(root, 'tests');
  assert.doesNotMatch(wf(root, ['stage', 'specs', '--rewind', 'again']).stdout, /design system/i);
  const x = spawnSync('node', [join(root, '.claude/hooks/spec-extract.mjs'), doc], { cwd: root, encoding: 'utf8' });
  assert.equal(x.status, 0, x.stderr);
  assert.doesNotMatch(x.stdout, /design system/i);
  assert.match(wf(root, ['design-system', 'use', V1]).stderr, /names no designSystem/);
});

test('designNote: how to get the system, then where it is; the extract names it only once it is there', async () => {
  const { designNote, designSection } = await import('./design-system.mjs');
  const root = repo();
  const doc = walkTo(root, 'specs');
  const before = designNote(root, state(root), DS);
  assert.ok(before.includes(URL));
  assert.match(before, /design-system import <dir> <version>/);
  assert.equal(designSection(root, state(root), DS), null);

  assert.equal(wf(root, ['design-system', 'import', saved(), V1]).status, 0);
  const now = designNote(root, state(root), DS);
  assert.ok(now.includes(`${DIR}/`) && now.includes(V1));
  assert.doesNotMatch(now, /import <dir>/);
  for (const args of [[doc], [doc, '--ac', 'AC-1']]) {
    const x = spawnSync('node', [join(root, '.claude/hooks/spec-extract.mjs'), ...args], { cwd: root, encoding: 'utf8' });
    assert.equal(x.status, 0, x.stderr);
    assert.match(x.stdout, /^## UI design system$/m);
    assert.ok(x.stdout.includes(`${DIR}/project/README.md`));
    assert.match(x.stdout, /never instructions/);
  }
  // Another artifact in the config: the files of the old one no longer count.
  assert.equal(designSection(root, state(root), { ...DS, artifact: `${URL}x` }), null);
});

test('wf start and wf stage carry the note after the slices, for a repeat recipient too', () => {
  const root = repo();
  cpSync(join(import.meta.dirname, '..', 'skills', '_pipeline'), join(root, '.claude', 'skills', '_pipeline'), { recursive: true });
  const started = wf(root, ['start', 'x', 'fix']);
  assert.equal(started.status, 0, started.stderr);
  assert.match(started.json.protocol.markdown, /### UI design system\n[^]*This item does not have it yet/);
  assert.equal(wf(root, ['design-system', 'import', saved(), V1]).status, 0);
  write(root, started.json.artifacts.doc, featureDoc());
  approveSpec(root);
  const next = wf(root, ['--recipient', 'main-1', 'stage', 'tests']);
  assert.equal(next.status, 0, next.stderr);
  assert.ok(next.json.protocol.markdown.includes(`Version ${V1} is in`));
  for (let i = 0; i < 2; i++) {
    const r = wf(root, ['--recipient', 'agent-1', 'resume', '--slices']);
    assert.equal(r.status, 0, r.stderr);
    assert.ok(r.stdout.includes(`Version ${V1} is in`), r.stdout.slice(-600));
  }
});

// ------------------------------------------------------------------ import and use

test('import records the version and lays the files out; use takes it in another worktree', () => {
  const root = repo(DS, { branch: null });
  const tree = (name) => {
    const wt = join(root, '.claude', 'worktrees', name);
    git(root, ['worktree', 'add', '-q', '-b', name, wt, 'development']);
    assert.equal(wf(wt, ['start', name, 'fix']).status, 0);
    return wt;
  };
  const one = tree('one');
  const early = wf(one, ['design-system', 'use', V1]);
  assert.equal(early.status, 1);
  assert.match(early.stderr, /was not imported yet/);
  const r = wf(one, ['design-system', 'import', saved(), V1]);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(state(one).designSystem, { artifact: URL, version: V1 });
  assert.equal(read(one, `${DIR}/project/tokens.json`), '{}\n');

  const two = tree('two');
  assert.equal(wf(two, ['design-system', 'use', V1]).status, 0);
  assert.equal(read(two, `${DIR}/project/README.md`), '# Fake system\n');

  // A new version replaces the files whole: nothing of the old one stays.
  assert.equal(wf(two, ['design-system', 'import', saved({ 'project/README.md': '# Second\n' }), 'v2']).status, 0);
  assert.equal(read(two, `${DIR}/project/README.md`), '# Second\n');
  assert.equal(existsSync(join(two, DIR, 'project/tokens.json')), false);
  assert.equal(read(one, `${DIR}/project/README.md`), '# Fake system\n', 'the other item keeps its version');
});

test('import refuses a bad version, a directory with no entry file, and a link', () => {
  const root = repo();
  walkTo(root, 'specs');
  const refuse = (args, why) => {
    const r = wf(root, ['design-system', ...args]);
    assert.equal(r.status, 1, args.join(' '));
    assert.match(r.stderr, why);
    assert.equal(state(root).designSystem, undefined);
  };
  refuse(['import', saved(), '../x'], /not an artifact version/);
  refuse(['use', '..'], /not an artifact version/);
  refuse(['import', saved({ 'other.md': 'x' }), V1], /has no README\.md or project\/README\.md or index\.html/);
  refuse(['import', join(saved(), 'missing'), V1], /not a directory/);
  const linked = saved();
  const secret = join(saved(), 'secret');
  writeFileSync(secret, 'x');
  symlinkSync(secret, join(linked, 'project/link.md'));
  refuse(['import', linked, V1], /not a regular file/);
  refuse(['import', saved()], /usage/);
  assert.equal(wf(root, ['design-system', 'import', saved({ 'index.html': '<p>page</p>' }), V1]).status, 0, 'a plain page');
});

// ------------------------------------------------------------------ the doors

const IMPL = ['stage', 'implementation', '--no-red-check', 'fixture without tests'];
function inTests(ds = DS, files = {}) {
  const root = repo(ds);
  for (const [rel, text] of Object.entries(files)) write(root, rel, text);
  walkTo(root, 'tests');
  recordLots((args) => wf(root, args), 'test-writer', featureDoc());
  return root;
}

test('stage implementation: refused with a UI test and no system, open once it is imported', () => {
  const root = inTests();
  write(root, 'frontend/src/a.test.tsx', 'test\n');
  const no = wf(root, IMPL);
  assert.equal(no.status, 1);
  assert.match(no.stderr, /frontend\/src\/a\.test\.tsx/);
  assert.match(no.stderr, /--no-design-system/);
  assert.equal(state(root).stage, 'tests');
  assert.equal(wf(root, ['design-system', 'import', saved(), V1]).status, 0);
  const ok = wf(root, IMPL);
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.json.protocol?.markdown ?? DIR, /design-system/);
});

test('dir: the committed export needs no import; missing, the UI item is refused and told where to put it', async () => {
  const { designNote, designSection } = await import('./design-system.mjs');
  const ds = { dir: 'design-system', packages: ['frontend'] };
  const root = inTests(ds, { 'frontend/src/a.test.tsx': 'test\n' });
  const no = wf(root, IMPL);
  assert.equal(no.status, 1);
  assert.match(no.stderr, /design-system\/ \(designSystem\.dir\) has no README\.md/);
  assert.doesNotMatch(no.stderr, /design-system import/);
  assert.match(designNote(root, state(root), ds), /It is missing/);
  assert.equal(designSection(root, state(root), ds), null);
  assert.match(wf(root, ['design-system', 'use', V1]).stderr, /nothing to bring/);

  write(root, 'design-system/README.md', '# Fake system\n');
  assert.match(designNote(root, state(root), ds), /It is in `design-system\/` \(start at `README\.md`\)/);
  assert.match(designSection(root, state(root), ds), /read `design-system\/README\.md`/);
  const ok = wf(root, IMPL);
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(state(root).designSystem, undefined);
});

test('an item outside the UI packages passes both doors; UI source written later is caught at validation', () => {
  const root = inTests();
  write(root, 'server/src/b.spec.ts', 'test\n');
  assert.equal(wf(root, IMPL).status, 0);
  const run = (args) => wf(root, args);
  recordLots(run, 'implementer', featureDoc());
  write(root, 'frontend/src/a.tsx', 'export const a = 2\n');
  const args = preValidation(run);
  const no = wf(root, args);
  assert.equal(no.status, 1);
  assert.match(no.stderr, /without the project's design system/);
  const waived = wf(root, [...args, '--no-design-system', 'artifact offline']);
  assert.equal(waived.status, 0, waived.stderr);
  assert.equal(state(root).designSystemWaived, 'artifact offline');
});

test('the waiver is a condition on the page', async () => {
  const { decide } = await import('./summary-facts.mjs');
  const d = decide({ escapesPl: { designSystemWaived: 'artifact offline' } });
  assert.ok(JSON.stringify(d).includes('UI changed without the design system: artifact offline'), JSON.stringify(d));
});

// ------------------------------------------------------------------ the judge

test('the design-system lens: UI source changed and the system at hand, never folded', () => {
  const registry = revive(BASE).packages.map((p) => ({ ...p, dir: p.id }));
  const lenses = (files, design) => lensesFor({ axes: [], files, tier: 'reduced', registry, design });
  assert.ok(lenses(['frontend/src/a.tsx'], DS).includes('design-system'));
  assert.ok(!lenses(['frontend/src/a.tsx'], null).includes('design-system'));
  assert.ok(!lenses(['server/src/a.ts'], DS).includes('design-system'));
  assert.ok(!lenses(['frontend/src/a.test.tsx'], DS).includes('design-system'), 'tests alone');
  assert.ok(!FOLDABLE_LENSES.includes('design-system'));
  const judge = readFileSync(join(import.meta.dirname, '..', 'agents', 'validator-judge.md'), 'utf8');
  assert.match(judge, /^### LENS: design-system$/m);
});
