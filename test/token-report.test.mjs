// Item stage-runner-sem-espera-longa — `token-report.mjs` (per-agent-type token and cost report).
// Run: node --test .claude/hooks/token-report.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, statSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, dirname, relative } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { buildReport } from './token-report.mjs';
import { callCost } from './token-prices.mjs';

const HOOKS = dirname(fileURLToPath(import.meta.url));
const REPO = join(HOOKS, '..', '..');
const SCRIPT = join(HOOKS, 'token-report.mjs');
const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');

const M = 1_000_000;
const T0 = Date.parse('2026-11-02T12:00:00.000Z');
const at = (s) => new Date(T0 + s * 1000).toISOString();
const PERIOD = ['--from', '2026-11-01', '--to', '2026-11-03'];
const EMPTY_PERIOD = ['--from', '2025-01-01', '--to', '2025-01-02'];
const KEYS = ['agentType', 'spawns', 'calls', 'input', 'cacheWrite5m', 'cacheWrite1h', 'cacheRead', 'output', 'postPauseWrite', 'cost'];
const ticks = (cell) => [...String(cell).matchAll(/`([^`]+)`/g)].map((m) => m[1]);
const mainPrefix = () => REPO.replace(/\/\.claude\/worktrees\/[^/]+$/, '').replace(/[/.]/g, '-');

// ---------- fixtures ----------
const u = ({ input = 0, w5 = 0, w1h = 0, read = 0, out = 0 } = {}) => ({
  input_tokens: input,
  cache_creation: { ephemeral_5m_input_tokens: w5, ephemeral_1h_input_tokens: w1h },
  cache_read_input_tokens: read,
  output_tokens: out,
});
const aline = ({ id, model = 'claude-opus-5-5', ts = at(0), usage, text = 'texto-da-mensagem', sess = 'sessao-1' }) =>
  JSON.stringify({
    type: 'assistant',
    timestamp: ts,
    sessionId: sess,
    message: { id, model, role: 'assistant', content: [{ type: 'text', text }], usage },
  });
const put = (path, text) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
};
const main = (root, lines, { dir = 'proj-a', sess = 'sessao-1' } = {}) =>
  put(join(root, dir, `${sess}.jsonl`), `${lines.join('\n')}\n`);
// meta: undefined = valid default, null = no .meta.json, string = raw content
const sub = (root, lines, { type = 'pipeline-stage', meta, dir = 'proj-a', sess = 'sessao-1', name = 'agent-ab12' } = {}) => {
  const base = join(root, dir, sess, 'subagents', name);
  put(`${base}.jsonl`, `${lines.join('\n')}\n`);
  if (meta !== null) put(`${base}.meta.json`, meta ?? JSON.stringify({ agentType: type }));
};

function withTmp(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'token-report-'));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
function report(args, home) {
  const r = spawnSync(process.execPath, [SCRIPT, ...args], {
    encoding: 'utf8',
    cwd: home,
    env: { PATH: process.env.PATH, HOME: home },
  });
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
}
const parse = (r) => {
  assert.equal(r.status, 0, 'json run must exit 0');
  return JSON.parse(r.stdout);
};
function snapshot(root) {
  const out = [];
  const walk = (d) => {
    for (const name of readdirSync(d).sort()) {
      const p = join(d, name);
      if (statSync(p).isDirectory()) {
        out.push(`d ${relative(root, p)}`);
        walk(p);
      } else out.push(`f ${relative(root, p)} ${readFileSync(p).toString('base64')}`);
    }
  };
  walk(root);
  return out;
}
const textLine = (stdout, type) => stdout.split('\n').map((l) => l.trim().split(/\s+/)).find((f) => f[0] === type);
const fmt = (n) => (n === null ? '?' : n.toFixed(2).replace('.', ','));

// ---------- AC-7 rows ----------
const SETUP = {
  a: (root) => main(root, [aline({ id: 'm1', usage: u({ w1h: M }) })]),
  b: (root) => sub(root, [aline({ id: 'm1', usage: u({ w5: M }) })]),
  c: (root) => main(root, [aline({ id: 'm1', usage: u({ read: M, out: M }) })]),
  d: (root) => main(root, [aline({ id: 'm1', model: 'claude-sonnet-5-5', usage: u({ w5: M, read: M, out: M }) })]),
  e: (root) => main(root, [aline({ id: 'm1', model: 'claude-fable-5-1', usage: u({ w1h: M, out: M }) })]),
  f: (root) => main(root, [aline({ id: 'm1', model: 'claude-desconhecido-9', usage: u({ out: M }) })]),
  g: (root) => main(root, [aline({ id: 'm1', usage: u({ out: 10 }) }), aline({ id: 'm1', usage: u({ out: 10 }) })]),
  h: (root) => sub(root, [aline({ id: 'm1', usage: u({ out: 5 }) })], { meta: null }),
  i: (root) => main(root, [aline({ id: 'm1', ts: at(0), usage: u({ input: 1 }) }), aline({ id: 'm2', ts: at(301), usage: u({ w5: 100 }) })]),
  j: (root) => main(root, [aline({ id: 'm1', ts: at(0), usage: u({ input: 1 }) }), aline({ id: 'm2', ts: at(300), usage: u({ w5: 100 }) })]),
  k: (root) => main(root, [aline({ id: 'm1', ts: '2026-11-01T23:59:59.000Z', usage: u({ out: 5 }) })]),
  l: (root) => main(root, [aline({ id: 'm1', ts: '2026-11-02T23:59:59.000Z', usage: u({ out: 5 }) })]),
  m: (root) => {
    main(root, [aline({ id: 'm1', usage: u({ out: 5 }) })], { dir: 'proj-a', sess: 's1' });
    main(root, [aline({ id: 'm2', usage: u({ out: 7 }) })], { dir: 'proj-b', sess: 's2' });
  },
  n: (root) =>
    main(root, [
      aline({ id: 'm1', usage: u({ out: 5 }) }),
      '{"type":"assistant","timestamp":"2026-11-02T12:00:00.000Z","mess',
      aline({ id: 'm2', usage: u({ out: 7 }) }),
    ]),
  o: (root) => main(root, [aline({ id: 'm1', usage: u({ out: 5 }) })]),
  r: (root) => SETUP.b(root),
  s: (root) => main(root, [aline({ id: 'm1', usage: u({ input: M }) })]),
  t: (root) => main(root, [aline({ id: 'm1', model: 'claude-opus-5-5-20260101', usage: u({ out: M }) })]),
  u: (root) =>
    main(root, [
      aline({ id: 'm1', usage: u({ out: M }) }),
      aline({ id: 'm2', model: 'claude-desconhecido-9', ts: at(10), usage: u({ out: M }) }),
    ]),
  v: (root) => SETUP.f(root),
  w: (root) =>
    main(root, [aline({ id: 'm1', usage: { input_tokens: 0, cache_creation_input_tokens: M, cache_read_input_tokens: 0, output_tokens: 0 } })]),
  x: (root) => main(root, [aline({ id: 'm0', usage: undefined }), aline({ id: 'm1', ts: at(5), usage: u({ out: 5 }) })]),
  y: (root) => {
    main(root, [aline({ id: 'm1', usage: u({ out: 5 }) })], { sess: 's1' });
    main(root, [aline({ id: 'm1', usage: u({ out: 5 }) })], { sess: 's2' });
  },
  z: (root) => main(root, [aline({ id: 'm1', usage: u({ out: 10 }) }), aline({ id: 'm1', usage: u({ out: 50 }) })]),
  aa: (root) => main(root, [aline({ id: 'm1', usage: u({ w5: 100 }) })]),
  ab: (root) => main(root, [aline({ id: 'm1', ts: at(0), usage: u({ input: 1 }) }), aline({ id: 'm2', ts: at(301), usage: u({ w1h: 100 }) })]),
  ac: (root) => sub(root, [aline({ id: 'm1', usage: u({ out: 5 }) })], { meta: JSON.stringify({ agentType: 'a\nb' }) }),
  ad: (root) => sub(root, [aline({ id: 'm1', usage: u({ out: 5 }) })], { meta: '{"agentType":"pipel' }),
  ae: (root) => main(root, [aline({ id: 'm1', usage: u({ out: 5 }) })]),
  ai: (root) =>
    main(root, [
      aline({ id: 'm1', usage: u({ out: 5 }) }),
      '{"type":"assistant","message":{"content":[{"type":"text","text":"SEGREDO',
      aline({ id: 'm2', ts: at(5), usage: u({ out: 7 }) }),
    ]),
};

function rowArgs(row) {
  if (row.ex === 'p') return ['--to', '2026-11-03'];
  if (row.ex === 'o' || row.ex === 'ae') return EMPTY_PERIOD;
  const t = ticks(row.argumentos).find((x) => x.startsWith('--from'));
  if (!t) return PERIOD;
  const parts = t.split(' ');
  return parts.includes('--to') ? parts : [...parts, '--to', '2026-11-03'];
}

// expected token column per row (setup facts)
const PRIMARY = {
  c: ['cacheRead', M],
  d: ['cacheWrite5m', M],
  e: ['cacheWrite1h', M],
  f: ['output', M],
  g: ['output', 10],
  h: ['output', 5],
  s: ['input', M],
  t: ['output', M],
  u: ['output', 2 * M],
  w: ['cacheWrite5m', M],
};

// token-ledger AC-1 corrects the Sonnet 5.5 cache read price from 0.20 to 0.10 US$/M; the frozen
// stage-runner-sem-espera-longa row d (2.5 + 0.2 + 10 = 12,70) becomes 2.5 + 0.1 + 10 = 12,60.
const PRICE_FIX = { d: 12.6 };

for (const row of specRows('stage-runner-sem-espera-longa', 'AC-7')) {
  test(`AC-7.${row.ex}: ${row['esperado']}`, () =>
    withTmp((home) => {
      const root = join(home, 'root');
      mkdirSync(root);
      const cell = row['esperado'];
      const status = Number(/exit (\d)/.exec(cell)?.[1] ?? 0);
      let extra = ['--root', root];
      if (row.ex === 'aj') {
        const projects = join(home, '.claude', 'projects');
        main(projects, [aline({ id: 'm1', usage: u({ out: 5 }) })], { dir: mainPrefix(), sess: 's1' });
        main(projects, [aline({ id: 'mX', usage: u({ out: 900 }) })], { dir: '-outro-projeto-alheio', sess: 's2' });
        extra = [];
      } else if (row.ex === 'ah') extra = ['--root', join(home, 'inexistente')];
      else SETUP[row.ex]?.(root);
      const args = [...rowArgs(row), ...extra];

      const t = report(args, home);
      assert.equal(t.status, status, 'exit status');
      if (status === 2) {
        assert.match(t.stderr, /token-report/);
        if (row.ex === 'ah') assert.ok(t.stderr.includes('token-report: --root inexistente'));
        else assert.match(t.stderr, /--from/);
        return;
      }
      const j = report([...args, '--json'], home);
      const data = parse(j);
      assert.ok(Array.isArray(data));

      if (row.ex === 'o' || row.ex === 'k') assert.match(t.stdout, /sem dados no período/);
      if (['o', 'ae', 'k'].includes(row.ex)) {
        assert.deepEqual(data, []);
        return;
      }
      assert.ok(data.length > 0, 'at least one group');
      const sum = (k) => data.reduce((s, o) => s + o[k], 0);

      if (row.ex === 'r') {
        for (const o of data) assert.deepEqual(Object.keys(o).sort(), [...ticks(cell)].sort());
        return;
      }
      if (row.ex === 'ai') {
        for (const out of [t.stdout, t.stderr, j.stdout, j.stderr]) assert.ok(!out.includes('SEGREDO'));
        assert.equal(sum('calls'), 2);
        return;
      }
      if (row.ex === 'aj') {
        assert.equal(sum('output'), 5);
        assert.equal(sum('calls'), 1);
        return;
      }
      if (['h', 'ac', 'ad'].includes(row.ex)) {
        assert.deepEqual(data.map((o) => o.agentType), ['unknown']);
        assert.ok(textLine(t.stdout, 'unknown'));
      }
      const named = ticks(cell).find((x) => x !== '?');
      if (named && /linha/.test(cell)) assert.ok(data.some((o) => o.agentType === named));
      if (PRIMARY[row.ex]) assert.equal(sum(PRIMARY[row.ex][0]), PRIMARY[row.ex][1]);

      const cm = /custo (\d+,\d+)/.exec(cell);
      const expectedCost = ticks(cell).includes('?') ? null : cm ? (PRICE_FIX[row.ex] ?? Number(cm[1].replace(',', '.'))) : undefined;
      if (expectedCost !== undefined) {
        const g = named && /linha/.test(cell) ? data.find((o) => o.agentType === named) : data[0];
        if (expectedCost === null) assert.equal(g.cost, null);
        else assert.ok(Math.abs(g.cost - expectedCost) < 1e-6, 'json cost');
        const line = textLine(t.stdout, g.agentType);
        assert.ok(line, 'text line for the group');
        assert.equal(line[line.length - 1], fmt(expectedCost));
      }
      if (['g', 'y', 'z', 'l'].includes(row.ex)) assert.equal(sum('calls'), 1);
      if (row.ex === 'z') assert.equal(sum('output'), Number(/saída = (\d+)/.exec(cell)[1]));
      if (['i', 'j', 'aa', 'ab'].includes(row.ex)) assert.equal(sum('postPauseWrite'), Number(/= (\d+)/.exec(cell)[1]));
      if (['m', 'n'].includes(row.ex)) {
        assert.equal(sum('calls'), 2);
        assert.equal(sum('output'), 12);
      }
      if (row.ex === 'x') {
        assert.equal(sum('calls'), 1);
        assert.equal(sum('output'), 5);
      }
    }));
}

// ---------- R-3 ----------
test('R-3: report output carries no message text, path nor session id of a transcript', () =>
  withTmp((home) => {
    const root = join(home, 'root');
    const lines = [aline({ id: 'm1', text: 'SEGREDO-MSG', sess: 'SEGREDO-SESS', usage: u({ out: 5 }) }), '{"corte SEGREDO-CORTE'];
    main(root, lines, { dir: 'SEGREDO-DIR', sess: 'SEGREDO-SESS' });
    sub(root, lines, { dir: 'SEGREDO-DIR', sess: 'SEGREDO-SESS', name: 'agent-SEGREDO-AG' });
    const args = [...PERIOD, '--root', root];
    const t = report(args, home);
    const j = report([...args, '--json'], home);
    assert.equal(t.status, 0, 'text exit');
    assert.ok(parse(j).length > 0);
    for (const out of [t.stdout, t.stderr, j.stdout, j.stderr]) {
      assert.ok(!out.includes('SEGREDO'));
      assert.ok(!out.includes(root));
    }
  }));

// ---------- R-4 ----------
test('R-4: running the report creates and alters no file in the tree it reads', () =>
  withTmp((home) => {
    const root = join(home, 'root');
    main(root, [aline({ id: 'm1', usage: u({ out: 5 }) }), 'lixo{'], { sess: 's1' });
    sub(root, [aline({ id: 'm2', usage: u({ out: 7 }) })]);
    const before = snapshot(home);
    const args = [...PERIOD, '--root', root];
    const t = report(args, home);
    const j = report([...args, '--json'], home);
    assert.equal(t.status, 0, 'text exit');
    assert.ok(parse(j).length > 0);
    assert.deepEqual(snapshot(home), before);
  }));

// ---------- R-9 ----------
test('R-9: PRICES holds the per-million table', async () => {
  const mod = await import('./token-report.mjs');
  const nums = (o) => Object.values(o).map(Number).sort((a, b) => a - b);
  assert.deepEqual(nums(mod.PRICES['claude-opus-5-5']), [0.2, 4, 5, 8, 20]);
  assert.deepEqual(nums(mod.PRICES['claude-sonnet-5-5']), [0.1, 2, 2.5, 4, 10]);
  assert.deepEqual(nums(mod.PRICES['claude-fable-5-1']), [0.25, 10, 12.5, 20, 50]);
});

test('R-9: an id matches when equal or continuing with a dash, never by bare prefix', () =>
  withTmp((home) => {
    const root = join(home, 'root');
    main(root, [aline({ id: 'm1', model: 'claude-opus-5-5-20260101', usage: u({ out: M }) })], { sess: 's1' });
    sub(root, [aline({ id: 'm2', model: 'claude-opus-5-55', usage: u({ out: M }) })]);
    const data = parse(report([...PERIOD, '--root', root, '--json'], home));
    assert.ok(Math.abs(data.find((o) => o.agentType === 'main').cost - 20) < 1e-6);
    assert.equal(data.find((o) => o.agentType === 'pipeline-stage').cost, null);
    const t = report([...PERIOD, '--root', root], home);
    assert.equal(textLine(t.stdout, 'pipeline-stage').at(-1), '?');
  }));

// ---------- R-10 ----------
function lcg(seed) {
  let s = seed >>> 0;
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32);
}
test('R-10: agentType is kept only when it matches ^[\\w.:-]{1,64}$, else unknown', () =>
  withTmp((home) => {
    const root = join(home, 'root');
    const rnd = lcg(42);
    const alphabet = 'abcXYZ019_.:- /\né$';
    const valid = new Set();
    let invalid = 0;
    for (let i = 0; i < 40; i++) {
      const len = 1 + Math.floor(rnd() * 70);
      let s = i % 2 ? 'v' : '';
      while (s.length < len) s += alphabet[Math.floor(rnd() * alphabet.length)];
      const ok = /^[\w.:-]{1,64}$/.test(s);
      if (ok) {
        if (s === 'main' || s === 'unknown' || valid.has(s)) continue;
        valid.add(s);
      } else invalid++;
      sub(root, [aline({ id: `m${i}`, usage: u({ out: 1 }) })], { meta: JSON.stringify({ agentType: s }), name: `agent-${i}` });
    }
    const data = parse(report([...PERIOD, '--root', root, '--json'], home));
    assert.deepEqual(data.filter((o) => o.agentType !== 'unknown').map((o) => o.agentType).sort(), [...valid].sort());
    assert.equal(data.find((o) => o.agentType === 'unknown')?.spawns ?? 0, invalid);
  }));

// ---------- R-11 ----------
test('R-11: post-pause compares calls in timestamp order, not line order', () =>
  withTmp((home) => {
    const root = join(home, 'root');
    main(root, [
      aline({ id: 'b', ts: at(301), usage: u({ w5: 100 }) }),
      aline({ id: 'a', ts: at(0), usage: u({ input: 1 }) }),
      aline({ id: 'c', ts: at(400), usage: u({ w5: 7 }) }),
    ]);
    const data = parse(report([...PERIOD, '--root', root, '--json'], home));
    assert.equal(data[0].postPauseWrite, 100);
  }));

test('R-11: dedupe keeps the last line read, files in path order', () =>
  withTmp((home) => {
    const root = join(home, 'root');
    main(root, [aline({ id: 'm1', usage: u({ out: 50 }) })], { sess: 's-a' });
    main(root, [aline({ id: 'm1', usage: u({ out: 10 }) })], { sess: 's-b' });
    const data = parse(report([...PERIOD, '--root', root, '--json'], home));
    assert.equal(data[0].calls, 1);
    assert.equal(data[0].output, 10);
  }));

test('R-11: spawns counts only files of the type with a call in the period; both limits are inclusive', () =>
  withTmp((home) => {
    const root = join(home, 'root');
    sub(root, [aline({ id: 'm1', ts: '2026-11-02T00:00:00.000Z', usage: u({ out: 1 }) })], { name: 'agent-1' });
    sub(root, [aline({ id: 'm2', ts: '2026-11-02T23:59:59.000Z', usage: u({ out: 1 }) })], { name: 'agent-2' });
    sub(root, [aline({ id: 'm3', ts: '2026-11-03T00:00:00.000Z', usage: u({ out: 1 }) })], { name: 'agent-3' });
    sub(root, [aline({ id: 'm4', usage: u({ out: 1 }) })], { name: 'agent-4', type: 'e2e-lane' });
    const data = parse(report(['--from', '2026-11-02', '--to', '2026-11-02', '--root', root, '--json'], home));
    const g = data.find((o) => o.agentType === 'pipeline-stage');
    assert.equal(g.spawns, 2);
    assert.equal(g.calls, 2);
    assert.equal(data.find((o) => o.agentType === 'e2e-lane').spawns, 1);
  }));

test('R-11: --from and --to are required', () =>
  withTmp((home) => {
    const root = join(home, 'root');
    mkdirSync(root);
    const r = report(['--from', '2026-11-01', '--root', root], home);
    assert.equal(r.status, 2, 'exit status');
    assert.match(r.stderr, /--to/);
  }));

// ---------- R-12 ----------
test(`R-12: without --root reads $HOME/${join('.claude', 'projects')}/<prefix>* including the worktree project dirs`, () =>
  withTmp((home) => {
    const prefix = mainPrefix();
    const projects = join(home, '.claude', 'projects');
    main(projects, [aline({ id: 'm1', usage: u({ out: 5 }) })], { dir: prefix, sess: 's1' });
    main(projects, [aline({ id: 'm2', usage: u({ out: 7 }) })], { dir: `${prefix}--claude-worktrees-x`, sess: 's2' });
    main(projects, [aline({ id: 'm3', usage: u({ out: 900 }) })], { dir: '-outro', sess: 's3' });
    const data = parse(report([...PERIOD, '--json'], home));
    assert.equal(data.reduce((s, o) => s + o.output, 0), 12);
  }));

test('R-12: text has one line per type, columns in key order, cost with comma, ordered by cost descending', () =>
  withTmp((home) => {
    const root = join(home, 'root');
    main(root, [aline({ id: 'm1', usage: u({ w1h: M }) })]);
    sub(root, [aline({ id: 'm2', usage: u({ w5: M }) })], { name: 'agent-1' });
    sub(root, [aline({ id: 'm3', usage: u({ out: M }) })], { name: 'agent-2', type: 'e2e-lane' });
    const args = [...PERIOD, '--root', root];
    const t = report(args, home);
    const data = parse(report([...args, '--json'], home));
    assert.equal(t.status, 0, 'text exit');
    const order = t.stdout.split('\n').map((l) => l.trim().split(/\s+/)[0]).filter((f) => ['main', 'pipeline-stage', 'e2e-lane'].includes(f));
    assert.deepEqual(order, ['e2e-lane', 'main', 'pipeline-stage']);
    assert.deepEqual(data.map((o) => o.agentType), ['e2e-lane', 'main', 'pipeline-stage']);
    for (const o of data) {
      assert.equal(typeof o.cost, 'number');
      const f = textLine(t.stdout, o.agentType);
      assert.equal(f.length, KEYS.length);
      KEYS.slice(1, -1).forEach((k, i) => assert.equal(f[i + 1].replace(/\D/g, ''), String(o[k])));
      assert.equal(f.at(-1), fmt(o.cost));
    }
  }));

// ---------- stage-wait-under-180s AC-4 ----------
const SYN = '<synthetic>';
const UNPRICED = 'claude-desconhecido-9';
const OPUS = 'claude-opus-5-5';
const AC4_CALLS = {
  a: [[OPUS, { out: M }], [SYN, {}]],
  b: [[SYN, {}]],
  c: [[OPUS, { out: M }], [UNPRICED, { out: 1 }]],
  d: [[UNPRICED, {}], [OPUS, { out: M }]],
  e: [[SYN, { out: 1 }]],
  f: [[UNPRICED, { read: M }]],
  g: [[OPUS, {}], [OPUS, { out: M }]],
};

for (const row of specRows('stage-wait-under-180s', 'AC-4')) {
  test(`stage-wait-under-180s AC-4.${row.ex}: custo ${row['esperado: custo']}, calls ${row['esperado: calls']}`, () =>
    withTmp((home) => {
      const root = join(home, 'root');
      main(
        root,
        AC4_CALLS[row.ex].map(([model, usage], i) => aline({ id: `m${i}`, model, ts: at(i), usage: u(usage) })),
      );
      const args = [...PERIOD, '--root', root];
      const t = report(args, home);
      assert.equal(t.status, 0, 'text exit');
      const data = parse(report([...args, '--json'], home));
      const g = data.find((o) => o.agentType === 'main');
      const line = textLine(t.stdout, 'main');
      const cost = row['esperado: custo'];
      const calls = row['esperado: calls'];
      if (/sem linha/.test(cost)) {
        assert.equal(g, undefined, 'no main group');
        assert.equal(line, undefined, 'no main line');
      } else {
        assert.ok(g, 'main group');
        assert.ok(line, 'main line');
        const want = ticks(cost)[0];
        assert.equal(line.at(-1), want, 'text cost');
        if (want === '?') assert.equal(g.cost, null);
        else assert.ok(Math.abs(g.cost - Number(want.replace(',', '.'))) < 1e-6, 'json cost');
      }
      if (/sem linha/.test(calls)) assert.equal(g, undefined);
      else assert.equal(g?.calls, Number(calls), 'calls');
    }));
}

test('stage-runner-sem-espera-longa AC-7: an agentType of 64 characters is kept, one of 65 is unknown', () =>
  withTmp((home) => {
    const root = join(home, 'root');
    const kept = 'k'.repeat(64);
    sub(root, [aline({ id: 'm1', usage: u({ out: 1 }) })], { type: kept, name: 'agent-64' });
    sub(root, [aline({ id: 'm2', usage: u({ out: 1 }) })], { type: 'x'.repeat(65), name: 'agent-65' });
    const data = parse(report([...PERIOD, '--root', root, '--json'], home));
    assert.deepEqual(data.map((o) => o.agentType).sort(), [kept, 'unknown'].sort());
  }));

test('stage-runner-sem-espera-longa AC-7: an unpriced call first and a priced call after, in one group, keep the cost null', () =>
  withTmp((home) => {
    const root = join(home, 'root');
    main(root, [
      aline({ id: 'm1', model: 'claude-desconhecido-9', ts: at(0), usage: u({ out: M }) }),
      aline({ id: 'm2', ts: at(10), usage: u({ out: M }) }),
    ]);
    const args = [...PERIOD, '--root', root];
    const data = parse(report([...args, '--json'], home));
    assert.equal(data.length, 1);
    assert.equal(data[0].output, 2 * M);
    assert.equal(data[0].cost, null);
    assert.equal(textLine(report(args, home).stdout, 'main').at(-1), '?');
  }));

test('stage-runner-sem-espera-longa AC-7: only agent-*.jsonl of subagents/ is read', () =>
  withTmp((home) => {
    const root = join(home, 'root');
    sub(root, [aline({ id: 'm1', usage: u({ out: 5 }) })], { name: 'agent-1' });
    sub(root, [aline({ id: 'm2', usage: u({ out: 900 }) })], { name: 'other-1' });
    sub(root, [aline({ id: 'm3', usage: u({ out: 900 }) })], { name: 'xagent-1' });
    const data = parse(report([...PERIOD, '--root', root, '--json'], home));
    assert.deepEqual(data.map((o) => [o.agentType, o.spawns, o.calls, o.output]), [['pipeline-stage', 1, 1, 5]]);
  }));

test('stage-runner-sem-espera-longa AC-7: a date that does not exist is refused even when the range it rolls into is in order', () =>
  withTmp((home) => {
    const root = join(home, 'root');
    mkdirSync(root);
    for (const range of [['--from', '2026-02-30', '--to', '2026-03-31'], ['--from', '2026-02-01', '--to', '2026-02-30'], ['--from', '2026-04-31', '--to', '2026-05-31']]) {
      const r = report([...range, '--root', root], home);
      assert.equal(r.status, 2, range.join(' '));
      assert.match(r.stderr, /--from/);
      assert.equal(r.stdout, '');
    }
  }));

test('stage-runner-sem-espera-longa AC-7: each price of the R-9 table sits in its own column, per model', () =>
  withTmp((home) => {
    const table = {
      'claude-opus-5-5': { input: 4, w5: 5, w1h: 8, read: 0.2, out: 20 },
      'claude-sonnet-5-5': { input: 2, w5: 2.5, w1h: 4, read: 0.1, out: 10 },
      'claude-fable-5-1': { input: 10, w5: 12.5, w1h: 20, read: 0.25, out: 50 },
    };
    const root = join(home, 'root');
    const want = {};
    for (const [model, prices] of Object.entries(table)) {
      for (const [col, price] of Object.entries(prices)) {
        const type = `${model}.${col}`;
        want[type] = price;
        sub(root, [aline({ id: `m-${type}`, model, usage: u({ [col]: M }) })], { type, name: `agent-${type}` });
      }
    }
    const args = [...PERIOD, '--root', root];
    const data = parse(report([...args, '--json'], home));
    const text = report(args, home).stdout;
    assert.equal(data.length, Object.keys(want).length);
    for (const o of data) {
      assert.ok(Math.abs(o.cost - want[o.agentType]) < 1e-6, `${o.agentType}: ${o.cost}`);
      assert.equal(textLine(text, o.agentType).at(-1), fmt(want[o.agentType]), o.agentType);
    }
  }));

test('token-ledger AC-13 token-report prices a fast-mode call like token-ledger does (2x), same PRICES table', () => {
  const proj = join(mkdtempSync(join(tmpdir(), 'rep-fast-')), 'proj');
  mkdirSync(proj, { recursive: true });
  const line = { type: 'assistant', timestamp: '2026-11-11T12:00:00.000Z', gitBranch: 'worktree-alfa',
    message: { id: 'm1', model: 'claude-opus-5-5', usage: { input_tokens: 1000000, output_tokens: 0, speed: 'fast' } } };
  writeFileSync(join(proj, 's.jsonl'), JSON.stringify(line) + '\n');
  const rows = buildReport([proj], Date.parse('2026-11-11T00:00:00Z'), Date.parse('2026-11-12T00:00:00Z'));
  const ledger = callCost({ model: 'claude-opus-5-5', input: 1000000, cacheWrite5m: 0, cacheWrite1h: 0, cacheRead: 0, output: 0, speed: 'fast' });
  assert.equal(ledger, 8);
  assert.equal(rows[0].cost, ledger);
});
