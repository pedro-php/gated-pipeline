// Feature pipeline-pl-1-33 — the pure modules behind the new pipeline checks.
// Run: node --test .claude/hooks/pl-modules.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { riskAxes, tierFor } from './risk-paths.mjs';
import { parseInterface, checkInterface } from './interface-check.mjs';
import { classifyFailure, evaluateRed } from './red-check.mjs';
import { extractSpec } from './spec-extract.mjs';
import { lensStats } from './gate-stats.mjs';
import { sourceTextHits, lensesFor, dbTestDecision, planCommands } from './gate-mechanic.mjs';

// --- AC-1 / AC-2: risk paths decide the tier and the hotfix lane -----------

test('AC-2: each risk axis is recognised from its paths', () => {
  const cases = {
    schema: 'server/prisma/schema.prisma',
    perms: 'server/src/auth/perms.guard.ts',
    money: 'server/src/custos/custos.service.ts',
    socket: 'socket/src/ws-server.ts',
    ingestion: 'server/src/chat/ingestion.service.ts',
    pipeline: '.claude/hooks/wf.mjs',
  };
  for (const [axis, file] of Object.entries(cases)) {
    assert.deepEqual(riskAxes([file], () => ''), [axis], `${file} → ${axis}`);
  }
  assert.deepEqual(riskAxes(['shared/perms.json'], () => ''), ['perms']);
  assert.deepEqual(riskAxes(['server/src/realtime/live-events.service.ts'], () => ''), ['socket']);
});

test('AC-2: concurrency is read from the changed file content, not its path', () => {
  const read = (f) => (f === 'server/src/a/a.service.ts' ? "@Cron('0 3 * * *')\nrun() {}" : 'plain()');
  assert.deepEqual(riskAxes(['server/src/a/a.service.ts'], read), ['concurrency']);
  assert.deepEqual(riskAxes(['server/src/b/b.service.ts'], read), []);
  for (const token of ['setInterval(', 'setNx(', 'FOR UPDATE', '$transaction(']) {
    assert.deepEqual(riskAxes(['x.ts'], () => token), ['concurrency'], token);
  }
});

test('AC-2: a UI-only diff is reduced; any axis makes it full', () => {
  const ui = ['frontend/src/usuario/HomePage.tsx', 'docs/features/x.md'];
  assert.deepEqual(riskAxes(ui, () => ''), []);
  assert.equal(tierFor([]), 'reduced');
  assert.equal(tierFor(['schema']), 'full');
});

// --- AC-4: the Interface section is checked against the repo ---------------

test('AC-4: parseInterface reads novo/existente lines; placeholder means none; absent means null', () => {
  const doc = '## Interface\n- novo: `fooBar`\n- existente: `BazService.qux`\n\n## Design\n';
  assert.deepEqual(parseInterface(doc), [
    { kind: 'novo', name: 'fooBar' },
    { kind: 'existente', name: 'BazService.qux' },
  ]);
  assert.deepEqual(parseInterface('## Interface\n- _(nenhum)_\n'), []);
  assert.equal(parseInterface('## Design\nnada\n'), null);
});

test('AC-4: a new name that already exists and an existing name that is absent are both refused', () => {
  const present = new Set(['alreadyThere', 'RealThing']);
  const search = (name) => present.has(name);
  const res = checkInterface(
    [
      { kind: 'novo', name: 'alreadyThere' },
      { kind: 'novo', name: 'freshName' },
      { kind: 'existente', name: 'RealThing' },
      { kind: 'existente', name: 'Ghost' },
    ],
    search,
  );
  assert.equal(res.ok, false);
  assert.deepEqual(
    res.problems.map((p) => p.name).sort(),
    ['Ghost', 'alreadyThere'],
  );
  assert.equal(checkInterface([{ kind: 'novo', name: 'freshName' }], search).ok, true);
});

test('AC-4: an existing name is looked up as its last segment when dotted', () => {
  const search = (name) => name === 'qux';
  assert.equal(checkInterface([{ kind: 'existente', name: 'BazService.qux' }], search).ok, true);
});

// --- AC-8: RED for the right reason ----------------------------------------

test('AC-8: assertion failures and NotImplemented are the right reason', () => {
  for (const msg of [
    'expect(received).toBe(expected)\n\nExpected: 2\nReceived: 1',
    'AssertionError [ERR_ASSERTION]: Expected values to be strictly equal',
    'AssertionError: expected 1 to deeply equal 2',
    'Error: NotImplemented: createInvoice',
  ]) {
    assert.equal(classifyFailure(msg), 'right', msg);
  }
});

test('AC-8: setup errors are the wrong reason', () => {
  for (const msg of [
    "Cannot find module './invoice.service' from 'invoice.spec.ts'",
    'Test suite failed to run\n  SyntaxError: Unexpected token',
    "TypeError: service.create is not a function",
    'ReferenceError: foo is not defined',
    "error TS2307: Cannot find module '../x'",
  ]) {
    assert.equal(classifyFailure(msg), 'wrong', msg);
  }
});

test('AC-8: every AC needs a test that fails for the right reason; e2e-only ACs are listed apart', () => {
  const results = [
    { name: 'AC-1: pays', status: 'failed', message: 'Expected: 2\nReceived: 1', kind: 'unit' },
    { name: 'AC-2: refunds', status: 'failed', message: "Cannot find module './r'", kind: 'unit' },
    { name: 'AC-3: legacy path still works', status: 'passed', message: '', kind: 'unit' },
    { name: 'AC-4 checkout flow', status: 'skipped', message: '', kind: 'e2e' },
  ];
  const r = evaluateRed(['AC-1', 'AC-2', 'AC-3', 'AC-4'], results);
  assert.deepEqual(r.okAcs, ['AC-1']);
  assert.deepEqual(r.wrongReason.map((w) => w.ac), ['AC-2']);
  assert.deepEqual(r.notRed, ['AC-3']);
  assert.deepEqual(r.e2eOnly, ['AC-4']);
  assert.equal(r.ok, false);
  assert.equal(evaluateRed(['AC-1'], results).ok, true);
});

// --- AC-33: judges get the spec, not the whole doc ---------------------------

test('AC-33: extractSpec keeps Especificações and Interface and drops the rest', () => {
  const doc = [
    '# Feature: x',
    '## Especificações',
    '- [ ] **AC-1** — faz X · **Falha:** não faz',
    '## Interface',
    '- novo: `x`',
    '## Validação',
    '| 1 | long round history | … |',
    '## Em resumo',
    'prose',
  ].join('\n');
  const out = extractSpec(doc);
  assert.match(out, /AC-1/);
  assert.match(out, /novo: `x`/);
  assert.doesNotMatch(out, /round history/);
  assert.doesNotMatch(out, /prose/);
});

// --- pipeline-exemplos-autonomia AC-6: the extract carries tables and rules ---

const EXTRACT_PARTS = {
  specs: [
    '## Especificações',
    '- [ ] **AC-1** — faz X · **Falha:** não faz',
    '',
    '  | ex | entrada | esperado |',
    '  |---|---|---|',
    '  | a | um | sim |',
    '',
    '### Parte B',
    '- [ ] **AC-2** — faz Y · **Falha:** não faz · **Sem tabela:** texto de UI',
  ],
  regras: ['## Regras', '- **R-1** — ∀ x: f(x) = x'],
  iface: ['## Interface', '- novo: `fooBar`'],
  perguntas: ['## Perguntas das amostras', '- E1 — borda vazia — respondida (AC-1)'],
};
const EXTRACT_NOISE = {
  design: ['## Design', 'desenho que o juiz não lê'],
  contestadas: ['## Linhas contestadas', '- `AC-1.a` — motivo da contestação'],
  validacao: ['## Validação', '| 1 | long round history | … |'],
};
const extractDoc = (order) =>
  ['# Feature: x', ...order.flatMap((k) => [...(EXTRACT_PARTS[k] || EXTRACT_NOISE[k]), ''])].join('\n');
const EXTRACT_MARKS = {
  specs: '| a | um | sim |',
  regras: '**R-1** — ∀ x: f(x) = x',
  iface: 'novo: `fooBar`',
  perguntas: 'E1 — borda vazia',
};

test('AC-6: extractSpec prints Especificações with its tables, Regras, Interface and Perguntas das amostras', () => {
  const out = extractSpec(extractDoc(['specs', 'regras', 'design', 'iface', 'validacao', 'perguntas', 'contestadas']));
  for (const title of ['Especificações', 'Regras', 'Interface', 'Perguntas das amostras']) {
    assert.match(out, new RegExp(`^## ${title}\\s*$`, 'm'), `## ${title} is printed`);
  }
  assert.ok(out.includes('  | ex | entrada | esperado |'), 'the table header');
  assert.ok(out.includes('  | a | um | sim |'), 'the table rows');
  assert.ok(out.includes('**AC-2**'), 'an AC past a ### subtitle');
  assert.ok(out.includes(EXTRACT_MARKS.regras), 'the rules reach the test-writer');
  assert.ok(out.includes(EXTRACT_MARKS.iface));
  assert.ok(out.includes(EXTRACT_MARKS.perguntas));
  assert.doesNotMatch(out, /desenho que o juiz/);
  assert.doesNotMatch(out, /round history/);
  assert.doesNotMatch(out, /motivo da contestação/);
});

test('AC-6: extractSpec keeps the sections in the order of the doc', () => {
  const orders = [
    ['specs', 'regras', 'iface', 'perguntas'],
    ['specs', 'iface', 'design', 'perguntas', 'regras'],
    ['regras', 'validacao', 'perguntas', 'specs', 'contestadas', 'iface'],
  ];
  for (const order of orders) {
    const out = extractSpec(extractDoc(order));
    const kept = order.filter((k) => EXTRACT_MARKS[k]);
    const at = kept.map((k) => out.indexOf(EXTRACT_MARKS[k]));
    assert.ok(at.every((i) => i >= 0), `${order.join(' → ')}: every kept section is printed (${at})`);
    assert.deepEqual([...at].sort((a, b) => a - b), at, `${order.join(' → ')}: printed in doc order`);
  }
});

// --- AC-22: reproduce rate per lens -----------------------------------------

test('AC-22: lensStats counts confirmed vs total findings per lens across docs', () => {
  const table = (rows) =>
    ['### Rodadas do portão', '| rodada | achado | lente | categoria | teste RED | resultado |', '|---|---|---|---|---|---|', ...rows].join('\n');
  const docs = [
    table([
      '| 1 | [major] a.ts:1 — x | concurrency | A | a.spec › x | CONFIRMED |',
      '| 1 | [minor] b.ts:2 — y | concurrency | E | — | refutado |',
      '| 1 | [major] c.ts:3 — z | depth | A | c.spec › z | CONFIRMED |',
    ]),
    table(['| 1 | [major] d.ts:4 — w | concurrency | E | — | não reproduziu |']),
  ];
  const s = lensStats(docs);
  assert.deepEqual(s.concurrency, { total: 3, confirmed: 1, rate: 1 / 3 });
  assert.deepEqual(s.depth, { total: 1, confirmed: 1, rate: 1 });
});

// --- AC-11 / AC-12 / AC-19 / AC-22: the mechanic script ----------------------

test('AC-11: added test lines that read src/ as text are hits; migration SQL is not', () => {
  const hits = sourceTextHits([
    { file: 'server/src/a/a.spec.ts', line: 3, text: "const s = readFileSync(join(__dirname, 'a.service.ts'), 'utf8');" },
    { file: 'server/src/a/b.spec.ts', line: 4, text: "readFileSync('server/src/a/b.ts')" },
    { file: 'server/src/a/c.spec.ts', line: 5, text: "readFileSync(join(root, 'prisma/migrations/2026/migration.sql'))" },
    { file: 'server/src/a/d.spec.ts', line: 6, text: 'expect(x).toBe(1)' },
    { file: 'server/src/a/e.service.ts', line: 7, text: "readFileSync('src/x.ts')" },
  ]);
  assert.deepEqual(hits.map((h) => `${h.file}:${h.line}`), ['server/src/a/a.spec.ts:3', 'server/src/a/b.spec.ts:4']);
});

test('AC-12: test:db runs when a repository changed, reachable DB or not; never "skipped: no DB"', () => {
  const repo = ['server/src/push/push-subscription.repository.ts'];
  assert.deepEqual(dbTestDecision({ files: repo, dbReachable: true }), { run: true, reason: null });
  // gate-followups AC-2/AC-3: an unreachable DB no longer skips test:db (a disposable container
  // is started, or the mechanic fails) and the 'skipped: no DB' text is never produced.
  const unreachable = dbTestDecision({ files: repo, dbReachable: false });
  assert.equal(unreachable.run, true);
  assert.notEqual(unreachable.reason, 'skipped: no DB');
  assert.deepEqual(dbTestDecision({ files: ['frontend/src/a.tsx'], dbReachable: true }), {
    run: false,
    reason: 'no repository changed',
  });
});

test('AC-19: the mechanic plans lint, build, typecheck and tests per changed package and scope', () => {
  const cmds = planCommands({ packages: ['server', 'frontend'], scope: 'specific', tests: ['server/src/a.spec.ts', 'frontend/src/b.test.tsx'] });
  const s = cmds.map((c) => c.cmd);
  assert.ok(s.includes('npm --prefix server run lint:ci'));
  assert.ok(!s.some((c) => /--prefix server run lint$/.test(c)), 'plain server lint is eslint --fix');
  assert.ok(s.includes('npm --prefix server run typecheck'));
  assert.ok(s.includes('npm --prefix frontend run lint'));
  assert.ok(s.includes('npm --prefix frontend run build'));
  assert.ok(s.some((c) => c.startsWith('npm --prefix server test -- ') && c.includes('src/a.spec.ts')));
  const none = planCommands({ packages: ['server'], scope: 'none', tests: ['server/src/a.spec.ts'] }).map((c) => c.cmd);
  assert.ok(!none.some((c) => / test/.test(c)), 'scope none runs no tests');
  assert.ok(none.includes('npm --prefix server run typecheck'));
});

test('AC-22: lenses are routed by what the diff touches; full tier adds the two Opus passes', () => {
  assert.deepEqual(lensesFor({ axes: [], files: ['frontend/src/a.tsx'], tier: 'reduced' }), ['input-validation']);
  const full = lensesFor({ axes: ['perms', 'concurrency'], files: ['server/src/a/a.controller.ts'], tier: 'full' });
  for (const l of ['tenancy-perms', 'concurrency', 'contract', 'input-validation', 'depth', 'spec-blind']) {
    assert.ok(full.includes(l), l);
  }
  const reduced = lensesFor({ axes: [], files: ['server/src/a/a.controller.ts'], tier: 'reduced' });
  assert.ok(reduced.includes('contract'));
  assert.ok(!reduced.includes('depth'));
  assert.ok(!reduced.includes('spec-blind'));
});
