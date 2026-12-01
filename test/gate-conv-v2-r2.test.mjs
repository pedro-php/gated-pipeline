// Fix: gate-convergencia-v2 — regression tests for the findings CONFIRMED in
// gate round 2 (docs/fixes/2026-09-24-gate-convergencia-v2.md › Rodadas do
// portão). Each test is a judge's or refuter's RED repro, named by the AC it
// defends.
// Run: node --test .claude/hooks/gate-conv-v2-r2.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { existsSync, rmSync } from 'node:fs';
import * as kit from './test-kit.mjs';
import { legacyItem } from './heavy-kit.mjs';
import { isAridLine } from './gate-mutate.mjs';

const { makeRepo, mutationRepo, strykerEnv, wf, write, read, featureDoc, FAKE_STRYKER } = kit;
const SPEC_MUTANTS = '**Mutantes de spec:** não';
const NL = '\n';
const w = (root, args, env = {}) => wf(root, args, strykerEnv(root, env));
const ok = (r, what) => {
  assert.equal(r.status, 0, `${what}: ${r.stderr}${r.stdout}`);
  return r;
};
const childEnv = (extra = {}) => ({ ...process.env, CLAUDE_CODE_SESSION_ID: 's-1', CLAUDE_CODE_CHILD_SESSION: '', ...extra });

// pipeline-exemplos-autonomia: these fixtures only need to reach a later stage,
// so the item is one from before flow 2 (no published and approved spec asked).
function toImplementation(root) {
  const doc = ok(w(root, ['start', 'x', 'fix', 'auto']), 'start').json.artifacts.doc;
  legacyItem(root);
  write(root, doc, featureDoc({ extra: SPEC_MUTANTS }));
  ok(w(root, ['stage', 'tests']), 'stage tests');
  ok(w(root, ['stage', 'implementation', '--no-red-check', 'f', '--no-spec-mutants', 'f']), 'stage implementation');
  return doc;
}

// ---------------------------------------------------------------------- AC-6

test('gate-conv-v2 AC-6: unpaired parens inside regex literals do not make unrelated code arid', () => {
  const src = [
    'class X {',
    '  run(row) {',
    '    this.logger.warn(msg, /\\(/);',
    '    chargeCustomer(row);',
    '    const RE = /\\)/;',
    '  }',
    '}',
  ].join(NL);
  assert.equal(isAridLine(src, 3), true);
  assert.equal(isAridLine(src, 4), false, 'chargeCustomer(row) is not inside any logger/console/@Api call');
});

test('gate-conv-v2 AC-6: a paren inside a regex literal in a log call does not make the next statement arid', () => {
  const src = [
    'items.forEach((it) => {',
    "  this.logger.debug(it.name.replace(/\\(/g, ''));",
    '  if (it.qty > 0) total += it.qty;',
    '});',
  ].join(NL);
  assert.equal(isAridLine(src, 2), true);
  assert.equal(isAridLine(src, 3), false, 'line 3 is live code after the log call closed on line 2');
});

test('gate-conv-v2 AC-6: a double slash inside a regex literal in a log call does not make later code arid', () => {
  const src = [
    'export function f(xs, a, b) {',
    '  return xs.map((u) => {',
    '    return run(() => {',
    "      this.logger.debug(u.replace(/^https?:\\/\\//, ''));",
    '      if (a > b) return 1;',
    '      return 2;',
    '    });',
    '  });',
    '}',
  ].join(NL);
  assert.equal(isAridLine(src, 4), true);
  assert.equal(isAridLine(src, 5), false, 'line 5 is live code after the log call closed on line 4');
});

test('gate-conv-v2 AC-6: division is not a regex — the call still closes where it did', () => {
  const src = ['function g(a, b) {', '  this.logger.debug((a) / 2, b / 3);', '  charge(a);', '}'].join(NL);
  assert.equal(isAridLine(src, 2), true);
  assert.equal(isAridLine(src, 3), false);
  const spanning = ['function g(a, b) {', '  this.logger.debug(a / 2,', '    b / 3);', '  charge(a);', '}'].join(NL);
  assert.equal(isAridLine(spanning, 3), true, 'the second argument line is still inside the call');
  assert.equal(isAridLine(spanning, 4), false);
});

test('gate-conv-v2 AC-6: a live survivor sharing a line with an arid one still fails the proof', () => {
  const B = 'server/src/b.ts';
  const line = "    if (user == null) this.logger.warn('no user');";
  // pipeline-exemplos-autonomia AC-41: a survivor only fails the run in a file
  // with a risk axis, so the fixture source names `contaId` (axis `perms`).
  const src1 = ['export class B { // contaId', '  run(user: unknown) {', line, '  }', '}', ''].join(NL);
  const root = mutationRepo({ [B]: 'export class B { // contaId\n  run(user: unknown) {\n  }\n}\n', 'server/src/b.spec.ts': 'it(1)\n' });
  toImplementation(root);
  write(root, B, src1);
  const mk = (column, mutatorName, replacement) => ({
    id: mutatorName,
    mutatorName,
    replacement,
    status: 'Survived',
    location: { start: { line: 3, column }, end: { line: 3, column: column + 4 } },
  });
  const reports = {
    server: {
      files: {
        'src/b.ts': {
          mutants: [
            mk(line.indexOf('user ==') + 1, 'ConditionalExpression', 'false'),
            mk(line.indexOf("'no user'") + 1, 'StringLiteral', 'x'),
          ],
        },
      },
    },
  };
  const r = spawnSync('node', [join(root, '.claude/hooks/gate-mutate.mjs'), '--pending'], {
    cwd: root,
    encoding: 'utf8',
    env: childEnv(strykerEnv(root, { FAKE_REPORTS: JSON.stringify(reports) })),
  });
  const j = JSON.parse(r.stdout);
  rmSync(root, { recursive: true, force: true });
  assert.equal(r.status, 1, `the untested condition must be an unjustified survivor: ${r.stdout}`);
  assert.deepEqual(
    j.unjustified.map((s) => s.mutator ?? s.mutatorName),
    ['ConditionalExpression'],
    JSON.stringify(j.unjustified)
  );
  assert.equal(j.arid.length, 1, JSON.stringify(j.arid));
});

// --------------------------------------------------------------------- AC-10

function toRound1(root) {
  toImplementation(root);
  ok(w(root, ['model', 'preflight', 'fixture-model']), 'preflight');
  const pre = w(root, ['round', 'premutate']);
  ok(w(root, ['stage', 'validation', ...(pre.status === 1 ? ['--survivors', 'fixture'] : [])]), 'validation');
  ok(w(root, ['round', 'start']), 'round start');
}

for (const [rel, text] of [
  ['server/src/devops/DockerfileGenerator.ts', 'export const g = () => 1;\n'],
  ['infra/compose-schema.yaml', 'type: object\n'],
  ['server/src/composeMessage.yml', 'x: 1\n'],
  ['server/src/.envelope.ts', 'export const e = 1;\n'],
]) {
  test(`gate-conv-v2 AC-10: retry refuses a non-config file named like config — ${rel}`, () => {
    const root = mutationRepo({ 'server/src/a.ts': 'export const a = 1;\n', 'notes.txt': 'one\n' });
    toRound1(root);
    write(root, rel, text);
    const r = w(root, ['round', 'retry', 'timeout do Stryker']);
    rmSync(root, { recursive: true, force: true });
    assert.notEqual(r.status, 0, `${rel} accepted as config: ${r.stdout}`);
  });
}

test('gate-conv-v2 AC-10: retry still accepts real config and environment files', () => {
  const files = [
    'docker-compose.yaml',
    'docker-compose.dev.yaml',
    'compose.yaml',
    'Dockerfile',
    'server/Dockerfile.dev',
    '.env',
    'server/.env.example',
    'server/package.json',
    'package-lock.json',
    'server/stryker.config.mjs',
    'server/jest.config.js',
    'frontend/vitest.stryker.config.mjs',
  ];
  const root = mutationRepo({ 'server/src/a.ts': 'export const a = 1;\n', 'notes.txt': 'one\n' });
  toRound1(root);
  for (const rel of files) write(root, rel, `# ${rel}\n`);
  const r = w(root, ['round', 'retry', 'timeout do Stryker']);
  rmSync(root, { recursive: true, force: true });
  assert.equal(r.status, 0, `config refused: ${r.stderr}${r.stdout}`);
});

// ---------------------------------------------------------------------- AC-2

test('gate-conv-v2 AC-2: premutate does not resurrect an item abandoned while Stryker runs', async () => {
  const root = mutationRepo({ 'server/src/a.ts': 'export const a = 1;\n', 'server/src/a.spec.ts': 'it(1, () => {});\n' });
  write(root, 'fake-stryker.mjs', 'await new Promise((r) => setTimeout(r, 1500));\n' + FAKE_STRYKER);
  const senv = strykerEnv(root);
  toImplementation(root);
  write(root, 'server/src/a.ts', 'export const a = 1;\nexport const z = 2;\n');
  const curPath = join(root, '.claude', 'st' + 'ate', 'current.json');
  const child = spawn('node', [join(root, '.claude', 'hooks', 'wf.mjs'), 'round', 'premutate'], { cwd: root, env: childEnv(senv) });
  let out = '';
  let err = '';
  child.stdout.on('data', (d) => (out += d));
  child.stderr.on('data', (d) => (err += d));
  const done = new Promise((r) => child.on('exit', (code) => r(code)));
  await new Promise((r) => setTimeout(r, 400));
  ok(w(root, ['abandon']), 'abandon');
  assert.equal(existsSync(curPath), false, 'abandon removed the active state');
  const code = await done;
  const cur = existsSync(curPath) ? read(root, '.claude/st' + 'ate/current.json') : null;
  rmSync(root, { recursive: true, force: true });
  assert.equal(cur, null, 'abandoned item reappeared as the active item');
  assert.match(err, /no longer active/, err);
  assert.ok(out.length > 0, 'gate-mutate output is still printed');
  assert.equal(typeof code, 'number');
});

// ---------------------------------------------------------------------- AC-9

test('gate-conv-v2 AC-9: a survivor the gate calls arid by column is not "sem justificativa" on the page', () => {
  const LINE = "    if (a == null) this.logger.warn('no user: ' + a);";
  const svc = ['export class S {', '  constructor(private readonly logger: any) {}', '  run(a: any) {', LINE, '    return a;', '  }', '}', ''].join(NL);
  const col = LINE.indexOf("'no user") + 1;
  assert.equal(isAridLine(svc, 4, col), true, 'gate-mutate with the mutant column calls it arid');
  const root = makeRepo({ 'server/src/s.ts': 'export {};' });
  const started = spawnSync('node', [join(root, '.claude', 'hooks', 'wf.mjs'), 'start', 'x', 'fix', 'auto'], {
    cwd: root,
    encoding: 'utf8',
    env: childEnv(),
  });
  assert.equal(started.status, 0, started.stderr);
  const doc = JSON.parse(started.stdout).artifacts.doc;
  write(root, doc, `# Fix: x${NL}${NL}## Validação${NL}- Resultado: PASS${NL}${NL}## Em resumo${NL}x${NL}`);
  write(root, 'server/src/s.ts', svc);
  const mu = {
    id: '1',
    mutatorName: 'StringLiteral',
    replacement: 'x',
    status: 'Survived',
    location: { start: { line: 4, column: col }, end: { line: 4, column: col + 10 } },
  };
  write(root, 'server/reports/mutation/mutation.json', JSON.stringify({ files: { 'src/s.ts': { mutants: [mu] } } }));
  const f = spawnSync('node', [join(root, '.claude', 'hooks', 'summary-facts.mjs')], { cwd: root, encoding: 'utf8', env: childEnv() });
  rmSync(root, { recursive: true, force: true });
  assert.equal(f.status, 0, f.stderr);
  const decision = JSON.parse(f.stdout).decision;
  assert.equal(decision.conditions.filter((c) => c.includes('sem justificativa')).length, 0, JSON.stringify(decision));
});
