// Feature agent-split-token-cut — the run-split plan and the spec slice.
//   AC-6   wf.mjs lots <role> <plan.json> validates (validateLots) and records state.lots[role]
//   AC-7   stage implementation / validation demand the plan and revalidate it
//   AC-8   spec-extract.mjs <doc> --ac … [--rules …] prints one run's slice
//   AC-13  summary-facts exposes `lots`; the summary page shows `Plano de runs:` per role
//   R-3    ∀ accepted plan, ∀ AC: the union of the runs' slices holds the AC exactly once
//
// Runners over the approved rows (spec-rows/agent-split-token-cut.json).
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/agent-split-lots.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HOOKS, makeRepo, wf, write, read, walkTo, approveSpec, preValidation, SPEC_PAGE } from './test-kit.mjs';
import { validateLots } from './lots.mjs';
import { extractSpec } from './spec-extract.mjs';
import { visibleText } from './summary-page.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');

const REPO = join(HOOKS, '..', '..');
const STATE = join('.claude', 'state', 'current.json');
const ENV = { ...process.env, CLAUDE_CODE_SESSION_ID: 's-1' };

const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});
const temp = (files = {}) => {
  const root = makeRepo(files);
  temps.push(root);
  return root;
};
const scratch = () => {
  const d = mkdtempSync(join(tmpdir(), 'wt-lots-'));
  temps.push(d);
  return d;
};

// The code spans of a table cell, in order.
const spans = (cell) => [...String(cell).matchAll(/`([^`]*)`/g)].map((m) => m[1]);

const readState = (root) => JSON.parse(read(root, STATE));
function patchState(root, fn) {
  const state = readState(root);
  fn(state);
  write(root, STATE, JSON.stringify(state, null, 2) + '\n');
}

// ------------------------------------------------------------ fixture spec
// The spec the AC-6 table names: AC-1..AC-4 and R-1.

const SPEC_ACS = ['AC-1', 'AC-2', 'AC-3', 'AC-4'];
const SPEC_RULES = ['R-1'];

function lotsDoc() {
  return [
    '# Feature: x',
    '',
    '## Especificações',
    '**Objetivo / valor para o usuário:** fixture de divisão em runs',
    '',
    '**Critérios de aceitação**',
    ...SPEC_ACS.map((id) => `- [ ] **${id}** — faz ${id} · **Sem tabela:** fixture sem exemplos · **Falha:** ${id} não acontece`),
    '',
    '## Regras',
    ...SPEC_RULES.map((id) => `- **${id}** — ∀ entrada: a propriedade ${id} vale`),
    '',
    '## Interface',
    '- _(nenhum)_',
    '',
    '## Perguntas das amostras',
    '- _(nenhuma)_',
    '',
    '## Spec publicada',
    `- ${SPEC_PAGE}`,
    '',
  ].join('\n');
}

const run = (id, acs, rules = ['R-1'], mode = 'parallel', packages = ['.claude']) => ({ id, acs, rules, packages, mode });
const VALID_PLAN = () => [run('L1', ['AC-1', 'AC-2']), run('L2', ['AC-3', 'AC-4'])];

// `wf.mjs lots <role>` over a plan written to a file outside the repo (a new
// untracked file inside it would enter the diff the stage checks read).
function lots(root, role, plan, { raw = null } = {}) {
  const file = join(scratch(), 'plan.json');
  writeFileSync(file, raw ?? JSON.stringify(plan, null, 2));
  return wf(root, ['lots', role, file]);
}

// Start item `x` of `type` with the AC-1..AC-4/R-1 doc and walk it to `stage`
// ('specs' | 'tests' | 'implementation'). The test-writer plan is offered on
// the way to implementation without asserting it: the stage move is what
// must pass (it demands that plan once AC-7 holds).
function walkLots(root, stage, type = 'feature', { dropFlow = false } = {}) {
  const started = wf(root, ['start', 'x', type]);
  assert.equal(started.status, 0, `wf start x ${type}: ${started.stderr}`);
  const doc = started.json?.artifacts?.doc;
  assert.ok(doc, 'wf start names the item doc');
  write(root, doc, lotsDoc());
  if (stage === 'specs') return doc;
  approveSpec(root);
  const t = wf(root, ['stage', 'tests']);
  assert.equal(t.status, 0, `wf stage tests: ${t.stderr}`);
  if (dropFlow) patchState(root, (s) => delete s.flow);
  if (stage === 'tests') return doc;
  lots(root, 'test-writer', VALID_PLAN());
  const i = wf(root, ['stage', 'implementation', '--no-red-check', 'fixture without tests']);
  assert.equal(i.status, 0, `wf stage implementation: ${i.stderr}`);
  return doc;
}

// ---------------------------------------------------------------------- AC-6

// The plan notation of the AC-6 table → { plan } or { raw } (unparseable file).
function expandAcs(tok) {
  const range = tok.match(/^AC-(\d+)\.\.AC-(\d+)$/);
  if (!range) return [tok];
  const out = [];
  for (let n = Number(range[1]); n <= Number(range[2]); n += 1) out.push(`AC-${n}`);
  return out;
}

function parseRun(part) {
  const m = part.match(/^(\S+?)\{(.*)\}(.*)$/);
  assert.ok(m, `AC-6: a run "<id>{…}" in the row: ${part}`);
  const r = { id: m[1], acs: [], rules: [], packages: ['.claude'], mode: 'parallel' };
  for (const raw of m[2].split(',')) {
    const tok = raw.trim();
    let mm;
    if (/^AC-\d+(\.\.AC-\d+)?$/.test(tok)) r.acs.push(...expandAcs(tok));
    else if (/^R-\d+$/.test(tok)) r.rules.push(tok);
    else if (tok === 'acs vazio') r.acs = [];
    else if (tok === 'parallel' || /^after:\S+$/.test(tok)) r.mode = tok;
    else if ((mm = tok.match(/^mode `([^`]+)`$/))) r.mode = mm[1];
    else if ((mm = tok.match(/^packages `([^`]+)`$/))) r.packages = JSON.parse(mm[1]);
    else assert.fail(`AC-6: unknown plan token "${tok}" in ${part}`);
  }
  return { run: r, note: m[3].trim() };
}

function planOf(cell) {
  const c = String(cell).trim();
  if (c === '`[]`') return { plan: [] };
  if (/não é JSON/.test(c)) return { raw: 'isto não é { JSON' };
  if (c === 'plano válido') return { plan: VALID_PLAN() };
  const many = c.match(/^(\d+) runs$/);
  if (many) {
    // n runs that cover the spec: AC-n in Ln, R-1 in every run.
    const n = Number(many[1]);
    return { plan: Array.from({ length: n }, (_, i) => run(`L${i + 1}`, SPEC_ACS[i] ? [SPEC_ACS[i]] : [])) };
  }
  if (/id duplicado/.test(c)) return { plan: [run('L1', ['AC-1', 'AC-2']), run('L1', ['AC-3', 'AC-4'])] };
  const badId = c.match(/^id `([^`]+)`/);
  if (badId) return { plan: [run(badId[1], [...SPEC_ACS])] };
  const plan = [];
  for (const part of c.split(' · ')) {
    const { run: r, note } = parseRun(part);
    plan.push(r);
    const owner = note.match(/^\((R-\d+) em (\S+)\)$/);
    if (owner) {
      const target = plan.find((p) => p.id === owner[2]);
      assert.ok(target, `AC-6: the note names a run of the plan: ${note}`);
      target.rules.push(owner[1]);
    } else {
      assert.ok(note === '' || /^sem R-\d+$/.test(note), `AC-6: unknown note "${note}"`);
    }
  }
  return { plan };
}

function roleStageOf(cell) {
  const m = String(cell).match(/^(implementer|test-writer) \/ (\w+)$/);
  assert.ok(m, `AC-6: a "<role> / <stage>" cell: ${cell}`);
  return { role: m[1], stage: m[2] };
}

function verdictOf(cell) {
  const c = String(cell);
  if (/^gravado, exit 0$/.test(c)) return { ok: true, exit: 0 };
  const m = c.match(/^recusa `([^`]+)`, exit (\d+)$/);
  assert.ok(m, `AC-6: an esperado cell: ${c}`);
  return { ok: false, message: m[1], exit: Number(m[2]) };
}

for (const row of specRows('agent-split-token-cut', 'AC-6')) {
  const cell = row['plano (spec com AC-1..AC-4 e R-1)'];
  test(`AC-6.${row.ex}: ${cell} as ${row['papel / estágio']} → ${row['esperado']}`, () => {
    const { role, stage } = roleStageOf(row['papel / estágio']);
    const { plan, raw } = planOf(cell);
    const want = verdictOf(row['esperado']);

    const root = temp();
    walkLots(root, stage);
    assert.equal(readState(root).stage, stage, `the item sits in ${stage}`);
    const before = readState(root).lots?.[role];

    const r = lots(root, role, plan, { raw });
    assert.equal(r.status, want.exit, `wf lots ${role}: exit (stderr: ${r.stderr})`);
    const stored = readState(root).lots?.[role];
    if (want.ok) {
      assert.deepEqual(stored, plan, `state.lots[${role}] holds the plan`);
    } else {
      assert.ok(r.stderr.includes(want.message), `stderr names "${want.message}": ${r.stderr}`);
      assert.deepEqual(stored, before, 'a refused plan is not recorded');
    }

    if (plan === undefined) return; // unreadable file: only the CLI reads files
    let verdict;
    assert.doesNotThrow(() => {
      verdict = validateLots(plan, { acs: SPEC_ACS, rules: SPEC_RULES, role, stage });
    }, 'validateLots never throws');
    if (want.ok) {
      assert.deepEqual(verdict, { ok: true });
    } else {
      assert.equal(verdict?.ok, false, 'validateLots refuses');
      assert.ok(String(verdict.error).includes(want.message), `validateLots error names "${want.message}": ${verdict.error}`);
    }
  });
}

test('AC-6: validateLots never throws — any input returns { ok: true } or { ok: false, error }', () => {
  const ctx = { acs: SPEC_ACS, rules: SPEC_RULES, role: 'implementer', stage: 'implementation' };
  const junk = [
    undefined,
    null,
    0,
    'L1',
    {},
    [null],
    [1, 2],
    [{}],
    [{ id: 5, acs: 'AC-1', rules: null, packages: '.claude', mode: 7 }],
    [{ id: 'L1', acs: [null], rules: [{}], packages: [3], mode: 'after:' }],
    [run('L1', ['AC-1', 'AC-2', 'AC-3', 'AC-4'], ['R-1'], 'after:L1')],
  ];
  for (const plan of junk) {
    let verdict;
    assert.doesNotThrow(() => {
      verdict = validateLots(plan, ctx);
    }, `validateLots(${JSON.stringify(plan)})`);
    assert.equal(verdict?.ok, false, `refuses ${JSON.stringify(plan)}`);
    assert.equal(typeof verdict.error, 'string');
    assert.ok(verdict.error.length > 0, 'the refusal carries a reason');
  }
  for (const badCtx of [undefined, null, {}, { acs: null, rules: 'R-1' }]) {
    assert.doesNotThrow(() => validateLots(VALID_PLAN(), badCtx), `ctx ${JSON.stringify(badCtx)}`);
  }
});

test('AC-6: a new plan for the role replaces the previous one', () => {
  const root = temp();
  walkLots(root, 'implementation');
  const first = VALID_PLAN();
  const second = [run('A', ['AC-1', 'AC-3']), run('B', ['AC-2', 'AC-4'], ['R-1'], 'after:A')];
  const r1 = lots(root, 'implementer', first);
  assert.equal(r1.status, 0, r1.stderr);
  assert.deepEqual(readState(root).lots?.implementer, first);
  const r2 = lots(root, 'implementer', second);
  assert.equal(r2.status, 0, r2.stderr);
  assert.deepEqual(readState(root).lots?.implementer, second, 'the second plan replaced the first');
});

test('AC-6: only ids and names reach the state — no free text from the plan file', () => {
  const root = temp();
  walkLots(root, 'implementation');
  const plan = VALID_PLAN().map((r) => ({ ...r, note: 'texto livre do orquestrador' }));
  const r = lots(root, 'implementer', plan);
  const stored = readState(root).lots?.implementer;
  // Either the extra field is dropped, or the plan is refused naming it.
  if (r.status === 0) {
    assert.deepEqual(stored, VALID_PLAN(), 'only { id, acs, rules, packages, mode } are stored');
  } else {
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.stderr, /\bnote\b/, `the refusal names the unknown field: ${r.stderr}`);
    assert.equal(stored, undefined, 'nothing stored on refusal');
  }
  assert.ok(!read(root, STATE).includes('texto livre'), 'the free text never reaches the state');
});

// ---------------------------------------------------------------------- AC-7

function itemOf(cell) {
  const c = String(cell);
  if (c === 'feature' || c === 'fix' || c === 'hotfix') return { type: c, dropFlow: false };
  if (/^feature sem `flow: 2`$/.test(c)) return { type: 'feature', dropFlow: true };
  return assert.fail(`AC-7: unknown item type ${c}`);
}

for (const row of specRows('agent-split-token-cut', 'AC-7')) {
  test(`AC-7.${row.ex}: ${row['tipo do item']} ${row.movimento} with plan ${row['plano gravado']} → ${row['esperado']}`, () => {
    const { type, dropFlow } = itemOf(row['tipo do item']);
    const [move] = spans(row.movimento);
    assert.ok(move === 'stage implementation' || move === 'stage validation', `AC-7: a stage move: ${row.movimento}`);
    const recorded = String(row['plano gravado']);
    const root = temp();

    let r;
    if (type === 'hotfix') {
      assert.equal(move, 'stage validation', 'AC-7: a hotfix moves to validation');
      walkTo(root, 'implementation', 'hotfix');
      r = wf(root, ['stage', 'validation']);
    } else if (move === 'stage implementation') {
      walkLots(root, 'tests', type, { dropFlow });
      if (/^`lots\.test-writer` presente$/.test(recorded)) {
        const l = lots(root, 'test-writer', VALID_PLAN());
        assert.equal(l.status, 0, `wf lots test-writer: ${l.stderr}`);
      } else {
        assert.equal(recorded, 'ausente', `AC-7: unknown plan cell ${recorded}`);
      }
      r = wf(root, ['stage', 'implementation', '--no-red-check', 'fixture without tests']);
    } else {
      walkLots(root, 'implementation', type, { dropFlow });
      const empty = recorded.match(/^`lots\.(implementer)` gravado `\[\]`$/);
      if (empty) patchState(root, (s) => (s.lots = { ...(s.lots ?? {}), [empty[1]]: [] }));
      else assert.equal(recorded, 'ausente', `AC-7: unknown plan cell ${recorded}`);
      r = wf(root, preValidation((args) => wf(root, args)));
    }

    const esperado = String(row['esperado']);
    const refusal = esperado.match(/^recusa `([^`]+)`$/);
    if (refusal) {
      assert.notEqual(r.status, 0, `${move} is refused (stdout: ${r.stdout})`);
      assert.ok(r.stderr.includes(refusal[1]), `stderr names "${refusal[1]}": ${r.stderr}`);
      return;
    }
    assert.ok(/^(segue para as demais checagens|não recusa por isso)$/.test(esperado), `AC-7: unknown esperado ${esperado}`);
    assert.ok(!/sem plano de runs/.test(r.stderr), `not refused for the plan: ${r.stderr}`);
    assert.equal(r.status, 0, `${move} passes the remaining checks: ${r.stderr}`);
  });
}

// ---------------------------------------------------------------------- AC-8

// A spec with AC-1..AC-3 (each with its own table), R-1/R-2, an Interface and
// sample questions — every piece carries a marker of its own.
const SLICE = {
  acs: {
    'AC-1': { text: 'criterio-alfa', row: 'linha-alfa' },
    'AC-2': { text: 'criterio-beta', row: 'linha-beta' },
    'AC-3': { text: 'criterio-gama', row: 'linha-gama' },
  },
  rules: { 'R-1': 'regra-um-marcador', 'R-2': 'regra-dois-marcador' },
  questions: { 'AC-1': 'pergunta-alfa', 'AC-2': 'pergunta-beta', 'AC-3': 'pergunta-gama', none: 'pergunta-geral' },
};

function sliceDoc() {
  const lines = [
    '# Feature: fatia de spec',
    '',
    '## Especificações',
    '**Objetivo / valor para o usuário:** objetivo-marcador',
    '',
    '**Critérios de aceitação**',
    '',
  ];
  for (const [id, { text, row }] of Object.entries(SLICE.acs)) {
    lines.push(`- [ ] **${id}** — ${text} · **Falha:** nada acontece`, '');
    lines.push('  | ex | entrada | esperado |', '  |---|---|---|', `  | a | ${row} | ok |`, '');
  }
  lines.push('**Escopo:** dentro — fixture · fora — nada', '', '## Regras');
  for (const [id, text] of Object.entries(SLICE.rules)) lines.push(`- **${id}** — ${text}`);
  lines.push('', '## Interface', '- novo: `interfaceMarcadorUm`', '- existente: `interfaceMarcadorDois`', '', '## Perguntas das amostras');
  for (const [id, text] of Object.entries(SLICE.questions)) {
    lines.push(id === 'none' ? `- ${text} sem critério — **respondida:** sim` : `- ${text} sobre ${id} — **respondida:** sim`);
  }
  lines.push('');
  return lines.join('\n');
}

function extract(docAbs, flags, root = REPO) {
  return spawnSync('node', [join(root, '.claude', 'hooks', 'spec-extract.mjs'), docAbs, ...flags], { encoding: 'utf8', env: ENV });
}

function flagsOf(cell) {
  const c = String(cell);
  if (c === '(nenhuma)') return [];
  const [f] = spans(c);
  assert.ok(f, `AC-8: a flags cell: ${c}`);
  return f.split(' ');
}

const ALL_ACS = Object.keys(SLICE.acs);
const ALL_RULES = Object.keys(SLICE.rules);

for (const row of specRows('agent-split-token-cut', 'AC-8')) {
  test(`AC-8.${row.ex}: spec-extract ${row.flags} → ACs ${row['esperado: ACs na saída']} · Regras ${row['esperado: Regras na saída']}`, () => {
    const root = temp();
    const doc = sliceDoc();
    const docAbs = write(root, 'docs/features/2026-10-14-fatia.md', doc);
    const flags = flagsOf(row.flags);
    const r = extract(docAbs, flags, root);
    const acsCell = String(row['esperado: ACs na saída']);
    const rulesCell = String(row['esperado: Regras na saída']);

    if (acsCell === '—') {
      assert.equal(r.status, 1, `exit 1 (stdout: ${r.stdout})`);
      const [msg] = spans(rulesCell);
      if (msg) assert.ok(r.stderr.includes(msg), `stderr names "${msg}": ${r.stderr}`);
      else {
        assert.match(rulesCell, /uso no stderr/);
        assert.match(r.stderr, /uso|usage/i, 'the usage goes to stderr');
        assert.match(r.stderr, /--ac/, 'the usage names --ac');
      }
      return;
    }

    assert.equal(r.status, 0, r.stderr);
    const out = r.stdout;
    const wantAcs = acsCell === 'todos' ? ALL_ACS : acsCell.match(/AC-\d+/g);
    const wantRules = rulesCell === 'todas' ? ALL_RULES : rulesCell === 'nenhuma' ? [] : rulesCell.match(/R-\d+/g);
    assert.ok(wantAcs?.length, `AC-8: ACs in the row: ${acsCell}`);

    if (flags.length === 0) assert.equal(out, extractSpec(doc), 'without flags the output is today’s');
    assert.ok(out.includes('# Feature: fatia de spec'), 'the doc title');
    assert.ok(out.includes('objetivo-marcador'), 'the **Objetivo** of ## Especificações');
    for (const id of ALL_ACS) {
      const { text, row: tableRow } = SLICE.acs[id];
      const on = wantAcs.includes(id);
      assert.equal(out.includes(`**${id}**`), on, `${id} line ${on ? 'present' : 'absent'}`);
      assert.equal(out.includes(text), on, `${id} text ${on ? 'present' : 'absent'}`);
      assert.equal(out.includes(tableRow), on, `${id} table ${on ? 'present' : 'absent'}`);
    }
    for (const id of ALL_RULES) {
      const on = wantRules.includes(id);
      assert.equal(out.includes(SLICE.rules[id]), on, `${id} ${on ? 'present' : 'absent'}`);
    }
    assert.ok(out.includes('interfaceMarcadorUm') && out.includes('interfaceMarcadorDois'), '## Interface whole');
    for (const [id, marker] of Object.entries(SLICE.questions)) {
      const on = id === 'none' || wantAcs.includes(id);
      assert.equal(out.includes(marker), on, `sample question citing ${id} ${on ? 'present' : 'absent'}`);
    }
  });
}

// ----------------------------------------------------------------------- R-3

// Deterministic PRNG: a failing seed is replayable.
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function genSpec(rand) {
  const nAcs = 1 + Math.floor(rand() * 12);
  const nRules = Math.floor(rand() * 4);
  const acs = Array.from({ length: nAcs }, (_, i) => `AC-${i + 1}`);
  const rules = Array.from({ length: nRules }, (_, i) => `R-${i + 1}`);
  const lines = ['# Feature: propriedade', '', '## Especificações', '**Objetivo / valor para o usuário:** gerado', '', '**Critérios de aceitação**', ''];
  for (const id of acs) {
    lines.push(`- [ ] **${id}** — faz ${id} · **Falha:** não faz`, '');
    lines.push('  | ex | entrada | esperado |', '  |---|---|---|', `  | a | linha de ${id} | ok |`, '');
  }
  lines.push('## Regras', ...(rules.length ? rules.map((r) => `- **${r}** — vale ${r}`) : ['- _(nenhuma)_']));
  lines.push('', '## Interface', '- _(nenhum)_', '', '## Perguntas das amostras');
  lines.push(...acs.map((id) => `- dúvida sobre ${id} — **respondida:** sim`), '- dúvida geral — **respondida:** sim', '');
  return { acs, rules, doc: lines.join('\n') };
}

function genPlan(rand, { acs, rules }) {
  const pick = (arr) => arr[Math.floor(rand() * arr.length)];
  const nRuns = 1 + Math.floor(rand() * Math.min(6, acs.length + rules.length));
  const runs = Array.from({ length: nRuns }, (_, i) => ({ id: `L${i + 1}`, acs: [], rules: [], packages: [pick(['.claude', 'docs', 'e2e', 'raiz'])], mode: 'parallel' }));
  for (const ac of acs) pick(runs).acs.push(ac);
  for (const r of rules) {
    for (const lot of runs) if (rand() < 0.4) lot.rules.push(r);
    if (!runs.some((lot) => lot.rules.includes(r))) pick(runs).rules.push(r);
  }
  const plan = runs.filter((lot) => lot.acs.length || lot.rules.length);
  plan.forEach((lot, i) => {
    lot.id = `L${i + 1}`;
    if (i > 0 && rand() < 0.5) lot.mode = `after:L${1 + Math.floor(rand() * i)}`;
  });
  return plan;
}

test('R-3: for every plan validateLots accepts, the union of the runs’ `spec-extract --ac` slices holds each AC exactly once', () => {
  const dir = scratch();
  for (let seed = 1; seed <= 25; seed += 1) {
    const rand = mulberry32(seed);
    const spec = genSpec(rand);
    const plan = genPlan(rand, spec);
    const verdict = validateLots(plan, { acs: spec.acs, rules: spec.rules, role: 'implementer', stage: 'implementation' });
    assert.deepEqual(verdict, { ok: true }, `seed ${seed}: a generated valid plan is accepted: ${JSON.stringify(plan)}`);
    const docAbs = join(dir, `spec-${seed}.md`);
    writeFileSync(docAbs, spec.doc);
    let union = '';
    for (const lot of plan) {
      if (lot.acs.length === 0) continue;
      const flags = ['--ac', lot.acs.join(','), ...(lot.rules.length ? ['--rules', lot.rules.join(',')] : [])];
      const r = extract(docAbs, flags);
      assert.equal(r.status, 0, `seed ${seed} ${lot.id}: spec-extract ${flags.join(' ')}: ${r.stderr}`);
      union += r.stdout;
    }
    for (const id of spec.acs) {
      const count = union.split(`**${id}**`).length - 1;
      assert.equal(count, 1, `seed ${seed}: ${id} appears ${count} times in the union of the slices`);
    }
  }
});

// --------------------------------------------------------------------- AC-13

const PAGE_DOC = `# Feature: item x

## Especificações
- [x] **AC-1** — primeiro

## Validação
- Escopo: specific · **Nível do gate: reduced** — só pipeline
- Resultado: PASS

## Em resumo
O orquestrador divide o item em runs.

## O que mudou
- O plano de runs aparece na página

## Resultado e próximos passos
- **Cobertura e2e:** NÃO ganhou — pipeline
`;

// "implementer: L1 parallel, L2 parallel, L3 after:L1" → state.lots; "ausente" → none.
function lotsOf(cell) {
  const c = String(cell);
  if (c === 'ausente') return undefined;
  const m = c.match(/^(implementer|test-writer): (.+)$/);
  assert.ok(m, `AC-13: a "<role>: <runs>" cell: ${c}`);
  const runs = m[2].split(', ').map((part) => {
    const [id, mode] = part.split(' ');
    assert.ok(id && /^(parallel|after:\S+)$/.test(mode ?? ''), `AC-13: a "<id> <mode>" run: ${part}`);
    return { id, acs: [], rules: [], packages: ['.claude'], mode };
  });
  return { [m[1]]: runs };
}

function holderOf(node, key) {
  if (!node || typeof node !== 'object' || Array.isArray(node)) return null;
  if (Object.hasOwn(node, key)) return node;
  for (const v of Object.values(node)) {
    const found = holderOf(v, key);
    if (found) return found;
  }
  return null;
}

for (const row of specRows('agent-split-token-cut', 'AC-13')) {
  test(`AC-13.${row.ex}: state.lots ${row['`state.lots`']} → ${row['esperado: linha na página']}`, () => {
    const template = readFileSync(join(REPO, 'docs', 'templates', 'artifact-pagina.html'), 'utf8');
    const root = temp({ 'docs/templates/artifact-pagina.html': template });
    const started = wf(root, ['start', 'x', 'feature']);
    assert.equal(started.status, 0, started.stderr);
    write(root, started.json.artifacts.doc, PAGE_DOC);
    const seeded = lotsOf(row['`state.lots`']);
    patchState(root, (s) => {
      delete s.lots;
      if (seeded) s.lots = seeded;
    });

    const f = spawnSync('node', [join(root, '.claude', 'hooks', 'summary-facts.mjs')], { cwd: root, encoding: 'utf8', env: ENV });
    assert.equal(f.status, 0, f.stderr);
    const holder = holderOf(JSON.parse(f.stdout), 'lots');
    assert.ok(holder, 'summary-facts exposes lots');
    assert.deepEqual(holder.lots, seeded ?? {}, 'lots is the state plan, {} without one');

    const out = join(scratch(), 'resumo.html');
    const p = spawnSync('node', [join(root, '.claude', 'hooks', 'summary-page.mjs'), '--out', out], { cwd: root, encoding: 'utf8', env: ENV });
    assert.equal(p.status, 0, p.stderr);
    const text = visibleText(readFileSync(out, 'utf8')).replace(/\s+/g, ' ');
    const cell = String(row['esperado: linha na página']);
    const [line] = spans(cell);
    if (/^nenhuma linha/.test(cell)) {
      assert.ok(!text.includes('Plano de runs:'), 'no `Plano de runs:` line without a plan');
      return;
    }
    assert.ok(line, `AC-13: an expected line in the row: ${cell}`);
    assert.ok(text.includes(`Plano de runs: ${line}`), `the page shows "Plano de runs: ${line}" — page text: ${text.slice(0, 600)}`);
    assert.equal(text.split('Plano de runs:').length - 1, Object.keys(seeded).length, 'one `Plano de runs:` line per role');
  });
}
