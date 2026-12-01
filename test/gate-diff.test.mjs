// Fix: gate-rodadas-convergencia — gate-diff gives rounds ≥2 the fix diff (what
// the previous round's fixes changed) and flags tests weakened between rounds.
// Run: node --test .claude/hooks/gate-diff.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, copyFileSync, writeFileSync, readFileSync, rmSync, utimesSync, statSync } from 'node:fs';
import { HOOK_MODULES, walkToValidation, openRound, hook } from './test-kit.mjs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HOOKS = dirname(fileURLToPath(import.meta.url));

function git(root, ...args) {
  const r = spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], {
    cwd: root,
    encoding: 'utf8',
  });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout;
}

function put(root, rel, text) {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
}

function makeRepo(files) {
  const root = mkdtempSync(join(tmpdir(), 'wt-gdiff-'));
  mkdirSync(join(root, '.claude', 'hooks'), { recursive: true });
  // pipeline-pl-1-33: wf imports its sibling check modules, so copy them all.
  for (const f of HOOK_MODULES) {
    copyFileSync(join(HOOKS, f), join(root, '.claude', 'hooks', f));
  }
  put(root, '.gitignore', '.claude/state/\n');
  for (const [rel, text] of Object.entries(files)) put(root, rel, text);
  // gate-convergencia-v2: the round-0 premutate diffs from the fork point with
  // `development`, so the fixture has one, like a real worktree.
  git(root, 'init', '-q', '-b', 'development');
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'base');
  git(root, 'checkout', '-qb', 'fix/x');
  return root;
}

// gate-convergencia-v2 AC-4: every round opens on a premutate of its tree
// (a fix without a guarding test is a NoTest survivor, waived with --survivors).
const nextRound = (root) => openRound((args) => run(root, 'wf.mjs', args));

function run(root, script, args) {
  const r = spawnSync('node', [join(root, '.claude', 'hooks', script), ...args], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, CLAUDE_CODE_SESSION_ID: 's-1', CLAUDE_CODE_CHILD_SESSION: '' },
  });
  let json = null;
  try {
    json = JSON.parse(r.stdout);
  } catch {
    /* non-JSON output */
  }
  return { json, status: r.status, stdout: r.stdout, stderr: r.stderr };
}

function toValidation(root) {
  const doc = run(root, 'wf.mjs', ['start', 'x', 'fix', 'auto']).json.artifacts.doc;
  // pipeline-pl-1-33: a complete spec, approved, with the red check waived.
  walkToValidation(root, (args) => run(root, 'wf.mjs', args), doc);
  return doc;
}

const lib = () => import(join(HOOKS, 'gate-diff.mjs'));
const ten = Array.from({ length: 10 }, (_, i) => `line ${i + 1}`).join('\n') + '\n';

test('gate-rodadas AC-6: diffLines gives per-file status, class and new-line ranges', async () => {
  const { snapshotTree, diffLines } = await lib();
  const root = makeRepo({
    'server/src/x.ts': ten,
    'server/src/cut.ts': ten,
    'docs/y.md': 'doc\n',
  });
  const from = snapshotTree(root);
  const lines = ten.split('\n');
  lines[2] = 'line 3 changed';
  put(root, 'server/src/x.ts', lines.join('\n') + 'line 11\nline 12\n');
  put(root, 'server/src/cut.ts', ten.replace('line 5\n', ''));
  put(root, 'server/src/new.ts', 'a\nb\nc\n');
  rmSync(join(root, 'docs/y.md'));
  const to = snapshotTree(root);

  const byPath = Object.fromEntries(diffLines(root, from, to).map((f) => [f.path, f]));
  assert.deepEqual(byPath['server/src/x.ts'], {
    path: 'server/src/x.ts',
    class: 'src',
    status: 'modified',
    ranges: [
      [3, 3],
      [11, 12],
    ],
  });
  assert.deepEqual(byPath['server/src/new.ts'].ranges, [[1, 3]]);
  assert.equal(byPath['server/src/new.ts'].status, 'added');
  assert.equal(byPath['server/src/cut.ts'].status, 'modified');
  assert.deepEqual(byPath['server/src/cut.ts'].ranges, [], 'a pure deletion adds no new lines');
  assert.deepEqual(byPath['docs/y.md'], { path: 'docs/y.md', class: 'docs', status: 'deleted', ranges: [] });
  assert.equal(Object.keys(byPath).length, 4);
  rmSync(root, { recursive: true, force: true });
});

test('gate-rodadas AC-6: `lines` is empty on round 1 and the fix diff on round 2', async () => {
  const { diffLines } = await lib();
  const root = makeRepo({ 'server/src/x.ts': ten });
  toValidation(root);
  const r1 = nextRound(root).json;
  const one = run(root, 'gate-diff.mjs', ['lines']);
  assert.equal(one.status, 0);
  assert.deepEqual(one.json.files, []);
  assert.equal(one.json.round, 1);
  assert.ok(one.json.note);

  put(root, 'server/src/x.ts', ten + 'line 11\n');
  const r2 = nextRound(root).json;
  const two = run(root, 'gate-diff.mjs', ['lines']);
  assert.equal(two.status, 0);
  assert.equal(two.json.from, r1.snapshot);
  assert.equal(two.json.to, r2.snapshot);
  assert.deepEqual(two.json.files, diffLines(root, r1.snapshot, r2.snapshot));
  assert.deepEqual(two.json.files[0].ranges, [[11, 11]]);
  rmSync(root, { recursive: true, force: true });
});

const SPEC = `describe('x', () => {
  it('adds', () => {
    expect(add(1, 2)).toBe(3);
  });
  it('subs', () => {
    expect(sub(2, 1)).toBe(1);
  });
});
`;
const MOVED = `it('both', () => {
  expect(a).toBe(1);
  expect(b).toBe(2);
});
`;

function weakenScenario() {
  const root = makeRepo({
    'server/src/x.spec.ts': SPEC,
    'server/src/moved.spec.ts': MOVED,
    'server/src/x.ts': '// expect(foo) in a comment\nexport const x = 1;\n',
    'frontend/src/y.test.tsx': "it('y', () => { expect(1).toBe(1); });\n",
  });
  return root;
}

function weaken(root) {
  // Loosen one assertion, drop a whole test case, add a skipped one.
  put(
    root,
    'server/src/x.spec.ts',
    `describe('x', () => {
  it('adds', () => {
    expect(add(1, 2)).toBeTruthy();
  });
  it.skip('mul', () => {
    expect(mul(2, 2)).toBe(4);
  });
});
`
  );
  // Same assertions, swapped order, plus a brand-new test: none of it weakens.
  put(
    root,
    'server/src/moved.spec.ts',
    `it('both', () => {
  expect(b).toBe(2);
  expect(a).toBe(1);
});
it('extra', () => {
  expect(c).toBe(3);
});
`
  );
  // Not a test file: the removed "expect(" text is irrelevant.
  put(root, 'server/src/x.ts', 'export const x = 1;\n');
  rmSync(join(root, 'frontend/src/y.test.tsx'));
}

test('gate-rodadas AC-7: weakenedHits flags removed/loosened assertions, removed tests, skips, deleted files', async () => {
  const { snapshotTree, weakenedHits } = await lib();
  const root = weakenScenario();
  const from = snapshotTree(root);
  weaken(root);
  const to = snapshotTree(root);

  const hits = weakenedHits(root, from, to);
  const kinds = (p) => hits.filter((h) => h.path === p).map((h) => h.kind).sort();
  assert.deepEqual(kinds('server/src/x.spec.ts'), [
    'assertion-removed', // toBe(3) → toBeTruthy()
    'assertion-removed', // sub(2, 1) assertion gone with its test
    'skip-added',
    'test-removed',
  ]);
  assert.deepEqual(kinds('frontend/src/y.test.tsx'), ['file-deleted']);
  assert.deepEqual(kinds('server/src/moved.spec.ts'), [], 'moves and pure additions are not weakening');
  assert.deepEqual(kinds('server/src/x.ts'), [], 'non-test files are ignored');
  for (const h of hits) assert.ok(typeof h.text === 'string');
  rmSync(root, { recursive: true, force: true });
});

test('gate-rodadas AC-7: each skip/focus spelling is caught', async () => {
  const { snapshotTree, weakenedHits } = await lib();
  const spellings = [
    "it.only('a', () => {});",
    "test.todo('a');",
    "describe.skip('a', () => {});",
    "xit('a', () => {});",
    "xdescribe('a', () => {});",
    "fit('a', () => {});",
    "fdescribe('a', () => {});",
  ];
  for (const line of spellings) {
    const root = makeRepo({ 'socket/src/z.spec.ts': "it('z', () => {});\n" });
    const from = snapshotTree(root);
    put(root, 'socket/src/z.spec.ts', `it('z', () => {});\n${line}\n`);
    const kinds = weakenedHits(root, from, snapshotTree(root)).map((h) => h.kind);
    assert.deepEqual(kinds, ['skip-added'], line);
    rmSync(root, { recursive: true, force: true });
  }
});

// Gate round 1 (conformance + adversarial): prettier wraps assertions, so the
// line a fix loosens often carries no `expect(` of its own.
const WRAPPED = `it('count', async () => {
  expect(
    await svc.count(),
  ).toEqual({
    count: 3,
    name: 'x',
  });
  expect(spy)
    .toHaveBeenCalledWith('x', 42);
});
describe('perm guard', () => {
  it('p', () => {});
});
`;

test('gate-rodadas AC-7: loosening a line inside a wrapped assertion is caught', async () => {
  const { snapshotTree, weakenedHits } = await lib();
  const cases = [
    ['  ).toEqual({', '  ).toBeDefined();\n  ({'],
    ['    count: 3,', '    count: expect.any(Number),'],
    ["    .toHaveBeenCalledWith('x', 42);", '    .toHaveBeenCalled();'],
  ];
  for (const [from, to] of cases) {
    const root = makeRepo({ 'server/src/w.spec.ts': WRAPPED });
    const snap = snapshotTree(root);
    put(root, 'server/src/w.spec.ts', WRAPPED.replace(from, to));
    const kinds = weakenedHits(root, snap, snapshotTree(root)).map((h) => h.kind);
    assert.ok(kinds.includes('assertion-removed'), `${from.trim()} → ${to.trim()}: ${kinds}`);
    rmSync(root, { recursive: true, force: true });
  }
});

test('gate-rodadas AC-7: skipIf / runIf and test-config exclusions are caught', async () => {
  const { snapshotTree, weakenedHits } = await lib();
  for (const [from, to] of [
    ["describe('perm guard', () => {", "describe.skipIf(true)('perm guard', () => {"],
    ["  it('p', () => {});", "  it.runIf(false)('p', () => {});"],
  ]) {
    const root = makeRepo({ 'server/src/w.spec.ts': WRAPPED });
    const snap = snapshotTree(root);
    put(root, 'server/src/w.spec.ts', WRAPPED.replace(from, to));
    // `it(` → `it.runIf(` also removes a plain declaration (test-removed);
    // what must never be missing is the skip itself.
    const kinds = weakenedHits(root, snap, snapshotTree(root)).map((h) => h.kind);
    assert.ok(kinds.includes('skip-added'), `${to}: ${kinds}`);
    rmSync(root, { recursive: true, force: true });
  }
  // Excluding a test through config never touches the test file itself.
  const pkg = '{\n  "jest": {\n    "rootDir": "src"\n  }\n}\n';
  const root = makeRepo({
    'server/package.json': pkg,
    'frontend/vite.config.ts': 'export default { test: {} };\n',
    'socket/stryker.config.mjs': 'export default {};\n',
  });
  const snap = snapshotTree(root);
  put(root, 'server/package.json', pkg.replace('"rootDir": "src"', '"rootDir": "src",\n    "testPathIgnorePatterns": ["a.spec.ts"]'));
  put(root, 'frontend/vite.config.ts', "export default { test: { exclude: ['**/b.test.tsx'] } };\n");
  put(root, 'socket/stryker.config.mjs', 'export default { mutate: [] };\n');
  const hits = weakenedHits(root, snap, snapshotTree(root));
  assert.deepEqual(
    hits.map((h) => `${h.path}:${h.kind}`).sort(),
    ['frontend/vite.config.ts:config-changed', 'server/package.json:config-changed', 'socket/stryker.config.mjs:config-changed']
  );
  rmSync(root, { recursive: true, force: true });
});

// Gate round 2 (dogfood on this item's own fix diff): test DATA and comments
// that mention a skip or an assertion flagged honest work.
test('gate-rodadas AC-7: skip/assert text inside strings or comments is not a test change', async () => {
  const { snapshotTree, weakenedHits } = await lib();
  const root = makeRepo({
    'server/src/s.spec.ts': "it('z', () => {\n  const s = 'expect(a).toBe(1)';\n  run(s);\n});\n",
  });
  const snap = snapshotTree(root);
  put(
    root,
    'server/src/s.spec.ts',
    "it('z', () => {\n  const cases = [\"it.skip('a')\", 'describe.skipIf(true)'];\n  // it.only( is how you focus one\n  run(cases); /* xit( */\n});\n"
  );
  assert.deepEqual(weakenedHits(root, snap, snapshotTree(root)), []);
  rmSync(root, { recursive: true, force: true });
});

// --- fix gate-adiados -------------------------------------------------------

test('gate-adiados AC-2: multi-line template fixtures, regex literals and block comments are not test code', async () => {
  const { snapshotTree, weakenedHits } = await lib();
  const cases = [
    [
      'template fixture added',
      "it('x', () => {});\n",
      "it('x', () => {});\nconst SRC = `\nit.skip('a', () => {});\nexpect(1).toBe(1);\n`;\n",
    ],
    [
      'rename after a regex assertion',
      "it('css', () => {\n  expect(outside).not.toMatch(/\\.a\\s*\\{/);\n  const a = rule(outside, '.x');\n  run(a);\n});\n",
      "it('css', () => {\n  expect(outside).not.toMatch(/\\.a\\s*\\{/);\n  const b = rule(outside, '.x');\n  run(b);\n});\n",
    ],
    [
      'multi-line block comment removed',
      "it('x', () => {\n  /*\n  expect(a).toBe(1);\n  */\n  run();\n});\n",
      "it('x', () => {\n  run();\n});\n",
    ],
  ];
  for (const [name, before, after] of cases) {
    const root = makeRepo({ 'server/src/t.spec.ts': before });
    const snap = snapshotTree(root);
    put(root, 'server/src/t.spec.ts', after);
    assert.deepEqual(weakenedHits(root, snap, snapshotTree(root)), [], name);
    rmSync(root, { recursive: true, force: true });
  }
});

// Gate round 1 (conformance + adversarial, reproduced): in *.test.tsx the `/`
// of a JSX closing tag (`</b>`, `/>`) opened a "regex" that swallowed the rest
// of the line — or a template literal's backtick, hiding every later line.
test('gate-adiados AC-2: JSX closing tags are not regex literals', async () => {
  const { snapshotTree, weakenedHits } = await lib();
  // Honest edit after a JSX assertion: nothing to flag.
  const badge = "it('badge', () => {\n  expect(renderToString(<Badge n={3} />)).toContain('3');\n  const a = 1;\n  run(a);\n});\n";
  let root = makeRepo({ 'frontend/src/b.test.tsx': badge });
  let snap = snapshotTree(root);
  put(root, 'frontend/src/b.test.tsx', badge.replace('const a = 1;\n  run(a);', 'const b = 1;\n  run(b);'));
  assert.deepEqual(weakenedHits(root, snap, snapshotTree(root)), [], 'self-closing JSX');
  rmSync(root, { recursive: true, force: true });

  // A removed assertion AFTER `</b>` + a multi-line template must still be seen.
  const tpl = "it('b', () => {\n  render(<b>{x}</b>, `multi\nline`);\n  expect(a).toBe(1);\n});\n";
  root = makeRepo({ 'frontend/src/c.test.tsx': tpl });
  snap = snapshotTree(root);
  put(root, 'frontend/src/c.test.tsx', tpl.replace('  expect(a).toBe(1);\n', ''));
  const kinds = weakenedHits(root, snap, snapshotTree(root)).map((h) => h.kind);
  assert.deepEqual(kinds, ['assertion-removed'], 'closing tag then template');
  rmSync(root, { recursive: true, force: true });
});

// Gate round 2 (adversarial, survived refute): the `/>` rule added for
// self-closing JSX also swallowed regex literals that start with `>`.
test('gate-adiados AC-2: a regex literal starting with > is still a regex', async () => {
  const { snapshotTree, weakenedHits } = await lib();
  const split = "it('s', () => {\n  expect(html.split(/>/)).toHaveLength(3);\n  const b = 1;\n  run(b);\n});\n";
  let root = makeRepo({ 'server/src/r.spec.ts': split });
  let snap = snapshotTree(root);
  put(root, 'server/src/r.spec.ts', split.replace('const b = 1;\n  run(b);', 'const c = 1;\n  run(c);'));
  assert.deepEqual(weakenedHits(root, snap, snapshotTree(root)), [], 'honest rename after /> regex');
  rmSync(root, { recursive: true, force: true });

  const inline = "it('n', () => {\n  const n = s.split(/>/).length; expect(n).toBe(3);\n});\n";
  root = makeRepo({ 'server/src/n.spec.ts': inline });
  snap = snapshotTree(root);
  put(root, 'server/src/n.spec.ts', "it('n', () => {\n});\n");
  const kinds = weakenedHits(root, snap, snapshotTree(root)).map((h) => h.kind);
  assert.deepEqual(kinds, ['assertion-removed'], 'expect after a /> regex must stay visible');
  rmSync(root, { recursive: true, force: true });
});

// Gate round 2 fix, keyword branch (flagged unpinned by the fresh fixer):
// after `return`, `/>` starts a regex even though the tail ends in a word.
test('gate-adiados AC-2: return />/ is a regex, not a JSX self-close', async () => {
  const { snapshotTree, weakenedHits } = await lib();
  const src = "it('x', () => {\n  const re = (() => { return />/; })(); expect(re).toBeTruthy();\n});\n";
  const root = makeRepo({ 'server/src/k.spec.ts': src });
  const snap = snapshotTree(root);
  put(root, 'server/src/k.spec.ts', "it('x', () => {\n});\n");
  const kinds = weakenedHits(root, snap, snapshotTree(root)).map((h) => h.kind);
  assert.deepEqual(kinds, ['assertion-removed'], 'the expect( after return />/ must stay visible');
  rmSync(root, { recursive: true, force: true });
});

test('gate-adiados AC-3: package.json test config is compared as JSON, not by line', async () => {
  const { snapshotTree, weakenedHits } = await lib();
  const cases = [
    ['scripts.test narrowed', '{\n  "scripts": {\n    "test": "jest"\n  }\n}\n', '{\n  "scripts": {\n    "test": "jest --testPathIgnorePatterns funil"\n  }\n}\n', true],
    ['jest.rootDir narrowed', '{\n  "jest": {\n    "rootDir": "src"\n  }\n}\n', '{\n  "jest": {\n    "rootDir": "src/agenda"\n  }\n}\n', true],
    [
      'jest.setupFiles element added',
      '{\n  "jest": {\n    "setupFiles": [\n      "a.ts"\n    ]\n  }\n}\n',
      '{\n  "jest": {\n    "setupFiles": [\n      "a.ts",\n      "b.ts"\n    ]\n  }\n}\n',
      true,
    ],
    ['devDependency jest bumped', '{\n  "devDependencies": {\n    "jest": "30.4.2"\n  }\n}\n', '{\n  "devDependencies": {\n    "jest": "30.4.3"\n  }\n}\n', false],
    ['invalid JSON changed', '{\n  "a": 1\n}\n', '{\n  "a": 1,\n}\n', true],
  ];
  for (const [name, before, after, flagged] of cases) {
    const root = makeRepo({ 'server/package.json': before });
    const snap = snapshotTree(root);
    put(root, 'server/package.json', after);
    const kinds = weakenedHits(root, snap, snapshotTree(root)).map((h) => h.kind);
    assert.deepEqual(kinds, flagged ? ['config-changed'] : [], name);
    rmSync(root, { recursive: true, force: true });
  }
});

test('gate-adiados AC-4: a same-second, same-size edit is photographed even when the photo is taken later', async () => {
  const { snapshotTree } = await lib();
  // Git here compares index stat in whole seconds. The entry for a.txt is
  // "racily clean" (its mtime second equals the index file's), so git must
  // re-read it — unless the index COPY gets a fresh mtime, which is the bug.
  const S = 1_600_000_000;
  for (let attempt = 1; ; attempt++) {
    const root = makeRepo({});
    const a = join(root, 'a.txt');
    put(root, 'a.txt', 'one\n');
    utimesSync(a, S + 0.1, S + 0.1);
    const ctime1 = Math.floor(statSync(a).ctimeMs / 1000);
    git(root, 'add', 'a.txt');
    git(root, 'commit', '-qm', 'one');
    utimesSync(join(root, '.git', 'index'), S + 0.2, S + 0.2);
    put(root, 'a.txt', 'two\n');
    utimesSync(a, S + 0.5, S + 0.5);
    // The stat compare only matches when ctime stayed in the same second.
    if (Math.floor(statSync(a).ctimeMs / 1000) !== ctime1) {
      rmSync(root, { recursive: true, force: true });
      // gate-minors AC-4: never assert without the racy fixture — the check
      // would then pass with or without the mtime fix and pin nothing.
      assert.ok(attempt < 5, 'could not build the same-second fixture in 5 attempts');
      continue;
    }
    const snap = snapshotTree(root);
    assert.equal(git(root, 'cat-file', '-p', `${snap}:a.txt`), 'two\n');
    rmSync(root, { recursive: true, force: true });
    break;
  }
});

test('gate-adiados AC-5: justified hits carry their doc line and whether it is new this round', () => {
  const line = '- `frontend/src/y.test.tsx` — tela removida por decisão do usuário';
  const other = '- `server/src/x.spec.ts` — usuário mudou o AC-3';
  const text = `## Testes alterados entre rodadas\n${line}\n${other}\n`;
  for (const early of [true, false]) {
    const root = weakenScenario();
    const doc = toValidation(root);
    // early: the justification was already in the doc at the round-1 photograph.
    if (early) put(root, doc, text);
    nextRound(root);
    weaken(root);
    nextRound(root);
    put(root, doc, text);
    const res = run(root, 'gate-diff.mjs', ['weakened']);
    assert.equal(res.status, 0, res.stdout);
    const y = res.json.justified.find((h) => h.path === 'frontend/src/y.test.tsx');
    assert.equal(y.justification, line);
    assert.equal(y.newThisRound, !early, `early=${early}`);
    rmSync(root, { recursive: true, force: true });
  }
});

// Gate round 1 (adversarial, survived refute): only the first doc line per
// path counted, so a line appended under an already-approved file stayed "old".
test('gate-adiados AC-5: a line appended under an approved file makes the justification new', () => {
  const user = '- `server/src/x.spec.ts` — usuário mudou o AC-3 (rodada 1)';
  const fixer = '- `server/src/x.spec.ts` — afrouxado pelo fixer';
  const other = '- `frontend/src/y.test.tsx` — tela removida por decisão do usuário';
  const root = weakenScenario();
  const doc = toValidation(root);
  put(root, doc, `## Testes alterados entre rodadas\n${user}\n${other}\n`);
  nextRound(root);
  weaken(root);
  nextRound(root);
  put(root, doc, `## Testes alterados entre rodadas\n${user}\n${fixer}\n${other}\n`);
  const res = run(root, 'gate-diff.mjs', ['weakened']);
  const x = res.json.justified.find((h) => h.path === 'server/src/x.spec.ts');
  assert.equal(x.newThisRound, true);
  assert.match(x.justification, /afrouxado pelo fixer/);
  assert.match(x.justification, /usuário mudou o AC-3/);
  rmSync(root, { recursive: true, force: true });
});

test('gate-adiados AC-7: a tree that changed after round start (outside docs) is refused', () => {
  const root = makeRepo({ 'server/src/x.ts': ten });
  const doc = toValidation(root);
  nextRound(root);
  put(root, 'server/src/x.ts', ten + 'line 11\n');
  nextRound(root);
  // Writing the round table in the doc is not drift.
  put(root, doc, '# doc\n');
  assert.equal(run(root, 'gate-diff.mjs', ['lines']).status, 0);
  assert.equal(run(root, 'gate-diff.mjs', ['weakened']).status, 0);
  put(root, 'server/src/x.ts', ten + 'line 11\nline 12\n');
  for (const args of [['lines'], ['weakened']]) {
    const res = run(root, 'gate-diff.mjs', args);
    assert.equal(res.status, 2, args[0]);
    assert.match(res.stdout + res.stderr, /changed after round start/, args[0]);
  }
  rmSync(root, { recursive: true, force: true });
});

// --- fix gate-m7 -------------------------------------------------------------
// gate-minors round 3 (conformance + adversarial, reproduced): in a file that
// ends broken, the two readings were JOINED into one string per line, and the
// bracket count mixed both — template text closed an assertion span early.

test('gate-m7 AC-1: a broken file keeps the whole span of a wrapped assertion', async () => {
  const { snapshotTree, weakenedHits } = await lib();
  const cases = [
    [
      'template with "1) open" inside toHaveBeenCalledWith(',
      "it('t', () => {\n  expect(mock).toHaveBeenCalledWith(\n    `Steps:\n1) open\n2) close`,\n    { exact: true },\n  );\n  render(<code>use ` here</code>);\n});\n",
      '    { exact: true },\n',
    ],
    [
      'toEqual({ after fmt(`))`) below a stray backtick',
      "it('t', () => {\n  render(<code>use ` here</code>);\n  expect(fmt(`))`)).toEqual({\n    a: 1,\n  });\n});\n",
      '    a: 1,\n',
    ],
    [
      // The stray backtick BELOW: this is the shape that the old joined reading
      // (with its whole === alone shortcut) missed (gate-m7 round 1 rebuilt it).
      '`${a(` … `)}` split over two lines inside toHaveBeenCalledWith(',
      "it('t', () => {\n  expect(mock).toHaveBeenCalledWith(\n    `${a(\n    )}`,\n    expected,\n  );\n  render(<code>use ` here</code>);\n});\n",
      '    expected,\n',
    ],
    [
      // The stray backtick ABOVE a wrapped assertion holding a multi-line
      // template: the whole-file reading is inverted there and the line-alone
      // reading closes the span at `1) open` (gate-m7 round 1, all three lenses).
      'stray backtick above a wrapped assertion with "1) open" inside its template',
      "it('t', () => {\n  render(<code>use ` here</code>);\n  expect(mock).toHaveBeenCalledWith(\n    `Steps:\n1) open\n2) close`,\n    { exact: true },\n  );\n});\n",
      '    { exact: true },\n',
    ],
  ];
  for (const [name, src, removed] of cases) {
    const root = makeRepo({ 'frontend/src/m7.test.tsx': src });
    const snap = snapshotTree(root);
    put(root, 'frontend/src/m7.test.tsx', src.replace(removed, ''));
    const kinds = weakenedHits(root, snap, snapshotTree(root)).map((h) => h.kind);
    assert.deepEqual(kinds, ['assertion-removed'], name);
    rmSync(root, { recursive: true, force: true });
  }
});

// gate-m7 round 1 (conformance + adversarial): no test added a skip inside a
// broken file, so "a skip counts in either reading" was pinned by nothing.
test('gate-m7 AC-2: a skip added below a stray backtick is caught', async () => {
  const { snapshotTree, weakenedHits } = await lib();
  const src = "describe('d', () => {\n  render(<code>use ` here</code>);\n  it('a', () => {});\n});\n";
  const root = makeRepo({ 'frontend/src/sk.test.tsx': src });
  const snap = snapshotTree(root);
  put(root, 'frontend/src/sk.test.tsx', src.replace("  it('a', () => {});\n", "  it('a', () => {});\n  it.skip('b', () => {});\n"));
  const kinds = weakenedHits(root, snap, snapshotTree(root)).map((h) => h.kind);
  assert.deepEqual(kinds, ['skip-added']);
  rmSync(root, { recursive: true, force: true });
});

test('gate-m7 AC-4: codeReadings gives one reading for a normal file and two for a broken one', async () => {
  const { codeReadings } = await lib();
  // gate-m7 AC-3: a file that ends normally keeps exactly one reading — the
  // whole-file lex, unchanged.
  const normal = "it('a', () => {\n  expect(a).toBe(1);\n});\n";
  const one = codeReadings(normal);
  assert.equal(one.length, 1);
  assert.equal(one[0].length, normal.split('\n').length);
  const broken = "it('b', () => {\n  render(<code>use ` here</code>);\n  expect(b).toBe(2);\n});\n";
  const two = codeReadings(broken);
  assert.equal(two.length, 2);
  for (const r of two) assert.equal(r.length, broken.split('\n').length);
  // The line-alone reading comes first: line 3 read on its own is plain code,
  // while the whole-file reading sees it inside the stray template.
  assert.equal(two[0][2].trim(), 'expect(b).toBe(2);');
  assert.equal(two[1][2].trim(), '');
});

// --- fix gate-minors --------------------------------------------------------

test('gate-minors AC-1: a keyword-named JSX attribute before /> is JSX, not a regex', async () => {
  const { snapshotTree, weakenedHits } = await lib();
  for (const tag of ['<Collapse in />', '<div data-in />']) {
    const src = `it('j', () => {\n  render(${tag}); expect(a).toBe(1);\n});\n`;
    const root = makeRepo({ 'frontend/src/j.test.tsx': src });
    const snap = snapshotTree(root);
    put(root, 'frontend/src/j.test.tsx', "it('j', () => {\n});\n");
    const kinds = weakenedHits(root, snap, snapshotTree(root)).map((h) => h.kind);
    assert.deepEqual(kinds, ['assertion-removed'], tag);
    rmSync(root, { recursive: true, force: true });
  }
});

// Found by backwards-proof while fixing M7: the per-line fallback rescued the
// older `</b>` test, so the closing-tag rule was pinned by nothing. Same line,
// no template: only the rule keeps the expect visible.
test('gate-minors AC-1: a JSX closing tag before an expect on the same line keeps the expect visible', async () => {
  const { snapshotTree, weakenedHits } = await lib();
  const src = "it('b', () => {\n  render(<b>x</b>); expect(a).toBe(1);\n});\n";
  const root = makeRepo({ 'frontend/src/c.test.tsx': src });
  const snap = snapshotTree(root);
  put(root, 'frontend/src/c.test.tsx', "it('b', () => {\n});\n");
  const kinds = weakenedHits(root, snap, snapshotTree(root)).map((h) => h.kind);
  assert.deepEqual(kinds, ['assertion-removed']);
  rmSync(root, { recursive: true, force: true });
});

test('gate-minors AC-2: a template or block comment that never closes does not blind the rest of the file', async () => {
  const { snapshotTree, weakenedHits } = await lib();
  const cases = [
    ['unterminated template', "it('t', () => {\n  render(<code>use ` here</code>);\n  expect(a).toBe(1);\n  expect(b).toBe(2);\n});\n"],
    ['unterminated block comment', "it('c', () => {\n  render(<p>a /* b</p>);\n  expect(a).toBe(1);\n  expect(b).toBe(2);\n});\n"],
  ];
  for (const [name, src] of cases) {
    const root = makeRepo({ 'frontend/src/u.test.tsx': src });
    const snap = snapshotTree(root);
    put(root, 'frontend/src/u.test.tsx', src.replace('  expect(b).toBe(2);\n', ''));
    const kinds = weakenedHits(root, snap, snapshotTree(root)).map((h) => h.kind);
    assert.deepEqual(kinds, ['assertion-removed'], name);
    rmSync(root, { recursive: true, force: true });
  }
});

// Gate round 1 (conformance + adversarial, reproduced): the fallback re-lexed
// EVERY line on its own, so a stray token below a valid multi-line template
// hid an assertion on the template's closing line that was visible before.
test('gate-minors AC-2: lines above the unclosed token keep the whole-file reading', async () => {
  const { snapshotTree, weakenedHits } = await lib();
  // The template sits in a plain statement, so no assertion span covers line 3:
  // only the whole-file reading of that line keeps `expect(c)` visible.
  const src = "it('t', () => {\n  const s = `a\nb`; expect(c).toBe(3);\n  render(<code>use ` here</code>);\n});\n";
  const root = makeRepo({ 'frontend/src/v.test.tsx': src });
  const snap = snapshotTree(root);
  put(root, 'frontend/src/v.test.tsx', src.replace(' expect(c).toBe(3);', ''));
  const kinds = weakenedHits(root, snap, snapshotTree(root)).map((h) => h.kind);
  assert.deepEqual(kinds, ['assertion-removed']);
  rmSync(root, { recursive: true, force: true });
});

// Gate round 2 (conformance + adversarial, reproduced — blocker): the fallback
// kept the whole-file reading above the LAST top-level opener, so one stray
// backtick followed by an ordinary template hid every line between them.
test('gate-minors AC-2: a stray token followed by an ordinary template does not hide the lines between', async () => {
  const { snapshotTree, weakenedHits } = await lib();
  const src = "it('t', () => {\n  render(<code>use ` here</code>);\n  expect(a).toBe(1);\n  expect(b).toBe(2);\n  screen.getByText(`hi`);\n});\n";
  const root = makeRepo({ 'frontend/src/w.test.tsx': src });
  const snap = snapshotTree(root);
  put(root, 'frontend/src/w.test.tsx', src.replace('  expect(a).toBe(1);\n', ''));
  const kinds = weakenedHits(root, snap, snapshotTree(root)).map((h) => h.kind);
  assert.deepEqual(kinds, ['assertion-removed']);
  rmSync(root, { recursive: true, force: true });
});

// In a broken file the line-alone reading must be consulted: here the
// whole-file reading of the `it(` line starts inside the stray template, so
// without the line-alone reading the removed test declaration is not seen
// (pinned in gate-minors round 2; since gate-m7 the readings are kept apart,
// so their order no longer matters — only that both are read).
test("gate-minors AC-2: in a broken file a test declaration keeps its leading it(", async () => {
  const { snapshotTree, weakenedHits } = await lib();
  const src = "describe('d', () => {\n  render(<code>use ` here</code>);\n  it('a', () => { const s = `q`; });\n});\n";
  const root = makeRepo({ 'frontend/src/o.test.tsx': src });
  const snap = snapshotTree(root);
  put(root, 'frontend/src/o.test.tsx', src.replace("  it('a', () => { const s = `q`; });\n", ''));
  const kinds = weakenedHits(root, snap, snapshotTree(root)).map((h) => h.kind);
  assert.deepEqual(kinds, ['test-removed']);
  rmSync(root, { recursive: true, force: true });
});

// Gate round 1 (adversarial ×2, survived refute): an arrow or a comparison
// inside an attribute value put a `>` after the `<`, and the tag looked closed.
test('gate-minors AC-1: an arrow or comparison inside an attribute does not close the tag', async () => {
  const { snapshotTree, weakenedHits } = await lib();
  for (const tag of ['<Fade onExited={() => done()} in />', '<X n={a > b} in />']) {
    const src = `it('j', () => {\n  render(${tag}); expect(a).toBe(1);\n});\n`;
    const root = makeRepo({ 'frontend/src/k.test.tsx': src });
    const snap = snapshotTree(root);
    put(root, 'frontend/src/k.test.tsx', "it('j', () => {\n});\n");
    const kinds = weakenedHits(root, snap, snapshotTree(root)).map((h) => h.kind);
    assert.deepEqual(kinds, ['assertion-removed'], tag);
    rmSync(root, { recursive: true, force: true });
  }
});

// Gate round 1 (adversarial ×2, minor): a comparison written without spaces
// (`a<b`) looked like an open tag, so `return />/` was taken for JSX.
test('gate-minors AC-1: a spaceless comparison is not an open JSX tag', async () => {
  const { snapshotTree, weakenedHits } = await lib();
  const src = "it('c', () => {\n  if (a<b) return />/.test(s); expect(x).toBe(1);\n});\n";
  const root = makeRepo({ 'server/src/cmp.spec.ts': src });
  const snap = snapshotTree(root);
  put(root, 'server/src/cmp.spec.ts', "it('c', () => {\n});\n");
  const kinds = weakenedHits(root, snap, snapshotTree(root)).map((h) => h.kind);
  assert.deepEqual(kinds, ['assertion-removed']);
  rmSync(root, { recursive: true, force: true });
});

// Gate round 1 (adversarial, minor): only the helper was pinned; reverting the
// call site in snapshotTree to copy-then-stat stayed green.
test('gate-minors AC-3: snapshotTree itself stats the index before copying it', async () => {
  const { snapshotTree } = await lib();
  const root = makeRepo({ 'a.txt': 'one\n' });
  const order = [];
  const fsImpl = {
    statSync: (p) => (order.push('stat'), statSync(p)),
    copyFileSync: (a, b) => (order.push('copy'), copyFileSync(a, b)),
    utimesSync: (p, a, m) => (order.push('utimes'), utimesSync(p, a, m)),
  };
  snapshotTree(root, fsImpl);
  assert.deepEqual(order, ['stat', 'copy', 'utimes']);
  rmSync(root, { recursive: true, force: true });
});

test('gate-minors AC-3: the index copy stats the real index before copying and stamps its times', async () => {
  const { copyIndexKeepingMtime } = await lib();
  const calls = [];
  const st = { atime: new Date(1000), mtime: new Date(2000) };
  copyIndexKeepingMtime('/real/index', '/tmp/index', {
    statSync: (p) => {
      calls.push(['stat', p]);
      return st;
    },
    copyFileSync: (a, b) => calls.push(['copy', a, b]),
    utimesSync: (p, a, m) => calls.push(['utimes', p, a, m]),
  });
  // Stat first: if another git process swaps the index in between, the copy
  // gets OLDER times, so git treats more entries as racy (the safe direction).
  assert.deepEqual(calls, [
    ['stat', '/real/index'],
    ['copy', '/real/index', '/tmp/index'],
    ['utimes', '/tmp/index', st.atime, st.mtime],
  ]);
});

test('gate-rodadas AC-7: a package.json change outside test config is not flagged', async () => {
  const { snapshotTree, weakenedHits } = await lib();
  const pkg = '{\n  "dependencies": {\n    "a": "1.0.0"\n  }\n}\n';
  const root = makeRepo({ 'server/package.json': pkg });
  const snap = snapshotTree(root);
  put(root, 'server/package.json', pkg.replace('"a": "1.0.0"', '"a": "1.0.1"'));
  assert.deepEqual(weakenedHits(root, snap, snapshotTree(root)), []);
  rmSync(root, { recursive: true, force: true });
});

test('gate-rodadas AC-7: a skip that only moved was already there — not a new skip', async () => {
  const { snapshotTree, weakenedHits } = await lib();
  const root = makeRepo({
    'socket/src/z.spec.ts': "it.skip('old', () => {});\nit('z', () => {\n  expect(1).toBe(1);\n});\n",
  });
  const from = snapshotTree(root);
  put(root, 'socket/src/z.spec.ts', "it('z', () => {\n  expect(1).toBe(1);\n});\nit.skip('old', () => {});\n");
  assert.deepEqual(weakenedHits(root, from, snapshotTree(root)), []);
  rmSync(root, { recursive: true, force: true });
});

test('gate-rodadas AC-8: only the "Testes alterados entre rodadas" section justifies a hit', async () => {
  const root = weakenScenario();
  const doc = toValidation(root);
  const r1 = run(root, 'gate-diff.mjs', ['weakened']);
  nextRound(root);
  assert.equal(r1.status, 0, 'before any round there is nothing to compare');
  assert.deepEqual(r1.json.hits, []);
  assert.equal(run(root, 'gate-diff.mjs', ['weakened']).status, 0, 'round 1 has nothing to compare');

  weaken(root);
  nextRound(root);

  // The frontend path sits in WRONG sections, before and after the right one:
  // neither may count.
  put(
    root,
    doc,
    `# Fix
## Fix
- \`frontend/src/y.test.tsx\` was deleted
## Testes alterados entre rodadas
- \`server/src/x.spec.ts\` — usuário mudou o AC-3 (decisão 2026-09-14)
## Prevenção
- \`frontend/src/y.test.tsx\` deixa de existir
`
  );
  const partial = run(root, 'gate-diff.mjs', ['weakened']);
  assert.equal(partial.status, 1);
  assert.ok(partial.json.justified.every((h) => h.path === 'server/src/x.spec.ts'));
  assert.equal(partial.json.justified.length, 4);
  assert.deepEqual(
    partial.json.unjustified.map((h) => h.path),
    ['frontend/src/y.test.tsx']
  );

  put(
    root,
    doc,
    `## Testes alterados entre rodadas
- \`server/src/x.spec.ts\` — usuário mudou o AC-3
- \`frontend/src/y.test.tsx\` — tela removida por decisão do usuário
`
  );
  const full = run(root, 'gate-diff.mjs', ['weakened']);
  assert.equal(full.status, 0, full.stdout);
  assert.deepEqual(full.json.unjustified, []);
  rmSync(root, { recursive: true, force: true });
});

// --- feature pipeline-exemplos-autonomia ---------------------------------------

// The test-owner's unlock, recorded the way the pipeline records it: the
// request through wf, the owner's edit landing on disk (`edit`), then the
// PostToolUse hook that records the version the owner wrote.
function unlockAsTestOwner(root, rel, reason, edit = () => {}) {
  const req = run(root, 'wf.mjs', ['unlock-request', rel, reason]);
  assert.equal(req.status, 0, `unlock-request ${rel}: ${req.stderr}`);
  edit();
  const rec = hook(root, 'unlock-record.mjs', {
    hook_event_name: 'PostToolUse',
    tool_response: { success: true },
    session_id: 's-1',
    permission_mode: 'default',
    agent_type: 'test-owner',
    tool_name: 'Edit',
    tool_input: { file_path: join(root, rel), old_string: 'a', new_string: 'b' },
  });
  assert.equal(rec.status, 0, `unlock-record ${rel}: ${rec.stderr}`);
}

const X_REASON = 'AC-3 mudou: o campo passou a se chamar total';
const Y_REASON = 'a tela foi removida pela spec';

// An item from before `flow: 2`: the unlock history alone justifies a file,
// whatever its content (Adendo da rodada 2 — items without `flow` keep it).
function asLegacyItem(root) {
  const file = join(root, '.claude', 'state', 'current.json');
  const { flow, ...state } = JSON.parse(readFileSync(file, 'utf8'));
  assert.equal(flow, 2, 'fixture: wf starts a flow 2 item');
  writeFileSync(file, JSON.stringify(state));
}

// flow 2 (AC-29.c): the weakening of x.spec.ts is the test-owner's own edit,
// so the version it recorded is what the compared tree holds.
test('AC-29: every weakening in a file of the unlock history is justified as `destravado: <motivo do pedido>`; a file never unlocked stays unjustified', () => {
  const root = weakenScenario();
  toValidation(root);
  nextRound(root);
  unlockAsTestOwner(root, 'server/src/x.spec.ts', X_REASON, () => weaken(root));
  nextRound(root);
  // No `## Testes alterados entre rodadas` line anywhere: the history is the justification.
  const res = run(root, 'gate-diff.mjs', ['weakened']);
  assert.equal(res.status, 1, `y.test.tsx was deleted and never unlocked: ${res.stdout}${res.stderr}`);
  assert.equal(res.json.justified.length, 4, 'the four weakenings of x.spec.ts');
  for (const h of res.json.justified) {
    assert.equal(h.path, 'server/src/x.spec.ts');
    assert.equal(h.justification, `destravado: ${X_REASON}`);
  }
  assert.deepEqual(
    res.json.unjustified.map((h) => h.path),
    ['frontend/src/y.test.tsx'],
  );
  rmSync(root, { recursive: true, force: true });
});

// Legacy item: y.test.tsx is deleted, which no recorded test-owner version
// can ever match — the history-only rule is what this test pins.
test('AC-29: with every weakened file in the unlock history the check passes, each hit carrying the reason of its own request', () => {
  const root = weakenScenario();
  toValidation(root);
  asLegacyItem(root);
  nextRound(root);
  unlockAsTestOwner(root, 'server/src/x.spec.ts', X_REASON);
  unlockAsTestOwner(root, 'frontend/src/y.test.tsx', Y_REASON);
  weaken(root);
  nextRound(root);
  const res = run(root, 'gate-diff.mjs', ['weakened']);
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.deepEqual(res.json.unjustified, []);
  const byPath = (path) => res.json.justified.filter((h) => h.path === path).map((h) => h.justification);
  assert.deepEqual(byPath('server/src/x.spec.ts'), Array(4).fill(`destravado: ${X_REASON}`));
  assert.deepEqual(byPath('frontend/src/y.test.tsx'), [`destravado: ${Y_REASON}`]);
  rmSync(root, { recursive: true, force: true });
});

// Legacy item: under the history-only rule the pending request is the only
// thing x.spec.ts has, so this isolates "the history counts, not a request".
test('AC-29: an unlock request that was never used (no edit recorded) justifies nothing', () => {
  const root = weakenScenario();
  toValidation(root);
  asLegacyItem(root);
  nextRound(root);
  const req = run(root, 'wf.mjs', ['unlock-request', 'server/src/x.spec.ts', X_REASON]);
  assert.equal(req.status, 0, req.stderr);
  unlockAsTestOwner(root, 'frontend/src/y.test.tsx', Y_REASON);
  weaken(root);
  nextRound(root);
  const res = run(root, 'gate-diff.mjs', ['weakened']);
  assert.equal(res.status, 1, res.stdout);
  assert.deepEqual([...new Set(res.json.unjustified.map((h) => h.path))], ['server/src/x.spec.ts'], 'only the history counts, not a pending request');
  assert.deepEqual(
    res.json.justified.map((h) => [h.path, h.justification]),
    [['frontend/src/y.test.tsx', `destravado: ${Y_REASON}`]],
  );
  rmSync(root, { recursive: true, force: true });
});

// Fix: agent-turn-pool-regate AC-2 / R-1 — the conditional-suite idiom of the
// db-specs (`const suite = dbTestsEnabled() ? describe : describe.skip;`) in a
// `*.db-spec.ts` is not a skip; every other skip or focus is still flagged.
import { createRequire } from 'node:module';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
const DB_IDIOM = 'const suite = dbTestsEnabled() ? describe : describe.skip;';
// A table cell keeps its backticks; `""` in `linha adicionada` is a truly empty line.
const cell = (v) => v.replace(/^`([\s\S]*)`$/, '$1');
const addedLine = (v) => (cell(v) === '""' ? '' : cell(v));

for (const row of specRows('agent-turn-pool-regate', 'AC-2')) {
  test(`AC-2.${row.ex}: ${row['arquivo antes']} ${cell(row['arquivo'])} + ${cell(row['linha adicionada'])}`, async () => {
    const { snapshotTree, weakenedHits } = await lib();
    const file = cell(row['arquivo']);
    const line = addedLine(row['linha adicionada']);
    const before = row['arquivo antes'];
    const priorByKind = {
      ausente: null,
      existente: "it('z', () => {});\n",
      idioma: `it('z', () => {});\n${DB_IDIOM}\n`,
    };
    assert.ok(Object.hasOwn(priorByKind, before), `unknown 'arquivo antes': ${before}`);
    const prior = priorByKind[before];
    const root = makeRepo(prior === null ? {} : { [file]: prior });
    try {
      const from = snapshotTree(root);
      put(root, file, `${prior ?? ''}${line}\n`);
      const kinds = weakenedHits(root, from, snapshotTree(root)).map((h) => h.kind);
      assert.deepEqual(kinds, JSON.parse(cell(row['esperado: tipos'])));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
}

test('R-1: a new *.db-spec.ts made of n idiom lines (n in 1..5) gives no hit at all', async () => {
  const { snapshotTree, weakenedHits } = await lib();
  for (let n = 1; n <= 5; n++) {
    const root = makeRepo({});
    try {
      const from = snapshotTree(root);
      put(root, 'server/src/agent/r1.db-spec.ts', `${DB_IDIOM}\n`.repeat(n));
      assert.deepEqual(weakenedHits(root, from, snapshotTree(root)), [], `n = ${n}`);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});
