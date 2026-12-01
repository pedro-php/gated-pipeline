// Single price table for the token reports. USD per million tokens.
const M = 1_000_000;
const KEYS = ['input', 'cacheWrite5m', 'cacheWrite1h', 'cacheRead', 'output'];
const LONG_PROMPT = 100_000;

export const PRICES = {
  'claude-opus-5-5': { input: 4, cacheWrite5m: 5, cacheWrite1h: 8, cacheRead: 0.2, output: 20 },
  'claude-sonnet-5-5': { input: 2, cacheWrite5m: 2.5, cacheWrite1h: 4, cacheRead: 0.1, output: 10 },
  'claude-haiku-5-5': {
    input: 0.1,
    cacheWrite5m: 0.125,
    cacheWrite1h: 0.2,
    cacheRead: 0.01,
    output: 0.5,
    long: { input: 0.5, cacheWrite5m: 0.625, cacheWrite1h: 1, cacheRead: 0.05, output: 2.5 },
  },
  'claude-fable-5-2': { input: 8, cacheWrite5m: 10, cacheWrite1h: 16, cacheRead: 0.2, output: 40 },
  'claude-fable-5-1': { input: 10, cacheWrite5m: 12.5, cacheWrite1h: 20, cacheRead: 0.25, output: 50 },
};

export function priceFor(model, { prompt = 0, speed } = {}) {
  if (typeof model !== 'string') return null;
  const id = Object.keys(PRICES).find((k) => model === k || model.startsWith(`${k}-`));
  if (!id) return null;
  const entry = PRICES[id];
  const base = entry.long && prompt > LONG_PROMPT ? entry.long : entry;
  const mult = speed === 'fast' ? 2 : 1;
  return Object.fromEntries(KEYS.map((k) => [k, base[k] * mult]));
}

export function callCost(call) {
  const n = (k) => (Number.isFinite(call?.[k]) ? call[k] : 0);
  const prompt = n('input') + n('cacheWrite5m') + n('cacheWrite1h') + n('cacheRead');
  const p = priceFor(call?.model, { prompt, speed: call?.speed });
  if (!p) return null;
  return KEYS.reduce((s, k) => s + (n(k) * p[k]) / M, 0);
}
