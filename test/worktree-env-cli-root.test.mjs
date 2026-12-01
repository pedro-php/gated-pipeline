// AC-6: the CLI resolves the tree root from a subdirectory (findRoot), not process.cwd().
// Run: node --test .claude/hooks/worktree-env-cli-root.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, cpSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HOOKS = dirname(fileURLToPath(import.meta.url));
const git = (cwd, ...args) =>
  spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' });
const put = (file, text = 'x') => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
};

test('AC-6.cwd-subdir: CLI run from e2e/ checks the tree root and reports gateway-go missing', () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'wenvroot-')));
  try {
    const main = join(dir, 'main');
    mkdirSync(main);
    git(main, 'init', '-q', '-b', 'main');
    put(join(main, '.gitmodules'), '[submodule "gateway-go"]\n\tpath = gateway-go\n\turl = https://example.invalid/e.git\n');
    for (const m of ['server', 'socket', 'landing', 'e2e']) put(join(main, m, 'package.json'), '{"name":"' + m + '"}');
    git(main, 'add', '.');
    git(main, 'commit', '-q', '-m', 'init');
    put(join(main, 'gateway-go', 'a.txt'));
    const tree = join(dir, 'tree');
    git(main, 'worktree', 'add', '-q', '-b', 'item', tree);
    mkdirSync(join(tree, 'gateway-go'), { recursive: true });
    cpSync(HOOKS, join(tree, '.claude', 'hooks'), { recursive: true });
    const r = spawnSync(process.execPath, [join(tree, '.claude', 'hooks', 'worktree-env.mjs')], { cwd: join(tree, 'e2e'), encoding: 'utf8' });
    const detail = `stdout=${r.stdout} stderr=${r.stderr}`;
    assert.equal(r.status, 1, detail);
    assert.ok(JSON.parse(r.stdout).missing.includes('gateway-go'), detail);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ====================================================== escape-transferir-e-fork-velho-e2e
// AC-5 (CLI side): `--prepare --replace-stale` replaces a (desatualizado) copy; `--prepare` and
// `--replace-stale` alone never touch it.
import { createRequire } from 'node:module';
import { readdirSync, readFileSync, lstatSync } from 'node:fs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
const S2 = 'escape-transferir-e-fork-velho-e2e';

const dump = (d, rel = '') => {
  const out = {};
  for (const n of readdirSync(d).sort()) {
    const p = join(d, n);
    out[`${rel}${n}`] = lstatSync(p).isDirectory() ? 'dir' : readFileSync(p, 'utf8');
    if (lstatSync(p).isDirectory()) Object.assign(out, dump(p, `${rel}${n}/`));
  }
  return out;
};

for (const row of specRows('escape-transferir-e-fork-velho-e2e', 'AC-5').filter((r) => ['e', 'f', 'g', 'j'].includes(r.ex))) {
  test(`${S2} AC-5.${row.ex}: ${row.comando} with ${row.ambiente} → ${row.esperado}`, () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'wenvcli-')));
    try {
      const main = join(dir, 'main');
      mkdirSync(main);
      git(main, 'init', '-q', '-b', 'main');
      put(join(main, '.gitmodules'), '[submodule "gateway-go"]\n\tpath = gateway-go\n\turl = https://example.invalid/e.git\n');
      for (const m of ['server', 'socket', 'landing', 'e2e']) put(join(main, m, 'package.json'), '{"name":"' + m + '"}');
      git(main, 'add', '.');
      git(main, 'commit', '-q', '-m', 'init');
      const evoMain = join(main, 'gateway-go');
      put(join(evoMain, 'a.txt'), 'a');
      git(evoMain, 'init', '-q', '-b', 'main');
      git(evoMain, 'add', 'a.txt');
      git(evoMain, 'commit', '-q', '-m', 'A');
      const A = row.ex === 'j' ? 'a'.repeat(40) : git(evoMain, 'rev-parse', 'HEAD').stdout.trim();
      const tree = join(dir, 'tree');
      git(main, 'worktree', 'add', '-q', '-b', 'item', tree);
      git(tree, 'update-index', '--add', '--cacheinfo', `160000,${A},gateway-go`);
      for (const root of [main, tree]) {
        for (const m of ['server', 'socket', 'e2e']) put(join(root, m, 'node_modules', 'a', 'i.js'));
        put(join(root, 'server', 'node_modules', '.prisma', 'i.js'));
      }
      const evo = join(tree, 'gateway-go');
      put(join(evo, 'a.txt'), 'old');
      put(join(evo, '.worktree-gitlink'), `${'b'.repeat(40)}\n`);
      cpSync(HOOKS, join(tree, '.claude', 'hooks'), { recursive: true });
      const before = dump(evo);
      const args = row.comando.match(/--[a-z-]+/g);
      const r = spawnSync(process.execPath, [join(tree, '.claude', 'hooks', 'worktree-env.mjs'), ...args], { cwd: tree, encoding: 'utf8', timeout: 90000 });
      const detail = `${row.esperado} :: stdout=${r.stdout} stderr=${r.stderr}`;
      const out = JSON.parse(r.stdout);
      if (row.ex === 'e') {
        assert.equal(r.status, 0, detail);
        assert.ok(out.done.includes('gateway-go'), detail);
        assert.deepEqual(out.missing, [], detail);
        assert.equal(readFileSync(join(evo, 'a.txt'), 'utf8'), 'a', detail);
      } else {
        assert.equal(r.status, 1, detail);
        assert.ok(out.missing.includes('gateway-go (desatualizado)'), detail);
        assert.deepEqual(dump(evo), before, `copy intact :: ${detail}`);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}
