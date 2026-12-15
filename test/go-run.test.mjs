// Fix gate-runs-go-submodule — pure argv builder (`goArgv`) and image reader
// (`goImage`) of the Go container run. Rows come from the approved spec.
// Run: node --test .claude/hooks/go-run.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { goArgv, goImage, GREMLINS_VERSION } from './go-run.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
const HERE = dirname(fileURLToPath(import.meta.url));

const OPTS = {
  name: 'gate-go-test-1',
  uid: 1234,
  gid: 4321,
  image: 'golang:1.27.0-trixie',
  cacheDir: '/home/u/.cache/gated-go',
  runDir: '/tmp/run-abc',
  modulePath: '/work/tree/gateway-go',
  parentGitPath: '/work/main/.git',
};
const FIXED_ENV = ['CGO_ENABLED', 'GOPROXY', 'GOFLAGS', 'GOCACHE', 'GOMODCACHE', 'GOBIN', 'HOME'];

const ticks = (cell) => [...cell.matchAll(/`([^`]*)`/g)].map((m) => m[1]);
const refusal = (cell) => (cell.startsWith('refusal:') ? ticks(cell)[0] : null);
const dockerfileOf = (cell) => (cell === 'empty text' ? '' : ticks(cell).join('\n'));
const after = (argv, flag) => argv.flatMap((a, k) => (argv[k - 1] === flag ? [a] : []));
const argsOf = (cell) => {
  if (cell === 'none') return [];
  if (cell === 'empty text') return [''];
  const t = ticks(cell);
  return t.length ? t[0].split(' ') : [];
};

// The rows of gate-runs-go-submodule AC-3 (the Go command at the end of the argv and
// its refusals), titled with that slug: they are not ids of this item's own AC-3.
// GOFLAGS carries -tags=specrows since gate-go-spec-rows AC-1.
for (const row of specRows('gate-runs-go-submodule', 'AC-3')) {
  const expected = row['expected: Go command at the end of argv'];
  test(`gate-runs-go-submodule AC-3.${row.ex}: ${row.subcommand} ${row.arguments}`, () => {
    const sub = ticks(row.subcommand)[0];
    const args = argsOf(row.arguments);
    const msg = refusal(expected);
    if (msg) {
      assert.throws(
        () => goArgv(sub, args, OPTS),
        (e) => e instanceof Error && e.message.includes(msg),
      );
      return;
    }
    const argv = goArgv(sub, args, OPTS);
    assert.equal(argv[0], 'docker');
    const t = ticks(expected);
    if (sub === 'mutate') {
      assert.equal(argv.at(-3), 'sh');
      assert.equal(argv.at(-2), '-c');
      assert.equal(argv.at(-4), OPTS.image);
      const script = argv.at(-1);
      const install = t[1];
      const unleash = t[2].replaceAll('<runDir>', OPTS.runDir);
      assert.ok(script.includes(install), script);
      assert.ok(script.includes(unleash), script);
      assert.ok(script.indexOf(install) < script.indexOf(unleash));
    } else {
      const tail = t[0].split(' ');
      assert.deepEqual(argv.slice(-tail.length), tail);
      assert.equal(argv.at(-tail.length - 1), OPTS.image);
    }
    assert.deepEqual(argv.slice(1, 4), ['run', '--rm', '--init']);
    assert.deepEqual(after(argv, '--name'), [OPTS.name]);
    assert.deepEqual(after(argv, '-w'), [OPTS.modulePath]);
    const vols = after(argv, '-v');
    assert.ok(vols.includes(`${OPTS.modulePath}:${OPTS.modulePath}`), vols.join(' '));
    assert.ok(vols.includes(`${OPTS.parentGitPath}:${OPTS.parentGitPath}:ro`), vols.join(' '));
    assert.ok(vols.some((v) => v.startsWith(`${OPTS.cacheDir}:`) && !v.endsWith(':ro')));
    assert.ok(vols.some((v) => v.startsWith(`${OPTS.runDir}:`) && !v.endsWith(':ro')));
    const envs = after(argv, '-e');
    assert.ok(envs.includes('CGO_ENABLED=1'));
    assert.ok(envs.includes('GOPROXY=https://proxy.golang.org,direct'));
    assert.ok(envs.includes('GOFLAGS=-mod=readonly -tags=specrows'));
    for (const n of ['GOCACHE', 'GOMODCACHE', 'GOBIN', 'HOME']) {
      assert.ok(envs.some((e) => e.startsWith(`${n}=`)), n);
    }
    assert.ok(!envs.some((e) => e.startsWith('GOSUMDB')));
  });
}

test('gate-runs-go-submodule AC-3: a package argument starting with `-` is refused as `argument refused` even when every character passes the charset (never read as a Go flag)', () => {
  for (const sub of ['vet', 'build', 'test', 'test-json']) {
    for (const args of [['-x'], ['-race'], ['-json'], ['-v'], ['--'], ['-pkg/a'], ['pkg/a', '-race']]) {
      assert.throws(
        () => goArgv(sub, args, OPTS),
        (e) => e instanceof Error && e.message.startsWith('argument refused: '),
        `${sub} ${args.join(' ')}`,
      );
    }
  }
});

for (const row of specRows('gate-runs-go-submodule', 'AC-4')) {
  const expected = row['expected: image'];
  test(`AC-4.${row.ex}: ${row.Dockerfile}`, () => {
    const text = dockerfileOf(row.Dockerfile);
    const msg = refusal(expected);
    if (msg) {
      assert.throws(
        () => goImage(text),
        (e) => e instanceof Error && e.message.includes(msg),
      );
    } else {
      assert.equal(goImage(text), ticks(expected)[0]);
    }
  });
}

test('R-2: every goImage result is a pinned trixie image, gremlins is v0.6.0, no loose tag in go-run.mjs', () => {
  const images = [];
  for (let a = 0; a < 4; a++) {
    for (let b = 0; b < 40; b += 7) {
      for (let c = 0; c < 12; c += 5) {
        for (const suffix of ['', '-alpine', '-alpine3.22', '-bookworm']) {
          images.push(goImage(`FROM golang:${a + 1}.${b}.${c}${suffix} AS build\nFROM alpine:3.22.2`));
        }
      }
    }
  }
  assert.ok(images.length > 100);
  for (const img of images) assert.match(img, /^golang:\d+\.\d+\.\d+-trixie$/);
  assert.equal(GREMLINS_VERSION, 'v0.6.0');
  const text = readFileSync(join(HERE, 'go-run.mjs'), 'utf8');
  assert.ok(!/latest/i.test(text));
});

test('R-3: every argv is isolated: --rm --init, cap-drop ALL, no-new-privileges, --user, only fixed -e vars', () => {
  const leaks = { SECRET_TOKEN: 'hunter2-leak', GOSUMDB: 'off', AWS_SECRET_ACCESS_KEY: 'aws-leak' };
  Object.assign(process.env, leaks);
  try {
    const cases = [];
    for (const sub of ['vet', 'build', 'test', 'test-json']) {
      for (const args of [[], ['pkg/a'], ['pkg/a', 'pkg/b/c'], ['.']]) cases.push([sub, args]);
    }
    cases.push(['mutate', ['0a1b2c3']], ['mutate', ['0123456789abcdef0123456789abcdef01234567']]);
    for (const [uid, gid] of [[1000, 1000], [501, 20], [65534, 65534]]) {
      for (const [sub, args] of cases) {
        const argv = goArgv(sub, args, { ...OPTS, uid, gid });
        assert.ok(argv.includes('--rm'));
        assert.ok(argv.includes('--init'));
        const adj = (a, b) => argv.some((x, k) => x === a && argv[k + 1] === b);
        assert.ok(adj('--cap-drop', 'ALL'));
        assert.ok(adj('--security-opt', 'no-new-privileges'));
        assert.ok(adj('--user', `${uid}:${gid}`));
        const envs = after(argv, '-e');
        assert.ok(envs.length > 0);
        for (const e of envs) assert.ok(FIXED_ENV.includes(e.split('=')[0]), e);
        assert.ok(!argv.some((x) => x.includes('hunter2-leak') || x.includes('aws-leak')));
      }
    }
  } finally {
    for (const k of Object.keys(leaks)) delete process.env[k];
  }
});

test('gate-runs-go-submodule AC-3: go-run runs the container as its heavy slot command — a hotfix incident preempts it: exit 75 and `docker kill` of its container', async (t) => {
  const { spawn } = await import('node:child_process');
  const { mkdirSync, writeFileSync, chmodSync, existsSync } = await import('node:fs');
  const { scrubEnv, childEnv, tmp, entriesOf, killAll } = await import('./heavy-kit.mjs');
  const { stateRepo, spawnPreemptOwner, until, within, killAllPreempt, FIX_STATE, HOTFIX_INCIDENT } = await import('./heavy-preempt-kit.mjs');
  scrubEnv();
  const kids = [];
  t.after(async () => {
    for (const pid of kids) {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        /* already gone */
      }
    }
    await killAllPreempt();
    await killAll();
  });
  const dir = tmp('go-run-slot-');
  const ctl = tmp('go-run-ctl-');
  const bin = join(ctl, 'bin');
  mkdirSync(bin);
  // docker stand-in: `kill <name>` is logged; `run` stays up like a container would.
  writeFileSync(
    join(bin, 'docker'),
    `#!/bin/sh\nif [ "$1" = kill ]; then echo "$2" >> '${join(ctl, 'killed')}'; exit 0; fi\necho $$ > '${join(ctl, 'docker.pid')}'\nsleep 20\nexit 0\n`,
  );
  chmodSync(join(bin, 'docker'), 0o755);
  const env = { HEAVY_SLOT_DIR: dir, HEAVY_SLOTS: '1' };
  const wt = stateRepo('wt-V', FIX_STATE);
  mkdirSync(join(wt, 'gateway-go'), { recursive: true });
  writeFileSync(join(wt, 'gateway-go', 'Dockerfile'), 'FROM golang:1.25.0-alpine AS build\n');
  const v = spawn(process.execPath, [join(HERE, 'go-run.mjs'), 'vet', './pkg/a'], {
    cwd: wt,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: childEnv({ ...env, XDG_CACHE_HOME: join(ctl, 'cache'), PATH: `${bin}:${process.env.PATH}` }),
  });
  kids.push(v.pid);
  let err = '';
  v.stderr.on('data', (d) => {
    err += d;
  });
  const exited = new Promise((r) => v.on('close', (code) => r(code)));
  await until(() => existsSync(join(ctl, 'docker.pid')), { timeout: 15000, what: 'go-run started docker' });
  kids.push(Number(readFileSync(join(ctl, 'docker.pid'), 'utf8')));
  const hot = spawnPreemptOwner('H', {
    cwd: stateRepo('wt-H', HOTFIX_INCIDENT, { branch: 'fix/hot-a' }),
    env: { ...env, OWNER_OPTS: JSON.stringify({ slots: 1, preemptGraceMs: 200 }), OWNER_HOLD: join(ctl, 'release-H') },
  });
  await until(() => entriesOf(dir).some((e) => e.pid === v.pid && e.preemptBy), { owners: [hot], what: 'the request written on go-run' });
  const code = await within(exited, 8000, 'go-run still running 8s after the preemption request');
  writeFileSync(join(ctl, 'release-H'), '');
  assert.equal(code, 75, `go-run preempted by the hotfix: ${err}`);
  assert.match(readFileSync(join(ctl, 'killed'), 'utf8'), /^gate-go-\d+-[0-9a-z]+$/m, 'the named container is killed');
});

test('gate-runs-go-submodule AC-3: a container that exits 75 or 76 by itself is a failed Go step — go-run exits 1, its 75/76 mean the heavy queue only', async (t) => {
  const { spawnSync } = await import('node:child_process');
  const { mkdirSync, writeFileSync, chmodSync } = await import('node:fs');
  const { scrubEnv, childEnv, tmp, killAll } = await import('./heavy-kit.mjs');
  const { stateRepo, FIX_STATE } = await import('./heavy-preempt-kit.mjs');
  scrubEnv();
  t.after(killAll);
  for (const own of [75, 76]) {
    const ctl = tmp('go-run-own-');
    const bin = join(ctl, 'bin');
    mkdirSync(bin);
    // docker stand-in: the container itself exits `own`.
    writeFileSync(join(bin, 'docker'), `#!/bin/sh\nif [ "$1" = kill ]; then exit 0; fi\nexit ${own}\n`);
    chmodSync(join(bin, 'docker'), 0o755);
    const wt = stateRepo('wt-V', FIX_STATE);
    mkdirSync(join(wt, 'gateway-go'), { recursive: true });
    writeFileSync(join(wt, 'gateway-go', 'Dockerfile'), 'FROM golang:1.25.0-alpine AS build\n');
    const r = spawnSync(process.execPath, [join(HERE, 'go-run.mjs'), 'vet', './pkg/a'], {
      cwd: wt,
      encoding: 'utf8',
      timeout: 60000,
      env: childEnv({ HEAVY_SLOT_DIR: tmp('go-run-own-queue-'), HEAVY_SLOTS: '1', XDG_CACHE_HOME: join(ctl, 'cache'), PATH: `${bin}:${process.env.PATH}` }),
    });
    assert.equal(r.status, 1, `container exit ${own}: ${r.stderr}`);
    assert.doesNotMatch(r.stderr, /preempted by hotfix|killed for memory/);
  }
});

// Fix gate-mutate-go-no-mutable-sites: the mutate script builds gremlins-sites
// from <runDir>/sites and writes its list to <runDir>/sites.json before
// gremlins runs, on the same tree; a failed build or scan stops it (`&&`).
test('gate-mutate-go-no-mutable-sites: the mutate script runs gremlins-sites before gremlins unleash, chained by &&', async () => {
  const script = goArgv('mutate', ['0a1b2c3'], OPTS).at(-1);
  const build = `(cd ${OPTS.runDir}/sites && go build -o ${OPTS.runDir}/sites/gremlins-sites .) && `;
  const scan = `${OPTS.runDir}/sites/gremlins-sites > ${OPTS.runDir}/sites.json && `;
  assert.ok(script.includes(build), script);
  assert.ok(script.includes(scan), script);
  assert.ok(script.indexOf('go install') < script.indexOf(build), script);
  assert.ok(script.indexOf(build) < script.indexOf(scan), script);
  assert.ok(script.indexOf(scan) < script.indexOf('gremlins unleash'), script);
  const { writeSitesSource } = await import('./go-run.mjs');
  const { mkdtempSync, readFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const dir = mkdtempSync(join(tmpdir(), 'go-run-sites-'));
  try {
    writeSitesSource(dir);
    assert.equal(readFileSync(join(dir, 'sites', 'go.mod'), 'utf8'), 'module gatedsites\n\ngo 1.18\n');
    assert.equal(readFileSync(join(dir, 'sites', 'main.go'), 'utf8'), readFileSync(new URL('./gremlins-sites.go', import.meta.url), 'utf8'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
