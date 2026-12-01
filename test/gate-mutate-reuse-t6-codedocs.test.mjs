// Item gate-mutate-reuse-speedup (run t6) — AC-16: `codeDocs({ root, paths, trees })` of
// gate-diff.mjs, one test per example row, on a real git repo with two trees.
// Run: node --test .claude/hooks/gate-mutate-reuse-t6-codedocs.test.mjs
import { specRows } from './mutate-incremental-kit.test.mjs';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { rowsOf, codeDocsFixture, fn, diffLib, json } from './gate-mutate-reuse-t6-kit.test.mjs';

const roots = [];
after(() => {
  for (const r of roots) rmSync(r, { recursive: true, force: true });
});

for (const row of specRows('gate-mutate-reuse-speedup', 'AC-16')) {
  test(`AC-16.${row.ex}: codeDocs — ${row['doc alterado']} / ${row['o que um arquivo de pacote contém']}`, async () => {
    const fx = codeDocsFixture(row);
    roots.push(fx.root);
    const codeDocs = await fn(diffLib, 'codeDocs');
    let got;
    try {
      got = codeDocs({ root: fx.root, paths: fx.paths, trees: fx.trees });
    } catch (e) {
      assert.fail(`codeDocs threw ${e?.name}: ${e?.message}`);
    }
    assert.deepEqual(got?.code, json(row['esperado: `code`']), `code: ${JSON.stringify(got)}`);
    assert.equal(got?.failClosed, json(row['esperado: `failClosed`']), `failClosed: ${JSON.stringify(got)}`);
  });
}

// The package files come from the registry's rule of paths (packages.mjs), never from a list in
// gate-diff.mjs: a package the registry gains is scanned, one only the tree before holds too, the
// submodule entry and a file of no package stay out.
const CITED = 'docs/knowledge/a.md';
async function registryRepo(before, after) {
  const { makeRepo, git, write } = await import('./test-kit.mjs');
  const root = makeRepo({ 'server/src/neutral.ts': 'export const neutral = 0;\n', ...before });
  roots.push(root);
  const beforeTree = git(root, ['rev-parse', 'HEAD^{tree}']);
  for (const rel of Object.keys(before)) if (!(rel in after)) rmSync(`${root}/${rel}`, { force: true });
  for (const [rel, content] of Object.entries(after)) write(root, rel, content);
  git(root, ['add', '-A']);
  git(root, ['commit', '-qm', 'after', '--allow-empty']);
  return { root, trees: [beforeTree, git(root, ['rev-parse', 'HEAD^{tree}'])] };
}
const registryOf = async (root) => (await import('./packages.mjs')).loadPackages(root).entries;

test('gate-mutate-reuse-speedup AC-16 a package the registry discovers is scanned: its spec cites the doc → code', async () => {
  const files = { 'packages/novo/package.json': '{"name":"novo"}\n', 'packages/novo/src/a.spec.ts': `'${CITED}'\n` };
  const { root, trees } = await registryRepo(files, files);
  assert.ok((await registryOf(root)).some((e) => e.dir === 'packages/novo'), 'fixture: the registry discovers the package');
  const codeDocs = await fn(diffLib, 'codeDocs');
  assert.deepEqual(codeDocs({ root, paths: [CITED], trees }), { code: [CITED], failClosed: null });
});

test('gate-mutate-reuse-speedup AC-16 a package only the tree before holds is scanned by its path, gone from the disk', async () => {
  const files = { 'packages/velho/package.json': '{"name":"velho"}\n', 'packages/velho/src/a.spec.ts': `'${CITED}'\n` };
  const { root, trees } = await registryRepo(files, {});
  assert.ok(!(await registryOf(root)).some((e) => e.dir === 'packages/velho'), 'fixture: the disk no longer holds the package');
  const codeDocs = await fn(diffLib, 'codeDocs');
  assert.deepEqual(codeDocs({ root, paths: [CITED], trees }), { code: [CITED], failClosed: null });
});

test('gate-mutate-reuse-speedup AC-16 the submodule entry of the registry stays out: a file under its dir that cites the doc is no package file', async () => {
  const sub = (await registryOf(process.cwd())).find((e) => e.kind === 'submodule');
  assert.ok(sub, 'the registry declares a submodule entry');
  const files = { [`${sub.dir}/pkg/x_test.go`]: `// '${CITED}'\n` };
  const { root, trees } = await registryRepo(files, files);
  const codeDocs = await fn(diffLib, 'codeDocs');
  assert.deepEqual(codeDocs({ root, paths: [CITED], trees }), { code: [], failClosed: null });
});

test('gate-mutate-reuse-speedup AC-16 a file right under the shared-packages dir is in no package', async () => {
  const files = { 'packages/LEIA.md': `'${CITED}'\n` };
  const { root, trees } = await registryRepo(files, files);
  const codeDocs = await fn(diffLib, 'codeDocs');
  assert.deepEqual(codeDocs({ root, paths: [CITED], trees }), { code: [], failClosed: null });
});
