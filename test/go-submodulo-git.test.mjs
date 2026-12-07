// Fix gate-roda-go-submodulo — the git side of the Go submodule: what changed
// inside `gateway-go/` (`submoduleChanges`, used by `changedFiles`) and the
// preconditions of a Go run (`goPreconditions`). Rows come from the approved
// spec (specRows); each fixture is built from the row's own prose, in real
// temp git repos (a parent with a `development` base and an embedded
// `gateway-go` repo, plus a "main checkout" holding modules/gateway-go).
// Run: node --test .claude/hooks/go-submodulo-git.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  appendFileSync,
  readFileSync,
  existsSync,
  rmSync,
  renameSync,
  chmodSync,
  readdirSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';

import { changedFiles, submoduleChanges } from './risk-paths.mjs';
import { goPreconditions } from './gate-mechanic.mjs';
import { goImage } from './go-run.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');

const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});
const tempDir = () => {
  const d = mkdtempSync(join(tmpdir(), 'go-sub-git-'));
  temps.push(d);
  return d;
};

// ------------------------------------------------------------------ row text

const spans = (s) => [...String(s).matchAll(/`([^`]*)`/g)].map((m) => m[1]);
const colOf = (row, prefix) => row[Object.keys(row).find((k) => k.startsWith(prefix))];

// ------------------------------------------------------------------ git

const ENV = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
const git = (cwd, ...args) => {
  const r = spawnSync(
    'git',
    ['-c', 'protocol.file.allow=always', '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args],
    { cwd, encoding: 'utf8', env: ENV },
  );
  assert.equal(r.status, 0, `git ${args.join(' ')} failed: ${r.stderr}`);
  return r.stdout.trim();
};
const put = (dir, rel, text = 'package x\n') => {
  mkdirSync(dirname(join(dir, rel)), { recursive: true });
  writeFileSync(join(dir, rel), text);
};
const SHA_A = 'a'.repeat(40);
const SHA_ABSENT = 'f'.repeat(40);
const VALID_DOCKERFILE = 'FROM golang:1.25.0-alpine AS build\nFROM alpine:3.22.2\n';

// A parent repo (branch `development`, then `item`) with an embedded
// `gateway-go` repo whose base commit holds `tracked`, a nested gitlink
// `gateway-lib` and `.gitignore` = `logs/`; `main` is a fake main checkout
// whose `modules/gateway-go` is a bare copy of the submodule repo.
function fixture(tracked) {
  const parent = tempDir();
  const main = tempDir();
  const sub = join(parent, 'gateway-go');
  mkdirSync(sub);
  git(sub, 'init', '-q', '-b', 'main');
  put(sub, '.gitignore', 'logs/\n');
  put(sub, 'Dockerfile', VALID_DOCKERFILE);
  for (const f of tracked) put(sub, f);
  // an uninitialised nested submodule: empty dir + gitlink, so `add -A` keeps it
  mkdirSync(join(sub, 'gateway-lib'));
  git(sub, 'add', '-A');
  git(sub, 'update-index', '--add', '--cacheinfo', `160000,${SHA_A},gateway-lib`);
  git(sub, 'commit', '-q', '-m', 'base');
  const s0 = git(sub, 'rev-parse', 'HEAD');
  git(parent, 'init', '-q', '-b', 'development');
  put(parent, '.gitmodules', '[submodule "gateway-go"]\n\tpath = gateway-go\n\turl = ./gateway-go\n');
  git(parent, 'add', '.gitmodules');
  git(parent, 'update-index', '--add', '--cacheinfo', `160000,${s0},gateway-go`);
  git(parent, 'commit', '-q', '-m', 'base');
  git(parent, 'checkout', '-q', '-b', 'item');
  mkdirSync(join(main, 'modules'));
  git(main, 'clone', '-q', '--bare', sub, join(main, 'modules', 'gateway-go'));
  const ctx = {
    parent,
    main,
    sub,
    s0,
    commitSub: (msg = 'step') => {
      git(sub, 'add', '-A');
      git(sub, 'commit', '-q', '-m', msg);
      return git(sub, 'rev-parse', 'HEAD');
    },
    setGitlink: (sha, msg = 'gitlink') => {
      git(parent, 'update-index', '--add', '--cacheinfo', `160000,${sha},gateway-go`);
      git(parent, 'commit', '-q', '-m', msg);
    },
    dropGit: () => rmSync(join(sub, '.git'), { recursive: true, force: true }),
  };
  return ctx;
}

// ------------------------------------------------------------------ AC-2

// The submodule state a row's prose describes.
function buildAc2(row) {
  const prose = colOf(row, 'state');
  const sp = spans(prose);
  const goFiles = sp.filter((x) => x.endsWith('.go'));
  const created = /creates|new untracked/.test(prose) ? goFiles : /renames/.test(prose) ? goFiles.slice(1) : [];
  const f = fixture(goFiles.filter((x) => !created.includes(x)));
  const { sub } = f;
  if (/copy without git/.test(prose)) {
    f.dropGit();
  } else if (/empty/.test(prose)) {
    rmSync(sub, { recursive: true, force: true });
    mkdirSync(sub);
  } else if (/does not exist/.test(prose)) {
    f.setGitlink(SHA_ABSENT);
  } else if (/ignored/.test(prose)) {
    put(sub, sp[0]);
  } else if (/new commit/.test(prose)) {
    if (/deletes/.test(prose)) rmSync(join(sub, sp[0]));
    else if (/renames/.test(prose)) renameSync(join(sub, sp[0]), join(sub, sp[1]));
    else if (/nested gitlink/.test(prose)) git(sub, 'update-index', '--cacheinfo', `160000,${'b'.repeat(40)},${sp[0]}`);
    else if (/creates/.test(prose)) put(sub, sp[0]);
    else appendFileSync(join(sub, sp[0]), '// commit\n');
    const sha = f.commitSub();
    f.setGitlink(sha);
    if (/stays edited/.test(prose)) appendFileSync(join(sub, sp[0]), '// edit\n');
  } else if (/edited without a commit/.test(prose)) {
    appendFileSync(join(sub, sp[0]), '// edit\n');
  } else if (/untracked/.test(prose)) {
    put(sub, sp[0]);
  } // 'untouched': nothing
  return f;
}

const inside = (files) => files.filter((p) => p === 'gateway-go' || p.startsWith('gateway-go/'));

for (const row of specRows('gate-roda-go-submodulo', 'AC-2')) {
  test(`AC-2.${row.ex}: ${colOf(row, 'state')}`, () => {
    const f = buildAc2(row);
    const expected = spans(row['expected: `gateway-go…` files in the list']).filter((p) => p.startsWith('gateway-go')).sort();
    assert.deepEqual(inside(changedFiles(f.parent, 'development')), expected);
  });
}

test('AC-2: submoduleChanges is exported, sorted, unique, and changedFiles carries its entries', () => {
  const row = specRows('gate-roda-go-submodulo', 'AC-2').find((r) => r.ex === 'f');
  const f = buildAc2(row);
  const direct = submoduleChanges(f.parent, 'development');
  const expected = spans(row['expected: `gateway-go…` files in the list']).filter((p) => p.startsWith('gateway-go')).sort();
  assert.deepEqual(direct, expected);
  assert.deepEqual([...new Set(direct)].sort(), direct);
  const all = changedFiles(f.parent, 'development');
  for (const p of direct) assert.ok(all.includes(p), p);
});

// ------------------------------------------------------------------ AC-6

const okDocker = () => ({ status: 0, stdout: '', stderr: '' });
const failDocker = () => ({ status: 1, stdout: '', stderr: '' });
const optsOf = (f, o = {}) => ({
  root: f.parent,
  base: 'development',
  touchesGo: true,
  phase: 'before',
  mainGitDir: f.main,
  docker: okDocker,
  ...o,
});

// Fixtures (as option objects) a row's prose describes; "—" means both values
// of "item touches", and a variant list covers the prose's "or"/"and".
function cases6(row) {
  const prose = colOf(row, 'state');
  const touchCell = colOf(row, 'item touches');
  const touches = touchCell === '—' ? [true, false] : [/^yes/.test(touchCell)];
  const X = 'pkg/a/x.go';
  const out = [];
  const add = (f, o = {}) => touches.forEach((t) => out.push({ ctx: f, opts: optsOf(f, { touchesGo: t, ...o }) }));
  const real = () => fixture([X]);
  if (/after a Go step/.test(prose)) {
    const variants = /only a new `logs/.test(prose)
      ? [(f) => put(f.sub, 'logs/run.log', 'x')]
      : [(f) => appendFileSync(join(f.sub, X), '// step\n'), (f) => put(f.sub, 'pkg/a/new.go')];
    for (const v of variants) {
      const f = real();
      v(f);
      add(f, { phase: 'after' });
    }
  } else if (/copy without git/.test(prose)) {
    const mk = (mutate, o) => {
      const f = real();
      f.dropGit();
      mutate?.(f);
      add(f, o);
    };
    if (/equal to the item's gitlink/.test(prose)) mk();
    else if (/missing or unreadable/.test(prose)) {
      mk(null, { mainGitDir: join(tempDir(), 'nonexistent') });
      const garbage = tempDir();
      mkdirSync(join(garbage, 'modules'));
      writeFileSync(join(garbage, 'modules', 'gateway-go'), 'not a repository');
      mk(null, { mainGitDir: garbage });
    } else {
      mk((f) => appendFileSync(join(f.sub, X), '// diff\n'));
      mk((f) => put(f.sub, 'pkg/a/loose.go'));
    }
  } else if (/empty directory/.test(prose)) {
    const f = real();
    rmSync(f.sub, { recursive: true, force: true });
    mkdirSync(f.sub);
    add(f);
  } else if (/missing from the submodule repository/.test(prose)) {
    const item = real();
    item.setGitlink(SHA_ABSENT);
    add(item);
    // the base gitlink absent: the item's merge-base carries a gitlink that
    // never existed in the submodule; the item then points back at s0
    const base = real();
    git(base.parent, 'checkout', '-q', 'development');
    git(base.parent, 'update-index', '--cacheinfo', `160000,${SHA_ABSENT},gateway-go`);
    git(base.parent, 'commit', '-q', '-m', 'base with absent gitlink');
    git(base.parent, 'checkout', '-q', '-B', 'item');
    base.setGitlink(base.s0, 'item back to a real gitlink');
    add(base);
  } else if (/ahead of or behind/.test(prose)) {
    const ahead = real();
    appendFileSync(join(ahead.sub, X), '// ahead\n');
    ahead.commitSub();
    add(ahead);
    const behind = real();
    appendFileSync(join(behind.sub, X), '// behind\n');
    const c1 = behind.commitSub();
    behind.setGitlink(c1);
    git(behind.sub, 'reset', '-q', '--hard', behind.s0);
    add(behind);
  } else if (/b and e at the same time/.test(prose)) {
    const f = real();
    appendFileSync(join(f.sub, X), '// ahead\n');
    f.commitSub();
    appendFileSync(join(f.sub, X), '// dirty\n');
    add(f);
  } else if (/Dockerfile.*refused/.test(prose)) {
    const f = real();
    writeFileSync(join(f.sub, 'Dockerfile'), 'FROM golang:latest\n');
    git(f.sub, 'add', '-A');
    git(f.sub, 'commit', '-q', '-m', 'bad dockerfile');
    f.setGitlink(git(f.sub, 'rev-parse', 'HEAD'));
    add(f);
  } else if (/docker info. fails/.test(prose)) {
    add(real(), { docker: failDocker });
  } else {
    const f = real();
    if (/edited without a commit/.test(prose)) appendFileSync(join(f.sub, X), '// edit\n');
    else if (/untracked/.test(prose)) put(f.sub, 'pkg/a/n_test.go');
    else if (/ignored/.test(prose)) put(f.sub, 'logs/run.log', 'x');
    add(f);
  }
  return out;
}

// The reasons a row expects (as a sorted list); null for the goImage message.
function expected6(row, rows, opts) {
  const cell = row['expected'].trim();
  if (/^ok$/.test(cell)) return [];
  if (/goImage/.test(cell)) {
    let msg = '';
    try {
      goImage(readFileSync(join(opts.root, 'gateway-go', 'Dockerfile'), 'utf8'));
    } catch (e) {
      msg = e.message;
    }
    return [msg];
  }
  if (/both reasons/.test(cell)) {
    return ['b', 'e'].flatMap((ex) => expected6(rows.find((r) => r.ex === ex), rows, opts)).sort();
  }
  return spans(cell).sort();
}

const ROWS6 = specRows('gate-roda-go-submodulo', 'AC-6');
for (const row of ROWS6) {
  test(`AC-6.${row.ex}: ${colOf(row, 'state')} (${colOf(row, 'item touches')})`, () => {
    const cases = cases6(row);
    assert.ok(cases.length > 0);
    for (const { opts } of cases) {
      assert.deepEqual([...goPreconditions(opts)].sort(), expected6(row, ROWS6, opts));
    }
  });
}

// ------------------------------------------------------------------ R-4

// Hostile config in the fork's own .git/config: an fsmonitor hook and hooks
// that would run on the host, each writing a marker.
function hostilize(sub) {
  const dir = tempDir();
  const marker = (name) => join(dir, name);
  const script = join(dir, 'fsmonitor.sh');
  writeFileSync(script, `#!/bin/sh\ntouch '${marker('fsmonitor-ran')}'\nprintf '\\0'\n`);
  chmodSync(script, 0o755);
  const hooks = join(dir, 'hooks');
  mkdirSync(hooks);
  for (const h of ['pre-commit', 'post-checkout', 'post-index-change', 'reference-transaction', 'post-merge']) {
    writeFileSync(join(hooks, h), `#!/bin/sh\ntouch '${marker('hook-' + h)}'\n`);
    chmodSync(join(hooks, h), 0o755);
  }
  appendFileSync(join(sub, '.git', 'config'), `[core]\n\tfsmonitor = ${script}\n\thooksPath = ${hooks}\n`);
  return dir;
}
const recordingGit = (calls) => (args, o = {}) => {
  calls.push({ args, cwd: o.cwd });
  const r = spawnSync('git', args, { cwd: o.cwd, encoding: 'utf8', env: ENV });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
};
const hasConfig = (args, kv) => args.some((a, i) => a === '-c' && args[i + 1] === kv);

test('R-4: every git command run inside the submodule carries -c core.fsmonitor=false and -c core.hooksPath=/dev/null, and fork config runs nothing', () => {
  const fixtures = [];
  for (const row of specRows('gate-roda-go-submodulo', 'AC-2')) fixtures.push({ root: buildAc2(row).parent, opts: null });
  for (const row of ROWS6) for (const c of cases6(row)) fixtures.push({ root: c.opts.root, opts: c.opts });
  let insideCalls = 0;
  let hostile = 0;
  for (const { root, opts } of fixtures) {
    const sub = join(root, 'gateway-go');
    if (!existsSync(join(sub, '.git'))) continue;
    const markerDir = hostilize(sub);
    hostile++;
    submoduleChanges(root, 'development');
    changedFiles(root, 'development');
    if (opts) {
      const calls = [];
      goPreconditions({ ...opts, git: recordingGit(calls) });
      for (const c of calls) {
        const dashC = c.args.indexOf('-C');
        const target = dashC >= 0 ? c.args[dashC + 1] : c.cwd;
        if (!String(target ?? '').startsWith(sub)) continue;
        insideCalls++;
        assert.ok(hasConfig(c.args, 'core.fsmonitor=false'), `fsmonitor flag missing: ${c.args.join(' ')}`);
        assert.ok(hasConfig(c.args, 'core.hooksPath=/dev/null'), `hooksPath flag missing: ${c.args.join(' ')}`);
      }
    }
    assert.deepEqual(readdirSync(markerDir).filter((n) => n.endsWith('-ran') || n.startsWith('hook-')), [], 'fork config ran on the host');
  }
  assert.ok(hostile > 10);
  assert.ok(insideCalls > 10, 'goPreconditions ran no git inside the submodule through the injected git');
});

// ------------------------------------------------------------------ R-5

test('R-5: every precondition reason is one short line with no absolute host path', () => {
  const reasons = [];
  for (const row of ROWS6) for (const { opts } of cases6(row)) reasons.push(...goPreconditions(opts));
  assert.ok(reasons.length > 5);
  for (const r of reasons) {
    assert.equal(typeof r, 'string');
    assert.ok(!r.includes('\n'), r);
    assert.ok(r.length > 0 && r.length <= 160, r);
    assert.ok(!r.includes(tmpdir()), r);
    assert.ok(!/\/(home|tmp|root|var|Users)\b/.test(r), r);
    assert.ok(!/(^|[\s'"(=])\/[\w.-]+\/[\w.-]/.test(r), r);
  }
});

// ------------------------------------------------------------------ item gitlink = parent index

test('gate-roda-go-submodulo AC-6: the item gitlink is the commit in the parent index — a staged pointer equal to the submodule HEAD passes', () => {
  const f = fixture(['pkg/a/x.go']);
  appendFileSync(join(f.sub, 'pkg/a/x.go'), '// c1\n');
  const c1 = f.commitSub('c1');
  // staged in the parent's index, not committed
  git(f.parent, 'update-index', '--cacheinfo', `160000,${c1},gateway-go`);
  assert.match(git(f.parent, 'ls-files', '-s', '--', 'gateway-go'), new RegExp(`^160000 ${c1} 0\\tgateway-go$`), 'fixture: the index holds c1');
  assert.notEqual(git(f.parent, 'rev-parse', 'HEAD:gateway-go'), c1, 'fixture: HEAD still holds the old pointer');
  assert.deepEqual(goPreconditions(optsOf(f)), []);
  // the index moved past the submodule HEAD: the pointer is not the item's
  git(f.parent, 'update-index', '--cacheinfo', `160000,${f.s0},gateway-go`);
  assert.deepEqual(goPreconditions(optsOf(f)), ['gateway-go pointer not added in the parent repository']);
});

// ------------------------------------------------------------------ AC-6 wiring in the mechanic

const cleanFacts = (go) => ({
  scope: 'specific',
  round: 1,
  tier: 'reduced',
  axes: [],
  files: ['gateway-go'],
  commands: [],
  go,
  greps: { acCoverage: 'skipped', repositories: [], swagger: [], asyncApi: [], pinned: [], docsLanguage: [], sourceText: [] },
  db: { run: false, reason: 'no repository changed' },
  weakened: 'clean',
  mutants: 'clean',
  specRows: 'clean',
  lenses: [],
});

test('gate-roda-go-submodulo AC-6: each Go reason is its own `Go: FAIL <reason>` line of the FACTS and any one fails the mechanic', async () => {
  const { renderFacts, mechanicFailed } = await import('./gate-mechanic.mjs');
  const reasons = ['gateway-go empty — initialize the submodule', 'docker unavailable for Go'];
  const text = renderFacts(cleanFacts(reasons));
  for (const r of reasons) assert.ok(text.split('\n').includes(`Go: FAIL ${r}`), `${r}\n${text}`);
  assert.equal(mechanicFailed(cleanFacts([reasons[1]])), true);
  assert.equal(mechanicFailed(cleanFacts([])), false);
  assert.ok(!renderFacts(cleanFacts([])).includes('Go: FAIL'));
});

test('gate-roda-go-submodulo AC-6: gate-mechanic on an item whose gateway-go/ is an empty directory prints `Go: FAIL gateway-go empty — initialize the submodule`, runs no Go step and exits 1', { timeout: 240000 }, async () => {
  const { spawn } = await import('node:child_process');
  const kit = await import('./test-kit.mjs');
  const { scrubEnv, childEnv, tmp, legacyItem } = await import('./heavy-kit.mjs');
  scrubEnv();
  const root = kit.makeRepo();
  temps.push(root);
  const started = kit.wf(root, ['start', 'x', 'fix', 'auto']);
  assert.equal(started.status, 0, started.stderr);
  legacyItem(root);
  kit.write(root, started.json.artifacts.doc, kit.featureDoc({ extra: '**Spec mutants:** no\n' }));
  for (const args of [['stage', 'tests'], ['stage', 'implementation', '--no-red-check', 'fixture']]) {
    const r = kit.wf(root, args);
    assert.equal(r.status, 0, r.stderr);
  }
  // The item moves the gitlink of a submodule never initialised here.
  mkdirSync(join(root, 'gateway-go'));
  git(root, 'update-index', '--add', '--cacheinfo', `160000,${SHA_A},gateway-go`);
  git(root, 'commit', '-q', '-m', 'gitlink');
  const queue = tmp('w-queue-');
  temps.push(queue);
  const env = childEnv({ CLAUDE_CODE_SESSION_ID: 's-1', CLAUDE_CODE_CHILD_SESSION: '', HEAVY_SLOT_DIR: queue });
  const res = await new Promise((done) => {
    const child = spawn(process.execPath, [join(root, '.claude', 'hooks', 'gate-mechanic.mjs'), '--scope', 'specific'], {
      cwd: root,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.once('exit', (status) => done({ status, out, err }));
  });
  assert.match(res.out, /^Go: FAIL gateway-go empty — initialize the submodule$/m, `${res.out}\n${res.err}`);
  assert.doesNotMatch(res.out, /go-run\.mjs[^\n]*→ exit 0/, `no Go step runs: ${res.out}`);
  assert.equal(res.status, 1, `${res.out}\n${res.err}`);
});

// ------------------------------------------------- mechanic over a real Go change

// gate-mechanic --scope specific on an item at implementation whose change is
// gateway-go/pkg/a (x.go and x_test.go, committed in the fork, the pointer
// committed in the parent), so its Go steps are planned: vet and build before
// the slot, test inside it. `hooks(root)` runs before the base is set, so what
// it writes is not the item's. A docker stand-in on PATH: `info` exits `info`,
// every `run` is logged, and a `run` of `go <rewrite>` appends a line to the
// fork's pkg/a/x.go — a Go step that rewrites the module.
async function mechanicOnGo({ info = 0, rewrite = 'none', hooks = null, env: extra = {} } = {}) {
  const { spawn } = await import('node:child_process');
  const kit = await import('./test-kit.mjs');
  const { scrubEnv, childEnv, tmp, legacyItem } = await import('./heavy-kit.mjs');
  scrubEnv();
  const root = kit.makeRepo();
  temps.push(root);
  const started = kit.wf(root, ['start', 'x', 'fix', 'auto']);
  assert.equal(started.status, 0, started.stderr);
  legacyItem(root);
  kit.write(root, started.json.artifacts.doc, kit.featureDoc({ extra: '**Spec mutants:** no\n' }));
  for (const args of [['stage', 'tests'], ['stage', 'implementation', '--no-red-check', 'fixture']]) {
    const r = kit.wf(root, args);
    assert.equal(r.status, 0, r.stderr);
  }
  const sub = join(root, 'gateway-go');
  mkdirSync(sub);
  git(sub, 'init', '-q', '-b', 'main');
  put(sub, 'Dockerfile', VALID_DOCKERFILE);
  put(sub, 'pkg/a/x.go', 'package a\n\nfunc F() int { return 1 }\n');
  put(sub, 'pkg/a/x_test.go', 'package a\n\nimport "testing"\n\nfunc TestF(t *testing.T) {}\n');
  git(sub, 'add', '-A');
  git(sub, 'commit', '-q', '-m', 'base');
  if (hooks) hooks(root);
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'pointer');
  git(root, 'branch', '-f', 'development', 'HEAD');
  put(sub, 'pkg/a/x.go', 'package a\n\nfunc F() int { return 2 }\n');
  put(sub, 'pkg/a/x_test.go', 'package a\n\nimport "testing"\n\nfunc TestF(t *testing.T) { _ = F() }\n');
  git(sub, 'add', '-A');
  git(sub, 'commit', '-q', '-m', 'change');
  git(root, 'add', 'gateway-go');
  git(root, 'commit', '-q', '-m', 'pointer 2');
  const ctl = tmp('go-mech-ctl-');
  temps.push(ctl);
  const bin = join(ctl, 'bin');
  mkdirSync(bin);
  const runs = join(ctl, 'runs');
  writeFileSync(
    join(bin, 'docker'),
    [
      '#!/bin/sh',
      `if [ "$1" = info ]; then exit ${info}; fi`,
      'if [ "$1" = run ]; then',
      `  echo "$*" >> '${runs}'`,
      `  case " $* " in *" go ${rewrite} "*) echo '// rewritten' >> '${join(sub, 'pkg', 'a', 'x.go')}';; esac`,
      'fi',
      'exit 0',
      '',
    ].join('\n'),
  );
  chmodSync(join(bin, 'docker'), 0o755);
  const queue = tmp('go-mech-queue-');
  temps.push(queue);
  const env = childEnv({
    CLAUDE_CODE_SESSION_ID: 's-1',
    CLAUDE_CODE_CHILD_SESSION: '',
    HEAVY_SLOT_DIR: queue,
    XDG_CACHE_HOME: join(ctl, 'cache'),
    PATH: `${bin}:${process.env.PATH}`,
    ...extra,
  });
  const res = await new Promise((done) => {
    const child = spawn(process.execPath, [join(root, '.claude', 'hooks', 'gate-mechanic.mjs'), '--scope', 'specific'], {
      cwd: root,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.once('exit', (status) => done({ status, out, err }));
  });
  const ran = existsSync(runs) ? readFileSync(runs, 'utf8').split('\n').filter(Boolean) : [];
  return { ...res, runs: ran, root };
}

test('gate-roda-go-submodulo AC-6: a failing Go precondition skips every Go step of a real Go change — docker never runs a container, the FACTS carry `Go: FAIL`', { timeout: 240000 }, async () => {
  const res = await mechanicOnGo({ info: 1 });
  assert.match(res.out, /^Go: FAIL docker unavailable for Go$/m, `${res.out}\n${res.err}`);
  assert.deepEqual(res.runs, [], `no Go step reaches docker run (vet, build, test): ${res.runs.join('\n')}`);
  assert.equal(res.status, 1, `${res.out}\n${res.err}`);
});

test('gate-roda-go-submodulo AC-6.o: the pre-phase vet that rewrites the fork adds `Go step changed gateway-go`, and no later Go step runs', { timeout: 240000 }, async () => {
  const res = await mechanicOnGo({ rewrite: 'vet' });
  assert.match(res.out, /^Go: FAIL Go step changed gateway-go$/m, `${res.out}\n${res.err}`);
  assert.equal(res.runs.length, 1, `only vet ran: ${res.runs.join('\n')}`);
  assert.match(res.runs[0], / go vet /);
  assert.equal(res.status, 1, `${res.out}\n${res.err}`);
});

test('gate-roda-go-submodulo AC-6.o: the Go test step of the slot that rewrites the fork adds `Go step changed gateway-go` and fails the mechanic', { timeout: 240000 }, async () => {
  const res = await mechanicOnGo({ rewrite: 'test' });
  assert.ok(res.runs.some((l) => / go test /.test(l)), `fixture: the Go test step ran: ${res.runs.join('\n')}\n${res.out}`);
  assert.match(res.out, /^Go: FAIL Go step changed gateway-go$/m, `${res.out}\n${res.err}`);
  assert.equal(res.status, 1, `${res.out}\n${res.err}`);
});

test('gate-roda-go-submodulo AC-6: a pre-phase Go step that go-run ends in the heavy queue (75, 76) ends the mechanic with that exit — the queue line on stderr, no FACTS, no later step', { timeout: 240000 }, async () => {
  for (const code of [75, 76]) {
    const log = join(tempDir(), 'go-run.log');
    const res = await mechanicOnGo({
      hooks: (root) => {
        const dir = join(root, '.claude', 'hooks');
        renameSync(join(dir, 'go-run.mjs'), join(dir, 'go-run-real.mjs'));
        writeFileSync(
          join(dir, 'go-run.mjs'),
          [
            "import { appendFileSync } from 'node:fs';",
            "import { resolve } from 'node:path';",
            "import { fileURLToPath } from 'node:url';",
            "export * from './go-run-real.mjs';",
            'if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {',
            `  appendFileSync(${JSON.stringify(log)}, process.argv[2] + '\\n');`,
            "  if (process.argv[2] === 'vet') {",
            "    process.stderr.write('heavy: preempted by hotfix fix/hot-a, requeued\\n');",
            `    process.exit(${code});`,
            '  }',
            '}',
            '',
          ].join('\n'),
        );
      },
    });
    assert.equal(res.status, code, `exit ${code} of go-run vet: ${res.out}\n${res.err}`);
    assert.match(res.err, /^heavy: preempted by hotfix fix\/hot-a, requeued$/m);
    assert.doesNotMatch(res.out, /go-run\.mjs|^Go: /m, `no FACTS: ${res.out}`);
    assert.deepEqual(readFileSync(log, 'utf8').split('\n').filter(Boolean), ['vet'], 'no Go step after the queued vet');
  }
});

// ------------------------------------------------------------------ escape-transferir-e-fork-velho-e2e

import { symlinkSync } from 'node:fs';
import { prepareEnv } from './worktree-env.mjs';

test('escape-transferir-e-fork-velho-e2e AC-1: a copy prepareEnv materialized at the gitlink passes the Go copy check; its marker is no edit, another loose file is', () => {
  const base = tempDir();
  const MODS = '[submodule "gateway-go"]\n\tpath = gateway-go\n\turl = ./x\n';
  const main = join(base, 'main');
  const sub = join(main, 'gateway-go');
  mkdirSync(sub, { recursive: true });
  git(sub, 'init', '-q', '-b', 'main');
  put(sub, 'main.go', 'package main\n');
  git(sub, 'add', '-A');
  git(sub, 'commit', '-q', '-m', 'c');
  const A = git(sub, 'rev-parse', 'HEAD');
  git(main, 'init', '-q', '-b', 'main');
  put(main, '.gitmodules', MODS);
  const mainGitDir = join(base, 'common');
  mkdirSync(join(mainGitDir, 'modules'), { recursive: true });
  symlinkSync(join(sub, '.git'), join(mainGitDir, 'modules', 'gateway-go'));
  const tree = join(base, 'tree');
  mkdirSync(join(tree, 'gateway-go'), { recursive: true });
  git(tree, 'init', '-q', '-b', 'main');
  put(tree, '.gitmodules', MODS);
  git(tree, 'update-index', '--add', '--cacheinfo', `160000,${A},gateway-go`);
  const res = prepareEnv(tree, { main, run: () => ({ status: 0 }) });
  assert.ok(res.done.includes('gateway-go'), JSON.stringify(res));
  assert.equal(readFileSync(join(tree, 'gateway-go', '.worktree-gitlink'), 'utf8'), `${A}\n`);
  const check = () => goPreconditions({ root: tree, mainGitDir, touchesGo: false, docker: okDocker });
  assert.deepEqual(check(), []);
  put(join(tree, 'gateway-go'), 'loose.go');
  assert.deepEqual(check(), ['gateway-go is a copy without git with edits — initialize the real submodule']);
});
