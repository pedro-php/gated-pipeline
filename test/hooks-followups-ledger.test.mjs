// Item hooks-followups — AC-6 (withInferredPrefix), AC-7 (section through the CLI), R-3 (total unchanged).
// Run: node --test .claude/hooks/hooks-followups-ledger.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { withInferredPrefix } from './token-ledger.mjs';
import { withWorld, callLine, docText, strip, iso } from './token-ledger-kit.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
const DAY = '2026-11-11';
const at = (hhmm) => iso(DAY, hhmm);

// ---- AC-6 ----------------------------------------------------------------------------------------
const STAGE = { S: 'specs', T: 'tests', I: 'implementation', V: 'validation' };
const mk = (label, hhmm, startToken) => {
  const m = /^(start\/)?([STIV]|R(\d+))$/.exec(label);
  if (m[3]) return { slug: 'alfa', startToken, event: 'round', stage: null, round: Number(m[3]), at: at(hhmm) };
  return { slug: 'alfa', startToken, event: m[1] ? 'start' : 'stage', stage: STAGE[m[2]], round: null, at: at(hhmm) };
};
// 'start/S 10:00 · T 12:00 (note)' -> [{ label, hhmm, marked }]
const items = (cell) => {
  const text = strip(cell);
  if (text.includes('nenhum')) return [];
  return text.split(' · ').map((part) => {
    const m = /^\s*(\S+) (\d\d:\d\d)/.exec(part);
    return { label: m[1], hhmm: m[2], marked: /\(registrado\)/.test(part) };
  });
};

for (const row of specRows('hooks-followups', 'AC-6')) {
  test(`hooks-followups AC-6.${row.ex}: ${row['esperado'].slice(0, 60)}`, () => {
    const registrados = items(row.registrados).map((i) => mk(i.label, i.hhmm, 'reg'));
    const inferidos = items(row.inferidos).map((i) => mk(i.label, i.hhmm, null));
    const keyOf = (i) => `${i.label} ${i.hhmm}`;
    const regKeys = new Set(items(row.registrados).map(keyOf));
    const infKeys = new Set(items(row.inferidos).map(keyOf));
    const want = items(row['esperado']).map((i) => {
      const fromReg = regKeys.has(keyOf(i)) && (i.marked || !infKeys.has(keyOf(i)));
      return mk(i.label, i.hhmm, fromReg ? 'reg' : null);
    });
    const got = withInferredPrefix(registrados, inferidos);
    assert.deepEqual(got, want);
    got.forEach((e) => {
      if (e.startToken === 'reg') assert.ok(registrados.includes(e), 'a registered event comes through unchanged');
    });
  });
}

// ---- AC-7 / R-3 helpers -----------------------------------------------------------------------------
const DOC = 'docs/features/2026-11-11-alfa.md';
const wf = (id, ts, command, isError = false) => [
  JSON.stringify({ type: 'assistant', timestamp: ts, gitBranch: 'worktree-alfa', message: { id: `m-${id}`, model: 'claude-opus-5-5', usage: { input_tokens: 0, output_tokens: 0 }, content: [{ type: 'tool_use', id: `tu-${id}`, name: 'Bash', input: { command } }] } }),
  JSON.stringify({ type: 'user', timestamp: ts, gitBranch: 'worktree-alfa', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `tu-${id}`, content: isError ? 'erro' : 'ok', ...(isError ? { is_error: true } : {}) }] } }),
];
const spend = (id, ts, output = 50000) => callLine({ id, ts, usage: { output_tokens: output } });
const REGISTERED = [{ slug: 'alfa', startToken: 't', event: 'stage', stage: 'validation', round: null, at: at('21:34') }];
const stageRows = (out) =>
  out
    .split('\n')
    .filter((l) => l.split('|').length === 9 && !/estágio|---|total/.test(l))
    .map((l) => {
      const c = l.split('|').map((x) => x.trim());
      return [c[1], c[7]];
    });
const totalOf = (out) => /Total:\*\* [\d.]+ tokens · US\$ ([\d.,]+)/.exec(out)?.[1];

function runItem({ transcriptLines, calls, registered = REGISTERED }) {
  return withWorld({ docs: { [DOC]: docText() }, active: { slug: 'alfa', doc: DOC }, events: registered }, (w) => {
    w.transcripts([...transcriptLines, ...calls]);
    const logFile = join(w.stats, 'stage-events.jsonl');
    const before = existsSync(logFile) ? readFileSync(logFile) : null;
    const r = w.run(['item'], { TOKEN_LEDGER_NOW: '2026-11-12T00:00:00.000Z' });
    assert.equal(r.status, 0, r.stderr);
    const after = existsSync(logFile) ? readFileSync(logFile) : null;
    assert.deepEqual(after, before, 'stage-events.jsonl byte-identical');
    return r.stdout;
  });
}

const fullWf = () => [...wf('s', at('10:00'), 'node .claude/hooks/wf.mjs start alfa feature'), ...wf('t', at('12:00'), 'node .claude/hooks/wf.mjs stage tests')];

// ---- AC-7 ----------------------------------------------------------------------------------------
for (const row of specRows('hooks-followups', 'AC-7')) {
  test(`hooks-followups AC-7.${row.ex}: ${row['esperado: estágio']}`, () => {
    const calls = [...row['chamada (horário · custo)'].matchAll(/(\d\d:\d\d)[^·]*· US\$ ([\d,]+)/g)].map((m, i) => ({ hhmm: m[1], usd: m[2], i }));
    const avail = row['transcrito disponível'];
    const transcriptLines = avail.startsWith('sim') ? fullWf() : /erro/.test(avail) ? wf('s', at('10:00'), 'node .claude/hooks/wf.mjs start alfa feature', true) : [];
    const out = runItem({
      transcriptLines,
      calls: calls.map((c) => spend(`c${c.i}`, at(c.hhmm), Math.round(Number(c.usd.replace(',', '.')) * 50000))),
    });
    const wantStages = strip(row['esperado: estágio'])
      .split(' e ')
      .map((p) => /^(.*?)(?: US\$ ([\d,]+))?$/.exec(p.trim()))
      .map((m) => [m[1], m[2] ?? calls[0].usd]);
    assert.deepEqual(stageRows(out), wantStages, out);
    assert.equal(totalOf(out), strip(row['esperado: total da seção']).replace('US$ ', ''), out);
  });
}

// ---- R-3 -----------------------------------------------------------------------------------------
test('hooks-followups R-3 the section total with the inferred prefix equals the total without it', () => {
  let seed = 20261116;
  const rnd = (n) => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed % n;
  };
  const hh = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
  for (let k = 0; k < 12; k += 1) {
    const regMin = 12 * 60 + rnd(600);
    const registered = [{ slug: 'alfa', startToken: 't', event: 'stage', stage: 'validation', round: null, at: at(hh(regMin)) }];
    const n = 1 + rnd(5);
    const times = Array.from({ length: n }, () => 8 * 60 + rnd(15 * 60));
    const calls = times.map((m, i) => spend(`c${i}`, at(hh(m)), 1000 * (1 + rnd(50))));
    const withInf = runItem({ transcriptLines: fullWf(), calls, registered });
    const without = runItem({ transcriptLines: [], calls, registered });
    assert.equal(totalOf(withInf), totalOf(without), `run ${k}\n${withInf}`);
    // a call between the first inferred event and the first registered one is no longer `pré-início`
    if (times.some((m) => m >= 10 * 60 && m < regMin)) {
      assert.ok(stageRows(withInf).some(([s]) => s === 'specs' || s === 'tests'), `inferred stage shown, run ${k}\n${withInf}`);
    }
  }
});
