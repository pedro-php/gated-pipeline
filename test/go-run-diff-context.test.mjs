// gremlins v0.6.0 reads `git diff --merge-base <base>` hunk by hunk and takes
// each hunk's changed lines as ONE block: new start + leading context, as long
// as the lines added. A hunk with two added blocks and context between them
// (git's default three lines of context merges nearby changes) loses the
// lines of its later blocks: gremlins marks their mutants SKIPPED. With no
// context, every hunk is one block and the ranges are exact.
// Run: node scripts/run-tests.mjs go-run-diff-context.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { goArgv } from './go-run.mjs';

const OPTS = {
  name: 'gate-go-test-1',
  uid: 1234,
  gid: 4321,
  image: 'golang:1.27.0-trixie',
  cacheDir: '/home/u/.cache/gated-go',
  runDir: '/tmp/run-abc',
  modulePath: '/work/tree/fork',
  parentGitPath: '/work/main/.git',
};

const temps = [];
after(() => temps.forEach((d) => rmSync(d, { recursive: true, force: true })));

// The git config (GIT_CONFIG_*) words the mutate script puts right before `gremlins unleash`.
function gremlinsEnv() {
  const script = goArgv('mutate', ['0a1b2c3'], OPTS).at(-1);
  const at = script.indexOf('gremlins unleash');
  assert.ok(at > 0, script);
  const words = script.slice(script.lastIndexOf('&&', at) + 2, at).trim().split(/\s+/);
  return Object.fromEntries(words.filter((w) => /^GIT_CONFIG_[A-Z_0-9]+=/.test(w)).map((w) => [w.slice(0, w.indexOf('=')), w.slice(w.indexOf('=') + 1)]));
}

// gremlins' own reading of a diff (internal/diff/diff.go, newChanges).
function gremlinsRanges(diff) {
  const out = [];
  let hunk = null;
  const close = () => {
    if (hunk?.added) out.push([hunk.start + hunk.lead, hunk.start + hunk.lead + hunk.added - 1]);
  };
  for (const l of diff.split('\n')) {
    const m = /^@@ -\S+ \+(\d+)(?:,\d+)? @@/.exec(l);
    if (m) {
      close();
      hunk = { start: Number(m[1]), lead: 0, added: 0, changed: false };
    } else if (hunk && l.startsWith('+') && !l.startsWith('+++')) {
      hunk.changed = true;
      hunk.added++;
    } else if (hunk && l.startsWith('-') && !l.startsWith('---')) hunk.changed = true;
    else if (hunk && l.startsWith(' ') && !hunk.changed) hunk.lead++;
  }
  close();
  return out;
}

const git = (cwd, args, env = {}) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', ...env },
  });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout;
};

test('gremlins runs with a diff of no context, so each changed line of a hunk with two added blocks is in its ranges', () => {
  const dir = mkdtempSync(join(tmpdir(), 'go-run-ctx-'));
  temps.push(dir);
  git(dir, ['init', '-q', '-b', 'main']);
  const before = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`);
  writeFileSync(join(dir, 'x.go'), `${before.join('\n')}\n`);
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '-m', 'base']);
  const base = git(dir, ['rev-parse', 'HEAD']).trim();
  // Lines 5 and 9 change: two added blocks three lines apart, one hunk at git's default context.
  const after = before.map((l, i) => (i === 4 || i === 8 ? `${l} changed` : l));
  writeFileSync(join(dir, 'x.go'), `${after.join('\n')}\n`);

  // The default context loses line 9: the reason for the fix, shown.
  const loose = gremlinsRanges(git(dir, ['diff', '--merge-base', base]));
  assert.ok(!loose.some(([a, b]) => a <= 9 && 9 <= b), `default context covers line 9: ${JSON.stringify(loose)}`);

  // gremlins' call, with the env the mutate script gives it.
  const ranges = gremlinsRanges(git(dir, ['diff', '--merge-base', base], gremlinsEnv()));
  for (const line of [5, 9]) assert.ok(ranges.some(([a, b]) => a <= line && line <= b), `line ${line} in ${JSON.stringify(ranges)}`);
});
