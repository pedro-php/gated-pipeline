// Item token-ledger — `token-prices.mjs` (single price table) and its use by `token-report.mjs`.
// Run: node --test .claude/hooks/token-ledger-prices.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import * as prices from './token-prices.mjs';
import * as report from './token-report.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
const M = 1_000_000;
const near = (a, b, msg) => assert.ok(Math.abs(a - b) < 1e-9, `${msg ?? ''} got ${a}, want ${b}`);
const KEYS = ['input', 'cacheWrite5m', 'cacheWrite1h', 'cacheRead', 'output'];
const vec = (p) => KEYS.map((k) => p[k]);
const COUNTERS = 'contadores (input/5m/1h/leitura/saída)';

// ---------- AC-1 rows ----------
for (const row of specRows('token-ledger', 'AC-1')) {
  test(`AC-1 ${row.ex}: ${row['esperado: US$']}`, () => {
    const [input, cacheWrite5m, cacheWrite1h, cacheRead, output] = row[COUNTERS].split('/').map(Number);
    const speed = row.speed === 'fast' || row.speed === 'standard' ? row.speed : undefined;
    const call = { model: row.modelo.replaceAll('`', ''), speed, input, cacheWrite5m, cacheWrite1h, cacheRead, output };
    const want = row['esperado: US$'];
    if (/^[\d,]+$/.test(want)) {
      near(prices.callCost(call), Number(want.replace(',', '.')), `callCost ${row.ex}`);
    } else if (/sem preço/.test(want)) {
      assert.equal(prices.priceFor(call.model, { prompt: input + cacheWrite5m + cacheWrite1h + cacheRead, speed }), null);
      assert.equal(prices.callCost(call), null);
    } else {
      // zero tokens: the model has no price either
      assert.equal(prices.priceFor(call.model, { prompt: 0, speed }), null);
    }
  });
}

// ---------- AC-1 prose ----------
test('AC-1: PRICES holds the per-million table, entrada/escrita 5m/escrita 1h/leitura/saída', () => {
  for (const id of ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-fable-5-2', 'claude-fable-5-1'])
    assert.ok(prices.PRICES[id], `PRICES has ${id}`);
  assert.ok(prices.PRICES['claude-haiku-5-5'].long, 'haiku has long prices');
  assert.deepEqual(vec(prices.PRICES['claude-opus-5-5']), [4, 5, 8, 0.2, 20]);
  assert.deepEqual(vec(prices.PRICES['claude-sonnet-5-5']), [2, 2.5, 4, 0.1, 10]);
  assert.deepEqual(vec(prices.PRICES['claude-haiku-5-5']), [0.1, 0.125, 0.2, 0.01, 0.5]);
  assert.deepEqual(vec(prices.PRICES['claude-haiku-5-5'].long), [0.5, 0.625, 1, 0.05, 2.5]);
  assert.deepEqual(vec(prices.PRICES['claude-fable-5-2']), [8, 10, 16, 0.2, 40]);
  assert.deepEqual(vec(prices.PRICES['claude-fable-5-1']), [10, 12.5, 20, 0.25, 50]);
});

test('AC-1: priceFor returns the five prices, haiku switches to long above 100000 prompt', () => {
  assert.deepEqual(vec(prices.priceFor('claude-sonnet-5-5', { prompt: 1, speed: undefined })), [2, 2.5, 4, 0.1, 10]);
  assert.deepEqual(vec(prices.priceFor('claude-haiku-5-5', { prompt: 100000 })), [0.1, 0.125, 0.2, 0.01, 0.5]);
  assert.deepEqual(vec(prices.priceFor('claude-haiku-5-5', { prompt: 100001 })), [0.5, 0.625, 1, 0.05, 2.5]);
  assert.deepEqual(Object.keys(prices.priceFor('claude-haiku-5-5', { prompt: 100001 })).sort(), [...KEYS].sort());
});

test('AC-1: fast multiplies all five prices by 2, standard and absent are 1x', () => {
  for (const model of ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-fable-5-1']) {
    const base = vec(prices.priceFor(model, { prompt: 1 }));
    vec(prices.priceFor(model, { prompt: 1, speed: 'fast' })).forEach((v, i) => near(v, base[i] * 2, model));
    assert.deepEqual(vec(prices.priceFor(model, { prompt: 1, speed: 'standard' })), base);
  }
  const long = vec(prices.priceFor('claude-haiku-5-5', { prompt: 100001 }));
  vec(prices.priceFor('claude-haiku-5-5', { prompt: 100001, speed: 'fast' })).forEach((v, i) => near(v, long[i] * 2));
});

test('AC-1: the prompt is input + cacheWrite5m + cacheWrite1h + cacheRead (each counter crosses the boundary)', () => {
  const base = { model: 'claude-haiku-5-5', input: 0, cacheWrite5m: 0, cacheWrite1h: 0, cacheRead: 0, output: 0 };
  const P = prices.PRICES['claude-haiku-5-5'];
  assert.ok(P && P.long, 'PRICES has haiku with long prices');
  for (const k of ['input', 'cacheWrite5m', 'cacheWrite1h', 'cacheRead']) {
    near(prices.callCost({ ...base, [k]: 100000 }), (100000 * P[k]) / M, `${k} at boundary`);
    near(prices.callCost({ ...base, [k]: 100001 }), (100001 * P.long[k]) / M, `${k} over boundary`);
  }
  // 60000 + 20000 + 10000 + 10001 = 100001 across counters
  const split = prices.callCost({ ...base, input: 60000, cacheWrite5m: 20000, cacheWrite1h: 10000, cacheRead: 10001 });
  const L = P.long;
  near(split, (60000 * L.input + 20000 * L.cacheWrite5m + 10000 * L.cacheWrite1h + 10001 * L.cacheRead) / M);
});

test('AC-1: the id matches when equal or continuing with a dash, never by bare prefix', () => {
  assert.notEqual(prices.priceFor('claude-opus-5-5', { prompt: 1 }), null);
  assert.notEqual(prices.priceFor('claude-opus-5-5-20261101', { prompt: 1 }), null);
  assert.equal(prices.priceFor('claude-opus-5-55', { prompt: 1 }), null);
  assert.equal(prices.priceFor('claude-opus-5', { prompt: 1 }), null);
  assert.equal(prices.priceFor('xclaude-opus-5-5', { prompt: 1 }), null);
  assert.equal(prices.priceFor('unknown-model', { prompt: 1 }), null);
});

// ---------- AC-13 ----------
test('AC-13: token-report.mjs re-exports the same PRICES object and priceFor of token-prices.mjs', () => {
  assert.equal(report.PRICES, prices.PRICES);
  assert.equal(report.priceFor, prices.priceFor);
});

test('AC-13: buildReport costs 1 000 000 Sonnet 5.5 cache-read tokens at 0.10', () => {
  const root = mkdtempSync(join(tmpdir(), 'token-ledger-prices-'));
  try {
    const dir = join(root, 'proj-a');
    mkdirSync(dir, { recursive: true });
    const line = JSON.stringify({
      type: 'assistant',
      timestamp: '2026-11-02T12:00:00.000Z',
      sessionId: 's1',
      message: {
        id: 'm1',
        model: 'claude-sonnet-5-5',
        role: 'assistant',
        content: [{ type: 'text', text: 'x' }],
        usage: {
          input_tokens: 0,
          cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 0 },
          cache_read_input_tokens: M,
          output_tokens: 0,
        },
      },
    });
    writeFileSync(join(dir, 's1.jsonl'), `${line}\n`);
    const groups = report.buildReport([dir], Date.parse('2026-11-01T00:00:00Z'), Date.parse('2026-11-03T00:00:00Z'));
    assert.equal(groups.length, 1);
    near(groups[0].cost, 0.1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
