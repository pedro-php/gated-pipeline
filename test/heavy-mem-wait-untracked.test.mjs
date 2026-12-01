// Fix heavy-step-oom-auto-resume, gate round 2 — the `wait-mem` scan for a
// source left instrumented without a backup (AC-4 step 7) reads the change the
// way gate-mutate photographs it (`add -A`): a NEW untracked source is changed
// against HEAD too, and a path git would quote (non-ASCII, `"`) is read as
// written. The AC-4 j limits still hold: nothing outside the registry's
// packages, under node_modules or .stryker-tmp, or gitignored is scanned.
// Every case runs the repo's own copy of heavy-slot.mjs in a throwaway git
// repo, on a throwaway queue and the kit's roomy meminfo.
// Run: node --test .claude/hooks/heavy-mem-wait-untracked.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { scrubEnv, killAll, tmp, childEnv, git } from './heavy-kit.mjs';
import { makeRepoAt, setState } from './heavy-preempt-kit.mjs';

const SLUG = 'heavy-step-oom-auto-resume';

scrubEnv();
after(killAll);

const T = 'export const a = 1;\n';
const MUT = (name) => `export const ${name} = stryMutAct_9fa48("1") ? 0 : 1;\n`;
const RESUMES = '.claude/state/mem-resumes.json';
const LISTED = /heavy: instrumented source without backup: (.*)$/m;

const put = (root, rel, text) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
};
const commit = (root, msg) => {
  git(root, ['add', '-A']);
  git(root, ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', 'commit', '-qm', msg]);
};
// Fixture checks, read with git's own answer (never quoted, NUL-separated).
const tracked = (root, rel) =>
  git(root, ['-c', 'core.quotePath=false', 'ls-files', '-z', '--', rel]).split('\0').includes(rel);
const ignored = (root, rel) => spawnSync('git', ['check-ignore', '-q', '--', rel], { cwd: root }).status === 0;

// A repo (the hooks copied in) with a committed server/src/a.ts and an item in
// `validation` round 1; `files` are committed with it.
function world(files = {}) {
  const root = makeRepoAt(tmp('heavy-mwu-'), 'wt', { 'server/src/a.ts': T, ...files });
  setState(root, { item: 'x', slug: 'x', type: 'fix', stage: 'validation', gate: { round: 1 } });
  return { root, dir: tmp('heavy-mwu-q-') };
}

function waitMem(w) {
  const r = spawnSync(process.execPath, [join(w.root, '.claude', 'hooks', 'heavy-slot.mjs'), 'wait-mem', '--step', 'mechanic'], {
    cwd: w.root,
    encoding: 'utf8',
    timeout: 20000,
    env: childEnv({ HEAVY_SLOT_DIR: w.dir }),
  });
  return { status: r.status, stderr: r.stderr ?? '' };
}

// The paths the refusal lists, `(+N more)` dropped.
const listed = (stderr) => {
  const m = LISTED.exec(stderr);
  return m ? m[1].replace(/ \(\+\d+ more\)$/, '').split(', ') : [];
};

// A refusal on step 7: exit 2 naming exactly `paths`, nothing waited, nothing
// consumed, and the instrumented files left as they are.
function assertRefused(w, r, paths) {
  assert.equal(r.status, 2, `exit: ${r.stderr}`);
  assert.deepEqual(listed(r.stderr).sort(), [...paths].sort(), r.stderr);
  assert.doesNotMatch(r.stderr, /waiting for memory/);
  assert.ok(!existsSync(join(w.root, RESUMES)), 'a refused wait-mem registers nothing');
  for (const p of paths) assert.match(readFileSync(join(w.root, p), 'utf8'), /stryMutAct_/, `${p} is left as it is`);
}

test(`${SLUG} AC-4 round 2: an untracked new source left with stryMutAct_ and no backup → 2, named`, () => {
  const w = world();
  put(w.root, 'server/src/new.ts', MUT('b'));
  assert.ok(!tracked(w.root, 'server/src/new.ts') && !ignored(w.root, 'server/src/new.ts'), 'fixture: new.ts is untracked, not ignored');
  assertRefused(w, waitMem(w), ['server/src/new.ts']);
});

test(`${SLUG} AC-4 round 2: untracked sources in new directories of two packages → 2, both named`, () => {
  const w = world();
  put(w.root, 'server/src/feature/deep/b.tsx', MUT('b'));
  put(w.root, 'socket/src/novo/c.mjs', MUT('c'));
  put(w.root, 'server/src/feature/deep/plain.ts', 'export const p = 1;\n');
  assertRefused(w, waitMem(w), ['server/src/feature/deep/b.tsx', 'socket/src/novo/c.mjs']);
});

test(`${SLUG} AC-4 round 2: a tracked non-ASCII source (server/src/ação.ts) with stryMutAct_ → 2, named unquoted`, () => {
  const w = world({ 'server/src/ação.ts': T });
  assert.ok(tracked(w.root, 'server/src/ação.ts'), 'fixture: ação.ts is committed');
  put(w.root, 'server/src/ação.ts', MUT('a'));
  const r = waitMem(w);
  assertRefused(w, r, ['server/src/ação.ts']);
  assert.doesNotMatch(r.stderr, /\\303|"server/, 'the path is not C-quoted');
});

test(`${SLUG} AC-4 round 2: an untracked non-ASCII source (server/src/configuração.ts) with stryMutAct_ → 2, named unquoted`, () => {
  const w = world();
  put(w.root, 'server/src/configuração.ts', MUT('b'));
  const r = waitMem(w);
  assertRefused(w, r, ['server/src/configuração.ts']);
  assert.doesNotMatch(r.stderr, /\\303|"server/, 'the path is not C-quoted');
});

test(`${SLUG} AC-4 round 2: a path git quotes even with core.quotePath off (a double quote) → 2, named as written`, () => {
  const name = 'server/src/aspas"x.ts';
  const w = world({ [name]: T });
  put(w.root, name, MUT('a'));
  put(w.root, 'socket/src/barra\\y.ts', MUT('b'));
  assertRefused(w, waitMem(w), [name, 'socket/src/barra\\y.ts']);
});

// AC-4 j: what the scan never reads, untracked and changed alike.
const OUTSIDE = {
  '.claude/hooks/new-fixture.test.mjs': '// stryMutAct_ fixture\n', // outside the packages
  'scripts/tool.mjs': MUT('s'), // outside the packages
  'server/src/notes.md': 'stryMutAct_ in prose\n', // not a source file
  'server/node_modules/pkg/index.js': MUT('n'), // node_modules (gitignored)
  'server/.stryker-tmp/sandbox-1/src/a.ts': MUT('t'), // .stryker-tmp (gitignored)
  'server/reports/mutation/report.js': MUT('r'), // gitignored only (reports/)
};

test(`${SLUG} AC-4 round 2 j: untracked files outside the packages, in node_modules or .stryker-tmp, gitignored or not sources → 0`, () => {
  const w = world();
  for (const [rel, text] of Object.entries(OUTSIDE)) put(w.root, rel, text);
  assert.ok(ignored(w.root, 'server/reports/mutation/report.js'), 'fixture: the report is gitignored');
  const r = waitMem(w);
  assert.equal(r.status, 0, `exit: ${r.stderr}`);
  assert.doesNotMatch(r.stderr, /instrumented source/);
});

test(`${SLUG} AC-4 round 2 j: among those, one untracked instrumented source → 2, only it named`, () => {
  const w = world();
  for (const [rel, text] of Object.entries(OUTSIDE)) put(w.root, rel, text);
  put(w.root, 'server/src/new.ts', MUT('b'));
  assertRefused(w, waitMem(w), ['server/src/new.ts']);
});

test(`${SLUG} AC-4 round 2 j: node_modules and .stryker-tmp are skipped by path, even when not gitignored → 0`, () => {
  const w = world();
  put(w.root, '.gitignore', '.claude/state/\n');
  commit(w.root, 'no ignores');
  const paths = ['server/node_modules/pkg/index.js', 'server/.stryker-tmp/sandbox-1/src/a.ts', 'server/src/node_modules/x.ts'];
  for (const rel of paths) put(w.root, rel, MUT('n'));
  for (const rel of paths) assert.ok(!ignored(w.root, rel), `fixture: ${rel} is not gitignored`);
  const r = waitMem(w);
  assert.equal(r.status, 0, `exit: ${r.stderr}`);
  assert.doesNotMatch(r.stderr, /instrumented source/);
});

test(`${SLUG} AC-4 round 2 j: an untracked source under a gitignored directory of a package → 0`, () => {
  const w = world();
  put(w.root, '.gitignore', `${readFileSync(join(w.root, '.gitignore'), 'utf8')}server/src/generated/\n`);
  commit(w.root, 'ignore generated');
  put(w.root, 'server/src/generated/x.ts', MUT('g'));
  assert.ok(ignored(w.root, 'server/src/generated/x.ts'), 'fixture: generated/ is gitignored');
  const r = waitMem(w);
  assert.equal(r.status, 0, `exit: ${r.stderr}`);
});
