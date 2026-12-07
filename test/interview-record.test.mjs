// Feature specs-ask-many-questions — the SubagentStop hook `interview-record.mjs`
// records each finished spec-questioner run in interview.json (AC-5), writes are
// serialized by a file lock (AC-4), the hook is registered once in settings.json
// (AC-19) and runs over a real captured payload (AC-20).
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/interview-record.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync, mkdirSync, rmSync, utimesSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { makeRepo, commitAll, wf, hook, read, git, HOOKS } from './test-kit.mjs';
import { writeBundle2 } from './okf-pipeline2-kit.test.mjs';
import { CHECKLISTS, putState, currentState, seedInterview, seedQuestions, readInterview, readQuestions, cleanup } from './specs-ask-many-questions-kit.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');

const repos = [];
after(() => {
  cleanup();
  for (const d of repos) rmSync(d, { recursive: true, force: true });
});

const HOOK = 'interview-record.mjs';
const GATE = ['answer', 'gate.mjs'].join('-');
const STATE_DIR = '.claude/state';
const FIXTURE = join(HOOKS, 'fixtures', 'subagent-stop-spec-questioner.json');
const REPO_ROOT = resolve(HOOKS, '..', '..');

// A started item (stage specs) with the doc exactly as `wf start` seeds it
// from the template. `slug` default x.
async function item({ type = 'feature', marked = true, slug = 'x' } = {}) {
  const templates = Object.fromEntries(['feature', 'fix', 'retire'].map((t) => [`docs/templates/${t}.md`, readFileSync(join(REPO_ROOT, 'docs', 'templates', `${t}.md`), 'utf8')]));
  templates['server/src/x.spec.ts'] = "it('x', () => {});\n";
  const root = makeRepo(templates, { branch: `${type}/${slug}` });
  repos.push(root);
  await writeBundle2(join(root, 'docs'), {});
  commitAll(root, 'docs bundle');
  const started = wf(root, type === 'retire' ? ['start', slug, type, 'server/src/x.spec.ts'] : ['start', slug, type]);
  assert.equal(started.status, 0, `wf start ${slug} ${type}: ${started.stderr}`);
  const doc = currentState(root).artifacts.doc;
  assert.ok(doc && existsSync(join(root, doc)), 'wf start seeds the item doc');
  if (marked) putState(root, { interview: 1 });
  else {
    // `wf start` marks every new item (AC-1); an unmarked item is one started
    // before that change, so drop the field with a full write.
    const { interview, ...unmarked } = currentState(root);
    writeFileSync(join(root, '.claude', 'state', 'current.json'), JSON.stringify(unmarked, null, 2) + '\n');
  }
  return { root, doc };
}

// Inserts a line right after the `## <heading>` line.
function insertAfterHeading(root, doc, heading, line) {
  const text = readFileSync(join(root, doc), 'utf8');
  const next = text.replace(`## ${heading}\n`, `## ${heading}\n${line}\n`);
  assert.notEqual(next, text, `heading ${heading} present in the seeded doc`);
  writeFileSync(join(root, doc), next);
}

// ONE place that builds the SubagentStop payload (and the subagent's JSONL
// transcript). Align it to the captured fixture (AC-20) when it exists.
function buildSubagentStop(root, { agentType = 'spec-questioner', prompt, finalMessage, finalInPayload = true, transcript = 'ok', name = 'sub' } = {}) {
  const tpath = join(root, STATE_DIR, `${name}.jsonl`);
  mkdirSync(dirname(tpath), { recursive: true });
  const lines = [];
  if (prompt !== undefined) lines.push({ type: 'user', message: { role: 'user', content: prompt } });
  if (finalMessage !== undefined) lines.push({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: finalMessage }] } });
  if (transcript === 'ok') writeFileSync(tpath, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  const payload = {
    hook_event_name: 'SubagentStop',
    session_id: 's-1',
    cwd: root,
    agent_type: agentType,
    agent_transcript_path: transcript === 'absent' ? join(root, STATE_DIR, 'no-such.jsonl') : tpath,
  };
  if (finalInPayload && finalMessage !== undefined) payload.last_assistant_message = finalMessage;
  return payload;
}

const spawnHook = (root, name, input) =>
  new Promise((res) => {
    const t0 = Date.now();
    const p = spawn('node', [join(root, '.claude', 'hooks', name)], { cwd: root });
    let stdout = '';
    let stderr = '';
    p.stdout.on('data', (d) => (stdout += d));
    p.stderr.on('data', (d) => (stderr += d));
    p.on('close', (status) => res({ status, stdout, stderr, ms: Date.now() - t0 }));
    p.stdin.end(JSON.stringify({ cwd: root, ...input }));
  });

const ticks = (cell) => [...String(cell).matchAll(/(?<!no )`([^`]+)`/g)].map((m) => m[1]);

function promptOf(cell, slug) {
  const cites = /^names/.test(cell);
  const lists = [...cell.matchAll(/CHECKLIST: ([\w-]+)`/g)].map((m) => m[1]);
  return [cites ? `Item ${slug}: raise questions about the request.` : 'Raise questions about the request.', ...lists.map((c) => `CHECKLIST: ${c}`)].join('\n');
}
function finalOf(cell, checklist) {
  if (/error/.test(cell)) return 'API Error: 529 overloaded (sample timed out)';
  const out = [];
  for (const p of ticks(cell)) {
    if (p === 'MODEL:') out.push('MODEL: claude-fixture');
    else if (p === 'CHECKLIST:') out.push(`CHECKLIST: ${checklist}`);
    else if (/^NEW/.test(p)) out.push(p);
  }
  return out.join('\n');
}

for (const row of specRows('specs-ask-many-questions', 'AC-5')) {
  test(`AC-5.${row.ex}: ${row['item state']} — ${row['first prompt']} → ${row['expected: run recorded']}`, async () => {
    const state = row['item state'];
    const type = /\/retire/.test(state) ? 'retire' : /\/fix/.test(state) ? 'fix' : 'feature';
    const { root, doc } = await item({ type, marked: !/without marker/.test(state) });
    if (/marked in tests/.test(state)) putState(root, { stage: 'tests' });
    if (/one AC line/.test(state)) insertAfterHeading(root, doc, 'Specifications', '- [ ] **AC-1** — does X · **No table:** fixture');
    if (/batch `L-1`/.test(state)) {
      // Fix retire-lane-llm-speedup removed batches (`L-n`) from the retire
      // scope: "scope written" is now the `**Premises**` register of
      // `## Retirement scope` filled in instead of the template line.
      const text = readFileSync(join(root, doc), 'utf8');
      const next = text.replace(/- <premise> — asked Q-<n> → <answer>/, '- only the test `x` goes — asked Q-1 → yes');
      assert.notEqual(next, text, 'template premise line present');
      writeFileSync(join(root, doc), next);
    }
    if (/doc absent/.test(state)) rmSync(join(root, doc));
    if (/another `startToken`/.test(state)) seedInterview(root, [{ checklist: 'interview-edges', newCount: 5 }], { slug: 'x', startToken: 'old-token' });
    if (/^no active item/.test(state)) rmSync(join(root, STATE_DIR, 'current.json'));

    const promptCell = row['first prompt'];
    const prompt = promptCell === '—' ? undefined : promptOf(promptCell, 'x');
    const checklist = (promptCell.match(/CHECKLIST: ([\w-]+)`/) || [])[1] ?? 'interview-scope';
    const finalMessage = row['final message'] === '—' ? undefined : finalOf(row['final message'], checklist);
    const agentType = ticks(row['`agent_type`'] ?? '')[0];
    let payload;
    if (row.ex === 'u') payload = { hook_event_name: 'UserPromptSubmit', session_id: 's-1', cwd: root, prompt: 'hi' };
    else if (row.ex !== 'v') {
      payload = buildSubagentStop(root, {
        agentType: agentType ?? 'spec-questioner',
        prompt,
        finalMessage,
        finalInPayload: !/only in the transcript/.test(row['final message']),
        transcript: row.ex === 't' ? 'absent' : 'ok',
      });
    }
    const interviewFile = join(root, STATE_DIR, 'interview.json');
    const before = existsSync(interviewFile) ? readFileSync(interviewFile, 'utf8') : null;

    if (row.ex === 'v') {
      for (const raw of ['', '{"hook_event_name":"SubagentStop","agent_ty']) {
        const r = spawnSync('node', [join(root, '.claude', 'hooks', HOOK)], { cwd: root, input: raw, encoding: 'utf8' });
        assert.equal(r.status, 0, `stdin ${JSON.stringify(raw)}: ${r.stderr}`);
        assert.equal(r.stdout, '', 'empty stdout');
      }
    } else {
      const r = hook(root, HOOK, payload);
      assert.equal(r.status, 0, `exit 0 — ${r.stderr}`);
    }

    const exp = row['expected: run recorded'] ?? '';
    const after = readInterview(root);
    if (/^nothing/.test(exp) || row.ex === 'v') {
      assert.equal(existsSync(interviewFile) ? readFileSync(interviewFile, 'utf8') : null, before, 'nothing recorded');
      assert.equal(after, null, 'no interview.json');
      return;
    }
    assert.ok(after, 'interview.json recorded');
    assert.equal(after.slug, 'x');
    assert.equal(after.startToken, currentState(root).startToken);
    if (row.ex === 'l') {
      assert.equal(after.runs.length, 1, 'only this run');
      assert.equal(after.runs[0].checklist, checklist);
      return;
    }
    const [wantList, wantCount, wantWritten] = ticks(exp);
    assert.equal(after.runs.length, 1);
    const got = after.runs[0];
    assert.equal(got.checklist, wantList);
    assert.equal(got.newCount, wantCount === 'null' ? null : Number(wantCount));
    assert.equal(got.specWritten, wantWritten === 'true');
    assert.ok(typeof got.at === 'string' && !Number.isNaN(Date.parse(got.at)), 'at is a timestamp');
  });
}

// ---- AC-4: serialized writes ------------------------------------------------

const askPayload = (text, session) => {
  const questions = [{ question: text, header: 'Scope', multiSelect: false, options: [{ label: 'Yes', description: 'a' }, { label: 'No', description: 'b' }] }];
  return { hook_event_name: 'PostToolUse', tool_name: 'AskUserQuestion', session_id: session, tool_input: { questions }, tool_response: { questions, answers: { [text]: 'Yes' } } };
};
const sample = (root, checklist, name) =>
  buildSubagentStop(root, { prompt: `Item x\nCHECKLIST: ${checklist}`, finalMessage: `MODEL: m\nCHECKLIST: ${checklist}\nNEW: 0`, name });

for (const row of specRows('specs-ask-many-questions', 'AC-4')) {
  test(`AC-4.${row.ex}: ${row['situation']} → ${row['expected']}`, async () => {
    const { root } = await item();
    const dir = join(root, STATE_DIR);
    if (row.ex === 'a') {
      const rs = await Promise.all(CHECKLISTS.map((c, i) => spawnHook(root, HOOK, sample(root, c, `s${i}`))));
      for (const r of rs) assert.equal(r.status, 0, r.stderr);
      const runs = readInterview(root)?.runs ?? [];
      assert.equal(runs.length, 3, 'three runs');
      assert.deepEqual(runs.map((x) => x.checklist).sort(), [...CHECKLISTS].sort());
    } else if (row.ex === 'b') {
      const texts = ['Who uses it?', 'What is the cap?', 'Does it apply to admins?'];
      const rs = await Promise.all(texts.map((t, i) => spawnHook(root, GATE, askPayload(t, `s-${i}`))));
      for (const r of rs) assert.equal(r.status, 0, r.stderr);
      const qs = readQuestions(root)?.questions ?? [];
      assert.deepEqual(qs.map((q) => q.id).sort(), ['Q-1', 'Q-2', 'Q-3']);
      assert.deepEqual(qs.map((q) => q.question).sort(), [...texts].sort());
    } else if (row.ex === 'c') {
      const lock = join(dir, 'interview.json.lock');
      writeFileSync(lock, '');
      const old = new Date(Date.now() - 11000);
      utimesSync(lock, old, old);
      const r = await spawnHook(root, HOOK, sample(root, 'interview-scope', 's0'));
      assert.equal(r.status, 0, r.stderr);
      assert.equal(existsSync(lock), false, 'stale lock removed');
      assert.equal(readInterview(root)?.runs?.length, 1, 'run recorded');
    } else {
      seedQuestions(root, [{ question: 'Old?', answer: 'Yes' }]);
      const file = join(dir, 'questions.json');
      const before = readFileSync(file, 'utf8');
      const lock = join(dir, 'questions.json.lock');
      writeFileSync(lock, '');
      const r = await spawnHook(root, GATE, askPayload('New?', 's-9'));
      assert.equal(r.status, 0, r.stderr);
      assert.ok(r.ms >= 1500 && r.ms < 3000, `waits ~2 s for the lock (took ${r.ms} ms)`);
      assert.equal(readFileSync(file, 'utf8'), before, 'questions.json unchanged');
      assert.equal(existsSync(lock), true, 'recent lock intact');
    }
  });
}

// ---- AC-19: settings.json ---------------------------------------------------

test('specs-ask-many-questions AC-19: settings.json registers interview-record.mjs once under SubagentStop and leaves the other entries alone', () => {
  const now = JSON.parse(readFileSync(join(REPO_ROOT, '.claude', 'settings.json'), 'utf8'));
  const base = JSON.parse(git(REPO_ROOT, ['show', 'HEAD:.claude/settings.json']));
  const stop = now.hooks.SubagentStop;
  assert.ok(Array.isArray(stop), 'hooks.SubagentStop exists');
  assert.equal(stop.length, 1, 'a single entry');
  const cmds = stop[0].hooks.map((h) => h.command);
  assert.equal(cmds.length, 1);
  assert.match(cmds[0], /\/\.claude\/hooks\/interview-record\.mjs"?$/);
  assert.equal(JSON.stringify(now).split('interview-record.mjs').length - 1, 1, 'registered exactly once in the file');
  for (const [event, entries] of Object.entries(base.hooks)) {
    assert.deepEqual(now.hooks[event], entries, `${event} entries untouched`);
  }
  const post = JSON.stringify(now.hooks.PostToolUse);
  for (const h of [GATE, 'unlock-record.mjs', 'lock-restore.mjs']) assert.ok(post.includes(h), `${h} still registered`);
});

// ---- AC-20: the real captured payload ---------------------------------------

function capture() {
  assert.ok(existsSync(FIXTURE), 'fixtures/subagent-stop-spec-questioner.json captured by the implementer');
  const payload = JSON.parse(readFileSync(FIXTURE, 'utf8'));
  assert.equal(typeof payload.agent_type, 'string', 'payload has agent_type');
  const tpath = payload.agent_transcript_path;
  assert.equal(typeof tpath, 'string', 'payload points to the subagent transcript');
  const abs = tpath.startsWith('/') ? tpath : join(dirname(FIXTURE), tpath);
  assert.ok(existsSync(abs), 'the captured transcript file exists');
  const first = readFileSync(abs, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).find((l) => (l.message?.role ?? l.type) === 'user');
  assert.ok(first, 'transcript has the first user message');
  const c = first.message?.content ?? first.content;
  const prompt = typeof c === 'string' ? c : c.map((p) => p.text ?? '').join('\n');
  const checklist = prompt.match(/CHECKLIST: (interview-[a-z]+)/)?.[1];
  assert.ok(checklist, 'captured prompt has a CHECKLIST line');
  const slug = prompt.match(/\b(?:slug|item)\b[:\s`'"]*([a-z0-9][a-z0-9-]*)/i)?.[1] ?? 'x';
  return { payload: { ...payload, agent_transcript_path: abs }, checklist, slug };
}

for (const row of specRows('specs-ask-many-questions', 'AC-20')) {
  test(`AC-20.${row.ex}: ${row.input} → ${row['expected']}`, async () => {
    const { payload, checklist, slug } = capture();
    const { root } = await item({ slug });
    const input = { ...payload, cwd: root };
    if (row.ex === 'b') input.agent_type = 'test-writer';
    if (row.ex === 'c') input.agent_transcript_path = join(root, STATE_DIR, 'absent.jsonl');
    const r = hook(root, HOOK, input);
    assert.equal(r.status, 0, r.stderr);
    if (row.ex === 'a') {
      const got = readInterview(root);
      assert.equal(got?.runs?.length, 1);
      assert.equal(got.runs[0].checklist, checklist);
    } else {
      assert.equal(readInterview(root), null, 'nothing recorded');
    }
  });
}

// ---- interview-minors: AC-1, AC-2, AC-17, R-2 --------------------------------

const IM = 'interview-minors';
let sharedItem;
const sharedRoot = async () => (sharedItem ??= (await item()).root);
let sampleSeq = 0;

const report = (n, { model = true, checklist = 'interview-scope' } = {}) =>
  [model ? 'MODEL: claude-fixture' : null, `CHECKLIST: ${checklist}`, `NEW: ${n}`].filter(Boolean).join('\n');
const asst = (content) => ({ type: 'assistant', message: { role: 'assistant', content } });
const textE = (text) => asst([{ type: 'text', text }]);
const handE = (message, name = 'SubagentHandback') => asst([{ type: 'tool_use', id: 'tu', name, input: { message } }]);
const thinkE = () => asst([{ type: 'thinking', thinking: 'hm' }]);
const NON_CANDIDATES = [
  () => ({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu', content: 'ok' }] } }),
  () => ({ type: 'attachment', attachment: { type: 'x' } }),
  () => ({ type: 'api-request-blob', message: { role: 'assistant', content: [{ type: 'text', text: report(7) }] } }),
  thinkE,
  () => asst([{ type: 'tool_use', id: 'tu', name: 'Read', input: { file_path: '/x' } }]),
];

// splits a table cell on ", " outside backticks
function splitTop(cell) {
  const out = [];
  let cur = '';
  let inTick = false;
  for (let i = 0; i < cell.length; i++) {
    if (cell[i] === '`') inTick = !inTick;
    if (!inTick && cell.startsWith(', ', i)) { out.push(cur); cur = ''; i++; continue; }
    cur += cell[i];
  }
  out.push(cur);
  return out;
}
const nl = (s) => s.replaceAll('⏎', '\n');
const newIn = (s) => Number(/NEW: (\d+)/.exec(s)[1]);

// Decodes one item of the AC-1 "transcript" cell into { entries } or a payload override.
function decodeItem(item) {
  const t = ticks(item);
  let m;
  if ((m = /^one entry with a `text` block of `(NEW: \d+)` and then a `tool_use` hand-back of `(NEW: \d+)`$/.exec(item)))
    return { entries: [asst([{ type: 'text', text: report(newIn(m[1])) }, { type: 'tool_use', id: 'tu', name: 'SubagentHandback', input: { message: report(newIn(m[2])) } }])] };
  if ((m = /^one entry with a `tool_use` hand-back of `(NEW: \d+)` and then a `text` block of `(NEW: \d+)`$/.exec(item)))
    return { entries: [asst([{ type: 'tool_use', id: 'tu', name: 'SubagentHandback', input: { message: report(newIn(m[1])) } }, { type: 'text', text: report(newIn(m[2])) }])] };
  if (/^no `assistant` entry/.test(item)) return { entries: [] };
  if (/thinking/.test(item)) return { entries: [thinkE()] };
  if (/^hand-back without the/.test(item)) return { entries: [handE(report(0, { model: false }))] };
  if (/^hand-back with `input.message` `""`/.test(item)) return { entries: [handE('')] };
  if (/^hand-back with `input.message` `42`/.test(item)) return { entries: [handE(42)] };
  if (/^hand-back with `input.message` of only spaces/.test(item)) return { entries: [handE('  \n ')] };
  if (/^hand-back `NEW/.test(item)) return { entries: [handE(report(newIn(t[0])))] };
  if (/^text `NEW/.test(item)) return { entries: [textE(report(newIn(t[0])))] };
  if (/^payload with `agent_type`/.test(item)) return { agentType: t[1] };
  if (/^`tool_use` with `name` `Handback`/.test(item)) return { entries: [handE(report(newIn(t[3])), t[2])] };
  if (/^`api-request-blob` entry/.test(item))
    return { entries: [{ type: t[0], message: { role: t[2], content: [{ type: 'text', text: report(newIn(t[3])) }] } }] };
  if (/^`assistant` entry with a `text` block of only spaces/.test(item)) return { entries: [textE('  \n ')] };
  if (/^`assistant` entry with `content` string/.test(item)) return { entries: [{ type: 'assistant', message: { role: 'assistant', content: nl(t.at(-1)) } }] };
  if (/^entry with `type` `user`/.test(item))
    return { entries: [{ type: t[1], message: { role: t[3], content: [{ type: 'text', text: report(newIn(t[4])) }] } }] };
  throw new Error(`undecoded transcript item: ${item}`);
}
function decodeLast(cell) {
  if (cell === 'absent') return undefined;
  if (/^`42`/.test(cell)) return 42;
  if (cell === '`null`') return null;
  return nl(cell.slice(2, -2));
}
const valueOf = (cell) => {
  const v = ticks(cell)[0];
  return v === 'null' ? null : Number(v);
};

// Writes the transcript (raw lines), runs the hook and returns { r, got } where
// got is the run recorded in interview.json (or undefined).
async function runSampleHook({ lines, payloadExtra = {}, agentType = 'spec-questioner', pathOverride, preInterview }) {
  const root = await sharedRoot();
  const file = join(root, STATE_DIR, 'interview.json');
  rmSync(file, { force: true });
  if (preInterview !== undefined) writeFileSync(file, preInterview);
  const tpath = join(root, STATE_DIR, `im-${sampleSeq++}.jsonl`);
  if (lines !== undefined) writeFileSync(tpath, lines.join('\n') + '\n');
  const payload = { hook_event_name: 'SubagentStop', session_id: 's-1', cwd: root, agent_type: agentType, agent_transcript_path: pathOverride ?? tpath, ...payloadExtra };
  const r = spawnSync('node', [join(root, '.claude', 'hooks', HOOK)], { cwd: root, input: JSON.stringify(payload), encoding: 'utf8' });
  return { r, interview: readInterview(root), root };
}
const promptLine = (checklist = 'interview-scope') => JSON.stringify({ type: 'user', message: { role: 'user', content: `Item x\nCHECKLIST: ${checklist}` } });
const jl = (entries) => entries.map((e) => JSON.stringify(e));

for (const row of specRows('interview-minors', 'AC-1')) {
  test(`interview-minors AC-1.${row.ex}: ${row['`last_assistant_message`']} / ${row['transcript after the prompt, in order']} → ${row['expected: `newCount`']}`, async () => {
    const decoded = splitTop(row['transcript after the prompt, in order']).map(decodeItem);
    const entries = decoded.flatMap((d) => d.entries ?? []);
    const agentType = decoded.find((d) => d.agentType)?.agentType;
    const last = decodeLast(row['`last_assistant_message`']);
    const { r, interview } = await runSampleHook({
      lines: [promptLine(), ...jl(entries)],
      payloadExtra: last === undefined ? {} : { last_assistant_message: last },
      agentType,
    });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, '', 'empty stdout');
    const exp = row['expected: `newCount`'];
    if (/^nothing/.test(exp)) return assert.equal(interview, null, 'nothing recorded');
    assert.equal(interview?.runs?.length, 1, 'one run recorded');
    assert.equal(interview.runs[0].newCount, valueOf(exp));
  });
}

for (const row of specRows('interview-minors', 'AC-2')) {
  test(`interview-minors AC-2.${row.ex}: ${row.transcript} → ${row['expected: recorded run']}`, async () => {
    const cell = row.transcript;
    const root = await sharedRoot();
    let lines;
    let pathOverride;
    let preInterview;
    if (/^absent/.test(cell)) pathOverride = join(root, STATE_DIR, 'no-such-im.jsonl');
    else if (/directory/.test(cell)) {
      pathOverride = join(root, STATE_DIR, 'im-dir');
      mkdirSync(pathOverride, { recursive: true });
    } else if (/^empty file/.test(cell)) lines = [];
    else {
      const texts = splitTop(cell).filter((s) => /^(?:prompt and )?text `NEW/.test(s)).map((s) => textE(report(newIn(s))));
      const head = cell.split(', text')[0];
      if (/^prompt, line `/.test(head)) lines = [promptLine(), ticks(head)[0]];
      else if (/^prompt, lines `/.test(head)) lines = [promptLine(), ...ticks(head)];
      else if (/only lines that are not JSON/.test(head)) lines = [promptLine(), 'not json', '<<<', '{ "a": '];
      else if (/20000 texts/.test(head)) lines = [promptLine(), ...Array.from({ length: 20000 }, (_, i) => JSON.stringify(textE(`noise ${i}`)))];
      else if (/\\r\\n/.test(head)) lines = [promptLine()];
      else lines = [promptLine()];
      lines.push(...jl(texts));
      if (/\\r\\n/.test(cell)) lines = lines.map((l) => `${l}\r`);
      if (/interview\.json` before/.test(cell)) preInterview = ticks(cell.split('before =')[1])[0];
    }
    const { r, interview } = await runSampleHook({ lines, pathOverride, preInterview, payloadExtra: { last_assistant_message: '' } });
    const output = row['expected: exit and output'];
    assert.match(output, /^`0`; empty stdout and stderr$/);
    assert.equal(r.status, Number(ticks(output)[0]), r.stderr);
    assert.equal(r.stdout, '', 'empty stdout');
    assert.equal(r.stderr, '', 'empty stderr');
    const exp = row['expected: recorded run'];
    if (/^nothing/.test(exp)) return assert.equal(interview, null, 'nothing recorded');
    const [wantList, wantCount] = ticks(exp);
    if (/only run/.test(exp)) assert.equal(interview?.runs?.length, 1, 'only run in the file');
    const got = interview?.runs?.at(-1);
    assert.ok(got, 'run recorded');
    assert.equal(got.checklist, wantList);
    assert.equal(got.newCount, wantCount === 'null' ? null : Number(wantCount));
  });
}

for (const row of specRows('interview-minors', 'AC-17')) {
  test(`interview-minors AC-17.${row.ex}: ${row['chosen report']} → ${row['expected: `newCount`']}`, async () => {
    const promptList = ticks(row['prompt `CHECKLIST`'])[0];
    const cell = row['chosen report'];
    const body = nl(ticks(cell.replace(/^hand-back /, ''))[0]);
    const entry = /^hand-back /.test(cell) ? handE(body) : textE(body);
    const { r, interview } = await runSampleHook({ lines: [promptLine(promptList), ...jl([entry])], payloadExtra: { last_assistant_message: '' } });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(interview?.runs?.length, 1, 'one run recorded');
    assert.equal(interview.runs[0].newCount, valueOf(row['expected: `newCount`']));
  });
}

test('interview-minors R-2: appending non-candidate entries never changes newCount', async () => {
  let seed = 20261112;
  const rnd = (n) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed % n;
  };
  for (let i = 0; i < 15; i++) {
    const base = [];
    for (let k = rnd(4); k > 0; k--) base.push(rnd(2) ? textE(report(rnd(4))) : handE(report(rnd(4))));
    const x = Array.from({ length: 1 + rnd(5) }, () => NON_CANDIDATES[rnd(NON_CANDIDATES.length)]());
    const extra = { last_assistant_message: rnd(2) ? '' : report(rnd(4)) };
    const a = await runSampleHook({ lines: [promptLine(), ...jl(base)], payloadExtra: extra });
    const b = await runSampleHook({ lines: [promptLine(), ...jl([...base, ...x])], payloadExtra: extra });
    assert.equal(a.r.status, 0);
    assert.equal(b.r.status, 0);
    // The last candidate of the base (text or hand-back) is what the hook must read, else the payload.
    const lastCand = base.at(-1);
    const wanted = lastCand
      ? newIn(lastCand.message.content[0].type === 'text' ? lastCand.message.content[0].text : lastCand.message.content[0].input.message)
      : extra.last_assistant_message
        ? newIn(extra.last_assistant_message)
        : null;
    assert.equal(a.interview?.runs?.[0]?.newCount ?? null, wanted, `iteration ${i}: base newCount`);
    assert.equal(b.interview?.runs?.[0]?.newCount, a.interview?.runs?.[0]?.newCount, `iteration ${i}: base ${JSON.stringify(base)} + ${JSON.stringify(x)}`);
  }
});
