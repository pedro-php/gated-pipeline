// Hotfix stryker-um-por-linha-e-mutante-llm — the holes the depth judge found in the first cut,
// one test each. Every test here was RED on that cut:
//   - a survivor that vanished when a later answer left it out;
//   - a mutant whose edit sat on an unchanged line, accepted because its text overlapped a changed one;
//   - an edit made while a mutant was applied, thrown away by the restore;
//   - a cached verdict reused after a diff file outside the package changed;
//   - a risk-axis source whose change only deletes lines, dropped from the plan in silence;
//   - a justified survivor that did not say which mutation it is;
//   - the unique-kill FAIL (and the retire nominations) judged on a report the line cap had cut.
//
// llm-mutants.mjs runs in a throwaway repository with a fake test runner (GATE_LLM_RUNNER_CMD), as in
// llm-mutants.test.mjs; gate-mutate runs with the static fake Stryker of gate-mutate-static-kit.mjs.

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { mut, plan, staticRepo, runStatic, childEnv, tmp, cleanupAll } from './gate-mutate-static-kit.mjs';
import { write } from './test-kit.mjs';
import { validateMutants, llmMutantsLine } from './llm-mutants.mjs';
import { uniqueKillFacts, redundantTests, mechanicFailed } from './gate-mechanic.mjs';

const A = 'server/src/a.ts';
const BACKUP = '.claude/state/llm-mutants-backup.json';
const DOC = 'docs/fixes/2026-11-23-x.md';
// The side file gate-mutate leaves next to a report its Stryker produced with the line cap on.
const CAPPED = 'reports/mutation/gate-capped.json';

const temps = [];
after(() => {
  cleanupAll();
  temps.forEach((d) => rmSync(d, { recursive: true, force: true }));
});

// Called as the package's runner: `<runner args> --outputFile=<o> <tests…>`, cwd = the package.
// FAKE_LLM = { kill: [needle], editDuring: { when, append } }: a `kill` needle in a source under src/ fails
// one test; `editDuring` appends text to src/a.ts while a source holds the needle `when`.
const FAKE_RUNNER = String.raw`
import { appendFileSync, existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const cfg = JSON.parse(process.env.FAKE_LLM || '{}');
const args = process.argv.slice(2);
const out = (args.find((a) => a.startsWith('--outputFile=')) ?? '').slice('--outputFile='.length);
const walk = (d) => (existsSync(d) ? readdirSync(d).flatMap((n) => (statSync(join(d, n)).isDirectory() ? walk(join(d, n)) : [join(d, n)])) : []);
const text = walk('src').filter((p) => !/\.(spec|test)\./.test(p)).map((p) => readFileSync(p, 'utf8')).join('\n');
const killed = (cfg.kill ?? []).find((n) => text.includes(n)) ?? null;
if (cfg.editDuring && text.includes(cfg.editDuring.when)) appendFileSync('src/a.ts', cfg.editDuring.append);
const failed = killed ? 1 : 0;
const report = { numTotalTests: 2, numPassedTests: 2 - failed, numFailedTests: failed, numFailedTestSuites: failed,
  testResults: [{ assertionResults: [{ fullName: 'a refuses another conta', status: failed ? 'failed' : 'passed' }, { fullName: 'a other', status: 'passed' }] }] };
if (out) writeFileSync(out, JSON.stringify(report));
process.exitCode = failed;
`;

// The fixture: server/src/a.ts (3 changed lines, axis perms, guarded by src/a.spec.ts).
function repo(files = [{ rel: 'src/a.ts' }], opts = {}) {
  const { root } = staticRepo(files, opts);
  write(root, 'fake-runner.mjs', FAKE_RUNNER);
  appendFileSync(join(root, '.gitignore'), 'fake-runner.mjs\nmutants.json\n');
  const slot = tmp('llm-slot-');
  temps.push(slot);
  return { root, slot };
}

function cli(fx, args, fake = {}) {
  const r = spawnSync(process.execPath, [join(fx.root, '.claude', 'hooks', 'llm-mutants.mjs'), ...args], {
    cwd: fx.root,
    encoding: 'utf8',
    timeout: 120000,
    env: childEnv({
      HEAVY_SLOT_DIR: fx.slot,
      CLAUDE_CODE_SESSION_ID: 's-1',
      CLAUDE_CODE_CHILD_SESSION: '',
      GATE_LLM_RUNNER_CMD: join(fx.root, 'fake-runner.mjs'),
      FAKE_LLM: JSON.stringify(fake),
      GATE_LLM_MUTANTS: undefined,
    }),
  });
  let json = null;
  try {
    json = JSON.parse(r.stdout);
  } catch {
    /* asserted by the caller */
  }
  return { json, status: r.status, stdout: r.stdout, stderr: r.stderr };
}
const show = (r) => `${r.status}\n${r.stdout}\n${r.stderr}`;
const submit = (fx, input) => {
  write(fx.root, 'mutants.json', JSON.stringify(input));
  const r = cli(fx, ['submit', 'mutants.json']);
  assert.equal(r.status, 0, show(r));
  return r;
};
// Lines 2 and 3 of the fixture source: `export const src_a_2 = 2 + 1;`, `export const src_a_3 = 3 + 1;`
const M2 = { file: A, function: 'src_a_2', original: 'src_a_2 = 2 + 1', replacement: 'src_a_2 = 2 - 1', why: 'no test reads the sign' };
const M3 = { file: A, function: 'src_a_3', original: 'src_a_3 = 3 + 1', replacement: 'src_a_3 = 3 - 1', why: 'no test reads the sign' };

// ------------------------------------------------------------------ a survivor outlives a new answer

test('a survivor left out of a later answer is still judged: it fails until a test kills it', () => {
  const fx = repo();
  submit(fx, { mutants: [M2] });
  const first = cli(fx, ['run']);
  assert.equal(first.json?.status, 'fail', show(first));
  const survivor = first.json.unjustified[0].id;

  // Round 2: a new answer that only carries another mutant, which the tests kill.
  const again = submit(fx, { mutants: [M3] });
  assert.equal(again.json.submitted, 1);
  assert.equal(again.json.carried, 1, 'the answer says the survivor was carried over');
  const second = cli(fx, ['run'], { kill: ['3 - 1'] });
  assert.equal(second.json?.status, 'fail', show(second));
  assert.equal(second.status, 1);
  assert.deepEqual(second.json.unjustified.map((u) => u.id), [survivor]);
  assert.equal(second.json.mutants, 2);

  // A test that kills it (the guarding spec changes) ends the failure — and nothing is carried any more.
  appendFileSync(join(fx.root, 'server/src/a.spec.ts'), '// now reads the sign\n');
  const third = cli(fx, ['run'], { kill: ['3 - 1', '2 - 1'] });
  assert.equal(third.json?.status, 'ok', show(third));
  const last = submit(fx, { mutants: [M3] });
  assert.equal(last.json.carried, undefined, 'a killed mutant is not carried');
  assert.deepEqual(last.json, { submitted: 1, skip: 0 });
});

// ------------------------------------------------------------------ the edit, not the text, is on a changed line

const SRC = ['export function allow(contaId, dono) {', '  if (contaId === dono) return true;', '  return false;', '}', ''].join('\n');
const P = 'server/src/p.ts';
const reader = (p) => (p === P ? SRC : null);
const TWO_LINES = 'if (contaId === dono) return true;\n  return false';

test('a mutant whose edit lies on an unchanged line is outside the diff, whatever its text overlaps', () => {
  const m = { file: P, function: 'allow', original: TWO_LINES, replacement: TWO_LINES.replace('===', '!=='), why: 'w' };
  const out = validateMutants({ mutants: [m] }, [{ path: P, ranges: [[3, 3]] }], reader);
  assert.deepEqual(out.valid, []);
  assert.deepEqual(out.rejected, [{ index: 0, path: P, reason: 'outside-diff' }]);
});

test('a mutant is accepted by the line its edit is on, and that line is the one it reports', () => {
  const m = { file: P, function: 'allow', original: TWO_LINES, replacement: TWO_LINES.replace('return false', 'return true'), why: 'w' };
  const out = validateMutants({ mutants: [m] }, [{ path: P, ranges: [[3, 3]] }], reader);
  assert.deepEqual(out.rejected, []);
  assert.equal(out.valid.length, 1);
  assert.equal(out.valid[0].line, 3);
  // The same mutant when only line 2 changed: its edit is on line 3.
  assert.deepEqual(validateMutants({ mutants: [m] }, [{ path: P, ranges: [[2, 2]] }], reader).rejected.map((r) => r.reason), ['outside-diff']);
});

// ------------------------------------------------------------------ an edit made mid-run

test('an edit made while a mutant is applied is kept: the mutant is taken out, and the run is an error', () => {
  const fx = repo();
  submit(fx, { mutants: [M2] });
  const r = cli(fx, ['run'], { kill: ['2 - 1'], editDuring: { when: '2 - 1', append: '// edited mid-run\n' } });
  const now = readFileSync(join(fx.root, A), 'utf8');
  assert.ok(now.includes('// edited mid-run'), `the edit was thrown away: ${JSON.stringify(now)}`);
  assert.ok(now.includes('src_a_2 = 2 + 1') && !now.includes('2 - 1'), `the mutant stayed in the source: ${JSON.stringify(now)}`);
  assert.equal(r.json?.status, 'error', show(r));
  assert.equal(r.status, 2);
  assert.match(r.json.errors[0].reason, /server\/src\/a\.ts changed while llm:[0-9a-f]{8} was applied/);
  assert.equal(existsSync(join(fx.root, BACKUP)), false);
});

// ------------------------------------------------------------------ the verdict cache

test('a cached verdict is judged again when a diff file outside the package changes; the item doc does not count', () => {
  const fx = repo();
  submit(fx, { mutants: [M2] });
  const first = cli(fx, ['run'], { kill: ['2 - 1'] });
  assert.equal(first.json?.status, 'ok', show(first));
  assert.equal(first.json.ran, 1);

  appendFileSync(join(fx.root, DOC), '\nUma linha a mais no doc do item.\n');
  const afterDoc = cli(fx, ['run'], { kill: ['2 - 1'] });
  assert.equal(afterDoc.json?.ran, 0, show(afterDoc));

  // shared/perms.json is read by the tests of more than one package.
  write(fx.root, 'shared/perms.json', JSON.stringify({ perms: [{ name: 'x.read', bit: 1 }] }));
  const afterShared = cli(fx, ['run']);
  assert.equal(afterShared.json?.ran, 1, show(afterShared));
  assert.equal(afterShared.json.status, 'fail', 'the mutant the tests no longer kill is a survivor');
});

// ------------------------------------------------------------------ a change that only deletes lines

test('a risk-axis source whose change only deletes lines is named as notCovered, never dropped', () => {
  const before = 'export function allow(contaId, dono, alvo) {\n  if (alvo.contaId !== contaId) return false;\n  return contaId === dono;\n}\n';
  const cut = 'export function allow(contaId, dono, alvo) {\n  return contaId === dono;\n}\n';
  const fx = repo([{ rel: 'src/b.ts' }], { base: { [A]: before, 'server/src/a.spec.ts': 'it(1)\n' }, change: { [A]: cut } });
  const p = cli(fx, ['plan']);
  assert.equal(p.status, 0, show(p));
  assert.deepEqual(p.json.targets.map((t) => t.path), ['server/src/b.ts']);
  assert.deepEqual(p.json.notCovered, [{ path: A, reason: 'no-changed-line' }]);
});

// ------------------------------------------------------------------ a justified survivor names its mutation

test('a justified survivor carries the mutation, in the JSON and in the FACTS line', () => {
  const fx = repo();
  submit(fx, { mutants: [M2] });
  const first = cli(fx, ['run']);
  const [s] = first.json.unjustified;
  appendFileSync(join(fx.root, DOC), `\n## Mutantes equivalentes\n- \`${A}:2\` — ${s.id} — o valor nunca é lido\n`);
  const ok = cli(fx, ['run']);
  assert.equal(ok.json?.status, 'ok', show(ok));
  assert.equal(ok.json.justified[0].original, M2.original);
  assert.equal(ok.json.justified[0].replacement, M2.replacement);
  const line = llmMutantsLine(ok.json);
  assert.ok(line.includes(`justified ${A}:2 — ${s.id} (src_a_2 = 2 + 1 → src_a_2 = 2 - 1) — `), line);
});

// ------------------------------------------------------------------ the unique-kill signal on a capped report

const X = 'server/src/chat/x.service.ts';
const X_SPEC = 'server/src/chat/x.service.spec.ts';

// A repo whose new test `trims conta` kills only what the old test already kills, on a perms file:
// `redundante`, a FAIL on a full report. `capped`: the report carries gate-mutate's side file.
function redundantRepo({ capped }) {
  const root = mkdtempSync(join(tmpdir(), 'uk-capped-'));
  temps.push(root);
  const sh = (...a) => execFileSync('/usr/bin/git', ['-C', root, ...a], { stdio: 'pipe' }).toString().trim();
  const put = (rel, text) => {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), text);
  };
  sh('init', '-q');
  sh('config', 'user.email', 't@t');
  sh('config', 'user.name', 't');
  put(X, 'export const f = (contaId: string) => contaId;\n');
  put(X_SPEC, 'it("guards conta", () => {});\n');
  sh('add', '-A');
  sh('commit', '-qm', 'base');
  const base = sh('rev-parse', 'HEAD');
  put(X, 'export const f = (contaId: string) => contaId.trim();\n');
  put(X_SPEC, 'it("guards conta", () => {});\nit("trims conta", () => {});\n');
  const killers = ['guards conta', 'trims conta'];
  const report = {
    schemaVersion: '2',
    thresholds: { high: 80, low: 60 },
    files: { 'src/chat/x.service.ts': { language: 'typescript', source: '', mutants: [{ id: 'm1', mutatorName: 'Mut', replacement: 'm1', status: 'Killed', location: { start: { line: 1, column: 1 }, end: { line: 1, column: 9 } }, killedBy: killers, coveredBy: killers }] } },
    testFiles: { 'src/chat/x.service.spec.ts': { tests: killers.map((n) => ({ id: n, name: n })) } },
  };
  put('server/reports/mutation/mutation.json', JSON.stringify(report));
  if (capped) put(`server/${CAPPED}`, '{"mode":"on"}\n');
  return { root, base };
}

test('on a full report a redundant new test of a risk-axis file fails the mechanic and is nominated', () => {
  const { root, base } = redundantRepo({ capped: false });
  const lines = uniqueKillFacts(root, [X, X_SPEC], 'exemplo-item', base);
  assert.deepEqual(lines, ['teste redundante — FAIL (perms): trims conta']);
  assert.equal(mechanicFailed({ commands: [], uniqueKills: lines }), true);
  assert.deepEqual(redundantTests(root, [X, X_SPEC], 'exemplo-item', base), [{ file: X_SPEC, name: 'trims conta' }]);
});

test('on a report the line cap cut, the same test is not comparable: no FAIL, no nomination', () => {
  const { root, base } = redundantRepo({ capped: true });
  const lines = uniqueKillFacts(root, [X, X_SPEC], 'exemplo-item', base);
  assert.deepEqual(lines, ['morte única: não comparável (line cap) — trims conta']);
  assert.equal(mechanicFailed({ commands: [], uniqueKills: lines }), false);
  assert.deepEqual(redundantTests(root, [X, X_SPEC], 'exemplo-item', base), []);
});

function gateRun(perLine, { stale = false } = {}) {
  const { root } = staticRepo([{ rel: 'src/a.ts' }]);
  const side = join(root, 'server', CAPPED);
  if (stale) {
    mkdirSync(dirname(side), { recursive: true });
    writeFileSync(side, '{"mode":"on"}\n');
  }
  const killed = mut({ line: 3, p1: { status: 'Killed', testsCompleted: 1, killedBy: ['src/a.spec.ts › tag'], coveredBy: ['src/a.spec.ts › tag'] } });
  const res = runStatic(root, plan({ mutants: { 'src/a.ts': [killed] }, tests: { 'src/a.spec.ts': ['tag'] } }), { env: { GATE_MUTATE_PER_LINE: perLine } });
  assert.equal(res.status, 0, `${res.stdout}\n${res.stderr}`);
  return existsSync(side);
}

test('gate-mutate marks the report of a capped run, and an uncapped run takes the mark away', () => {
  assert.equal(gateRun(undefined), true, 'a capped run leaves the side file next to its report');
  assert.equal(gateRun('off', { stale: true }), false, 'an uncapped run removes a side file left by a capped one');
});
