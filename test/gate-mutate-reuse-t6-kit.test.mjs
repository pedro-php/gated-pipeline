// Shared helpers of the gate-mutate-reuse-t6-*.test.mjs files (item
// gate-mutate-reuse-speedup, run t6: AC-16, AC-17, AC-18, AC-21, R-1). It holds no test of its own;
// it is named *.test.mjs so it sits under the test lock with the files that use it.
//
// The example rows come from spec-rows/gate-mutate-reuse-speedup.json (specRows); no row value is
// copied here. The prose cells are read clause by clause: a clause no helper understands fails the
// test as an assertion, so a row is never silently skipped.
import assert from 'node:assert/strict';
import { rmSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { makeRepo, mutationRepo, strykerEnv, git, write, read, walkTo, wf, mutantAt } from './test-kit.mjs';

export { git, write, read, mutationRepo, strykerEnv, walkTo, wf, mutantAt };
export { fn, diffLib, mutateLib, gateMutate, temps, cleanup, ok, spans, code, json, state, fakeSpec, newItem, wfRun, mutantsOf, reportOf, record, premutate, patchState } from './mutate-incremental-kit.test.mjs';

const require = createRequire(import.meta.url);
export const { specRows } = require('../../spec-rows/load.cjs');
export const SLUG = 'gate-mutate-reuse-speedup';

export const rowsOf = (ac) => specRows('gate-mutate-reuse-speedup', ac);

// -------------------------------------------------------------- AC-16 fixture

const ITEM_DOC = 'docs/features/2026-11-17-item.md';
const NEUTRAL = { 'server/src/neutral.ts': 'export const neutral = 0;\n' };

// "changed doc" cell → the `paths` handed to codeDocs.
export function pathsOf(cell) {
  const text = String(cell).trim();
  if (/^none\b/.test(text)) return [];
  const bare = text.replace(/\([^)]*\)/g, ' ');
  const out = [];
  const found = [...bare.matchAll(/`([^`]+)`/g)].map((m) => m[1]).filter((s) => s !== 'paths');
  out.push(...found);
  if (/item doc/.test(bare)) out.push(ITEM_DOC);
  if (/twice in/.test(bare)) out.push(...found);
  assert.ok(out.length > 0, `"changed doc" understood: ${cell}`);
  return out;
}

// Fixture of one AC-16 row: a real git repo with two trees. `docs` = the first docs/ path of the
// row, the token the package files cite when the cell says only "cites it".
export function codeDocsFixture(row) {
  const cell = String(row['what a package file contains']).trim();
  const paths = pathsOf(row['changed doc']);
  const doc = paths.find((p) => p.startsWith('docs/')) ?? 'docs/knowledge/a.md';
  const before = {};
  const after = {};
  let missing = null;
  let treesMode = 'both';
  let treesRaw = null;
  let m;
  if (/^—$|^none cites it$/.test(cell)) {
    // no package file cites anything
  } else if ((m = /^only `([^`]+)` \(outside any package\) cites it$/.exec(cell))) {
    before[m[1]] = `'${doc}'\n`;
    after[m[1]] = `'${doc}'\n`;
  } else if ((m = /^only in the before tree, `([^`]+)`: `([^`]*)`$/.exec(cell))) {
    before[m[1]] = `${m[2]}\n`;
  } else if ((m = /^`([^`]+)` in the after tree: `([^`]*)`$/.exec(cell))) {
    after[m[1]] = `${m[2]}\n`;
  } else if ((m = /^`([^`]+)`: `` (.*) ``$/.exec(cell))) {
    before[m[1]] = `${m[2]}\n`;
    after[m[1]] = `${m[2]}\n`;
  } else if ((m = /^the blob of `([^`]+)` in the after tree is missing from the repository/.exec(cell))) {
    after[m[1]] = `export const missing = 'unique-blob-${m[1]}';\n`;
    missing = m[1];
  } else if ((m = /^binary `([^`]+)`, no token$/.exec(cell))) {
    const bin = Buffer.from([0, 1, 2, 0xff, 0xfe, 0, 7, 8, 0, 9]);
    before[m[1]] = bin;
    after[m[1]] = bin;
  } else if ((m = /^5 MB `([^`]+)` that cites `([^`]+)` at the end$/.exec(cell))) {
    after[m[1]] = `${'// pad pad pad pad pad pad pad pad pad pad pad pad pad pad pad\n'.repeat(Math.ceil((5 * 1024 * 1024) / 61))}'${m[2]}'\n`;
  } else if ((m = /^`([^`]+)` cites only `([^`]+)`$/.exec(cell))) {
    before[m[1]] = `'${m[2]}'\n`;
    after[m[1]] = `'${m[2]}'\n`;
  } else if ((m = /^`([^`]+)`: `([^`]*)`/.exec(cell))) {
    before[m[1]] = `${m[2]}\n`;
    after[m[1]] = `${m[2]}\n`;
  } else if ((m = /^`trees\[0\]` is `([0-9a-f]{40})`/.exec(cell))) {
    treesMode = 'first-replaced';
    treesRaw = m[1];
  } else if (/^`trees` with a single sha$/.test(cell)) {
    treesMode = 'one';
  } else if ((m = /^`trees` = `(\[.*\])`$/.exec(cell))) {
    treesMode = 'raw';
    treesRaw = JSON.parse(m[1]);
  } else {
    assert.fail(`"what a package file contains" understood: ${cell}`);
  }

  const root = makeRepo({ ...NEUTRAL, ...before }, { branch: 'feature/x' });
  const beforeTree = git(root, ['rev-parse', 'HEAD^{tree}']);
  for (const rel of Object.keys(before)) if (!(rel in after)) rmSync(join(root, rel), { force: true });
  for (const [rel, content] of Object.entries(after)) write(root, rel, content);
  git(root, ['add', '-A']);
  git(root, ['commit', '-qm', 'after', '--allow-empty']);
  const afterTree = git(root, ['rev-parse', 'HEAD^{tree}']);
  if (missing) {
    const oid = git(root, ['rev-parse', `${afterTree}:${missing}`]);
    rmSync(join(root, '.git', 'objects', oid.slice(0, 2), oid.slice(2)), { force: true });
    assert.throws(() => git(root, ['cat-file', '-e', oid]), 'fixture: the blob is gone from the object store');
  }
  const trees =
    treesMode === 'one' ? [afterTree] : treesMode === 'raw' ? treesRaw : treesMode === 'first-replaced' ? [treesRaw, afterTree] : [beforeTree, afterTree];
  return { root, paths, trees };
}

// ------------------------------------------------------- AC-17 / AC-18 fixture

// A fixture of an item in validation: the base holds the guarding spec, a source with a risk axis
// (so a survivor fails the gate), `server/src/b.ts` with a content of its own (its blob is the one
// a row deletes), docs, and a socket spec that cites a contract.
export const SOCKET_DOC = 'docs/knowledge/contracts/socket-events.md';
export const BASE = {
  'server/src/a.ts': 'export const a = 1; // accountId\n',
  'server/src/a.spec.ts': "it('a', () => {});\n",
  'server/src/b.ts': "export const b = 2; // unique blob of b.ts\n",
  'server/package.json': '{}\n',
  'socket/src/x.spec.ts': `// contract read: '${SOCKET_DOC}'\nit('x', () => {});\n`,
  [SOCKET_DOC]: '# socket events\n',
  'docs/knowledge/x.md': '# x\n',
  'docs/knowledge/a.md': '# a\n',
};
export const A2 = 'export const a = 1; // accountId\nexport const z = 2;\n';
export const SURVIVED_A2 = JSON.stringify({ server: { files: { 'src/a.ts': { mutants: [mutantAt(2, 'Survived')] } } } });
export const WAIVER = 'fixture: survivors accepted';

export function itemRepo() {
  return mutationRepo(BASE);
}

export const runner = (root) => (args, extra = {}) => wf(root, args, strykerEnv(root, extra));

export function step(r, what) {
  assert.equal(r.status, 0, `${what}: ${r.stderr}${r.stdout}`);
  return r;
}

export const append = (root, rel, text) => write(root, rel, (read(root, rel) ?? '') + text);

// "cited by `X`" clauses: X gets a token of the doc before the snapshot (the "before" tree).
// Returns the text without them, plus a function that applies them.
function takeCitations(text, itemDocOf) {
  const cites = [...text.matchAll(/cited by `([^`]+)`/g)].map((m) => m[1]);
  return {
    rest: text.replace(/, cited by `[^`]+`/g, '').replace(/cited by no one/g, ''),
    cites,
    apply(root, token) {
      for (const file of cites) append(root, file, `// cites '${token ?? itemDocOf()}'\n`);
    },
  };
}

// "change" cell → { pre(root, doc), post(root, doc) }: `pre` writes what must be in the
// snapshot already (the citing files), `post` makes the change; both read the same clauses.
export function changeOf(cell) {
  const text = String(cell).trim();
  const missing = /blob of `([^`]+)` missing from the repository/.exec(text)?.[1] ?? null;
  const noBlob = text.replace(/,? with the blob of `[^`]+` missing from the repository/, '');
  const { rest, cites } = takeCitations(noBlob, () => null);
  const tokens = rest;
  const wholeDoc = /item doc/.test(tokens);
  const docs = [...tokens.replace(/item doc/g, '').matchAll(/`(docs\/[^`]+)`/g)].map((x) => x[1]);
  const code = [...tokens.matchAll(/`((?:server|socket)\/[^`]+)`/g)].map((x) => x[1]);
  const nothing = /^nothing$|^none$/.test(text);
  const onlyItem = /^only the item doc$/.test(text);
  assert.ok(nothing || onlyItem || wholeDoc || docs.length || code.length, `change understood: ${cell}`);
  const citedDocs = docs.length ? docs : [];
  return {
    pre(root, itemDoc) {
      for (const file of cites) {
        const token = wholeDoc && !docs.length ? itemDoc : citedDocs[0];
        append(root, file, `// cites '${token}'\n`);
      }
    },
    post(root, itemDoc) {
      if (wholeDoc || onlyItem) append(root, itemDoc, '\nA new line of prose.\n');
      for (const d of docs) append(root, d, '\none more line\n');
      for (const c of code) append(root, c, '// changed\n');
      if (missing) {
        const oid = git(root, ['rev-parse', `HEAD:${missing}`]);
        rmSync(join(root, '.git', 'objects', oid.slice(0, 2), oid.slice(2)), { force: true });
        assert.throws(() => git(root, ['cat-file', '-e', oid]), 'fixture: the blob is gone from the object store');
      }
    },
  };
}

export const stateOf = (root) => JSON.parse(readFileSync(join(root, '.claude', 'state', 'current.json'), 'utf8'));
export { existsSync };
