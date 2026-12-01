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
const SLUG = 'limpa-demo';

// ------------------------------------------------------------------ AC-3

const F = 'server/src/demo/demo.service.spec.ts';
const T = 'DemoService soma dois valores';
const LINE = `- \`${F}\` › \`${T}\` — redundante no portão`;
const SPEC_OK = `describe('DemoService', () => {\n  it('soma dois valores', () => {});\n  it('soma três valores', () => {});\n});\n`;
const section = (...lines) => `# Doc\n\n## Candidatos a aposentar\n\n${lines.join('\n')}\n\n## Outra seção\n\ntexto\n`;

// { docs: { path: content }, tree: { path: content }, title }
function nominationSetup(ex) {
  const docs = { 'docs/features/x.md': section(LINE) };
  const tree = { [F]: SPEC_OK };
  let title = T;
  switch (ex) {
    case 'c':
      docs['docs/features/x.md'] = section('- `server/src/demo/velho.spec.ts` › `Velho calcula` — duplicado');
      delete tree[F];
      break;
    case 'd':
      docs['docs/features/x.md'] = section(`- \`${F}\` › \`DemoService título sumido\` — duplicado`);
      break;
    case 'e':
      docs['docs/fixes/y.md'] = section(LINE);
      break;
    case 'f':
      docs['docs/features/x.md'] = section('- _(nenhum)_');
      docs['docs/fixes/y.md'] = section('- _(nenhum)_');
      break;
    case 'g':
      delete docs['docs/features/x.md'];
      docs['docs/hotfixes/z.md'] = section(LINE);
      break;
    case 'h':
      docs['docs/features/x.md'] = section('- algum teste redundante');
      break;
    case 'i':
      docs['docs/features/x.md'] = section(LINE.replace(' — redundante', ' - redundante'));
      break;
    case 'j':
      docs['docs/features/x.md'] = section(`- \`${F}\` › \`${T}\` —`);
      break;
    case 'k':
      title = 'DemoService soma › com sinal';
      docs['docs/features/x.md'] = section(`- \`${F}\` › \`${title}\` — duplicado`);
      tree[F] = `describe('DemoService', () => {\n  it('soma › com sinal', () => {});\n});\n`;
      break;
    case 'l':
      docs['docs/features/x.md'] = section('- `server/src/demo/demo.db-spec.ts` › `DemoRepo grava` — duplicado');
      delete tree[F];
      tree['server/src/demo/demo.db-spec.ts'] = `describe('DemoRepo', () => {\n  it('grava', () => {});\n});\n`;
      break;
    case 'm':
      docs['docs/features/x.md'] = section('- `server/src/demo/../outro/outro.spec.ts` › `Outro calcula` — duplicado');
      break;
    case 'n':
      docs['docs/features/x.md'] = section(`- \`${F}\` › \`DemoService repete\` — duplicado`);
      tree[F] = `describe('DemoService', () => {\n  it('repete', () => {});\n  it('repete', () => {});\n});\n`;
      break;
    case 'o':
      docs['docs/features/x.md'] = `# Doc\n\n## Candidatos a aposentar\n\n- _(nenhum)_\n\n## Candidatos a aposentar\n\n${LINE}\n`;
      break;
    case 'p':
      docs['docs/features/x.md'] = section('- _(nenhum)_', LINE);
      break;
    default:
  }
  return { docs, tree, title };
}

const joinedSkips = (skipped) =>
  skipped.flatMap((s) => [`${s.key} — ${s.reason}`, `${s.key}: ${s.reason}`]);

for (const row of specRows('retire-lane', 'AC-3')) {
  test(`AC-3.${row.ex}: ${String(row['indicação no doc']).slice(0, 70)}`, () => {
    const { docs, tree, title } = nominationSetup(row.ex);
    const root = tempRoot();
    for (const [p, c] of Object.entries({ ...docs, ...tree })) write(root, p, c);
    const alvo = frags(row['alvo'])[0];
    const got = retire.collectNominations(root, alvo, {});

    const wantCandidates = String(row['esperado: candidatos']);
    if (isEmptyCell(wantCandidates)) assert.deepEqual(got.candidates, []);
    else {
      assert.equal(got.candidates.length, 1);
      assert.equal(got.candidates[0].file, F);
      assert.equal(got.candidates[0].title, title);
      const origins = frags(wantCandidates).filter((f) => f.startsWith('docs/'));
      if (origins.length) assert.deepEqual([...got.candidates[0].origins].sort(byBytes), [...origins].sort(byBytes));
    }

    const wantSkips = isEmptyCell(row['esperado: pulados']) ? [] : frags(row['esperado: pulados']);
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

test('AC-3: a doc without ## Candidatos a aposentar nominates nothing, and its other bullets are no off-format lines', () => {
  const root = tempRoot();
  write(root, F, SPEC_OK);
  write(root, 'docs/features/x.md', `# Doc\n\n## O que mudou\n\n${LINE}\n- algum bullet solto\n`);
  assert.deepEqual(retire.collectNominations(root, 'server/src/demo/**'), { candidates: [], skipped: [] });
  assert.deepEqual(retire.parseNominations(`# Doc\n\n## O que mudou\n\n${LINE}\n`), { entries: [], problems: [] });
});

test('AC-7: a P-line on a db-spec or an e2e-spec is a plan problem, and plan-question refuses it', async () => {
  const kit = await import('./retire-lane-kit.mjs');
  const { wf } = await import('./test-kit.mjs');
  for (const [file, why] of [['server/src/demo/demo.db-spec.ts', 'db-spec fora do Stryker'], ['server/src/demo/demo.e2e-spec.ts', 'fora de src/']]) {
    const got = retire.parsePlan(retireDoc({ plan: [kit.planLine({ file, title: 'DemoDb grava' })] }));
    assert.deepEqual(got.entries, [], file);
    assert.deepEqual(got.problems, [`P-1: protegido: ${why}`], file);
  }
  const root = kit.retireRepo();
  try {
    assert.equal(startRetire(root).status, 0);
    const plan = [kit.planLine({ file: 'server/src/demo/demo.db-spec.ts', title: 'DemoDb grava' })];
    write(root, retireDocPath(SLUG), retireDoc({ plan, scope: false }));
    kit.readAllSubjects(root);
    const q = wf(root, ['plan-question']);
    assert.equal(q.status, 1, q.stdout);
    assert.match(q.stderr, /protegido: db-spec fora do Stryker/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('AC-11: a second ## Especificações is a plan problem, and stage tests refuses the line nobody approved', async () => {
  const kit = await import('./retire-lane-kit.mjs');
  const { wf, read } = await import('./test-kit.mjs');
  const root = kit.retireRepo();
  try {
    const rel = kit.walkRetireTo(root, 'specs');
    const doc = `${read(root, rel).replace(/\n*$/, '\n')}\n## Especificações\n${kit.planLine({ id: 'P-2', title: 'DemoService soma três valores' })}\n`;
    write(root, rel, doc);
    assert.equal(retire.parsePlan(doc).problems[0], 'seção repetida: ## Especificações');
    const r = wf(root, ['stage', 'tests']);
    assert.equal(r.status, 1, r.stdout);
    assert.match(r.stderr, /plano com problema: seção repetida: ## Especificações/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('AC-7: a - **P- bullet outside the format is a plan problem, never a line skipped', () => {
  const ok = `- **P-1** — apagar · \`${F}\` › \`${T}\` · duplicado · coberto por \`${F}\` › \`DemoService soma três valores\` · indicado · risco: não`;
  const bad = `- **P-2 — apagar · \`${F}\` › \`DemoService soma três valores\` · duplicado · coberto por \`${F}\` › \`${T}\` · indicado · risco: não`;
  const both = retire.parsePlan(`## Especificações\n\n${ok}\n${bad}\n`);
  assert.deepEqual(both.entries.map((e) => e.id), ['P-1']);
  assert.deepEqual(both.problems, [`${bad.slice(0, 40)}: linha fora do formato`]);
  assert.deepEqual(retire.parsePlan(`## Especificações\n\n${bad}\n`).problems, [`${bad.slice(0, 40)}: linha fora do formato`]);
});

// retire-lane-llm-speedup AC-9.c: parsePlan accepts `demo.harness.ts` too; the
// range check moved to `plan` (`fora da faixa`), so no refusal half here.
test('AC-7: parsePlan reads a harness line on a test-support path (test-utils, __tests__, fixtures) with no problem', () => {
  const doc = (h) => `## Especificações\n\n- **P-4** — harness \`${h}\` · \`${F}\` · preparo repetido · achado · risco: não\n`;
  for (const h of ['server/src/demo/test-utils/demo-harness.ts', 'server/src/demo/__tests__/helpers.ts', 'server/src/demo/fixtures/build.ts']) {
    const plan = retire.parsePlan(doc(h));
    assert.deepEqual(plan.problems, [], h);
    assert.deepEqual(plan.entries.map((e) => e.harness), [h]);
  }
});

test('AC-1: a `dir/**/*.spec.ts` target holds the specs directly in dir too — a globstar is zero or more directories', () => {
  const root = tempRoot();
  const files = ['server/src/demo/a.spec.ts', 'server/src/demo/deep/b.spec.ts', 'server/src/demo/deep/er/c.spec.ts', 'server/src/demox/d.spec.ts', 'server/src/outro/e.spec.ts'];
  for (const f of files) write(root, f, "it('x', () => {});\n");
  const inDemo = files.slice(0, 3);
  assert.deepEqual(retire.targetTestFiles(root, 'server/src/demo/**/*.spec.ts'), inDemo);
  assert.deepEqual(retire.targetTestFiles(root, 'server/src/demo/**'), inDemo);
  assert.deepEqual(retire.targetTestFiles(root, 'server/src/**/a.spec.ts'), ['server/src/demo/a.spec.ts']);
  assert.deepEqual(retire.targetTestFiles(root, 'server/src/demo/*.spec.ts'), ['server/src/demo/a.spec.ts']);
});

// ------------------------------------------------------------------ retire-lane-hooks-red AC-2

// The rows were frozen with three target apps; the rule of the same AC builds
// the refusal from the registry (`<p>/src` joined by `, `, the last by ` ou `,
// registry order), and mobile-expo-fundacao AC-1.p adds `mobile` after
// `landing` (retire takes it "pelo registro, sem mudança"). So the refusal
// row's list gains `mobile/src` as its last element; everything else is the row.
const withMobileTarget = (text) => text?.replace(/^(alvo fora de .*?) ou (frontend\/src)$/, '$1, $2 ou mobile/src');

// The parseScope rows (L-n lot lines) are gone: retire-lane-llm-speedup AC-21
// removes ## Escopo da aposentadoria and makes every L-n line an old-flow item.
const isScopeRow = (row) => String(row['entrada']).startsWith('`parseScope`');
for (const row of specRows('retire-lane-hooks-red', 'AC-2').filter((r) => !isScopeRow(r))) {
  test(`retire-lane-hooks-red AC-2.${row.ex}: ${String(row['entrada'])} → ${String(row['esperado'])}`, () => {
    const want = withMobileTarget(frags(row['esperado'])[0]);
    const arg = String(row['entrada']).match(/canonicalTarget\("([^"]*)"\)/)?.[1];
    if (arg !== undefined) {
      const got = retire.canonicalTarget(arg);
      if (String(row['esperado']).startsWith('alvo')) assert.deepEqual(got, { target: want });
      else assert.deepEqual(got, { error: want });
    } else {
      const root = tempRoot();
      const files = ['server/src/b/b.spec.ts', 'server/src/a/a.spec.ts', 'landing/src/l.spec.ts', 'packages/contracts/src/c.spec.ts'];
      for (const f of files) write(root, f, "it('x', () => {});\n");
      assert.deepEqual(retire.targetTestFiles(root, 'server/src'), ['server/src/a/a.spec.ts', 'server/src/b/b.spec.ts']);
    }
  });
}

test('retire-lane-hooks-red AC-2: retire.mjs names at most one app as a path, regex alternative or whole string (pacote-docs R-1 guard)', () => {
  const e = { ...process.env };
  delete e.NODE_TEST_CONTEXT;
  const r = spawnSync(process.execPath, ['--test', '--test-name-pattern', '^R-1:', join(import.meta.dirname, 'pacote-docs.test.mjs')], { encoding: 'utf8', env: e, timeout: 120000 });
  const out = `${r.stdout}\n${r.stderr}`;
  const hits = out.split('\n').filter((l) => /retire\.mjs: names /.test(l));
  assert.deepEqual(hits, [], 'retire.mjs offends the R-1 scan');
});

// ---- R-1
const BT = '`';
const BS = '\\';
const NASTY = [BT, BT + BT, BT + BT + BT, BS, BS + BS, BS + 'n', BS + 'r', '\n', '\r', '\r\n', ' ', '  ', 'a', 'Z9', '·', '›', ' ', ' ', '\u0085', '\u000b', '\u000c', 'çã'];
test('retire-pick-titulo-com-crase R-1: decodeCodeSpan(encodeCodeSpan(s)) === s and the span holds no LF/CR (seeded)', () => {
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
  test(`retire-pick-titulo-com-crase R-1: encodeCodeSpan — ${what}`, () => {
    assert.equal(retire.encodeCodeSpan(input), want);
    assert.equal(retire.decodeCodeSpan(want), input);
  });
}

// ------------------------------------------------------------------ Fix retire-picker-titulo-completo AC-6
// collectNominations does not complete a short title (Q-6): the nomination stays skipped.

for (const row of specRows('retire-picker-titulo-completo', 'AC-6')) {
  test(`retire-picker-titulo-completo AC-6.${row.ex}: ${row['indicação em `docs/fixes/2026-11-01-demo.md`']} · ${row['esperado']}`, () => {
    const [file, title] = frags(row['indicação em `docs/fixes/2026-11-01-demo.md`']);
    const ambiguous = row.ex === 'c';
    const source = `describe('DemoService', () => {\n  it('soma dois valores', () => {});\n});\n${ambiguous ? "describe('OutroService', () => {\n  it('soma dois valores', () => {});\n});\n" : ''}`;
    const root = tempRoot();
    write(root, file, source);
    write(root, 'docs/fixes/2026-11-01-demo.md', section(`- \`${file}\` › \`${title}\` — duplicado`));
    const got = retire.collectNominations(root, file, {});
    const want = frags(row['esperado']);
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
