// Feature agent-split-token-cut — the FACTS file of a round carries no diff:
// under `## Diff` an index, one line per package `- <pacote>: <arquivo> (<n>
// linhas)`, and each package's diff in `facts-round-<n>.diff-<pacote>.md`
// next to the FACTS, ending with `<!-- end of facts -->` (AC-9). The blocks of
// all the package files are, block by block, the diff the whole FACTS carried
// before (R-4).
//
// Fixtures: git repos in os.tmpdir() (test-kit makeRepo: hooks copied, base on
// `development`, work on `feature/x`) with stub packages server, socket,
// frontend and packages/contracts. writeFactsFile is driven in-process with a
// minimal FACTS; row f walks an item to round 2 like token-diet AC-24.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/agent-split-facts.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { existsSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import * as gm from './gate-mechanic.mjs';
import { commitAll, makeRepo, write } from './test-kit.mjs';
import { cleanup, fixtureEnv, fixtureRepo, ok, openRoundChecked, rng, pick, spans, state, track, walkItem } from './token-diet-kit.test.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
after(cleanup);

const END = '<!-- end of facts -->';
const STUB = (name) => `${JSON.stringify({ name, version: '0.0.0', private: true, scripts: { test: 'node -e 0' } }, null, 2)}\n`;
const PACKAGE_STUBS = {
  'server/package.json': STUB('server'),
  'socket/package.json': STUB('socket'),
  'frontend/package.json': STUB('frontend'),
  'packages/contracts/package.json': STUB('@acme/contracts'),
};
const ITEM_DOC = 'docs/features/2026-01-01-item-a.md';

// A FACTS object renderFacts can print: the diff is what the test is about.
function factsOf(round, files) {
  return {
    round,
    scope: 'specific',
    tier: 'reduced',
    axes: [],
    commands: [],
    greps: { acCoverage: 'n/a', repositories: [], swagger: [], asyncApi: [], pinned: [], docsLanguage: [], sourceText: [] },
    db: { run: false },
    weakened: 'clean',
    mutants: 'none',
    lenses: [],
    files,
  };
}

const lineCount = (t) => (t === '' ? 0 : t.split('\n').length - (t.endsWith('\n') ? 1 : 0));
const outDir = (root) => join(root, '.claude', 'state', 'out');

// The `## Diff` section of a FACTS file, up to the end marker.
function diffSection(text) {
  const at = text.indexOf('\n## Diff');
  assert.ok(at >= 0, 'the FACTS file has ## Diff');
  const end = text.lastIndexOf(END);
  return text.slice(at + '\n## Diff'.length, end < 0 ? undefined : end);
}

// Index lines `- <pacote>: <arquivo> (<n> linhas)` of the `## Diff` section.
function indexOf(text) {
  return diffSection(text)
    .split('\n')
    .map((l) => /^- (\S+): (\S+) \((\d+) linhas\)$/.exec(l.trim()))
    .filter(Boolean)
    .map((m) => ({ pkg: m[1], file: m[2], n: Number(m[3]) }));
}

// The package diff files of `round` in the out dir.
function diffFiles(root, round) {
  const dir = outDir(root);
  if (!existsSync(dir)) return [];
  const prefix = `facts-round-${round}.diff-`;
  return readdirSync(dir)
    .filter((f) => f.startsWith(prefix) && f.endsWith('.md'))
    .map((f) => f.slice(prefix.length, -'.md'.length))
    .sort();
}

// The `diff --git` blocks of a text, each without its trailing blank lines.
function blocksOf(text) {
  return String(text)
    .split(END)
    .join('')
    .split(/^(?=diff --git )/m)
    .filter((b) => b.startsWith('diff --git '))
    .map((b) => b.replace(/\s+$/, ''));
}

function assertFactsDiffPath(root, round, pkg) {
  assert.equal(typeof gm.factsDiffPath, 'function', 'gate-mechanic.mjs exports factsDiffPath(root, round, pacote)');
  const want = join(dirname(gm.factsFilePath(root, round)), `facts-round-${round}.diff-${pkg}.md`);
  assert.equal(gm.factsDiffPath(root, round, pkg), want, `factsDiffPath(root, ${round}, ${pkg})`);
  return want;
}

// ------------------------------------------------------------------ AC-9

// A repo where every path of `paths` exists on `development`, then is changed.
function changedRepo(paths) {
  const base = { ...PACKAGE_STUBS };
  for (const p of paths) base[p] = p.endsWith('.md') ? `# base\nline one\n` : p.includes('.env') ? 'FIXTURE_FLAG=old\n' : `export const base = 1;\n`;
  const root = track(makeRepo(base));
  for (const p of paths) write(root, p, p.endsWith('.md') ? `# base\nline one\nline two\n` : p.includes('.env') ? 'FIXTURE_FLAG=new\n' : `export const base = 2;\nexport const more = 3;\n`);
  return root;
}

// Item walked to round 2 with a change that shows no line (a deletion only).
function roundTwoRepo() {
  const root = fixtureRepo({ 'server/src/b.ts': 'export const b = 1;\nexport const c = 2;\n' });
  const env = fixtureEnv(root);
  walkItem(root, { slug: 'item-a', stage: 'validation', env });
  ok(openRoundChecked(root, env), 'round start 1');
  write(root, 'server/src/b.ts', 'export const b = 1;\n');
  ok(openRoundChecked(root, env), 'round start 2');
  assert.equal(state(root)?.gate?.round, 2, 'fixture: at round 2');
  return root;
}

for (const row of specRows('agent-split-token-cut', 'AC-9')) {
  test(`AC-9.${row.ex}: ${row['caminhos alterados']} → index ${row['esperado: índice sob `## Diff`']} · files ${row['esperado: arquivos de diff']}`, () => {
    const changed = String(row['caminhos alterados']).trim();
    const paths = spans(changed).map((p) => p.replace('docs/features/<item>.md', ITEM_DOC));
    let root;
    let round = 1;
    if (/^nada/.test(changed)) {
      root = roundTwoRepo();
      round = 2;
    } else if (/movido para/.test(changed)) {
      const [from, to] = paths;
      root = track(makeRepo({ ...PACKAGE_STUBS, [from]: 'export const moved = 1;\n' }));
      write(root, to, 'export const moved = 1;\n');
      rmSync(join(root, from));
      commitAll(root, 'move between packages');
    } else root = changedRepo(paths);

    const res = gm.writeFactsFile(root, factsOf(round, paths));
    assert.ok(res && !res.error, `writeFactsFile wrote: ${res?.error}`);
    const facts = readFileSync(gm.factsFilePath(root, round), 'utf8');
    assert.ok(!/^diff --git /m.test(facts), 'the FACTS file carries no diff block');
    assert.equal(facts.replace(/\n+$/, '').split('\n').at(-1), END, 'FACTS: end marker last');

    const wantIndex = spans(row['esperado: índice sob `## Diff`']);
    const files = String(row['esperado: arquivos de diff']).trim();
    if (wantIndex.length === 1 && wantIndex[0] === '(empty)') {
      assert.equal(typeof gm.factsDiffPath, 'function', 'gate-mechanic.mjs exports factsDiffPath(root, round, pacote)');
      assert.equal(diffSection(facts).trim(), '(empty)', 'index (empty)');
      assert.equal(files, 'nenhum', `arquivos understood: ${files}`);
      assert.deepEqual(diffFiles(root, round), [], 'no package diff file');
      return;
    }

    const index = indexOf(facts);
    assert.deepEqual(index.map((e) => e.pkg).sort(), [...wantIndex].sort(), 'one index line per package');
    assert.deepEqual(index.map((e) => e.pkg), index.map((e) => e.pkg).sort(), 'index in alphabetical order of the packages');
    assert.deepEqual(diffFiles(root, round), [...wantIndex].sort(), 'one diff file per package, nothing else');

    const wantFiles = files.split(/,\s*(?=`diff-)/).map((seg) => ({ pkg: spans(seg)[0].replace(/^diff-/, ''), rest: seg.replace(/^`[^`]*`\s*/, '') }));
    assert.deepEqual(wantFiles.map((f) => f.pkg).sort(), [...wantIndex].sort(), 'fixture: the files cell names the index packages');
    for (const { pkg, rest } of wantFiles) {
      const abs = assertFactsDiffPath(root, round, pkg);
      assert.ok(existsSync(abs), `${basename(abs)} written`);
      const text = readFileSync(abs, 'utf8');
      assert.equal(text.replace(/\n+$/, '').split('\n').at(-1), END, `${pkg}: end marker last`);
      const entry = index.find((e) => e.pkg === pkg);
      assert.ok(entry.file.endsWith(basename(abs)), `${pkg}: index names ${basename(abs)}`);
      assert.equal(entry.n, lineCount(text), `${pkg}: index gives the line count of its file`);
      const blocks = blocksOf(text);
      const count = /com os (\d+) blocos/.exec(rest);
      if (count) {
        assert.equal(blocks.length, Number(count[1]), `${pkg}: ${count[1]} blocks`);
        for (const p of paths) assert.ok(blocks.some((b) => b.startsWith(`diff --git a/${p} b/${p}`)), `${pkg}: block of ${p}`);
      } else if (/com a remoção/.test(rest)) {
        assert.equal(blocks.length, 1, `${pkg}: one block`);
        assert.match(blocks[0], /^deleted file mode/m, `${pkg}: the removal`);
        assert.ok(blocks[0].startsWith(`diff --git a/${paths[0]} b/${paths[0]}`), `${pkg}: block of ${paths[0]}`);
      } else if (/com a criação/.test(rest)) {
        assert.equal(blocks.length, 1, `${pkg}: one block`);
        assert.match(blocks[0], /^new file mode/m, `${pkg}: the creation`);
        assert.ok(blocks[0].startsWith(`diff --git a/${paths[1]} b/${paths[1]}`), `${pkg}: block of ${paths[1]}`);
      } else if (spans(rest).length) {
        assert.ok(text.includes(spans(rest)[0]), `${pkg}: has ${spans(rest)[0]}`);
      } else {
        assert.equal(rest, '', `arquivos understood: ${rest}`);
        const mine = paths.filter((p) => blocks.some((b) => b.startsWith(`diff --git a/${p} `)));
        assert.equal(mine.length, 1, `${pkg}: carries the block of its path`);
      }
    }
  });
}

// ------------------------------------------------------------------ R-4

// Where a path lands (AC-9): the registry packages, else .claude/docs/e2e/raiz.
function pkgOf(path) {
  for (const p of ['server', 'socket', 'frontend']) if (path.startsWith(`${p}/`)) return p;
  if (path.startsWith('packages/contracts/')) return 'contracts';
  for (const p of ['.claude', 'docs', 'e2e']) if (path.startsWith(`${p}/`)) return p;
  return 'raiz';
}

const DIRS = ['server/src', 'socket/src', 'frontend/src', 'packages/contracts/src', '.claude/hooks', 'docs/knowledge', 'e2e/tests', ''];
const extOf = (dir) => (dir === 'docs/knowledge' ? 'md' : dir === '.claude/hooks' ? 'mjs' : dir === 'frontend/src' ? 'tsx' : 'ts');
const contentOf = (path, r, k) => {
  const n = 1 + Math.floor(r() * 5);
  return `${Array.from({ length: n }, (_, i) => (path.endsWith('.md') ? `line ${k} alpha ${i}` : `export const v${k}x${i} = ${Math.floor(r() * 1000)};`)).join('\n')}\n`;
};
const pathIn = (dir, name) => (dir ? `${dir}/${name}` : name);

// The whole change as git gives it (tracked, no renames), split into blocks.
function wholeDiffBlocks(root) {
  const base = spawnSync('git', ['merge-base', 'HEAD', 'development'], { cwd: root, encoding: 'utf8' }).stdout.trim();
  const d = spawnSync('git', ['-c', 'core.quotePath=false', 'diff', '--no-renames', '--no-color', '--no-ext-diff', base], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return blocksOf(d.stdout).map((b) => ({ path: /^diff --git a\/(\S+) b\//.exec(b)[1], text: b }));
}

test('R-4: for generated diffs over several packages, the diff --git blocks of the facts-round-<n>.diff-*.md files are, block by block, the whole diff the FACTS carried before', () => {
  assert.equal(typeof gm.factsDiffPath, 'function', 'gate-mechanic.mjs exports factsDiffPath(root, round, pacote)');
  for (let seed = 1; seed <= 24; seed++) {
    const r = rng(seed * 7919);
    const base = { ...PACKAGE_STUBS };
    const names = [];
    for (let k = 0; k < 4 + Math.floor(r() * 6); k++) {
      const dir = pick(r, DIRS);
      const p = pathIn(dir, `gen-${seed}-${k}.${extOf(dir)}`);
      base[p] = contentOf(p, r, k);
      names.push(p);
    }
    const root = track(makeRepo(base));
    let k = 100;
    for (const p of names) {
      const op = pick(r, ['modify', 'modify', 'delete', 'move', 'keep']);
      if (op === 'modify') write(root, p, contentOf(p, r, k++));
      else if (op === 'delete') rmSync(join(root, p));
      else if (op === 'move') {
        const dir = pick(r, DIRS);
        write(root, pathIn(dir, `moved-${seed}-${k++}.${p.split('.').at(-1)}`), readFileSync(join(root, p), 'utf8'));
        rmSync(join(root, p));
      }
    }
    for (let j = 0; j < Math.floor(r() * 4); j++) {
      const dir = pick(r, DIRS);
      const p = pathIn(dir, `new-${seed}-${j}.${extOf(dir)}`);
      write(root, p, contentOf(p, r, k++));
    }
    commitAll(root, 'generated change');
    // Some edits stay uncommitted: the diff is of the working tree.
    for (const p of names) if (existsSync(join(root, p)) && r() < 0.3) write(root, p, contentOf(p, r, k++));

    const whole = wholeDiffBlocks(root);
    const res = gm.writeFactsFile(root, factsOf(1, [...new Set(whole.map((b) => b.path))]));
    assert.ok(res && !res.error, `seed ${seed}: writeFactsFile wrote: ${res?.error}`);

    const wantPkgs = [...new Set(whole.map((b) => pkgOf(b.path)))].sort();
    assert.deepEqual(diffFiles(root, 1), wantPkgs, `seed ${seed}: one diff file per package of the diff`);
    let total = 0;
    for (const pkg of wantPkgs) {
      const abs = gm.factsDiffPath(root, 1, pkg);
      assert.ok(existsSync(abs), `seed ${seed}: ${basename(abs)} at factsDiffPath`);
      const got = blocksOf(readFileSync(abs, 'utf8'));
      const want = whole.filter((b) => pkgOf(b.path) === pkg).map((b) => b.text);
      assert.deepEqual(got, want, `seed ${seed}: ${pkg} blocks = its blocks of the whole diff, in diff order`);
      total += got.length;
    }
    assert.equal(total, whole.length, `seed ${seed}: every block of the whole diff, once`);
  }
});
