// Fix gate-go-spec-rows — the submodule side of "existing tests": what
// `submoduleBaseTests` reads from the gateway-go tree at the base gitlink
// (AC-6, R-4) and the union `existingTestFiles` (AC-7). Rows come from the
// approved spec (specRows); each fixture is built from the row's own prose in
// real temp git repos: a parent whose base commit holds a gitlink
// `gateway-go` -> commit `c1` of an embedded repo at `<root>/gateway-go`.
// Run: node --test .claude/hooks/test-fold-submodule.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  existsSync,
  rmSync,
  chmodSync,
  symlinkSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, delimiter } from 'node:path';

import { submoduleBaseTests, existingTestFiles, baseTestFiles } from './test-fold.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');

const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});
const tempDir = () => {
  const d = mkdtempSync(join(tmpdir(), 'fold-sub-'));
  temps.push(d);
  return d;
};

// ------------------------------------------------------------------ row text

const spans = (s) => [...String(s).matchAll(/`([^`]*)`/g)].map((m) => m[1]);
// The paths a cell lists; `empty set` has no span, so it is the empty list.
const pathsOf = (cell) => spans(cell);

// ------------------------------------------------------------------ git

const ENV = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
const git = (cwd, ...args) => {
  const r = spawnSync(
    'git',
    [
      '-c', 'core.hooksPath=/dev/null',
      '-c', 'protocol.file.allow=always',
      '-c', 'user.name=t',
      '-c', 'user.email=t@t',
      '-c', 'commit.gpgsign=false',
      ...args,
    ],
    { cwd, encoding: 'utf8', env: ENV },
  );
  assert.equal(r.status, 0, `git ${args.join(' ')} failed: ${r.stderr}`);
  return r.stdout.trim();
};
const put = (dir, rel, text = 'package x\n') => {
  mkdirSync(dirname(join(dir, rel)), { recursive: true });
  writeFileSync(join(dir, rel), text);
};
const SHA_ABSENT = 'f'.repeat(40);
const SHA_NESTED = 'a'.repeat(40);
const NEWLINE_NAME = 'pkg/a/n\nl_test.go';

// A parent repo + embedded `gateway-go` repo.
//   parentFiles  files committed in the parent base
//   sub          null = no `gateway-go` at all; else
//     files        files in the tree of c1 (relative to gateway-go)
//     symlinks     paths in c1 stored as symlinks (mode 120000)
//     nested       paths in c1 stored as gitlinks
//     headOnly     files added in a later submodule commit (HEAD, not c1)
//     missingCommit  the base gitlink points at a commit the submodule lacks
//     noGit        gateway-go is a plain copy (its .git removed)
//     noGitlink    the parent base holds no gitlink for it
//     fsmonitor    a script path set as core.fsmonitor in the submodule config
//   emptyBase  the `base` handed over is ''
// Returns { root, base }.
function build({ parentFiles = [], sub = null, emptyBase = false }) {
  const root = tempDir();
  git(root, 'init', '-q', '-b', 'development');
  put(root, 'README.md', 'x\n');
  for (const f of parentFiles) put(root, f, 'it("x", () => {});\n');
  let c1 = null;
  if (sub) {
    const dir = join(root, 'gateway-go');
    mkdirSync(dir);
    git(dir, 'init', '-q', '-b', 'main');
    put(dir, 'go.mod', 'module x\n');
    for (const f of sub.files ?? []) put(dir, f);
    for (const f of sub.symlinks ?? []) {
      mkdirSync(dirname(join(dir, f)), { recursive: true });
      symlinkSync('target.go', join(dir, f));
    }
    git(dir, 'add', '-A');
    for (const f of sub.nested ?? []) {
      git(dir, 'update-index', '--add', '--cacheinfo', `160000,${SHA_NESTED},${f}`);
    }
    git(dir, 'commit', '-q', '-m', 'c1');
    c1 = git(dir, 'rev-parse', 'HEAD');
    for (const f of sub.headOnly ?? []) put(dir, f);
    if (sub.headOnly) {
      git(dir, 'add', '-A');
      git(dir, 'commit', '-q', '-m', 'head');
    }
    if (!sub.noGitlink) {
      const sha = sub.missingCommit ? SHA_ABSENT : c1;
      git(root, 'update-index', '--add', '--cacheinfo', `160000,${sha},gateway-go`);
    }
    if (sub.noGit) rmSync(join(dir, '.git'), { recursive: true, force: true });
    if (sub.fsmonitor) git(dir, 'config', 'core.fsmonitor', sub.fsmonitor);
  }
  git(root, 'add', 'README.md');
  if (parentFiles.length) git(root, 'add', ...parentFiles);
  git(root, 'commit', '-q', '-m', 'base');
  const base = emptyBase ? '' : git(root, 'rev-parse', 'HEAD');
  return { root, base };
}

const sorted = (set) => [...new Set(set)].sort();

// ------------------------------------------------------------------ AC-6

const AC6 = specRows('gate-go-spec-rows', 'AC-6');
const row6 = (ex) => AC6.find((r) => r.ex === ex);

// The submodule state a row's prose describes.
function buildAc6(row) {
  const prose = row['situation'];
  const files = spans(prose).filter((x) => x.endsWith('.go'));
  if (row.ex === 'q') return buildAc6(row6('a'));
  if (/only at the submodule HEAD/.test(prose)) {
    return build({ sub: { files: ['README.go.txt'], headOnly: files } });
  }
  if (/copy without git/.test(prose)) return build({ sub: { files: ['pkg/a/a_test.go'], noGit: true } });
  if (/commit `c1` missing/.test(prose)) return build({ sub: { files: ['pkg/a/a_test.go'], missingCommit: true } });
  if (/base without a `gateway-go` gitlink/.test(prose)) return build({ sub: { files: ['pkg/a/a_test.go'], noGitlink: true } });
  if (/empty base/.test(prose)) return build({ sub: { files: ['pkg/a/a_test.go'] }, emptyBase: true });
  if (/symbolic link/.test(prose)) return build({ sub: { symlinks: files } });
  if (/line break/.test(prose)) return build({ sub: { files: [NEWLINE_NAME] } });
  if (/nested gitlink/.test(prose)) {
    // The row's tree holds only the nested gitlink (plus go.mod, no test):
    // a real `*_test.go` blob next to it would be listed (row a).
    return build({ sub: { nested: spans(prose).filter((x) => !x.endsWith('.go') && x !== 'c1') } });
  }
  return build({ sub: { files } });
}

function expectedAc6(row) {
  if (row.ex === 'm') return [`gateway-go/${NEWLINE_NAME}`];
  if (row.ex === 'q') return pathsOf(row6('a')['expected']);
  return pathsOf(row['expected']);
}

for (const row of AC6) {
  test(`AC-6.${row.ex}: ${row['situation']}`, () => {
    let sentinel = null;
    let fx;
    if (row.ex === 'q') {
      const base = buildAc6(row);
      const scriptDir = tempDir();
      sentinel = join(scriptDir, 'sentinel');
      const script = join(scriptDir, 'fsmonitor.sh');
      writeFileSync(script, `#!/bin/sh\ntouch "${sentinel}"\n`);
      chmodSync(script, 0o755);
      git(join(base.root, 'gateway-go'), 'config', 'core.fsmonitor', script);
      fx = base;
    } else {
      fx = buildAc6(row);
    }
    const got = submoduleBaseTests({ root: fx.root, base: fx.base });
    assert.deepEqual(sorted(got), sorted(expectedAc6(row)));
    if (sentinel) assert.equal(existsSync(sentinel), false, 'the submodule fsmonitor ran');
  });
}

// ------------------------------------------------------------------ AC-7

const AC7 = specRows('gate-go-spec-rows', 'AC-7');

function buildAc7(row) {
  const parentCell = row["at the parent's base"];
  const subCell = row["at the submodule's base"];
  const parentFiles = spans(parentCell);
  if (row.ex === 'f') {
    return build({ parentFiles: ['server/src/a.spec.ts'], sub: { files: ['pkg/a/a_test.go'] } });
  }
  if (/empty base/.test(parentCell)) {
    return build({ parentFiles: ['server/src/a.spec.ts'], sub: { files: ['pkg/a/a_test.go'] }, emptyBase: true });
  }
  if (/absent/.test(subCell)) return build({ parentFiles });
  if (/copy without git/.test(subCell)) return build({ parentFiles, sub: { files: ['pkg/a/a_test.go'], noGit: true } });
  return build({ parentFiles, sub: { files: spans(subCell) } });
}

for (const row of AC7) {
  test(`AC-7.${row.ex}: parent ${row["at the parent's base"]} / submodule ${row["at the submodule's base"]}`, () => {
    const fx = buildAc7(row);
    let got;
    if (row.ex === 'f') {
      // Control: with git available this fixture is not empty on either side.
      assert.ok(baseTestFiles({ root: fx.root, base: fx.base }).size > 0, 'control: parent side empty');
      assert.ok(submoduleBaseTests({ root: fx.root, base: fx.base }).size > 0, 'control: submodule side empty');
      // git unavailable on both sides: no `git` on PATH, and any git binary
      // reached by an absolute path (baseTestFiles calls /usr/bin/git, which
      // inherits this env) dies at startup on a malformed GIT_CONFIG_PARAMETERS
      // before it reads any repo.
      const empty = tempDir();
      const saved = { PATH: process.env.PATH, GIT_CONFIG_PARAMETERS: process.env.GIT_CONFIG_PARAMETERS };
      process.env.PATH = empty;
      process.env.GIT_CONFIG_PARAMETERS = "'git-unavailable";
      try {
        got = existingTestFiles({ root: fx.root, base: fx.base });
      } finally {
        for (const [k, v] of Object.entries(saved)) {
          if (v === undefined) delete process.env[k];
          else process.env[k] = v;
        }
      }
    } else {
      got = existingTestFiles({ root: fx.root, base: fx.base });
    }
    assert.deepEqual(sorted(got), sorted(pathsOf(row['expected'])));
    // baseTestFiles does not change: it never lists the submodule's paths.
    if (spans(row["at the parent's base"]).length && row.ex !== 'e') {
      assert.deepEqual(sorted(baseTestFiles({ root: fx.root, base: fx.base })), sorted(spans(row["at the parent's base"])));
    }
  });
}

// ------------------------------------------------------------------ R-4

test('R-4: every git command of submoduleBaseTests disarms fsmonitor and hooks', () => {
  const fx = buildAc6(row6('a'));
  const realGit = spawnSync('which', ['git'], { encoding: 'utf8' }).stdout.trim();
  const shimDir = tempDir();
  const log = join(shimDir, 'calls.log');
  writeFileSync(log, '');
  const shim = join(shimDir, 'git');
  writeFileSync(shim, `#!/bin/sh\n{ printf 'CALL\\0'; for a in "$@"; do printf '%s\\0' "$a"; done; } >> "${log}"\nexec "${realGit}" "$@"\n`);
  chmodSync(shim, 0o755);
  const saved = process.env.PATH;
  process.env.PATH = `${shimDir}${delimiter}${saved}`;
  try {
    submoduleBaseTests({ root: fx.root, base: fx.base });
  } finally {
    process.env.PATH = saved;
  }
  const calls = readFileSync(log, 'utf8')
    .split('CALL\0')
    .slice(1)
    .map((c) => c.split('\0').slice(0, -1));
  assert.ok(calls.length >= 1, 'no git call observed');
  const hasPair = (args, key, value) => args.some((a, i) => a === key && args[i + 1] === value);
  for (const args of calls) {
    assert.ok(hasPair(args, '-c', 'core.fsmonitor=false'), `fsmonitor armed: git ${args.join(' ')}`);
    assert.ok(hasPair(args, '-c', 'core.hooksPath=/dev/null'), `hooks armed: git ${args.join(' ')}`);
  }
});
