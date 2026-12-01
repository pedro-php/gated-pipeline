// Item mobile-npm-ci-peer-conflict, AC-2/AC-3 — the gate plans an `npm ci --dry-run`
// per package whose manifest the diff touches, and a failing install fails the mechanic.
// The approved example rows are the cases (specRows); cells are read by a small interpreter.
// Run: node --test .claude/hooks/mobile-npm-ci-peer-conflict-install.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { loadPackages, packagesTouched } from './packages.mjs';
import { planCommands, mechanicFailed } from './gate-mechanic.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

const spans = (s) => [...String(s).matchAll(/`([^`]*)`/g)].map((m) => m[1]);
const code = (s) => spans(s)[0] ?? String(s).trim();

const tmpRoots = [];
after(() => {
  for (const d of tmpRoots) rmSync(d, { recursive: true, force: true });
});

const entryByDir = (registry, dir) => {
  const e = registry.find((x) => x.dir === dir);
  assert.ok(e, `registry entry for ${dir}: ${JSON.stringify(registry.map((x) => x.dir))}`);
  return e;
};
const installsOf = (plan, id) => plan.filter((c) => c.kind === 'install' && (id === undefined || c.pkg === id));
const dump = (plan) => `plan: ${JSON.stringify(plan.map((c) => [c.pkg, c.kind, c.cmd]))}`;
const directlyBeforeFirst = (plan, entry) => {
  const idx = plan.findIndex((c) => c.pkg === entry.id && c.kind !== 'install');
  assert.ok(idx > 0, `entry ${entry.id} has commands: ${dump(plan)}`);
  const prev = plan[idx - 1];
  assert.ok(prev.kind === 'install' && prev.pkg === entry.id, `install of ${entry.id} right before its first command: ${dump(plan)}`);
};

for (const row of specRows('mobile-npm-ci-peer-conflict', 'AC-2')) {
  test(`AC-2.${row.ex}: planCommands files ${row['arquivos do diff']} scope ${row.escopo} → ${row['esperado']}`, () => {
    const registry = loadPackages(REPO).entries;
    const files = spans(row['arquivos do diff']).filter((s) => s.includes('/'));
    const scope = code(row.escopo);
    let root = REPO;
    if (row.ex === 'j') {
      root = mkdtempSync(join(tmpdir(), 'npmci-j-'));
      tmpRoots.push(root);
    }
    const packages = packagesTouched(files, registry);
    const plan = planCommands({ packages, scope, tests: [], files, registry, root });
    const installs = installsOf(plan);
    const cmdOf = spans(row['esperado']).find((s) => s.startsWith('npm --prefix'));
    const mobile = entryByDir(registry, 'mobile');
    const server = entryByDir(registry, 'server');

    switch (row.ex) {
      case 'a': {
        const mine = installsOf(plan, mobile.id);
        assert.equal(mine.length, 1, dump(plan));
        assert.equal(mine[0].cmd, cmdOf, dump(plan));
        directlyBeforeFirst(plan, mobile);
        break;
      }
      case 'b':
        assert.equal(installsOf(plan, mobile.id).length, 1, dump(plan));
        break;
      case 'c': {
        const mine = installsOf(plan, server.id);
        assert.equal(mine.length, 1, dump(plan));
        assert.equal(mine[0].cmd, cmdOf, dump(plan));
        break;
      }
      case 'd': {
        const contracts = entryByDir(registry, 'packages/contracts');
        assert.equal(installs.length, 1, dump(plan));
        assert.equal(installs[0].pkg, contracts.id, dump(plan));
        assert.ok(installs[0].cmd.includes('--prefix packages/contracts'), dump(plan));
        break;
      }
      case 'h':
        assert.equal(installs.length, 2, dump(plan));
        assert.equal(installsOf(plan, server.id).length, 1, dump(plan));
        assert.equal(installsOf(plan, mobile.id).length, 1, dump(plan));
        directlyBeforeFirst(plan, server);
        directlyBeforeFirst(plan, mobile);
        break;
      default:
        // e, f, g, i, j: no install at all
        assert.deepEqual(installs, [], dump(plan));
    }
  });
}

const WANT3 = 'esperado: `mechanicFailed`';
const EXIT3 = 'comando `install`';
const exitOf = (cell) => {
  if (/exit `null`/.test(cell)) return null;
  const m = /exit (\d+)/.exec(cell);
  assert.ok(m, `unparsed exit cell: ${cell}`);
  return Number(m[1]);
};

for (const row of specRows('mobile-npm-ci-peer-conflict', 'AC-3')) {
  test(`AC-3.${row.ex}: install ${row[EXIT3]} → mechanicFailed ${row[WANT3]}`, () => {
    const registry = loadPackages(REPO).entries;
    const plan = planCommands({
      packages: ['mobile'],
      scope: 'specific',
      tests: [],
      files: ['mobile/package-lock.json'],
      registry,
      root: REPO,
    });
    const inst = plan.find((c) => c.kind === 'install');
    assert.ok(inst, `the plan has an install command: ${dump(plan)}`);
    const want = code(row[WANT3]).startsWith('true');
    assert.equal(mechanicFailed({ commands: [{ ...inst, exit: exitOf(row[EXIT3]) }] }), want);
  });
}

// mobile-npm-ci-peer-conflict AC-2/AC-3 — `npm ci --dry-run` (npm 10) still rewrites npm's
// hidden lockfile, `<dir>/node_modules/.package-lock.json`, to the lockfile's ideal tree: a
// stale node_modules then reads as current to `npm ls` and to a later `npm install`. The
// mechanic runs every non-test step through runPlannedCommand, which leaves that file as it
// found it. Fixtures from local tarballs, no network.
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { execFileSync, spawn as spawnChild } from 'node:child_process';
import { runPlannedCommand } from './gate-mechanic.mjs';
import { makeRepo, wf, write, featureDoc } from './test-kit.mjs';
import { childEnv, tmp, legacyItem } from './heavy-kit.mjs';

const npmIn = (...args) => execFileSync('npm', args, { stdio: 'pipe' }).toString();
const QUIET = ['--ignore-scripts', '--no-audit', '--no-fund'];

// dep-1.0.0.tgz and dep-2.0.0.tgz, packed once into a throwaway dir.
let packed;
const tarballs = () => {
  if (packed) return packed;
  packed = mkdtempSync(join(tmpdir(), 'npmci-tgz-'));
  tmpRoots.push(packed);
  for (const v of ['1.0.0', '2.0.0']) {
    const src = join(packed, `src-${v}`);
    mkdirSync(src);
    writeFileSync(join(src, 'package.json'), JSON.stringify({ name: 'dep', version: v }));
    npmIn('pack', src, '--pack-destination', packed);
  }
  return packed;
};

// `dir` with node_modules installed from dep 1.0.0, then package.json and package-lock.json
// moved on to dep 2.0.0 and newer than node_modules: the stale tree a gate meets after a
// lockfile change. Returns the path of its hidden lockfile.
function staleApp(dir) {
  const manifest = (v) => JSON.stringify({ name: 'app', version: '0.0.0', dependencies: { dep: `file:${join(tarballs(), `dep-${v}.tgz`)}` } });
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'package.json'), manifest('1.0.0'));
  npmIn('--prefix', dir, 'install', ...QUIET);
  const aside = mkdtempSync(join(tmpdir(), 'npmci-nm-'));
  tmpRoots.push(aside);
  renameSync(join(dir, 'node_modules'), join(aside, 'node_modules'));
  writeFileSync(join(dir, 'package.json'), manifest('2.0.0'));
  npmIn('--prefix', dir, 'install', '--package-lock-only', ...QUIET);
  renameSync(join(aside, 'node_modules'), join(dir, 'node_modules'));
  const later = new Date(Date.now() + 5000);
  for (const f of ['package.json', 'package-lock.json']) utimesSync(join(dir, f), later, later);
  return join(dir, 'node_modules', '.package-lock.json');
}

const depVersion = (dir) => JSON.parse(readFileSync(join(dir, 'node_modules/dep/package.json'), 'utf8')).version;
const APP = { id: 'app', dir: 'app', kind: 'app', commands: { lint: null, build: null, typecheck: null, test: 'npm --prefix app test' } };
// The install step planCommands plans for `app` when its lockfile is in the diff.
const installStep = (root) => {
  const plan = planCommands({ packages: ['app'], scope: 'specific', tests: [], files: ['app/package-lock.json'], registry: [APP], root });
  const step = plan.find((c) => c.kind === 'install');
  assert.ok(step, dump(plan));
  assert.equal(step.cmd, 'npm --prefix app ci --ignore-scripts --dry-run', dump(plan));
  return step;
};

test('mobile-npm-ci-peer-conflict AC-2: the install step leaves the hidden lockfile of a stale node_modules byte-identical and a later npm install still updates the package', { timeout: 180000 }, () => {
  const root = mkdtempSync(join(tmpdir(), 'npmci-app-'));
  tmpRoots.push(root);
  const hidden = staleApp(join(root, 'app'));
  const bytes = readFileSync(hidden);
  const { mtimeMs } = statSync(hidden);
  const r = runPlannedCommand(root, installStep(root), { registry: [APP] });
  assert.equal(r.exit, 0, r.tail);
  assert.ok(readFileSync(hidden).equals(bytes), 'node_modules/.package-lock.json changed');
  assert.ok(Math.abs(statSync(hidden).mtimeMs - mtimeMs) < 1, 'node_modules/.package-lock.json mtime moved');
  npmIn('--prefix', join(root, 'app'), 'install', ...QUIET);
  assert.equal(depVersion(join(root, 'app')), '2.0.0');
});

test('mobile-npm-ci-peer-conflict AC-2: the install step leaves a node_modules that had no hidden lockfile without one', { timeout: 180000 }, () => {
  const root = mkdtempSync(join(tmpdir(), 'npmci-app-'));
  tmpRoots.push(root);
  const hidden = staleApp(join(root, 'app'));
  rmSync(hidden);
  const r = runPlannedCommand(root, installStep(root), { registry: [APP] });
  assert.equal(r.exit, 0, r.tail);
  assert.equal(existsSync(hidden), false);
});

test('mobile-npm-ci-peer-conflict AC-3: the install step puts the hidden lockfile back also when npm fails, times out or cannot be spawned, and runs the planned command as is', () => {
  const root = mkdtempSync(join(tmpdir(), 'npmci-fake-'));
  tmpRoots.push(root);
  mkdirSync(join(root, 'app/node_modules'), { recursive: true });
  writeFileSync(join(root, 'app/package.json'), JSON.stringify({ name: 'app', version: '0.0.0' }));
  const step = installStep(root);
  const hidden = join(root, 'app/node_modules/.package-lock.json');
  const old = new Date(Date.now() - 86_400_000);
  const timedOut = Object.assign(new Error('spawnSync npm ETIMEDOUT'), { code: 'ETIMEDOUT' });
  const outcomes = {
    'exit 1': () => ({ status: 1, signal: null, stdout: '', stderr: 'npm error code ERESOLVE' }),
    timeout: () => ({ status: null, signal: 'SIGTERM', stdout: '', stderr: '', error: timedOut }),
    throws: () => {
      throw new Error('spawn failed');
    },
  };
  for (const [name, outcome] of Object.entries(outcomes))
    for (const existed of [true, false]) {
      const label = `${name}, hidden lockfile ${existed ? 'present' : 'absent'}`;
      rmSync(hidden, { force: true });
      if (existed) {
        writeFileSync(hidden, '{"antes":true}');
        utimesSync(hidden, old, old);
      }
      const before = existed ? statSync(hidden).mtimeMs : null;
      const calls = [];
      const spawn = (program, args, opts) => {
        calls.push({ args, cwd: opts.cwd });
        writeFileSync(hidden, '{"arvore":"ideal"}');
        return outcome();
      };
      let r;
      try {
        r = runPlannedCommand(root, step, { registry: [APP], spawn });
      } catch (e) {
        r = { threw: e.message };
      }
      if (name === 'throws') assert.deepEqual(r, { threw: 'spawn failed' }, label);
      else assert.equal(mechanicFailed({ commands: [r] }), true, label);
      assert.deepEqual(calls, [{ args: ['--prefix', 'app', 'ci', '--ignore-scripts', '--dry-run'], cwd: root }], label);
      if (existed) {
        assert.equal(readFileSync(hidden, 'utf8'), '{"antes":true}', label);
        assert.ok(Math.abs(statSync(hidden).mtimeMs - before) < 1, label);
      } else assert.equal(existsSync(hidden), false, label);
    }
});

// The mechanic as the CLI: the install step it plans for mobile goes through the same guard
// (a call site that bypassed runPlannedCommand would leave the tests above green).
const mechanicJson = (root, env) =>
  new Promise((resolve) => {
    const child = spawnChild(process.execPath, [join(root, '.claude', 'hooks', 'gate-mechanic.mjs'), '--json', '--scope', 'specific'], {
      cwd: root,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.once('exit', (status) => resolve({ status, out, err }));
  });

test('mobile-npm-ci-peer-conflict AC-2: gate-mechanic runs the mobile install step and leaves mobile/node_modules/.package-lock.json byte-identical', { timeout: 300000 }, async () => {
  const root = makeRepo();
  tmpRoots.push(root);
  const started = wf(root, ['start', 'x', 'fix', 'auto']);
  assert.equal(started.status, 0, started.stderr);
  legacyItem(root);
  write(root, started.json.artifacts.doc, featureDoc({ extra: '**Mutantes de spec:** não\n' }));
  for (const args of [['stage', 'tests'], ['stage', 'implementation', '--no-red-check', 'fixture']]) {
    const r = wf(root, args);
    assert.equal(r.status, 0, r.stderr);
  }
  const hidden = staleApp(join(root, 'mobile'));
  const bytes = readFileSync(hidden);
  const queue = tmp('w-queue-');
  tmpRoots.push(queue);
  const res = await mechanicJson(root, childEnv({ CLAUDE_CODE_SESSION_ID: 's-1', CLAUDE_CODE_CHILD_SESSION: '', HEAVY_SLOT_DIR: queue }));
  let facts;
  assert.doesNotThrow(() => (facts = JSON.parse(res.out)), `${res.out}\n${res.err}`);
  const install = facts.commands.find((c) => c.kind === 'install');
  assert.deepEqual(install && [install.pkg, install.cmd, install.exit], ['mobile', 'npm --prefix mobile ci --ignore-scripts --dry-run', 0], `${JSON.stringify(facts.commands)}\n${res.err}`);
  assert.ok(readFileSync(hidden).equals(bytes), 'mobile/node_modules/.package-lock.json changed');
});

test('mobile-npm-ci-peer-conflict AC-3: a failing install step reaches the FACTS with the worktree root and the home folder scrubbed', { timeout: 300000 }, async () => {
  const root = makeRepo();
  tmpRoots.push(root);
  const started = wf(root, ['start', 'x', 'fix', 'auto']);
  assert.equal(started.status, 0, started.stderr);
  legacyItem(root);
  write(root, started.json.artifacts.doc, featureDoc({ extra: '**Mutantes de spec:** não\n' }));
  for (const args of [['stage', 'tests'], ['stage', 'implementation', '--no-red-check', 'fixture']]) {
    const r = wf(root, args);
    assert.equal(r.status, 0, r.stderr);
  }
  write(root, 'mobile/package.json', JSON.stringify({ name: 'mobile', version: '0.0.0' }));
  write(root, 'mobile/package-lock.json', JSON.stringify({ name: 'mobile', version: '0.0.0', lockfileVersion: 3, packages: {} }));
  // A fake `npm` first on PATH: a failing `ci --dry-run` that ends, as npm does, with
  // the absolute path of the worktree and of the user's debug log under their home.
  const bin = tmp('w-fakenpm-');
  tmpRoots.push(bin);
  writeFileSync(
    join(bin, 'npm'),
    [
      '#!/usr/bin/env node',
      'console.error("npm error code ERESOLVE");',
      'console.error("npm error path " + process.cwd() + "/mobile/package.json");',
      'console.error("npm error A complete log of this run can be found in: /home/someone/.npm/_logs/2026-11-11T00_00_00_000Z-debug-0.log");',
      'process.exit(1);',
      '',
    ].join('\n'),
    { mode: 0o755 },
  );
  const queue = tmp('w-queue-');
  tmpRoots.push(queue);
  const env = childEnv({ CLAUDE_CODE_SESSION_ID: 's-1', CLAUDE_CODE_CHILD_SESSION: '', HEAVY_SLOT_DIR: queue });
  env.PATH = `${bin}:${env.PATH ?? process.env.PATH}`;
  const res = await mechanicJson(root, env);
  let facts;
  assert.doesNotThrow(() => (facts = JSON.parse(res.out)), `${res.out}\n${res.err}`);
  const install = facts.commands.find((c) => c.kind === 'install');
  assert.ok(install, `${JSON.stringify(facts.commands)}\n${res.err}`);
  assert.equal(install.exit, 1, install.tail);
  assert.match(install.tail, /npm error path \.\/mobile\/package\.json/, install.tail);
  assert.match(install.tail, /in: ~\/\.npm\/_logs\/2026-11-11T00_00_00_000Z-debug-0\.log/, install.tail);
  assert.ok(!install.tail.includes(root), install.tail);
  assert.ok(!install.tail.includes('/home/someone'), install.tail);
});
