// Fix branch-first-mainline — an item that ran on the mainline by the user's
// waiver has no branch to merge, and its page says so as a condition.
//   AC-5  `wf.mjs merge-question` with no branch, on the mainline, with the
//         tree's item waived, refuses with "nothing to merge"
//   AC-6  `decide()` lists `trabalho direto em <branch>: dispensado pelo usuário`
//   R-2   the session id never appears in the page text (only the branch)
// Runners over the approved rows (spec-rows/branch-first-mainline.json).
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/branch-first-mainline-page.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeRepo, wf, git, write, read, hook, commitAll, featureDoc, HOOKS } from './test-kit.mjs';
import { collectFacts, decide } from './summary-facts.mjs';
import { mergeQuestionFor } from './state.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');

const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

const REPO = join(HOOKS, '..', '..');
const STATE = '.claude/state/current.json';
const SESSION = 's1';
const spans = (cell) => [...String(cell).matchAll(/`([^`]*)`/g)].map((m) => m[1]);
const wfAs = (root, args, session = SESSION) => wf(root, args, { CLAUDE_CODE_SESSION_ID: session, CLAUDE_SESSION_ID: '' });
const stateOf = (root) => JSON.parse(read(root, STATE));
const putState = (root, s) => write(root, STATE, JSON.stringify(s, null, 2) + '\n');

// A real item state, as `wf start` writes it, started on a scratch branch
// and then left on `branch` — the fixture never depends on the start rule.
function startedOn(branch) {
  const root = makeRepo({ 'a.txt': 'a\n' }, { branch: 'scratch-start' });
  temps.push(root);
  const s = wfAs(root, ['start', 'meu-item', 'fix']);
  assert.equal(s.status, 0, `fixture: wf start: ${s.stderr}`);
  write(root, stateOf(root).artifacts.doc, featureDoc());
  commitAll(root, 'item doc');
  if (branch === 'development') git(root, ['checkout', '-q', 'development']);
  else git(root, ['checkout', '-qb', branch]);
  return root;
}

// ---------------------------------------------------------------------- AC-5

const AC5 = specRows('branch-first-mainline', 'AC-5');
// The spans the waived refusal must carry (row a) — the "como hoje" rows use
// them for their control.
const waivedSpans = () => spans(AC5.find((r) => r.ex === 'a').esperado);

// "done, `mainlineWaived` development" → { stage, waivedOn }; "nenhum" → null.
function itemOf(cell) {
  const c = String(cell);
  if (c === 'nenhum') return null;
  const m = c.match(/^(\w+), (?:`mainlineWaived` ([\w-]+)|sem dispensa)$/);
  assert.ok(m, `AC-5: unreadable item cell: ${c}`);
  return { stage: m[1], waivedOn: m[2] ?? null };
}

function setItem(root, item, branch) {
  if (!item) return rmSync(join(root, STATE), { force: true });
  const s = stateOf(root);
  s.stage = item.stage;
  s.startBranch = item.waivedOn ?? branch;
  if (item.waivedOn) s.mainlineWaived = { branch: item.waivedOn, at: new Date().toISOString() };
  else delete s.mainlineWaived;
  putState(root, s);
}

for (const row of AC5) {
  test(`AC-5.${row.ex}: merge-question ${row.argumento} on ${row['branch atual']} with item ${row['item da árvore']} → ${row.esperado}`, () => {
    const branch = row['branch atual'];
    const root = startedOn(branch);
    const item = itemOf(row['item da árvore']);
    const original = stateOf(root);
    setItem(root, item, branch);
    const [arg] = spans(row.argumento);
    if (arg) {
      git(root, ['branch', arg, 'scratch-start']);
    }
    const r = wfAs(root, ['merge-question', ...(arg ? [arg] : [])]);
    const esperado = String(row.esperado);

    if (/^recusa/.test(esperado)) {
      assert.notEqual(r.status, 0, `merge-question must refuse: ${r.stdout}`);
      for (const s of spans(esperado)) assert.ok(r.stderr.includes(s), `the refusal names \`${s}\`: ${r.stderr}`);
    } else {
      assert.match(esperado, /^pergunta de merge/, `AC-5: unknown "esperado": ${esperado}`);
      const asked = arg ?? branch;
      assert.equal(r.status, 0, `merge-question asks: ${r.stderr}`);
      const sha = git(root, ['rev-parse', `refs/heads/${asked}`]);
      const verdict = String(r.json?.question ?? '').replace(/^.*Página: /, '');
      assert.deepEqual(r.json, mergeQuestionFor(asked, sha, verdict), `the merge question of ${asked}, as today`);
    }

    // Control: the same repo, on development with the item done and waived
    // there, refuses with the waiver's message — so a row that behaves "as
    // today" does so because of its difference, not because nothing changed.
    if (/como hoje|mensagem de hoje/.test(esperado)) {
      if (branch !== 'development') git(root, ['checkout', '-q', 'development']);
      if (!item) putState(root, original);
      setItem(root, { stage: 'done', waivedOn: 'development' }, 'development');
      const c = wfAs(root, ['merge-question']);
      assert.notEqual(c.status, 0, 'control: refuses');
      for (const s of waivedSpans()) assert.ok(c.stderr.includes(s), `control: the refusal names \`${s}\`: ${c.stderr}`);
    }
  });
}

// ---------------------------------------------------------------------- AC-6

// All-green facts (the shape summary-decision.test.mjs pins); `rest` moves
// one signal, as the row's "resto dos fatos" says.
function green(rest) {
  const f = {
    type: 'fix',
    gate: { verdict: 'PASS', rows: [] },
    acEvidence: [{ id: 'AC-1', text: 'algo', tests: [{ file: 'a.spec.ts', line: 3, name: 'AC-1: algo' }], verified: true }],
    integrity: { weakenedTests: [], focusSkips: [], mutation: null, escapes: { specPageWaived: null } },
    risk: { tags: [], migrations: [] },
    e2e: 'spec criado em e2e/tests/x.spec.ts',
    visual: { frontendTouched: false, candidates: [] },
    prose: { visual: { images: [], declared: null }, notTested: [] },
    missing: [],
  };
  if (rest === 'limpo') return f;
  if (rest === 'gate FAIL') return { ...f, gate: { verdict: 'FAIL', rows: [] } };
  if (rest === 'um achado adiado') {
    return { ...f, gate: { verdict: 'PASS', rows: [{ rodada: 3, achado: '[major] a.ts:1 — texto', lente: 'adversarial', categoria: 'A', testeRed: '—', resultado: 'adiado' }] } };
  }
  return assert.fail(`AC-6: unknown "resto dos fatos": ${rest}`);
}

// What collectFacts reads from `mainlineWaived` in the state, whatever field
// carries it: the top-level fact keys that change when only that state field
// changes, in one repo. `waivedOn` null = the field absent.
function waiverFacts(waivedOn) {
  const root = makeRepo({ 'a.txt': 'a\n' });
  temps.push(root);
  const s = wfAs(root, ['start', 'x', 'fix']);
  assert.equal(s.status, 0, `fixture: wf start: ${s.stderr}`);
  write(root, stateOf(root).artifacts.doc, featureDoc());
  const plain = collectFacts({ cwd: root });
  const st = stateOf(root);
  st.mainlineWaived = { branch: waivedOn ?? 'development', at: new Date().toISOString() };
  putState(root, st);
  const waived = collectFacts({ cwd: root });
  const keys = Object.keys(waived).filter((k) => JSON.stringify(waived[k]) !== JSON.stringify(plain[k]));
  const from = waivedOn ? waived : plain;
  return Object.fromEntries(keys.map((k) => [k, from[k]]));
}

const AC6 = specRows('branch-first-mainline', 'AC-6');
const WAIVED_COL = '`mainlineWaived` no estado';
const COND_COL = 'esperado: condições de `decide()`';

// "{ branch: development }" → 'development'; "ausente" → null.
function waivedOf(cell) {
  if (cell === 'ausente') return null;
  const m = String(cell).match(/^\{ branch: ([\w-]+) \}$/);
  assert.ok(m, `AC-6: unreadable state cell: ${cell}`);
  return m[1];
}

for (const row of AC6) {
  test(`AC-6.${row.ex}: mainlineWaived ${row[WAIVED_COL]}, facts ${row['resto dos fatos']} → ${row['esperado: veredito']}, ${row[COND_COL]}`, () => {
    const waivedOn = waivedOf(row[WAIVED_COL]);
    const facts = { ...green(row['resto dos fatos']), ...waiverFacts(waivedOn) };
    const d = decide(facts);
    assert.equal(d.verdict, row['esperado: veredito'], JSON.stringify(d));
    const conds = (d.conditions ?? []).map(String);
    const esperado = String(row[COND_COL]);

    if (/^contém /.test(esperado)) {
      for (const s of spans(esperado)) assert.ok(conds.includes(s), `conditions contain \`${s}\`: ${JSON.stringify(conds)}`);
    } else if (/^nenhuma com /.test(esperado)) {
      const [frag] = spans(esperado);
      assert.deepEqual(conds.filter((c) => c.includes(frag)), [], `no condition with \`${frag}\``);
      // Control: the same facts with the field present do carry it — the
      // absence above is the row's difference.
      const other = AC6.find((r) => /^contém /.test(String(r[COND_COL])));
      const withIt = decide({ ...green(row['resto dos fatos']), ...waiverFacts(waivedOf(other[WAIVED_COL])) });
      assert.ok((withIt.conditions ?? []).some((c) => String(c).includes(frag)), `control: with mainlineWaived a condition has \`${frag}\`: ${JSON.stringify(withIt.conditions)}`);
    } else if (/^as duas condições listadas$/.test(esperado)) {
      // The waiver's condition (the one a row with the same state names) and
      // the condition the other facts give on their own.
      const twin = AC6.find((r) => r[WAIVED_COL] === row[WAIVED_COL] && /^contém /.test(String(r[COND_COL])));
      assert.ok(twin, 'AC-6: a row naming this waiver condition');
      const [waiverCond] = spans(twin[COND_COL]);
      const alone = (decide(green(row['resto dos fatos'])).conditions ?? []).map(String);
      assert.ok(alone.length > 0, 'fixture: the other facts give a condition on their own');
      assert.ok(conds.includes(waiverCond), `the waiver condition: ${JSON.stringify(conds)}`);
      for (const c of alone) assert.ok(conds.includes(c), `and the facts' own condition ${c}: ${JSON.stringify(conds)}`);
    } else {
      assert.fail(`AC-6: unknown conditions cell: ${esperado}`);
    }
  });
}

// ---------------------------------------------------------------------- R-2

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const ALNUM = 'abcdefghijklmnopqrstuvwxyz0123456789';
const sessionId = (r) => Array.from({ length: 4 }, () => Array.from({ length: 6 }, () => ALNUM[Math.floor(r() * ALNUM.length)]).join('')).join('-');

function render(root, session) {
  const out = join(mkdtempSync(join(tmpdir(), 'wt-page-out-')), 'resumo.html');
  temps.push(join(out, '..'));
  const r = spawnSync('node', [join(root, '.claude', 'hooks', 'summary-page.mjs'), '--out', out], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, CLAUDE_CODE_SESSION_ID: session, CLAUDE_SESSION_ID: '' },
  });
  assert.equal(r.status, 0, `summary-page: ${r.stderr}`);
  return readFileSync(out, 'utf8');
}

test('R-2: the page of an item waived on the mainline names the branch, never the session id', () => {
  const [waivedRow] = AC6.filter((r) => waivedOf(r[WAIVED_COL]) === 'development' && /^contém /.test(String(r[COND_COL])));
  const [condition] = spans(waivedRow[COND_COL]);
  for (const seed of [61, 62, 63]) {
    const r = rng(seed);
    const session = sessionId(r);
    const root = makeRepo({ 'a.txt': 'a\n' }, { branch: null });
    temps.push(root);
    mkdirSync(join(root, 'docs', 'templates'), { recursive: true });
    copyFileSync(join(REPO, 'docs', 'templates', 'artifact-pagina.html'), join(root, 'docs', 'templates', 'artifact-pagina.html'));

    // The real flow: the question, the user's approval through the hook in
    // this session, then the start that consumes it.
    const q = wfAs(root, ['mainline-question', 'meu-item'], session);
    assert.equal(q.status, 0, `seed ${seed}: mainline-question: ${q.stderr}`);
    const questions = [{ question: q.json.question, header: 'Linha principal', multiSelect: false, options: [{ label: q.json.approve }, { label: q.json.reject }] }];
    hook(root, 'answer-gate.mjs', {
      hook_event_name: 'PostToolUse',
      tool_name: 'AskUserQuestion',
      session_id: session,
      cwd: root,
      tool_input: { questions },
      tool_response: { questions, answers: { [q.json.question]: q.json.approve } },
    });
    const s = wfAs(root, ['start', 'meu-item', 'fix'], session);
    assert.equal(s.status, 0, `seed ${seed}: start with the waiver: ${s.stderr}`);
    assert.equal(stateOf(root).mainlineWaived?.branch, 'development', `seed ${seed}: the item is waived`);
    write(root, stateOf(root).artifacts.doc, featureDoc());

    const html = render(root, session);
    assert.ok(html.includes(condition), `seed ${seed}: the page names the branch condition`);
    for (const piece of [session, ...session.split('-')]) {
      assert.ok(!html.includes(piece), `seed ${seed}: the page must not carry the session id (${piece})`);
    }
  }
});
