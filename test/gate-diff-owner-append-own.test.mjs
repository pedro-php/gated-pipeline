// Fix gate-diff-owner-append, run `own` — AC-1 and AC-2.
// AC-1: `protectVersion(root, file, 'append')` copies the `owner` mark of the
// previous protected entry of the file. AC-2: `gate-diff.mjs weakened` accepts
// the blob of the round when it equals the current protected entry of a chain
// that starts at a test-owner edit. The approved example rows are the cases.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/gate-diff-owner-append-own.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { rmSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { makeRepo, write, read } from './test-kit.mjs';
import { snapshotTree } from './gate-diff.mjs';
import { protectVersion, protectedVersions } from './state.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');

const SLUG = 'gate-diff-owner-append';
const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

const STATE = '.claude/state';
const PROTECTED = `${STATE}/protected-tests.json`;
const S1 = 'a1'.repeat(20);
const b64 = (s) => Buffer.from(s).toString('base64');
const blobOf = (text) => spawnSync('git', ['hash-object', '--stdin'], { input: text, encoding: 'utf8' }).stdout.trim();

// ------------------------------------------------------------------- AC-1

const F = 'lib/a.test.mjs';
const DISK = "import { test } from 'node:test';\ntest('a', () => {});\n// appended\n";

const PREVIOUS = {
  a: { via: 'test-owner', sha: S1 },
  b: { via: 'append', owner: S1 },
  c: { via: 'append' },
  d: { via: 'append', owner: 'xyz' },
  e: { via: 'append', owner: 42 },
  f: null,
  g: { via: 'history' },
  h: { via: 'lock' },
  i: { via: 'append', owner: S1 },
  j: { via: 'append', owner: S1 },
  k: { via: 'append', owner: S1 },
};

for (const row of specRows('gate-diff-owner-append', 'AC-1')) {
  test(`${SLUG} AC-1 ${row.ex}: ${row['entrada protegida anterior do arquivo']} + ${row['gravação nova']}`, () => {
    const root = makeRepo({ [F]: DISK });
    temps.push(root);
    const prev = PREVIOUS[row.ex];
    assert.notEqual(prev, undefined, `a builder for row ${row.ex}`);
    let before = null;
    if (prev) {
      before = { file: F, sha: 'f0'.repeat(20), content: b64('old\n'), at: '2026-01-01T00:00:00.000Z', ...prev };
      write(root, PROTECTED, JSON.stringify([before], null, 2));
    }
    if (row.ex === 'k') unlinkSync(join(root, F));

    const via = row.ex === 'j' ? 'test-owner' : 'append';
    const expected = row['esperado: `owner` da entrada nova'];
    const ok = protectVersion(root, F, via);

    if (/^nada gravado/.test(expected)) {
      assert.equal(ok, false);
      assert.deepEqual(JSON.parse(read(root, PROTECTED)), [before], 'the previous entry stays intact');
      return;
    }
    assert.equal(ok, true);
    let entry = protectedVersions(root).get(F);
    assert.equal(entry.via, via);
    if (row.ex === 'i') {
      assert.equal(protectVersion(root, F, 'append'), true, 'writing the same append again');
      const again = protectedVersions(root).get(F);
      const { at: _a, ...rest } = again;
      const { at: _b, ...restFirst } = entry;
      assert.deepEqual(rest, restFirst, 'same entry but for `at`');
      entry = again;
      assert.equal(JSON.parse(read(root, PROTECTED)).filter((e) => e.file === F).length, 1, 'one entry for the file');
    }
    if (/^ausente/.test(expected)) assert.equal(Object.hasOwn(entry, 'owner'), false, JSON.stringify(entry));
    else {
      assert.ok(expected.includes('`S1`'), expected);
      assert.equal(entry.owner, S1);
    }
  });
}

// ------------------------------------------------------------------- AC-2

const X = 'server/src/x.spec.ts';
const Y = 'server/src/y.spec.ts';
const ORIG = (n) => `describe('${n}', () => {\n  it('a', () => {\n    expect(1).toBe(1);\n  });\n  it('b', () => {\n    expect(2).toBe(2);\n  });\n  it('c', () => {\n    expect(3).toBe(3);\n  });\n});\n`;
const ver = (n, v) => `describe('${n}', () => {\n  it('a', () => {\n    expect(1).toBe(1);\n  });\n});\n// ${v}\n`;
const H40 = (c) => c.repeat(40);

// One file of a scenario: the version each step of the chain wrote, the entry
// the protected list holds at the end, and the content in the compared tree.
// `entry` receives the blobs of the versions.
function chain(path, name, { tree, entry }) {
  const v = (k) => ver(name, k);
  const blobs = Object.fromEntries(['v1', 'v2', 'v3', 'v4'].map((k) => [k, blobOf(v(k))]));
  const { via, sha, owner, rawOwner } = entry(blobs);
  const e = { file: path, sha: blobs[sha], content: b64(v(sha)), at: '2026-01-01T00:00:00.000Z', via };
  if (rawOwner !== undefined) e.owner = rawOwner;
  else if (owner) e.owner = blobs[owner];
  return { path, orig: ORIG(name), tree: tree === null ? null : v(tree), entry: e };
}

const own = (o) => ({ via: 'append', sha: 'v2', ...o });
const ROWS = {
  a: () => [chain(X, 'x', { tree: 'v2', entry: () => own({ owner: 'v1' }) })],
  b: () => [chain(X, 'x', { tree: 'v3', entry: () => own({ sha: 'v3', owner: 'v1' }) })],
  c: () => [chain(X, 'x', { tree: 'v3', entry: () => ({ via: 'test-owner', sha: 'v3' }) })],
  d: () => [chain(X, 'x', { tree: 'v4', entry: () => own({ sha: 'v4', owner: 'v3' }) })],
  e: () => [chain(X, 'x', { tree: 'v1', entry: () => ({ via: 'test-owner', sha: 'v1' }) })],
  f: () => [chain(X, 'x', { tree: 'v1', entry: () => own({ owner: 'v1' }) })],
  g: () => [chain(X, 'x', { tree: 'v3', entry: () => own({ owner: 'v1' }) })],
  h: () => [chain(X, 'x', { tree: 'v2', entry: () => own({}) })],
  i: () => [chain(X, 'x', { tree: 'v2', entry: () => own({}) })],
  j: () => [chain(X, 'x', { tree: 'v2', entry: () => own({}) })],
  k: () => [chain(X, 'x', { tree: 'v2', entry: () => own({ rawOwner: 'xyz' }) })],
  l: () => [chain(X, 'x', { tree: 'v3', entry: () => own({ sha: 'v3' }) })],
  m: () => [
    chain(X, 'x', { tree: 'v2', entry: () => own({ owner: 'v1' }) }),
    chain(Y, 'y', { tree: 'v2', entry: () => own({}) }),
  ],
  n: () => [chain(X, 'x', { tree: 'v2', entry: () => own({ owner: 'v1' }) })],
  o: () => [chain(X, 'x', { tree: 'v2', entry: () => ({ via: 'test-owner', sha: 'v3' }) })],
  p: () => [chain(X, 'x', { tree: 'v2', entry: () => ({ via: 'history', sha: 'v2' }) })],
  q: () => [chain(X, 'x', { tree: 'v2', entry: () => own({ rawOwner: H40('c') }) })],
  r: () => [chain(X, 'x', { tree: 'v2', entry: (b) => own({ rawOwner: b.v1.toUpperCase() }) })],
  s: () => [chain(X, 'x', { tree: 'v2', entry: () => own({ rawOwner: H40('d') + H40('d').slice(0, 24) }) })],
  t: () => [chain(X, 'x', { tree: null, entry: () => own({ owner: 'v1' }) })],
};

function weakened(files, { legacy = false } = {}) {
  const root = makeRepo(Object.fromEntries(files.map((f) => [f.path, f.orig])));
  temps.push(root);
  const state = {
    item: 'x',
    slug: 'x',
    type: 'fix',
    ...(legacy ? {} : { flow: 2 }),
    stage: 'implementation',
    session: 's-1',
    created: '2026-10-05',
    artifacts: { tests: [] },
    testLock: { files: files.map((f) => f.path), snapshot: snapshotTree(root) },
  };
  for (const f of files) {
    if (f.tree === null) unlinkSync(join(root, f.path));
    else write(root, f.path, f.tree);
  }
  state.stage = 'validation';
  state.gate = { round: 1, snapshots: [snapshotTree(root)] };
  write(root, `${STATE}/current.json`, JSON.stringify(state, null, 2) + '\n');
  write(root, PROTECTED, JSON.stringify(files.map((f) => f.entry), null, 2));
  write(
    root,
    `${STATE}/unlock-history.jsonl`,
    files.map((f) => JSON.stringify({ file: f.path, at: '2026-01-01T00:00:00.000Z', session: 's-1', via: 'test-owner', reason: 'the spec changed' })).join('\n') + '\n',
  );
  const env = { ...process.env, CLAUDE_CODE_SESSION_ID: 's-1', CLAUDE_CODE_CHILD_SESSION: '' };
  delete env.NODE_TEST_CONTEXT;
  const r = spawnSync('node', [join(root, '.claude', 'hooks', 'gate-diff.mjs'), 'weakened'], { cwd: root, encoding: 'utf8', env });
  let out = null;
  try {
    out = JSON.parse(r.stdout);
  } catch {
    assert.fail(`gate-diff printed no JSON (exit ${r.status}): ${r.stderr}`);
  }
  return out;
}

const verdictOf = (out, path) => {
  const j = out.justified.filter((h) => h.path === path);
  const u = out.unjustified.filter((h) => h.path === path);
  assert.ok(j.length + u.length > 0, `the weakened file ${path} shows up as a hit`);
  if (u.length === 0) return 'justificado';
  assert.equal(j.length, 0, `the verdict is per file: ${path}`);
  return 'adulterado';
};

for (const row of specRows('gate-diff-owner-append', 'AC-2')) {
  test(`${SLUG} AC-2 ${row.ex}: ${row['sequência gravada']} → ${row['esperado']}`, () => {
    const build = ROWS[row.ex];
    assert.ok(build, `a builder for row ${row.ex}`);
    const files = build();
    const out = weakened(files, { legacy: row.ex === 'n' });
    const parts = row['esperado'].split(';').map((p) => p.trim());
    files.forEach((f, i) => {
      const label = f.path === X ? 'X' : 'Y';
      const text = parts.length > 1 ? parts.find((p) => p.startsWith(`${label} `)) : parts[0];
      assert.ok(text, `an expectation for ${label}`);
      const want = /adulterado/.test(text) ? 'adulterado' : 'justificado';
      assert.equal(verdictOf(out, f.path), want, `${label} (${i}): ${text}`);
      if (want === 'justificado') {
        for (const h of out.justified.filter((x) => x.path === f.path)) assert.match(h.justification, /^destravado: /);
      }
    });
  });
}
