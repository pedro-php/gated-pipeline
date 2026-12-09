// Feature retire-lane — the nominations (AC-3), the batches (AC-4), the budget
// (AC-5), the plan of candidates (AC-6), the plan lines (AC-7) and the rules
// R-6, R-8, R-9 and R-11 over `.claude/hooks/retire.mjs`.
// Every AC with an example table is a runner over the approved rows
// (spec-rows/retire-lane.json). Setup that the prose cannot give is keyed by
// the row's `ex`; every expected value is read from the row's cells.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/retire-lane-plan.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as retire from './retire.mjs';
import { write } from './test-kit.mjs';
import { retireDoc, retireDocPath, startRetire } from './retire-lane-kit.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');

const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});
const tempRoot = () => {
  const d = mkdtempSync(join(tmpdir(), 'retire-plan-'));
  temps.push(d);
  return d;
};

const frags = (cell) => [...String(cell).matchAll(/`([^`]+)`/g)].map((m) => m[1]);
const byBytes = (a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b));
const isEmptyCell = (cell) => String(cell).trim() === '[]';
const SLUG = 'cleanup-demo';

// ------------------------------------------------------------------ AC-3

const F = 'server/src/demo/demo.service.spec.ts';
const T = 'DemoService adds two values';
const LINE = `- \`${F}\` › \`${T}\` — redundant in the gate`;
const SPEC_OK = `describe('DemoService', () => {\n  it('adds two values', () => {});\n  it('adds three values', () => {});\n});\n`;
const section = (...lines) => `# Doc\n\n## Retirement candidates\n\n${lines.join('\n')}\n\n## Other section\n\ntext\n`;

// { docs: { path: content }, tree: { path: content }, title }
function nominationSetup(ex) {
  const docs = { 'docs/features/x.md': section(LINE) };
  const tree = { [F]: SPEC_OK };
  let title = T;
  switch (ex) {
    case 'c':
      docs['docs/features/x.md'] = section('- `server/src/demo/old.spec.ts` › `Old computes` — duplicate');
      delete tree[F];
      break;
    case 'd':
      docs['docs/features/x.md'] = section(`- \`${F}\` › \`DemoService missing title\` — duplicate`);
      break;
    case 'e':
      docs['docs/fixes/y.md'] = section(LINE);
      break;
    case 'f':
      docs['docs/features/x.md'] = section('- _(none)_');
      docs['docs/fixes/y.md'] = section('- _(none)_');
      break;
    case 'g':
      delete docs['docs/features/x.md'];
      docs['docs/hotfixes/z.md'] = section(LINE);
      break;
    case 'h':
      docs['docs/features/x.md'] = section('- some redundant test');
      break;
    case 'i':
      docs['docs/features/x.md'] = section(LINE.replace(' — redundant', ' - redundant'));
      break;
    case 'j':
      docs['docs/features/x.md'] = section(`- \`${F}\` › \`${T}\` —`);
      break;
    case 'k':
      title = 'DemoService adds › with sign';
      docs['docs/features/x.md'] = section(`- \`${F}\` › \`${title}\` — duplicate`);
      tree[F] = `describe('DemoService', () => {\n  it('adds › with sign', () => {});\n});\n`;
      break;
    case 'l':
      docs['docs/features/x.md'] = section('- `server/src/demo/demo.db-spec.ts` › `DemoRepo saves` — duplicate');
      delete tree[F];
      tree['server/src/demo/demo.db-spec.ts'] = `describe('DemoRepo', () => {\n  it('saves', () => {});\n});\n`;
      break;
    case 'm':
      docs['docs/features/x.md'] = section('- `server/src/demo/../other/other.spec.ts` › `Other computes` — duplicate');
      break;
    case 'n':
      docs['docs/features/x.md'] = section(`- \`${F}\` › \`DemoService repeats\` — duplicate`);
      tree[F] = `describe('DemoService', () => {\n  it('repeats', () => {});\n  it('repeats', () => {});\n});\n`;
      break;
    case 'o':
      docs['docs/features/x.md'] = `# Doc\n\n## Retirement candidates\n\n- _(none)_\n\n## Retirement candidates\n\n${LINE}\n`;
      break;
    case 'p':
      docs['docs/features/x.md'] = section('- _(none)_', LINE);
      break;
    default:
  }
  return { docs, tree, title };
}

const joinedSkips = (skipped) =>
  skipped.flatMap((s) => [`${s.key} — ${s.reason}`, `${s.key}: ${s.reason}`]);

for (const row of specRows('retire-lane', 'AC-3')) {
  test(`AC-3.${row.ex}: ${String(row['nomination in the doc']).slice(0, 70)}`, () => {
    const { docs, tree, title } = nominationSetup(row.ex);
    const root = tempRoot();
    for (const [p, c] of Object.entries({ ...docs, ...tree })) write(root, p, c);
    const target = frags(row['target'])[0];
    const got = retire.collectNominations(root, target, {});

    const wantCandidates = String(row['expected: candidates']);
    if (isEmptyCell(wantCandidates)) assert.deepEqual(got.candidates, []);
    else {
      assert.equal(got.candidates.length, 1);
      assert.equal(got.candidates[0].file, F);
      assert.equal(got.candidates[0].title, title);
      const origins = frags(wantCandidates).filter((f) => f.startsWith('docs/'));
      if (origins.length) assert.deepEqual([...got.candidates[0].origins].sort(byBytes), [...origins].sort(byBytes));
    }

    const wantSkips = isEmptyCell(row['expected: skipped']) ? [] : frags(row['expected: skipped']);
    assert.equal(got.skipped.length, wantSkips.length);
    const joined = joinedSkips(got.skipped);
    for (const f of wantSkips) {
      const rest = f.startsWith('…') ? f.slice(1).trim() : f;
      const hit = f.startsWith('…') ? joined.some((j) => j.endsWith(rest)) : joined.includes(rest);
      assert.ok(hit, `skipped entry ${f} among ${JSON.stringify(got.skipped)}`);
    }
  });
}

// ------------------------------------------------------------------ fixes of the validation round

test('AC-3: a doc without ## Retirement candidates nominates nothing, and its other bullets are no off-format lines', () => {
  const root = tempRoot();
  write(root, F, SPEC_OK);
  write(root, 'docs/features/x.md', `# Doc\n\n## What changed\n\n${LINE}\n- some loose bullet\n`);
  assert.deepEqual(retire.collectNominations(root, 'server/src/demo/**'), { candidates: [], skipped: [] });
  assert.deepEqual(retire.parseNominations(`# Doc\n\n## What changed\n\n${LINE}\n`), { entries: [], problems: [] });
});

test('AC-7: a P-line on a db-spec or an e2e-spec is a plan problem, and plan-question refuses it', async () => {
  const kit = await import('./retire-lane-kit.mjs');
  const { wf } = await import('./test-kit.mjs');
  for (const [file, why] of [['server/src/demo/demo.db-spec.ts', 'db-spec outside Stryker'], ['server/src/demo/demo.e2e-spec.ts', 'e2e-spec outside the runner']]) {
    const got = retire.parsePlan(retireDoc({ plan: [kit.planLine({ file, title: 'DemoDb saves' })] }));
    assert.deepEqual(got.entries, [], file);
    assert.deepEqual(got.problems, [`P-1: protected: ${why}`], file);
  }
  const root = kit.retireRepo();
  try {
    assert.equal(startRetire(root).status, 0);
    const plan = [kit.planLine({ file: 'server/src/demo/demo.db-spec.ts', title: 'DemoDb saves' })];
    write(root, retireDocPath(SLUG), retireDoc({ plan, scope: false }));
    kit.readAllSubjects(root);
    const q = wf(root, ['plan-question']);
    assert.equal(q.status, 1, q.stdout);
    assert.match(q.stderr, /protected: db-spec outside Stryker/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('AC-11: a second ## Specifications is a plan problem, and stage tests refuses the line nobody approved', async () => {
  const kit = await import('./retire-lane-kit.mjs');
  const { wf, read } = await import('./test-kit.mjs');
  const root = kit.retireRepo();
  try {
    const rel = kit.walkRetireTo(root, 'specs');
    const doc = `${read(root, rel).replace(/\n*$/, '\n')}\n## Specifications\n${kit.planLine({ id: 'P-2', title: 'DemoService adds three values' })}\n`;
    write(root, rel, doc);
    assert.equal(retire.parsePlan(doc).problems[0], 'repeated section: ## Specifications');
    const r = wf(root, ['stage', 'tests']);
    assert.equal(r.status, 1, r.stdout);
    assert.match(r.stderr, /plan has a problem: repeated section: ## Specifications/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('AC-7: a - **P- bullet outside the format is a plan problem, never a line skipped', () => {
  const ok = `- **P-1** — delete · \`${F}\` › \`${T}\` · duplicate · covered by \`${F}\` › \`DemoService adds three values\` · nominated · risk: no`;
  const bad = `- **P-2 — delete · \`${F}\` › \`DemoService adds three values\` · duplicate · covered by \`${F}\` › \`${T}\` · nominated · risk: no`;
  const both = retire.parsePlan(`## Specifications\n\n${ok}\n${bad}\n`);
  assert.deepEqual(both.entries.map((e) => e.id), ['P-1']);
  assert.deepEqual(both.problems, [`${bad.slice(0, 40)}: line out of format`]);
  assert.deepEqual(retire.parsePlan(`## Specifications\n\n${bad}\n`).problems, [`${bad.slice(0, 40)}: line out of format`]);
});

// retire-lane-llm-speedup AC-9.c: parsePlan accepts `demo.harness.ts` too; the
// range check moved to `plan` (`harness is not a support file`), so no refusal half here.
test('AC-7: parsePlan reads a harness line on a test-support path (test-utils, __tests__, fixtures) with no problem', () => {
  const doc = (h) => `## Specifications\n\n- **P-4** — harness \`${h}\` · \`${F}\` · repeated setup · found · risk: no\n`;
  for (const h of ['server/src/demo/test-utils/demo-harness.ts', 'server/src/demo/__tests__/helpers.ts', 'server/src/demo/fixtures/build.ts']) {
    const plan = retire.parsePlan(doc(h));
    assert.deepEqual(plan.problems, [], h);
    assert.deepEqual(plan.entries.map((e) => e.harness), [h]);
  }
});

test('AC-1: a `dir/**/*.spec.ts` target holds the specs directly in dir too — a globstar is zero or more directories', () => {
  const root = tempRoot();
  const files = ['server/src/demo/a.spec.ts', 'server/src/demo/deep/b.spec.ts', 'server/src/demo/deep/er/c.spec.ts', 'server/src/demox/d.spec.ts', 'server/src/other/e.spec.ts'];
  for (const f of files) write(root, f, "it('x', () => {});\n");
  const inDemo = files.slice(0, 3);
  assert.deepEqual(retire.targetTestFiles(root, 'server/src/demo/**/*.spec.ts'), inDemo);
  assert.deepEqual(retire.targetTestFiles(root, 'server/src/demo/**'), inDemo);
  assert.deepEqual(retire.targetTestFiles(root, 'server/src/**/a.spec.ts'), ['server/src/demo/a.spec.ts']);
  assert.deepEqual(retire.targetTestFiles(root, 'server/src/demo/*.spec.ts'), ['server/src/demo/a.spec.ts']);
});

// ------------------------------------------------------------------ retire-lane-hooks-red AC-2

// The rows were frozen with three target apps; the rule of the same AC builds
// the refusal from the registry (`<p>/src` joined by `, `, the last by ` or `,
// registry order), and mobile-expo-foundation AC-1.p adds `mobile` after
// `landing` (retire takes it "by the registry, with no change"). So the refusal
// row's list gains `mobile/src` as its last element; everything else is the row.
const withMobileTarget = (text) => text?.replace(/^(target outside .*?) or (frontend\/src)$/, '$1, $2 or mobile/src');

// The parseScope rows (L-n lot lines) are gone: retire-lane-llm-speedup AC-21
// removes ## Retirement scope and makes every L-n line an old-flow item.
const isScopeRow = (row) => String(row['input']).startsWith('`parseScope`');
for (const row of specRows('retire-lane-hooks-red', 'AC-2').filter((r) => !isScopeRow(r))) {
  test(`retire-lane-hooks-red AC-2.${row.ex}: ${String(row['input'])} → ${String(row['expected'])}`, () => {
    const want = withMobileTarget(frags(row['expected'])[0]);
    const arg = String(row['input']).match(/canonicalTarget\("([^"]*)"\)/)?.[1];
    if (arg !== undefined) {
      const got = retire.canonicalTarget(arg);
      // Feature retire-any-path: any repo-relative target is taken as it is (rows c–g named a
      // package or a dir outside the old `<app>/src` list).
      if (/^target outside /.test(want)) assert.deepEqual(got, { target: arg });
      else if (String(row['expected']).startsWith('target')) assert.deepEqual(got, { target: want });
      else assert.deepEqual(got, { error: want });
    } else {
      const root = tempRoot();
      const files = ['server/src/b/b.spec.ts', 'server/src/a/a.spec.ts', 'landing/src/l.spec.ts', 'packages/contracts/src/c.spec.ts'];
      for (const f of files) write(root, f, "it('x', () => {});\n");
      assert.deepEqual(retire.targetTestFiles(root, 'server/src'), ['server/src/a/a.spec.ts', 'server/src/b/b.spec.ts']);
    }
  });
}

test('retire-lane-hooks-red AC-2: retire.mjs names at most one app as a path, regex alternative or whole string (package-docs R-1 guard)', () => {
  const e = { ...process.env };
  delete e.NODE_TEST_CONTEXT;
  const r = spawnSync(process.execPath, ['--test', '--test-name-pattern', '^R-1:', join(import.meta.dirname, 'package-docs.test.mjs')], { encoding: 'utf8', env: e, timeout: 120000 });
  const out = `${r.stdout}\n${r.stderr}`;
  const hits = out.split('\n').filter((l) => /retire\.mjs: names /.test(l));
  assert.deepEqual(hits, [], 'retire.mjs offends the R-1 scan');
});

// ---- R-1
const BT = '`';
const BS = '\\';
const NASTY = [BT, BT + BT, BT + BT + BT, BS, BS + BS, BS + 'n', BS + 'r', '\n', '\r', '\r\n', ' ', '  ', 'a', 'Z9', '·', '›', ' ', ' ', '\u0085', '\u000b', '\u000c', 'çã'];
test('retire-pick-title-with-backtick R-1: decodeCodeSpan(encodeCodeSpan(s)) === s and the span holds no LF/CR (seeded)', () => {
  let seed = 20261111;
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  for (let n = 0; n < 1500; n++) {
    const len = 1 + Math.floor(rnd() * 8);
    let s = '';
    for (let i = 0; i < len; i++) s += NASTY[Math.floor(rnd() * NASTY.length)];
    const span = retire.encodeCodeSpan(s);
    assert.ok(!/[\n\r]/.test(span), `no LF/CR in ${JSON.stringify(span)}`);
    assert.equal(retire.decodeCodeSpan(span), s, JSON.stringify(s));
  }
});

const ENCODINGS = [
  ['plain text gets a fence of one backtick', 'abc', '`abc`'],
  ['fence is the longest run plus one', 'a`b', '``a`b``'],
  ['a run of two makes a fence of three', 'a``b', '```a``b```'],
  ['a leading backtick pads one space each side', '`a', '`` `a ``'],
  ['a trailing backtick pads one space each side', 'a`', '`` a` ``'],
  ['spaces on both ends (not all spaces) pad one space each side', ' a ', '`  a  `'],
  ['a space on one end only does not pad', ' a', '` a`'],
  ['all spaces do not pad', '   ', '`   `'],
  ['backslash is doubled', 'a' + BS + 'b', '`a' + BS + BS + 'b`'],
  ['LF becomes backslash n', 'p\nq', '`p' + BS + 'nq`'],
  ['CR becomes backslash r', 'p\rq', '`p' + BS + 'rq`'],
  ['escape is one pass: backslash then LF', BS + '\n', '`' + BS + BS + BS + 'n`'],
  ['a literal backslash n stays distinguishable from LF', BS + 'n', '`' + BS + BS + 'n`'],
  ['U+2028 passes unchanged', 'a b', '`a b`'],
];
for (const [what, input, want] of ENCODINGS) {
  test(`retire-pick-title-with-backtick R-1: encodeCodeSpan — ${what}`, () => {
    assert.equal(retire.encodeCodeSpan(input), want);
    assert.equal(retire.decodeCodeSpan(want), input);
  });
}

// ------------------------------------------------------------------ Fix retire-picker-full-title AC-6
// collectNominations does not complete a short title (Q-6): the nomination stays skipped.

for (const row of specRows('retire-picker-full-title', 'AC-6')) {
  test(`retire-picker-full-title AC-6.${row.ex}: ${row['nomination in `docs/fixes/2026-11-01-demo.md`']} · ${row['expected']}`, () => {
    const [file, title] = frags(row['nomination in `docs/fixes/2026-11-01-demo.md`']);
    const ambiguous = row.ex === 'c';
    const source = `describe('DemoService', () => {\n  it('adds two values', () => {});\n});\n${ambiguous ? "describe('OtherService', () => {\n  it('adds two values', () => {});\n});\n" : ''}`;
    const root = tempRoot();
    write(root, file, source);
    write(root, 'docs/fixes/2026-11-01-demo.md', section(`- \`${file}\` › \`${title}\` — duplicate`));
    const got = retire.collectNominations(root, file, {});
    const want = frags(row['expected']);
    if (want.includes('skipped')) {
      assert.deepEqual(got.candidates, []);
      assert.equal(got.skipped.length, 1, JSON.stringify(got.skipped));
      assert.ok(JSON.stringify(got.skipped).includes(want[1]), `skipped with ${want[1]}: ${JSON.stringify(got.skipped)}`);
    } else {
      assert.deepEqual(got.skipped, []);
      assert.deepEqual(got.candidates.map((c) => [c.file, c.title]), [[file, title]]);
    }
  });
}
