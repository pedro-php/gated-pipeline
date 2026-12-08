// Interview lock of the specs stage (feature specs-ask-many-questions).
import { join, resolve, relative, isAbsolute, basename } from 'node:path';
import { parseConfigQuestion } from './heavy-slot.mjs';
import { readFileSync, writeFileSync, existsSync, statSync, unlinkSync, realpathSync } from 'node:fs';
import { L, reEsc } from './locale.mjs';

export const INTERVIEW_CHECKLISTS = ['interview-scope', 'interview-edges', 'interview-tenancy'];
export const questionsPath = (root) => join(root, '.claude', 'state', 'questions.json');
export const interviewPath = (root) => join(root, '.claude', 'state', 'interview.json');

// questions.json / interview.json of another slug or startToken count as empty (R-6).
export function readInterviewState(root, state) {
  const unreadable = [];
  const load = (path, name, key) => {
    if (!existsSync(path)) return [];
    let data;
    try {
      data = JSON.parse(readFileSync(path, 'utf8'));
    } catch {
      unreadable.push(name);
      return [];
    }
    if (!data || typeof data !== 'object' || !Array.isArray(data[key])) {
      unreadable.push(name);
      return [];
    }
    if (data.slug !== state?.slug || (data.startToken ?? null) !== (state?.startToken ?? null)) return [];
    return data[key];
  };
  const questions = load(questionsPath(root), 'questions.json', 'questions');
  const runs = load(interviewPath(root), 'interview.json', 'runs');
  return { questions, runs, unreadable };
}

const sleepMs = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// Exclusive `<path>.lock`: waits up to 2 s, removes a lock older than 10 s; null without the lock.
export function withStateLock(path, fn) {
  const lock = `${path}.lock`;
  const deadline = Date.now() + 2000;
  let held = false;
  while (!held) {
    try {
      writeFileSync(lock, String(process.pid), { flag: 'wx' });
      held = true;
    } catch (e) {
      if (e?.code !== 'EEXIST') return null;
      try {
        if (Date.now() - statSync(lock).mtimeMs > 10000) {
          unlinkSync(lock);
          continue;
        }
      } catch {
        continue;
      }
      if (Date.now() >= deadline) return null;
      sleepMs(25);
    }
  }
  try {
    return fn();
  } finally {
    try {
      unlinkSync(lock);
    } catch {
      /* already gone */
    }
  }
}

const escapeRe = (t) => String(t).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Full-form approval questions of the ACTIVE item (spec, retire scope/plan, merge, mainline, config):
// they are recorded by their own gate and never become a `Q-n` (AC-3, R-2).
export function isApprovalQuestion(text, state) {
  const q = String(text ?? '');
  if (parseConfigQuestion(q)) return true;
  const slug = state?.slug;
  if (typeof slug !== 'string' || slug === '') return false;
  const s = escapeRe(slug);
  const waiver = '(?: without interview \\([^()\\n]*\\))?';
  return [
    `^Approve the spec of ${s}${waiver}\\? \\(fingerprint [0-9a-f]{8}\\)$`,
    `^Approve the retirement plan of ${s}${waiver}\\? \\(fingerprint [0-9a-f]{8}\\)$`,
    `^Merge ${s} @ [0-9a-f]{8} into development\\? Page: \\S`,
    `^Work item ${s} directly on \\S+, without a worktree\\?$`,
  ].some((re) => new RegExp(re).test(q));
}

export function parseNovas(text) {
  // Only the last non-empty line (trimmed of whitespace and `*`) counts.
  let last = '';
  for (const raw of String(text ?? '').split('\n')) {
    const line = raw.replace(/^[\s*]+|[\s*]+$/g, '');
    if (line !== '') last = line;
  }
  if (!/^NEW:/i.test(last)) return null;
  const m = /^\s*(\d+)\.?\s*$/.exec(last.slice(4));
  if (!m) return null;
  const n = Number(m[1]);
  return n <= 999 ? n : null;
}

// Bare item doc of a /retire in a tree without docs/templates/retire.md (seeded by wf.mjs).
export const RETIRE_SKELETON = [
  '# Retire: <name>',
  '',
  '- **Slug:** <slug>',
  `- **${L('label.date')}:** <YYYY-MM-DD>`,
  '',
  `## ${L('heading.retireScope')}`,
  '',
  `**${L('label.premises')}**`,
  L('placeholder.premiseAsked'),
  '',
  `## ${L('heading.publishedScope')}`,
  '',
  `## ${L('heading.specs')}`,
  '',
  `## ${L('heading.publishedPlan')}`,
  '',
  `## ${L('heading.publishedSummary')}`,
  '',
].join('\n');

function section(text, heading) {
  const lines = String(text).replace(/\r/g, '').split('\n');
  const start = lines.findIndex((l) => l.trimEnd() === `## ${heading}`);
  if (start < 0) return null;
  let end = lines.findIndex((l, i) => i > start && /^## /.test(l));
  if (end < 0) end = lines.length;
  return lines.slice(start + 1, end).join('\n').trim();
}

// The spec section of the doc already differs from the template's (AC-5).
export function specWritten(state, doc, root) {
  const type = state?.type;
  const heading = type === 'retire' ? L('heading.retireScope') : L('heading.specs');
  let current;
  try {
    current = section(readFileSync(join(root, doc), 'utf8'), heading);
  } catch {
    return false;
  }
  if (current === null) return false;
  let tpl = null;
  try {
    tpl = section(readFileSync(join(root, 'docs', 'templates', `${type}.md`), 'utf8'), heading);
  } catch {
    /* no template */
  }
  // No template file: wf.mjs seeds a retire from RETIRE_SKELETON.
  if (tpl === null && type === 'retire') tpl = section(RETIRE_SKELETON, heading);
  if (tpl === null) return false;
  return current !== tpl;
}

// ---- register of premises (AC-9, AC-10, AC-11, R-1)

const LINE_CUT = 120;
const PLACEHOLDER = /^<[^<>]*>$/;
const Q_ID = 'Q-[1-9]\\d*';
const ASKED = new RegExp(`^${reEsc(L('premise.asked'))} (${Q_ID}(?:, ${Q_ID})*) → (\\S.*)$`, 's');
const RESOLVED_BY = L('premise.resolvedBy');
const ASSUMED = new RegExp(`^${reEsc(L('premise.assumed'))}`, 'i');
const NO_ENTRIES = `- _(${L('placeholder.noEntries')})_`;

// The lines of the register list: [{ text, raw }] in doc order; null when there is no list.
function registerLines(doc, type) {
  const heading = type === 'retire' ? L('heading.retireScope') : L('heading.specs');
  const title = type === 'retire' ? `**${L('label.premises')}**` : `**${L('label.premisesOpen')}**`;
  const body = section(doc, heading);
  if (body === null) return null;
  let inFence = false;
  let inComment = false;
  let listing = false;
  const out = [];
  for (const raw of body.split('\n')) {
    let line = raw.replace(/\r$/, '');
    if (inComment) {
      const end = line.indexOf('-->');
      if (end < 0) continue;
      inComment = false;
      line = line.slice(end + 3);
    }
    line = line.replace(/<!--.*?-->/g, '');
    const open = line.indexOf('<!--');
    if (open >= 0) {
      inComment = true;
      line = line.slice(0, open);
    }
    if (/^\s*(```|~~~)/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence || line.trim() === '') continue;
    if (!listing) {
      if (line.startsWith(title)) listing = true;
      continue;
    }
    if (line.startsWith('**') || /^#{1,6}\s/.test(line)) break;
    out.push(line);
  }
  return listing ? out : null;
}

const regularFile = (p) => {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
};
const inside = (base, target) => {
  const rel = relative(base, target);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
};
const lineCount = (file) => {
  const text = readFileSync(file, 'utf8');
  if (text === '') return 0;
  return text.split('\n').length - (text.endsWith('\n') ? 1 : 0);
};

// '' = the source holds; else the fragment that names what is wrong with it.
function sourceProblem(token, root) {
  const link = /^\[[^\]]*\]\(([^)]*)\)$/.exec(token);
  const code = /^`([^`]+)`$/.exec(token);
  if (!link && !code) return `${RESOLVED_BY} with no source`;
  let realRoot;
  try {
    realRoot = realpathSync(root);
  } catch {
    return 'source does not exist';
  }
  if (link) {
    const target = link[1].split('#')[0];
    if (!target.startsWith('/')) return 'source not accepted';
    const docsDir = join(root, 'docs');
    const abs = resolve(docsDir, `.${target}`);
    if (!inside(docsDir, abs) || abs === docsDir) return 'source not accepted';
    if (!existsSync(abs)) return 'source does not exist';
    try {
      if (!inside(join(realRoot, 'docs'), realpathSync(abs))) return 'source not accepted';
    } catch {
      return 'source does not exist';
    }
    return regularFile(abs) ? '' : 'source does not exist';
  }
  const m = /^(.*?):(\d+)(?:-(\d+))?$/.exec(code[1]);
  const path = m ? m[1] : code[1];
  if (path === '' || isAbsolute(path)) return 'source not accepted';
  const abs = resolve(root, path);
  const stateDir = join(root, '.claude', 'state');
  if (!inside(root, abs) || abs === resolve(root)) return 'source not accepted';
  if (inside(stateDir, abs) || basename(abs).startsWith('.env')) return 'source not accepted';
  let real;
  try {
    real = realpathSync(abs);
  } catch {
    return 'source does not exist';
  }
  if (!inside(realRoot, real)) return 'source not accepted';
  if (inside(join(realRoot, '.claude', 'state'), real) || basename(real).startsWith('.env')) return 'source not accepted';
  if (!regularFile(real)) return 'source not accepted';
  if (m) {
    const n = Number(m[2]);
    const last = m[3] === undefined ? n : Number(m[3]);
    const total = lineCount(real);
    if (n < 1 || n > total || last < n || last > total) return 'source does not exist';
  }
  return '';
}

// Problems of the register of a marked item, in line order, the orphan `Q-n` after them:
// [{ fragment, line }] (empty = valid). `doc` is the text of the item doc; `questions` the
// recorded ones ([{ id }]).
export function registerProblems({ doc, type, questions, root }) {
  const lines = registerLines(String(doc ?? ''), type);
  if (lines === null) return orphans(new Set(), questions);
  const known = new Set((questions ?? []).map((q) => q.id));
  const cited = new Set();
  const problems = [];
  const add = (fragment, line) => {
    if (!problems.some((p) => p.fragment === fragment && p.line === line)) problems.push({ fragment, line });
  };
  const alone = lines.length === 1 && lines[0] === NO_ENTRIES;
  for (const line of lines) {
    if (line === NO_ENTRIES) {
      if (!alone) add('premise out of format', line);
      continue;
    }
    if (!line.startsWith('- ')) {
      add('premise out of format', line);
      continue;
    }
    const body = line.slice(2);
    const cut = body.indexOf(' — ');
    if (cut < 0) {
      add('premise without a destination', line);
      continue;
    }
    const premise = body.slice(0, cut).trim();
    const dest = body.slice(cut + 3).trimStart();
    if (ASSUMED.test(dest)) {
      add('premise assumed', line);
      continue;
    }
    if (premise === '' || PLACEHOLDER.test(premise)) {
      add('premise out of format', line);
      continue;
    }
    const asked = ASKED.exec(dest);
    if (asked) {
      const ids = asked[1].split(', ');
      if (new Set(ids).size !== ids.length || PLACEHOLDER.test(asked[2].trim())) {
        add('premise out of format', line);
        continue;
      }
      for (const id of ids) {
        cited.add(id);
        if (!known.has(id)) add(`${id} was not asked in this item`, line);
      }
      continue;
    }
    if (dest === RESOLVED_BY || dest.startsWith(`${RESOLVED_BY} `)) {
      const rest = dest.slice(RESOLVED_BY.length);
      const arrow = rest.indexOf(' → ');
      const conclusion = arrow < 0 ? '' : rest.slice(arrow + 3).trim();
      if (arrow < 0 || conclusion === '' || PLACEHOLDER.test(conclusion)) {
        add('premise out of format', line);
        continue;
      }
      const list = rest.slice(0, arrow).trim();
      if (list === '') {
        add(`${RESOLVED_BY} with no source`, line);
        continue;
      }
      for (const token of list.split(' · ')) {
        const bad = sourceProblem(token.trim(), root);
        if (bad) add(bad, line);
      }
      continue;
    }
    add('premise out of format', line);
  }
  return [...problems, ...orphans(cited, questions)];
}

function orphans(cited, questions) {
  return (questions ?? []).filter((q) => !cited.has(q.id)).map((q) => ({ fragment: `${q.id} has no premise in the register`, line: q.id }));
}


export function interviewStatus(runs) {
  const closed = [];
  let open = new Map();
  for (const r of runs ?? []) {
    // A late null run never erases a valid run of the same checklist in the open pass.
    const prev = open.get(r.checklist);
    if ((r.newCount === null || r.newCount === undefined) && prev && prev.newCount !== null && prev.newCount !== undefined) continue;
    open.set(r.checklist, r);
    if (INTERVIEW_CHECKLISTS.every((c) => open.has(c))) {
      closed.push([...open.values()]);
      open = new Map();
    }
  }
  let late = 0;
  let invalid = 0;
  let passes = 0;
  let last = null;
  for (const pass of closed) {
    if (pass.some((r) => r.specWritten)) late += 1;
    else if (pass.some((r) => r.newCount === null || r.newCount === undefined)) invalid += 1;
    else {
      passes += 1;
      last = pass;
    }
  }
  return { passes, dry: last !== null && last.every((r) => r.newCount === 0), late, invalid };
}

// The recorded interview opens the lock by itself: the last valid pass is dry or there are 3 valid ones.
function opens(status) {
  return status.passes > 0 && (status.dry || status.passes >= 3);
}

// The reason of the `--no-interview` escape in force (a string), or null: it holds while the
// recorded interview does not open the lock by itself (AC-15).
export function effectiveWaiver(state, root, reason = state?.interviewWaived) {
  if (state?.interview !== 1 || typeof reason !== 'string' || reason === '') return null;
  const { runs } = readInterviewState(root, state);
  return opens(interviewStatus(runs)) ? null : reason;
}

// ` without interview (<reason>)` when an escape is in force, else ''.
export const waiverClause = (state, root) => {
  const w = effectiveWaiver(state, root);
  return w === null ? '' : ` without interview (${w})`;
};

const regLine = (p) => (/^Q-[1-9]\d*$/.test(p.line) ? p.fragment : `${p.fragment}: ${p.line.slice(0, LINE_CUT)}`);

// Why the interview of a marked item is not done; null = ask. Order (AC-12): unreadable state
// alone, then every register problem in line order, the orphan `Q-n`, the interview itself.
// `opts.waived` = the `--no-interview` reason given now (else `state.interviewWaived` counts).
export function interviewRefusal(state, doc, root, opts = {}) {
  const waived = opts.waived ?? state?.interviewWaived;
  const waiver = typeof waived === 'string' && waived !== '';
  const { questions, runs, unreadable } = readInterviewState(root, state);
  const broken = waiver ? unreadable.filter((f) => f === 'questions.json') : unreadable;
  if (broken.length) return `interview state unreadable: ${broken.join(', ')}`;
  const out = registerProblems({ doc, type: state?.type, questions, root }).map(regLine);
  if (!waiver) {
    const st = interviewStatus(runs);
    if (!opens(st)) {
      const counts = `${st.passes} valid, ${st.invalid} invalid, ${st.late} late`;
      if (st.passes > 0) out.push(`interview did not dry up (${counts})`);
      else if (st.late > 0) out.push(`interview out of order (${counts})`);
      else out.push(`interview not recorded (${counts})`);
    }
  }
  return out.length ? out.join('\n') : null;
}

// The JSON of `wf.mjs questions` (AC-17).
export function interviewReport(state, doc, root) {
  if (state?.interview !== 1) return { slug: state?.slug ?? null, questions: [], register: [], interview: null, waived: null, summary: null };
  const { questions, runs } = readInterviewState(root, state);
  const st = interviewStatus(runs);
  const waived = effectiveWaiver(state, root);
  const answers = new Map(questions.map((q) => [q.id, q.answer]));
  const lines = registerLines(String(doc ?? ''), state.type) ?? [];
  const bad = new Set(registerProblems({ doc, type: state.type, questions, root }).map((p) => p.line));
  const register = [];
  let resolved = 0;
  for (const line of lines) {
    if (!line.startsWith('- ')) continue;
    const body = line.slice(2);
    const cut = body.indexOf(' — ');
    if (cut < 0) continue;
    const dest = body.slice(cut + 3).trimStart();
    const asked = ASKED.exec(dest);
    if (asked) {
      const ids = asked[1].split(', ');
      register.push({ line, ids, answers: ids.map((id) => answers.get(id) ?? null) });
    } else if (dest.startsWith(`${RESOLVED_BY} `) && !bad.has(line)) resolved += 1;
  }
  const counts = `${questions.length} asked · ${resolved} resolved by docs`;
  let summary;
  if (waived !== null) summary = `without interview: ${waived} · ${counts}`;
  else {
    let status = 'not recorded';
    if (st.dry && st.passes > 0) status = 'dried up';
    else if (st.passes >= 3) status = 'cap';
    else if (st.passes >= 1) status = 'incomplete';
    else if (st.late > 0) status = 'out of order';
    summary = `${st.passes} passes · ${counts} · ${status}`;
  }
  return {
    slug: state.slug,
    questions: questions.map((q) => ({ id: q.id, question: q.question, answer: q.answer })),
    register,
    interview: { passes: st.passes, dry: st.dry, late: st.late, invalid: st.invalid },
    waived,
    summary,
  };
}
