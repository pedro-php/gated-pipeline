// Fix deploy-followups — AC-1 (planCommands plans ONE `scripts` test command)
// and AC-2 (its result weighs on the mechanic verdict). Rows come from the
// approved spec (spec-rows/deploy-followups.json); each fixture is derived from
// the row cells (backticked tokens, `nenhum`, `apagado`, ...).
// Run: node --test .claude/hooks/gate-mechanic-scripts.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { mutationRepo, wf, write } from './test-kit.mjs';
import { scrubEnv, childEnv, tmp } from './heavy-kit.mjs';
import { planCommands } from './gate-mechanic.mjs';

const require = createRequire(import.meta.url);
const { specRows } = require('../../spec-rows/load.cjs');

scrubEnv();
const made = [];
after(() => {
  for (const d of made) rmSync(d, { recursive: true, force: true });
});

const tokens = (cell) => [...String(cell).matchAll(/`([^`]+)`/g)].map((m) => m[1]);
const fileTokens = (cell) => tokens(cell).filter((t) => !t.endsWith('/'));
const none = (cell) => /nenhum/.test(String(cell));

function touch(root, rel, body = '') {
  const abs = join(root, rel);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, body);
}

function fixtureRoot(rels) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'gms-')));
  made.push(root);
  for (const rel of rels) touch(root, rel);
  return root;
}

const plan = (root, scope, files, tests) => planCommands({ packages: [], scope, tests, files, registry: [], root });
const scriptsCmds = (cmds) => cmds.filter((c) => c.pkg === 'scripts');
const globToRe = (glob) => new RegExp(`^${glob.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*')}$`);

// --------------------------------------------------------------------- AC-1

for (const row of specRows('deploy-followups', 'AC-1')) {
  const expected = row['esperado: comando do grupo `scripts`'];
  test(`deploy-followups AC-1.${row.ex}: ${expected}`, () => {
    const scope = tokens(row.escopo)[0];
    const deleted = /apagado/.test(row['arquivos do item']);
    const itemFiles = fileTokens(row['arquivos do item']);
    let tests = /qualquer|nenhum/.test(row['testes do item']) ? [] : fileTokens(row['testes do item']);
    if (/os dois/.test(row['testes do item'])) tests = itemFiles.filter((f) => /\.test\.mjs$/.test(f));
    const existing = deleted ? [] : [...itemFiles, ...tests];
    // A non-matching neighbour, so the stem/prefix rule is pinned.
    const neighbours = ['scripts/other.test.mjs'];

    if (row.ex === 'b') {
      const glob = tokens(expected).find((t) => t.includes('*'));
      const dir = dirname(glob);
      neighbours.push(`${dir}/hotfix-prod.test.mjs`, `${dir}/hotfix-prod.deploy.test.mjs`, `${dir}/hotfix-dev.test.mjs`);
      const root = fixtureRoot([...existing, ...neighbours]);
      const cmds = scriptsCmds(plan(root, scope, itemFiles, tests));
      const want = [...neighbours, ...existing].filter((f) => globToRe(glob).test(f)).sort();
      assert.ok(want.length >= 2);
      assert.equal(cmds.length, 1);
      assert.equal(cmds[0].kind, 'test');
      assert.equal(cmds[0].cmd, `node --test ${want.join(' ')}`);
      return;
    }
    if (row.ex === 'c') {
      const glob = tokens(expected).find((t) => t.includes('*'));
      const dir = dirname(glob);
      neighbours.push(`${dir}/run.test.mjs`, `${dir}/run-extra.test.mjs`, `${dir}/other.test.mjs`);
      const root = fixtureRoot([...existing, ...neighbours]);
      const cmds = scriptsCmds(plan(root, scope, itemFiles, tests));
      const want = [...neighbours, ...existing].filter((f) => globToRe(glob).test(f)).sort();
      assert.ok(want.length >= 2);
      assert.equal(cmds.length, 1);
      assert.equal(cmds[0].cmd, `node --test ${want.join(' ')}`);
      return;
    }
    if (row.ex === 'f') {
      const onDisk = [
        'scripts/a.test.mjs',
        'scripts/deep/b/c.test.mjs',
        'scripts/z.test.mjs',
        'scripts/deep/node_modules/q.test.mjs',
        'scripts/node_modules/p/y.test.mjs',
        'scripts/readme.md',
        '.claude/hooks/h.test.mjs',
      ];
      const root = fixtureRoot(onDisk);
      const all = plan(root, scope, [], []);
      const cmds = scriptsCmds(all);
      const want = onDisk.filter((f) => f.startsWith('scripts/') && f.endsWith('.test.mjs') && !f.includes('node_modules')).sort();
      assert.equal(cmds.length, 1);
      assert.equal(cmds[0].kind, 'test');
      assert.equal(cmds[0].cmd, `node --test ${want.join(' ')}`);
      const at = (pkg) => all.findIndex((c) => c.pkg === pkg);
      assert.ok(at('hooks') !== -1 && at('e2e') !== -1);
      assert.ok(at('hooks') < at('scripts') && at('scripts') < at('e2e'), all.map((c) => c.pkg).join(','));
      return;
    }
    if (row.ex === 'i') {
      const root = fixtureRoot([...existing, ...neighbours]);
      const all = plan(root, scope, itemFiles, tests);
      const hooks = all.filter((c) => c.pkg === 'hooks');
      const scripts = scriptsCmds(all);
      // interview-minors AC-15: the hooks `node --test` command is followed, once,
      // by the node-options gate step (pkg `hooks`, kind `test`).
      assert.equal(hooks.length, 2);
      assert.equal(scripts.length, 1);
      const [h, s] = [fileTokens(row['arquivos do item']).find((f) => f.startsWith('.claude/')), fileTokens(row['arquivos do item']).find((f) => f.startsWith('scripts/'))];
      assert.equal(hooks[0].cmd, `node --test ${h}`);
      assert.equal(hooks[0].kind, 'test');
      assert.equal(hooks[1].cmd, 'node .claude/hooks/node-options.mjs gate');
      assert.equal(hooks[1].kind, 'test');
      assert.equal(all.indexOf(hooks[1]), all.indexOf(hooks[0]) + 1);
      assert.equal(scripts[0].cmd, `node --test ${s}`);
      assert.ok(all.indexOf(hooks[1]) < all.indexOf(scripts[0]));
      return;
    }
    if (row.ex === 'j') {
      const root = fixtureRoot(['scripts/a.sh', 'scripts/deep/b.mjs', '.claude/hooks/h.test.mjs']);
      assert.deepEqual(scriptsCmds(plan(root, scope, [], [])), []);
      return;
    }
    if (row.ex === 'h') {
      const root = fixtureRoot([...existing, ...neighbours]);
      const cmds = scriptsCmds(plan(root, scope, itemFiles, tests));
      assert.equal(cmds.length, 1);
      const target = tests[0];
      assert.equal(cmds[0].cmd.split(' ').filter((p) => p === target).length, 1);
      assert.equal(cmds[0].cmd, `node --test ${target}`);
      return;
    }
    // a, d, e, g, k: the cell is either the exact command or "nenhum comando".
    const root = fixtureRoot([...existing, ...neighbours, ...(row.ex === 'k' ? ['scripts/x.test.mjs'] : [])]);
    const cmds = scriptsCmds(plan(root, scope, itemFiles, tests));
    if (none(expected)) {
      assert.deepEqual(cmds, []);
      return;
    }
    assert.equal(cmds.length, 1);
    assert.equal(cmds[0].kind, 'test');
    assert.equal(cmds[0].cmd, tokens(expected)[0]);
  });
}

test('deploy-followups AC-1 a scripts test listed only in the tests of the item is planned', () => {
  const only = 'scripts/so-nos-testes.test.mjs';
  const root = fixtureRoot([only, 'scripts/other.test.mjs']);
  const cmds = scriptsCmds(plan(root, 'specific', [], [only]));
  assert.equal(cmds.length, 1);
  assert.equal(cmds[0].kind, 'test');
  assert.equal(cmds[0].cmd, `node --test ${only}`);
});

test('deploy-followups AC-1 tests and files given in reverse order still plan a sorted command', () => {
  const tests = ['scripts/z.test.mjs', 'scripts/m.test.mjs'];
  const files = ['scripts/k.test.mjs', 'scripts/a.test.mjs'];
  const root = fixtureRoot([...tests, ...files]);
  const cmds = scriptsCmds(plan(root, 'specific', files, tests));
  assert.equal(cmds.length, 1);
  assert.equal(cmds[0].cmd, 'node --test scripts/a.test.mjs scripts/k.test.mjs scripts/m.test.mjs scripts/z.test.mjs');
});

// --------------------------------------------------------------------- AC-2

const BODIES = [
  ["import { test } from 'node:test';", "import assert from 'node:assert/strict';", "test('x', () => { assert.equal(1, 2); });", ''].join('\n'),
  ["import { test } from 'node:test';", "test('x', () => {});", ''].join('\n'),
  'const = ;\n',
];

for (const [i, row] of specRows('deploy-followups', 'AC-2').entries()) {
  const expected = row['esperado: fato do mecânico'];
  test(`deploy-followups AC-2.${row.ex}: ${row['teste de script']} → ${expected}`, () => {
    const root = mutationRepo({ 'README.md': 'x\n' });
    made.push(root);
    const started = wf(root, ['start', 'x', 'fix', 'auto']);
    assert.equal(started.status, 0, started.stderr + started.stdout);
    write(root, 'scripts/x.test.mjs', BODIES[i]);
    const r = spawnSync(process.execPath, [join(root, '.claude', 'hooks', 'gate-mechanic.mjs'), '--scope', 'specific', '--json'], {
      cwd: root,
      encoding: 'utf8',
      timeout: 120000,
      env: childEnv({ HEAVY_SLOT_DIR: tmp('gms-slot-'), CLAUDE_CODE_SESSION_ID: 's-1', CLAUDE_CODE_CHILD_SESSION: '' }),
    });
    const facts = JSON.parse(r.stdout);
    assert.ok(facts.files.includes('scripts/x.test.mjs'), `the item's changed files: ${JSON.stringify(facts.files)}`);
    const mine = facts.commands.filter((c) => c.pkg === 'scripts' && c.kind === 'test');
    assert.equal(mine.length, 1, `one scripts test command: ${JSON.stringify(facts.commands)}`);
    if (/nenhuma falha/.test(expected)) {
      assert.equal(mine[0].exit, 0);
      assert.deepEqual(facts.commands.filter((c) => c.exit !== 0), []);
    } else {
      assert.notEqual(mine[0].exit, 0);
      assert.equal(r.status, 1, 'the failing scripts test reproves the mechanic');
    }
  });
}

// ---- folders-without-spaces AC-6

const GUARD = 'scripts/path-names.test.mjs';
const GUARD_COL = '`scripts/path-names.test.mjs` existe';
const CMD_COL = 'esperado: comando `scripts`';

for (const row of specRows('folders-without-spaces', 'AC-6')) {
  test(`folders-without-spaces AC-6.${row.ex}: ${row[CMD_COL]}`, () => {
    const scope = tokens(row.escopo)[0];
    const itemFiles = fileTokens(row['arquivos do item']);
    const tests = itemFiles.filter((f) => /\.test\.mjs$/.test(f));
    const guardExists = /^sim/.test(row[GUARD_COL]);
    const root = fixtureRoot([...itemFiles, ...(guardExists ? [GUARD] : [])]);
    const cmds = scriptsCmds(plan(root, scope, itemFiles, tests));
    const expected = row[CMD_COL];
    if (none(expected)) {
      assert.deepEqual(cmds, []);
      return;
    }
    assert.equal(cmds.length, 1);
    assert.equal(cmds[0].kind, 'test');
    if (/contém/.test(expected)) {
      assert.equal(cmds[0].cmd.split(' ').filter((p) => p === tokens(expected)[0]).length, 1);
      return;
    }
    assert.equal(cmds[0].cmd, tokens(expected)[0]);
  });
}

test('folders-without-spaces AC-6 the guard listed in the item tests and present is planned once, sorted with the others', () => {
  const files = ['scripts/z.test.mjs', 'scripts/a.test.mjs'];
  const root = fixtureRoot([...files, GUARD]);
  const cmds = scriptsCmds(plan(root, 'specific', files, [...files, GUARD]));
  assert.equal(cmds.length, 1);
  assert.equal(cmds[0].cmd, `node --test scripts/a.test.mjs ${GUARD} scripts/z.test.mjs`);
});
