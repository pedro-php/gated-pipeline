// Fix: gate-convergencia-v2 — what reaches the summary page: arid survivors,
// retries and waivers as conditions, and the fourth section
// `Achados e próximos passos` with its own budget.
// Feature: pipeline-exemplos-autonomia — AC-36 doubles the budgets (2000 for
// the three first sections, 1000 for Achados); AC-42 keeps `sem justificativa`
// for survivors in a risk-axis file only, so the fixtures here name `contaId`.
// Run: node --test .claude/hooks/gate-conv-v2-page.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, copyFileSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeRepo, mutationRepo, strykerEnv, mutantAt, wf, write, read, featureDoc, HOOKS } from './test-kit.mjs';
import { renderPage, PAGE_TEXT_MAX } from './summary-page.mjs';
import { missingProse } from './state.mjs';

const REPO = join(HOOKS, '..', '..');
const LINK = 'https://claude.ai/artifact/Fx7exampleLinkFixture0';
const ACHADOS = 'Achados e próximos passos';
const state = (root) => JSON.parse(read(root, '.claude/state/current.json') ?? 'null');
const w = (root, args, env = {}) => wf(root, args, strykerEnv(root, env));

function ok(r, what) {
  assert.equal(r.status, 0, `${what}: ${r.stderr}${r.stdout}`);
  return r;
}

const STATE = '.claude/state/current.json';
function patchState(root, fn) {
  const s = JSON.parse(read(root, STATE));
  fn(s);
  write(root, STATE, `${JSON.stringify(s, null, 2)}\n`);
}
// pipeline-exemplos-autonomia: the spec stages are not what this suite pins.
// Its fixture items are old-flow ones (no `flow` in the state); `stage` puts
// one straight at a later stage without walking specs → tests.
function oldFlow(root, stage = null) {
  patchState(root, (s) => {
    delete s.flow;
    if (stage) {
      s.stage = stage;
      s.redCheckWaived = 'fixture';
    }
  });
}

function node(root, script, args = []) {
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
  return { ...r, json };
}

function facts(root) {
  const r = node(root, 'summary-facts.mjs');
  assert.equal(r.status, 0, r.stderr);
  return r.json;
}

function withShell(root) {
  mkdirSync(join(root, 'docs', 'templates'), { recursive: true });
  copyFileSync(join(REPO, 'docs', 'templates', 'artifact-pagina.html'), join(root, 'docs', 'templates', 'artifact-pagina.html'));
  return root;
}

function page(root) {
  const out = join(mkdtempSync(join(tmpdir(), 'wt-conv2-out-')), 'resumo.html');
  const r = node(root, 'summary-page.mjs', ['--out', out]);
  assert.equal(r.status, 0, r.stderr);
  return { json: r.json, html: readFileSync(out, 'utf8') };
}

// What a reader sees (same rule as resumo-tres-secoes.test.mjs).
function visible(html) {
  return html
    .replace(/<title>[\s\S]*?<\/title>/g, ' ')
    .replace(/<style>[\s\S]*?<\/style>/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
}
const len = (s) => Array.from(s).length;
const h2s = (html) => [...html.matchAll(/<h2[^>]*>([\s\S]*?)<\/h2>/g)].map((m) => m[1].replace(/<[^>]+>/g, '').trim());
function sectionOf(html, title) {
  const i = html.indexOf(`>${title}</h2>`);
  assert.ok(i !== -1, `section ${title} not found`);
  const next = html.indexOf('<h2', i + 1);
  return html.slice(i + 1, next === -1 ? undefined : next);
}
// Everything before the Achados heading: the three sections under PAGE_TEXT_MAX.
function firstThree(html) {
  const i = html.indexOf(`>${ACHADOS}</h2>`);
  assert.ok(i !== -1, `section ${ACHADOS} not found`);
  return html.slice(0, html.lastIndexOf('<h2', i));
}
const stripTime = (h) => h.replace(/<time[^>]*>[\s\S]*?<\/time>/g, '<time/>');

const PROSE = `
## Em resumo
O portão passa a provar o conserto antes da rodada.

## O que mudou
- o consertador roda o Stryker antes de abrir a rodada

## Pré-mortem
- premutate lento → rodada atrasa

## Reversão
- **Sinal:** ROUND CAP em itens pequenos
- **Limiar:** 2 seguidos
`;

// ---------------------------------------------------------------------- AC-9

const SERVICE = [
  'export class S {', // 1
  '  constructor(private readonly logger: { debug: (m: object) => void }) {}', // 2
  '  run(a: number, contaId?: string) {', // 3 — `contaId`: axis perms (AC-42)
  '    this.logger.debug({', // 4
  '      msg: "run",', // 5
  '      big: a > 10,', // 6
  '    });', // 7
  '    return a > 10;', // 8
  '  }', // 9
  '}', // 10
  '',
].join('\n');

test('gate-conv-v2 AC-9: a survivor on an arid line is not "sem justificativa"; one on a plain line is', () => {
  const root = makeRepo({ 'server/src/s.ts': 'export {};\n' });
  const started = ok(node(root, 'wf.mjs', ['start', 'x', 'fix', 'auto']), 'start');
  write(root, started.json?.artifacts?.doc ?? 'docs/fixes/x.md', `# Fix: x\n\n## Validação\n- Resultado: PASS\n${PROSE}`);
  write(root, 'server/src/s.ts', SERVICE);
  const report = (line) =>
    JSON.stringify({ files: { 'src/s.ts': { mutants: [mutantAt(line, 'Survived', 'EqualityOperator', 'a >= 10')] } } });

  write(root, 'server/reports/mutation/mutation.json', report(6));
  const arid = facts(root);
  assert.ok(!(arid.decision?.conditions ?? []).some((c) => /sem justificativa/.test(c)), JSON.stringify(arid.decision));

  write(root, 'server/reports/mutation/mutation.json', report(8));
  const plain = facts(root);
  assert.ok((plain.decision?.conditions ?? []).some((c) => /sem justificativa/.test(c)), JSON.stringify(plain.decision));
  rmSync(root, { recursive: true, force: true });
});

// --------------------------------------------------------------------- AC-11

test('gate-conv-v2 AC-11: each retry and each premutate waiver becomes its own page condition', () => {
  const root = mutationRepo({ 'server/src/a.ts': 'export const a = 1; // contaId\n' });
  const started = ok(w(root, ['start', 'x', 'fix', 'auto']), 'start');
  write(root, started.json?.artifacts?.doc ?? 'docs/fixes/x.md', featureDoc());
  oldFlow(root, 'implementation');
  ok(w(root, ['model', 'preflight', 'fixture-model']), 'model preflight');

  // No test guards a.ts: every premutate has a NoTest survivor (exit 1).
  write(root, 'server/src/a.ts', 'export const a = 1; // contaId\nexport const z = 2;\n');
  assert.equal(w(root, ['round', 'premutate']).status, 1);
  ok(w(root, ['stage', 'validation', '--survivors', 'teste vem na rodada 1']), 'stage validation --survivors');
  ok(w(root, ['round', 'start']), 'round 1');
  ok(w(root, ['round', 'retry', 'registry fora do ar']), 'round retry');
  write(root, 'server/src/a.ts', 'export const a = 1; // contaId\nexport const z = 2;\nexport const y = 3;\n');
  assert.equal(w(root, ['round', 'premutate']).status, 1);
  ok(w(root, ['round', 'start', '--survivors', 'sobrevivente de UI na rodada 2']), 'round 2');

  const conditions = facts(root).decision?.conditions ?? [];
  const want = [
    'rodada 1 re-executada por falha de infraestrutura: registry fora do ar',
    'mutantes sobreviventes aceitos na abertura da rodada 1: teste vem na rodada 1',
    'mutantes sobreviventes aceitos na abertura da rodada 2: sobrevivente de UI na rodada 2',
  ];
  for (const c of want) assert.ok(conditions.includes(c), `${c} not in ${JSON.stringify(conditions)}`);
  rmSync(root, { recursive: true, force: true });
});

// --------------------------------------------------------------------- AC-14

function baseFacts(over = {}) {
  const base = {
    item: 'x',
    type: 'fix',
    created: '2026-09-24',
    title: 'x',
    doc: 'docs/fixes/x.md',
    base: { ref: 'development' },
    stamp: { branch: 'work', head: 'abc1234', dirty: false, merged: false, generatedAt: '2026-09-24T00:00:00.000Z' },
    decision: { verdict: 'MERGE', action: 'mergear em `development`', reasons: [], conditions: [] },
    gate: { verdict: 'PASS', tier: 'reduced', scope: 'specific', rounds: 1, roundCap: 3, rows: [] },
    deltas: { testFilesAdded: 1, testFilesChanged: 0, testCasesAdded: 1, testCasesRemoved: 0 },
    acEvidence: [],
    integrity: { weakenedTests: [], focusSkips: [], mutation: null, escapes: { specPageWaived: null } },
    risk: { tags: [], migrations: [] },
    readingGuide: [],
    doubts: { refuted: [], notReproduced: [], notTested: [] },
    visual: { frontendTouched: false, candidates: [] },
    prose: {
      summary: 'Resumo curto do item.',
      changed: ['Primeira mudança'],
      visual: { images: [], declared: null },
      premortem: [],
      rollback: { signal: null, threshold: null },
      notTested: [],
      decisions: [],
    },
    diff: { files: [], totals: { files: 0 } },
    e2e: null,
    deferred: [],
    missing: [],
  };
  return { ...base, ...over, decision: { ...base.decision, ...(over.decision ?? {}) }, prose: { ...base.prose, ...(over.prose ?? {}) } };
}

test('gate-conv-v2 AC-14: the page has a fourth section, Achados e próximos passos, after O que mudou', () => {
  const html = renderPage(baseFacts(), '');
  assert.deepEqual(h2s(html), ['Decisão', 'Em resumo', 'O que mudou', ACHADOS]);
});

test('AC-36: ACHADOS_TEXT_MAX is 1000 and the three first sections get PAGE_TEXT_MAX 2000', async () => {
  const m = await import(join(HOOKS, 'summary-page.mjs'));
  assert.equal(m.ACHADOS_TEXT_MAX, 1000);
  assert.equal(PAGE_TEXT_MAX, 2000);
  const huge = baseFacts({
    decision: {
      verdict: 'MERGE COM CONDIÇÕES',
      action: `conferir: ${'ação '.repeat(80)}`,
      reasons: Array.from({ length: 12 }, (_, i) => `motivo ${i} ${'x'.repeat(80)}`),
      conditions: Array.from({ length: 12 }, (_, i) => `condição ${i} ${'y'.repeat(80)}`),
    },
    prose: { summary: 'resumo '.repeat(150).trim(), changed: Array.from({ length: 10 }, (_, i) => `mudança ${i} ${'z'.repeat(120)}`) },
  });
  const html = renderPage(huge, '');
  const three = len(visible(firstThree(html)));
  assert.ok(three <= 2000, String(three));
  assert.ok(three > 1000, `the doubled budget is real room, not only a constant: ${three}`);
  assert.ok(len(visible(sectionOf(html, ACHADOS))) <= 1000);
});

const TABLE = `
## Validação
- Resultado: PASS

### Rodadas do portão

| rodada | achado | lente | categoria | teste RED | resultado |
|---|---|---|---|---|---|
| 1 | [major] a.ts:1 — perde dado | adversarial | A | a.spec.ts › x | CONFIRMED |
| 1 | [minor] b.ts:2 — texto | contract | G | — | adiado |
| 1 | [major] c.ts:3 — corrida | concurrency | A | — | em aberto |
| 1 | [major] d.ts:4 — juiz errou | adversarial | E | — | refutado |
`;

test('gate-conv-v2 AC-14: the first item is the generated gate line, then the doc bullets; the CLI reports findingsTextLength', () => {
  const root = withShell(mutationRepo({ 'notes.txt': 'one\n' }));
  const started = ok(w(root, ['start', 'x', 'fix', 'auto']), 'start');
  const achados = `\n## ${ACHADOS}\n- rodar o premutate antes de abrir a rodada 2\n- medir o tempo do Stryker no CI\n`;
  write(root, started.json?.artifacts?.doc ?? 'docs/fixes/x.md', featureDoc({ extra: `${TABLE}${PROSE}${achados}` }));
  oldFlow(root, 'implementation');
  ok(w(root, ['model', 'preflight', 'fixture-model']), 'model preflight');
  ok(w(root, ['round', 'premutate']), 'round premutate');
  ok(w(root, ['stage', 'validation']), 'stage validation');
  ok(w(root, ['round', 'start']), 'round start');
  ok(w(root, ['round', 'retry', 'timeout do registry']), 'round retry');

  const { json, html } = page(root);
  const sec = sectionOf(html, ACHADOS);
  assert.equal(
    visible(sec),
    `${ACHADOS} Portão: rodada 1/3 · 1 confirmado(s) · 2 adiado(s) · 1 retry(s) ` +
      'rodar o premutate antes de abrir a rodada 2 medir o tempo do Stryker no CI'
  );
  assert.equal(json?.findingsTextLength, len(visible(sec)));
  assert.ok(!(json?.truncated ?? []).includes(ACHADOS), JSON.stringify(json?.truncated));
  assert.equal(json?.textLength, len(visible(firstThree(html))), 'textLength still measures the three first sections');
  rmSync(root, { recursive: true, force: true });
});

function itemWithAchados(bullets) {
  const root = withShell(makeRepo());
  const started = ok(node(root, 'wf.mjs', ['start', 'x', 'fix', 'auto']), 'start');
  const section = bullets.length ? `\n## ${ACHADOS}\n${bullets.map((b) => `- ${b}`).join('\n')}\n` : '';
  write(root, started.json?.artifacts?.doc ?? 'docs/fixes/x.md', `# Fix: x\n\n## Validação\n- Resultado: PASS\n${PROSE}${section}`);
  return root;
}

test('AC-36: long Achados are cut by priority to 1000 characters with …, and the three first sections do not move', () => {
  const long = Array.from({ length: 20 }, (_, i) => `achado ${i} ${'w'.repeat(90)}`);
  const cutRoot = itemWithAchados(long);
  const cut = page(cutRoot);
  const sec = sectionOf(cut.html, ACHADOS);
  assert.ok(len(visible(sec)) <= 1000, String(len(visible(sec))));
  assert.ok(len(visible(sec)) > 500, `Achados past the old 500 are shown: ${len(visible(sec))}`);
  assert.ok(visible(sec).includes('achado 5 w'), 'a bullet the 500 budget used to drop is on the page');
  assert.match(visible(sec), /…$/);
  // The gate line whole, then the first bullet still with text.
  assert.match(visible(sec), /^Achados e próximos passos Portão: rodada \S+\/3 · 0 confirmado\(s\) · 0 adiado\(s\) · 0 retry\(s\) achado 0 w/);
  assert.ok((cut.json?.truncated ?? []).includes(ACHADOS), JSON.stringify(cut.json?.truncated));
  assert.equal(cut.json?.findingsTextLength, len(visible(sec)));

  const shortRoot = itemWithAchados(['um achado curto']);
  const short = page(shortRoot);
  assert.equal(stripTime(firstThree(cut.html)), stripTime(firstThree(short.html)), 'Achados never eat the budget of the decision');
  rmSync(cutRoot, { recursive: true, force: true });
  rmSync(shortRoot, { recursive: true, force: true });
});

// --------------------------------------------------------------------- AC-15

const DOC_WITH = (achados) => `# Fix: x\n${PROSE}${achados}\n## Resumo publicado\n- ${LINK}\n`;

test('gate-conv-v2 AC-15: missingProse asks for Achados e próximos passos bullets; placeholders do not count', () => {
  const label = `## ${ACHADOS}`;
  assert.ok(missingProse(DOC_WITH('')).includes(label), JSON.stringify(missingProse(DOC_WITH(''))));
  const placeholders = `\n## ${ACHADOS}\n<!-- até 500 caracteres -->\n- <achado ou próximo passo>\n- _(nenhum)_\n`;
  assert.ok(missingProse(DOC_WITH(placeholders)).includes(label), JSON.stringify(missingProse(DOC_WITH(placeholders))));
  assert.ok(!missingProse(DOC_WITH(`\n## ${ACHADOS}\n- medir o Stryker no CI\n`)).includes(label));
});

test('gate-conv-v2 AC-15: finish refuses without Achados bullets, naming the section; the page shows faltando', () => {
  const root = withShell(makeRepo());
  const started = ok(node(root, 'wf.mjs', ['start', 'x', 'fix', 'auto']), 'start');
  const doc = started.json?.artifacts?.doc ?? 'docs/fixes/x.md';
  oldFlow(root);
  write(root, doc, DOC_WITH(''));
  const { html } = page(root);
  assert.match(sectionOf(html, ACHADOS), /faltando/);

  const refused = node(root, 'wf.mjs', ['finish']);
  assert.equal(refused.status, 1, refused.stdout);
  assert.ok(refused.stderr.includes(`## ${ACHADOS}`), refused.stderr);
  assert.equal(state(root)?.item, 'x', 'refusing does not archive');

  write(root, doc, DOC_WITH(`\n## ${ACHADOS}\n- medir o Stryker no CI\n`));
  const done = node(root, 'wf.mjs', ['finish']);
  assert.equal(done.status, 0, done.stderr);
  rmSync(root, { recursive: true, force: true });
});
