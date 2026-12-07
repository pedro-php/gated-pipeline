// Fix merge-question-asked-twice — run `race`: the race guarantees of the
// merge hold in the path that resolves conflicts (AC-4) and the branch ref
// never moves (R-1). Seam: the pass-through `git` on PATH of
// okf-estrutura-development-merge-corrida.test.mjs, firing one action once
// right after the first `git merge-tree` (the verification).
// Run: node --test .claude/hooks/merge-question-asked-twice-race.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { createRequire } from 'node:module';
import { git, write, commitAll } from './test-kit.mjs';
import { okFile, put } from './okf-kit.test.mjs';
import { BR, ac1, build, approve, merge, head, parents, markerHits, treeErrors, snapshot, regen, cleanup } from './merge-question-asked-twice-kit.test.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
const SLUG = 'merge-question-asked-twice';
const OTHER = 'fix/a';

const temps = [];
after(() => {
  cleanup();
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

// ------------------------------------------------------------------ the git shim

const REAL_GIT = (process.env.PATH ?? '')
  .split(delimiter)
  .map((d) => join(d, 'git'))
  .find((p) => existsSync(p));

const SHIM = [
  '#!/bin/sh',
  'fire() {',
  '  if [ -n "$SHIM_ONCE" ] && [ ! -e "$SHIM_ONCE" ]; then',
  '    : > "$SHIM_ONCE"',
  '    "$SHIM_NODE" "$SHIM_ACTION" >/dev/null 2>&1 || : > "$SHIM_ONCE.failed"',
  '  fi',
  '}',
  'if [ "before:$1" = "$SHIM_WHEN" ]; then fire; fi',
  '"$SHIM_REAL" "$@"',
  'rc=$?',
  'if [ "after:$1" = "$SHIM_WHEN" ]; then fire; fi',
  'exit $rc',
  '',
].join('\n');

// Another approved merge lands on development, in the main checkout.
const LAND_OTHER = [
  "import { spawnSync } from 'node:child_process';",
  `const r = spawnSync(process.env.SHIM_REAL, ['merge', '--no-ff', '-q', '-m', "Merge branch '${OTHER}' into development", 'refs/heads/${OTHER}']);`,
  'process.exit(r.status ?? 1);',
  '',
].join('\n');

async function withShim(when, action, fn) {
  assert.ok(REAL_GIT, 'fixture: git is on PATH');
  const dir = mkdtempSync(join(tmpdir(), 'mq-race-shim-'));
  temps.push(dir);
  const shim = join(dir, 'git');
  writeFileSync(shim, SHIM);
  chmodSync(shim, 0o755);
  const act = join(dir, 'action.mjs');
  writeFileSync(act, action);
  const once = join(dir, 'fired');
  const env = { PATH: `${dir}${delimiter}${process.env.PATH}`, SHIM_REAL: REAL_GIT, SHIM_NODE: process.execPath, SHIM_ACTION: act, SHIM_ONCE: once, SHIM_WHEN: when };
  const saved = {};
  for (const k of Object.keys(env)) saved[k] = process.env[k];
  Object.assign(process.env, env);
  try {
    const value = await fn();
    assert.ok(!existsSync(`${once}.failed`), `fixture: the ${when} action ran without error`);
    return { value, fired: existsSync(once) };
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

// ------------------------------------------------------------------ scenarios

const base = ac1.a; // docs/log.md and docs/fixes/index.md conflict, resolvable

// `extra`: 'foreign' = a clean branch fix/a (server/src/o.ts) ready to land;
// 'otherDoc' = development carries docs/other.md (tracked, untouched by the merge).
function scenario(extra) {
  const plan = {
    ...base,
    dev: (r) => {
      base.dev(r);
      if (extra === 'otherDoc') {
        put(join(r, 'docs'), 'other.md', okFile('other.md'));
        regen(r);
      }
    },
  };
  const { root, sha } = build(plan);
  if (extra === 'foreign') {
    const dev = head(root);
    git(root, ['checkout', '-qb', OTHER, `${dev}~1`]);
    write(root, 'server/src/o.ts', 'o\n');
    commitAll(root, 'fix/a');
    git(root, ['checkout', '-q', 'development']);
  }
  approve(root, sha);
  return { root, sha };
}

const byRow = {
  a: { extra: 'foreign' },
  b: { extra: null, dirty: 'docs/log.md' },
  c: { extra: null },
  d: { extra: 'otherDoc', dirty: 'docs/other.md' },
};

async function mergeResult(root) {
  const { mergeResultOkf } = await import(join(root, '.claude', 'hooks', 'merge-approved.mjs'));
  return mergeResultOkf(root, BR);
}

async function run(ex) {
  const cfg = byRow[ex];
  const { root, sha } = scenario(cfg.extra);
  const devBefore = head(root);
  const brBefore = head(root, BR);
  const verified = await mergeResult(root);
  let localBytes = null;
  if (cfg.dirty) {
    write(root, cfg.dirty, readFileSync(join(root, cfg.dirty), 'utf8') + '\nlocal draft\n');
    localBytes = readFileSync(join(root, cfg.dirty));
  }
  const before = snapshot(root);
  let fired = null;
  let r;
  if (ex === 'a') {
    const out = await withShim('after:merge-tree', LAND_OTHER, () => merge(root));
    r = out.value;
    fired = out.fired;
  } else {
    r = await merge(root);
  }
  return { root, sha, devBefore, brBefore, verified, localBytes, before, fired, r, cfg };
}

// ------------------------------------------------------------------- AC-4

for (const row of specRows('merge-question-asked-twice', 'AC-4')) {
  test(`AC-4.${row.ex}: ${row['situation']} → ok ${row['expected: ok']}, ${row['expected: reason starts with']}`, async () => {
    const wantOk = JSON.parse(row['expected: ok']);
    const wantDev = row['expected: development'];
    const { root, sha, devBefore, verified, localBytes, before, fired, r, cfg } = await run(row.ex);
    if (row.ex === 'a') assert.ok(fired, 'fixture: the other merge landed after the verification');
    assert.deepEqual(verified.okfResolved, ['docs/fixes/index.md', 'docs/log.md'], 'the verification resolves the conflict');
    assert.deepEqual(verified.okfUnresolved, [], 'nothing left unresolved');

    if (wantOk) {
      assert.deepEqual(r.okfResolved, ['docs/fixes/index.md', 'docs/log.md'], `okfResolved: ${r.reason ?? ''}`);
      assert.equal(r.ok, wantOk, `ok: ${r.reason ?? ''}`);
      assert.deepEqual(verified?.okfUnresolved, [], 'the verification resolves the whole conflict');
      const now = head(root);
      assert.deepEqual(parents(root, now), [devBefore, sha], `a merge commit [development, approved sha] — ${wantDev}`);
      assert.equal(git(root, ['rev-parse', `${now}^{tree}`]), verified?.tree, 'the commit has exactly the verified tree');
      assert.deepEqual(markerHits(root), [], 'no conflict marker');
      assert.deepEqual(treeErrors(root, 'refs/heads/development'), [], 'structure clean');
      if (cfg.dirty) {
        assert.ok(readFileSync(join(root, cfg.dirty)).equals(localBytes), `${cfg.dirty} keeps its local bytes`);
        assert.ok(git(root, ['status', '--porcelain']).includes(cfg.dirty), 'the local change is still pending');
      } else {
        assert.equal(git(root, ['status', '--porcelain']), '', 'checkout carries the merged tree');
      }
      return;
    }

    assert.equal(r.ok, wantOk, `refused: ${JSON.stringify(r)}`);
    assert.ok(String(r.reason).startsWith(row['expected: reason starts with']), `reason: ${r.reason}`);
    assert.ok(!existsSync(join(root, '.git', 'MERGE_HEAD')), 'no merge in progress');
    if (row.ex === 'a') {
      const foreign = git(root, ['rev-parse', `refs/heads/${OTHER}`]);
      assert.deepEqual(parents(root, 'refs/heads/development'), [devBefore, foreign], `development is the foreign merge, nothing of ours — ${wantDev}`);
      const log = git(root, ['reflog', 'show', '--format=%H', 'refs/heads/development']).split('\n').filter(Boolean);
      assert.equal(log[0], head(root), 'nothing ran after the foreign merge (no undo of it)');
      assert.deepEqual(markerHits(root), [], 'no conflict marker');
    } else {
      assert.equal(head(root), devBefore, `development unchanged — ${wantDev}`);
      assert.deepEqual(snapshot(root), before, 'head, index, status and local files unchanged');
      assert.ok(readFileSync(join(root, cfg.dirty)).equals(localBytes), `${cfg.dirty} keeps its local bytes`);
    }
  });
}

// ------------------------------------------------------------------- R-1

test('R-1: refs/heads/<branch> is the same after mergeApproved as before, merged or refused (race, dirty-file and clean runs)', async () => {
  for (const ex of Object.keys(byRow)) {
    const { root, brBefore, sha, r } = await run(ex);
    assert.equal(brBefore, sha, 'fixture: the branch is at the approved sha');
    assert.equal(head(root, BR), brBefore, `branch ref unchanged in ${ex} (ok ${r.ok})`);
  }
  // the resolving path is the one taken: the clean run reports what it resolved
  const clean = await run('c');
  assert.deepEqual(clean.r.okfResolved, ['docs/fixes/index.md', 'docs/log.md'], 'the run took the resolving path');
});
