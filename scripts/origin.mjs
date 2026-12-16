// Item defect-origin-trace — the `## Origin` section of fix/hotfix docs.
//   parseOrigin · finalOrigin · originProblems · originConditions · originContext · writeOrigin
//   CLI: `origin.mjs write <doc> --entry "<line>"` | `write <doc> --undetermined <source> <code>`
//   safeGitArgs · resolveOriginItem · originReport · backfillPending · CLI git/report/backfill
import { spawnSync } from 'node:child_process';
import { closeSync, existsSync, openSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync, unlinkSync } from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { piiMatches } from './okf-check.mjs';
import { L, locale, reEsc } from './locale.mjs';
import { loadConfig, allBasesOf } from './config.mjs';

// ---------------------------------------------------------------- vocabulary
const SOURCES = ['specs', 'docs', 'backfill', 'correction'];
const PRECEDENCE = ['correction', 'docs', 'backfill', 'specs'];
const CLASSES = ['regression', 'implementation', 'spec-gap', 'external', 'unknown', 'undetermined', 'not-applicable'];
const NEEDS_SLUG = new Set(['regression', 'implementation', 'spec-gap']);
const NEEDS_LONG_REASON = new Set(['unknown', 'undetermined', 'not-applicable']);
const CONFIDENCES = ['high', 'medium', 'low'];
const REASON_MAX = 200;
const REASON_MIN_LONG = 20;
const REASON_MARKERS = /^(n\/a|na|none|nenhum|nenhuma|tbd|todo|-+|—+|\.+|\?+)$/i;
const SLUG_RE = /^[\p{Ll}\p{N}][\p{Ll}\p{N}-]*$/u;
const PRE_PIPELINE = 'pre-pipeline';
// The names the trace never writes, one per line, in the common git directory.
const DENY_LIST = 'origin-denied-names.txt';
// A hex sha in any case goes through the existence check.
const SHA_RE = /^[0-9a-f]{7,40}$/i;
// The evidence forms: sha · `path:line` · `AC-n` · root-absolute link `[x](/…)`.
const EVIDENCE_RES = [SHA_RE, /^[^\s:]+:\d+(?:-\d+)?$/, /^AC-\d+$/, /^\[[^\]]+\]\(\/[^()\s]*\)$/];
const isEvidence = (token) => EVIDENCE_RES.some((re) => re.test(token));
const ND_REASONS = ['cap', 'time', 'format'];
// The words of a `## Origin` line are the doc language's (locale.mjs): the engine keeps the canonical
// (en) value of every word and parses, writes and shows the doc's own.
const CLASS_KEY = { regression: 'regression', implementation: 'implementation', 'spec-gap': 'specGap', external: 'external', unknown: 'unknown', undetermined: 'undetermined', 'not-applicable': 'notApplicable' };
const VOCAB = new Map();
function vocab() {
  const loc = locale();
  if (VOCAB.has(loc)) return VOCAB.get(loc);
  const words = {
    source: Object.fromEntries(SOURCES.map((x) => [x, x === 'correction' ? L('origin.source.correction', loc) : x])),
    class: Object.fromEntries(CLASSES.map((x) => [x, L(`origin.class.${CLASS_KEY[x]}`, loc)])),
    confidence: Object.fromEntries(CONFIDENCES.map((x) => [x, L(`origin.confidence.${x}`, loc)])),
    slug: { [PRE_PIPELINE]: L('origin.prePipeline', loc) },
  };
  const back = Object.fromEntries(Object.entries(words).map(([k, m]) => [k, new Map(Object.entries(m).map(([c, w]) => [w.normalize('NFC'), c]))]));
  const f = (k) => reEsc(L(`origin.field.${k}`, loc));
  const src = Object.values(words.source).map(reEsc).join('|');
  const v = {
    words,
    back,
    heading: L('heading.origin', loc),
    inShort: L('heading.inShort', loc),
    field: (k) => L(`origin.field.${k}`, loc),
    nd: (code) => L(`origin.nd.${code}`, loc),
    sourcePrefixRe: new RegExp(`^- \\*\\*(${src}):\\*\\*`, 'u'),
    entryRe: new RegExp(`^- \\*\\*(${src}):\\*\\* (\\S+) · ${f('origin')}: (.+?) · ${f('confidence')}: (\\S+) · ${f('evidence')}: (.+?) · ${f('reason')}:[ \\t]*(.*)$`, 'u'),
  };
  VOCAB.set(loc, v);
  return v;
}
// The doc's word for a canonical value: kind is source · class · confidence · slug.
export function originWord(kind, value) {
  return vocab().words[kind]?.[value] ?? value;
}
// One `## Origin` line, in the doc language, from canonical values.
export function originLine(e) {
  const V = vocab();
  const origins = e.origins?.length ? e.origins.map((o) => `\`${originWord('slug', o)}\``).join(', ') : '—';
  const evidence = e.evidence?.length ? e.evidence.join(', ') : '—';
  return `- **${originWord('source', e.source)}:** ${originWord('class', e.class)} · ${V.field('origin')}: ${origins} · ${V.field('confidence')}: ${originWord('confidence', e.confidence)} · ${V.field('evidence')}: ${evidence} · ${V.field('reason')}: ${e.reason}`;
}
const canon = (kind, word) => vocab().back[kind].get(String(word).normalize('NFC'));
const ND_SOURCES = ['specs', 'docs', 'backfill'];

// ---------------------------------------------------------------- section scan
// Returns the heading index, the end index (exclusive) and, per section line, the text left once
// `<!-- … -->` comments (single or multi line) are removed.
function scanSection(doc) {
  const lines = String(doc ?? '').split('\n');
  const heading = new RegExp(`^## ${reEsc(vocab().heading)}[ \\t]*$`);
  const start = lines.findIndex((l) => heading.test(l));
  if (start < 0) return { lines, start: -1, end: -1, rows: [] };
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    if (/^#{1,2} /.test(lines[i])) { end = i; break; }
  }
  const rows = [];
  let inComment = false;
  for (let i = start + 1; i < end; i++) {
    let rest = lines[i];
    let clean = '';
    while (rest.length) {
      if (inComment) {
        const close = rest.indexOf('-->');
        if (close < 0) { rest = ''; break; }
        rest = rest.slice(close + 3);
        inComment = false;
      } else {
        const open = rest.indexOf('<!--');
        if (open < 0) { clean += rest; rest = ''; break; }
        clean += rest.slice(0, open);
        rest = rest.slice(open + 4);
        inComment = true;
      }
    }
    rows.push({ index: i, line: i + 1, raw: lines[i], text: clean.trim() });
  }
  return { lines, start, end, rows, unclosed: inComment };
}

function splitOutsideBrackets(text) {
  const parts = [];
  let depth = 0;
  let cur = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '[') depth++;
    else if (ch === ']' && depth > 0) depth--;
    if (depth === 0 && ch === ',' && text[i + 1] === ' ') {
      parts.push(cur);
      cur = '';
      i++;
      continue;
    }
    cur += ch;
  }
  parts.push(cur);
  return parts.map((p) => p.trim()).filter(Boolean);
}

function parseLine(text) {
  const m = vocab().entryRe.exec(text.normalize('NFC'));
  if (!m) return { problem: 'out of format' };
  const [, sourceW, clsW, originRaw, confW, evidRaw, reasonRaw] = m;
  const source = canon('source', sourceW);
  const cls = canon('class', clsW);
  const confidence = canon('confidence', confW);
  if (!cls || !confidence) return { problem: 'out of format' };
  let origins = [];
  if (originRaw.trim() !== '—') {
    origins = originRaw.split(', ').map((s) => s.trim());
    for (const o of origins) {
      const mm = /^`([^`]+)`$/.exec(o);
      if (!mm || !SLUG_RE.test(mm[1])) return { problem: 'out of format' };
    }
    origins = origins.map((o) => o.slice(1, -1)).map((o) => canon('slug', o) ?? o);
  }
  const evidRawT = evidRaw.trim();
  const evidence = evidRawT === '—' ? [] : splitOutsideBrackets(evidRawT);
  if (!evidence.every(isEvidence)) return { problem: 'out of format' };
  const reason = reasonRaw.trim();
  if (reason.length > REASON_MAX) return { problem: `reason over ${REASON_MAX}` };
  return { entry: { source, class: cls, origins, confidence, evidence, reason } };
}

// ---------------------------------------------------------------- AC-1
export function parseOrigin(doc) {
  const sec = scanSection(doc);
  if (sec.start < 0) return { present: false, entries: [], invalid: [] };
  const entries = [];
  const invalid = [];
  const seen = new Set();
  for (const row of sec.rows) {
    if (!row.text) continue;
    const r = parseLine(row.text);
    if (r.problem) { invalid.push({ line: row.line, text: row.text, problem: r.problem }); continue; }
    if (seen.has(r.entry.source)) { invalid.push({ line: row.line, text: row.text, problem: 'repeated source' }); continue; }
    seen.add(r.entry.source);
    entries.push({ ...r.entry, line: row.line });
  }
  return { present: true, entries, invalid };
}

// ---------------------------------------------------------------- AC-2
const slugSet = (e) => [...new Set(e.origins ?? [])].sort().join('\u0000');

export function finalOrigin(entries) {
  const list = Array.isArray(entries) ? entries : [];
  let final = null;
  for (const source of PRECEDENCE) {
    final = list.find((e) => e.source === source) ?? null;
    if (final) break;
  }
  if (!final) return { final: null, divergences: [] };
  const divergences = list.filter((e) => e !== final && (e.class !== final.class || slugSet(e) !== slugSet(final)));
  return { final, divergences };
}

// ---------------------------------------------------------------- AC-7 (condition text, used by decide)
export function originConditions(facts) {
  const final = facts?.origin?.final;
  if (!final) return [];
  const isRefactor = String(facts.kind ?? '').trim().toLowerCase() === 'refactor';
  if (final.class === 'unknown') return [`origin unknown: ${final.reason}`];
  if (final.class === 'undetermined') return [`origin undetermined: ${final.reason}`];
  if (final.class === 'not-applicable' && !isRefactor) return ['origin not applicable in a bug fix'];
  if (final.confidence === 'low') return ['origin of low confidence'];
  return [];
}

// ---------------------------------------------------------------- AC-3 + AC-4
const fold = (s) => String(s).normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim();
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const letters = (s) => (s.match(/\p{L}/gu) ?? []).length;

function containsName(text, name) {
  const re = new RegExp(`(?<![\\p{L}\\p{N}_])${escapeRe(name)}(?![\\p{L}\\p{N}_])`, 'u');
  return re.test(text);
}
function containsEmail(text, email) {
  const re = new RegExp(`(?<![\\w.+-])${escapeRe(email)}(?![\\w-])`);
  return re.test(text);
}

function personalData(entry, ctx) {
  const found = [];
  const texts = [entry.reason, ...entry.evidence];
  for (const t of texts) {
    for (const m of piiMatches(t)) {
      if (!m.synthetic) found.push(`pii-suspect (${m.kind})`);
    }
  }
  const folded = texts.map(fold).join(' | ');
  for (const a of ctx.authors ?? []) {
    const f = fold(a);
    if (!f) continue;
    if (f.includes('@')) {
      if (containsEmail(folded, f)) found.push('git author e-mail');
    } else if (letters(f) >= 4 && containsName(folded, f)) found.push('git author name');
  }
  for (const n of ctx.denyNames ?? []) {
    const f = fold(n);
    if (letters(f) >= 4 && containsName(folded, f)) found.push('denied name');
  }
  return [...new Set(found)];
}

function entryProblems(e, ctx) {
  const out = [];
  const reason = e.reason;
  const short = !reason || REASON_MARKERS.test(reason) || (NEEDS_LONG_REASON.has(e.class) && reason.length < REASON_MIN_LONG);
  if (short) out.push('reason too short or a marker');
  if (e.source === 'correction' && e.confidence !== 'high') out.push('a correction is always high');
  if (NEEDS_SLUG.has(e.class) && e.origins.length === 0) out.push('class needs a slug');
  for (const slug of e.origins) {
    if (slug === ctx.selfSlug) out.push('origin is the item itself');
    else if (slug !== PRE_PIPELINE && !ctx.slugHasDoc?.(slug)) out.push('slug without a doc');
  }
  for (const ev of e.evidence) {
    if (SHA_RE.test(ev) && !ctx.shaExists?.(ev)) out.push('no such sha');
  }
  out.push(...personalData(e, ctx));
  return [...new Set(out)];
}

export function originProblems(doc, ctx = {}) {
  const parsed = parseOrigin(doc);
  if (!parsed.present) return [`section ## ${vocab().heading} missing`];
  if (!parsed.entries.length && !parsed.invalid.length) return [`section ## ${vocab().heading} empty`];
  const sec = scanSection(doc);
  const guard = [];
  for (const row of sec.rows) {
    if (row.text && /<!--|-->/.test(row.raw)) {
      guard.push(`line ${row.line}: HTML comment on an entry line`);
      if (piiMatches(row.raw).some((m) => !m.synthetic)) guard.push(`line ${row.line}: pii-suspect (raw text)`);
      const foldedRaw = fold(row.raw);
      for (const a of ctx.authors ?? []) {
        const f = fold(a);
        if (f && (f.includes('@') ? containsEmail(foldedRaw, f) : letters(f) >= 4 && containsName(foldedRaw, f))) guard.push(`line ${row.line}: git author (raw text)`);
      }
      for (const n of ctx.denyNames ?? []) {
        const f = fold(n);
        if (letters(f) >= 4 && containsName(foldedRaw, f)) guard.push(`line ${row.line}: denied name (raw text)`);
      }
    }
  }
  if (sec.unclosed) guard.push(`unclosed HTML comment in section ## ${vocab().heading}`);
  const items = [
    ...parsed.invalid.map((i) => ({ line: i.line, msgs: [i.problem === 'out of format' ? null : i.problem], bad: true })),
    ...parsed.entries.map((e) => ({ line: e.line, msgs: entryProblems(e, ctx), bad: false })),
  ].sort((a, b) => a.line - b.line);
  const out = [];
  for (const it of items) {
    if (it.bad) out.push(it.msgs[0] ? `line ${it.line}: ${it.msgs[0]}` : `line ${it.line} out of format`);
    else for (const m of it.msgs) out.push(`line ${it.line}: ${m}`);
  }
  return [...out, ...guard];
}

// ---------------------------------------------------------------- item docs
// Only a dated item doc (`YYYY-MM-DD-<slug>.md`) is an item: `index.md`, `.gitkeep` and other files of
// docs/{features,fixes,hotfixes} are not. One rule for slugHasDoc, resolveOriginItem, report and backfill.
const ITEM_DOC_RE = /^\d{4}-\d{2}-\d{2}-(.+)\.md$/;
const itemSlugOf = (name) => ITEM_DOC_RE.exec(name)?.[1] ?? null;

function docChecker(top) {
  return (slug) => {
    for (const dir of ['features', 'fixes', 'hotfixes']) {
      let names = [];
      try { names = readdirSync(join(top, 'docs', dir)); } catch { continue; }
      if (names.some((n) => itemSlugOf(n) === slug)) return true;
    }
    return false;
  };
}

// ---------------------------------------------------------------- AC-4 context
function runGit(args, cwd) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  return r.status === 0 ? r.stdout : null;
}

// Robots only: a `[bot]` name, a `noreply@` e-mail (the Claude co-author trailer carries one) or the bare
// trailer name `Claude` with no e-mail. A person whose name merely starts with "Claude" is an author.
function isRobot(name, email) {
  return /\[bot\]$/i.test(name) || /^noreply@/i.test(email) || (!email && /^claude$/i.test(name));
}

function repoAuthors(cwd) {
  const found = new Set();
  const add = (name, email) => {
    const n = (name ?? '').trim();
    const e = (email ?? '').trim();
    if (isRobot(n, e)) return;
    if (n) found.add(n);
    if (e) found.add(e);
  };
  const head = runGit(['log', '--all', '--format=%an%x00%ae%x00%cn%x00%ce'], cwd) ?? '';
  for (const l of head.split('\n')) {
    if (!l) continue;
    const [an, ae, cn, ce] = l.split('\0');
    add(an, ae);
    add(cn, ce);
  }
  const trailers = runGit(['log', '--all', '--format=%(trailers:key=Co-authored-by,valueonly,unfold)'], cwd) ?? '';
  for (const l of trailers.split('\n')) {
    const m = /^\s*(.*?)\s*<([^>]*)>\s*$/.exec(l);
    if (m) add(m[1], m[2]);
    else if (l.trim()) add(l.trim(), '');
  }
  return [...found];
}

export function originContext({ cwd = process.cwd() } = {}) {
  const warnings = [];
  const top = (runGit(['rev-parse', '--show-toplevel'], cwd) ?? cwd).trim();
  const common = (runGit(['rev-parse', '--path-format=absolute', '--git-common-dir'], cwd) ?? '').trim();
  let denyNames = [];
  const denyFile = common ? join(common, DENY_LIST) : '';
  if (denyFile && existsSync(denyFile)) {
    denyNames = readFileSync(denyFile, 'utf8').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
  } else {
    warnings.push(`denied-name list missing: ${DENY_LIST} (in the common git directory)`);
  }
  const shaExists = (sha) => {
    if (!/^[0-9a-f]{4,64}$/i.test(sha)) return false;
    return spawnSync('git', ['rev-parse', '--verify', '--quiet', `${sha}^{commit}`], { cwd, encoding: 'utf8' }).status === 0;
  };
  return { shaExists, slugHasDoc: docChecker(top), authors: repoAuthors(cwd), denyNames, warnings };
}

// ---------------------------------------------------------------- AC-9
const PLACEHOLDER_RE = /^(?:[-*] )?_\([^)]*\)_$/u;
const isPlaceholder = (r) => r.text !== '' && r.text === r.raw.trim() && PLACEHOLDER_RE.test(r.text);

export function writeOrigin(doc, line) {
  if (typeof line !== 'string' || /[\r\n]/.test(line)) throw new Error('line with a line break refused');
  if (/<!--|-->/.test(line)) throw new Error('line with an HTML comment refused');
  const V = vocab();
  const sm = V.sourcePrefixRe.exec(line.normalize('NFC'));
  if (!sm) throw new Error('line out of format: unknown source');
  const prefix = `- **${sm[1]}:**`;
  const sec = scanSection(doc);
  const lines = sec.lines.slice();
  if (sec.start < 0) {
    const inShortRe = new RegExp(`^## ${reEsc(V.inShort)}[ \\t]*$`);
    const inShort = lines.findIndex((l) => inShortRe.test(l));
    if (inShort >= 0) {
      const block = [`## ${V.heading}`, line, ''];
      if (inShort > 0 && lines[inShort - 1].trim() !== '') block.unshift('');
      lines.splice(inShort, 0, ...block);
    } else {
      while (lines.length && lines[lines.length - 1] === '') lines.pop();
      lines.push('', `## ${V.heading}`, line, '');
    }
    return lines.join('\n');
  }
  // The template placeholder (`- _(filled by the origin-tracer)_`) is scaffolding: the write takes its
  // place, so a doc seeded from the template holds no placeholder once a line is written.
  const holders = sec.rows.filter(isPlaceholder);
  const content = sec.rows.filter((r) => r.text && !isPlaceholder(r));
  const own = content.find((r) => r.text.normalize('NFC').startsWith(prefix));
  const entryRows = content.filter((r) => V.sourcePrefixRe.test(r.text.normalize('NFC')));
  const anchor = entryRows.length ? entryRows[entryRows.length - 1] : content[content.length - 1];
  let replaceAt = -1;
  let insertAfter = -1;
  if (own) replaceAt = own.index;
  else if (anchor) insertAfter = anchor.index;
  else if (holders.length) replaceAt = holders[0].index;
  else insertAfter = sec.start;
  const drop = new Set(holders.map((r) => r.index).filter((i) => i !== replaceAt));
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    if (drop.has(i)) continue;
    out.push(i === replaceAt ? line : lines[i]);
    if (i === insertAfter) out.push(line);
  }
  return out.join('\n');
}

// ---------------------------------------------------------------- AC-10 CLI
function atomicWrite(path, text) {
  const tmp = join(dirname(path), `.${basename(path)}.${process.pid}.tmp`);
  try {
    writeFileSync(tmp, text);
    renameSync(tmp, path);
  } catch (e) {
    try { unlinkSync(tmp); } catch { /* temp file already gone */ }
    throw e;
  }
}

const selfSlugOf = (file) => basename(file, '.md').replace(/^\d{4}-\d{2}-\d{2}-/, '');

function fail(lines) {
  process.stderr.write(`${[].concat(lines).join('\n')}\n`);
  return 1;
}

function cmdWrite(argv, cwd) {
  const [docArg, flag, ...rest] = argv;
  if (!docArg || !flag) return fail('usage: origin.mjs write <doc> --entry "<line>" | --undetermined <source> <cap|time|format>');
  const file = resolve(cwd, docArg);
  if (!/(^|\/)docs\/(fixes|hotfixes)\/[^/]+\.md$/.test(file)) return fail('fix or hotfix docs only');
  if (!existsSync(file)) return fail(`doc not found: ${docArg}`);
  let line;
  if (flag === '--entry') {
    line = rest[0] ?? '';
    if (!line.trim()) return fail('empty entry');
  } else if (flag === '--undetermined') {
    const [source, code] = rest;
    if (!ND_SOURCES.includes(source)) return fail(`source not allowed: ${source ?? ''} (only ${ND_SOURCES.join(', ')})`);
    if (!ND_REASONS.includes(code ?? '')) return fail(`unknown code: ${code ?? ''} (use ${ND_REASONS.join(', ')})`);
    line = originLine({ source, class: 'undetermined', origins: [], confidence: 'low', evidence: [], reason: vocab().nd(code) });
  } else return fail(`unknown option: ${flag}`);
  if (/[\r\n]/.test(line)) return fail('entry with a line break');
  if (/<!--|-->/.test(line)) return fail('entry with an HTML comment refused');
  const ctx = { ...originContext({ cwd }), selfSlug: selfSlugOf(file) };
  const mini = `## ${vocab().heading}\n${line}\n`;
  const problems = originProblems(mini, ctx).map((p) => p.replace(/^line 2\b/, 'entry'));
  if (problems.length) return fail(problems);
  let next;
  try { next = writeOrigin(readFileSync(file, 'utf8'), line); } catch (e) { return fail(e.message); }
  atomicWrite(file, next);
  return 0;
}

// ---------------------------------------------------------------- AC-11 safe git wrapper
const GIT_LIMIT = 2000;
const GIT_SUBS = new Set(['log', 'show', 'blame', 'grep', 'diff']);
const DIFF_FLAGS = ['-M', '--no-renames', '-w', '--stat', '--shortstat', '--numstat', '--name-only', '--name-status'];
const GIT_FLAGS = {
  log: {
    plain: new Set([...DIFF_FLAGS, '-p', '--patch', '--all', '--follow', '--no-merges', '--merges', '--first-parent', '--reverse', '-i',
      '--regexp-ignore-case', '--all-match', '--topo-order', '--date-order', '--full-history', '--branches', '--tags', '--remotes']),
    value: new Set(['-n', '--max-count', '--skip', '-S', '-G', '--grep', '--since', '--until', '--after', '--before', '--diff-filter']),
  },
  // `-U` takes its value attached only (git reads a bare `-U` as the default and the next token as its own
  // argument), so only `-U<n>` / `--unified=<n>` pass.
  show: { plain: new Set([...DIFF_FLAGS, '-p', '--patch']), value: new Set(['--diff-filter']), attached: /^(?:-U|--unified=)\d+$/ },
  blame: { plain: new Set(['-w', '-M']), value: new Set(['-L']) },
  grep: { plain: new Set(['-n', '-i', '-w', '-F', '-E', '-l', '-c', '-I', '-v', '--all-match']), value: new Set(['-e', '-m', '--max-count']) },
  diff: { plain: new Set([...DIFF_FLAGS, '--cached', '--staged']), value: new Set(['--diff-filter']), attached: /^(?:-U|--unified=)\d+$/ },
};
const DIFF_OUTPUT = new Set(['-p', '--patch', '--stat', '--shortstat', '--numstat', '--name-only', '--name-status']);
const LOG_FORMAT = '--format=commit %H%nDate: %aI%nSubject: %s%n%n%b';
const EXCLUDE_SPECS = [
  ':(exclude,icase).env*', ':(exclude,icase)*/.env*', ':(exclude).claude/state', ':(exclude)*/.claude/state/*',
  ':(exclude,icase)*.pem', ':(exclude,icase)*.key', ':(exclude,icase)*secret*', ':(exclude,icase)*credential*',
];
const DIFFISH_LOG = new Set(['-p', '--patch', '--stat', '--shortstat', '--numstat', '--name-only', '--name-status', '-S', '-G']);

// Pathspec magic (`:(top)`, `:(icase,glob)`, `:/`, `:!`, `:^`) is stripped first: `:(top).env` is `.env`.
const stripMagic = (p) => p.replace(/^:(?:\([^)]*\)|[/!^]*:?)/, '');

export function isExcludedPath(p) {
  const norm = stripMagic(String(p).replace(/\\/g, '/')).toLowerCase();
  const raw = norm.split('/').filter((s) => s && s !== '.');
  const segs = [];
  for (const s of raw) {
    if (s === '..') { if (segs.length && segs[segs.length - 1] !== '..') segs.pop(); else segs.push(s); } else segs.push(s);
  }
  // both the literal and the `..`-resolved segments are checked
  return excludedSegs(raw, norm) || excludedSegs(segs, norm);
}

function excludedSegs(segs, norm) {
  if (segs.some((s) => s.startsWith('.env'))) return true;
  for (let i = 0; i + 1 < segs.length; i++) if (segs[i] === '.claude' && segs[i + 1] === 'state') return true;
  if (/\.(pem|key)$/.test(segs[segs.length - 1] ?? '')) return true;
  return /secret|credential/.test(norm);
}

// A token may be `REV:path`; every `:`-separated piece is checked as well as the whole.
const tokenExcluded = (t) => isExcludedPath(t) || String(t).split(':').some((piece) => piece && isExcludedPath(piece));

function isRevision(t) {
  return spawnSync('git', ['rev-parse', '--verify', '--quiet', `${t}^{object}`], { encoding: 'utf8' }).status === 0;
}
function pathExists(t) {
  try { return existsSync(resolve(process.cwd(), t)); } catch { return false; }
}

export function safeGitArgs(argv) {
  const args = Array.isArray(argv) ? argv.map(String) : [];
  const refuse = (reason) => ({ ok: false, args: [], reason });
  const sub = args[0];
  if (sub === undefined) return refuse('subcommand not allowed');
  if (sub.startsWith('-')) return refuse(`flag not allowed: ${sub}`);
  if (!GIT_SUBS.has(sub)) return refuse(`subcommand not allowed: ${/^[a-z-]{1,12}$/.test(sub) ? sub : '(value omitted)'}`);
  const spec = GIT_FLAGS[sub];
  const flags = [];
  const positional = [];
  const paths = [];
  let afterDash = false;
  let hasE = false;
  for (let i = 1; i < args.length; i++) {
    const t = args[i];
    if (afterDash) {
      if (tokenExcluded(t)) return refuse(`excluded path: ${t}`);
      paths.push(t);
      continue;
    }
    if (t === '--') { afterDash = true; continue; }
    if (!t.startsWith('-') || t === '-') { positional.push(t); continue; }
    if (/^--(format|pretty)(=|$)/.test(t)) return refuse('own format not allowed');
    const eq = t.indexOf('=');
    const name = t.startsWith('--') && eq > 0 ? t.slice(0, eq) : t;
    if (spec.plain.has(t) || (sub === 'log' && /^-\d+$/.test(t)) || (/^-M\d*%?$/.test(t) && spec.plain.has('-M'))
      || spec.attached?.test(t)) { flags.push(t); continue; }
    let valueKey = null;
    let attached = false;
    if (t.startsWith('--')) {
      if (spec.value.has(name)) { valueKey = name; attached = eq > 0; }
    } else {
      for (const key of spec.value) {
        if (key.length === 2 && t.startsWith(key)) { valueKey = key; attached = t.length > 2; break; }
      }
    }
    if (!valueKey) return refuse(`flag not allowed: ${t}`);
    flags.push(t);
    if (!attached) {
      const next = args[++i];
      if (next === undefined) return refuse(`flag without a value: ${t}`);
      // A separate value never starts with `-`: where git takes the value attached only, that token would
      // reach git as an option of its own, unchecked. Such a value goes attached (`-S-x`, `--grep=-x`).
      if (next.startsWith('-')) return refuse(`flag not allowed: value of ${t} starting with "-" (use the attached form)`);
      flags.push(next);
    }
    if (valueKey === '-e') hasE = true;
  }
  const pattern = sub === 'grep' && !hasE ? positional.shift() : undefined;
  if (sub === 'grep' && !hasE && pattern === undefined) return refuse('grep needs a pattern');
  for (const t of positional) if (tokenExcluded(t)) return refuse(`excluded path: ${t}`);
  // A positional that is not a revision but exists as a path in the worktree goes after `--`.
  const revs = [];
  for (const t of positional) {
    if (sub !== 'grep' && sub !== 'blame' && !isRevision(t) && pathExists(t)) paths.push(t);
    else revs.push(t);
  }
  positional.length = 0;
  positional.push(...revs);

  const out = [sub];
  if (sub === 'log' || sub === 'show') out.push('--no-color', '--no-ext-diff', '--no-textconv', '--no-show-signature', LOG_FORMAT);
  else if (sub === 'diff') out.push('--no-color', '--no-ext-diff', '--no-textconv');
  else if (sub === 'grep') out.push('--no-color');
  else out.push('--porcelain');
  out.push(...flags);
  if (pattern !== undefined) out.push('-e', pattern);
  out.push(...positional);
  const follow = flags.includes('--follow');
  const wantsExclude = sub === 'show' || sub === 'diff' || sub === 'grep'
    || (sub === 'log' && !follow && (paths.length > 0 || flags.some((f) => DIFFISH_LOG.has(f) || /^-[SG]./.test(f))));
  if (afterDash || paths.length > 0 || (wantsExclude && !follow)) {
    out.push('--', ...paths);
    if (wantsExclude && !follow) out.push(...EXCLUDE_SPECS);
  }
  return { ok: true, args: out, reason: '' };
}

function redactor(names) {
  const list = [...new Set(names.map((n) => String(n).trim()).filter(Boolean))].sort((a, b) => b.length - a.length);
  if (!list.length) return (text) => text;
  const re = new RegExp(`(?<![\\p{L}\\p{N}_])(?:${list.map(escapeRe).join('|')})(?![\\p{L}\\p{N}_])`, 'giu');
  return (text) => text.replace(re, '[author]');
}

function cutLines(text) {
  const lines = text.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  const kept = [];
  let count = 0;
  for (const l of lines) {
    if (l !== '') {
      if (count === GIT_LIMIT) return `${kept.join('\n')}\n[output cut at ${GIT_LIMIT} lines]\n`;
      count++;
    }
    kept.push(l);
  }
  return kept.length ? `${kept.join('\n')}\n` : '';
}

// `log --follow` takes exactly one pathspec, so the exclusion pathspecs cannot ride along. Instead the same
// walk is run first listing only names (`--name-status`, both sides of a rename): if any path it would show
// is excluded (a glob, pathspec magic, a directory holding `.env`, a rename from `.env`) the call is refused.
function followProblem(args, cwd) {
  const dash = args.indexOf('--');
  const head = (dash < 0 ? args : args.slice(0, dash)).slice(1).filter((a) => a !== LOG_FORMAT && !DIFF_OUTPUT.has(a));
  const tail = dash < 0 ? [] : args.slice(dash);
  const res = spawnSync('git', ['--no-pager', 'log', '-z', '--format=', '--name-status', ...head, ...tail],
    { cwd, encoding: 'utf8', maxBuffer: 512 * 1024 * 1024 });
  if (res.error || res.status !== 0) return 'git log --follow failed while checking the followed history';
  return res.stdout.split(/[\0\n]/).some((p) => p && isExcludedPath(p))
    ? 'excluded path in the history --follow walks (use log without --follow, which excludes those paths)'
    : null;
}

function cmdGit(argv, cwd) {
  const r = safeGitArgs(argv);
  if (!r.ok) return fail(r.reason);
  if (r.args[0] === 'log' && r.args.includes('--follow')) {
    const why = followProblem(r.args, cwd);
    if (why) return fail(why);
  }
  const ctx = originContext({ cwd });
  const redact = redactor([...ctx.authors, ...ctx.denyNames]);
  const res = spawnSync('git', ['--no-pager', ...r.args], { cwd, encoding: 'utf8', maxBuffer: 512 * 1024 * 1024 });
  if (res.error) return fail(`git unavailable: ${res.error.message}`);
  const sub = r.args[0];
  if (res.status !== 0) {
    if (sub === 'grep' && res.status === 1 && !res.stderr) return 0;
    return fail(redact(res.stderr || `git ${sub} failed`).trimEnd());
  }
  let text = res.stdout ?? '';
  if (sub === 'blame') text = text.split('\n').filter((l) => !/^(author|committer)(-[a-z]+)?( |$)/.test(l)).join('\n');
  else if (sub === 'log' || sub === 'show') text = text.split('\n').filter((l) => !/^(co-authored-by|signed-off-by):/i.test(l)).join('\n');
  process.stdout.write(cutLines(redact(text)));
  return 0;
}

// ---------------------------------------------------------------- AC-12 resolveOriginItem
// The project's own: the base branches the worktrees merge into (`branches.base`, then the other
// `branches.hotfixBases` — a /hotfix may merge into `main`) and, under `origin`,
// the day the pipeline started (`pipelineStart`, YYYY-MM-DD, in `timeZone`, default UTC). Without
// `pipelineStart` no commit is `pre-pipeline` and the backfill takes every dated doc.
function originSettings(top) {
  let cfg;
  try { cfg = loadConfig(top); } catch { cfg = null; }
  const bases = allBasesOf(cfg);
  return {
    bases,
    mergeRe: new RegExp(`^Merge branch 'worktree-(.+)' into (?:${bases.map(reEsc).join('|')})$`),
    pipelineStart: cfg?.origin?.pipelineStart ?? null,
    timeZone: cfg?.origin?.timeZone ?? 'UTC',
  };
}
const DOC_PATH_RE = /^docs\/(?:features|fixes|hotfixes)\/([^/]+)$/;
const dayIn = (epochSeconds, timeZone) => new Intl.DateTimeFormat('en-CA', {
  timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
}).format(new Date(epochSeconds * 1000));

const isAncestor = (a, b, cwd) => spawnSync('git', ['merge-base', '--is-ancestor', a, b], { cwd }).status === 0;

export function resolveOriginItem(sha, { cwd = process.cwd() } = {}) {
  if (typeof sha !== 'string' || !/^[0-9a-f]{4,64}$/i.test(sha)) return null;
  const full = (runGit(['rev-parse', '--verify', '--quiet', `${sha}^{commit}`], cwd) ?? '').trim();
  if (!full) return null;
  const top = (runGit(['rev-parse', '--show-toplevel'], cwd) ?? cwd).trim();
  const hasDoc = docChecker(top);
  const { bases, mergeRe: MERGE_RE, pipelineStart, timeZone } = originSettings(top);
  const [subject = '', at = '0', parentsRaw = ''] = (runGit(['show', '-s', '--format=%s%x00%at%x00%P', full], cwd) ?? '').replace(/\n$/, '').split('\0');
  const parents = parentsRaw.split(' ').filter(Boolean);

  // (1) conventional scope that is a slug with a doc
  const scope = /^[A-Za-z]+\(([^)]+)\)!?:/.exec(subject)?.[1];
  if (scope) {
    for (const s of [scope, ...scope.split(',').map((x) => x.trim())]) if (s && hasDoc(s)) return s;
  }
  // (2) doc of an item the commit itself touched (added beats modified, then alphabetical)
  if (parents.length <= 1) {
    const diff = runGit(['diff-tree', '--root', '--no-commit-id', '-r', '--name-status', '--no-renames', full], cwd) ?? '';
    const touched = [];
    for (const l of diff.split('\n')) {
      const [st, path] = l.split('\t');
      const slug = itemSlugOf(DOC_PATH_RE.exec(path ?? '')?.[1] ?? '');
      if (slug && st !== 'D') touched.push({ slug, added: st === 'A' });
    }
    touched.sort((a, b) => Number(b.added) - Number(a.added) || (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0));
    if (touched.length) return touched[0].slug;
  }
  // (3) the worktree merge into the base branch that carried the commit
  const own = MERGE_RE.exec(subject);
  if (own && hasDoc(own[1])) return own[1];
  // Each base in turn (the configured one first): a commit a /hotfix took to `main` may not have
  // reached `development` yet.
  const refs = bases.filter((b) => runGit(['rev-parse', '--verify', '--quiet', `refs/heads/${b}`], cwd));
  for (const ref of refs.length ? refs : ['HEAD']) {
    const merges = runGit(['log', '--merges', '--ancestry-path', '--reverse', '--format=%H%x1f%s%x1f%P', `${full}..${ref}`], cwd) ?? '';
    for (const l of merges.split('\n')) {
      const [mh, ms, mp = ''] = l.split('\x1f');
      const m = ms && MERGE_RE.exec(ms);
      const [p1, p2] = mp.split(' ').filter(Boolean);
      if (!m || !p2 || !mh || !hasDoc(m[1])) continue;
      if (isAncestor(full, p2, cwd) && !isAncestor(full, p1, cwd)) return m[1];
    }
  }
  // (4) before the pipeline existed
  return pipelineStart && dayIn(Number(at), timeZone) < pipelineStart ? PRE_PIPELINE : null;
}

// ---------------------------------------------------------------- AC-13 report
function validDate(text) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(text ?? '').trim());
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  return { text: `${m[1]}-${m[2]}-${m[3]}`, dt };
}

function docDate(text) {
  const m = new RegExp(`^(?:- )?\\*\\*${reEsc(L('label.date'))}:\\*\\*[ \\t]*(.*)$`, 'm').exec(String(text ?? ''));
  return m ? validDate(m[1]) : null;
}

function isoWeek({ dt }) {
  const day = (dt.getUTCDay() + 6) % 7;
  const thursday = new Date(dt.getTime() + (3 - day) * 86400000);
  const year = thursday.getUTCFullYear();
  const yearStart = Date.UTC(year, 0, 1);
  const week = Math.floor((thursday.getTime() - yearStart) / 86400000 / 7) + 1;
  return `${year}-W${String(week).padStart(2, '0')}`;
}

const bump = (map, key) => { map[key] = (map[key] ?? 0) + 1; };

export function originReport(docs) {
  const rep = { byClass: {}, byWeek: {}, byItem: {}, invalid: [], noOrigin: [], noDate: [], notApplicable: [] };
  for (const d of Array.isArray(docs) ? docs : []) {
    if (!d || typeof d.text !== 'string') continue;
    const parsed = parseOrigin(d.text);
    const date = docDate(d.text);
    for (const inv of parsed.invalid) rep.invalid.push({ path: d.path, line: inv.line });
    if (!date) rep.noDate.push(d.path);
    const { final } = finalOrigin(parsed.entries);
    if (!final) {
      if (!parsed.invalid.length) rep.noOrigin.push(d.path);
      continue;
    }
    if (final.class === 'not-applicable') { rep.notApplicable.push(d.path); continue; }
    bump(rep.byClass, final.class);
    if (date) bump(rep.byWeek, isoWeek(date));
    for (const slug of new Set(final.origins)) bump(rep.byItem, slug);
  }
  return rep;
}

function repoTop(cwd) {
  return (runGit(['rev-parse', '--show-toplevel'], cwd) ?? cwd).trim();
}

function readFixDocs(docsRoot) {
  const base = dirname(docsRoot);
  const docs = [];
  for (const dir of ['fixes', 'hotfixes']) {
    let names = [];
    try { names = readdirSync(join(docsRoot, dir)).filter((n) => itemSlugOf(n) !== null).sort(); } catch { continue; }
    for (const n of names) {
      const abs = join(docsRoot, dir, n);
      try { docs.push({ path: `${relative(base, abs).split(sep).join('/')}`, text: readFileSync(abs, 'utf8') }); } catch { /* unreadable doc is skipped */ }
    }
  }
  return docs;
}

function cmdReport(argv, cwd) {
  const rep = originReport(readFixDocs(join(repoTop(cwd), 'docs')));
  if (argv.includes('--json')) {
    process.stdout.write(`${JSON.stringify(rep, null, 2)}\n`);
    return 0;
  }
  const out = [];
  const map = (title, m) => {
    out.push(`${title}:`);
    const keys = Object.keys(m).sort();
    if (!keys.length) out.push('  (none)');
    for (const k of keys) out.push(`  ${k}: ${m[k]}`);
  };
  map('Defects by class', Object.fromEntries(Object.entries(rep.byClass).map(([k, n]) => [originWord('class', k), n])));
  map('Defects by week', rep.byWeek);
  map('Defects by origin item', rep.byItem);
  out.push(`Invalid lines: ${rep.invalid.length}`);
  for (const i of rep.invalid) out.push(`  ${i.path}:${i.line}`);
  for (const [title, list] of [['No Origin', rep.noOrigin], ['No date', rep.noDate], ['Not applicable', rep.notApplicable]]) {
    out.push(`${title}: ${list.length}`);
    for (const p of list) out.push(`  ${p}`);
  }
  process.stdout.write(`${out.join('\n')}\n`);
  return 0;
}

// ---------------------------------------------------------------- AC-14 backfill
const LOCK_MAX_AGE_MS = 6 * 3600 * 1000;
const LOCK_NAME = 'origin-backfill.lock';

export function backfillPending({ docsRoot, batch = 10, force = false } = {}) {
  const { pipelineStart } = originSettings(dirname(docsRoot));
  const rows = [];
  for (const d of readFixDocs(docsRoot)) {
    const date = docDate(d.text);
    if (!date || (pipelineStart && date.text < pipelineStart)) continue;
    if (!force && finalOrigin(parseOrigin(d.text).entries).final) continue;
    rows.push({ path: d.path, slug: itemSlugOf(basename(d.path)), date: date.text });
  }
  rows.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return rows.slice(0, batch);
}

function lockPathOf(cwd) {
  const common = (runGit(['rev-parse', '--path-format=absolute', '--git-common-dir'], cwd) ?? '').trim();
  return common ? join(common, LOCK_NAME) : null;
}

const lockStat = (lock) => {
  try { return statSync(lock); } catch { return null; }
};

const createExclusive = (path) => {
  try {
    closeSync(openSync(path, 'wx'));
    return true;
  } catch (e) {
    if (e.code === 'EEXIST') return false;
    throw e;
  }
};

// Takes the lock. `stale` = the stat of the lock judged stale (null: there was none). Taking over a stale
// lock is serialized by a claim file named after that lock's identity (inode + mtime), created with O_EXCL:
// only the claim holder may remove it, and only once it re-reads the same lock, still stale. A fresh lock
// another session created in between is never removed. The final creation is O_EXCL too: exactly one wins.
function takeLock(lock, stale, now) {
  if (stale) {
    const claim = `${lock}.claim.${stale.ino}.${Math.trunc(stale.mtimeMs)}`;
    if (!createExclusive(claim)) return false;
    try {
      const cur = lockStat(lock);
      const same = cur && cur.ino === stale.ino && cur.mtimeMs === stale.mtimeMs && now - cur.mtimeMs >= LOCK_MAX_AGE_MS;
      if (cur && !same) return false;
      if (cur) unlinkSync(lock);
    } finally {
      try { unlinkSync(claim); } catch { /* claim already gone */ }
    }
  }
  return createExclusive(lock);
}

function cmdBackfill(argv, cwd, opts) {
  const [sub, ...rest] = argv;
  const lock = lockPathOf(cwd);
  if (!lock) return fail('outside a git repository');
  const now = opts.now ?? Date.now();
  if (sub === 'release') {
    try { unlinkSync(lock); } catch { /* no lock to release */ }
    return 0;
  }
  if (sub !== 'next') return fail('usage: origin.mjs backfill <next [--batch N] [--force] | release>');
  let batch = 10;
  let force = false;
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === '--force') force = true;
    else if (rest[i] === '--batch') {
      const v = rest[++i];
      if (!/^\d+$/.test(v ?? '') || Number(v) < 1 || Number(v) > 50) return fail('batch between 1 and 50');
      batch = Number(v);
    } else return fail(`unknown option: ${rest[i]}`);
  }
  const seen = lockStat(lock);
  if (seen && now - seen.mtimeMs < LOCK_MAX_AGE_MS) return fail('backfill already running');
  const list = backfillPending({ docsRoot: join(repoTop(cwd), 'docs'), batch, force });
  if (list.length && !takeLock(lock, seen, now)) return fail('backfill already running');
  process.stdout.write(`${JSON.stringify(list)}\n`);
  return 0;
}

// AC-12 for the origin-tracer: read-only, prints the origin item of a commit — its slug, `pre-pipeline`,
// or `null` (no item found: the tracer then writes `unknown`).
function cmdResolve(argv, cwd) {
  if (argv.length !== 1) return fail('usage: origin.mjs resolve <sha>');
  const item = resolveOriginItem(argv[0], { cwd });
  process.stdout.write(`${item ? originWord('slug', item) : 'null'}\n`);
  return 0;
}

// The line format and the words of the doc language, for the origin-tracer's brief.
function cmdFormat(argv) {
  if (argv.length) return fail('usage: origin.mjs format');
  const V = vocab();
  const w = (kind) => Object.values(V.words[kind]).map((x) => `\`${x}\``).join(', ');
  process.stdout.write(`${[
    `Section: ## ${V.heading}`,
    `Line: - **<source>:** <class> · ${V.field('origin')}: \`<item slug>\` · ${V.field('confidence')}: <confidence> · ${V.field('evidence')}: <short sha> · ${V.field('reason')}: <text>`,
    `Sources: ${w('source')}`,
    `Classes: ${w('class')}`,
    `Confidence: ${w('confidence')}`,
    `Before the pipeline: \`${V.words.slug[PRE_PIPELINE]}\``,
  ].join('\n')}\n`);
  return 0;
}

const COMMANDS = {
  format: (argv) => cmdFormat(argv),
  write: (argv, cwd) => cmdWrite(argv, cwd),
  git: (argv, cwd) => cmdGit(argv, cwd),
  resolve: (argv, cwd) => cmdResolve(argv, cwd),
  report: (argv, cwd) => cmdReport(argv, cwd),
  backfill: (argv, cwd, opts) => cmdBackfill(argv, cwd, opts),
};

export function main(argv, cwd = process.cwd(), opts = {}) {
  const [cmd, ...rest] = argv;
  const run = Object.hasOwn(COMMANDS, cmd) ? COMMANDS[cmd] : null;
  if (!run) return fail('usage: origin.mjs <format|write|git|resolve|report|backfill> …');
  return run(rest, cwd, opts);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
