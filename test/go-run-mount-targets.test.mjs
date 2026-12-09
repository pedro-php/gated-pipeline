// The container paths of go-run's data mounts: /gated/spec-rows and /gated/shared
// by default, or the Go fork's `mounts` in gated.config.json (a fork whose code
// reads the rows at a path of its own). Run: node --test .claude/hooks/go-run-mount-targets.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { goArgv, DEFAULT_MOUNTS } from './go-run.mjs';
import { goForkOf } from './packages.mjs';
import { checkConfig, revive } from './config.mjs';

const OPTS = {
  name: 'gate-go-test-1',
  uid: 1234,
  gid: 4321,
  image: 'golang:1.27.0-trixie',
  cacheDir: '/home/u/.cache/gated-go',
  runDir: '/tmp/run-abc',
  modulePath: '/work/tree/engine-go',
  parentGitPath: '/work/main/.git',
  specRowsPath: '/work/tree/spec-rows',
  sharedPath: '/work/tree/shared',
};
const SUBS = [
  ['vet', []],
  ['build', ['pkg/a']],
  ['test', ['pkg/a', 'pkg/b']],
  ['test-json', ['.']],
  ['mutate', ['0a1b2c3']],
];
const volumes = (argv) => argv.flatMap((a, k) => (argv[k - 1] === '-v' ? [a] : []));
const dataVolumes = (argv) => volumes(argv).filter((v) => v.startsWith('/work/tree/spec-rows:') || v.startsWith('/work/tree/shared:'));

test('default targets are unchanged: /gated/spec-rows and /gated/shared, for every subcommand', () => {
  assert.deepEqual({ ...DEFAULT_MOUNTS }, { specRows: '/gated/spec-rows', shared: '/gated/shared' });
  for (const [sub, args] of SUBS) {
    const want = ['/work/tree/spec-rows:/gated/spec-rows:ro', '/work/tree/shared:/gated/shared:ro'];
    assert.deepEqual(dataVolumes(goArgv(sub, args, OPTS)), want, sub);
    assert.deepEqual(dataVolumes(goArgv(sub, args, { ...OPTS, mounts: {} })), want, `${sub} with empty mounts`);
  }
});

test('configured targets reach the docker argv of every subcommand; nothing else in the argv changes', () => {
  const mounts = { specRows: '/alcazap/spec-rows', shared: '/alcazap/shared' };
  for (const [sub, args] of SUBS) {
    const argv = goArgv(sub, args, { ...OPTS, mounts });
    assert.deepEqual(dataVolumes(argv), ['/work/tree/spec-rows:/alcazap/spec-rows:ro', '/work/tree/shared:/alcazap/shared:ro'], sub);
    assert.ok(!argv.some((a) => a.includes('/gated/')), sub);
    const plain = goArgv(sub, args, OPTS);
    const strip = (v) => v.map((a) => a.replace('/gated/', '/alcazap/'));
    assert.deepEqual(argv, strip(plain), sub);
  }
});

test('one configured target leaves the other at its default', () => {
  const argv = goArgv('test', [], { ...OPTS, mounts: { specRows: '/alcazap/spec-rows' } });
  assert.deepEqual(dataVolumes(argv), ['/work/tree/spec-rows:/alcazap/spec-rows:ro', '/work/tree/shared:/gated/shared:ro']);
});

test('configured targets apply when no data directory is mounted: no volume, no refusal', () => {
  const { specRowsPath, sharedPath, ...bare } = OPTS;
  const argv = goArgv('vet', [], { ...bare, mounts: { specRows: '/alcazap/spec-rows', shared: '/alcazap/shared' } });
  assert.deepEqual(argv, goArgv('vet', [], bare));
});

test('a bad target is refused with "mount path refused", for every subcommand', () => {
  const bad = [
    ['specRows', 'alcazap/spec-rows'], // relative
    ['specRows', ''],
    ['specRows', '/alcazap/../spec-rows'], // not normalized
    ['specRows', '/alcazap/spec-rows/'],
    ['specRows', '/alcazap//spec-rows'],
    ['specRows', '/alcazap:/spec-rows'],
    ['specRows', '/alcazap,ro/spec-rows'],
    ['specRows', '/alcazap/spec\nrows'],
    ['specRows', '/alcazap/spec\trows'],
    ['specRows', '/alcazap/spec\u007frows'],
    ['specRows', '/'],
    ['specRows', '/go'],
    ['specRows', '/go/pkg/mod'],
    ['specRows', '/src'],
    ['specRows', '/src/app'],
    ['specRows', '/usr/local/go'],
    ['specRows', '/etc'],
    ['shared', '/work/tree/engine-go'], // the workdir
    ['shared', '/work/tree/engine-go/testdata'], // under the workdir
    ['shared', '/work/tree'], // above the workdir
    ['shared', '/work/main/.git/x'], // the parent git dir
    ['shared', '/home/u/.cache/gated-go/rows'], // the Go cache
    ['shared', '/tmp/run-abc/rows'], // the run dir
    ['shared', '/gated/spec-rows'], // the other data mount
    ['shared', '/gated/spec-rows/shared'],
    ['shared', 7],
    ['shared', null],
    ['other', '/alcazap/other'], // an unknown key
  ];
  for (const [sub, args] of SUBS) {
    for (const [key, value] of bad) {
      assert.throws(
        () => goArgv(sub, args, { ...OPTS, mounts: { [key]: value } }),
        (e) => e instanceof Error && e.message.includes('mount path refused'),
        `${sub} ${key}=${JSON.stringify(value)}`,
      );
    }
  }
});

test('goForkOf passes the fork\'s mounts through; a fork without them has none', () => {
  const GO = { id: 'engine-go', kind: 'submodule', runner: 'go' };
  assert.deepEqual(goForkOf([GO]), { dir: 'engine-go', nested: [] });
  const mounts = { specRows: '/alcazap/spec-rows', shared: '/alcazap/shared' };
  assert.deepEqual(goForkOf([{ ...GO, mounts }]), { dir: 'engine-go', nested: [], mounts });
});

test('config check: mounts is an object of specRows/shared texts', () => {
  const GO = { id: 'engine-go', kind: 'submodule', runner: 'go', commands: { lint: null, build: null, typecheck: null, test: null }, testFile: { regex: '_test\\.go$' }, postMerge: [] };
  const check = (mounts) => checkConfig(revive({ packages: [{ ...GO, mounts }] }));
  const msg = ['packages[0].mounts: expected { "specRows"?: text, "shared"?: text }'];
  assert.deepEqual(check({ specRows: '/alcazap/spec-rows', shared: '/alcazap/shared' }), []);
  assert.deepEqual(check({ shared: '/alcazap/shared' }), []);
  assert.deepEqual(check({}), []);
  assert.deepEqual(check('/alcazap'), msg);
  assert.deepEqual(check(['/alcazap']), msg);
  assert.deepEqual(check({ specRows: 1 }), msg);
  assert.deepEqual(check({ rows: '/alcazap/spec-rows' }), msg);
});

test('runGo mounts the root\'s data dirs at the fork\'s configured targets (gated.config.json → docker argv)', async (t) => {
  const { scrubEnv, childEnv, tmp, killAll } = await import('./heavy-kit.mjs');
  const { stateRepo, FIX_STATE } = await import('./heavy-preempt-kit.mjs');
  scrubEnv();
  t.after(killAll);
  const GO = { id: 'engine-go', kind: 'submodule', runner: 'go', commands: { lint: null, build: null, typecheck: null, test: null }, testFile: { regex: '_test\\.go$' }, postMerge: [] };
  const run = (mounts) => {
    const ctl = tmp('go-mounts-ctl-');
    const bin = join(ctl, 'bin');
    const log = join(ctl, 'docker.log');
    mkdirSync(bin);
    // docker stand-in: `run` logs its argv, one per line, and the container exits 0.
    writeFileSync(join(bin, 'docker'), `#!/bin/sh\nif [ "$1" = run ]; then printf '%s\\n' "$@" > '${log}'; fi\nexit 0\n`);
    chmodSync(join(bin, 'docker'), 0o755);
    const root = realpathSync(stateRepo('wt-M', FIX_STATE));
    mkdirSync(join(root, 'engine-go'), { recursive: true });
    mkdirSync(join(root, 'spec-rows'));
    mkdirSync(join(root, 'shared'));
    writeFileSync(join(root, 'engine-go', 'Dockerfile'), 'FROM golang:1.27.0-alpine AS build\n');
    writeFileSync(join(root, 'gated.config.json'), JSON.stringify({ packages: [{ ...GO, ...(mounts ? { mounts } : {}) }] }));
    const r = spawnSync(process.execPath, [new URL('./go-run.mjs', import.meta.url).pathname, 'vet'], {
      cwd: root,
      encoding: 'utf8',
      timeout: 60000,
      env: childEnv({ HEAVY_SLOT_DIR: tmp('go-mounts-queue-'), HEAVY_SLOTS: '1', XDG_CACHE_HOME: join(ctl, 'cache'), PATH: `${bin}:${process.env.PATH}` }),
    });
    assert.equal(r.status, 0, r.stderr);
    const argv = readFileSync(log, 'utf8').split('\n');
    return volumes(argv).filter((v) => v.startsWith(`${root}/spec-rows:`) || v.startsWith(`${root}/shared:`)).map((v) => v.slice(root.length));
  };
  assert.deepEqual(run(null), ['/spec-rows:/gated/spec-rows:ro', '/shared:/gated/shared:ro']);
  assert.deepEqual(run({ specRows: '/alcazap/spec-rows', shared: '/alcazap/shared' }), ['/spec-rows:/alcazap/spec-rows:ro', '/shared:/alcazap/shared:ro']);
});
