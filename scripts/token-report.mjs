#!/usr/bin/env node
// Per-agent-type token and cost report over local Claude transcripts.
// Read-only: writes nothing to disk. Output holds only numbers and agent types.
// Usage: token-report.mjs --from <YYYY-MM-DD> --to <YYYY-MM-DD> [--root <dir>] [--json]
import { stripAgentPrefix } from './plugin-root.mjs';
import { engineProject } from './plugin-root.mjs';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { exitAfterFlush } from './exit-after-flush.mjs';

import { PRICES, priceFor } from './token-prices.mjs';

export { PRICES, priceFor };

const USAGE = 'usage: token-report.mjs --from <YYYY-MM-DD> --to <YYYY-MM-DD> [--root <dir>] [--json]';
const PAUSE_MS = 300_000;
const AGENT_TYPE_RE = /^[\w.:-]{1,64}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const NUM_KEYS = ['input', 'cacheWrite5m', 'cacheWrite1h', 'cacheRead', 'output'];

function parseArgs(argv) {
  const o = { json: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') o.json = true;
    else if (a === '--from' || a === '--to' || a === '--root') {
      if (i + 1 >= argv.length) return null;
      o[a.slice(2)] = argv[++i];
    }
    else return null;
  }
  return o;
}

function dayMs(s, endOfDay) {
  if (typeof s !== 'string' || !DATE_RE.test(s)) return null;
  const t = Date.parse(`${s}T00:00:00.000Z`);
  if (Number.isNaN(t) || new Date(t).toISOString().slice(0, 10) !== s) return null;
  return endOfDay ? t + 86_400_000 - 1 : t;
}

const subdirs = (d) => {
  try {
    return readdirSync(d, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => join(d, e.name)).sort();
  } catch {
    return [];
  }
};
const files = (d, re) => {
  try {
    return readdirSync(d, { withFileTypes: true }).filter((e) => e.isFile() && re.test(e.name)).map((e) => join(d, e.name));
  } catch {
    return [];
  }
};

function agentTypeOf(jsonlPath) {
  try {
    const t = stripAgentPrefix(JSON.parse(readFileSync(jsonlPath.replace(/\.jsonl$/, '.meta.json'), 'utf8'))?.agentType);
    return typeof t === 'string' && AGENT_TYPE_RE.test(t) ? t : 'unknown';
  } catch {
    return 'unknown';
  }
}

function collectFiles(dirs) {
  const out = [];
  for (const dir of dirs) {
    for (const f of files(dir, /\.jsonl$/)) out.push({ path: f, type: 'main' });
    for (const sess of subdirs(dir)) {
      for (const f of files(join(sess, 'subagents'), /^agent-.*\.jsonl$/)) out.push({ path: f, type: agentTypeOf(f) });
    }
  }
  return out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

const n = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

function toCall(line, file) {
  let j;
  try {
    j = JSON.parse(line);
  } catch {
    return null;
  }
  const m = j?.message;
  const u = m?.usage;
  if (j?.type !== 'assistant' || !m || typeof m.id !== 'string' || !u || typeof u !== 'object') return null;
  const ts = Date.parse(j.timestamp);
  if (Number.isNaN(ts)) return null;
  const cc = u.cache_creation;
  const hasDetail = cc && typeof cc === 'object';
  return {
    id: m.id,
    file,
    ts,
    model: m.model,
    // Fast mode doubles the prices (token-prices.mjs): the same call costs the same here and in token-ledger.
    speed: typeof u.speed === 'string' ? u.speed : null,
    input: n(u.input_tokens),
    cacheWrite5m: hasDetail ? n(cc.ephemeral_5m_input_tokens) : n(u.cache_creation_input_tokens),
    cacheWrite1h: hasDetail ? n(cc.ephemeral_1h_input_tokens) : 0,
    cacheRead: n(u.cache_read_input_tokens),
    output: n(u.output_tokens),
  };
}

export function buildReport(dirs, fromMs, toMs) {
  const fileList = collectFiles(dirs);
  const byId = new Map();
  fileList.forEach((f, idx) => {
    let text;
    try {
      text = readFileSync(f.path, 'utf8');
    } catch {
      return;
    }
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      const c = toCall(line, idx);
      if (c && NUM_KEYS.some((k) => c[k] !== 0)) byId.set(c.id, c);
    }
  });
  const perFile = new Map();
  for (const c of byId.values()) {
    if (!perFile.has(c.file)) perFile.set(c.file, []);
    perFile.get(c.file).push(c);
  }
  const groups = new Map();
  for (const [idx, calls] of perFile) {
    calls.sort((a, b) => a.ts - b.ts);
    const type = fileList[idx].type;
    let g = null;
    calls.forEach((c, i) => {
      if (c.ts < fromMs || c.ts > toMs) return;
      if (!g) {
        g = groups.get(type) ?? { agentType: type, spawns: 0, calls: 0, input: 0, cacheWrite5m: 0, cacheWrite1h: 0, cacheRead: 0, output: 0, postPauseWrite: 0, cost: 0 };
        groups.set(type, g);
        g.spawns++;
      }
      g.calls++;
      for (const k of NUM_KEYS) g[k] += c[k];
      if (i > 0 && c.ts - calls[i - 1].ts > PAUSE_MS) g.postPauseWrite += c.cacheWrite5m;
      const p = priceFor(c.model, { prompt: c.input + c.cacheWrite5m + c.cacheWrite1h + c.cacheRead, speed: c.speed });
      if (!p || g.cost === null) g.cost = null;
      else g.cost += NUM_KEYS.reduce((s, k) => s + (c[k] * p[k]) / 1e6, 0);
    });
  }
  const rows = [...groups.values()];
  for (const r of rows) if (r.cost !== null) r.cost = Number(r.cost.toFixed(6));
  return rows.sort((a, b) => (b.cost ?? -1) - (a.cost ?? -1) || (a.agentType < b.agentType ? -1 : 1));
}

export function defaultDirs() {
  const here = dirname(fileURLToPath(import.meta.url));
  const main = engineProject().replace(/\/\.claude\/worktrees\/[^/]+$/, '');
  const prefix = main.replace(/[/.]/g, '-');
  const projects = join(process.env.HOME || homedir(), '.claude', 'projects');
  return subdirs(projects).filter((d) => d.slice(projects.length + 1).startsWith(prefix));
}

function main() {
  const fail = (msg) => {
    process.stderr.write(`${msg}\n`);
    return exitAfterFlush(2);
  };
  const o = parseArgs(process.argv.slice(2));
  if (!o) return fail(`token-report: invalid argument\n${USAGE}`);
  const fromMs = dayMs(o.from, false);
  const toMs = dayMs(o.to, true);
  if (fromMs === null || toMs === null || fromMs > toMs) return fail(`token-report: --from and --to are required, YYYY-MM-DD, --from <= --to\n${USAGE}`);
  let dirs;
  if (o.root !== undefined) {
    if (!existsSync(o.root) || !statSync(o.root).isDirectory()) return fail('token-report: --root does not exist');
    dirs = subdirs(o.root);
  } else dirs = defaultDirs();
  const rows = buildReport(dirs, fromMs, toMs);
  if (o.json) {
    process.stdout.write(`${JSON.stringify(rows)}\n`);
    return;
  }
  if (!rows.length) {
    process.stdout.write('no data in the period\n');
    return;
  }
  const keys = ['agentType', 'spawns', 'calls', ...NUM_KEYS, 'postPauseWrite', 'cost'];
  const out = [keys.join(' ')];
  for (const r of rows) {
    out.push([...keys.slice(0, -1).map((k) => r[k]), r.cost === null ? '?' : r.cost.toFixed(2).replace('.', ',')].join(' '));
  }
  process.stdout.write(`${out.join('\n')}\n`);
}

import { runAsMain } from './run-as-main.mjs';
const mainArgv1 = process.argv[1];
const mainUrl = import.meta.url;
if (runAsMain(mainArgv1, mainUrl)) main();
