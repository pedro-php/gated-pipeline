// Token ledger (item token-ledger): calls, attribution, stages, roles, section, card and CLI.
import { cli as gcli, cliShort as gcliShort } from "./plugin-root.mjs";
import { stripAgentPrefix } from './plugin-root.mjs';
import { accessSync, constants, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { ledgerDir } from './gate-stats.mjs';
import { callCost } from './token-prices.mjs';
import { defaultDirs } from './token-report.mjs';
import { L, reEsc } from './locale.mjs';
import { allBasesOf, loadConfig } from './config.mjs';

const NUM_KEYS = ['input', 'cacheWrite5m', 'cacheWrite1h', 'cacheRead', 'output'];
const AGENT_TYPE_RE = /^[\w.:-]{1,64}$/;
const LENS_ROLES = new Set(['validator-judge', 'validator-depth', 'validator-refute']);
const LENSES = ['tenancy-perms', 'concurrency', 'input-validation', 'contract', 'mobile-platform', 'design-system', 'preflight', 'depth', 'spec-blind', 'refute'];
const LENS_RES = LENSES.map((l) => [l, new RegExp(`(?<![\\w-])${l}(?![\\w-])`, 'i')]);
// The subagent type whose wf.mjs commands open windows when the item has no event log (AC-5).
const STAGE_AGENT = 'pipeline-stage';

export function roleOf({ main, agentType, description } = {}) {
  if (main) return L('ledger.mainRole');
  if (typeof agentType !== 'string' || !AGENT_TYPE_RE.test(agentType)) return 'unknown';
  if (!LENS_ROLES.has(agentType)) return agentType;
  let best = null;
  if (typeof description === 'string') {
    for (const [lens, re] of LENS_RES) {
      const m = re.exec(description);
      if (m && (best === null || m.index < best.index)) best = { lens, index: m.index };
    }
  }
  return `${agentType} · ${best ? best.lens : '?'}`;
}

const listDir = (d) => {
  try {
    return readdirSync(d, { withFileTypes: true });
  } catch {
    return [];
  }
};
const num = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);
const parseLine = (line) => {
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
};

function collect(dirs) {
  const out = [];
  for (const dir of dirs) {
    for (const e of listDir(dir)) {
      if (e.isFile() && /\.jsonl$/.test(e.name)) out.push({ path: join(dir, e.name), dir, session: e.name.replace(/\.jsonl$/, ''), main: true });
      else if (e.isDirectory()) {
        const sub = join(dir, e.name, 'subagents');
        for (const f of listDir(sub)) {
          if (f.isFile() && /^agent-.*\.jsonl$/.test(f.name)) out.push({ path: join(sub, f.name), dir, session: e.name, main: false });
        }
      }
    }
  }
  return out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

function metaOf(path) {
  try {
    const j = JSON.parse(readFileSync(path.replace(/\.jsonl$/, '.meta.json'), 'utf8'));
    return { agentType: stripAgentPrefix(j?.agentType), description: j?.description };
  } catch {
    return {};
  }
}

export function readCalls(dirs = defaultDirs()) {
  const files = collect(dirs);
  const textOf = (p) => {
    try {
      return readFileSync(p, 'utf8');
    } catch {
      return '';
    }
  };
  // Branch of each session: first gitBranch seen in its main file, inherited by subagent lines without one.
  // One file in memory at a time; lines without the key cannot carry it.
  const sessionBranch = new Map();
  for (const f of files) {
    if (!f.main) continue;
    for (const line of textOf(f.path).split('\n')) {
      if (!line.includes('"gitBranch"')) continue;
      const b = line.trim() ? parseLine(line)?.gitBranch : null;
      if (typeof b === 'string' && b) {
        sessionBranch.set(`${f.dir}\0${f.session}`, b);
        break;
      }
    }
  }
  const byId = new Map();
  files.forEach((f, idx) => {
    const fallback = sessionBranch.get(`${f.dir}\0${f.session}`) ?? null;
    const role = roleOf({ main: f.main, ...(f.main ? {} : metaOf(f.path)) });
    for (const line of textOf(f.path).split('\n')) {
      if (!line.includes('"usage"')) continue;
      const j = parseLine(line);
      const m = j?.message;
      const u = m?.usage;
      if (j?.type !== 'assistant' || !m || typeof m.id !== 'string' || !u || typeof u !== 'object') continue;
      const ts = Date.parse(j.timestamp);
      if (Number.isNaN(ts)) continue;
      const cc = u.cache_creation;
      const detail = cc && typeof cc === 'object';
      const call = {
        id: m.id,
        session: f.session,
        file: idx,
        role,
        ts,
        model: m.model,
        speed: typeof u.speed === 'string' ? u.speed : null,
        branch: typeof j.gitBranch === 'string' && j.gitBranch ? j.gitBranch : fallback,
        input: num(u.input_tokens),
        cacheWrite5m: detail ? num(cc.ephemeral_5m_input_tokens) : num(u.cache_creation_input_tokens),
        cacheWrite1h: detail ? num(cc.ephemeral_1h_input_tokens) : 0,
        cacheRead: num(u.cache_read_input_tokens),
        output: num(u.output_tokens),
      };
      if (NUM_KEYS.some((k) => call[k] !== 0)) byId.set(call.id, call);
    }
  });
  return [...byId.values()];
}

const WORKTREE = 'worktree-';
const dayOf = (ms) => new Date(ms).toISOString().slice(0, 10);
const atMs = (e) => Date.parse(e.at);

// Doc of a slug for a call day: greatest date <= day, else the smallest date.
function pickDoc(docs, day) {
  const sorted = [...docs].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  let chosen = sorted[0];
  for (const d of sorted) if (d.date <= day) chosen = d;
  return chosen;
}

export function attribute(calls, items, eventsBySlug = {}, cuts = {}) {
  const docsBySlug = new Map();
  for (const it of items) {
    if (!docsBySlug.has(it.slug)) docsBySlug.set(it.slug, []);
    docsBySlug.get(it.slug).push(it);
  }
  const slugOfBranch = (b) => (typeof b === 'string' && b.startsWith(WORKTREE) && docsBySlug.has(b.slice(WORKTREE.length)) ? b.slice(WORKTREE.length) : null);
  const sessionSlugs = new Map();
  for (const c of calls) {
    const s = slugOfBranch(c.branch);
    if (s) {
      if (!sessionSlugs.has(c.session)) sessionSlugs.set(c.session, new Set());
      sessionSlugs.get(c.session).add(s);
    }
  }
  const result = { items: {}, outside: [] };
  const give = (slug, c) => {
    const doc = pickDoc(docsBySlug.get(slug), dayOf(c.ts));
    (result.items[doc.docPath] ??= []).push(c);
  };
  for (const c of calls) {
    const direct = slugOfBranch(c.branch);
    if (direct) {
      give(direct, c);
      continue;
    }
    let best = null;
    if (!(typeof c.branch === 'string' && c.branch.startsWith(WORKTREE))) {
      for (const slug of sessionSlugs.get(c.session) ?? []) {
        const cut = Date.parse(cuts[slug]);
        if (Number.isNaN(cut) || c.ts > cut) continue;
        let finish = null;
        for (const e of eventsBySlug[slug] ?? []) {
          if (e.event === 'finish' && atMs(e) <= c.ts && (finish === null || atMs(e) >= finish)) finish = atMs(e);
        }
        if (finish !== null && (best === null || finish > best.finish)) best = { slug, finish };
      }
    }
    if (best) give(best.slug, c);
    else result.outside.push(c);
  }
  return result;
}

export function stageOf(ts, events = []) {
  if (!events.length) return L('ledger.stageUnknown');
  const sorted = events.map((e, i) => ({ e, i, t: atMs(e) })).sort((a, b) => a.t - b.t || a.i - b.i);
  let last = null;
  for (const x of sorted) if (x.t <= ts) last = x.e;
  if (!last) return L('ledger.preStart');
  switch (last.event) {
    case 'finish':
      return 'merge';
    case 'bail':
      return 'bail';
    case 'round':
      return `validation r${last.round}`;
    default:
      return last.stage === 'validation' ? 'validation r0' : last.stage;
  }
}

const STAGES = ['specs', 'tests', 'implementation', 'validation', 'docs'];
const SEP_RE = /&&|\|\||;|\|/;
const unquote = (t) => t.replace(/^["']|["']$/g, '');
const WORKTREE_DIR_RE = /(?:^|\/)\.claude\/worktrees\/([^/]+)/;

function eventOfCommand(command, slug) {
  // wf.mjs acts on the checkout of its working directory: the last `cd` before the script decides it.
  // A `cd` into another item's worktree (`.claude/worktrees/<other slug>`) makes the command that item's.
  let cdWorktree = null;
  for (const seg of String(command).split(SEP_RE)) {
    const tokens = seg.trim().split(/\s+/).filter(Boolean);
    if (unquote(tokens[0] ?? '') === 'cd') {
      cdWorktree = WORKTREE_DIR_RE.exec(unquote(tokens[1] ?? ''))?.[1] ?? null;
      continue;
    }
    if (tokens.includes('--help')) continue;
    const i = tokens.findIndex((t) => unquote(t).endsWith('wf.mjs'));
    if (i < 0) continue;
    // The script must be the program being run: preceded by node (or rtk), or first in the segment.
    if (i > 0 && !/(^|\/)(node|rtk)$/.test(unquote(tokens[i - 1]))) continue;
    if (cdWorktree !== null && cdWorktree !== slug) return null;
    const verb = tokens[i + 1];
    const arg = tokens[i + 2] === undefined ? undefined : unquote(tokens[i + 2]);
    if (verb === 'start' && arg === slug) {
      const lane = tokens[i + 3] === undefined ? undefined : unquote(tokens[i + 3]);
      return { event: 'start', stage: lane === 'hotfix' ? 'tests' : 'specs' };
    }
    if (verb === 'stage' && STAGES.includes(arg)) return { event: 'stage', stage: arg };
    if (verb === 'round' && arg === 'start') return { event: 'round', stage: null };
    if (verb === 'finish') return { event: 'finish', stage: null };
    if (verb === 'bail') return { event: 'bail', stage: null };
  }
  return null;
}

// lines: transcript lines of the item's sessions — all of them at once, as JSON strings or already parsed
// objects. One stream per item: rounds are numbered in time order over every session (a round started in a
// second conversation is r2). In a session that served two items, the other item's stage/round/finish/bail
// are not this item's: a command is dropped when its own line is on another `worktree-*` branch, or when the
// command `cd`s into another item's worktree. Any other line counts — the item's branch, a line without
// gitBranch, and a line of the main checkout (`development`): the item's own `cd <worktree> && wf.mjs finish`
// run after ExitWorktree. A tool_use seen twice (a resumed session's copy) counts once.
export function inferEvents(lines, slug) {
  const parsed = lines.map((l) => (typeof l === 'string' ? (l.trim() ? parseLine(l) : null) : l)).filter(Boolean);
  const failed = new Map();
  for (const j of parsed) {
    const content = j?.message?.content;
    if (!Array.isArray(content)) continue;
    for (const b of content) if (b?.type === 'tool_result' && typeof b.tool_use_id === 'string') failed.set(b.tool_use_id, b.is_error === true);
  }
  const branch = `${WORKTREE}${slug}`;
  const found = [];
  const seen = new Set();
  parsed.forEach((j, order) => {
    const content = j?.message?.content;
    if (j.type !== 'assistant' || !Array.isArray(content)) return;
    if (typeof j.gitBranch === 'string' && j.gitBranch.startsWith(WORKTREE) && j.gitBranch !== branch) return;
    const t = Date.parse(j.timestamp);
    if (Number.isNaN(t)) return;
    for (const b of content) {
      if (b?.type !== 'tool_use' || b.name !== 'Bash' || failed.get(b.id) !== false || seen.has(b.id)) continue;
      const ev = eventOfCommand(b.input?.command, slug);
      if (!ev) continue;
      seen.add(b.id);
      found.push({ t, order, at: j.timestamp, ...ev });
    }
  });
  found.sort((a, b) => a.t - b.t || a.order - b.order);
  let rounds = 0;
  return found.map((f) => ({ slug, startToken: null, event: f.event, stage: f.stage, round: f.event === 'round' ? ++rounds : null, at: f.at }));
}

// ---- ledger, section, card -------------------------------------------------------------------

const MODEL_RE = /^[a-z0-9][a-z0-9.-]{0,63}$/;
const shownModel = (m) => (typeof m === 'string' && MODEL_RE.test(m) ? m : 'invalid-model');
const COMMENT = `<!-- ${L('ledger.comment')} -->`;
const SECTION_TITLE = `## ${L('heading.tokenCost')}`;
const NO_DATA = L('ledger.noData');
const STAGE_HEADER = L('ledger.stageColumns').split('|');
const group = (s) => String(s).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
const fmtInt = (n) => group(Math.round(n));
// Half-up rounding to cents; the epsilon absorbs binary float noise (true values are multiples of 1e-9 US$).
function fmtUsd(x) {
  const cents = Math.floor(x * 100 + 0.5 + 1e-8);
  const s = String(cents).padStart(3, '0');
  return `${group(s.slice(0, -2))},${s.slice(-2)}`;
}
const toNum = (s) => Number(s.replace(/\./g, '').replace(',', '.'));
const tokensOf = (o) => NUM_KEYS.reduce((s, k) => s + o[k], 0);
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

const FIXED_STAGES = [L('ledger.preStart'), 'specs', 'tests', 'implementation'];
const TAIL_STAGES = ['docs', 'merge', 'bail', L('ledger.stageUnknown')];
function stageKey(s) {
  const i = FIXED_STAGES.indexOf(s);
  if (i >= 0) return [i, 0, s];
  const m = /^validation r(\d+)$/.exec(s);
  if (m) return [FIXED_STAGES.length, Number(m[1]), s];
  const t = TAIL_STAGES.indexOf(s);
  return [FIXED_STAGES.length + 1 + (t >= 0 ? t : TAIL_STAGES.length), 0, s];
}
function cmpStage(a, b) {
  const x = stageKey(a);
  const y = stageKey(b);
  return x[0] - y[0] || x[1] - y[1] || cmp(x[2], y[2]);
}

export function buildLedger(calls, events, cut, cutLabel) {
  const stages = new Map();
  const unpriced = new Set();
  let total = 0;
  let usdExact = 0;
  for (const c of calls) {
    const name = stageOf(c.ts, events);
    let st = stages.get(name);
    if (!st) {
      st = { stage: name, input: 0, cacheWrite5m: 0, cacheWrite1h: 0, cacheRead: 0, output: 0, usdExact: 0, unpriced: false, roleMap: new Map() };
      stages.set(name, st);
    }
    let role = st.roleMap.get(c.role);
    if (!role) {
      role = { role: c.role, calls: 0, tokens: 0, usdExact: 0, unpriced: false };
      st.roleMap.set(c.role, role);
    }
    for (const k of NUM_KEYS) st[k] += c[k];
    const tk = tokensOf(c);
    total += tk;
    role.calls += 1;
    role.tokens += tk;
    const cost = callCost(c);
    if (cost === null) {
      unpriced.add(shownModel(c.model));
      st.unpriced = true;
      role.unpriced = true;
    } else {
      usdExact += cost;
      st.usdExact += cost;
      role.usdExact += cost;
    }
  }
  const out = [...stages.values()]
    .sort((a, b) => cmpStage(a.stage, b.stage))
    .map(({ roleMap, ...st }) => ({
      ...st,
      roles: [...roleMap.values()].sort((a, b) => b.usdExact - a.usdExact || cmp(a.role, b.role)),
    }));
  return { total, usdExact, unpriced: [...unpriced].sort(), cut, cutLabel, stages: out };
}

export function renderSection(ledger) {
  const head = [SECTION_TITLE, '', COMMENT, ''];
  if (ledger && typeof ledger.noData === 'string') return [...head, `- **Total:** ${NO_DATA} — ${ledger.noData}`, ''].join('\n');
  const usd = (x, bad) => (bad ? '?' : fmtUsd(x));
  const hasBad = ledger.unpriced.length > 0;
  const money = hasBad ? `≥ US$ ${fmtUsd(ledger.usdExact)} (${L('ledger.unpriced')}: ${ledger.unpriced.join(', ')})` : `US$ ${fmtUsd(ledger.usdExact)}`;
  const sums = Object.fromEntries(NUM_KEYS.map((k) => [k, ledger.stages.reduce((s, st) => s + st[k], 0)]));
  const row = (cells) => `| ${cells.join(' | ')} |`;
  const lines = [
    ...head,
    `- **Total:** ${fmtInt(ledger.total)} tokens · ${money} · ${L('ledger.cut')} ${ledger.cut} (${ledger.cutLabel})`,
    '',
    row(STAGE_HEADER),
    '|---|---|---|---|---|---|---|',
    ...ledger.stages.map((st) => row([st.stage, ...NUM_KEYS.map((k) => fmtInt(st[k])), usd(st.usdExact, st.unpriced)])),
    row(['total', ...NUM_KEYS.map((k) => fmtInt(sums[k])), usd(ledger.usdExact, hasBad)]),
    '',
    row(L('ledger.roleColumns').split('|')),
    '|---|---|---|---|---|',
    ...ledger.stages.flatMap((st) => st.roles.map((r) => row([st.stage, r.role, fmtInt(r.calls), fmtInt(r.tokens), usd(r.usdExact, r.unpriced)]))),
    '',
  ];
  return lines.join('\n');
}

// [start, end) of the `## Token cost` section inside a doc, or null.
function findSection(text) {
  const m = new RegExp(`^${reEsc(SECTION_TITLE)}[ \\t]*$`, 'm').exec(text);
  if (!m) return null;
  const next = /^## /m.exec(text.slice(m.index + m[0].length));
  return { start: m.index, end: next ? m.index + m[0].length + next.index : text.length };
}
const cellsOf = (line) => line.split('|').slice(1, -1).map((c) => c.trim());
const TOTAL_RE = new RegExp(
  `^- \\*\\*Total:\\*\\* ([\\d.]+) tokens · (≥ )?US\\$ ([\\d.]+,\\d{2})(?: \\(${reEsc(L('ledger.unpriced'))}: ([^)]*)\\))? · ${reEsc(L('ledger.cut'))} (\\S+) \\((merge|${reEsc(L('ledger.page'))})(, ${reEsc(L('ledger.partial'))})?\\)\\s*$`,
);
const MONEY_RE = /^\d{1,3}(?:\.\d{3})*,\d{2}$/;
const INT_RE = /^\d{1,3}(?:\.\d{3})*$/;

export function parseSection(md) {
  const text = String(md ?? '');
  const at = findSection(text);
  const sec = at ? text.slice(at.start, at.end) : text.includes('- **Total:**') ? text : null;
  if (sec === null) return { unavailable: 'section missing' };
  const lines = sec.split('\n');
  const tl = lines.find((l) => l.startsWith('- **Total:**'));
  const bad = { unavailable: 'section unreadable' };
  if (!tl) return bad;
  const nd = new RegExp(`^- \\*\\*Total:\\*\\* ${reEsc(NO_DATA)} — (.+)$`).exec(tl);
  if (nd) return { unavailable: nd[1].trim() };
  const m = TOTAL_RE.exec(tl);
  if (!m || !INT_RE.test(m[1]) || Number.isNaN(Date.parse(m[5]))) return bad;
  const unpriced = m[4] ? m[4].split(', ') : [];
  const h = lines.findIndex((l) => cellsOf(l)[0] === STAGE_HEADER[0] && cellsOf(l)[1] === STAGE_HEADER[1]);
  if (h < 0) return bad;
  const stages = [];
  for (let i = h + 2; i < lines.length && lines[i].startsWith('|'); i += 1) {
    const c = cellsOf(lines[i]);
    if (c.length !== 7) return bad;
    if (c[0] === 'total') continue;
    const nums = c.slice(1, 6);
    if (!nums.every((x) => INT_RE.test(x)) || !(c[6] === '?' || MONEY_RE.test(c[6]))) return bad;
    const [input, cacheWrite5m, cacheWrite1h, cacheRead, output] = nums.map((x) => Number(x.replace(/\./g, '')));
    stages.push({ stage: c[0], input, cacheWrite5m, cacheWrite1h, cacheRead, output, usd: c[6] === '?' ? null : toNum(c[6]) });
  }
  const value = toNum(m[3]);
  return {
    total: Number(m[1].replace(/\./g, '')),
    usd: m[2] ? null : value,
    usdMin: value,
    partial: Boolean(m[7]),
    unpriced,
    cut: m[5],
    cutLabel: m[6],
    stages,
  };
}

const LANES = ['feature', 'fix', 'hotfix', 'retire'];
const LANE_OF = { features: 'feature', fixes: 'fix', hotfixes: 'hotfix', retires: 'retire' };
const laneName = (l) => LANE_OF[l] ?? l;
const BRT_MS = 3 * 3600 * 1000;
const brtDay = (ms) => new Date(ms - BRT_MS).toISOString().slice(0, 10);
const ROW_RE = /^\| (\d{4}-\d{2}-\d{2}) \| ([\d.]+) \| ([\d.]+) \| ([\d.]+) \| ([\d.]+) \| ([\d.]+) \| (?:≥ )?(\d{1,3}(?:\.\d{3})*,\d{2}) \|$/;

// Rows of `## Outside items` of a card: { rows: [{ day, line }], bad: 1-based line number | null }.
function outsideRows(card) {
  const lines = String(card ?? '').split('\n');
  const i = lines.findIndex((l) => l.trim() === `## ${L('ledger.cardOutside')}`);
  const rows = [];
  if (i < 0) return { rows, bad: null };
  for (let j = i + 1; j < lines.length && !/^## /.test(lines[j]); j += 1) {
    const l = lines[j];
    if (!l.startsWith('|') || /^\|[-| ]+\|$/.test(l) || cellsOf(l)[0] === L('ledger.cardOutsideColumns').split('|')[0]) continue;
    const m = ROW_RE.exec(l);
    if (!m) return { rows, bad: j + 1 };
    rows.push({ day: m[1], line: l });
  }
  return { rows, bad: null };
}

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};

// coveredDays: the days (America/Sao_Paulo) with at least one call on disk, any destination; it includes
// every day of outsideDays. Without it, the days from oldestDay on count as covered.
export function renderCard({ docs = [], outsideDays = [], oldestDay = null, coveredDays = null, previousCard = '', now = null } = {}) {
  const prev = String(previousCard ?? '');
  const iso = new Date(now ?? Date.now()).toISOString().replace(/\.\d+Z$/, 'Z');
  const stamp = /^timestamp: (\S+)$/m.exec(prev)?.[1] ?? iso;
  const items = docs
    .map((d) => ({ ...d, lane: laneName(d.lane), parsed: d.section ? parseSection(d.section) : { unavailable: 'section missing' } }))
    .sort((a, b) => cmp(b.date, a.date) || cmp(a.slug, b.slug) || cmp(a.docPath, b.docPath));
  const itemLines = items.map((d) => {
    const p = d.parsed;
    const money = p.unavailable ? `${NO_DATA} — ${p.unavailable}` : p.usd === null ? `≥ ${fmtUsd(p.usdMin)}` : fmtUsd(p.usd);
    return `| ${d.date} | ${d.slug} | ${d.lane} | ${p.unavailable ? '—' : fmtInt(p.total)} | ${money} |`;
  });
  const laneLines = [];
  const stageLines = [];
  for (const lane of LANES) {
    const ok = items.filter((d) => d.lane === lane && !d.parsed.unavailable && d.parsed.usd !== null);
    if (!ok.length) {
      laneLines.push(`| ${lane} | 0 | — | — |`);
      continue;
    }
    const cents = ok.map((d) => Math.round(d.parsed.usd * 100));
    laneLines.push(`| ${lane} | ${ok.length} | ${fmtUsd(cents.reduce((s, c) => s + c, 0) / ok.length / 100)} | ${fmtUsd(median(cents) / 100)} |`);
    const per = new Map();
    for (const d of ok) for (const st of d.parsed.stages) per.set(st.stage, (per.get(st.stage) ?? 0) + Math.round((st.usd ?? 0) * 100));
    for (const name of [...per.keys()].sort(cmpStage)) stageLines.push(`| ${lane} | ${name} | ${fmtUsd(per.get(name) / ok.length / 100)} |`);
  }
  // A previous row is kept as it was when no transcript on disk covers its day any more — before the oldest
  // call, or between days that still have calls when that day's sessions were deleted: outside spend never
  // vanishes with its transcripts. A covered day is recomputed from the transcripts (even to no row, when its
  // outside calls now belong to an item).
  const covered = Array.isArray(coveredDays) ? new Set(coveredDays) : null;
  const uncovered = (day) => (covered ? !covered.has(day) : oldestDay === null || day < oldestDay);
  const old = outsideRows(prev).rows.filter((r) => uncovered(r.day));
  const fresh = outsideDays
    .filter((d) => oldestDay === null || d.day >= oldestDay)
    .map((d) => ({
      day: d.day,
      line: `| ${d.day} | ${NUM_KEYS.map((k) => fmtInt(d[k])).join(' | ')} | ${d.unpriced ? '≥ ' : ''}${fmtUsd(d.usdExact)} |`,
    }));
  const outLines = [...old, ...fresh].sort((a, b) => cmp(b.day, a.day)).map((r) => r.line);
  return [
    '---',
    'type: Guide',
    `title: "${L('ledger.cardTitle')}"`,
    `description: "${L('ledger.cardDescription')}"`,
    `timestamp: ${stamp}`,
    '---',
    `# ${L('ledger.cardTitle')}`,
    '',
    L('ledger.cardIntro').replace('<cli>', `\`${gcliShort("token-ledger")} card\``),
    '',
    `## ${L('ledger.cardByItem')}`,
    '',
    cardRow(L('ledger.cardItemColumns')),
    '|---|---|---|---|---|',
    ...itemLines,
    '',
    `## ${L('ledger.cardByLane')}`,
    '',
    cardRow(L('ledger.cardLaneColumns')),
    '|---|---|---|---|',
    ...laneLines,
    '',
    cardRow(L('ledger.cardLaneStageColumns')),
    '|---|---|---|',
    ...stageLines,
    '',
    `## ${L('ledger.cardOutside')}`,
    '',
    cardRow(L('ledger.cardOutsideColumns')),
    '|---|---|---|---|---|---|---|',
    ...outLines,
    '',
  ].join('\n');
}

// ---- CLI --------------------------------------------------------------------------------------

const USAGE = 'usage: token-ledger.mjs item|card|backfill [--write] [--root <transcripts dir>] [--doc <path>]';
const LANE_DIRS = ['features', 'fixes', 'hotfixes', 'retires'];
const DOC_NAME_RE = /^(\d{4}-\d{2}-\d{2})-([a-z0-9-]+)\.md$/;
const SLUG_RE = /^[a-z0-9-]+$/;
const EVENT_NAMES = new Set(['start', 'stage', 'round', 'finish', 'bail']);

function parseArgs(argv) {
  const o = { sub: null, write: false, root: null, doc: null };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--write') o.write = true;
    else if (a === '--root' || a === '--doc') {
      const v = argv[i + 1];
      if (v === undefined || v.startsWith('--')) return null;
      o[a.slice(2)] = v;
      i += 1;
    } else if (!a.startsWith('--') && o.sub === null && ['item', 'card', 'backfill'].includes(a)) o.sub = a;
    else return null;
  }
  return o.sub ? o : null;
}

const isDir = (p) => {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
};
const readText = (p) => {
  try {
    return readFileSync(p, 'utf8');
  } catch {
    return null;
  }
};

function atomicWrite(path, text) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = join(dirname(path), `.${basename(path)}.${process.pid}.tmp`);
  writeFileSync(tmp, text);
  renameSync(tmp, path);
}

function loadDocs(repo) {
  const docs = [];
  for (const dir of LANE_DIRS) {
    for (const e of listDir(join(repo, 'docs', dir))) {
      const m = e.isFile() ? DOC_NAME_RE.exec(e.name) : null;
      if (m) docs.push({ slug: m[2], date: m[1], lane: laneName(dir), docPath: `docs/${dir}/${e.name}` });
    }
  }
  return docs.sort((a, b) => cmp(a.docPath, b.docPath));
}

const byAt = (list) =>
  list
    .map((e, i) => ({ e, i }))
    .sort((a, b) => Date.parse(a.e.at) - Date.parse(b.e.at) || a.i - b.i)
    .map((x) => x.e);

function readStageEvents(repo) {
  const bySlug = {};
  const where = ledgerDir(repo);
  const text = where.error ? null : readText(join(where.dir, 'stage-events.jsonl'));
  let invalid = 0;
  for (const line of (text ?? '').split('\n')) {
    if (!line.trim()) continue;
    const j = parseLine(line);
    const keys = j && typeof j === 'object' ? Object.keys(j) : [];
    const ok =
      keys.length === 6 &&
      ['slug', 'startToken', 'event', 'stage', 'round', 'at'].every((k) => keys.includes(k)) &&
      typeof j.slug === 'string' &&
      (j.startToken === null || typeof j.startToken === 'string') &&
      EVENT_NAMES.has(j.event) &&
      (j.stage === null || typeof j.stage === 'string') &&
      (j.round === null || Number.isInteger(j.round)) &&
      typeof j.at === 'string' &&
      !Number.isNaN(Date.parse(j.at));
    if (!ok) {
      invalid += 1;
      continue;
    }
    (bySlug[j.slug] ??= []).push(j);
  }
  for (const k of Object.keys(bySlug)) bySlug[k] = byAt(bySlug[k]);
  return { bySlug, invalid };
}

function mergeCutOf(repo, slug) {
  if (!SLUG_RE.test(slug)) return null;
  const subject = `Merge branch '${WORKTREE}${slug}'`;
  // Every branch an item merges into: a /hotfix may have merged into `main`.
  let bases = ['development'];
  try {
    bases = allBasesOf(loadConfig(repo));
  } catch {
    /* an unreadable config: the default base */
  }
  const refs = bases.filter((b) => spawnSync('git', ['-C', repo, 'rev-parse', '--verify', '--quiet', `refs/heads/${b}`]).status === 0);
  const r = spawnSync('git', ['-C', repo, 'log', ...(refs.length ? refs : ['development']), '--fixed-strings', `--grep=${subject}`, '--format=%ct%x09%s'], { encoding: 'utf8' });
  if (r.status !== 0) return null;
  // --grep matches substrings (worktree-alpha also matches worktree-alpha-2): keep the newest exact subject.
  for (const line of r.stdout.split('\n')) {
    const [ct, ...rest] = line.split('\t');
    const s = rest.join('\t');
    if (!/^\d+$/.test(ct ?? '')) continue;
    if (s === subject || s.startsWith(`${subject} into `)) return new Date(Number(ct) * 1000).toISOString();
  }
  return null;
}

function buildContext(repo, o) {
  const nowMs = Date.parse(process.env.TOKEN_LEDGER_NOW ?? '');
  const now = new Date(Number.isNaN(nowMs) ? Date.now() : nowMs).toISOString();
  const rootDir = o.root ?? process.env.TOKEN_LEDGER_ROOT ?? null;
  const dirs = rootDir === null ? defaultDirs() : listDir(rootDir).filter((e) => e.isDirectory()).map((e) => join(rootDir, e.name));
  const calls = readCalls(dirs);
  const docs = loadDocs(repo);
  const logged = readStageEvents(repo);
  if (logged.invalid) process.stderr.write(`stage-events: ${logged.invalid} invalid line(s) ignored\n`);
  const eventCache = new Map();
  // Per transcript file: the wf.mjs Bash tool_use lines and the tool_result lines answering them, parsed down
  // to the fields inferEvents reads. A line kept as the string split() returns would pin the whole file text
  // in memory (a V8 sliced string) for as long as the cache lives: every session of every item at once.
  const wfLinesOf = (text) => {
    const all = text.split('\n');
    const ids = new Set();
    const kept = [];
    for (const l of all) {
      if (!l.includes('wf.mjs') || !l.includes('"tool_use"')) continue;
      const j = parseLine(l);
      const content = j?.message?.content;
      if (!Array.isArray(content)) continue;
      const uses = content
        .filter((b) => b?.type === 'tool_use' && b.name === 'Bash' && typeof b.id === 'string')
        .map((b) => ({ type: b.type, id: b.id, name: b.name, input: { command: b.input?.command } }));
      if (!uses.length) continue;
      for (const b of uses) ids.add(b.id);
      kept.push({ type: j.type, timestamp: j.timestamp, gitBranch: j.gitBranch, message: { content: uses } });
    }
    for (const l of all) {
      if (!l.includes('"tool_result"')) continue;
      if (![...l.matchAll(/"tool_use_id":"([^"]+)"/g)].some((m) => ids.has(m[1]))) continue;
      const content = parseLine(l)?.message?.content;
      if (!Array.isArray(content)) continue;
      const results = content
        .filter((b) => b?.type === 'tool_result' && ids.has(b.tool_use_id))
        .map((b) => ({ type: b.type, tool_use_id: b.tool_use_id, is_error: b.is_error }));
      if (results.length) kept.push({ type: 'user', message: { content: results } });
    }
    return kept;
  };
  // The item's session is its main file and its subagents/agent-*.jsonl. Of the subagents, only the stage
  // agent (`pipeline-stage`) moves the item's stages and rounds; the others run wf.mjs in scratch repos or
  // carry it as text (heredoc test fixtures, `node -e` probes), so their commands are not the item's.
  const sessionLines = new Map();
  const linesOfSession = (s) => {
    if (sessionLines.has(s)) return sessionLines.get(s);
    let kept = null;
    for (const d of dirs) {
      const text = readText(join(d, `${s}.jsonl`));
      if (text === null) continue;
      kept = wfLinesOf(text);
      const sub = join(d, s, 'subagents');
      const names = listDir(sub)
        .filter((f) => f.isFile() && /^agent-.*\.jsonl$/.test(f.name))
        .map((f) => f.name)
        .sort();
      for (const name of names) {
        if (metaOf(join(sub, name)).agentType !== STAGE_AGENT) continue;
        const subText = readText(join(sub, name));
        if (subText !== null) for (const l of wfLinesOf(subText)) kept.push(l);
      }
      break;
    }
    sessionLines.set(s, kept);
    return kept;
  };
  const eventsOf = (slug) => {
    if (eventCache.has(slug)) return eventCache.get(slug);
    const registered = logged.bySlug[slug] ?? [];
    let ev = registered;
    {
      const sessions = [...new Set(calls.filter((c) => c.branch === `${WORKTREE}${slug}` && c.role === L('ledger.mainRole')).map((c) => c.session))].sort();
      // Every session of the item in one inference: round numbers keep counting from one conversation to the next.
      ev = byAt(withInferredPrefix(registered, inferEvents(sessions.flatMap((s) => linesOfSession(s) ?? []), slug)));
    }
    eventCache.set(slug, ev);
    return ev;
  };
  const mergeCache = new Map();
  const mergeCut = (slug) => {
    if (!mergeCache.has(slug)) mergeCache.set(slug, mergeCutOf(repo, slug));
    return mergeCache.get(slug);
  };
  const branchSlugs = new Set(calls.filter((c) => c.branch?.startsWith(WORKTREE)).map((c) => c.branch.slice(WORKTREE.length)));
  const slugs = [...new Set(docs.map((d) => d.slug))].filter((s) => branchSlugs.has(s));
  const eventsBySlug = Object.fromEntries(slugs.map((s) => [s, eventsOf(s)]));
  const cuts = Object.fromEntries(slugs.map((s) => [s, (s === o.nowSlug ? now : o.sub !== 'item' ? mergeCut(s) : null) ?? now]));
  const attributed = attribute(calls, docs, eventsBySlug, cuts);
  const oldestDay = calls.length ? brtDay(calls.reduce((m, c) => (c.ts < m ? c.ts : m), Infinity)) : null;
  const coveredDays = [...new Set(calls.map((c) => brtDay(c.ts)))].sort();
  return { repo, now, calls, docs, eventsOf, mergeCut, attributed, oldestDay, coveredDays };
}

function sectionFor(ctx, d, useMerge) {
  // useMerge === 'now': the merge hook closes the item with cut = now (the AC-2.c tail included).
  const mc = useMerge === 'now' ? ctx.now : useMerge ? ctx.mergeCut(d.slug) : null;
  const cut = mc ?? ctx.now;
  const usable = (ctx.attributed.items[d.docPath] ?? []).filter((c) => c.ts <= Date.parse(cut));
  const before = ctx.oldestDay !== null && d.date < ctx.oldestDay;
  if (!usable.length) return { noData: before ? `${L('ledger.transcriptsBefore')} ${ctx.oldestDay}` : L('ledger.noTranscript') };
  const label = mc ? (before ? `merge, ${L('ledger.partial')}` : 'merge') : L('ledger.page');
  return buildLedger(usable, ctx.eventsOf(d.slug), cut, label);
}

const isClosed = (text) => {
  const at = findSection(text);
  if (!at) return false;
  const p = parseSection(text.slice(at.start, at.end));
  return !p.unavailable && p.cutLabel === 'merge';
};

function putSection(text, section) {
  const sec = section.trimEnd();
  const at = findSection(text);
  if (at) return text.slice(0, at.start) + sec + '\n' + (at.end < text.length ? '\n' : '') + text.slice(at.end);
  const m = new RegExp(`^## ${reEsc(L('heading.publishedSpec'))}[ \\t]*$`, 'm').exec(text);
  if (m) return text.slice(0, m.index) + sec + '\n\n' + text.slice(m.index);
  return text + (text.endsWith('\n') ? '' : '\n') + '\n' + sec + '\n';
}

const CARD_PATH = `docs/knowledge/${L('ledger.cardFile')}`;
function cardPlan(ctx, texts) {
  const prev = readText(join(ctx.repo, CARD_PATH)) ?? '';
  const chk = outsideRows(prev);
  if (chk.bad !== null) return { error: `${L('ledger.cardFile')}: line ${chk.bad} unreadable` };
  const docs = ctx.docs.map((d) => {
    const text = texts.get(d.docPath) ?? '';
    const at = findSection(text);
    return { ...d, section: at ? text.slice(at.start, at.end) : null };
  });
  const days = new Map();
  for (const c of ctx.attributed.outside) {
    const day = brtDay(c.ts);
    const d = days.get(day) ?? { day, input: 0, cacheWrite5m: 0, cacheWrite1h: 0, cacheRead: 0, output: 0, usdExact: 0, unpriced: false };
    for (const k of NUM_KEYS) d[k] += c[k];
    const cost = callCost(c);
    if (cost === null) d.unpriced = true;
    else d.usdExact += cost;
    days.set(day, d);
  }
  return { text: renderCard({ docs, outsideDays: [...days.values()], oldestDay: ctx.oldestDay, coveredDays: ctx.coveredDays, previousCard: prev, now: ctx.now }) };
}

function readDocTexts(ctx) {
  return new Map(ctx.docs.map((d) => [d.docPath, readText(join(ctx.repo, d.docPath)) ?? '']));
}

function fail(code, msg) {
  process.stderr.write(`${msg}\n`);
  process.exitCode = code;
}

function activeDoc(repo) {
  const j = parseLine(readText(join(repo, '.claude', 'state', 'current.json')) ?? '');
  return typeof j?.artifacts?.doc === 'string' ? j.artifacts.doc : null;
}

function runItem(repo, o) {
  const given = o.doc ?? activeDoc(repo);
  if (given === null) return fail(2, `item without an active item\n${USAGE}`);
  const abs = resolve(repo, given);
  const rel = relative(repo, abs).split(sep).join('/');
  const m = DOC_NAME_RE.exec(basename(abs));
  if (!rel.startsWith('docs/') || !m || !existsSync(abs) || !statSync(abs).isFile()) return fail(2, `doc does not exist or is outside docs/\n${USAGE}`);
  if (o.write) {
    try {
      accessSync(abs, constants.W_OK);
    } catch {
      return fail(1, 'doc has no write permission');
    }
  }
  const ctx = buildContext(repo, { ...o, sub: 'item' });
  const d = ctx.docs.find((x) => x.docPath === rel) ?? { slug: m[2], date: m[1], lane: 'feature', docPath: rel };
  const section = renderSection(sectionFor(ctx, d, false));
  // The doc is read only now, after the transcript scan: an edit made to it meanwhile is kept, and a
  // section closed meanwhile (merge) is left alone (R-5).
  const text = readText(abs);
  if (text === null) return fail(2, `doc does not exist or is outside docs/\n${USAGE}`);
  if (isClosed(text)) {
    process.stderr.write('section closed (merge): nothing to do\n');
    return;
  }
  if (!o.write) {
    process.stdout.write(section);
    return;
  }
  atomicWrite(abs, putSection(text, section));
  process.stdout.write(`written: ${rel}\n`);
}

// The item's section (cut = now, label merge) and the regenerated card, as texts — nothing is written.
// Used by merge-approved.mjs after an ok merge. `{ error }` when the item has no doc or the card is unreadable.
export function mergeCost(repo, slug) {
  const nowMs = Date.parse(process.env.TOKEN_LEDGER_NOW ?? '');
  const today = dayOf(Number.isNaN(nowMs) ? Date.now() : nowMs);
  const mine = loadDocs(repo).filter((x) => x.slug === slug);
  if (!mine.length) return { error: 'item doc missing' };
  const picked = pickDoc(mine, today);
  const ctx = buildContext(repo, { root: null, sub: 'card', nowSlug: slug });
  const d = ctx.docs.find((x) => x.docPath === picked.docPath);
  const texts = readDocTexts(ctx);
  const next = putSection(texts.get(d.docPath), renderSection(sectionFor(ctx, d, 'now')));
  texts.set(d.docPath, next);
  const plan = cardPlan(ctx, texts);
  if (plan.error) return { error: plan.error };
  return { docPath: d.docPath, doc: next, cardPath: CARD_PATH, card: plan.text };
}

function runCard(repo, o) {
  const ctx = buildContext(repo, { ...o, sub: 'card' });
  const plan = cardPlan(ctx, readDocTexts(ctx));
  if (plan.error) return fail(1, plan.error);
  if (!o.write) {
    process.stdout.write(plan.text);
    return;
  }
  atomicWrite(join(repo, CARD_PATH), plan.text);
  process.stdout.write(`written: ${CARD_PATH}\n`);
}

function runBackfill(repo, o) {
  const ctx = buildContext(repo, { ...o, sub: 'backfill' });
  // An unreadable card stops the run before any doc is written.
  const bad = outsideRows(readText(join(repo, CARD_PATH)) ?? '').bad;
  if (bad !== null) return fail(1, `${L('ledger.cardFile')}: line ${bad} unreadable`);
  const texts = new Map();
  let changed = 0;
  // Each doc is read, computed and written in turn, after the transcript scan, so an edit made to a doc
  // during the run is kept. The first read skips closed docs before the merge-cut lookup (git); the text
  // the section goes into is read again right before the write, and a section closed meanwhile stays (R-5).
  for (const d of ctx.docs) {
    const abs = join(repo, d.docPath);
    const seen = readText(abs) ?? '';
    texts.set(d.docPath, seen);
    if (isClosed(seen)) continue;
    const ledger = sectionFor(ctx, d, true);
    const text = readText(abs);
    if (text === null) continue;
    texts.set(d.docPath, text);
    if (isClosed(text)) continue;
    let section = renderSection(ledger);
    if (ledger.noData !== undefined) {
      // Never trade numbers already written for "no data" when the transcripts are gone.
      const at = findSection(text);
      if (at && !parseSection(text.slice(at.start, at.end)).unavailable) section = text.slice(at.start, at.end).trimEnd() + '\n';
    }
    const out = putSection(text, section);
    texts.set(d.docPath, out);
    if (!o.write) process.stdout.write(`### ${d.docPath}\n\n${section}\n`);
    else if (out !== text) {
      atomicWrite(abs, out);
      changed += 1;
    }
  }
  const plan = cardPlan(ctx, texts);
  if (plan.error) return fail(1, plan.error);
  if (!o.write) {
    process.stdout.write(plan.text);
    return;
  }
  atomicWrite(join(repo, CARD_PATH), plan.text);
  process.stdout.write(`written: ${changed} doc(s) and ${CARD_PATH}\n`);
}

function main() {
  const o = parseArgs(process.argv.slice(2));
  if (!o) return fail(2, USAGE);
  if (o.root !== null && !isDir(o.root)) return fail(2, `--root does not exist\n${USAGE}`);
  const top = spawnSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' });
  const repo = top.status === 0 && top.stdout.trim() ? top.stdout.trim() : process.cwd();
  if (o.sub === 'item') return runItem(repo, o);
  if (o.sub === 'card') return runCard(repo, o);
  return runBackfill(repo, o);
}

import { runAsMain } from './run-as-main.mjs';

const cardRow = (cols) => `| ${cols.split('|').join(' | ')} |`;
const mainArgv1 = process.argv[1];
const mainUrl = import.meta.url;
const isMain = runAsMain(mainArgv1, mainUrl);
isMain && main();

// Inferred events strictly before the first registered one, then the registered events unchanged.
export function withInferredPrefix(registered, inferred) {
  if (!registered.length) return [...inferred];
  const first = Math.min(...registered.map((e) => Date.parse(e.at)));
  return [...inferred.filter((e) => Date.parse(e.at) < first), ...registered];
}
