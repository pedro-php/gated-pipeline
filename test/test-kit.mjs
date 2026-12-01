// Shared helpers for the hook tests (feature pipeline-pl-1-33). Not a test
// file itself: `node --test` only picks up `*.test.mjs`.
//
// makeRepo() builds a throwaway git repo that is its own pipeline root: every
// non-test hook module is copied into .claude/hooks, `development` holds the
// base commit and the work happens on a feature branch — the same shape the
// real worktrees have, so diff-based checks (tier, lane, lock) see real git.
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, copyFileSync, readdirSync, writeFileSync, readFileSync, existsSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve, relative, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { specIdsOf } from './lots.mjs';

export const HOOKS = dirname(fileURLToPath(import.meta.url));

export function git(root, args) {
  const r = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

export function write(root, rel, content) {
  const abs = join(root, rel);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, content);
  return abs;
}

export function read(root, rel) {
  const abs = join(root, rel);
  return existsSync(abs) ? readFileSync(abs, 'utf8') : null;
}

// files: { 'rel/path': 'content' } committed on `development` before branching.
export function makeRepo(files = {}, { branch = 'feature/x' } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'wt-pl-'));
  mkdirSync(join(root, '.claude', 'hooks'), { recursive: true });
  for (const f of readdirSync(HOOKS)) {
    if (f.endsWith('.mjs') && !f.endsWith('.test.mjs')) {
      copyFileSync(join(HOOKS, f), join(root, '.claude', 'hooks', f));
    }
  }
  write(root, '.gitignore', '.claude/state/\nnode_modules/\n');
  for (const [rel, content] of Object.entries(files)) write(root, rel, content);
  git(root, ['init', '-q', '-b', 'development']);
  git(root, ['config', 'user.email', 't@t']);
  git(root, ['config', 'user.name', 't']);
  git(root, ['add', '-A']);
  git(root, ['commit', '-qm', 'base']);
  if (branch) git(root, ['checkout', '-qb', branch]);
  return root;
}

export function commitAll(root, msg = 'wip') {
  git(root, ['add', '-A']);
  git(root, ['commit', '-qm', msg, '--allow-empty']);
}

// specs-ask-many-questions: `wf start` now marks a feature/fix/retire (`interview: 1`) and the
// spec/scope question is refused until the interview is recorded. A fixture of an older suite has
// no interview, so after `start` it gets the dry pass a hook would have recorded (three runs,
// `novas` 0). The suites of the interview itself (`interview*.test.mjs`) start from the real
// state: they seed what they need.
const OWN_INTERVIEW_SUITE = /(^|[\\/])interview[^\\/]*\.test\.mjs$/.test(process.argv[1] ?? '');
export function seedDryInterview(root) {
  if (OWN_INTERVIEW_SUITE) return;
  const dir = join(root, '.claude', 'state');
  let state;
  try {
    state = JSON.parse(readFileSync(join(dir, 'current.json'), 'utf8'));
  } catch {
    return;
  }
  if (state.interview !== 1) return;
  const at = new Date().toISOString();
  const runs = ['interview-scope', 'interview-edges', 'interview-tenancy'].map((checklist) => ({ checklist, novas: 0, specWritten: false, at }));
  writeFileSync(join(dir, 'interview.json'), JSON.stringify({ slug: state.slug, startToken: state.startToken ?? null, runs }, null, 2) + '\n');
}

export function wf(root, args, env = {}) {
  const out = runWf(root, args, env);
  if (args[0] === 'start' && out.status === 0) seedDryInterview(root);
  return out;
}

function runWf(root, args, env = {}) {
  const r = spawnSync('node', [join(root, '.claude', 'hooks', 'wf.mjs'), ...args], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, CLAUDE_CODE_SESSION_ID: 's-1', CLAUDE_CODE_CHILD_SESSION: '', ...env },
  });
  let json = null;
  try {
    json = JSON.parse(r.stdout);
  } catch {
    /* failures print to stderr */
  }
  return { json, status: r.status, stderr: r.stderr, stdout: r.stdout };
}

// Run a hook script that lives in the repo's .claude/hooks with a JSON payload.
export function hook(root, name, payload) {
  const r = spawnSync('node', [join(root, '.claude', 'hooks', name)], {
    cwd: payload.cwd || root,
    input: JSON.stringify({ cwd: root, ...payload }),
    encoding: 'utf8',
  });
  let decision = 'allow';
  let reason = '';
  if (r.stdout && r.stdout.trim()) {
    try {
      const out = JSON.parse(r.stdout);
      decision = out.hookSpecificOutput?.permissionDecision || 'allow';
      reason = out.hookSpecificOutput?.permissionDecisionReason || '';
    } catch {
      /* non-JSON stdout is additional context, not a decision */
    }
  }
  return { decision, reason, status: r.status, stdout: r.stdout, stderr: r.stderr };
}

// A feature doc that passes every specs→tests check; pieces overridable.
// pipeline-exemplos-autonomia: the default AC carries `**Sem tabela:**` (an AC
// needs an example table or that marker) and the doc links its published spec
// page — `specPage: null` drops the section.
export const SPEC_PAGE = 'https://claude.ai/public/artifacts/fixture-spec';
export function featureDoc({
  acs = ['- [ ] **AC-1** — faz X · **Sem tabela:** fixture sem exemplos · **Falha:** X não acontece'],
  iface = '- _(nenhum)_',
  perguntas = '- _(nenhuma)_',
  extra = '',
  specPage = SPEC_PAGE,
} = {}) {
  return [
    '# Feature: x',
    '',
    '## Especificações',
    '**Critérios de aceitação**',
    ...acs,
    '',
    '## Interface',
    iface,
    '',
    '## Perguntas das amostras',
    perguntas,
    '',
    ...(specPage ? ['## Spec publicada', `- ${specPage}`, ''] : []),
    extra,
  ].join('\n');
}

// pipeline-exemplos-autonomia: the spec is approved by the user answering the
// question `wf.mjs spec-question` builds; the PostToolUse hook `answer-gate.mjs`
// records the answer. Fixtures approve the same way — the question wf prints,
// answered with its `approve` label through the hook. Returns the
// `spec-question` result so a caller can assert on it; `approved` is false
// when wf printed no question (then nothing was sent to the hook).
export function approveSpec(root, wfRun = (args) => wf(root, args), session = 's-1') {
  let q = wfRun(['spec-question']);
  // specs-ask-many-questions: a suite with its own runner starts a marked item with no interview.
  if ((q.status ?? q.code) !== 0 && /entrevista/.test(q.stderr ?? '')) q = wfRun(['spec-question', '--no-interview', 'fixture']);
  // Suites bring their own wf runner: some return the parsed `json`, some only stdout.
  let out = q.json ?? null;
  if (!out) {
    try {
      out = JSON.parse(q.stdout);
    } catch {
      /* a refusal prints to stderr */
    }
  }
  const approved = (q.status ?? q.code) === 0 && typeof out?.question === 'string';
  if (approved) {
    hook(root, 'answer-gate.mjs', {
      hook_event_name: 'PostToolUse',
      tool_name: 'AskUserQuestion',
      session_id: session,
      tool_input: { questions: [{ question: out.question, options: [{ label: out.approve }, { label: out.reject }] }] },
      tool_response: { answers: { [out.question]: out.approve } },
    });
  }
  return { ...q, json: out, approved };
}

// Start item `x` (no mode: the modes are gone) and walk it, with the default
// fixture doc, to `stage` — 'specs' | 'tests' | 'implementation' |
// 'validation'. A step that fails is an assertion failure naming the step.
// Returns the item doc path, relative to root.
export function walkTo(root, stage, type = 'fix', env = {}) {
  const run = (args) => wf(root, args, env);
  const order = ['specs', 'tests', 'implementation', 'validation'];
  assert.ok(order.includes(stage), `walkTo: unknown stage ${stage}`);
  const started = run(type === 'hotfix' ? ['start', 'x', 'hotfix', 'small'] : ['start', 'x', type]);
  assert.equal(started.status, 0, `wf start x ${type}: ${started.stderr}`);
  const doc = started.json?.artifacts?.doc;
  assert.ok(doc, 'wf start names the item doc');
  write(root, doc, featureDoc());
  const step = (args) => {
    const r = run(args);
    assert.equal(r.status, 0, `wf ${args.join(' ')}: ${r.stderr}`);
  };
  if (order.indexOf(stage) >= 1 && type !== 'hotfix') {
    approveSpec(root, run);
    step(['stage', 'tests']);
  }
  if (order.indexOf(stage) >= 2) {
    if (type !== 'hotfix') recordLots(run, 'test-writer', featureDoc());
    step(['stage', 'implementation', '--no-red-check', 'fixture without tests']);
    // An item left in implementation is ready to move on: suites that walk
    // here then run `stage validation` themselves need the implementer's plan.
    if (type !== 'hotfix') recordLots(run, 'implementer', featureDoc());
  }
  if (order.indexOf(stage) >= 3) {
    step(type === 'hotfix' ? ['stage', 'validation'] : preValidation(run));
  }
  return doc;
}

// For older suites whose fixtures walk an item to `validation` just to reach
// the gate: write a spec that passes the specs→tests checks, approve it the way
// the user does (approveSpec), then advance with the red check waived (those
// fixtures have no tests to run).
// `wfRun(args)` is the suite's own wf runner; a stuck stage fails as an
// assertion, so it can never masquerade as the behaviour under test.
// gate-convergencia-v2 AC-3/AC-13: feature/fix enter validation only after the
// preflight judge is recorded and `round premutate` measured the tree.
export function walkToValidation(root, wfRun, docRel, type = 'fix') {
  write(root, docRel, featureDoc());
  if (type !== 'hotfix') approveSpec(root, wfRun);
  const steps = [
    ['stage', 'tests'],
    ['stage', 'implementation', '--no-red-check', 'fixture without tests'],
  ];
  for (const args of steps) {
    if (type === 'hotfix' && args[1] === 'tests') continue;
    if (type !== 'hotfix' && args[1] === 'implementation') recordLots(wfRun, 'test-writer', featureDoc());
    const r = wfRun(args);
    assert.equal(r.status ?? r.code, 0, `wf ${args.join(' ')}: ${r.stderr}`);
  }
  if (type !== 'hotfix') recordLots(wfRun, 'implementer', featureDoc());
  const validation = type === 'hotfix' ? ['stage', 'validation'] : preValidation(wfRun);
  const r = wfRun(validation);
  assert.equal(r.status ?? r.code, 0, `wf ${validation.join(' ')}: ${r.stderr}`);
}

// agent-split-token-cut AC-7: `stage implementation` needs the test-writer's
// run-split plan and `stage validation` the implementer's. A fixture records a
// one-run plan owning every AC and R-n of `docText` (the item doc it wrote),
// through the real `wf.mjs lots <role> <plan.json>`; the plan file lives in a
// temp dir outside the repo. A refusal is an assertion failure naming it.
export function recordLots(wfRun, role, docText) {
  const { acs, rules } = specIdsOf(docText);
  const file = join(mkdtempSync(join(tmpdir(), 'lots-')), `${role}.json`);
  writeFileSync(file, JSON.stringify([{ id: 'all', acs, rules, packages: ['raiz'], mode: 'parallel' }]));
  const r = wfRun(['lots', role, file]);
  assert.equal(r.status ?? r.code, 0, `wf lots ${role}: ${r.stderr}`);
}

// gate-convergencia-v2: what a fixture runs in `implementation` before
// `stage validation` — record the preflight judge and measure the tree with
// `round premutate`. Returns the `stage validation` args: a premutate with
// survivors (exit 1) needs `--survivors "<motivo>"` to open.
export const FIXTURE_WAIVER = 'fixture: survivors accepted';
export function preValidation(wfRun) {
  const m = wfRun(['model', 'preflight', 'fixture-model']);
  assert.equal(m.status ?? m.code, 0, `wf model preflight: ${m.stderr}`);
  const st = premutate(wfRun);
  return st === 1 ? ['stage', 'validation', '--survivors', FIXTURE_WAIVER] : ['stage', 'validation'];
}

// `wf round premutate`, checked: it must exit 0 or 1 and print the
// gate-mutate `--pending` JSON (an unknown subcommand also exits 1).
function premutate(wfRun) {
  const pre = wfRun(['round', 'premutate']);
  const st = pre.status ?? pre.code;
  let out = null;
  try {
    out = JSON.parse(pre.stdout);
  } catch {
    /* asserted below */
  }
  assert.ok((st === 0 || st === 1) && out?.pending === true, `wf round premutate exited ${st}: ${pre.stderr}${pre.stdout}`);
  return st;
}

// gate-convergencia-v2 AC-4: every round opens on a premutate of the current
// tree; survivors (exit 1) are waived with `--survivors`. Returns the
// `round start` result unchecked: callers assert on it.
export function openRound(wfRun, reason = FIXTURE_WAIVER) {
  const st = premutate(wfRun);
  return wfRun(st === 1 ? ['round', 'start', '--survivors', reason] : ['round', 'start']);
}

// A stand-in for the Stryker binary (same shape as the one in
// gate-mutate.test.mjs): logs how it was called, writes the report
// FAKE_REPORTS holds for its package, exits with FAKE_EXIT.
export const FAKE_STRYKER = [
  "import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';",
  'if (process.env.FAKE_LOG) {',
  '  const call = { cwd: process.cwd(), args: process.argv.slice(2), tests: process.env.GATE_MUTATE_TESTS };',
  "  appendFileSync(process.env.FAKE_LOG, JSON.stringify(call) + '\\n');",
  '}',
  "const reports = JSON.parse(process.env.FAKE_REPORTS || '{}');",
  "const pkg = process.cwd().split('/').pop();",
  'if (reports[pkg]) {',
  "  mkdirSync('reports/mutation', { recursive: true });",
  "  writeFileSync('reports/mutation/mutation.json', JSON.stringify(reports[pkg]));",
  '}',
  'process.exit(Number(process.env.FAKE_EXIT || 0));',
  '',
].join('\n');
export const STRYKER_IGNORES = '.claude/state/\nnode_modules/\nreports/\n.stryker-tmp/\nfake-stryker.mjs\nfake.log\n';

// makeRepo() plus the fake Stryker on disk — gitignored, like Stryker's own
// leftovers, so none of it ever enters a photograph.
export function mutationRepo(files = {}, opts = {}) {
  return makeRepo({ '.gitignore': STRYKER_IGNORES, 'fake-stryker.mjs': FAKE_STRYKER, ...files }, opts);
}

export function strykerEnv(root, extra = {}) {
  return { GATE_STRYKER_CMD: join(root, 'fake-stryker.mjs'), FAKE_LOG: join(root, 'fake.log'), ...extra };
}

export function strykerCalls(root) {
  const abs = join(root, 'fake.log');
  if (!existsSync(abs)) return [];
  return readFileSync(abs, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l));
}

// One mutant of a Stryker mutation.json report.
export function mutantAt(line, status, mutatorName = 'ConditionalExpression', replacement = 'true') {
  return {
    id: `${line}-${status}-${mutatorName}`,
    mutatorName,
    replacement,
    status,
    location: { start: { line, column: 1 }, end: { line, column: 5 } },
  };
}

// Every non-test hook module, for suites that build their own temp trees.
export const HOOK_MODULES = readdirSync(HOOKS).filter((f) => f.endsWith('.mjs') && !f.endsWith('.test.mjs'));

// pipeline-exemplos-autonomia AC-50: the state of an item started before the
// new flow — a fixed JSON (fixtures/legacy-state.json: `mode`, `specMutants`,
// `specPageWaived`, no `flow`), as `wf` wrote it then. Only `touched` is
// refreshed, so the item is live; `over` replaces top-level fields. The item
// doc it names is written too, unless `doc` is null.
export const LEGACY_STATE = Object.freeze(JSON.parse(readFileSync(join(HOOKS, 'fixtures', 'legacy-state.json'), 'utf8')));
export function writeLegacyState(root, over = {}, doc = featureDoc({ specPage: null })) {
  const state = { ...structuredClone(LEGACY_STATE), touched: new Date().toISOString(), ...over };
  write(root, join('.claude', 'state', 'current.json'), JSON.stringify(state, null, 2) + '\n');
  if (doc !== null) write(root, state.artifacts.doc, doc);
  return state;
}

// The tokens of an ES module that can carry an import: words, punctuators and
// string literals (with their value; a template with no `${}` counts as one).
// One left-to-right pass skips comments, the text of strings, templates and
// regex literals, so nothing inside them reads as code.
const REGEX_AFTER_WORD = new Set(['return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void', 'throw', 'case', 'do', 'else', 'yield', 'await']);
const REGEX_AFTER_PAREN = new Set(['if', 'while', 'for', 'with']);
const BLOCK_AFTER = new Set([';', '{', '}', ')', '=>']);
const ESCAPES = { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f', v: '\v', 0: '\0' };
const LS = String.fromCharCode(0x2028);
const PS = String.fromCharCode(0x2029);
const unescapeJs = (raw) =>
  raw.replace(/\\(?:u\{([0-9a-fA-F]+)\}|u([0-9a-fA-F]{4})|x([0-9a-fA-F]{2})|(\r\n|[\s\S]))/g, (_, cp, u4, x2, ch) => {
    const hex = cp ?? u4 ?? x2;
    if (hex) return String.fromCodePoint(parseInt(hex, 16));
    return /^[\r\n]/.test(ch) || ch === LS || ch === PS ? '' : (ESCAPES[ch] ?? ch);
  });
function moduleTokens(src) {
  const toks = [];
  const braces = []; // per open `{`: 'tpl' (a `${`), 'block' or 'expr'
  const parens = []; // per open `(`: the token before it
  const n = src.length;
  let i = 0;
  if (src.startsWith('#!')) i = src.includes('\n') ? src.indexOf('\n') : n;
  let regexOk = true; // a `/` here starts a regex literal, not a division
  const last = () => toks[toks.length - 1];
  const push = (t, v, re) => {
    toks.push({ t, v });
    regexOk = re;
  };
  // From just after a backtick or the `}` of a `${`: to the closing backtick
  // (the template ends) or the next `${` (code resumes inside it).
  const template = (start) => {
    while (i < n) {
      if (src[i] === '\\') i += 2;
      else if (src[i] === '`') return src.slice(start, i++);
      else if (src[i] === '$' && src[i + 1] === '{') {
        i += 2;
        braces.push('tpl');
        return null;
      } else i++;
    }
    return src.slice(start);
  };
  while (i < n) {
    const c = src[i];
    if (/\s/.test(c)) i++;
    else if (c === '/' && src[i + 1] === '/') {
      const e = src.indexOf('\n', i);
      i = e === -1 ? n : e;
    } else if (c === '/' && src[i + 1] === '*') {
      const e = src.indexOf('*/', i + 2);
      i = e === -1 ? n : e + 2;
    } else if (c === "'" || c === '"') {
      let j = i + 1;
      while (j < n && src[j] !== c && src[j] !== '\n') j += src[j] === '\\' ? (src[j + 1] === '\r' && src[j + 2] === '\n' ? 3 : 2) : 1;
      push('str', unescapeJs(src.slice(i + 1, Math.min(j, n))), false);
      i = j + 1;
    } else if (c === '`') {
      i++;
      const raw = template(i);
      if (raw === null) push('tpl', null, true);
      else push('str', unescapeJs(raw), false);
    } else if (/[A-Za-z_$#]/.test(c) || c.charCodeAt(0) > 127) {
      let j = i + 1;
      while (j < n && (/[\w$]/.test(src[j]) || (src.charCodeAt(j) > 127 && !/\s/.test(src[j])))) j++;
      const w = src.slice(i, j);
      push('word', w, REGEX_AFTER_WORD.has(w) && !(last()?.t === 'punct' && last().v === '.'));
      i = j;
    } else if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(src[i + 1] ?? ''))) {
      let j = i + 1;
      while (j < n && /[\w.]/.test(src[j])) j++;
      push('num', src.slice(i, j), false);
      i = j;
    } else if (c === '/' && regexOk) {
      let j = i + 1;
      let inClass = false;
      while (j < n && src[j] !== '\n' && (inClass || src[j] !== '/')) {
        if (src[j] === '\\') j++;
        else if (src[j] === '[') inClass = true;
        else if (src[j] === ']') inClass = false;
        j++;
      }
      if (j < n && src[j] === '/') {
        j++;
        while (j < n && /[\w$]/.test(src[j])) j++;
        push('re', null, false);
        i = j;
      } else {
        push('punct', '/', true);
        i++;
      }
    } else if (c === '(') {
      parens.push(last());
      push('punct', '(', true);
      i++;
    } else if (c === ')') {
      const head = parens.pop();
      push('punct', ')', head?.t === 'word' && REGEX_AFTER_PAREN.has(head.v));
      i++;
    } else if (c === '{') {
      const prev = last();
      const block = !prev || (prev.t === 'punct' ? BLOCK_AFTER.has(prev.v) : !(prev.t === 'word' && REGEX_AFTER_WORD.has(prev.v) && prev.v !== 'else' && prev.v !== 'do'));
      braces.push(block ? 'block' : 'expr');
      push('punct', '{', true);
      i++;
    } else if (c === '}') {
      const kind = braces.pop();
      i++;
      if (kind === 'tpl') push('tpl', null, template(i) === null);
      else push('punct', '}', kind !== 'expr');
    } else {
      const two = src.slice(i, i + 2);
      if (src.startsWith('...', i)) {
        push('punct', '...', true);
        i += 3;
      } else if (two === '=>' || (two === '?.' && !/[0-9]/.test(src[i + 2] ?? ''))) {
        push('punct', two, two === '=>');
        i += 2;
      } else if (two === '++' || two === '--') {
        push('punct', two, false);
        i += 2;
      } else {
        push('punct', c, c !== ']' && c !== '.');
        i++;
      }
    }
  }
  return toks;
}

// The specifiers, in source order, of `import … from '…'`, `import '…'`,
// `export … from '…'` and `import('…')` with literal text.
function importSpecifiers(src) {
  const toks = moduleTokens(src);
  const at = (k) => toks[k] ?? { t: 'end', v: null };
  const isPunct = (k, ...vs) => at(k).t === 'punct' && vs.includes(at(k).v);
  // From the token after `import`/`export`: the clause up to `from '…'`.
  const fromClause = (k) => {
    let depth = 0;
    for (let j = k; j < toks.length; j++) {
      const x = toks[j];
      if (isPunct(j, '{')) depth++;
      else if (isPunct(j, '}')) {
        if (--depth < 0) return null;
      } else if (depth === 0 && x.t === 'word' && x.v === 'from' && at(j + 1).t === 'str') return at(j + 1).v;
      else if (!(x.t === 'word' || isPunct(j, ',', '*') || (x.t === 'str' && depth > 0))) return null;
    }
    return null;
  };
  const out = [];
  for (let k = 0; k < toks.length; k++) {
    const { t, v } = toks[k];
    if (t !== 'word' || (v !== 'import' && v !== 'export') || isPunct(k - 1, '.', '?.')) continue;
    let spec = null;
    if (v === 'import' && at(k + 1).t === 'str') spec = at(k + 1).v;
    else if (v === 'import' && isPunct(k + 1, '(')) {
      if (at(k + 2).t === 'str' && isPunct(k + 3, ')', ',')) spec = at(k + 2).v;
    } else if (v === 'import' ? at(k + 1).t === 'word' || isPunct(k + 1, '{', '*') : isPunct(k + 1, '{', '*')) spec = fromClause(k + 1);
    if (spec !== null) out.push(spec);
  }
  return out;
}

// Copy a module to destino/nome plus, recursively, each relative import at the
// same path relative to the folder of origem. Returns the sorted copied paths.
// The copy is keyed by destination path: when the tree imports origem back by
// its real name, origem is written there too (one file per path a module
// asks for); two different sources for one path throw.
export function copyModuleTree(origem, destino, nome) {
  const root = resolve(origem);
  if (!existsSync(root) || !statSync(root).isFile()) throw new Error(`copyModuleTree: origem not found: ${origem}`);
  const base = dirname(root);
  const importsOf = new Map(); // source path -> [target, target path relative to base][], read and scanned once
  const written = new Map(); // path relative to destino -> source path
  const relativeImports = (abs) =>
    importSpecifiers(readFileSync(abs, 'utf8'))
      .filter((spec) => spec.startsWith('./') || spec.startsWith('../'))
      .map((spec) => {
        const target = resolve(dirname(abs), spec);
        const targetRel = relative(base, target);
        if (/^\.\.(?:[\\/]|$)/.test(targetRel) || isAbsolute(targetRel)) {
          throw new Error(`copyModuleTree: import ${spec} in ${abs} leaves the folder of ${origem}`);
        }
        if (!existsSync(target) || !statSync(target).isFile()) {
          throw new Error(`copyModuleTree: import ${spec} in ${abs} does not exist`);
        }
        return [target, targetRel];
      });
  const visit = (abs, rel) => {
    const held = written.get(rel);
    if (held === abs) return;
    if (held !== undefined) throw new Error(`copyModuleTree: ${rel} would hold both ${held} and ${abs}`);
    written.set(rel, abs);
    if (!importsOf.has(abs)) importsOf.set(abs, relativeImports(abs));
    const out = join(destino, rel);
    mkdirSync(dirname(out), { recursive: true });
    copyFileSync(abs, out);
    for (const [target, targetRel] of importsOf.get(abs)) visit(target, targetRel);
  };
  visit(root, nome);
  return [...written.keys()].sort();
}

// The plan plus one node-options gate step after the last hooks `node --test`
// step, unless the plan already has it (mirrors gate-mechanic.mjs).
export function planWithNodeOptionsGate(plano) {
  const gate = { pkg: 'hooks', kind: 'test', cmd: 'node .claude/hooks/node-options.mjs gate' };
  const out = [...plano];
  if (out.some((p) => p.pkg === gate.pkg && p.kind === gate.kind && p.cmd === gate.cmd)) return out;
  let last = -1;
  out.forEach((p, i) => {
    if (p.pkg === 'hooks' && p.cmd.startsWith('node --test ')) last = i;
  });
  if (last >= 0) out.splice(last + 1, 0, gate);
  return out;
}

// Write the item doc where wf expects it for slug `x`.
export function writeItemDoc(root, content, type = 'feature') {
  const dir = { feature: 'features', fix: 'fixes', hotfix: 'hotfixes' }[type];
  const today = new Date().toISOString().slice(0, 10);
  return write(root, `docs/${dir}/${today}-x.md`, content);
}
