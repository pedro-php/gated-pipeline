// Fix gateway-go-worktree-precondition — `wf.mjs` side: `start` prepares the
// environment (AC-4) and the round-spending steps refuse an incomplete one (AC-5).
// Rows come from spec-rows/gateway-go-worktree-precondition.json (specRows).
// Run: node --test .claude/hooks/worktree-env-wf.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtempSync, mkdirSync, writeFileSync, readdirSync, cpSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, basename } from 'node:path';
import { mutationRepo, strykerEnv, strykerCalls, wf, git, write, read, featureDoc, approveSpec, recordLots } from './test-kit.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
const SLUG = 'gateway-go-worktree-precondition';

const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

const STATE = join('.claude', 'state', 'current.json');
const rawState = (root) => read(root, STATE);
const stateOf = (root) => JSON.parse(rawState(root) ?? 'null');

// Main checkout = a git repo with a real submodule `gateway-go` (which lists a nested
// `gateway-lib` in its own .gitmodules); tree = a real `git worktree` of it, whose
// submodule dir starts empty. No fixture module has a registry `worktreeLocal` that
// would run npm: only `server` has a package.json, and its node_modules is copied.
function build() {
  const dir = mkdtempSync(join(tmpdir(), 'wenvwf-'));
  temps.push(dir);
  const sub = join(dir, 'sub');
  mkdirSync(sub);
  git(sub, ['init', '-q', '-b', 'main']);
  git(sub, ['config', 'user.email', 't@t']);
  git(sub, ['config', 'user.name', 't']);
  write(sub, 'a.txt', 'x');
  write(sub, '.gitmodules', '[submodule "gateway-lib"]\n\tpath = gateway-lib\n\turl = https://example.invalid/w.git\n');
  write(sub, 'gateway-lib/a.txt', 'x');
  git(sub, ['add', '-A']);
  git(sub, ['commit', '-qm', 'sub']);

  const main = mutationRepo({ 'server/package.json': '{}\n', 'notes.txt': 'one\n' }, { branch: null });
  temps.push(main);
  git(main, ['-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', sub, 'gateway-go']);
  git(main, ['add', '-A']);
  git(main, ['commit', '-qm', 'submodule']);
  git(main, ['checkout', '-qb', 'feature/x']);
  write(main, 'server/node_modules/a/i.js', 'x');
  // A symlinked node_modules is a file to git: exclude it too, as an ignored dir is.
  write(main, join('.git', 'info', 'exclude'), 'node_modules\n');
  const tree = join(dir, 'tree');
  git(main, ['worktree', 'add', '-q', '-b', 'wt', tree]);
  // The tree gets a complete environment; each row breaks one piece after seeding.
  const notGit = (src) => basename(src) !== '.git';
  cpSync(join(main, 'gateway-go'), join(tree, 'gateway-go'), { recursive: true, filter: notGit });
  cpSync(join(main, 'server', 'node_modules'), join(tree, 'server', 'node_modules'), { recursive: true });
  return { main, tree };
}

const emptyDir = (dir) => {
  for (const e of readdirSync(dir)) e === '.git' || rmSync(join(dir, e), { recursive: true, force: true });
};

const run = (root, main, args) => wf(root, args, strykerEnv(main));
function ok(r, what) {
  assert.equal(r.status, 0, `${what}: ${r.stderr}${r.stdout}`);
  return r;
}

// Walk the item `x` (fix) with a complete environment up to `stage`.
function walk(root, main, stage) {
  const started = ok(run(root, main, ['start', 'x', 'fix']), 'start');
  const doc = started.json?.artifacts?.doc;
  assert.ok(doc, 'wf start names the item doc');
  write(root, doc, featureDoc());
  approveSpec(root, (a) => run(root, main, a));
  ok(run(root, main, ['stage', 'tests']), 'stage tests');
  recordLots((a) => run(root, main, a), 'test-writer', featureDoc());
  ok(run(root, main, ['stage', 'implementation', '--no-red-check', 'fixture']), 'stage implementation');
  recordLots((a) => run(root, main, a), 'implementer', featureDoc());
  if (stage === 'implementation') return;
  ok(run(root, main, ['model', 'preflight', 'fixture-model']), 'model preflight');
  ok(run(root, main, ['round', 'premutate']), 'round premutate');
  ok(run(root, main, ['stage', 'validation']), 'stage validation');
}
function openRound(root, main) {
  ok(run(root, main, ['round', 'premutate']), 'round premutate');
  return ok(run(root, main, ['round', 'start']), 'round start');
}

// ---------------------------------------------------------------------- AC-4

for (const row of specRows('gateway-go-worktree-precondition', 'AC-4')) {
  test(`AC-4.${row.ex}: wf start prepares the environment — ${row['expected']}`, () => {
    const { main, tree } = build();
    // Every AC-4 row starts from a tree whose submodule dir is empty.
    emptyDir(join(tree, 'gateway-go'));
    switch (row.ex) {
      case 'a': {
        const r = run(tree, main, ['start', 'x', 'fix']);
        assert.equal(r.status, 0, r.stderr);
        assert.ok(stateOf(tree), 'item created');
        assert.ok(r.json?.env?.done?.includes('gateway-go'), JSON.stringify(r.json?.env));
        assert.ok(!r.json.env.missing.includes('gateway-go'), JSON.stringify(r.json.env));
        break;
      }
      case 'b': {
        emptyDir(join(main, 'gateway-go'));
        const r = run(tree, main, ['start', 'x', 'fix']);
        assert.equal(r.status, 0, r.stderr);
        assert.ok(stateOf(tree), 'item created');
        assert.ok(r.json?.env?.missing?.includes('gateway-go'), JSON.stringify(r.json?.env));
        break;
      }
      case 'c': {
        const r = run(tree, main, ['start', 'Invalid Slug!', 'fix']);
        assert.equal(r.status, 1, r.stdout);
        assert.match(r.stderr, /^wf: /);
        assert.equal(rawState(tree), null, 'no item');
        assert.deepEqual(readdirSync(join(tree, 'gateway-go')), [], 'nothing prepared');
        break;
      }
      case 'd': {
        // Unexpected failure inside prepareEnv: the tree's own copy of the module throws.
        writeFileSync(
          join(tree, '.claude', 'hooks', 'worktree-env.mjs'),
          'export function checkEnv() { return { ok: true, missing: [] }; }\n' +
            "export function prepareEnv() { throw new Error('boom-prepare-env'); }\n" +
            // wf.mjs also imports the stale-copy suffix.
            "export const STALE = '(outdated)';\n"
        );
        const r = run(tree, main, ['start', 'x', 'fix']);
        assert.equal(r.status, 0, r.stderr);
        assert.ok(stateOf(tree), 'item created');
        assert.ok(
          (r.json?.env?.warnings ?? []).some((w) => String(w).includes('boom-prepare-env')),
          JSON.stringify(r.json?.env)
        );
        break;
      }
      default:
        assert.fail(`row ${row.ex} has no assertion`);
    }
  });
}

// ---------------------------------------------------------------------- AC-5

const refusal = (r, before, root) => {
  assert.equal(r.status, 1, `exit: ${r.stdout}${r.stderr}`);
  assert.match(r.stderr, /^wf: /m);
  assert.equal(rawState(root), before, 'state untouched');
};

for (const row of specRows('gateway-go-worktree-precondition', 'AC-5')) {
  test(`AC-5.${row.ex}: ${row.command} with ${row['environment']} → ${row['expected']}`, () => {
    const { main, tree } = build();
    switch (row.ex) {
      case 'a': {
        walk(tree, main, 'validation');
        emptyDir(join(tree, 'gateway-go'));
        const before = rawState(tree);
        const r = run(tree, main, ['round', 'start']);
        refusal(r, before, tree);
        assert.match(r.stderr, /gateway-go/);
        assert.match(r.stderr, /worktree-env\.mjs --prepare/);
        assert.deepEqual(stateOf(tree).gate?.snapshots ?? [], [], 'no snapshot');
        assert.ok(!stateOf(tree).gate?.round, 'round unchanged');
        break;
      }
      case 'b': {
        walk(tree, main, 'validation');
        const r = openRound(tree, main);
        assert.equal(r.json?.round, 1);
        assert.equal(stateOf(tree).gate.round, 1);
        break;
      }
      case 'c': {
        walk(tree, main, 'validation');
        rmSync(join(tree, 'server', 'node_modules'), { recursive: true });
        const before = rawState(tree);
        const calls = strykerCalls(main).length;
        const r = run(tree, main, ['round', 'premutate']);
        refusal(r, before, tree);
        assert.match(r.stderr, /server\/node_modules/);
        assert.equal(strykerCalls(main).length, calls, 'gate-mutate did not run');
        assert.deepEqual(stateOf(tree).gate.premutate, JSON.parse(before).gate.premutate);
        break;
      }
      case 'd': {
        walk(tree, main, 'implementation');
        ok(run(tree, main, ['model', 'preflight', 'fixture-model']), 'model preflight');
        ok(run(tree, main, ['round', 'premutate']), 'round premutate');
        emptyDir(join(tree, 'gateway-go', 'gateway-lib'));
        const before = rawState(tree);
        const r = run(tree, main, ['stage', 'validation']);
        refusal(r, before, tree);
        assert.match(r.stderr, /gateway-go\/gateway-lib/);
        assert.equal(stateOf(tree).stage, 'implementation');
        break;
      }
      case 'e': {
        walk(tree, main, 'validation');
        openRound(tree, main);
        rmSync(join(tree, 'server', 'node_modules'), { recursive: true });
        symlinkSync(join(main, 'server', 'node_modules'), join(tree, 'server', 'node_modules'));
        const before = rawState(tree);
        const r = run(tree, main, ['round', 'retry', 'x']);
        refusal(r, before, tree);
        assert.match(r.stderr, /server\/node_modules \(shared\)/);
        assert.equal(stateOf(tree).gate.retries, undefined);
        break;
      }
      case 'f': {
        walk(tree, main, 'validation');
        emptyDir(join(tree, 'gateway-go'));
        const r = run(tree, main, ['round', 'get']);
        assert.equal(r.status, 0, r.stderr);
        assert.equal(r.json?.round, 0);
        break;
      }
      case 'g': {
        walk(tree, main, 'validation');
        const cap = openRound(tree, main).json.cap;
        for (let n = 2; n <= cap; n++) {
          write(tree, 'bump.txt', `round ${n}\n`);
          openRound(tree, main);
        }
        assert.equal(stateOf(tree).gate.round, cap);
        emptyDir(join(tree, 'gateway-go'));
        const before = rawState(tree);
        const r = run(tree, main, ['round', 'start']);
        refusal(r, before, tree);
        assert.match(r.stderr, /ROUND CAP REACHED/);
        break;
      }
      case 'h': {
        walk(main, main, 'validation');
        emptyDir(join(main, 'gateway-go'));
        const before = rawState(main);
        const r = run(main, main, ['round', 'start']);
        refusal(r, before, main);
        assert.match(r.stderr, /git submodule update --init --recursive/);
        assert.doesNotMatch(r.stderr, /--prepare/);
        break;
      }
      default:
        assert.fail(`row ${row.ex} has no assertion`);
    }
  });
}

// ====================================================== escape-transferir-e-fork-velho-e2e
// AC-5 (wf side): the guards name `--prepare --replace-stale` for an (outdated) copy; `wf start` replaces it.
const S2 = 'escape-transferir-e-fork-velho-e2e';
const B40 = 'b'.repeat(40);
const C40 = 'c'.repeat(40);

// Like build(), but the submodule tracks a real nested `gateway-lib` repo (gitlink L1), the main
// checkout has it checked out, and the tree copy carries the `.worktree-gitlink` markers of a current copy.
function buildS2() {
  const dir = mkdtempSync(join(tmpdir(), 'wenvwf2-'));
  temps.push(dir);
  const sub = join(dir, 'sub');
  const lib = join(sub, 'gateway-lib');
  for (const d of [sub, lib]) {
    mkdirSync(d, { recursive: true });
    git(d, ['init', '-q', '-b', 'main']);
    git(d, ['config', 'user.email', 't@t']);
    git(d, ['config', 'user.name', 't']);
    git(d, ['config', 'commit.gpgsign', 'false']);
  }
  write(lib, 'a.txt', 'lib');
  git(lib, ['add', '-A']);
  git(lib, ['commit', '-qm', 'lib']);
  const L1 = git(lib, ['rev-parse', 'HEAD']);
  write(sub, 'a.txt', 'x');
  write(sub, '.gitmodules', '[submodule "gateway-lib"]\n\tpath = gateway-lib\n\turl = https://example.invalid/w.git\n');
  git(sub, ['add', '-A']);
  git(sub, ['commit', '-qm', 'sub']);

  const main = mutationRepo({ 'server/package.json': '{}\n', 'notes.txt': 'one\n' }, { branch: null });
  temps.push(main);
  git(main, ['-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', sub, 'gateway-go']);
  git(main, ['add', '-A']);
  git(main, ['commit', '-qm', 'submodule']);
  git(main, ['clone', '-q', lib, join(main, 'gateway-go', 'gateway-lib')]);
  git(main, ['checkout', '-qb', 'feature/x']);
  write(main, 'server/node_modules/a/i.js', 'x');
  write(main, join('.git', 'info', 'exclude'), 'node_modules\n');
  const tree = join(dir, 'tree');
  git(main, ['worktree', 'add', '-q', '-b', 'wt', tree]);
  const notGit = (src) => basename(src) !== '.git';
  cpSync(join(main, 'gateway-go'), join(tree, 'gateway-go'), { recursive: true, filter: notGit });
  cpSync(join(main, 'server', 'node_modules'), join(tree, 'server', 'node_modules'), { recursive: true });
  const A = git(tree, ['ls-files', '-s', 'gateway-go']).split(/\s+/)[1];
  write(tree, join('gateway-go', '.worktree-gitlink'), `${A}\n`);
  write(tree, join('gateway-go', 'gateway-lib', '.worktree-gitlink'), `${L1}\n`);
  return { main, tree, A, L1 };
}
const markStale = (tree, lib = false) => write(tree, join('gateway-go', ...(lib ? ['gateway-lib'] : []), '.worktree-gitlink'), `${lib ? C40 : B40}\n`);

for (const row of specRows('escape-transferir-e-fork-velho-e2e', 'AC-5').filter((r) => ['a', 'b', 'c', 'h', 'i'].includes(r.ex))) {
  test(`${S2} AC-5.${row.ex}: ${row.command} with ${row.environment} → ${row.expected}`, () => {
    const { main, tree, A } = buildS2();
    const why = `${row.command} | ${row.environment} | ${row.expected}`;
    switch (row.ex) {
      case 'a': {
        walk(tree, main, 'validation');
        markStale(tree);
        const before = rawState(tree);
        const r = run(tree, main, ['round', 'start']);
        refusal(r, before, tree);
        assert.match(r.stderr, /gateway-go \(outdated\)/, why);
        assert.match(r.stderr, /worktree-env\.mjs --prepare --replace-stale/, why);
        assert.ok(!stateOf(tree).gate?.round, 'gate.round unchanged');
        break;
      }
      case 'b': {
        walk(tree, main, 'validation');
        emptyDir(join(tree, 'gateway-go'));
        const before = rawState(tree);
        const r = run(tree, main, ['round', 'start']);
        refusal(r, before, tree);
        assert.match(r.stderr, /worktree-env\.mjs --prepare/, why);
        assert.doesNotMatch(r.stderr, /--replace-stale/, why);
        break;
      }
      case 'c': {
        walk(tree, main, 'implementation');
        ok(run(tree, main, ['model', 'preflight', 'fixture-model']), 'model preflight');
        ok(run(tree, main, ['round', 'premutate']), 'round premutate');
        markStale(tree, true);
        const before = rawState(tree);
        const r = run(tree, main, ['stage', 'validation']);
        refusal(r, before, tree);
        assert.match(r.stderr, /gateway-go\/gateway-lib \(outdated\)/, why);
        assert.equal(stateOf(tree).stage, 'implementation');
        break;
      }
      case 'h': {
        markStale(tree);
        const r = run(tree, main, ['start', 'x', 'fix']);
        assert.equal(r.status, 0, r.stderr);
        const missing = r.json?.env?.missing ?? [];
        assert.ok(!missing.some((m) => String(m).includes('gateway-go')), JSON.stringify(r.json?.env));
        assert.equal(read(tree, join('gateway-go', '.worktree-gitlink'))?.trim(), A, why);
        break;
      }
      case 'i': {
        walk(tree, main, 'validation');
        markStale(tree);
        rmSync(join(tree, 'server', 'node_modules'), { recursive: true });
        const before = rawState(tree);
        const r = run(tree, main, ['round', 'start']);
        refusal(r, before, tree);
        assert.match(r.stderr, /gateway-go \(outdated\)/, why);
        assert.match(r.stderr, /server\/node_modules/, why);
        assert.match(r.stderr, /--prepare --replace-stale/, why);
        break;
      }
      default:
        assert.fail(`row ${row.ex} has no assertion`);
    }
  });
}
