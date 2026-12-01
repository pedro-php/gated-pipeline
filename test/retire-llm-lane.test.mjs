// Fix retire-lane-llm-speedup — the plan question as the only question of a /retire (AC-10), the
// answer hook that records it (AC-11), wf/stage-resume without a scope approval (AC-12) and the
// empty plan that jumps specs -> docs (AC-13). Each AC is a runner over the approved example rows
// (spec-rows/retire-lane-llm-speedup.json); setup the prose cannot give is keyed by the row's `ex`,
// and every expected value is read from the row's cells.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/retire-llm-lane.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { rmSync, existsSync, readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { makeRepo, wf, hook, write, read, walkTo, git } from './test-kit.mjs';
import { PLAN_PAGE, DEMO_SPEC, DEMO_SRC, DEMO_TITLE, retireDocPath } from './retire-lane-kit.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
const SLUG = 'retire-lane-llm-speedup';

const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});
const said = (r) => r.stdout + r.stderr;
const SPEC_FILE = '.claude/state/spec-approval.json';
const SCOPE_FILE = '.claude/state/scope-approval.json';
const EXTRA = 'server/src/demo/extra';
const COVER = 'DemoService soma três valores';
const HEX8 = '[0-9a-f]{8}';

// ---- cell parsing: `exit N`, `key` = `value`, and the remaining backtick fragments
const PAIR = /`([\w.]+)` = `([^`]+)`/g;
function cellParts(cell) {
  const text = String(cell).replaceAll('\\|', '|');
  const pairs = [...text.matchAll(PAIR)].map((m) => [m[1], m[2]]);
  const rest = text.replace(PAIR, '');
  const frags = [...rest.matchAll(/`([^`]+)`/g)].map((m) => m[1]);
  const exit = text.match(/exit (\d)/)?.[1];
  return { exit: exit === undefined ? null : Number(exit), pairs, frags };
}
const patternOf = (text) => new RegExp('^' + text.split('<8 hex>').map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join(HEX8) + '$');
const argsOf = (cell) => cellParts(cell).frags[0].match(/"[^"]*"|\S+/g).map((a) => a.replace(/^"|"$/g, ''));

// ---- the repo and the doc
const specOf = (title) => `describe('${title.split(' ')[0]}', () => {\n  it('${title.split(' ').slice(1).join(' ')}', () => {});\n});\n`;
function repoFiles({ withOutro = true, withExtra = true } = {}) {
  return {
    [DEMO_SPEC]: "describe('DemoService', () => {\n  it('soma dois valores', () => {});\n  it('soma três valores', () => {});\n});\n",
    [DEMO_SRC]: 'export const soma = (a: number, b: number) => a + b;\n',
    ...(withExtra ? { 'server/src/demo/extra.service.spec.ts': specOf('Extra faz'), 'server/src/demo/extra.service.ts': 'export const extra = 1;\n' } : {}),
    ...(withOutro ? { 'server/src/demo/outro.service.spec.ts': specOf('Outro faz'), 'server/src/demo/outro.service.ts': 'export const outro = 1;\n' } : {}),
    'server/package.json': '{}\n',
    '.claude/test-harness.json': '{}\n',
    'docs/knowledge/pipeline.md': '# pipeline\n',
  };
}
const canonical = ({ id = 'P-1', action = 'apagar', file = DEMO_SPEC, title = DEMO_TITLE } = {}) =>
  `- **${id}** — ${action} · \`${file}\` › \`${title}\` · duplicado · coberto por \`${DEMO_SPEC}\` › \`${COVER}\` · achado · risco: não`;
const docOf = ({ lines = [], link = PLAN_PAGE } = {}) =>
  [
    '---',
    'type: Retire',
    '---',
    '# Retire: limpa-demo',
    '',
    '## Escopo da aposentadoria',
    '',
    '**Premissas**',
    // a premise of the register needs a destination; the source is a file of the fixture repo
    `- sem mudança de comportamento — resolvido por \`${DEMO_SRC}:1\` → só testes saem`,
    '',
    '## Especificações',
    ...lines,
    '',
    '## Plano publicado',
    ...(link ? [`- ${link}`] : []),
    '',
  ].join('\n');

const retireCli = (root, args) => spawnSync('node', [join(root, '.claude/hooks/retire.mjs'), ...args], { cwd: root, encoding: 'utf8' });

// Reads a subject the way the lane does: the picker file holds only `impressão: <fingerprint>`.
function readSubject(root, subject) {
  const listed = retireCli(root, ['subjects']);
  assert.equal(listed.status, 0, `retire.mjs subjects: ${said(listed)}`);
  const entry = JSON.parse(listed.stdout).subjects.find((s) => s.subject === subject);
  assert.ok(entry, `subject ${subject} listed: ${listed.stdout}`);
  const dir = join(tmpdir(), `llm-lane-${process.pid}-${Math.random().toString(36).slice(2)}`);
  mkdirSync(dir, { recursive: true });
  temps.push(dir);
  const file = join(dir, 'picker.txt');
  writeFileSync(file, `impressão: ${entry.fingerprint}\n`);
  const r = retireCli(root, ['plan', subject, file]);
  assert.equal(r.status, 0, `retire.mjs plan ${subject}: ${said(r)}`);
}

// A retire started on the demo target, read subjects as asked, a doc with `lines` and the link.
function retireItem({ files = repoFiles(), unread = [], lines = [], link = PLAN_PAGE } = {}) {
  const root = makeRepo(files);
  temps.push(root);
  const s = wf(root, ['start', 'limpa-demo', 'retire', 'server/src/demo/**']);
  assert.equal(s.status, 0, `wf start: ${s.stderr}`);
  write(root, retireDocPath(), docOf({ lines: [], link }));
  const listed = retireCli(root, ['subjects']);
  assert.equal(listed.status, 0, `retire.mjs subjects: ${said(listed)}`);
  for (const { subject } of JSON.parse(listed.stdout).subjects) if (!unread.includes(subject)) readSubject(root, subject);
  write(root, retireDocPath(), docOf({ lines, link }));
  return root;
}

function answer(root, q, label, { sub = false } = {}) {
  hook(root, 'answer-gate.mjs', {
    hook_event_name: 'PostToolUse',
    tool_name: 'AskUserQuestion',
    session_id: 's-1',
    ...(sub ? { agent_type: 'implementer' } : {}),
    tool_input: { questions: [{ question: q.question, options: [{ label: q.approve }, { label: q.reject }] }] },
    tool_response: { answers: { [q.question]: label } },
  });
}
// plan-question and its approval, as the user gives it (the escape is used only for the missing interview).
function approvePlan(root) {
  let q = wf(root, ['plan-question']);
  if (q.status !== 0 && /entrevista/.test(q.stderr ?? '')) q = wf(root, ['plan-question', '--no-interview', 'fixture']);
  assert.equal(q.status, 0, `wf plan-question: ${said(q)}`);
  answer(root, q.json, q.json.approve);
  return q.json;
}
const dropInterview = (root) => rmSync(join(root, '.claude/state/interview.json'), { force: true });
const json = (root, rel) => {
  const t = read(root, rel);
  return t === null ? null : JSON.parse(t);
};

// ------------------------------------------------------------------ AC-10

for (const row of specRows('retire-lane-llm-speedup', 'AC-10')) {
  test(`${SLUG} AC-10.${row.ex}: ${row['estado e doc']} · ${row['comando']}`, () => {
    const ex = row.ex;
    let root;
    if (ex === 'i') {
      root = makeRepo({ ...repoFiles() });
      temps.push(root);
      walkTo(root, 'specs', 'feature');
    } else {
      const lines = ex === 'd' ? [] : [ex === 'e' ? canonical({ action: 'sumir' }) : ex === 'k' ? canonical({ file: 'server/src/outro/outro.spec.ts', title: 'Outro faz' }) : canonical()];
      root = retireItem({ unread: ex === 'c' ? [EXTRA] : [], lines, link: ex === 'b' ? null : PLAN_PAGE });
      if (ex === 'f' || ex === 'g') dropInterview(root);
      if (ex === 'h') {
        const state = json(root, '.claude/state/current.json');
        delete state.interview;
        write(root, '.claude/state/current.json', JSON.stringify(state));
      }
    }
    const r = wf(root, argsOf(row['comando']));
    const want = cellParts(row['esperado']);
    assert.equal(r.status, want.exit, said(r));
    if (want.exit === 0) for (const [k, v] of want.pairs) assert.match(String(r.json?.[k]), patternOf(v), `${k}: ${r.stdout}`);
    if (ex === 'j') {
      assert.ok(said(r).startsWith(want.frags[0]), said(r));
      assert.ok(!said(r).includes(want.frags[1]), said(r));
      return;
    }
    for (const f of want.frags) {
      if (f === 'question' && ex === 'g') continue;
      assert.ok(said(r).includes(f), `${f} in ${said(r)}`);
    }
    if (ex === 'g') assert.ok(String(r.json?.question).includes(want.frags[1]), said(r));
    if (ex === 'a') assert.equal(existsSync(join(root, SCOPE_FILE)), false);
  });
}

// ------------------------------------------------------------------ AC-11

for (const row of specRows('retire-lane-llm-speedup', 'AC-11')) {
  test(`${SLUG} AC-11.${row.ex}: ${row['pergunta']} · ${row['resposta']} · ${row['quem pergunta']}`, () => {
    const ex = row.ex;
    const root = retireItem({ lines: [canonical()] });
    if (ex === 'e' || ex === 'f') dropInterview(root);
    let q;
    if (ex === 'f') {
      q = wf(root, argsOf(row['pergunta']));
    } else if (ex === 'e') {
      const esc = wf(root, ['plan-question', '--no-interview', 'retomada']);
      assert.equal(esc.status, 0, said(esc));
      // the escape asked for is not the one the item has now: back to an item with no escape recorded
      q = { json: { ...esc.json, question: esc.json.question.replace(/ sem entrevista \([^)]*\)/, '') } };
      assert.notEqual(q.json.question, esc.json.question, 'the escape clause was in the question');
      rmSync(join(root, SPEC_FILE), { force: true });
      dropInterview(root);
    } else {
      q = wf(root, ['plan-question']);
    }
    assert.equal(q.status === 0 || ex === 'e', true, said(q));
    const asked = ex === 'b' ? { question: cellParts(row['pergunta']).frags[0], approve: 'Aprovar escopo', reject: 'Revisar escopo' } : q.json;
    const label = cellParts(row['resposta']).frags[0];
    answer(root, asked, label, { sub: /subagente/.test(row['quem pergunta']) });
    const spec = json(root, SPEC_FILE);
    if (/nenhum arquivo/.test(row['esperado'])) {
      assert.equal(spec, null, 'spec-approval.json not written');
      assert.equal(existsSync(join(root, SCOPE_FILE)), false, 'scope-approval.json not written');
    } else if (ex === 'a') {
      const [slugPair] = cellParts(row['esperado']).pairs;
      assert.ok(spec, 'spec-approval.json written');
      assert.equal(spec[slugPair[0]], slugPair[1]);
      assert.equal('scope' in spec, false, JSON.stringify(spec));
      assert.equal(existsSync(join(root, SCOPE_FILE)), false);
    } else {
      assert.ok(spec, 'spec-approval.json written');
    }
  });
}

// ------------------------------------------------------------------ AC-12

const NIGHT = () => {
  const dir = join(tmpdir(), `llm-night-${process.pid}-${Math.random().toString(36).slice(2)}`);
  mkdirSync(dir, { recursive: true });
  temps.push(dir);
  return { TZ: 'America/Sao_Paulo', NIGHT_RUN_NOW: '2026-11-03T18:00:00.000Z', NIGHT_QUEUE_DIR: dir };
};

for (const row of specRows('retire-lane-llm-speedup', 'AC-12')) {
  test(`${SLUG} AC-12.${row.ex}: ${row['situação']} · ${row['comando']}`, () => {
    const ex = row.ex;
    const root = retireItem({ lines: [canonical()] });
    const env = NIGHT();
    const approved = !['c', 'f', 'g'].includes(ex);
    if (approved) approvePlan(root);
    if (ex === 'b') write(root, retireDocPath(), read(root, retireDocPath()).replace(' · achado · ', ' · indicado · '));
    if (ex === 'd') {
      assert.equal(wf(root, ['stage', 'tests']).status, 0, 'fixture: in tests');
      write(root, retireDocPath(), read(root, retireDocPath()).replace('- sem mudança de comportamento', '- outra premissa'));
    }
    const r = wf(root, argsOf(row['comando']), env);
    const want = cellParts(row['esperado']);
    if (want.exit !== null) assert.equal(r.status, want.exit, said(r));
    if (ex === 'a') {
      const state = wf(root, ['get']).json;
      assert.equal(typeof state[want.frags[0].split('.')[0]]?.[want.frags[0].split('.')[1]], 'string', JSON.stringify(state));
      assert.equal(want.frags[1] in state, false, JSON.stringify(state));
      return;
    }
    if (ex === 'd') {
      assert.ok(!said(r).includes('o escopo mudou depois da aprovação'), said(r));
      return;
    }
    if (ex === 'e') {
      const f = join(env.NIGHT_QUEUE_DIR, 'queue.json');
      const entries = existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')).entries : [];
      const mine = entries.filter((e) => e.slug === 'limpa-demo');
      assert.equal(mine.length, 1, said(r));
      assert.equal(mine[0].status, want.frags[0]);
      return;
    }
    if (ex === 'g' || ex === 'h') {
      assert.equal(r.status, 0, said(r));
      assert.equal(r.json?.[want.pairs[0][0]], want.pairs[0][1], r.stdout);
      return;
    }
    for (const f of want.frags) assert.ok(said(r).includes(f), `${f} in ${said(r)}`);
  });
}

// ------------------------------------------------------------------ AC-13

function emptyPlanItem(ex) {
  if (ex === 'h') {
    const root = makeRepo(repoFiles());
    temps.push(root);
    walkTo(root, 'specs', 'feature');
    return root;
  }
  if (ex === 'i') {
    // The tree changed after `start` outside the item (E-1): the only test file leaves on
    // development and development is merged in, so the item's own diff still touches only docs/
    // (AC-13 checks retireProblems before the jump; AC-13.g pins a deletion by the item itself).
    const root = retireItem({ files: repoFiles({ withOutro: false, withExtra: false }), lines: [] });
    git(root, ['checkout', '-q', 'development']);
    git(root, ['rm', '-q', DEMO_SPEC]);
    git(root, ['commit', '-qm', 'drop demo spec']);
    git(root, ['checkout', '-q', 'feature/x']);
    git(root, ['merge', '-q', '--no-edit', 'development']);
    assert.equal(existsSync(join(root, DEMO_SPEC)), false, 'fixture: the target has no test file');
    return root;
  }
  const root = retireItem({ unread: ex === 'b' ? [EXTRA] : [], lines: ex === 'd' ? [canonical()] : [] });
  if (ex === 'd') approvePlan(root);
  if (ex === 'g') write(root, DEMO_SPEC, "describe('DemoService', () => {\n  it('soma três valores', () => {});\n});\n");
  return root;
}

for (const row of specRows('retire-lane-llm-speedup', 'AC-13')) {
  test(`${SLUG} AC-13.${row.ex}: ${row['situação']} · ${row['comando']}`, () => {
    const ex = row.ex;
    const root = emptyPlanItem(ex);
    const want = cellParts(row['esperado']);
    if (ex === 'e') {
      const jumped = wf(root, ['stage', 'docs']);
      assert.equal(jumped.status, 0, `fixture: the jump to docs: ${said(jumped)}`);
      const out = spawnSync('node', [join(root, '.claude/hooks/summary-facts.mjs')], { cwd: root, encoding: 'utf8', env: { ...process.env, CLAUDE_CODE_SESSION_ID: 's-1' } });
      assert.equal(out.status, 0, out.stderr);
      const facts = JSON.parse(out.stdout);
      const counts = [...String(row['esperado']).matchAll(/`retire\.(\w+)` = (\d+)/g)];
      assert.equal(counts.length, 2, 'the row names two counts');
      for (const [, k, v] of counts) assert.equal(String(facts.retire?.[k]), v, `${k}: ${out.stdout}`);
      assert.ok(!out.stdout.includes(want.frags.find((f) => /veredito/.test(f))), 'no missing-verdict reason');
      return;
    }
    if (ex === 'f') {
      const r = wf(root, ['resume']);
      assert.equal(r.status, 0, said(r));
      assert.equal(r.json?.[want.pairs[0][0]], want.pairs[0][1], r.stdout);
      return;
    }
    const r = wf(root, argsOf(row['comando']));
    assert.equal(r.status, want.exit, said(r));
    for (const f of want.frags) {
      if (f === 'docs') continue;
      assert.ok(said(r).includes(f), `${f} in ${said(r)}`);
    }
    if (want.exit === 0) assert.equal(wf(root, ['get']).json?.stage, 'docs');
  });
}
