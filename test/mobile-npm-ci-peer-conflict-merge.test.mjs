// Fix mobile-npm-ci-peer-conflict AC-4, replaced by merge-approved-checks-first AC-2/AC-3 —
// mergeApproved plans the checks BEFORE the commit as the union of the development registry
// and the registry of the MERGED tree (mergedRegistry, read in a separate node process); a
// merged registry that does not load is the plan line `did not run: merge registry — <error>`
// and refuses (exit 1) with development not moved.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/mobile-npm-ci-peer-conflict-merge.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { makeRepo, git, write, commitAll } from './test-kit.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');

const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

const PKG = '.claude/hooks/packages.mjs';
const SERVER_POST = ['npm --prefix server run typecheck'];
const REGISTRY_LINE = 'did not run: merge registry — merge registry invalid';

function approve(root, sha) {
  write(root, '.claude/state/approvals/fix__b.json', JSON.stringify({ branch: 'fix/b', sha, override: null, decision: 'MERGE', at: new Date().toISOString() }));
}

// The registry lives in gated.config.json (the repository's, else the default
// one the engine falls back to): a branch changes it by committing its own.
const CONFIG = 'gated.config.json';
function editConfig(root, change) {
  const own = join(root, CONFIG);
  const from = existsSync(own) ? own : process.env.GATED_DEFAULT_CONFIG;
  assert.ok(from && existsSync(from), 'a gated.config.json for the fixture (GATED_DEFAULT_CONFIG)');
  const config = JSON.parse(readFileSync(from, 'utf8'));
  change(config);
  writeFileSync(own, JSON.stringify(config, null, 2) + '\n');
}
const entryOf = (config, id) => {
  const e = config.packages.find((p) => p.id === id);
  assert.ok(e, `${id} in the registry`);
  return e;
};

// A registry entry for the app `newapp`, mirrored from the real `landing` one, first in the registry.
const addNewApp = (root, postMerge) =>
  editConfig(root, (config) => {
    const landing = entryOf(config, 'landing');
    config.packages.unshift({
      ...landing,
      id: 'newapp',
      commands: { lint: 'npm --prefix newapp run lint', build: 'npm --prefix newapp run build', typecheck: null, test: 'npm --prefix newapp test' },
      runner: 'vitest',
      testFile: { regex: '\\.test\\.tsx?$' },
      riskAxes: [],
      postMerge,
      prepareMerge: [],
      readsKnowledge: false,
      emitsEvents: false,
      permsByContent: false,
      tenancySource: null,
      repositoriesOnly: false,
      searchDirs: ['src'],
      searchHtml: false,
      sourceDirs: ['src'],
      visualProof: false,
      worktreeLocal: null,
      foldsTests: true,
      companionTests: [],
    });
  });

// Builds the fixture: base on development, `change(root)` on fix/b, the fixture's own
// merge-approved loaded before the merge. `serverPre` is the pre-merge plan of server by the
// development registry (AC-2: ci --ignore-scripts, then prepareMerge, then postMerge).
async function scenario({ nodeModules = ['server'], change }) {
  const root = makeRepo({ 'server/src/x.ts': 'a\n' }, { branch: 'fix/b' });
  temps.push(root);
  for (const d of nodeModules) write(root, `${d}/node_modules/.keep`, '');
  const mod = await import(join(root, '.claude/hooks/merge-approved.mjs'));
  const { loadPackages } = await import(join(root, PKG));
  const server = loadPackages(root).entries.find((e) => e.id === 'server');
  const serverPre = ['npm --prefix server ci --ignore-scripts', ...server.prepareMerge, ...server.postMerge];
  change(root);
  commitAll(root, 'branch');
  const sha = git(root, ['rev-parse', 'refs/heads/fix/b']);
  git(root, ['checkout', '-q', 'development']);
  approve(root, sha);
  return { root, mod, serverPre, devBefore: git(root, ['rev-parse', 'refs/heads/development']) };
}

const run = (root, mod, runCheck) => {
  const res = mod.mergeApproved({ root, branch: 'fix/b', decision: 'MERGE', runCheck });
  assert.equal(res.ok, true, res.reason);
  return res;
};
const recorder = () => {
  const ran = [];
  return { ran, runCheck: (cmd) => (ran.push(cmd), { status: 0, tail: '' }) };
};
const touchServer = (root) => write(root, 'server/src/x.ts', 'b\n');
const row = (ex) => specRows('mobile-npm-ci-peer-conflict', 'AC-4').find((r) => r.ex === ex);
const pre = (res) => res.checks.filter((c) => c.phase !== 'post').map((c) => c.cmd);

// A merged registry that does not load (missing, broken, or entries of another shape) is the
// plan line `did not run: merge registry — merge registry invalid` (AC-2.g, AC-3): the
// merge is refused with exit 1, development does not move, the rest of the plan comes from
// the development registry and runs — nothing throws.
function refused(fx, res) {
  assert.equal(res.ok, false, JSON.stringify(res));
  assert.equal(fx.mod.mergeExitCode(res), 1);
  assert.equal(git(fx.root, ['rev-parse', 'refs/heads/development']), fx.devBefore, 'development must not move');
  assert.equal(git(fx.root, ['branch', '--show-current']), 'development');
  const reason = String(res.reason ?? '');
  assert.ok(reason.includes(REGISTRY_LINE), reason);
  assert.ok(!reason.includes('post-merge registry'), reason);
}

test(`mobile-npm-ci-peer-conflict AC-4.${row('a').ex} (merge-approved-checks-first AC-2): a new app of the merged registry is planned pre-merge — ci --ignore-scripts, then its postMerge`, async () => {
  const { root, mod } = await scenario({
    nodeModules: [],
    change: (r) => {
      write(r, 'newapp/package.json', '{"name":"newapp","private":true}');
      addNewApp(r, ['npm --prefix newapp run build']);
    },
  });
  const { ran, runCheck } = recorder();
  const res = run(root, mod, runCheck);
  assert.deepEqual(pre(res), ['npm --prefix newapp ci --ignore-scripts', 'npm --prefix newapp run build']);
  assert.deepEqual(ran, ['npm --prefix newapp ci --ignore-scripts', 'npm --prefix newapp run build']);
});

test(`mobile-npm-ci-peer-conflict AC-4.${row('b').ex} (merge-approved-checks-first AC-2.a): a server change plans server ci, prepareMerge, then typecheck`, async () => {
  const fx = await scenario({ change: touchServer });
  const { ran, runCheck } = recorder();
  const res = run(fx.root, fx.mod, runCheck);
  assert.deepEqual(pre(res), fx.serverPre);
  assert.ok(fx.serverPre.includes('npm --prefix server run typecheck'), JSON.stringify(fx.serverPre));
  assert.deepEqual(ran, fx.serverPre);
  assert.equal(res.checksOk, true);
  assert.equal(fx.mod.mergeExitCode(res), 0);
});

test(`mobile-npm-ci-peer-conflict AC-4.${row('c').ex} (merge-approved-checks-first AC-2.g): a branch that deletes packages.mjs is refused with \`${REGISTRY_LINE}\`; the development registry still plans server`, async () => {
  const fx = await scenario({
    change: (r) => {
      git(r, ['rm', '-q', PKG]);
      touchServer(r);
    },
  });
  const { ran, runCheck } = recorder();
  const res = fx.mod.mergeApproved({ root: fx.root, branch: 'fix/b', decision: 'MERGE', runCheck });
  refused(fx, res);
  assert.deepEqual(ran, fx.serverPre);
});

test(`mobile-npm-ci-peer-conflict AC-4.${row('d').ex} (merge-approved-checks-first AC-2.g): a packages.mjs that does not parse is refused the same way, without excerpting the code`, async () => {
  const fx = await scenario({
    change: (r) => {
      write(r, PKG, 'const BRANCH_SECRET_CODE = ;\nexport const x = 1;\n');
      touchServer(r);
    },
  });
  const { ran, runCheck } = recorder();
  const res = fx.mod.mergeApproved({ root: fx.root, branch: 'fix/b', decision: 'MERGE', runCheck });
  refused(fx, res);
  assert.deepEqual(ran, fx.serverPre);
  assert.ok(!JSON.stringify(res).includes('BRANCH_SECRET_CODE'), 'reason must not excerpt the code');
});

test(`mobile-npm-ci-peer-conflict AC-4.${row('e').ex} (merge-approved-checks-first AC-2.d/e): a merged registry that swaps typecheck for build plans the union, development first`, async () => {
  const fx = await scenario({
    change: (r) => {
      editConfig(r, (config) => {
        const server = entryOf(config, 'server');
        assert.deepEqual(server.postMerge, SERVER_POST);
        server.postMerge = ['npm --prefix server run build'];
      });
      touchServer(r);
    },
  });
  const res = run(fx.root, fx.mod, recorder().runCheck);
  assert.deepEqual(pre(res), [...fx.serverPre, 'npm --prefix server run build']);
});

test(`mobile-npm-ci-peer-conflict AC-4.${row('f').ex} (merge-approved-checks-first AC-3.c): a merged-registry command that commandProgram refuses runs nothing and refuses the merge`, async () => {
  const fx = await scenario({
    nodeModules: ['server', 'newapp'],
    change: (r) => {
      write(r, 'newapp/package.json', '{"name":"newapp","private":true}');
      addNewApp(r, ['curl http://example.invalid']);
    },
  });
  const calls = [];
  const spawnSpy = (program, args) => (calls.push([program, ...args]), { status: 0, stdout: '', stderr: '' });
  const res = fx.mod.mergeApproved({ root: fx.root, branch: 'fix/b', decision: 'MERGE', runCheck: fx.mod.defaultRunCheck(fx.root, spawnSpy) });
  const c = res.checks.find((x) => x.cmd === 'curl http://example.invalid');
  assert.ok(c, JSON.stringify(res.checks));
  assert.notEqual(c.status, 0);
  assert.ok(!JSON.stringify(calls).includes('curl'), JSON.stringify(calls));
  // A refusal is reported by ok/exit/reason (AC-3); checksOk is only set on a merge that happened.
  assert.notEqual(res.checksOk, true);
  assert.equal(res.ok, false, JSON.stringify(res));
  assert.equal(fx.mod.mergeExitCode(res), 1);
  assert.equal(git(fx.root, ['rev-parse', 'refs/heads/development']), fx.devBefore, 'development must not move');
  assert.ok(String(res.reason).includes('did not run: curl http://example.invalid — command refused'), res.reason);
});

test('mobile-npm-ci-peer-conflict AC-4: mergedRegistry returns { entries } for a loadable file and { error } for a missing one', () => {
  const good = makeRepo({ 'server/src/x.ts': 'a\n' }, { branch: null });
  const bare = makeRepo({ 'server/src/x.ts': 'a\n' }, { branch: null });
  temps.push(good, bare);
  rmSync(join(bare, PKG));
  return Promise.all([import(join(good, '.claude/hooks/merge-approved.mjs'))]).then(([mod]) => {
    const ok = mod.mergedRegistry(good);
    assert.ok(Array.isArray(ok.entries));
    assert.ok(ok.entries.some((e) => e.id === 'server'));
    assert.equal(ok.error, undefined);
    const bad = mod.mergedRegistry(bare);
    assert.ok(typeof bad.error === 'string' && bad.error.length > 0);
    assert.equal(bad.entries, undefined);
  });
});

test('mobile-npm-ci-peer-conflict AC-4 (merge-approved-checks-first AC-2.g): a merged entry without postMerge is refused with the registry line; the development registry plans server', async () => {
  const fx = await scenario({
    change: (r) => {
      editConfig(r, (config) => {
        const server = entryOf(config, 'server');
        assert.deepEqual(server.postMerge, SERVER_POST);
        delete server.postMerge;
      });
      touchServer(r);
    },
  });
  const { ran, runCheck } = recorder();
  const res = fx.mod.mergeApproved({ root: fx.root, branch: 'fix/b', decision: 'MERGE', runCheck });
  refused(fx, res);
  assert.deepEqual(ran, fx.serverPre);
});

test('mobile-npm-ci-peer-conflict AC-4 (merge-approved-checks-first AC-2.g): a merged entry whose consumers is not an array is refused with the registry line; the development registry plans the rest', async () => {
  const CONSUMERS = 'p.consumers = entries.filter((e) => reach.has(e.id)).map((e) => e.id);';
  const fx = await scenario({
    change: (r) => {
      const t = readFileSync(join(r, PKG), 'utf8');
      assert.ok(t.includes(CONSUMERS));
      // A Set serializes to `{}`: not a list once it crosses the process boundary.
      writeFileSync(join(r, PKG), t.replace(CONSUMERS, CONSUMERS.replace('= entries', '= new Set(entries').replace(';', ');')));
      write(r, 'packages/lib/package.json', '{"name":"@acme/lib","private":true}');
      write(r, 'packages/lib/src/a.ts', 'export const a = 1;\n');
      touchServer(r);
    },
  });
  const { ran, runCheck } = recorder();
  const res = fx.mod.mergeApproved({ root: fx.root, branch: 'fix/b', decision: 'MERGE', runCheck });
  refused(fx, res);
  // packages/lib exists only in the (invalid) merged registry: the development one plans server.
  assert.deepEqual(ran, fx.serverPre);
});

test('mobile-npm-ci-peer-conflict AC-4 (merge-approved-checks-first AC-2): mergedRegistry returns { error } with a fixed reason for every entry of another shape, { entries } with prepareMerge projected for a well-formed one', async () => {
  const { mergedRegistry } = await import('./merge-approved.mjs');
  const good = { id: 'server', dir: 'server', kind: 'app', consumers: [], postMerge: ['npm --prefix server run typecheck'] };
  const stub = (entries) => {
    const root = makeRepo({}, { branch: null });
    temps.push(root);
    write(root, PKG, `export const loadPackages = () => (${JSON.stringify({ entries })});\n`);
    return root;
  };
  const lib = { id: 'packages/lib', dir: 'packages/lib', kind: 'package', consumers: ['server'], postMerge: [] };
  assert.deepEqual(mergedRegistry(stub([lib, good])), { entries: [{ ...lib, prepareMerge: [] }, { ...good, prepareMerge: [] }] });
  const drop = (key) => Object.fromEntries(Object.entries(good).filter(([k]) => k !== key));
  const bad = {
    'id empty': { ...good, id: '' },
    'id not a string': { ...good, id: 7 },
    'dir missing': drop('dir'),
    'dir empty': { ...good, dir: '' },
    'consumers missing': drop('consumers'),
    'consumers a string': { ...good, consumers: 'SECRET_CONSUMER' },
    'consumers with a number': { ...good, consumers: [1] },
    'postMerge missing': drop('postMerge'),
    'postMerge a string': { ...good, postMerge: 'npm --prefix SECRET_POST run build' },
    'postMerge with null': { ...good, postMerge: ['npm --prefix server run typecheck', null] },
    'prepareMerge a string': { ...good, prepareMerge: 'npm --prefix SECRET_PREP exec -- gen' },
  };
  for (const [name, entry] of Object.entries(bad)) {
    const res = mergedRegistry(stub([good, entry]));
    assert.equal(res.entries, undefined, name);
    assert.equal(typeof res.error, 'string', name);
    assert.ok(res.error.length > 0, name);
    assert.ok(!res.error.includes('SECRET'), `${name}: ${res.error}`);
  }
});
