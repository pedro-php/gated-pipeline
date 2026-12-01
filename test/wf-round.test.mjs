// Fix: gate-rodadas-convergencia — `wf round` counts gate rounds, enforces the
// hard cap (no extension) and photographs the tree so later rounds can review
// only the fix diff.
// Run: node --test .claude/hooks/wf-round.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, copyFileSync, writeFileSync, readFileSync, rmSync, existsSync, readdirSync } from 'node:fs';
import { featureDoc, approveSpec, recordLots } from './test-kit.mjs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HOOKS = dirname(fileURLToPath(import.meta.url));

function git(root, ...args) {
  const r = spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], {
    cwd: root,
    encoding: 'utf8',
  });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout;
}

function makeRepo() {
  const root = mkdtempSync(join(tmpdir(), 'wt-round-'));
  mkdirSync(join(root, '.claude', 'hooks'), { recursive: true });
  // pipeline-pl-1-33: wf imports its sibling check modules, so copy them all.
  for (const f of readdirSync(HOOKS).filter((f) => f.endsWith('.mjs') && !f.endsWith('.test.mjs'))) {
    copyFileSync(join(HOOKS, f), join(root, '.claude', 'hooks', f));
  }
  writeFileSync(join(root, '.gitignore'), '.claude/state/\nignored.txt\n');
  writeFileSync(join(root, 'a.txt'), 'one\n');
  // gate-convergencia-v2: `round premutate` at round 0 diffs from the fork
  // point with `development`, so the fixture has one, like a real worktree.
  git(root, 'init', '-q', '-b', 'development');
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'base');
  git(root, 'checkout', '-qb', 'fix/x');
  return root;
}

function wf(root, args, { bump = true, premutate = true } = {}) {
  // A later round needs a changed tree (gate-adiados AC-8 refuses an identical
  // photograph), so the round-counting tests edit a scratch file before every
  // round after the first. AC-8 itself passes { bump: false }.
  // gate-convergencia-v2 AC-4: every round opens on a premutate of the tree it
  // photographs, so the helper runs `round premutate` right before it (a.txt
  // and bump.txt sit outside the packages: the premutate is clean).
  if (args[0] === 'round' && args[1] === 'start') {
    const file = join(root, '.claude', 'state', 'current.json');
    const current = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
    const round = current.gate?.round ?? 0;
    if (bump && round >= 1) writeFileSync(join(root, 'bump.txt'), `round ${round + 1}\n`);
    if (premutate && current.type !== 'hotfix') wf(root, ['round', 'premutate']);
  }
  const r = spawnSync('node', [join(root, '.claude', 'hooks', 'wf.mjs'), ...args], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, CLAUDE_CODE_SESSION_ID: 's-1', CLAUDE_CODE_CHILD_SESSION: '' },
  });
  let json = null;
  try {
    json = JSON.parse(r.stdout);
  } catch {
    /* fail paths print to stderr */
  }
  return { json, status: r.status, stderr: r.stderr };
}

function toValidation(root, type = 'fix') {
  const started = wf(root, type === 'hotfix' ? ['start', 'x', 'hotfix', 'incident'] : ['start', 'x', type, 'auto']);
  // pipeline-pl-1-33: leaving specs needs a complete spec, and entering
  // implementation runs the red check — this fixture has no tests to run.
  // pipeline-exemplos-autonomia: and the spec is approved by the user's answer.
  const doc = join(root, started.json.artifacts.doc);
  mkdirSync(dirname(doc), { recursive: true });
  writeFileSync(doc, featureDoc());
  if (type !== 'hotfix') approveSpec(root, (args) => wf(root, args));
  for (const s of ['tests', 'implementation', 'validation']) {
    if (type === 'hotfix' && s === 'tests') continue;
    // agent-split-token-cut AC-7: implementation needs the test-writer's plan,
    // validation the implementer's (a hotfix is exempt).
    if (type !== 'hotfix' && s === 'implementation') recordLots((args) => wf(root, args), 'test-writer', featureDoc());
    if (type !== 'hotfix' && s === 'validation') recordLots((args) => wf(root, args), 'implementer', featureDoc());
    // gate-convergencia-v2 AC-3/AC-13: feature/fix enter validation with the
    // preflight judge recorded and a premutate of the current tree.
    if (s === 'validation' && type !== 'hotfix') {
      for (const pre of [['model', 'preflight', 'fixture-model'], ['round', 'premutate']]) {
        const p = wf(root, pre);
        assert.equal(p.status, 0, `${pre.join(' ')}: ${p.stderr}`);
      }
    }
    const args = s === 'implementation' ? ['stage', s, '--no-red-check', 'fixture without tests'] : ['stage', s];
    const r = wf(root, args);
    assert.equal(r.status, 0, `stage ${s}: ${r.stderr}`);
  }
}

const SHA = /^[0-9a-f]{40}$/;

test('gate-rodadas AC-1: round start is refused outside the validation stage', () => {
  const root = makeRepo();
  wf(root, ['start', 'x', 'fix', 'auto']);
  const res = wf(root, ['round', 'start'], { premutate: false });
  assert.equal(res.status, 1);
  assert.match(res.stderr, /validation/);
  assert.equal(wf(root, ['get']).json.gate, undefined, 'a refused round must not write state');
  rmSync(root, { recursive: true, force: true });
});

test('gate-rodadas AC-1: round start counts, photographs and links to the previous round', () => {
  const root = makeRepo();
  toValidation(root);
  const r1 = wf(root, ['round', 'start']);
  assert.equal(r1.status, 0, r1.stderr);
  assert.equal(r1.json.round, 1);
  assert.equal(r1.json.cap, 3);
  assert.match(r1.json.snapshot, SHA);
  assert.equal(r1.json.previous, null);

  writeFileSync(join(root, 'a.txt'), 'two\n');
  const r2 = wf(root, ['round', 'start']);
  assert.equal(r2.json.round, 2);
  assert.equal(r2.json.previous, r1.json.snapshot);
  assert.notEqual(r2.json.snapshot, r1.json.snapshot, 'a changed tree must photograph differently');
  // The photograph is the working copy, not HEAD: the edit was never committed.
  assert.equal(git(root, 'cat-file', '-p', `${r2.json.snapshot}:a.txt`), 'two\n');
  assert.equal(git(root, 'cat-file', '-p', `${r1.json.snapshot}:a.txt`), 'one\n');

  const state = wf(root, ['get']).json;
  assert.equal(state.gate.round, 2);
  assert.deepEqual(state.gate.snapshots, [r1.json.snapshot, r2.json.snapshot]);
  rmSync(root, { recursive: true, force: true });
});

test('gate-rodadas AC-2: the fourth round of a fix is refused and changes nothing', () => {
  const root = makeRepo();
  toValidation(root);
  for (let i = 1; i <= 3; i++) assert.equal(wf(root, ['round', 'start']).status, 0);
  // gate-convergencia-v2: the 4th round's premutate is recorded first, so the
  // only reason left to refuse is the cap.
  writeFileSync(join(root, 'bump.txt'), 'round 4\n');
  assert.equal(wf(root, ['round', 'premutate']).status, 0);
  const before = readFileSync(join(root, '.claude', 'state', 'current.json'), 'utf8');
  const res = wf(root, ['round', 'start'], { bump: false, premutate: false });
  assert.equal(res.status, 1);
  assert.match(res.stderr, /ROUND CAP REACHED/);
  assert.equal(readFileSync(join(root, '.claude', 'state', 'current.json'), 'utf8'), before);
  rmSync(root, { recursive: true, force: true });
});

test('gate-rodadas AC-2: a hotfix is capped at one round', () => {
  const root = makeRepo();
  toValidation(root, 'hotfix');
  const r1 = wf(root, ['round', 'start']);
  assert.equal(r1.status, 0, r1.stderr);
  assert.equal(r1.json.cap, 1);
  const r2 = wf(root, ['round', 'start']);
  assert.equal(r2.status, 1);
  assert.match(r2.stderr, /ROUND CAP REACHED/);
  rmSync(root, { recursive: true, force: true });
});

// gate-convergencia-v2 AC-4: `--survivors "<motivo>"` is now the one argument
// round start accepts; nothing extends the cap. The premutate recorded by
// toValidation matches the tree, so each refusal here is the argument's.
test('gate-rodadas AC-2: there is no way to extend the cap', () => {
  const root = makeRepo();
  toValidation(root);
  for (const extra of [['--extend'], ['--extend', 'user asked'], ['4'], ['--survivors', 'ok', '--extend']]) {
    const res = wf(root, ['round', 'start', ...extra], { premutate: false });
    assert.equal(res.status, 1, `round start ${extra.join(' ')} must be refused`);
  }
  const gate = wf(root, ['get']).json?.gate;
  assert.ok(!gate?.round && !gate?.snapshots?.length, `refused extensions must not count a round: ${JSON.stringify(gate)}`);
  rmSync(root, { recursive: true, force: true });
});

// pipeline-exemplos-autonomia AC-48: the main agent read the gate, so it never
// fixes — every FAIL below the cap goes to an implementer agent.
// agent-effort-reduce AC-3: that agent is now `implementer-deep` (Opus xhigh).
for (const type of ['fix', 'feature']) {
  test(`AC-48: for a ${type}, round start returns fixerIfFail "implementer-deep" in every round below the cap and "none" at the cap`, () => {
    const root = makeRepo();
    toValidation(root, type);
    const seen = [1, 2, 3].map(() => {
      const r = wf(root, ['round', 'start']);
      assert.equal(r.status, 0, r.stderr);
      return r.json.fixerIfFail;
    });
    assert.deepEqual(seen, ['implementer-deep', 'implementer-deep', 'none'], type);
    rmSync(root, { recursive: true, force: true });
  });
}

test('AC-48: a hotfix is at its cap in round 1 — fixerIfFail is "none"', () => {
  const root = makeRepo();
  toValidation(root, 'hotfix');
  const r = wf(root, ['round', 'start']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.json.cap, 1);
  assert.equal(r.json.fixerIfFail, 'none');
  rmSync(root, { recursive: true, force: true });
});

test('AC-48: the values `main` and `fresh-subagent` no longer exist — round retry echoes the fixer of its round', () => {
  const root = makeRepo();
  toValidation(root);
  const seen = [];
  for (let i = 1; i <= 3; i++) {
    const r = wf(root, ['round', 'start']);
    assert.equal(r.status, 0, r.stderr);
    seen.push(r.json.fixerIfFail);
    const retry = wf(root, ['round', 'retry', `timeout na rodada ${i}`]);
    assert.equal(retry.status, 0, retry.stderr);
    assert.equal(retry.json.fixerIfFail, r.json.fixerIfFail, `the retry of round ${i} keeps the fixer`);
  }
  for (const v of seen) assert.ok(v === 'implementer-deep' || v === 'none', `fixerIfFail ${v}`);
  assert.deepEqual(seen, ['implementer-deep', 'implementer-deep', 'none']);
  rmSync(root, { recursive: true, force: true });
});

test('gate-rodadas AC-4: the photograph holds untracked files, skips ignored ones, leaves the index alone', () => {
  const root = makeRepo();
  toValidation(root);
  writeFileSync(join(root, 'a.txt'), 'staged\n');
  git(root, 'add', 'a.txt');
  writeFileSync(join(root, 'a.txt'), 'unstaged\n');
  writeFileSync(join(root, 'new.txt'), 'fresh\n');
  writeFileSync(join(root, 'ignored.txt'), 'secret\n');
  const cachedBefore = git(root, 'diff', '--cached');
  const statusBefore = git(root, 'status', '--porcelain');

  const { json } = wf(root, ['round', 'start']);
  assert.equal(git(root, 'cat-file', '-p', `${json.snapshot}:new.txt`), 'fresh\n');
  assert.equal(git(root, 'cat-file', '-p', `${json.snapshot}:a.txt`), 'unstaged\n');
  const ignored = spawnSync('git', ['cat-file', '-e', `${json.snapshot}:ignored.txt`], { cwd: root });
  assert.notEqual(ignored.status, 0, 'gitignored files must stay out of the photograph');

  assert.equal(git(root, 'diff', '--cached'), cachedBefore, 'the real index must not change');
  assert.equal(git(root, 'status', '--porcelain'), statusBefore);
  rmSync(root, { recursive: true, force: true });
});

test('gate-adiados AC-8: a round whose photograph equals the previous one is refused', () => {
  const root = makeRepo();
  toValidation(root);
  assert.equal(wf(root, ['round', 'start'], { bump: false }).status, 0);
  const file = join(root, '.claude', 'state', 'current.json');
  // gate-convergencia-v2: the round-1 premutate of this same tree is recorded
  // first, so the only reason left to refuse is the identical photograph.
  assert.equal(wf(root, ['round', 'premutate']).status, 0);
  const before = readFileSync(file, 'utf8');
  // Nothing changed since round 1: a second round would review an empty fix diff.
  const res = wf(root, ['round', 'start'], { bump: false, premutate: false });
  assert.equal(res.status, 1);
  assert.match(res.stderr, /nothing changed since round 1/);
  assert.equal(readFileSync(file, 'utf8'), before);
  rmSync(root, { recursive: true, force: true });
});

test('gate-rodadas AC-5: round get reports without writing', () => {
  const root = makeRepo();
  toValidation(root);
  const r1 = wf(root, ['round', 'start']).json;
  const file = join(root, '.claude', 'state', 'current.json');
  const before = readFileSync(file, 'utf8');
  const res = wf(root, ['round', 'get']);
  assert.equal(res.status, 0);
  assert.equal(res.json.round, 1);
  assert.equal(res.json.cap, 3);
  assert.deepEqual(res.json.snapshots, [r1.snapshot]);
  assert.equal(readFileSync(file, 'utf8'), before);
  assert.equal(wf(root, ['round', 'sideways']).status, 1);
  rmSync(root, { recursive: true, force: true });
});
