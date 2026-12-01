// Fix hooks-pacote-contracts — gate-mutate runs the Stryker of a
// packages/<nome> in its directory, reads its report, names mutants by repo
// path, and restores a dead run's backup only inside that package. The
// Stryker is a fake (logs, writes the report the row describes, exits).
// Run: node --test .claude/hooks/pacote-mutacao.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { rmSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeRepo, wf, write, read, featureDoc, mutantAt, STRYKER_IGNORES } from './test-kit.mjs';
import { legacyItem } from './heavy-kit.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');

const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

const spans = (s) => [...String(s).matchAll(/`([^`]*)`/g)].map((m) => m[1]);
const code = (s) => spans(s)[0] ?? String(s).trim();

const AC13 = specRows('hooks-pacote-contracts', 'AC-13');
const SITUATION = 'situação em `packages/contracts` (Stryker falso)';
// The package the table is about, read from its own column title.
const PKG = spans(SITUATION)[0];

// A fake Stryker keyed by the package directory relative to the repo root
// (the shared fake keys by the last path segment, which a package under
// packages/ would not match).
const FAKE = [
  "import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';",
  "import { relative } from 'node:path';",
  'const pkg = relative(process.env.FAKE_ROOT, process.cwd());',
  "appendFileSync(process.env.FAKE_LOG, JSON.stringify({ pkg, args: process.argv.slice(2) }) + '\\n');",
  "const reports = JSON.parse(process.env.FAKE_REPORTS || '{}');",
  'if (reports[pkg]) {',
  "  mkdirSync('reports/mutation', { recursive: true });",
  "  writeFileSync('reports/mutation/mutation.json', JSON.stringify(reports[pkg]));",
  '}',
  'process.exit(Number(process.env.FAKE_EXIT || 0));',
  '',
].join('\n');

const BASE_SOURCE = (name) => `export const ${name} = 1;\n`;
const CHANGED_SOURCE = (name) => `export const ${name} = 2;\n`;
const SOURCES = { 'src/perms/codec.ts': 'codec', 'src/relatorios/colunas.ts': 'colunas' };

function packageFiles() {
  const files = {
    [`${PKG}/package.json`]: JSON.stringify({
      name: '@acme/contracts',
      version: '0.0.1',
      private: true,
      scripts: { lint: 'eslint src', build: 'tsc', typecheck: 'tsc --noEmit', test: 'jest' },
    }),
    [`${PKG}/stryker.config.mjs`]: 'export default {};\n',
    'server/src/a.ts': 'export const a = 1;\n',
    'server/src/a.spec.ts': "it('a', () => {});\n",
  };
  for (const [rel, name] of Object.entries(SOURCES)) {
    files[`${PKG}/${rel}`] = BASE_SOURCE(name);
    files[`${PKG}/${rel.replace(/\.ts$/, '.spec.ts')}`] = `it('${name}', () => {});\n`;
  }
  return files;
}

const env = (root, extra = {}) => ({ GATE_STRYKER_CMD: join(root, 'fake-stryker.mjs'), FAKE_LOG: join(root, 'fake.log'), FAKE_ROOT: root, ...extra });

// An item in `implementation` whose pending window holds line 1 of both
// package sources.
function pendingRepo() {
  const root = makeRepo({ '.gitignore': STRYKER_IGNORES, 'fake-stryker.mjs': FAKE, ...packageFiles() });
  temps.push(root);
  const w = (args) => wf(root, args, env(root));
  const started = w(['start', 'x', 'fix', 'auto']);
  assert.equal(started.status, 0, `start: ${started.stderr}`);
  legacyItem(root);
  write(root, started.json.artifacts.doc, featureDoc({ extra: '**Mutantes de spec:** não\n' }));
  for (const args of [['stage', 'tests'], ['stage', 'implementation', '--no-red-check', 'fixture', '--no-spec-mutants', 'fixture']]) {
    const r = w(args);
    assert.equal(r.status, 0, `wf ${args.join(' ')}: ${r.stderr}`);
  }
  for (const [rel, name] of Object.entries(SOURCES)) write(root, `${PKG}/${rel}`, CHANGED_SOURCE(name));
  return root;
}

function mutate(root, extra) {
  const e = { ...process.env, CLAUDE_CODE_SESSION_ID: 's-1', CLAUDE_CODE_CHILD_SESSION: '', ...env(root), ...extra };
  delete e.NODE_TEST_CONTEXT;
  const r = spawnSync(process.execPath, [join(root, '.claude', 'hooks', 'gate-mutate.mjs'), '--pending'], { cwd: root, encoding: 'utf8', env: e });
  let json = null;
  try {
    json = JSON.parse(r.stdout);
  } catch {
    /* asserted by the caller */
  }
  return { status: r.status, json, stdout: r.stdout };
}

// The situation cell, in the rows' vocabulary.
function arrange(root, situation) {
  const extra = {};
  const reports = {};
  const m = /`(Killed|Survived)`(?: \(`testsCompleted` (\d+)\))? em `([^`]+)` linha (\d+)/.exec(situation);
  if (m) {
    const mutant = mutantAt(Number(m[4]), m[1]);
    if (m[2] !== undefined) mutant.testsCompleted = Number(m[2]);
    reports[PKG] = { files: { [m[3]]: { mutants: [mutant] } } };
  }
  const exit = /Stryker sai `(\d+)`/.exec(situation);
  if (exit) extra.FAKE_EXIT = exit[1];
  if (/relatório de execução anterior presente/.test(situation)) {
    const old = { files: { 'src/perms/codec.ts': { mutants: [mutantAt(1, 'Killed')] } } };
    write(root, `${PKG}/reports/mutation/mutation.json`, JSON.stringify(old));
  }
  const dead = /`\.stryker-tmp\/gate-backup\.json` de execução morta; `([^`]+)` contém `(stryMutAct_)`/.exec(situation);
  if (dead) {
    const rel = dead[1];
    const clean = read(root, `${PKG}/${rel}`);
    write(root, `${PKG}/.stryker-tmp/gate-backup.json`, JSON.stringify({ [rel]: clean }));
    write(root, `${PKG}/${rel}`, `export const codec = ${dead[2]}9fa48("1") ? 0 : 2;\n`);
  }
  const forged = /`\.stryker-tmp\/gate-backup\.json` com a chave `([^`]+)`; `([^`]+)` contém `(stryMutAct_)`/.exec(situation);
  if (forged) {
    write(root, forged[2], `export const a = ${forged[3]}9fa48("1") ? 0 : 1;\n`);
    write(root, `${PKG}/.stryker-tmp/gate-backup.json`, JSON.stringify({ [forged[1]]: 'export const a = "forged";\n' }));
  }
  extra.FAKE_REPORTS = JSON.stringify(reports);
  return { extra, watched: forged ? forged[2] : null };
}

const at = (list) => (list ?? []).map((s) => `${s.path}:${s.line}`);

for (const row of AC13) {
  test(`AC-13.${row.ex}: ${row[SITUATION]} → exit ${row['esperado: código de saída']}, ${row['esperado: saída JSON']}`, () => {
    const root = pendingRepo();
    const { extra, watched } = arrange(root, row[SITUATION]);
    const before = watched ? readFileSync(join(root, watched), 'utf8') : null;
    const res = mutate(root, extra);
    assert.ok(res.json, `gate-mutate prints its JSON (exit ${res.status})`);
    const out = row['esperado: saída JSON'];
    const [key, ...rest] = spans(out);
    if (/vazios/.test(out)) {
      for (const k of spans(out)) assert.deepEqual(res.json[k] ?? [], [], `${k}: ${JSON.stringify(res.json[k])}`);
    } else if (key === 'errors') {
      const text = JSON.stringify(res.json.errors ?? []);
      assert.ok(text.includes(rest[0]), `errors name ${rest[0]}: ${text}`);
    } else {
      assert.ok(at(res.json[key]).includes(rest[0]), `${key} holds ${rest[0]}: ${JSON.stringify(at(res.json[key]))}`);
    }
    if (/inalterado/.test(out)) assert.equal(readFileSync(join(root, watched), 'utf8'), before, `${watched} is left as it was`);
    assert.equal(res.status, Number(code(row['esperado: código de saída'])));
  });
}
