// Item merge-approved-checa-antes, AC-1, AC-5, R-1, R-3 — the pre-merge checks run on a temporary
// tree holding the exact merge result, before `development` moves; a red (or not-run) check refuses
// and leaves development and the main checkout as they were; development moving during the checks
// refuses without a refusal record and keeps the approval. Rows are the cases (specRows).
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/merge-approved-pre.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join, sep } from 'node:path';

import {
  SLUG,
  BR,
  PREFIX,
  OVERRIDE,
  need,
  CMD_A,
  CMD_B,
  entry,
  cleanupKit,
  head,
  parents,
  treeOf,
  status,
  preFixture,
  moveDevelopment,
  recorder,
  runMerge,
  leftovers,
  exitOf,
  readApprovalText,
  refusalRecorded,
} from './merge-approved-pre-kit.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
after(cleanupKit);

const spans = (text) => [...text.matchAll(/`([^`]+)`/g)].map((m) => m[1]);
const pathsOf = (text) => spans(text).filter((t) => /^[\w-]+\/[\w./-]+\.\w+$/.test(t));
const inside = (cwd, tmp) => typeof cwd === 'string' && cwd.startsWith(join(tmp, PREFIX)) && !cwd.slice(tmp.length + 1).includes(sep);
const dev = (fx) => head(fx.root);
// The plan puts an `npm ci` before an app's checks; the assertions below are about the checks proper.
const notCi = (cmd) => !/ ci --ignore-scripts$/.test(cmd);
const realCmds = (calls) => calls.map((c) => c.cmd).filter(notCi);

// --- AC-1 -----------------------------------------------------------------------------------------

const MUDANCA = 'mudança da branch';
const ESTADO = 'estado de development';
const CHECAGENS = 'resultado das checagens pré-merge';
const RESPOSTA = 'resposta gravada';
const DEVCOL = 'esperado: development';
const SAIDA = 'esperado: saída';

// "`cmd` sai 2" | "todas saem 0" | "typecheck de `a` sai 2, build de `b` sai 0"
function statusMap(cell) {
  const map = new Map();
  // only a full command span (has a space); "de `a` sai 2" is read by the line below
  for (const m of cell.matchAll(/`([^`]+)`\s+sai\s+(\d+)/g)) if (/\s/.test(m[1])) map.set(m[1], Number(m[2]));
  for (const m of cell.matchAll(/(typecheck|build) de `(\w+)` sai (\d+)/g)) map.set(`npm --prefix ${m[2]} run ${m[1]}`, Number(m[3]));
  return map;
}

function fixtureOf(row) {
  const contained = /já contida/.test(row[MUDANCA]);
  const conflict = /conflito git real/.test(row[MUDANCA]);
  const branchFiles = Object.fromEntries(pathsOf(row[MUDANCA]).map((p) => [p, conflict ? '// branch side\n' : `// branch ${p}\n`]));
  let devFiles = Object.fromEntries(pathsOf(row[ESTADO]).map((p) => [p, `// development ${p}\n`]));
  if (/mesma linha/.test(row[ESTADO])) devFiles = Object.fromEntries(Object.keys(branchFiles).map((p) => [p, '// development side\n']));
  if (/moveu/.test(row[ESTADO])) devFiles = { 'a/src/tipo.types.ts': 'export type T = string;\n', 'a/src/tipo.service.ts': 'export {};\n' };
  const mesmoAssim = /mesmo assim/.test(row[RESPOSTA]);
  return preFixture({
    branchFiles,
    devFiles,
    contained,
    decision: mesmoAssim ? 'NÃO MERGEAR' : 'MERGE',
    override: mesmoAssim ? OVERRIDE : null,
  });
}

for (const row of specRows('merge-approved-checa-antes', 'AC-1')) {
  test(`${SLUG} AC-1.${row.ex}: ${row[MUDANCA]} / ${row[CHECAGENS]} → development ${row[DEVCOL]}; ${row[SAIDA]}`, () => {
    const fx = fixtureOf(row);
    const wanted = statusMap(row[CHECAGENS]);
    const { calls, runCheck } = recorder((cmd) => wanted.get(cmd) ?? 0);
    const mainBefore = status(fx.root);
    const { r, threw, prepared } = runMerge(fx, { runCheck });
    assert.ok(r, `mergeApproved returned: ${threw?.message}`);
    const advanced = dev(fx) !== fx.devBefore;
    assert.equal(advanced, !/não anda/.test(row[DEVCOL]), `${row[DEVCOL]}: ${r.reason}`);
    for (const c of calls) assert.ok(inside(c.cwd, fx.tmp), `check ran inside the temporary tree: ${c.cwd}`);
    assert.deepEqual(leftovers(fx.tmp), [], 'no temporary tree is left');

    const code = /exit (\d)/.exec(row[SAIDA]);
    if (code) assert.equal(exitOf(r), Number(code[1]), r.reason);
    const reds = [...wanted].filter(([, s]) => s !== 0).map(([c]) => c);
    const reason = String(r.reason ?? '');
    const reported = (r.checks ?? []).map((c) => c.cmd).filter(notCi);

    if (row.ex === 'a') {
      assert.ok(reason.includes(`vermelho: ${CMD_A}`), reason);
      assert.deepEqual(realCmds(calls), [CMD_A]);
    }
    if (row.ex === 'b') {
      assert.ok(calls.length > 0 && calls.every((c) => c.tree === calls[0].tree));
      const merge = dev(fx);
      assert.deepEqual(parents(fx.root, merge), [fx.devBefore, fx.sha], 'merge commit of development and the branch tip');
      assert.equal(treeOf(fx.root, merge), calls[0].tree, 'the commit tree is the one the checks ran on');
      assert.deepEqual(reported, [CMD_A]);
    }
    if (row.ex === 'c') {
      assert.deepEqual(r.checks, []);
      assert.deepEqual(calls, []);
      assert.deepEqual(prepared, [], 'no temporary tree created');
    }
    if (row.ex === 'd') {
      assert.deepEqual(realCmds(calls).sort(), [CMD_A, CMD_B].sort(), 'both ran');
      assert.ok(reason.includes(`vermelho: ${reds[0]}`), reason);
      assert.ok(!reason.includes(`vermelho: ${CMD_B}`), reason);
      assert.deepEqual(reported.sort(), [CMD_A, CMD_B].sort());
    }
    if (row.ex === 'e') {
      assert.ok(reason.includes('nada foi mergeado'), reason);
      assert.deepEqual(calls, []);
      assert.deepEqual(prepared, [], 'no temporary tree created');
    }
    if (row.ex === 'f') {
      assert.match(reason, /conflit/i);
      assert.deepEqual(calls, []);
    }
    if (row.ex === 'g') {
      assert.equal(status(fx.root), mainBefore, 'main checkout `git status --porcelain` unchanged');
      assert.ok(reason.includes(`vermelho: ${CMD_A}`), reason);
    }
    if (row.ex === 'h') {
      assert.deepEqual(realCmds(calls), [CMD_A]);
      assert.ok(!calls.some((c) => c.cmd.includes('--prefix b')), 'no check of b');
    }
    if (!advanced) assert.equal(status(fx.root), mainBefore, 'main checkout untouched');
  });
}

// --- AC-5 -----------------------------------------------------------------------------------------

const QUANDO = 'quando development anda';
const RESULT = 'resultado das checagens';
const REASON5 = 'esperado: razão';
const DEV5 = 'esperado: development';
const REG5 = 'esperado: registro de recusa';
const APR5 = 'esperado: aprovação';
const MOVED = 'development mudou durante a conferência das checagens — refaça';

for (const row of specRows('merge-approved-checa-antes', 'AC-5')) {
  test(`${SLUG} AC-5.${row.ex}: development anda ${row[QUANDO]} / ${row[RESULT]} → ${row[DEV5]}; ${row[REASON5]}`, () => {
    const during = /durante/.test(row[QUANDO]);
    const before = /antes do run/.test(row[QUANDO]);
    const conflict = /conflito git real/.test(row[QUANDO]);
    const redRow = /vermelho/.test(row[RESULT]);
    const fx = preFixture({ branchFiles: { 'a/src/x.ts': '// branch side\n' } });
    const approvalBefore = readApprovalText(fx.root);
    let other = null;
    if (before) other = moveDevelopment(fx.root, conflict ? { 'a/src/x.ts': '// development side\n' } : undefined);
    const { calls, runCheck } = recorder(
      (cmd) => (redRow && cmd === CMD_A ? 2 : 0),
      during
        ? (cmd, o, n) => {
            if (n === 1) other = moveDevelopment(fx.root);
          }
        : undefined,
    );
    const { r, threw } = runMerge(fx, { runCheck });
    assert.ok(r, `mergeApproved returned: ${threw?.message}`);
    const now = dev(fx);
    // the refusal-record and approval columns, read from the row
    const noRecord = /não gravado/.test(row[REG5]);
    const approvalKept = /intacta|a mesma vale/.test(row[APR5]);
    if (noRecord) assert.equal(refusalRecorded(fx.root, fx.sha), false, `refusal record: ${row[REG5]}`);
    if (approvalKept) assert.equal(readApprovalText(fx.root), approvalBefore, `approval: ${row[APR5]}`);

    if (during) {
      assert.ok(calls.length > 0, 'a check ran');
      assert.equal(now, other, row[DEV5]);
      assert.equal(r.ok, false);
      assert.ok(String(r.reason).includes(MOVED), r.reason);
      assert.ok(!String(r.reason).includes('vermelho:'), `this reason comes before any red: ${r.reason}`);
      assert.equal(exitOf(r), 1);
      assert.equal(refusalRecorded(fx.root, fx.sha), false, 'refusal record not written');
      assert.equal(readApprovalText(fx.root), approvalBefore, 'approval intact');
    } else if (conflict) {
      assert.equal(now, other, 'development does not move');
      assert.equal(r.ok, false);
      assert.match(String(r.reason), /conflit/i);
      assert.deepEqual(calls, []);
      assert.equal(refusalRecorded(fx.root, fx.sha), false, 'refusal record not written');
      assert.equal(readApprovalText(fx.root), approvalBefore, 'approval intact');
    } else {
      assert.equal(r.ok, true, r.reason);
      assert.equal(exitOf(r), 0);
      assert.deepEqual(parents(fx.root, now), [other ?? fx.devBefore, fx.sha], 'merge over the current development');
      assert.equal(readApprovalText(fx.root), approvalBefore, 'the same approval stays valid');
    }
  });
}

// --- R-1 / R-3 ------------------------------------------------------------------------------------

// A tiny deterministic generator, so a failure replays.
function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32);
}

const TOUCH = [['a/src/x.ts'], ['b/src/y.ts'], ['a/src/x.ts', 'b/src/y.ts']];

test(`${SLUG} R-1: development advances only if every pre-merge check exited 0, or the approval's checksOverride names this development and exactly this run's red lines`, () => {
  let advanced = 0;
  let refusedRed = 0;
  for (let seed = 1; seed <= 14; seed++) {
    const rnd = rng(seed * 7919);
    const touched = TOUCH[Math.floor(rnd() * TOUCH.length)];
    const failing = new Set(touched.filter(() => rnd() < 0.5).map((p) => (p.startsWith('a/') ? CMD_A : CMD_B)));
    const mode = ['none', 'exact', 'wrongDev', 'missingLine', 'extraLine'][Math.floor(rnd() * 5)];
    const redLines = [...failing].map((c) => `vermelho: ${c}`).sort();
    const checksOverride = (fx) => {
      if (mode === 'none') return undefined;
      if (mode === 'wrongDev') return { dev: fx.sha, red: redLines };
      if (mode === 'missingLine') return { dev: fx.devBefore, red: redLines.slice(1) };
      if (mode === 'extraLine') return { dev: fx.devBefore, red: [...redLines, `vermelho: ${CMD_B} extra`] };
      return { dev: fx.devBefore, red: redLines };
    };
    const fx = preFixture({ branchFiles: Object.fromEntries(touched.map((p) => [p, `// seed ${seed}\n`])), checksOverride });
    const { calls, runCheck } = recorder((cmd) => (failing.has(cmd) ? 2 : 0));
    const { r, threw } = runMerge(fx, { runCheck });
    assert.ok(r, `seed ${seed}: ${threw?.message}`);
    const moved = dev(fx) !== fx.devBefore;
    const allGreen = failing.size === 0;
    const exact = mode === 'exact';
    if (moved) {
      advanced++;
      assert.ok(allGreen || exact, `seed ${seed} (${mode}, red ${redLines}): development advanced past a red check`);
    }
    if (allGreen) assert.ok(moved, `seed ${seed}: all green merges (${r.reason})`);
    if (!allGreen && !exact) {
      refusedRed++;
      assert.equal(moved, false, `seed ${seed} (${mode})`);
      assert.equal(exitOf(r), 1);
    }
    assert.equal(realCmds(calls).length, touched.length, `seed ${seed}: every planned check ran`);
  }
  assert.ok(advanced > 0 && refusedRed > 0, 'the generated runs cover both outcomes');
});

test(`${SLUG} R-3: every pre-merge command runs with cwd inside the temporary tree, never in the main checkout`, () => {
  const registries = [
    undefined,
    [entry('a', { prepareMerge: ['npm --prefix a run gen'] }), entry('b')],
    [entry('a', { prepareMerge: ['npm --prefix a run gen'], postMerge: [CMD_A, 'npm --prefix a run lint'] }), entry('b')],
  ];
  let seen = 0;
  for (const [i, registry] of registries.entries()) {
    for (const touched of TOUCH) {
      const fx = preFixture({ registry, branchFiles: Object.fromEntries(touched.map((p) => [p, `// r3 ${i}\n`])) });
      const { calls, runCheck } = recorder(() => 0);
      const { r, threw } = runMerge(fx, { runCheck });
      assert.ok(r, threw?.message);
      assert.ok(calls.length >= touched.length, `registry ${i}: checks ran`);
      for (const c of calls) {
        seen++;
        assert.ok(inside(c.cwd, fx.tmp), `registry ${i} ${touched}: ${c.cmd} ran in ${c.cwd}`);
        assert.ok(typeof c.cwd === 'string' && c.cwd !== fx.root && !c.cwd.startsWith(fx.root + sep), 'not the main checkout');
        assert.equal(typeof c.phase, 'string', 'phase given');
      }
    }
  }
  assert.ok(seen > 0);
});

// --- gate round 2 refutes: the branch's file list (AC-2, AC-7) and the index refresh (AC-2) -----------------------

import { existsSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { writeApproval, tempDir } from './merge-approved-pre-kit.mjs';
import { makeRepo, git, write, commitAll } from './test-kit.mjs';

// A repo of `base` with the stub registry (apps `a`, `b`), development checked out, the branch made by
// `onBranch(root)` and an approval of its tip. The caller removes `root`.
function branchFixture(base, onBranch) {
  const root = makeRepo(base, { branch: null });
  write(root, '.claude/hooks/packages.mjs', `export const loadPackages = () => (${JSON.stringify({ entries: [entry('a'), entry('b')], problems: [] })});\n`);
  commitAll(root, 'registry');
  git(root, ['checkout', '-qb', BR]);
  onBranch(root);
  commitAll(root, 'branch work');
  const sha = head(root, BR);
  git(root, ['checkout', '-q', 'development']);
  writeApproval(root, { sha });
  return { root, sha, devBefore: head(root) };
}

// Gate round 2 (refute R3): with rename detection git lists only the destination of a move.
test('merge-approved-checa-antes AC-2: a file moved from package a to package b plans the checks of a as well as b', () => {
  const content = 'export const x = 1;\nexport const y = 2;\nexport const z = 3;\nexport const w = 4;\n';
  const fx = branchFixture({ 'a/src/x.ts': content, 'a/src/keep.ts': 'k\n', 'b/src/y.ts': 'y\n', 'docs/nota.md': 'n\n' }, (root) => {
    rmSync(join(root, 'a/src/x.ts'));
    write(root, 'b/src/x.ts', content);
  });
  try {
    const { calls, runCheck } = recorder();
    need('mergeApproved')({ root: fx.root, branch: BR, decision: 'MERGE', runCheck, tmp: tempDir('r3-tmp-') });
    const pre = calls.filter((c) => c.phase === 'pre').map((c) => c.cmd);
    assert.ok(pre.includes(CMD_B), 'b planned: ' + pre);
    assert.ok(pre.includes(CMD_A), 'a (the package the file left) planned: ' + pre);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

// Without -z git quotes a path holding a double quote, whatever core.quotePath says: read as `"a/src/…"`, it would
// match no package and plan nothing.
test('merge-approved-checa-antes AC-2: a branch file whose name git quotes (double quotes, spaces) plans the checks of its package', () => {
  const fx = branchFixture({ 'a/src/x.ts': 'x\n', 'b/src/y.ts': 'y\n' }, (root) => write(root, 'a/src/nome "com" aspas.ts', 'q\n'));
  try {
    const { calls, runCheck } = recorder();
    const r = need('mergeApproved')({ root: fx.root, branch: BR, decision: 'MERGE', runCheck, tmp: tempDir('quoted-tmp-') });
    assert.deepEqual(realCmds(calls.filter((c) => c.phase === 'pre')), [CMD_A], String(r.reason));
    assert.equal(r.ok, true, r.reason);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

// A `git merge-base` or `git diff` that fails while the branch's files are listed refuses the run: an empty list
// would plan no check and merge unchecked. git is a wrapper, first on PATH, that fails that one subcommand.
test('merge-approved-checa-antes AC-2: a failed git merge-base or git diff while listing the branch files refuses the merge, nothing checked', () => {
  const realGit = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim();
  assert.ok(realGit, 'git on PATH');
  for (const sub of ['merge-base', 'diff']) {
    const fx = preFixture({ branchFiles: { 'a/src/x.ts': `// ${sub} fails\n` } });
    const bin = tempDir('git-wrap-');
    writeFileSync(join(bin, 'git'), `#!/bin/sh\nif [ "$1" = "${sub}" ]; then echo "fatal: ${sub} simulado" >&2; exit 128; fi\nexec "${realGit}" "$@"\n`, { mode: 0o755 });
    const { calls, runCheck } = recorder();
    const PATH = process.env.PATH;
    process.env.PATH = `${bin}:${PATH}`;
    let out;
    try {
      out = runMerge(fx, { runCheck });
    } finally {
      process.env.PATH = PATH;
    }
    assert.ok(out.r, out.threw?.message);
    assert.equal(out.r.ok, false, `${sub}: ${out.r.reason}`);
    assert.ok(String(out.r.reason).startsWith(`git ${sub} falhou (nada foi mergeado): `), out.r.reason);
    assert.equal(dev(fx), fx.devBefore, 'development does not move');
    assert.deepEqual(calls, [], 'nothing checked');
    assert.deepEqual(out.prepared, [], 'no temporary tree');
  }
});

// The pre-merge plan reads both sides of a move; after the merge the e2e runs the specs the merge holds — the old
// path of a moved spec is gone and would fail the e2e for nothing.
test('merge-approved-checa-antes AC-7: a moved e2e spec runs after the merge at its new path only', () => {
  const spec = "import { test } from '@playwright/test';\ntest('x', () => {});\n";
  const fx = branchFixture({ 'a/src/x.ts': 'x\n', 'e2e/tests/antigo.spec.ts': spec }, (root) => {
    rmSync(join(root, 'e2e/tests/antigo.spec.ts'));
    write(root, 'e2e/tests/novo.spec.ts', spec);
  });
  try {
    const { calls, runCheck } = recorder();
    const r = need('mergeApproved')({ root: fx.root, branch: BR, decision: 'MERGE', runCheck, tmp: tempDir('e2e-move-tmp-') });
    assert.equal(r.ok, true, r.reason);
    assert.deepEqual(
      calls.filter((c) => c.phase === 'post').map((c) => c.cmd),
      ['node scripts/e2e/run.mjs -- tests/novo.spec.ts'],
    );
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

// Gate round 2 (refute R2): a conflict the resolver owns (docs/log.md, docs/fixes/index.md) takes the
// `read-tree -m -u` path, which reads the cached stat of the index; a change under server/ makes the pre-merge
// checks run, and during each of them both resolved files get a new mtime with the same bytes. The fixture builds
// docs/ with the repository's scripts/okf-migrate.mjs: a copy of the hooks alone has none and skips
// (backwards-proof.mjs links scripts/ into its copy).
const NO_MIGRATE = !existsSync(new URL('../../scripts/okf-migrate.mjs', import.meta.url)) && 'no scripts/okf-migrate.mjs beside these hooks (a copy of the hooks alone)';
test('merge-approved-checa-antes AC-2: a resolved file whose stat changes with the same bytes during the pre-merge checks still merges', { skip: NO_MIGRATE }, async () => {
  const kit = await import('./merge-question-asked-twice-kit.test.mjs');
  try {
    const plan = {
      ...kit.ac1.a,
      branch: (repo) => {
        kit.ac1.a.branch(repo);
        write(repo, 'server/src/x.ts', 'b');
      },
    };
    const { root, sha } = kit.build(plan);
    kit.approve(root, sha);
    const { mergeApproved } = await import(join(root, '.claude', 'hooks', 'merge-approved.mjs'));
    const touch = (rel) => {
      const t = new Date(Date.now() + 5000);
      utimesSync(join(root, rel), t, t);
    };
    const { calls, runCheck } = recorder(
      () => 0,
      (cmd, o) => {
        if (o.phase === 'pre') ['docs/log.md', 'docs/fixes/index.md'].forEach(touch);
      },
    );
    const res = mergeApproved({ root, branch: kit.BR, decision: 'MERGE', runCheck, tmp: tempDir('r2-tmp-') });
    assert.ok(calls.length > 0, 'pre-merge checks ran');
    assert.equal(res.ok, true, 'refused: ' + res.reason);
  } finally {
    kit.cleanup();
  }
});
