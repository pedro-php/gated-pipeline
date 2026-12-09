// Feature retire-any-path — the retire lane takes any repo-relative path or glob, not only the
// `<app>/src` dirs of the config: a file's owner is the deepest configured package holding it, else
// the repo root; its tests are the owner's test pattern; a test that imports `node:test` runs on
// node's own runner (coverage by `--experimental-test-coverage`, no Stryker).
// Run: node scripts/run-tests.mjs retire-any-path.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as retire from './retire.mjs';
import { write } from './test-kit.mjs';
import { retireRepo, startRetire } from './retire-lane-kit.mjs';

const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});
const tempRoot = () => {
  const d = mkdtempSync(join(tmpdir(), 'retire-any-'));
  temps.push(d);
  return d;
};
// The repo the engine sits in, vendored at `.claude/hooks` (the suite's mirror).
const ENGINE_REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

const RULES = 'export const add = (a, b) => a + b;\nexport function sub(a, b) {\n  return a - b;\n}\n';
const RULES_TEST =
  "import { describe, test } from 'node:test';\n" +
  "import assert from 'node:assert/strict';\n" +
  "import { add, sub } from './rules.mjs';\n" +
  "import { cases } from './fixtures/cases.mjs';\n" +
  "describe('rules', () => {\n" +
  "  test('adds', () => assert.equal(add(...cases[0]), 3));\n" +
  "  test('subs', () => assert.equal(sub(3, 1), 99));\n" +
  '});\n';

function nodeRepo() {
  const root = tempRoot();
  write(root, 'tools/lint/rules.mjs', RULES);
  write(root, 'tools/lint/rules.test.mjs', RULES_TEST);
  write(root, 'tools/lint/fixtures/cases.mjs', 'export const cases = [[1, 2]];\n');
  write(root, 'node_modules/dep/dep.test.js', "require('node:test');\n");
  write(root, 'server/src/a/a.spec.ts', "it('x', () => {});\n");
  write(root, 'server/src/a/a.test.ts', "it('x', () => {});\n");
  write(root, 'e2e/flow.e2e-spec.ts', "it('x', () => {});\n");
  // A root-owned spec with no node:test (a Playwright spec, say): the root has no runner for it.
  write(root, 'e2e/login.spec.ts', "import { test } from '@playwright/test';\ntest('x', () => {});\n");
  return root;
}

// A slot that runs the command right here (the heavy queue is not under test).
const slot = {
  reentrant: true,
  async run(cmd, args, opts = {}) {
    const r = spawnSync(cmd, args, { cwd: opts.cwd, env: opts.env ?? process.env, encoding: 'utf8' });
    return { status: r.status, signal: r.signal, stdout: r.stdout, stderr: r.stderr };
  },
};
const ROOT_OWNER = { id: '.', dir: '.', runner: 'node' };

test('canonicalTarget takes any repo-relative path or glob', () => {
  for (const t of ['tools', 'tools/lint/**/*.test.mjs', 'landing/src', 'packages/contracts/src', 'socket', 'scripts/x.test.mjs']) {
    assert.deepEqual(retire.canonicalTarget(t), { target: t }, t);
  }
  assert.deepEqual(retire.canonicalTarget('./tools/'), { target: 'tools' });
  assert.deepEqual(retire.canonicalTarget('.'), { target: '**' });
});

test('canonicalTarget refuses vendor dirs, the engine and paths out of the repo', () => {
  assert.deepEqual(retire.canonicalTarget('server/node_modules/**'), { error: 'invalid target: node_modules' });
  assert.deepEqual(retire.canonicalTarget('.git/hooks'), { error: 'invalid target: .git' });
  assert.deepEqual(retire.canonicalTarget('/etc'), { error: 'invalid target: absolute path' });
  assert.deepEqual(retire.canonicalTarget('a/../b'), { error: 'invalid target: ..' });
  assert.deepEqual(retire.canonicalTarget('.claude/hooks/*.test.mjs', ENGINE_REPO), { error: 'invalid target: the engine' });
  assert.deepEqual(retire.canonicalTarget('.claude/hooks/*.test.mjs', tempRoot()), { target: '.claude/hooks/*.test.mjs' });
});

test("targetTestFiles: each owner's test pattern, no vendor dir, no db-spec or e2e-spec", () => {
  const root = nodeRepo();
  // server's pattern is `.spec.ts` / `.e2e-spec.ts`: its `.test.ts` is not a test of it.
  assert.deepEqual(retire.targetTestFiles(root, '**'), ['server/src/a/a.spec.ts', 'tools/lint/rules.test.mjs']);
  assert.deepEqual(retire.targetTestFiles(root, 'tools'), ['tools/lint/rules.test.mjs']);
  assert.deepEqual(retire.targetTestFiles(root, 'tools/lint/rules.test.mjs'), ['tools/lint/rules.test.mjs']);
  assert.deepEqual(retire.targetTestFiles(root, 'tools/**/*.test.mjs'), ['tools/lint/rules.test.mjs']);
  assert.deepEqual(retire.targetTestFiles(root, 'missing'), []);
});

test('listSubjects: a root-owned subject, its source off the fixtures dir', () => {
  const root = nodeRepo();
  const [s, ...rest] = retire.listSubjects(root, 'tools');
  assert.deepEqual(rest, []);
  assert.equal(s.subject, 'tools/lint/rules');
  assert.equal(s.pkg, '.');
  assert.deepEqual(s.tests, ['tools/lint/rules.test.mjs']);
  assert.deepEqual(s.source, ['tools/lint/rules.mjs']);
  const [srv] = retire.listSubjects(root, 'server');
  assert.equal(srv.pkg, 'server');
});

test('retireProtection: by the path, then by the owner given the root', () => {
  const root = tempRoot();
  assert.equal(retire.retireProtection({ file: 'tools/a.e2e-spec.ts' }), 'e2e-spec outside the runner');
  assert.equal(retire.retireProtection({ file: 'server/src/a.db-spec.ts' }), 'db-spec outside Stryker');
  assert.equal(retire.retireProtection({ file: 'web/node_modules/a.test.js' }), 'vendor dir');
  write(root, 'tools/a.test.mjs', "import { test } from 'node:test';\n");
  write(root, 'e2e/login.spec.ts', "import { test } from '@playwright/test';\n");
  assert.equal(retire.retireProtection({ file: 'tools/a.test.mjs' }, root), null);
  assert.equal(retire.retireProtection({ file: 'e2e/login.spec.ts' }, root), 'no runner');
  assert.equal(retire.retireProtection({ file: 'gateway-go/web/a.test.js' }, root), 'runner go not supported');
  assert.equal(retire.retireProtection({ file: '.claude/hooks/a.test.mjs' }, ENGINE_REPO), 'engine file');
  assert.equal(retire.retireProtection({ file: 'tools/a.test.mjs', readsSourceAsText: true }, root), 'reads source as text');
});

test('node runner: a test run names the failed tests by their full name', async () => {
  const root = nodeRepo();
  const all = await retire.retireDeps.runTests(root, ROOT_OWNER, { tests: ['tools/lint/rules.test.mjs'] }, slot);
  assert.equal(all.status, 1);
  assert.equal(all.failed, 1);
  assert.deepEqual(all.failedTitles, ['rules subs']);
  const one = await retire.retireDeps.runTests(root, ROOT_OWNER, { tests: ['tools/lint/rules.test.mjs'], pattern: '^rules adds$' }, slot);
  assert.equal(one.status, 0);
  assert.equal(one.failed, 0);
  assert.deepEqual(one.failedTitles, []);
});

test('node runner: coverage of one test by its name, repo-relative lines', async () => {
  const root = nodeRepo();
  const cov = await retire.retireDeps.runCoverage(root, ROOT_OWNER, ['tools/lint/rules.test.mjs'], slot, { pattern: '^rules adds$' });
  assert.equal(cov.error, undefined, cov.error);
  assert.ok(cov.files.includes('tools/lint/rules.mjs'), cov.files.join(', '));
  assert.ok(cov.lines['tools/lint/rules.mjs'].includes(1));
  assert.ok(!cov.lines['tools/lint/rules.mjs'].includes(3), 'sub is not run');
  const failing = await retire.retireDeps.runCoverage(root, ROOT_OWNER, ['tools/lint/rules.test.mjs'], slot);
  assert.match(failing.error, /^coverage run exited 1$/);
});

test('node runner: Stryker is refused, so a risk candidate there is kept', async () => {
  const out = await retire.retireDeps.runMutation(tempRoot(), ROOT_OWNER, { tests: ['a.test.mjs'], mutate: ['a.mjs'], reportRel: 'r.json' }, slot);
  assert.deepEqual(out, { error: 'Stryker does not run node:test' });
});

test('lcovLines reads SF/DA records into repo-relative covered lines', () => {
  const root = tempRoot();
  const text = `SF:${join(root, 'tools', 'b.mjs')}\nDA:1,1\nDA:2,0\nDA:4,3\nend_of_record\nSF:${join(root, 'tools', 'a.mjs')}\nDA:2,0\nend_of_record\n`;
  assert.deepEqual(retire.lcovLines(text, root, root), { files: ['tools/b.mjs'], lines: { 'tools/b.mjs': [1, 4] } });
});

test('wf start opens a retire item on a dir outside every package', () => {
  const root = retireRepo({ 'tools/lint/rules.mjs': RULES, 'tools/lint/rules.test.mjs': RULES_TEST });
  temps.push(root);
  const r = startRetire(root, 'tools', 'cleanup-tools');
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  const other = retireRepo();
  temps.push(other);
  const refused = startRetire(other, 'server/node_modules/**', 'cleanup-vendor');
  assert.notEqual(refused.status, 0);
  assert.match(`${refused.stdout}${refused.stderr}`, /invalid target: node_modules — nothing was started/);
});

// ---- end to end: `retire.mjs prove` on a root-owned node:test subject, real `node --test` coverage

const PROVE_TEST =
  "import { describe, test } from 'node:test';\n" +
  "import assert from 'node:assert/strict';\n" +
  "import { add, sub } from './rules.mjs';\n" +
  "describe('rules', () => {\n" +
  "  test('adds', () => assert.equal(add(1, 2), 3));\n" +
  "  test('adds again', () => assert.equal(add(2, 2), 4));\n" +
  "  test('subs', () => assert.equal(sub(3, 1), 2));\n" +
  '});\n';
const PROVE_FILE = 'tools/lint/rules.test.mjs';

async function proveAfterDeleting(title) {
  const kit = await import('./retire-lane-kit.mjs');
  const { ROOMY_MEMINFO } = await import('./heavy-kit.mjs');
  const root = retireRepo({ 'tools/lint/rules.mjs': RULES, [PROVE_FILE]: PROVE_TEST, 'package.json': '{ "type": "module" }\n' });
  temps.push(root);
  const other = title === 'adds' ? 'adds again' : 'adds';
  const plan = [kit.planLine({ file: PROVE_FILE, title: `rules ${title}`, origin: 'found', cover: `\`${PROVE_FILE}\` › \`rules ${other}\`` })];
  kit.walkRetireTo(root, 'tests', { plan, target: 'tools', slug: 'cleanup-tools' });
  write(root, PROVE_FILE, PROVE_TEST.split('\n').filter((l) => !l.includes(`test('${title}'`)).join('\n'));
  const slotDir = mkdtempSync(join(tmpdir(), 'retire-any-slot-'));
  temps.push(slotDir);
  const env = { ...process.env, HEAVY_SLOT_DIR: slotDir, HEAVY_SLOT_ID: '', HEAVY_MEMINFO: ROOMY_MEMINFO, CLAUDE_CODE_SESSION_ID: 's-1' };
  delete env.NODE_TEST_CONTEXT;
  const r = spawnSync(process.execPath, [join(root, '.claude/hooks/retire.mjs'), 'prove', 'tools/lint/rules'], { cwd: root, env, encoding: 'utf8' });
  const evidence = JSON.parse(readFileSync(retire.retireEvidencePath(root), 'utf8'));
  return { r, evidence, root };
}

test('prove: a deleted node:test whose lines another test covers is proved', async () => {
  const { r, evidence } = await proveAfterDeleting('adds');
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  const out = JSON.parse(r.stdout);
  assert.deepEqual([out.route, out.restored, out.strykerRuns], ['coverage', [], 0]);
  assert.equal(evidence.subjects['tools/lint/rules'].proof.route, 'coverage');
  assert.deepEqual(evidence.kept, [], JSON.stringify(evidence.kept));
});

test('prove: a deleted node:test that alone covers a line is kept for the lost coverage', async () => {
  const { r, evidence } = await proveAfterDeleting('subs');
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  assert.deepEqual(evidence.kept.map((k) => [k.id, k.reason]), [['P-1', 'lost coverage: tools/lint/rules.mjs:3']]);
});
