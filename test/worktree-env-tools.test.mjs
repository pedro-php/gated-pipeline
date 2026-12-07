// Fix hooks-tests-red-development — `worktree-env.mjs` links `.claude/tools/node_modules` (AC-2, AC-3).
// Rows come from spec-rows/hooks-tests-red-development.json (specRows).
// Run: node --test .claude/hooks/worktree-env-tools.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import {
  mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync, readdirSync, realpathSync,
  lstatSync, readlinkSync, readFileSync, existsSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { checkEnv, prepareEnv } from './worktree-env.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');

const git = (cwd, ...args) =>
  spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' });
const put = (file, text = 'x') => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
};
const noRun = () => ({ status: 0 });
const TOOLS = '.claude/tools';
const NM = '.claude/tools/node_modules';

// Snapshot without following symlinks.
function snap(root) {
  const out = {};
  const walk = (d, rel) => {
    for (const n of readdirSync(d).sort()) {
      const p = join(d, n);
      const r = rel ? `${rel}/${n}` : n;
      const st = lstatSync(p);
      if (st.isSymbolicLink()) out[r] = `link:${readlinkSync(p)}`;
      else if (st.isDirectory()) {
        out[r] = 'dir';
        walk(p, r);
      } else out[r] = `file:${readFileSync(p, 'utf8')}`;
    }
  };
  walk(root, '');
  return out;
}

// Real node_modules in every module dir, so the rest of the fixture never lands in `missing`.
function fillModules(root) {
  for (const m of ['server', 'socket', 'e2e']) {
    mkdirSync(join(root, m, 'node_modules'), { recursive: true });
    put(join(root, m, 'node_modules', 'a', 'i.js'));
    m === 'server' && put(join(root, m, 'node_modules', '.prisma', 'i.js'));
  }
}

// Main checkout (a real git repo) plus a real `git worktree` of it; only `.claude/tools` varies by row.
function build({ treePkg, mainModules }) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'wenv-tools-')));
  const main = join(dir, 'main');
  mkdirSync(main);
  git(main, 'init', '-q', '-b', 'main');
  put(join(main, '.gitmodules'), '[submodule "gateway-go"]\n\tpath = gateway-go\n\turl = https://example.invalid/e.git\n');
  for (const m of ['server', 'socket', 'landing', 'e2e']) put(join(main, m, 'package.json'), '{"name":"' + m + '"}');
  git(main, 'add', '.');
  git(main, 'commit', '-q', '-m', 'init');
  const evo = join(main, 'gateway-go');
  put(join(evo, 'a.txt'));
  git(evo, 'init', '-q', '-b', 'main');
  git(evo, 'add', '.');
  git(evo, 'commit', '-q', '-m', 'evo');
  fillModules(main);
  if (mainModules) {
    put(join(main, NM, 'jscpd', 'package.json'), '{"name":"jscpd"}');
    put(join(main, NM, 'jscpd', 'bin', 'jscpd.js'), 'bin');
    put(join(main, NM, 'other', 'index.js'), 'o');
    mkdirSync(join(main, NM, '.bin'), { recursive: true });
    symlinkSync('../jscpd/bin/jscpd.js', join(main, NM, '.bin', 'jscpd'));
  }
  const tree = join(dir, 'tree');
  git(main, 'worktree', 'add', '-q', '-b', 'item', tree);
  put(join(tree, 'gateway-go', 'a.txt'));
  fillModules(tree);
  treePkg && put(join(tree, TOOLS, 'package.json'), '{"name":"tools"}');
  return { dir, main, tree };
}

const yes = (v) => v === 'yes';

for (const row of specRows('hooks-tests-red-development', 'AC-2')) {
  test(`AC-2.${row.ex}: prepareEnv tools node_modules — ${row['expected: `done` contains `.claude/tools/node_modules`']}`, (t) => {
    const hasPkg = yes(row['tools `package.json` in the tree']);
    const hasMain = yes(row['tools `node_modules` in the main checkout']);
    const before = row['tools `node_modules` in the tree before'];
    const { dir, main, tree } = build({ treePkg: hasPkg, mainModules: hasMain });
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    if (/^link/.test(before)) {
      mkdirSync(join(tree, TOOLS), { recursive: true });
      symlinkSync(join(main, NM), join(tree, NM));
    }
    if (/^already prepared/.test(before)) prepareEnv(tree, { main, run: noRun });
    const mainBefore = hasMain ? snap(join(main, NM)) : null;

    const res = prepareEnv(tree, { main, run: noRun });

    // expected: `done` contains `.claude/tools/node_modules`
    assert.equal(res.done.includes(NM), yes(row['expected: `done` contains `.claude/tools/node_modules`']), JSON.stringify(res));
    // expected: `jscpd/package.json` and `.bin/jscpd` resolve in the tree
    const resolves = existsSync(join(tree, NM, 'jscpd', 'package.json')) && existsSync(join(tree, NM, '.bin', 'jscpd'));
    assert.equal(resolves, yes(row['expected: `jscpd/package.json` and `.bin/jscpd` resolve in the tree']), JSON.stringify(res));
    if (resolves) {
      const st = lstatSync(join(tree, NM));
      assert.ok(st.isDirectory() && !st.isSymbolicLink(), 'tree tools node_modules is a real directory');
      for (const e of readdirSync(join(main, NM))) {
        assert.equal(realpathSync(join(tree, NM, e)), realpathSync(join(main, NM, e)), e);
      }
    }
    // expected: main checkout intact
    if (yes(row['expected: main checkout intact'])) {
      hasMain && assert.deepEqual(snap(join(main, NM)), mainBefore);
      hasMain || assert.equal(existsSync(join(main, NM)), false);
    }
  });
}

for (const row of specRows('hooks-tests-red-development', 'AC-3')) {
  test(`AC-3.${row.ex}: checkEnv tools node_modules — ${row['expected: label in `missing`']}`, (t) => {
    const hasMain = yes(row['tools `node_modules` in the main checkout']);
    const treeState = row['tools `node_modules` in the tree'];
    // The cell is markdown code (`e2e`); the scope value is the text inside the backticks.
    const scopeCol = row.scope.replace(/^`([^`]+)`$/, '$1');
    const { dir, main, tree } = build({ treePkg: true, mainModules: hasMain });
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    if (/^link/.test(treeState)) symlinkSync(join(main, NM), join(tree, NM));
    if (/^prepared/.test(treeState)) prepareEnv(tree, { main, run: noRun });

    const res = checkEnv(tree, { main, ...(scopeCol === '—' ? {} : { scope: scopeCol }) });

    const label = row['expected: label in `missing`'];
    if (label === '—') {
      assert.ok(!res.missing.some((x) => x.includes(NM)), JSON.stringify(res.missing));
    } else {
      const exact = label.match(/`([^`]+)`/)[1];
      assert.ok(res.missing.includes(exact), JSON.stringify(res.missing));
    }
    assert.equal(res.ok, row['expected: `ok`'] === 'true', JSON.stringify(res));
  });
}
