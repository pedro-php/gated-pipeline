// Item token-ledger — AC-7 (section `## Custo em tokens` written by `item --write`; render/parse of the section).
// Run: node --test .claude/hooks/token-ledger-section.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { buildLedger, renderSection, parseSection } from './token-ledger.mjs';
import { withWorld, callLine, docText, sectionMd, esc, strip, iso, NOW_PREFIX } from './token-ledger-kit.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');

const DOC = 'docs/features/2026-11-11-alfa.md';
const ACTIVE = { slug: 'alfa', doc: DOC };
const call = (id, usage, model = 'claude-opus-5-5', branch = 'worktree-alfa', hhmm = '10:00') =>
  callLine({ id, ts: iso('2026-11-11', hhmm), model, branch, usage });
const STALE = '## Custo em tokens\n\nSTALE-VELHO\n';

function totalLine(md) {
  return md.split('\n').find((l) => l.startsWith('- **Total:**'));
}

for (const row of specRows('token-ledger', 'AC-7')) {
  const cell = strip(row['esperado: linha Total']);
  const title = `AC-7 ${row.ex}: ${row['chamadas do item']} -> ${cell}`;

  test(title, () => {
    const opts = { active: ACTIVE, docs: { [DOC]: docText() } };
    if (row.ex === 'c') {
      // transcripts exist, but none of the calls belongs to the item
      withWorld(opts, (w) => {
        w.transcripts([call('o1', { input_tokens: 5 }, 'claude-opus-5-5', 'main')]);
        const r = w.run(['item', '--write']);
        assert.equal(r.status, 0, r.stderr);
        assert.equal(totalLine(w.read(DOC)), cell);
      });
      return;
    }
    if (row.ex === 'd') {
      const original = docText();
      withWorld({ active: ACTIVE, docs: { [DOC]: original } }, (w) => {
        w.transcripts([call('a1', { input_tokens: 1000 })]);
        const r = w.run(['item', '--write']);
        assert.equal(r.status, 0, r.stderr);
        const out = w.read(DOC);
        const cut = original.indexOf('## Spec publicada');
        assert.ok(out.startsWith(original.slice(0, cut)), 'text before the insertion point is intact');
        assert.ok(out.endsWith(original.slice(cut)), '## Spec publicada and what follows are intact');
        const middle = out.slice(cut, out.length - (original.length - cut));
        assert.match(middle, /^## Custo em tokens\n/);
        assert.ok(middle.includes('<!-- gerado por token-ledger.mjs; não edite -->'));
      });
      return;
    }
    if (row.ex === 'e') {
      const before = docText({ section: STALE });
      withWorld({ active: ACTIVE, docs: { [DOC]: before } }, (w) => {
        w.transcripts([call('a1', { input_tokens: 1000 })]);
        const r = w.run(['item', '--write']);
        assert.equal(r.status, 0, r.stderr);
        const out = w.read(DOC);
        assert.ok(!out.includes('STALE-VELHO'), 'previous section is replaced');
        const head = before.slice(0, before.indexOf('## Custo em tokens'));
        const tail = before.slice(before.indexOf('## Spec publicada'));
        assert.ok(out.startsWith(head), 'text before the section is intact');
        assert.ok(out.endsWith(tail), 'text after the section is intact');
        assert.equal(out.split('## Custo em tokens').length, 2, 'one section only');
      });
      return;
    }
    if (row.ex === 'g') {
      const original = docText({ spec: false });
      withWorld({ active: ACTIVE, docs: { [DOC]: original } }, (w) => {
        w.transcripts([call('a1', { input_tokens: 1000 })]);
        const r = w.run(['item', '--write']);
        assert.equal(r.status, 0, r.stderr);
        const out = w.read(DOC);
        assert.ok(out.startsWith(original), 'the whole original doc stays as is');
        assert.match(out.slice(original.length), /^\s*## Custo em tokens\n/);
      });
      return;
    }
    withWorld(opts, (w) => {
      if (row.ex === 'a') w.transcripts([call('a1', { input_tokens: 1000000 })]);
      if (row.ex === 'b') w.transcripts([call('a1', { input_tokens: 1000000 }), call('a2', { output_tokens: 10 }, 'modelo-x', 'worktree-alfa', '10:05')]);
      if (row.ex === 'f') w.transcripts([call('a1', { input_tokens: 1250 })]);
      const r = w.run(['item', '--write']);
      assert.equal(r.status, 0, r.stderr);
      const line = totalLine(w.read(DOC));
      assert.ok(line, 'Total line present');
      if (row.ex === 'f') {
        assert.ok(line.includes(cell), `${line} must contain ${cell}`);
        return;
      }
      const re = new RegExp(`^${esc(cell).replace(esc('<ISO>'), `${esc(NOW_PREFIX)}(?:\\.\\d+)?Z`)}$`);
      assert.match(line, re);
    });
  });
}

// ---- direct render / parse -------------------------------------------------------------------

const ev = (event, hhmm, extra = {}) => ({ slug: 'alfa', startToken: 'tok', event, stage: event === 'start' ? 'specs' : null, round: null, at: iso('2026-11-10', hhmm), ...extra });
const rc = (id, role, hhmm, usage, model = 'claude-opus-5-5') => ({
  id, session: 's', file: 'f', role, ts: Date.parse(iso('2026-11-10', hhmm)), model, speed: null, branch: 'worktree-alfa',
  input: 0, cacheWrite5m: 0, cacheWrite1h: 0, cacheRead: 0, output: 0, ...usage,
});
const EVENTS = [ev('start', '10:00'), ev('stage', '11:00', { stage: 'tests' }), ev('finish', '12:00')];
const CUT = iso('2026-11-11', '09:00');

function cellsOf(line) {
  return line.split('|').slice(1, -1).map((c) => c.trim());
}
function tables(md) {
  const lines = md.split('\n');
  const stageHead = lines.findIndex((l) => cellsOf(l)[0] === 'estágio' && cellsOf(l)[1] === 'entrada');
  const roleHead = lines.findIndex((l) => cellsOf(l)[0] === 'estágio' && cellsOf(l)[1] === 'papel');
  const body = (h) => {
    const out = [];
    for (let i = h + 2; i < lines.length && lines[i].startsWith('|'); i += 1) out.push(cellsOf(lines[i]));
    return out;
  };
  return { stageHead: lines[stageHead], roleHead: lines[roleHead], stages: stageHead < 0 ? [] : body(stageHead), roles: roleHead < 0 ? [] : body(roleHead) };
}

const CALLS = [
  rc('c1', 'principal', '10:10', { input: 1234567 }),
  rc('c2', 'test-writer', '10:20', { output: 50000 }),
  rc('c3', 'implementer', '10:30', { output: 50000 }),
  rc('c4', 'principal', '11:10', { cacheRead: 3000, output: 10 }),
  rc('c5', 'principal', '12:30', { cacheWrite5m: 7 }),
];

test('AC-7 renderSection: comment, Total line and both tables in the specified shape and order', () => {
  const md = renderSection(buildLedger(CALLS, EVENTS, CUT, 'página'));
  assert.ok(md.includes('<!-- gerado por token-ledger.mjs; não edite -->'));
  assert.match(totalLine(md), /^- \*\*Total:\*\* 1\.\d{3}\.\d{3} tokens · US\$ \d+,\d{2} · corte 2026-11-11T09:00:00(?:\.000)?Z \(página\)$/);
  const t = tables(md);
  assert.equal(t.stageHead, '| estágio | entrada | escrita 5m | escrita 1h | leitura cache | saída | US$ |');
  assert.equal(t.roleHead, '| estágio | papel | chamadas | tokens | US$ |');
  assert.deepEqual(t.stages.map((r) => r[0]), ['specs', 'tests', 'merge', 'total']);
  assert.equal(t.stages[0][1], '1.234.567');
  assert.equal(t.stages[3][1], '1.234.567');
  assert.equal(t.stages[3][5], '100.010', 'total row sums the output column (50.000 + 50.000 + 10)');
});

test('AC-7 renderSection: roles in US$ descending inside the stage, ties by role name', () => {
  const md = renderSection(buildLedger(CALLS, EVENTS, CUT, 'página'));
  const t = tables(md);
  const inTests = t.roles.filter((r) => r[0] === 'tests').map((r) => r[1]);
  assert.deepEqual(inTests, ['principal']);
  const inSpecs = t.roles.filter((r) => r[0] === 'specs').map((r) => r[1]);
  // principal: 1.234.567 input (US$ 4,94) > implementer = test-writer (50.000 output = US$ 1,00, tie by name)
  assert.deepEqual(inSpecs, ['principal', 'implementer', 'test-writer']);
  const principal = t.roles.find((r) => r[0] === 'specs' && r[1] === 'principal');
  assert.equal(principal[2], '1');
  assert.equal(principal[3], '1.234.567');
  assert.equal(principal[4], '4,94');
});

test('AC-7 renderSection: US$ rounds half up from the exact value of each line (0.005 -> 0,01; 0.0049 -> 0,00)', () => {
  const half = renderSection(buildLedger([rc('h', 'principal', '10:10', { input: 1250 })], EVENTS, CUT, 'página'));
  assert.ok(totalLine(half).includes('US$ 0,01'), totalLine(half));
  const below = renderSection(buildLedger([rc('l', 'principal', '10:10', { input: 1249 })], EVENTS, CUT, 'página'));
  assert.ok(totalLine(below).includes('US$ 0,00'), totalLine(below));
});

test('AC-7 renderSection: a call without price puts ? on its lines and makes the total a lower bound', () => {
  const calls = [rc('k', 'principal', '10:10', { input: 1000000 }), rc('u', 'implementer', '10:20', { output: 10 }, 'modelo-x')];
  const md = renderSection(buildLedger(calls, EVENTS, CUT, 'página'));
  assert.match(totalLine(md), /≥ US\$ 4,00 \(sem preço: modelo-x\)/);
  const t = tables(md);
  const impl = t.roles.find((r) => r[1] === 'implementer');
  assert.equal(impl[4], '?');
  assert.equal(t.roles.find((r) => r[1] === 'principal')[4], '4,00');
  assert.equal(t.stages.find((r) => r[0] === 'specs')[6], '?');
});

test('AC-7 renderSection: a model id outside ^[a-z0-9][a-z0-9.-]{0,63}$ shows as modelo-inválido, never raw', () => {
  const evil = 'Evil Model $HOME/secret';
  const md = renderSection(buildLedger([rc('e', 'principal', '10:10', { output: 3 }, evil)], EVENTS, CUT, 'página'));
  assert.ok(md.includes('modelo-inválido'));
  assert.ok(!md.includes('Evil') && !md.includes('secret'));
});

test('AC-7 renderSection({noData}) is the "sem dados" section and parseSection reads it as unavailable', () => {
  const md = renderSection({ noData: 'nenhum transcrito do item' });
  assert.ok(md.includes('<!-- gerado por token-ledger.mjs; não edite -->'));
  assert.equal(totalLine(md), '- **Total:** sem dados — nenhum transcrito do item');
  const parsed = parseSection(md);
  assert.equal(typeof parsed.unavailable, 'string');
  assert.ok(parsed.unavailable.includes('nenhum transcrito do item'));
});

test('AC-7 parseSection reads back what renderSection wrote (total, US$, cut, label, stages)', () => {
  const ledger = buildLedger(CALLS, EVENTS, CUT, 'merge');
  const parsed = parseSection(renderSection(ledger));
  assert.equal(parsed.total, ledger.total);
  assert.equal(parsed.cutLabel, 'merge');
  assert.equal(parsed.partial, false);
  assert.equal(Date.parse(parsed.cut), Date.parse(CUT));
  assert.ok(Math.abs(parsed.usd - Math.round(ledger.usdExact * 100) / 100) < 1e-9);
  assert.deepEqual(parsed.stages.map((s) => s.stage), ['specs', 'tests', 'merge']);
  assert.equal(parsed.stages[0].input, 1234567);
});

test('AC-7 parseSection: ? in the total reads as usd null with the unpriced ids; "merge, parcial" is partial', () => {
  const calls = [rc('k', 'principal', '10:10', { input: 1000000 }), rc('u', 'implementer', '10:20', { output: 10 }, 'modelo-x')];
  const parsed = parseSection(renderSection(buildLedger(calls, EVENTS, CUT, 'página')));
  assert.deepEqual(parsed.unpriced, ['modelo-x']);
  const partial = parseSection(sectionMd({ label: 'merge, parcial' }));
  assert.equal(partial.partial, true);
});
