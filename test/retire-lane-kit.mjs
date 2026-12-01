// Shared fixture kit of retire-lane (feature retire-lane). Not a test file:
// `node --test` only picks up `*.test.mjs`, and makeRepo copies it as a hook module.
//
// FORMAT of `## Escopo da aposentadoria` (what `parseScope` must read): only
//   Alvo: `<target>`
// An `- **L-n** …` line there is the old flow (batches) and a problem of its own.
//
// FORMAT of the `P-n` lines of the plan (inside `## Especificações`), the AC-7 form:
//   - **P-1** — apagar · `<file>` › `<title>` · duplicado · coberto por `<file>` › `<title>` · indicado|achado · risco: sim|não
//   - **P-2** — fundir G-1 · `<file>` › `<title>` · mesmo ramo, outro dado · coberto por G-1 · achado · risco: não
//   - **P-4** — harness `<harness path>` · `<file>` · preparo repetido · achado · risco: não
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { makeRepo, wf, hook, write } from './test-kit.mjs';
import { retireEvidencePath } from './retire.mjs';

export const SCOPE_PAGE = 'https://claude.ai/public/artifacts/fixture-scope';
export const PLAN_PAGE = 'https://claude.ai/public/artifacts/fixture-plan';
export const DEMO_SPEC = 'server/src/demo/demo.service.spec.ts';
export const DEMO_SRC = 'server/src/demo/demo.service.ts';
export const DEMO_TITLE = 'DemoService soma dois valores';

export function scopeSection({ target = 'server/src/demo/**', batches = [{ id: 'L-1', pkg: 'server', minutes: 5, subjects: [DEMO_SPEC] }] } = {}) {
  return [
    '## Escopo da aposentadoria',
    '',
    `Alvo: \`${target}\``,
    '',
    ...batches.map((b) => `- **${b.id}** — ${b.pkg} · ${b.minutes} min · ${b.subjects.map((s) => `\`${s}\``).join(' · ')}`),
    '',
  ].join('\n');
}

export const DEMO_COVER_TITLE = 'DemoService soma três valores';

// `proof` is accepted and ignored: the line has no proof any more (AC-9).
export function planLine({ id = 'P-1', action = 'apagar', file = DEMO_SPEC, title = DEMO_TITLE, harness = null, origin = 'indicado', risk = 'não', reason = null, cover = null } = {}) {
  if (action === 'harness') return `- **${id}** — harness \`${harness}\`${file ? ` · \`${file}\`` : ''} · ${reason ?? 'preparo repetido'} · ${origin} · risco: ${risk}`;
  const group = action.match(/^fundir (G-\d+)$/)?.[1] ?? null;
  const covered = group ?? cover ?? `\`${file}\` › \`${title === DEMO_COVER_TITLE ? DEMO_TITLE : DEMO_COVER_TITLE}\``;
  return `- **${id}** — ${action} · \`${file}\` › \`${title}\` · ${reason ?? (group ? 'mesmo ramo, outro dado' : 'duplicado')} · coberto por ${covered} · ${origin} · risco: ${risk}`;
}

// `scope: false` leaves out `## Escopo da aposentadoria` (the doc of the plan-by-picker flow has no L-n line).
export function retireDoc({ target = 'server/src/demo/**', batches, plan = [planLine()], scopeLink = SCOPE_PAGE, planLink = PLAN_PAGE, scope = true } = {}) {
  return [
    '---',
    'type: Retire',
    '---',
    '# Retire: limpa-demo',
    '',
    ...(scope ? [scopeSection({ target, batches })] : []),
    '## Escopo publicado',
    ...(scopeLink ? [`- ${scopeLink}`] : []),
    '',
    '## Especificações',
    ...plan,
    '',
    '## Plano publicado',
    ...(planLink ? [`- ${planLink}`] : []),
    '',
  ].join('\n');
}

export const today = () => new Date().toISOString().slice(0, 10);
export const retireDocPath = (slug = 'limpa-demo') => `docs/retires/${today()}-${slug}.md`;

// A repo with the demo tests/sources committed on `development`, ready for a retire.
export function retireRepo(extra = {}) {
  return makeRepo({
    [DEMO_SPEC]: "describe('DemoService', () => {\n  it('soma dois valores', () => {});\n  it('soma três valores', () => {});\n});\n",
    [DEMO_SRC]: 'export const soma = (a: number, b: number) => a + b;\n',
    'server/src/demo/outro.service.spec.ts': "describe('Outro', () => { it('faz', () => {}); });\n",
    'server/src/demo/demo.db-spec.ts': "describe('DemoDb', () => { it('grava', () => {}); });\n",
    'server/package.json': '{}\n',
    '.claude/test-harness.json': '{}\n',
    'docs/knowledge/pipeline.md': '# pipeline\n',
    ...extra,
  });
}

export function startRetire(root, target = 'server/src/demo/**', slug = 'limpa-demo') {
  return wf(root, ['start', slug, 'retire', target]);
}

function approveWith(root, sub, session = 's-1') {
  let q = wf(root, [sub]);
  // specs-ask-many-questions: a started retire is marked, and a fixture has no interview.
  if (q.status !== 0 && /entrevista/.test(q.stderr ?? '')) q = wf(root, [sub, '--no-interview', 'fixture']);
  assert.equal(q.status, 0, `wf ${sub}: ${q.stderr}`);
  assert.equal(typeof q.json?.question, 'string', `wf ${sub} prints a question`);
  hook(root, 'answer-gate.mjs', {
    hook_event_name: 'PostToolUse',
    tool_name: 'AskUserQuestion',
    session_id: session,
    tool_input: { questions: [{ question: q.json.question, options: [{ label: q.json.approve }, { label: q.json.reject }] }] },
    tool_response: { answers: { [q.json.question]: q.json.approve } },
  });
  return q;
}
export const approvePlan = (root) => approveWith(root, 'plan-question');

// The plan question wants every subject of the target read: `plan <subject> <file>` with a picker file
// that holds only the fingerprint `subjects` printed (no line, so the doc's plan is left as written).
export function readAllSubjects(root) {
  const run = (args) => spawnSync('node', [join(root, '.claude/hooks/retire.mjs'), ...args], { cwd: root, encoding: 'utf8' });
  const listed = run(['subjects']);
  assert.equal(listed.status, 0, `retire.mjs subjects: ${listed.stderr}`);
  const dir = mkdtempSync(join(tmpdir(), 'retire-kit-'));
  try {
    for (const s of JSON.parse(listed.stdout).subjects) {
      const file = join(dir, 'picker.txt');
      writeFileSync(file, `impressão: ${s.fingerprint}\n`);
      const r = run(['plan', s.subject, file]);
      assert.equal(r.status, 0, `retire.mjs plan ${s.subject}: ${r.stderr}`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// Start a retire on `root` and walk it to `stage` ('specs'|'tests'|'validation'|'docs') with
// approved scope and plan. `plan` overrides the P-n lines. The default plan is one `apagar` P-1
// on the demo spec that is never applied; an empty plan would itself be a problem (AC-7.g, AC-8.i).
// A candidate present with its base block and not in `kept` is accused (AC-4), so before
// `stage validation` the walk adds to the evidence (created when absent) a `kept` entry for every
// `apagar`/`fundir` line of the plan not kept yet (as a candidate the judge returned), so
// retireProblems = []; right after the stage the evidence is put back byte for byte (or removed).
// Returns the doc path, relative to root.
// `batches` (optional) overrides the scope section's L-n lines (see scopeSection).
export function walkRetireTo(root, stage, { plan = [planLine()], target = 'server/src/demo/**', slug = 'limpa-demo', batches } = {}) {
  const order = ['specs', 'tests', 'validation', 'docs'];
  assert.ok(order.includes(stage), `walkRetireTo: unknown stage ${stage}`);
  const s = startRetire(root, target, slug);
  assert.equal(s.status, 0, `wf start ${slug} retire: ${s.stderr}`);
  const doc = retireDocPath(slug);
  write(root, doc, retireDoc({ target, plan, batches, scope: Boolean(batches) }));
  readAllSubjects(root);
  approvePlan(root);
  const step = (name) => {
    const r = wf(root, ['stage', name]);
    assert.equal(r.status, 0, `wf stage ${name}: ${r.stderr}`);
  };
  if (order.indexOf(stage) >= 1) step('tests');
  if (order.indexOf(stage) >= 2) {
    const evidence = retireEvidencePath(root);
    const original = existsSync(evidence) ? readFileSync(evidence) : null;
    let ev = null;
    try { ev = original ? JSON.parse(original.toString('utf8')) : null; } catch { ev = null; }
    if (!ev || typeof ev !== 'object' || ev.slug !== slug) ev = { slug, subjects: {}, verdicts: {}, kept: [] };
    const kept = Array.isArray(ev.kept) ? ev.kept : [];
    for (const l of plan) {
      const id = l.match(/^- \*\*(P-\d+)\*\* — (?:apagar|fundir)\b/)?.[1];
      if (id && !kept.some((k) => k?.id === id)) kept.push({ id, key: `${DEMO_SPEC} › ${id}`, reason: 'portão' });
    }
    mkdirSync(dirname(evidence), { recursive: true });
    writeFileSync(evidence, JSON.stringify({ ...ev, verdicts: ev.verdicts ?? {}, kept }, null, 2));
    step('validation');
    // Put the evidence back as it was: the seeded `kept` only opens the stage, the test starts clean.
    if (original) writeFileSync(evidence, original);
    else rmSync(evidence, { force: true });
  }
  if (order.indexOf(stage) >= 3) step('docs');
  return doc;
}

// ---- fake Stryker for the `measure` CLI -------------------------------------------------
// Same shape as test-dedupe's run: `<pkg>/node_modules/.bin/stryker run <config> --mutate a,b …`
// with cwd = the package, where <config> sets `jsonReporter: { fileName: "<rel>" }`. The fake logs
// the call (FAKE_LOG), writes FAKE_REPORT to that fileName (the gate's default path when the
// config names none), and, when FAKE_JUMP_MS is set, writes it to CLOCK_JUMP_FILE: the preload
// below then shifts Date.now / performance.now / process.hrtime by it, so "the run took N min"
// costs no real time.
export const RETIRE_FAKE_STRYKER = [
  '#!/usr/bin/env node',
  "const fs = require('node:fs');",
  "const path = require('node:path');",
  'const args = process.argv.slice(2);',
  "if (process.env.FAKE_LOG) fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({ cwd: process.cwd(), args }) + '\\n');",
  "let rel = 'reports/mutation/mutation.json';",
  "try { const m = fs.readFileSync(args[1], 'utf8').match(/fileName:\\s*(\"[^\"]*\")/); if (m) rel = JSON.parse(m[1]); } catch {}",
  "const exit = Number(process.env.FAKE_EXIT || 0);",
  "if (exit === 0 && process.env.FAKE_REPORT) { fs.mkdirSync(path.dirname(rel), { recursive: true }); fs.writeFileSync(rel, process.env.FAKE_REPORT); }",
  "if (process.env.FAKE_JUMP_MS && process.env.CLOCK_JUMP_FILE) fs.writeFileSync(process.env.CLOCK_JUMP_FILE, process.env.FAKE_JUMP_MS);",
  'process.exit(exit);',
  '',
].join('\n');

export const CLOCK_PRELOAD = [
  "import { readFileSync } from 'node:fs';",
  'const off = () => { try { return Number(readFileSync(process.env.CLOCK_JUMP_FILE, "utf8")) || 0; } catch { return 0; } };',
  'if (process.env.CLOCK_JUMP_FILE) {',
  '  const now = Date.now.bind(Date);',
  '  Date.now = () => now() + off();',
  '  const pnow = performance.now.bind(performance);',
  '  performance.now = () => pnow() + off();',
  '  const hr = process.hrtime.bind(process);',
  '  const big = process.hrtime.bigint.bind(process.hrtime);',
  '  process.hrtime = Object.assign((prev) => { const [s, n] = hr(); const t = [s + Math.floor(off() / 1000), n + (off() % 1000) * 1e6]; if (!prev) return t; return [t[0] - prev[0], t[1] - prev[1]]; }, { bigint: () => big() + BigInt(off()) * 1000000n });',
  '}',
  '',
].join('\n');

export const FAKE_REPORT = JSON.stringify({
  schemaVersion: '1',
  files: { 'src/demo/demo.service.ts': { language: 'typescript', source: 'export const soma = (a: number, b: number) => a + b;\n', mutants: [{ id: '1', mutatorName: 'ConditionalExpression', replacement: 'true', status: 'Killed', location: { start: { line: 1, column: 1 }, end: { line: 1, column: 5 } }, killedBy: ['0'], coveredBy: ['0'] }] } },
  testFiles: { 'src/demo/demo.service.spec.ts': { tests: [{ id: '0', name: 'DemoService soma dois valores', location: { start: { line: 2, column: 1 } } }] } },
});

// retireRepo plus the fake Stryker of the server package, the package's base config and the clock
// preload on disk (gitignored where it can be).
export function measureRepo(extra = {}) {
  const root = retireRepo({
    '.gitignore': '.claude/state/\nnode_modules/\nreports/\n.stryker-tmp/\nfake.log\nclock-preload.mjs\nclock-jump.json\n',
    'server/stryker.config.mjs': 'export default {};\n',
    ...extra,
  });
  write(root, 'server/node_modules/.bin/stryker', RETIRE_FAKE_STRYKER);
  chmodSync(join(root, 'server/node_modules/.bin/stryker'), 0o755);
  write(root, 'clock-preload.mjs', CLOCK_PRELOAD);
  return root;
}

export function measureEnv(root, extra = {}) {
  return {
    FAKE_LOG: join(root, 'fake.log'),
    FAKE_REPORT,
    CLOCK_JUMP_FILE: join(root, 'clock-jump.json'),
    NODE_OPTIONS: `--import ${join(root, 'clock-preload.mjs')}`,
    GATE_STRYKER_CMD: join(root, 'server/node_modules/.bin/stryker'),
    ...extra,
  };
}

// `<pkg>/reports/mutation/dedupe/<slug>/@spent.json` — lines `{ subject, command, minutes }` as test-dedupe writes them.
export function writeSpent(root, slug, minutes, pkg = 'server', subject = 'L-0') {
  write(root, `${pkg}/reports/mutation/dedupe/${slug}/@spent.json`, JSON.stringify([{ subject, command: 'measure', minutes }]));
}
