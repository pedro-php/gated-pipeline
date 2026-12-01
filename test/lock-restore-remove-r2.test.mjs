// Fix a1-a2-follow-ups, gate round 2 — AC-3: a Remove bullet is honoured only
// when the approved spec SHOWS it, and the reader fails closed where it cannot
// tell what markdown and the browser make of a line:
// - a fence marker after leading whitespace (a list item's fence ends with the
//   item, a 4-space one is indented code or text — the next column-0 marker
//   then OPENS a fence) leaves no removal;
// - raw HTML that is not a comment (`<div hidden>`, `<script>`, `<style>`,
//   `<pre>`, `<textarea>`, `<?…`, `<!DOCTYPE`, `<![CDATA[`) leaves no removal;
// - a comment block (a line starting with `<!--`, up to its first `-->`) is raw
//   HTML: a backtick there opens no code span, and the rest of its last line
//   reaches the browser as written (a tag there, or a `<!--` closed only by a
//   `-->` of markdown text, leaves no removal);
// - a removal counts only if `wf.mjs stage tests` also read it when the
//   approval entered the state (`specApprovedRemovals`): deleting
//   unfingerprinted text after the approval never switches a removal on.
// Every "no removal" doc below renders (markdown-it 3.0.0, CommonMark preset,
// in jsdom) with the bullet as code, inside a comment, or inside a hidden or
// raw-text element; every control renders it as a visible list item.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/lock-restore-remove-r2.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { rmSync, unlinkSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { makeRepo, write, read, hook, wf } from './test-kit.mjs';
import { snapshotTree } from './gate-diff.mjs';
import { rowsFingerprint, visibleRegrasLines } from './spec-rows.mjs';
import { restoreLocked, specRemovals, removedBySpec } from './state.mjs';

const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

const A = 'lib/a.test.mjs';
const A_OLD = "test('a', () => {\n  assert.equal(1, 1);\n});\n";
const DOC = 'docs/fixes/2026-10-05-x.md';
const F = '```';
const bullet = `- **Remove** \`${A}\` — motivo`;

// A spec doc: `spec` at the end of `## Especificações`, `between` between it
// and `## Regras`.
function specDoc({ regras, spec = [], between = [] }) {
  return [
    '# Fix: x',
    '',
    '## Especificações',
    '- [ ] **AC-1** — soma · **Sem tabela:** fixture · **Falha:** a conta sai errada',
    '',
    ...spec,
    ...between,
    '## Regras',
    ...regras,
    '',
    '## Interface',
    '- _(nenhum)_',
    '',
  ].join('\n');
}

const paths = (doc) => specRemovals(doc).map((r) => r.path);

// Locks A, approves `docAtApproval` — its fingerprint, and the removals
// recorded with it (by default what `wf.mjs stage tests` records: the paths
// the doc shows; `null`: a state written before that record) — writes
// `docNow`, deletes A, and runs removedBySpec and restoreLocked. What was
// retired, and whether A came back.
function run(docAtApproval, { docNow = docAtApproval, recorded = paths(docAtApproval) } = {}) {
  const root = makeRepo({ [A]: A_OLD });
  temps.push(root);
  write(root, DOC, docNow);
  const state = {
    item: 'x',
    slug: 'x',
    type: 'fix',
    flow: 2,
    stage: 'implementation',
    session: 's-1',
    artifacts: { doc: DOC, tests: [] },
    testLock: { files: [A], snapshot: snapshotTree(root) },
    specApproved: { fingerprint: rowsFingerprint(docAtApproval), interface: '0'.repeat(64) },
    ...(recorded ? { specApprovedRemovals: recorded } : {}),
  };
  unlinkSync(join(root, A));
  const retired = [...removedBySpec(root, state).keys()];
  restoreLocked(root, state, 'Bash');
  const back = existsSync(join(root, A));
  if (back) assert.equal(read(root, A), A_OLD);
  return { retired, back };
}

const restored = { retired: [], back: true };
const retiredA = { retired: [A], back: false };

// ------------------------------------------------------ indented fence markers

test('AC-3.k: a fence opened in a list item and a column-0 marker after it — the bullet is code, no removal', () => {
  const doc = specDoc({ regras: ['- **R-1** — o formato de uma remoção:', '  ```md', '  - **Remove** `<path>` — <motivo>', F, bullet, F] });
  assert.deepEqual(paths(doc), []);
  assert.deepEqual(run(doc), restored);
  const item = specDoc({ regras: ['- R-1: exemplo de remoção', '  ' + F, '  algo', F, bullet, F] });
  assert.deepEqual(paths(item), []);
  assert.deepEqual(run(item), restored);
});

test('AC-3.k: a 4-space or tab-indented ``` and a column-0 marker after it — the bullet is code, no removal', () => {
  for (const regras of [
    ['Texto da regra', '    ' + F, F, bullet, F],
    ['', '    ' + F, F, bullet, F],
    ['\t' + F, F, bullet, F],
  ]) {
    const doc = specDoc({ regras });
    assert.deepEqual(paths(doc), [], JSON.stringify(regras));
    assert.deepEqual(run(doc), restored, JSON.stringify(regras));
  }
});

test('AC-3: a list-item fence in Especificações puts the ## Regras title in code — no removal', () => {
  const doc = [
    '# Fix: x',
    '',
    '## Especificações',
    '- [ ] **AC-1** — o formato · **Sem tabela:** x · **Falha:** y',
    '  ' + F + 'md',
    '  exemplo',
    F,
    '## Regras',
    bullet,
    F,
    '',
    '## Interface',
    '- x',
    '',
  ].join('\n');
  assert.deepEqual(paths(doc), []);
  assert.deepEqual(run(doc), restored);
});

test('AC-3: control — column-0 fences around a bullet still leave it shown', () => {
  const doc = specDoc({ regras: [F, 'x', F, bullet] });
  assert.deepEqual(paths(doc), [A]);
  assert.deepEqual(run(doc), retiredA);
});

// ------------------------------------------------------------------ raw HTML

test('AC-3: raw HTML blocks in Regras (hidden div, script, style, pre, textarea, PI, declaration, CDATA) — no removal', () => {
  for (const regras of [
    ['<div hidden>', '', bullet, '', '</div>'],
    ['<div>', F, '</div>', '', F, bullet, F],
    ['<script>', bullet, '</script>'],
    ['<style>', bullet, '</style>'],
    ['<pre>', bullet, '</pre>'],
    ['<textarea>', bullet, '</textarea>'],
    ['<?x', bullet, '?>'],
    ['<!DOCTYPE x', bullet, '>'],
    ['<![CDATA[', bullet, ']]>'],
  ]) {
    const doc = specDoc({ regras });
    assert.deepEqual(paths(doc), [], JSON.stringify(regras));
    assert.deepEqual(run(doc), restored, JSON.stringify(regras));
  }
});

test('AC-3: a raw HTML block in Especificações can hide ## Regras — no removal', () => {
  const doc = specDoc({ spec: ['<div hidden>', ''], regras: [bullet] });
  assert.deepEqual(paths(doc), []);
  assert.deepEqual(run(doc), restored);
});

test('AC-3: raw HTML the comment-blanked reading hides in a comment, but the raw reading shows — no removal', () => {
  // Markdown: fence, `<!--` as code, fence closed, `<div hidden>` HTML block;
  // the browser hides everything after it. Blanking `<!--`…`-->` hides the div.
  const doc = specDoc({ regras: [F, '<!--', F, '<div hidden>', '', F, '-->', F, bullet] });
  assert.deepEqual(paths(doc), []);
  assert.deepEqual(run(doc), restored);
});

test('AC-3: raw HTML the raw reading puts in a fence, but the comment-blanked reading shows — no removal', () => {
  // Markdown: comment block, `<div hidden>` HTML block (the next comment and
  // fence inside it), blank line, bullet — inside the hidden div.
  const doc = specDoc({ regras: ['<!--', F, '-->', '<div hidden>', '<!--', F, '-->', '', bullet] });
  assert.deepEqual(paths(doc), []);
  assert.deepEqual(run(doc), restored);
});

test('AC-3: control — an autolink line, a `<` in text and a tag inside the reason are no raw HTML block', () => {
  for (const regras of [['<https://exemplo.com>', '', bullet], ['< 3 é menor', '', bullet]]) {
    const doc = specDoc({ regras });
    assert.deepEqual(paths(doc), [A], JSON.stringify(regras));
    assert.deepEqual(run(doc), retiredA, JSON.stringify(regras));
  }
  assert.deepEqual(paths(specDoc({ regras: [`- **Remove** \`${A}\` — <img src=x> obsoleto`] })), [A]);
});

// ----------------------------------------------------- comment blocks are raw

test('AC-3: a `<!--` in backticks after a comment block on its line is a real <!-- — the bullet is hidden, no removal', () => {
  const doc = specDoc({ regras: ['<!-- a --> `<!--`', bullet, '<!-- b -->'] });
  assert.deepEqual(paths(doc), []);
  assert.deepEqual(run(doc), restored);
});

test('AC-3: the same on the last line of a comment block of several lines — no removal', () => {
  const doc = specDoc({ regras: ['<!-- a', 'b --> `<!--`', bullet, '<!-- c -->'] });
  assert.deepEqual(paths(doc), []);
  assert.deepEqual(run(doc), restored);
});

test('AC-3: control — a bare <!-- after a comment block on its line hides the bullet, up to a comment block line', () => {
  const doc = specDoc({ regras: ['<!-- a --> <!--', bullet, '<!-- b -->'] });
  assert.equal(visibleRegrasLines(doc)[1].trim(), '');
  assert.deepEqual(paths(doc), []);
  assert.deepEqual(run(doc), restored);
});

test('AC-3: control — a `<!--` in a code span of a markdown line is prose', () => {
  const doc = specDoc({ regras: ['- R-1: um `<!--` é texto', bullet, '<!-- b -->'] });
  assert.deepEqual(paths(doc), [A]);
});

test('AC-3: a <!-- after a comment block that only markdown text closes (printed as --&gt;) hides the rest — no removal', () => {
  const doc = specDoc({ regras: ['<!-- a --> <!--', 'x -->', bullet] });
  assert.deepEqual(paths(doc), []);
  assert.deepEqual(run(doc), restored);
});

test('AC-3: a raw tag after a comment block on its line — no removal', () => {
  const doc = specDoc({ regras: ['<!-- a --> <div hidden>', '', bullet] });
  assert.deepEqual(paths(doc), []);
  assert.deepEqual(run(doc), restored);
});

test('AC-3: a comment closed on a later line made of a bullet stays blanked to the line start (columns kept)', () => {
  // `- R-1 <!--` opens an inline comment that `x -->` closes; what follows it
  // on that line is paragraph text, never a list item.
  const doc = specDoc({ regras: ['- R-1 <!--', `x -->${bullet}`] });
  assert.deepEqual(paths(doc), []);
});

// ------------------------------------------- the decision at the approval

// `## Notas` with a fence between the two sections: the approved page shows
// `## Regras` and the bullet as code. Deleting it after the approval keeps the
// fingerprint and shows the bullet.
const withNotas = specDoc({ between: ['## Notas', F], regras: [bullet, F] });
const notasDeleted = specDoc({ regras: [bullet, F] });

test('AC-3: deleting unfingerprinted text after the approval never switches a removal on (recorded at the approval)', () => {
  assert.equal(rowsFingerprint(notasDeleted), rowsFingerprint(withNotas), 'the edit is outside the fingerprint');
  assert.deepEqual(paths(withNotas), [], 'at the approval the bullet is code');
  assert.deepEqual(run(withNotas, { recorded: [] }), restored, 'control: the doc as approved');
  assert.deepEqual(run(withNotas, { docNow: notasDeleted, recorded: [] }), restored);
});

test('AC-3: a removal recorded at the approval and still shown counts; one no longer shown does not', () => {
  const shown = specDoc({ regras: [bullet] });
  assert.deepEqual(run(shown, { recorded: [A] }), retiredA);
  // Shown at the approval, hidden now by text outside the fingerprint.
  const hiddenNow = specDoc({ between: ['## Notas', F], regras: [bullet] });
  assert.equal(rowsFingerprint(hiddenNow), rowsFingerprint(shown));
  assert.deepEqual(run(shown, { docNow: hiddenNow, recorded: [A] }), restored);
  // Recorded for another path only.
  assert.deepEqual(run(shown, { recorded: ['lib/b.test.mjs'] }), restored);
});

test('AC-3: a state written before the record (no specApprovedRemovals) — the doc alone decides, as it did then', () => {
  assert.deepEqual(run(specDoc({ regras: [bullet] }), { recorded: null }), retiredA);
});

test('AC-3: gate-diff weakened — the deletion of a removal not read at the approval stays unjustified', () => {
  const root = makeRepo({ [A]: A_OLD, 'lib/a.mjs': 'export const a = 1;\n' });
  temps.push(root);
  write(root, DOC, notasDeleted);
  const state = {
    item: 'x',
    slug: 'x',
    type: 'fix',
    flow: 2,
    stage: 'implementation',
    session: 's-1',
    created: '2026-10-05',
    artifacts: { doc: DOC, tests: [] },
    testLock: { files: [A], snapshot: snapshotTree(root) },
    specApproved: { fingerprint: rowsFingerprint(withNotas), interface: '0'.repeat(64) },
    specApprovedRemovals: [],
  };
  unlinkSync(join(root, A));
  state.stage = 'validation';
  state.gate = { round: 1, snapshots: [snapshotTree(root)] };
  write(root, '.claude/state/current.json', JSON.stringify(state, null, 2) + '\n');
  const r = spawnSync('node', [join(root, '.claude', 'hooks', 'gate-diff.mjs'), 'weakened'], { cwd: root, encoding: 'utf8' });
  const out = JSON.parse(r.stdout);
  assert.deepEqual(out.justified, []);
  assert.deepEqual(out.unjustified, [{ path: A, kind: 'file-deleted', line: null, text: '' }]);
  assert.equal(r.status, 1);
});

// ------------------------------------- wf records the decision with the approval

const LINK = 'https://claude.ai/public/artifacts/spec-123';

// A /fix doc that passes every specs→tests check, with `regras` as its
// `## Regras` and `between` between it and `## Especificações`.
function itemDoc({ regras, between = [] }) {
  return [
    '# Fix: x',
    '',
    '## Especificações',
    '**Critérios de aceitação**',
    '- [ ] **AC-1** — soma dois números · **Falha:** a conta sai errada',
    '',
    '  | ex | a | b | esperado |',
    '  |---|---|---|---|',
    '  | a | 1 | 2 | 3 |',
    '',
    '- [ ] **AC-2** — o botão diz Salvar · **Sem tabela:** texto de UI · **Falha:** o botão fica sem rótulo',
    '',
    ...between,
    '## Regras',
    ...regras,
    '',
    '## Interface',
    '- _(nenhum)_',
    '',
    '## Perguntas das amostras',
    '- _(nenhuma)_',
    '',
    '## Spec publicada',
    `- ${LINK}`,
    '',
  ].join('\n');
}

// Starts item x, writes `doc`, has the user approve it (the exact question,
// answered through the PostToolUse hook) and runs `wf stage tests`.
function approvedItem(doc) {
  const root = makeRepo({ [A]: A_OLD });
  temps.push(root);
  const s = wf(root, ['start', 'x', 'fix', 'auto']);
  assert.equal(s.status, 0, s.stderr);
  const rel = s.json.artifacts.doc;
  write(root, rel, doc);
  const q = wf(root, ['spec-question']);
  assert.equal(q.status, 0, q.stderr);
  const questions = [{ question: q.json.question, header: 'Aprovação', multiSelect: false, options: [{ label: q.json.approve, description: '' }] }];
  const answered = hook(root, 'answer-gate.mjs', {
    hook_event_name: 'PostToolUse',
    tool_name: 'AskUserQuestion',
    session_id: 's-1',
    tool_input: { questions },
    tool_response: { questions, answers: { [q.json.question]: q.json.approve } },
  });
  assert.equal(answered.status, 0, answered.stderr);
  const t = wf(root, ['stage', 'tests']);
  assert.equal(t.status, 0, t.stderr);
  return { root, rel, state: JSON.parse(read(root, '.claude/state/current.json')) };
}

test('AC-3: wf stage tests records the removals the approved spec shows', () => {
  const { state } = approvedItem(itemDoc({ regras: ['- R-1: x', bullet] }));
  assert.deepEqual(state.specApprovedRemovals, [A]);
});

test('AC-3: wf stage tests records no removal for a bullet the approved page shows as code — deleting the text later keeps it off', () => {
  const doc = itemDoc({ between: ['## Notas', F], regras: [bullet, F] });
  const { root, rel, state } = approvedItem(doc);
  assert.deepEqual(state.specApprovedRemovals, []);
  const after = itemDoc({ regras: [bullet, F] });
  assert.equal(rowsFingerprint(after), rowsFingerprint(doc), 'the edit is outside the fingerprint');
  assert.deepEqual(paths(after), [A], 'the doc alone now shows the bullet');
  write(root, rel, after);
  const locked = { ...state, testLock: { files: [A], snapshot: snapshotTree(root) } };
  unlinkSync(join(root, A));
  assert.deepEqual([...removedBySpec(root, locked).keys()], []);
  restoreLocked(root, locked, 'Bash');
  assert.equal(read(root, A), A_OLD);
});
