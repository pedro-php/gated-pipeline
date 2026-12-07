// SubagentStop hook: records each finished spec-questioner run in interview.json
// (feature specs-ask-many-questions AC-5). Anything not applicable exits 0 silently.
import { bareAgent } from './plugin-root.mjs';
import { readFileSync, writeFileSync, renameSync, existsSync, mkdirSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { readHookInput, findRoot, readState, stateDir } from './state.mjs';
import { INTERVIEW_CHECKLISTS, interviewPath, parseNovas, specWritten, withStateLock } from './interview.mjs';

const textOf = (c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((p) => (typeof p === 'string' ? p : p?.text ?? '')).join('\n') : '');

function readTranscript(path) {
  const out = [];
  for (const l of readFileSync(path, 'utf8').split('\n')) {
    if (!l.trim()) continue;
    try {
      const v = JSON.parse(l);
      if (v && typeof v === 'object' && !Array.isArray(v)) out.push(v);
    } catch {
      /* skip a bad line */
    }
  }
  return out;
}
const roleOf = (e) => e?.message?.role ?? e?.role ?? e?.type;
const contentOf = (e) => e?.message?.content ?? e?.content;

// Candidate messages of one entry, in content order: non-empty text blocks and
// SubagentHandback messages; only for entries whose `type` is assistant.
function candidates(e) {
  if (e?.type !== 'assistant') return [];
  const c = contentOf(e);
  const blocks = typeof c === 'string' ? [{ type: 'text', text: c }] : Array.isArray(c) ? c : [];
  const out = [];
  for (const b of blocks) {
    if (b?.type === 'text' && typeof b.text === 'string' && b.text.trim()) out.push(b.text);
    else if (b?.type === 'tool_use' && b.name === 'SubagentHandback' && typeof b.input?.message === 'string' && b.input.message.trim()) out.push(b.input.message);
  }
  return out;
}

const START = Date.now();
const WAIT_MS = 3000;
const POLL_MS = 100;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The last candidate of the transcript, or null.
function lastCandidate(entries) {
  for (let i = entries.length - 1; i >= 0; i--) {
    const c = candidates(entries[i]);
    if (c.length) return c.at(-1);
  }
  return null;
}

// Valid = a MODEL: line, exactly one CHECKLIST: line equal to the prompt's, and a readable NEW.
function validReport(text, checklist) {
  if (typeof text !== 'string' || !text.trim()) return false;
  const lines = text.split(/\r?\n/).map((l) => l.replace(/^[\s*]+|[\s*]+$/g, ''));
  const checks = lines.filter((l) => /^CHECKLIST:/i.test(l)).map((l) => l.replace(/^CHECKLIST:/i, '').trim());
  return lines.some((l) => /^MODEL:/i.test(l)) && checks.length === 1 && checks[0] === checklist && parseNovas(text) !== null;
}

// Order: last transcript candidate, last_assistant_message, then re-read the transcript every
// 100 ms until 3 s after the hook started; null when none is valid.
async function pickReport(tpath, entries, lastMessage, checklist) {
  const first = lastCandidate(entries);
  if (validReport(first, checklist)) return first;
  if (validReport(lastMessage, checklist)) return lastMessage;
  for (;;) {
    const left = START + WAIT_MS - Date.now();
    if (left <= 0) return null;
    await sleep(Math.min(POLL_MS, left));
    let cand = null;
    try {
      cand = lastCandidate(readTranscript(tpath));
    } catch {
      /* transcript gone or unreadable: keep waiting */
    }
    if (validReport(cand, checklist)) return cand;
  }
}

async function record(input) {
  if (input.hook_event_name !== 'SubagentStop' || bareAgent(input.agent_type) !== 'spec-questioner') return;
  if (typeof input.agent_transcript_path !== 'string' || !input.agent_transcript_path) return;
  const root = findRoot(input.cwd || process.cwd());
  const state = readState(root);
  if (!state || state.interview !== 1 || state.stage !== 'specs' || !['feature', 'fix', 'retire'].includes(state.type)) return;
  const tpath = isAbsolute(input.agent_transcript_path) ? input.agent_transcript_path : resolve(input.cwd || root, input.agent_transcript_path);
  if (!existsSync(tpath)) return;
  const entries = readTranscript(tpath);
  const first = entries.find((e) => roleOf(e) === 'user');
  if (!first) return;
  const prompt = textOf(contentOf(first));
  const esc = String(state.slug).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (!new RegExp(`(^|[^A-Za-z0-9-])${esc}($|[^A-Za-z0-9-])`).test(prompt)) return;
  const marks = [...prompt.matchAll(/CHECKLIST:[ \t]*(\S*)/g)].map((m) => m[1]);
  if (marks.length !== 1 || !INTERVIEW_CHECKLISTS.includes(marks[0])) return;
  const final = await pickReport(tpath, entries, input.last_assistant_message, marks[0]);
  const agentId = typeof input.agent_id === 'string' ? input.agent_id.trim() : '';
  const run = {
    checklist: marks[0],
    newCount: final === null ? null : parseNovas(final),
    specWritten: specWritten(state, state.artifacts?.doc ?? '', root),
    at: new Date().toISOString(),
    ...(agentId ? { agent: agentId } : {}),
  };
  const file = interviewPath(root);
  mkdirSync(stateDir(root), { recursive: true });
  withStateLock(file, () => {
    let cur = null;
    try {
      cur = JSON.parse(readFileSync(file, 'utf8'));
    } catch {
      /* absent or unreadable: start over */
    }
    const same = cur && cur.slug === state.slug && (cur.startToken ?? null) === (state.startToken ?? null) && Array.isArray(cur.runs);
    const runs = same ? [...cur.runs] : [];
    const at = agentId ? runs.findIndex((r) => r?.agent === agentId) : -1;
    // Same agent fired again: update its run in place, unless the new one is null and the stored one is not.
    if (at < 0) runs.push(run);
    else if (!(run.newCount === null && runs[at].newCount !== null && runs[at].newCount !== undefined)) runs[at] = run;
    const next = { slug: state.slug, startToken: state.startToken, runs };
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n');
    renameSync(tmp, file);
  });
}

try {
  await record(readHookInput());
} catch {
  /* recording never fails the stop */
}
