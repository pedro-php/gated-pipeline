// Shared kit of the specs-ask-many-questions suites (ST, HK, RG, ES). Not a test file.
// Fixtures live in os.tmpdir(); call cleanup() in an `after`.
//
//   SLUG, CHECKLISTS, SPEC_PAGE                constants
//   specsRepo({ type='feature', marked=true, docs=true }) -> Promise<{ root, doc, state }>
//       git repo (hooks copied, docs/ OKF bundle, branch feature/x), `wf start x <type>` run
//       (asserted), item doc replaced by specDoc(); `marked` puts `interview: 1` into the item
//       state, false removes the marker `wf start` wrote (an item started before the interview).
//   currentState(root) / putState(root, patch)  read / shallow-merge the item state
//   specDoc({ type='feature', premises=[], extra='', specPage=SPEC_PAGE }) -> string
//       valid published spec (OKF frontmatter). feature/fix: Especificações with one AC
//       `**Sem tabela:**`, `**Premissas e questões em aberto**` then each `premises` line,
//       Regras, Interface, Perguntas das amostras, Spec publicada. retire: Escopo da
//       aposentadoria with `**Premissas**` + lines. `premises` = raw register lines,
//       e.g. '- Premissa de X — perguntado Q-1'.
//   writeSpecDoc(root, docRel, opts)           write specDoc(opts) to the item doc path
//   seedQuestions(root, questions, { slug, startToken }={}) -> object written
//       questions: [{ id?, question?, answer?, at? }] (id defaults Q-<i+1>); slug/startToken
//       default to the item's current ones
//   seedInterview(root, runs, { slug, startToken }={}) -> object written
//       runs: [{ checklist, novas, specWritten=false, at? }]
//   run(checklist, novas, specWritten=false)   one run object
//   readQuestions(root) / readInterview(root)  parsed file or null when absent
//   dryPass(root, over) seeds 3 runs (the 3 CHECKLISTS) novas 0, specWritten false
//   runWf(root, args, env) -> { json, status, stderr, stdout }
//   runHook(root, name, payload) -> { decision, reason, status, stdout, stderr }
//   cleanup() remove every fixture dir created
import { rmSync, readFileSync, existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { makeRepo, commitAll, wf, hook, write, SPEC_PAGE } from './test-kit.mjs';
import { writeBundle2 } from './okf-pipeline2-kit.test.mjs';

export const SLUG = 'specs-ask-many-questions';
export const CHECKLISTS = ['interview-scope', 'interview-edges', 'interview-tenancy'];
export { SPEC_PAGE };

const roots = [];
export function cleanup() {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
}

const STATE = '.claude/state/current.json';
export const currentState = (root) => JSON.parse(readFileSync(join(root, STATE), 'utf8'));
export function putState(root, patch) {
  const next = { ...currentState(root), ...patch };
  writeFileSync(join(root, STATE), JSON.stringify(next, null, 2) + '\n');
  return next;
}

const frontmatter = (type) =>
  ['---', `type: ${type}`, 'title: "Item x"', 'description: "Spec de fixture do item x."', 'timestamp: 2026-11-11T10:00:00Z', '---'].join('\n') + '\n';

export function specDoc({ type = 'feature', premises = [], extra = '', specPage = SPEC_PAGE } = {}) {
  if (type === 'retire') {
    return [
      frontmatter('Retire'),
      '# Retire: x',
      '',
      '- **Slug:** x',
      '',
      '## Escopo da aposentadoria',
      'Alvo: `server/src/x.spec.ts`',
      '',
      '- **L-1** — server · 1 min · `x`',
      '',
      '**Premissas**',
      ...premises,
      '',
      '## Escopo publicado',
      `- ${specPage}`,
      '',
      '## Especificações',
      '- **P-1** — apagar · `server/src/x.spec.ts` › `x` · indicado · risco: não — fixture',
      '',
      '## Regras',
      '- **R-1** — só testes mudam.',
      '',
      extra,
    ].join('\n');
  }
  const folder = type === 'fix' ? 'Fix' : 'Feature';
  return [
    frontmatter(folder),
    `# ${folder}: x`,
    '',
    '## Especificações',
    '- [ ] **AC-1** — faz X · **Sem tabela:** fixture sem exemplos · **Falha:** X não acontece',
    '',
    '**Premissas e questões em aberto**',
    ...premises,
    '',
    '## Regras',
    '- **R-1** — fixture.',
    '',
    '## Interface',
    '- _(nenhum)_',
    '',
    '## Perguntas das amostras',
    '- _(nenhuma)_',
    '',
    ...(specPage ? ['## Spec publicada', `- ${specPage}`, ''] : []),
    extra,
  ].join('\n');
}

export function writeSpecDoc(root, docRel, opts = {}) {
  write(root, docRel, specDoc(opts));
}

export async function specsRepo({ type = 'feature', marked = true, docs = true } = {}) {
  const root = makeRepo({});
  roots.push(root);
  if (docs) {
    await writeBundle2(join(root, 'docs'), {});
    commitAll(root, 'docs bundle');
  }
  const started = wf(root, ['start', 'x', type]);
  assert.equal(started.status, 0, `wf start x ${type}: ${started.stderr}`);
  const doc = started.json?.artifacts?.doc ?? currentState(root).artifacts.doc;
  assert.ok(doc, 'wf start names the item doc');
  writeSpecDoc(root, doc, { type });
  if (marked) putState(root, { interview: 1 });
  else {
    // `wf start` marks every new feature/fix/retire (AC-1); an unmarked item is one started earlier.
    const s = currentState(root);
    delete s.interview;
    writeFileSync(join(root, STATE), JSON.stringify(s, null, 2) + '\n');
  }
  return { root, doc, state: currentState(root) };
}

const stamp = (root, over) => {
  const s = currentState(root);
  return { slug: over.slug ?? s.slug, startToken: over.startToken ?? s.startToken };
};
const stateFile = (root, name, body) => {
  write(root, `.claude/state/${name}`, JSON.stringify(body, null, 2) + '\n');
  return body;
};
const AT = '2026-11-11T10:00:00Z';

export function seedQuestions(root, questions, over = {}) {
  return stateFile(root, 'questions.json', {
    ...stamp(root, over),
    questions: questions.map((q, i) => ({ id: `Q-${i + 1}`, question: `Pergunta ${i + 1}?`, answer: 'Resposta', at: AT, ...q })),
  });
}
export const run = (checklist, novas, specWrittenFlag = false) => ({ checklist, novas, specWritten: specWrittenFlag, at: AT });
export function seedInterview(root, runs, over = {}) {
  return stateFile(root, 'interview.json', { ...stamp(root, over), runs: runs.map((r) => ({ at: AT, specWritten: false, ...r })) });
}
const readJson = (root, name) => {
  const p = join(root, '.claude', 'state', name);
  return existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : null;
};
export const readQuestions = (root) => readJson(root, 'questions.json');
export const readInterview = (root) => readJson(root, 'interview.json');
export const dryPass = (root, over = {}) => seedInterview(root, CHECKLISTS.map((c) => run(c, 0)), over);

export const runWf = (root, args, env = {}) => wf(root, args, env);
export const runHook = (root, name, payload) => hook(root, name, payload);
