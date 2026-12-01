// Feature retire-lane — the gate of a retire: the automatic nominations of `stage docs` (AC-22)
// and the rule R-2 (retire diff ⊆ approved plan). The AC-18, AC-19 and AC-20 runners are replaced
// by retire-lane-llm-speedup AC-20, AC-23 and AC-22 (retire-llm-*.test.mjs).
// Every AC with an example table is a runner over the approved rows (spec-rows/retire-lane.json);
// setup the prose cannot give is keyed by the row's `ex`, every expected value comes from the
// row's cells. Fixtures: the retire kit (retire-lane-kit.mjs).
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/retire-lane-gate.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import * as retire from './retire.mjs';
import { commitAll, makeRepo, read, walkTo, wf, write } from './test-kit.mjs';
import { scrubEnv } from './heavy-kit.mjs';
import { DEMO_SPEC, planLine, retireRepo, walkRetireTo } from './retire-lane-kit.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');

scrubEnv();
const roots = [];
after(() => {
  for (const d of roots) rmSync(d, { recursive: true, force: true });
});
const track = (root) => {
  roots.push(root);
  return root;
};

// ------------------------------------------------------------------ retire-pick-titulo-com-crase AC-3, line ends
// `.` and the `m` flag of JavaScript stop at U+2028 and U+2029, which the doc does not break lines on.
// (Placed above the helpers they call — SECTION, NENHUM, sectionLines: they run when the tests run,
// after the file has loaded.)
const JS_LINE_ENDS = [0x2028, 0x2029].map((c) => String.fromCharCode(c));

// A nomination line whose file, title or reason holds one is one line of the doc.
test('retire-pick-titulo-com-crase AC-3: a nomination line holding U+2028 or U+2029 round-trips through mergeNominations and parseNominations', () => {
  for (const ch of JS_LINE_ENDS) {
    const file = `server/src/demo/demo${ch}x.spec.ts`;
    const name = `DemoService${ch}soma`;
    const merged = retire.mergeNominations(`# Fix\n\n${SECTION}\n\n${NENHUM}\n`, [{ file, name }]);
    assert.deepEqual(merged.skipped, []);
    const written = sectionLines(merged.doc);
    assert.equal(written.length, 1, JSON.stringify(written));
    assert.ok(!/[\n\r]/.test(written[0]), JSON.stringify(written[0]));
    const back = retire.parseNominations(merged.doc);
    assert.deepEqual(back.problems, []);
    assert.deepEqual(back.entries.map((e) => [e.file, e.title, e.reason]), [[file, name, 'redundante no portão']]);
    assert.deepEqual(retire.nominationProblems(merged.doc), []);
    // A hand line with the character in its reason too: read back whole, and kept as the test's line
    // (no second line) when the gate finds the same test redundant.
    const hand = `- ${retire.encodeCodeSpan(DEMO_SPEC)} › ${retire.encodeCodeSpan(name)} — motivo${ch}escrito à mão`;
    const doc = `# Fix\n\n${SECTION}\n\n${hand}\n`;
    const read = retire.parseNominations(doc);
    assert.deepEqual(read.problems, []);
    assert.deepEqual(read.entries.map((e) => [e.file, e.title, e.reason]), [[DEMO_SPEC, name, `motivo${ch}escrito à mão`]]);
    assert.deepEqual(retire.nominationProblems(doc), []);
    assert.deepEqual(sectionLines(retire.mergeNominations(doc, [{ file: DEMO_SPEC, name }]).doc), [hand]);
  }
});

// `finish` finds the section where parseNominations reads it — a heading only on a line of its own, so
// a `## Candidatos a aposentar` after a U+2028 or U+2029 on the same line is no section.
test('retire-pick-titulo-com-crase AC-3: nominationProblems reads the section heading as parseNominations does, never after a U+2028 or U+2029 on the same line', () => {
  for (const ch of JS_LINE_ENDS) {
    const doc = `# Fix\n\ntexto${ch}${SECTION}\n\n- linha fora do formato\n`;
    assert.deepEqual(retire.parseNominations(doc), { entries: [], problems: [] });
    assert.deepEqual(retire.nominationProblems(doc), [`seção ausente: ${SECTION}`]);
  }
});

const frags = (cell) => [...String(cell).matchAll(/`((?:\\`|[^`])+)`/g)].map((m) => m[1].replace(/\\`/g, '`'));
const sorted = (a) => [...a].sort();

// ------------------------------------------------------------------ shared fixtures
const STATE = '.claude/state/current.json';
const PREFIX = 'DemoService ';

// items: titles, or { t, body, skip }
function specOf(items) {
  const lines = items.map((i) => {
    const { t, body = '{}', skip = false } = typeof i === 'string' ? { t: i } : i;
    return `  it${skip ? '.skip' : ''}('${t.slice(PREFIX.length)}', () => ${body});\n`;
  });
  return `describe('DemoService', () => {\n${lines.join('')}});\n`;
}

const stateOf = (root) => JSON.parse(readFileSync(join(root, STATE), 'utf8'));

// ------------------------------------------------------------------ AC-22
const rows22 = specRows('retire-lane', 'AC-22');
const row22 = (ex) => rows22.find((r) => r.ex === ex);
const lineOf = (file, name) => `- \`${file}\` › \`${name}\` — redundante no portão`;
const testsIn = (cell) =>
  frags(cell)
    .filter((f) => f.includes(' › '))
    .map((f) => {
      const [file, ...rest] = f.split(' › ');
      return { file, name: rest.join(' › ') };
    });
const SECTION = '## Candidatos a aposentar';
const NENHUM = '- _(nenhum)_';

// kinds: redundant kills m1 (the old test's mutant), useful kills m2, crit kills m1 and names the AC.
function pkgFixture(file, added) {
  const pkg = file.split('/')[0];
  const rel = file.slice(pkg.length + 1);
  const desc = added[0].name.split(' ')[0];
  const srcRel = rel.replace('.spec.ts', '.ts');
  const oldName = `${desc} antigo`;
  const tests = [{ name: oldName, kills: ['m1'] }, ...added.map((a) => ({ name: a.name, kills: [a.kind === 'useful' ? 'm2' : 'm1'] }))];
  const killers = (m) => tests.map((t, i) => (t.kills.includes(m) ? `t${i}` : null)).filter(Boolean);
  const mutant = (id, line) => ({ id, mutatorName: 'ConditionalExpression', replacement: 'true', status: 'Killed', location: { start: { line, column: 1 }, end: { line, column: 5 } }, killedBy: killers(id), coveredBy: killers(id) });
  const report = {
    schemaVersion: '2',
    thresholds: { high: 80, low: 60 },
    files: { [srcRel]: { language: 'typescript', source: '', mutants: [mutant('m1', 1), ...(added.some((a) => a.kind === 'useful') ? [mutant('m2', 2)] : [])] } },
    testFiles: { [rel]: { tests: tests.map((t, i) => ({ id: `t${i}`, name: t.name })) } },
  };
  const specText = (titles) => `describe('${desc}', () => {\n${titles.map((t) => `  it('${t.slice(desc.length + 1)}', () => {});\n`).join('')}});\n`;
  return {
    pkg,
    base: { [`${pkg}/package.json`]: '{}\n', [`${pkg}/${srcRel}`]: 'export const x = 1;\n', [file]: specText([oldName]) },
    head: { [file]: specText([oldName, ...added.map((a) => a.name)]) },
    reportPath: `${pkg}/reports/mutation/mutation.json`,
    report: JSON.stringify(report),
  };
}

function docs22(row) {
  const ex = row.ex;
  const fromA = testsIn(row22('a')['relatório do portão']);
  let fixtures;
  if (ex === 'd') fixtures = [pkgFixture(DEMO_SPEC, [{ name: 'DemoService soma útil', kind: 'useful' }])];
  else if (ex === 'e') fixtures = [];
  else if (ex === 'f') fixtures = [pkgFixture(DEMO_SPEC, [{ name: 'DemoService soma útil', kind: 'useful' }, { name: 'DemoService x AC-1 soma nova', kind: 'crit' }])];
  else {
    const tests = ex === 'h' ? testsIn(row['relatório do portão']) : fromA;
    const byFile = new Map();
    for (const t of tests) byFile.set(t.file, [...(byFile.get(t.file) ?? []), { name: t.name, kind: 'redundant' }]);
    fixtures = [...byFile].map(([file, added]) => pkgFixture(file, added));
  }
  const files = Object.assign({ [DEMO_SPEC]: "describe('DemoService', () => {\n  it('antigo', () => {});\n});\n", 'server/package.json': '{}\n' }, ...fixtures.map((f) => f.base));
  const root = track(makeRepo(files));
  const doc = walkTo(root, 'validation', 'fix');
  for (const f of fixtures) {
    for (const [rel, text] of Object.entries(f.head)) write(root, rel, text);
    write(root, f.reportPath, f.report);
  }
  const lineA = lineOf(fromA[0].file, fromA[0].name);
  const agent = '- `server/src/demo/demo.service.spec.ts` › `DemoService outro` — achado pelo agente';
  const before = { b: lineA, c: agent }[ex] ?? NENHUM;
  if (ex !== 'g') write(root, doc, `${read(root, doc)}\n${SECTION}\n\n${before}\n`);
  commitAll(root);
  return { root, doc, lineA, agent };
}

const sectionLines = (text) => {
  const lines = text.split('\n');
  const at = lines.indexOf(SECTION);
  assert.ok(at >= 0, `${SECTION} present`);
  const rest = lines.slice(at + 1);
  const end = rest.findIndex((l) => l.startsWith('## '));
  return (end < 0 ? rest : rest.slice(0, end)).filter((l) => l.trim());
};

// Row i (title with a backtick is not nominated) is replaced by retire-pick-titulo-com-crase AC-3.
for (const row of rows22.filter((r) => r.ex !== 'i')) {
  test(`AC-22.${row.ex}: ${String(row['relatório do portão']).slice(0, 60)} · ${String(row['seção antes']).slice(0, 30)}`, () => {
    const { root, doc, lineA, agent } = docs22(row);
    const r = wf(root, ['stage', 'docs']);
    assert.equal(r.status, 0, r.stderr);
    const got = sectionLines(read(root, doc));
    const ex = row.ex;
    if (ex === 'a' || ex === 'b' || ex === 'g') assert.deepEqual(got, [lineA]);
    if (ex === 'c') assert.deepEqual(sorted(got), sorted([lineA, agent]));
    if (ex === 'd' || ex === 'e' || ex === 'f') assert.deepEqual(got, frags(row['esperado: seção depois']));
    if (ex === 'h') {
      const lines = testsIn(row['relatório do portão']).map((t) => lineOf(t.file, t.name));
      assert.deepEqual(got, [...lines].sort((p, q) => Buffer.compare(Buffer.from(p), Buffer.from(q))));
      assert.ok(got[0].includes('`server/') && got[1].includes('`socket/'));
    }
  });
}

// ------------------------------------------------------------------ R-2
// R-2: every test removed, added or changed in diff(item, base) is a test of a P-n line of the
// approved plan; anything else is reported `fora do plano: <file> › <title>`. A seeded generator
// plays random edits of a six-test file against a plan of two tests.
test('R-2: no test outside the approved plan changes without a `fora do plano` problem (seeded)', () => {
  let seed = 20261103;
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const names = ['t0', 't1', 't2', 't3', 't4', 't5'].map((n) => `${PREFIX}${n}`);
  const planned = new Set(names.slice(0, 2));
  const root = track(retireRepo({ [DEMO_SPEC]: specOf(names.map((t) => ({ t, body: '{ expect(1).toBe(1); }' }))) }));
  walkRetireTo(root, 'tests', { plan: names.slice(0, 2).map((t, i) => planLine({ id: `P-${i + 1}`, title: t })) });
  const state = stateOf(root);
  for (let n = 0; n < 12; n++) {
    const items = [];
    const outside = [];
    for (const t of names) {
      const roll = rnd();
      if (roll < 0.25) {
        if (!planned.has(t)) outside.push(t);
      } else if (roll < 0.5) {
        items.push({ t, body: '{ expect(2).toBe(2); }' });
        if (!planned.has(t)) outside.push(t);
      } else items.push({ t, body: '{ expect(1).toBe(1); }' });
    }
    if (rnd() < 0.5) {
      items.push(`${PREFIX}n${n}`);
      outside.push(`${PREFIX}n${n}`);
    }
    write(root, DEMO_SPEC, specOf(items));
    commitAll(root);
    const out = retire.retireProblems(root, state, retire.retireDeps).filter((p) => p.startsWith('fora do plano: '));
    assert.deepEqual(sorted(out), sorted(outside.map((t) => `fora do plano: ${DEMO_SPEC} › ${t}`)), `iteration ${n}`);
  }
});

// ------------------------------------------------------------------ retire-pick-titulo-com-crase AC-3
// Rows of the fix `retire-pick-titulo-com-crase`: the nominations line carries file and title in a
// variable-fence code span with a `\n` escape. Setup comes from the row's cells; the cell reader
// below is an independent CommonMark-style code span reader (never the code under test).
const rows3 = specRows('retire-pick-titulo-com-crase', 'AC-3');

// First CommonMark code span of a cell: an opening run of N backticks, the next run of exactly N
// closes it; one space on each side is stripped when both exist and the content is not all spaces.
function firstSpan(cell) {
  const s = String(cell);
  const open = s.match(/`+/);
  assert.ok(open, `code span in ${s}`);
  const n = open[0].length;
  const from = open.index + n;
  for (const m of s.slice(from).matchAll(/`+/g)) {
    if (m[0].length !== n) continue;
    let body = s.slice(from, from + m.index);
    if (body.startsWith(' ') && body.endsWith(' ') && body.trim()) body = body.slice(1, -1);
    return body;
  }
  assert.fail(`unclosed code span in ${s}`);
}

// A fixture whose spec has the old test plus one redundant test named `name` (top level `it`).
function nameFixture(file, name) {
  const pkg = file.split('/')[0];
  const rel = file.slice(pkg.length + 1);
  const srcRel = rel.replace('.spec.ts', '.ts');
  const specText = (titles) => titles.map((t) => `it(${JSON.stringify(t)}, () => {});\n`).join('');
  const tests = [{ name: 'antigo' }, { name }];
  const report = {
    schemaVersion: '2',
    thresholds: { high: 80, low: 60 },
    files: {
      [srcRel]: {
        language: 'typescript',
        source: '',
        mutants: [{ id: 'm1', mutatorName: 'ConditionalExpression', replacement: 'true', status: 'Killed', location: { start: { line: 1, column: 1 }, end: { line: 1, column: 5 } }, killedBy: ['t0', 't1'], coveredBy: ['t0', 't1'] }],
      },
    },
    testFiles: { [rel]: { tests: tests.map((t, i) => ({ id: `t${i}`, name: t.name })) } },
  };
  return {
    base: { [`${pkg}/package.json`]: '{}\n', [`${pkg}/${srcRel}`]: 'export const x = 1;\n', [file]: specText(['antigo']) },
    head: { [file]: specText(['antigo', name]) },
    reportPath: `${pkg}/reports/mutation/mutation.json`,
    report: JSON.stringify(report),
  };
}

// The doc after `stage docs`, with the gate finding `name` redundant in DEMO_SPEC and `before`
// lines already in the section.
function docs3(name, before) {
  const f = nameFixture(DEMO_SPEC, name);
  const root = track(makeRepo({ 'server/package.json': '{}\n', ...f.base }));
  const doc = walkTo(root, 'validation', 'fix');
  for (const [rel, text] of Object.entries(f.head)) write(root, rel, text);
  write(root, f.reportPath, f.report);
  write(root, doc, `${read(root, doc)}\n${SECTION}\n\n${before}\n`);
  commitAll(root);
  const r = wf(root, ['stage', 'docs']);
  assert.equal(r.status, 0, r.stderr);
  return { got: sectionLines(read(root, doc)), out: `${r.stdout}${r.stderr}`, section: read(root, doc) };
}

// A repo with the spec of one test titled `title` and an item doc (docs/fixes) holding `line`.
function nominated(title, line) {
  const root = track(makeRepo({ [DEMO_SPEC]: `it(${JSON.stringify(title)}, () => {});\n`, 'server/package.json': '{}\n' }));
  const text = `# Fix\n\n${SECTION}\n\n${line}\n`;
  write(root, 'docs/fixes/2026-11-11-demo.md', text);
  return { root, text };
}

for (const row of rows3) {
  test(`retire-pick-titulo-com-crase AC-3.${row.ex}: ${String(row['situação']).slice(0, 60)}`, () => {
    const ex = row.ex;
    const situacao = String(row['situação']);
    const semNaoIndicado = frags(row['esperado: saída'])[0];
    if (['a', 'b', 'd'].includes(ex)) {
      const first = frags(situacao)[0];
      const name = ex === 'b' ? frags(situacao).join('\n') : first.includes(' › ') ? first.split(' › ').slice(1).join(' › ') : first;
      const expected = firstSpan(row['esperado: linha na seção']).replace('`…`', `\`${DEMO_SPEC}\``);
      const { got, out } = docs3(name, NENHUM);
      assert.deepEqual(got, [expected]);
      assert.ok(!out.includes(semNaoIndicado), `no "${semNaoIndicado}" in the output`);
      const merged = retire.mergeNominations(`# Fix\n\n${SECTION}\n\n${NENHUM}\n`, [{ file: DEMO_SPEC, name }]);
      assert.deepEqual(merged.skipped, []);
      assert.deepEqual(sectionLines(merged.doc), [expected]);
    }
    if (ex === 'a') assert.ok(got3a(row).startsWith(`- \`${DEMO_SPEC}\` › \`\``), 'the title with a backtick sits in a double fence');
    if (ex === 'e') {
      const hand = firstSpan(situacao.match(/`{4}.*`{4}/)[0]).replace('`F`', `\`${DEMO_SPEC}\``);
      const name = hand.match(/› (`+) (.*) \1 —/)[2];
      const { got, out } = docs3(name, hand);
      assert.deepEqual(got, [hand]);
      assert.ok(!out.includes(semNaoIndicado));
      const merged = retire.mergeNominations(`# Fix\n\n${SECTION}\n\n${hand}\n`, [{ file: DEMO_SPEC, name }]);
      assert.deepEqual(merged.skipped, []);
      assert.deepEqual(sectionLines(merged.doc), [hand]);
    }
    if (ex === 'c' || ex === 'f') {
      const line = (ex === 'c' ? firstSpan(situacao.match(/`{4}.*`{4}/)[0]) : firstSpan(situacao.match(/`{2}.*`{2}/)[0])).replace('`F`', `\`${DEMO_SPEC}\``);
      const title = frags(row['esperado: linha na seção']).at(-1);
      const { root, text } = nominated(title, line);
      const parsed = retire.parseNominations(text);
      assert.deepEqual(parsed.problems, []);
      assert.deepEqual(parsed.entries.map((e) => [e.file, e.title]), [[DEMO_SPEC, title]]);
      assert.deepEqual(retire.nominationProblems(text), []);
      const got = retire.collectNominations(root, DEMO_SPEC);
      assert.deepEqual(got.skipped, []);
      assert.deepEqual(got.candidates.map((c) => [c.file, c.title]), [[DEMO_SPEC, title]]);
    }
    if (ex === 'g') {
      const line = firstSpan(situacao.match(/`{4}.*`{4}/)[0]).replace('`F`', `\`${DEMO_SPEC}\``);
      const { root, text } = nominated('abre e não fecha', line);
      const problem = frags(row['esperado: saída']).at(-1);
      assert.ok(retire.nominationProblems(text).includes(problem));
      assert.deepEqual(retire.collectNominations(root, DEMO_SPEC).candidates, []);
    }
  });
}
function got3a(row) {
  return firstSpan(row['esperado: linha na seção']);
}

// ------------------------------------------------------------------ retire-restore-completo AC-4, AC-6
// `check` (retireProblems) accuses a planned candidate still present with the base block and not in
// `kept` (AC-4), and a test file that differs from the base while no candidate stays out (AC-6).
// Setup is keyed by the row's `ex`; the expected accusations come from the `esperado: acusações novas`
// cell. 'nenhuma' = the new accusation text is absent (the rest of the list is not asserted).
const RRC_HARNESS = 'server/src/demo/test-utils/demo-harness.ts';
const RRC_OUTRO = 'server/src/demo/outro.service.spec.ts';
const rrcTitle = (n) => `${PREFIX}t${n}`;
const rrcSpec = (ns, { empty = [] } = {}) => specOf(ns.map((n) => ({ t: rrcTitle(n), body: empty.includes(n) ? '{}' : '{ expect(1).toBe(1); }' })));
const rrcLine = (id, n, action = 'apagar', file = DEMO_SPEC) => planLine({ id, action, file, title: rrcTitle(n) });
const NEW4 = /: no plano, presente e não mantido$/;
const NEW6 = /^difere da base sem candidato fora: /;

async function rrcProblems(root, { kept = [], verdicts = {} }) {
  const state = stateOf(root);
  const evPath = retire.retireEvidencePath(root);
  const ev = existsSync(evPath) ? JSON.parse(readFileSync(evPath, 'utf8')) : {};
  const keptRows = kept.map(([id, n]) => ({ id, key: `${DEMO_SPEC} › ${rrcTitle(n)}`, reason: 'portão' }));
  const verdictRows = Object.fromEntries(Object.entries(verdicts).map(([id, n]) => [id, { verdict: 'não reproduziu', subject: rrcTitle(n) }]));
  write(root, evPath.replace(`${root}/`, ''), JSON.stringify({ slug: 'limpa-demo', testLines: {}, ...ev, verdicts: verdictRows, kept: keptRows }));
  return retire.retireProblems(root, state, retire.retireDeps);
}

const rows4 = specRows('retire-restore-completo', 'AC-4');
const setup4 = {
  a: { plan: [rrcLine('P-1', 1), rrcLine('P-2', 2)], tree: rrcSpec([1, 3]), kept: [['P-2', 2]] },
  b: { plan: [rrcLine('P-1', 1)] },
  c: { plan: [rrcLine('P-1', 1)], kept: [['P-1', 1]] },
  d: { plan: [rrcLine('P-1', 1)], tree: rrcSpec([2, 3]), verdicts: { 'P-1': 1 } },
  e: { plan: [rrcLine('P-1', 1, 'fundir G-1'), rrcLine('P-2', 2, 'fundir G-1')] },
  f: { plan: [planLine({ id: 'P-1', action: 'harness', harness: RRC_HARNESS, file: DEMO_SPEC })] },
  g: { plan: [] },
  h: { plan: [rrcLine('P-1', 1)], verdicts: { 'P-1': 1 } },
  i: { plan: [rrcLine('P-1', 1)], tree: rrcSpec([1, 2, 3], { empty: [1] }) },
};
for (const row of rows4) {
  test(`retire-restore-completo AC-4.${row.ex}: ${String(row['plano']).slice(0, 50)} · ${String(row['arquivo atual']).slice(0, 40)}`, async () => {
    const s = setup4[row.ex];
    const root = track(retireRepo({ [DEMO_SPEC]: rrcSpec([1, 2, 3]), [RRC_HARNESS]: 'export const h = 1;\n' }));
    const doc = walkRetireTo(root, 'tests', { plan: s.plan.length ? s.plan : [rrcLine('P-1', 1)] });
    // the plan question refuses an empty plan: the line leaves the doc after the approval
    if (!s.plan.length) write(root, doc, read(root, doc).replace(/^- \*\*P-1\*\*.*\n/m, ''));
    if (s.tree) {
      write(root, DEMO_SPEC, s.tree);
      commitAll(root);
    }
    const got = (await rrcProblems(root, s)).filter((p) => NEW4.test(p));
    assert.deepEqual(sorted(got), sorted(frags(row['esperado: acusações novas'])));
  });
}

const rows6 = specRows('retire-restore-completo', 'AC-6');
const spec6 = DEMO_SPEC;
const setup6 = {
  a: { plan: [rrcLine('P-1', 1)], kept: [['P-1', 1]], apply: (r) => write(r, spec6, rrcSpec([1, 2, 3]).replace("  it('t2'", "\n  it('t2'")) },
  b: { plan: [rrcLine('P-1', 1, 'apagar', RRC_OUTRO)], apply: (r) => write(r, spec6, rrcSpec([1, 2, 3]).replace("  it('t2'", "\n  it('t2'")) },
  c: { plan: [rrcLine('P-1', 1), rrcLine('P-2', 2)], kept: [['P-2', 2]], apply: (r) => write(r, spec6, rrcSpec([2, 3]).replace("  it('t3'", "\n  it('t3'")) },
  d: { plan: [rrcLine('P-1', 1)], kept: [['P-1', 1]], apply: () => {} },
  e: { plan: [rrcLine('P-1', 1)], kept: [['P-1', 1]], apply: (r) => write(r, spec6, rrcSpec([1, 2, 3]).replace(/\n/g, '\r\n')), uncommitted: true },
  f: { plan: [rrcLine('P-1', 1)], kept: [['P-1', 1]], apply: (r) => write(r, 'docs/fixes/2026-11-01-demo.md', '# mudou\n') },
  g: { plan: [rrcLine('P-1', 1)], kept: [['P-1', 1]], apply: (r) => write(r, 'server/src/demo/novo.spec.ts', rrcSpec([1])), uncommitted: true },
  h: { plan: [1, 2, 3, 4, 5].map((n) => rrcLine(`P-${n}`, n)), kept: [1, 2, 3, 4, 5].map((n) => [`P-${n}`, n]), base: rrcSpec([1, 2, 3, 4, 5]), apply: (r) => rmSync(join(r, spec6)) },
  i: { plan: [rrcLine('P-1', 1), planLine({ id: 'P-2', action: 'harness', harness: RRC_HARNESS, file: DEMO_SPEC })], kept: [['P-1', 1]], apply: (r) => write(r, spec6, `import { h } from './test-utils/demo-harness';\n${rrcSpec([2, 3])}`) },
};
for (const row of rows6) {
  test(`retire-restore-completo AC-6.${row.ex}: ${String(row['plano']).slice(0, 50)} · ${String(row['arquivo atual']).slice(0, 40)}`, async () => {
    const s = setup6[row.ex];
    const root = track(retireRepo({ [DEMO_SPEC]: s.base ?? rrcSpec([1, 2, 3]), [RRC_OUTRO]: rrcSpec([1]), [RRC_HARNESS]: 'export const h = 1;\n' }));
    walkRetireTo(root, 'tests', { plan: s.plan });
    s.apply(root);
    if (!s.uncommitted) commitAll(root);
    const got = (await rrcProblems(root, s)).filter((p) => NEW6.test(p));
    assert.deepEqual(sorted(got), sorted(frags(row['esperado: acusações novas'])));
  });
}
