// Feature pipeline-exemplos-autonomia — the approved example rows as data:
// `spec-rows.mjs gen | check | runners` (AC-21, AC-22, AC-25), the loader
// `spec-rows/load.cjs` (AC-24), the rule R-1, and the places that enforce them
// (`wf.mjs stage tests` AC-3, `wf.mjs stage implementation` and the mechanic
// AC-23 / AC-25). Every test runs the real scripts in a throwaway git repo.
// Run: node --test .claude/hooks/spec-rows.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';

import { makeRepo, wf, write, read, hook, HOOKS, strykerEnv, STRYKER_IGNORES, FAKE_STRYKER, recordLots } from './test-kit.mjs';
import { parseExamples, rowsFingerprint } from './spec-rows.mjs';

const REPO = join(HOOKS, '..', '..');
const ROWS_FILE = 'spec-rows/x.json';

// --- fixtures ----------------------------------------------------------------

const ac = (n, rest = '') => `- [ ] **AC-${n}** — faz a coisa ${n} · **Falha:** a coisa ${n} não acontece${rest}`;
const SEM_TABELA = ' · **Sem tabela:** texto de UI';

function table(header, rows) {
  return [
    '',
    `  | ${header.join(' | ')} |`,
    `  |${'---|'.repeat(header.length)}`,
    ...rows.map((r) => `  | ${r.join(' | ')} |`),
    '',
  ];
}

function doc({ specs, contestadas = null, extra = [] }) {
  return [
    '# Feature: x',
    '',
    '## Especificações',
    '**Critérios de aceitação**',
    '',
    ...specs,
    '',
    '## Interface',
    '- _(nenhum)_',
    '',
    '## Perguntas das amostras',
    '- _(nenhuma)_',
    '',
    ...(contestadas ? ['## Linhas contestadas', ...contestadas, ''] : []),
    ...extra,
  ].join('\n');
}

function ok(r, what) {
  assert.equal(r.status, 0, `${what}: ${r.stderr}${r.stdout}`);
  return r;
}

// A repo whose ignores keep the mechanic's leftovers out of the diff, with the
// row loader where the item's tests expect it.
function repo() {
  const root = makeRepo({ '.gitignore': STRYKER_IGNORES, 'fake-stryker.mjs': FAKE_STRYKER });
  mkdirSync(join(root, 'spec-rows'), { recursive: true });
  copyFileSync(join(REPO, 'spec-rows', 'load.cjs'), join(root, 'spec-rows', 'load.cjs'));
  return root;
}

// Start item `x` and write its doc; returns the doc path.
function startItem(root, text, type = 'feature') {
  const started = ok(wf(root, ['start', 'x', type, 'auto']), 'wf start');
  write(root, started.json.artifacts.doc, text);
  return started.json.artifacts.doc;
}

function item(text) {
  const root = repo();
  const docPath = startItem(root, text);
  return { root, docPath };
}

// `node .claude/hooks/spec-rows.mjs <cmd>`.
function rows(root, cmd) {
  const r = spawnSync('node', [join(root, '.claude', 'hooks', 'spec-rows.mjs'), cmd], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, CLAUDE_CODE_SESSION_ID: 's-1', CLAUDE_CODE_CHILD_SESSION: '' },
  });
  let json = null;
  try {
    json = JSON.parse(r.stdout);
  } catch {
    /* asserted by the caller */
  }
  return { json, status: r.status, stdout: r.stdout, stderr: r.stderr };
}

// specRows(slug, ac) for each AC, called in a child whose cwd is the fixture.
const LOADER_CHILD = [
  "const { specRows } = require('./spec-rows/load.cjs');",
  'const [slug, ...acs] = process.argv.slice(1);',
  'const out = {};',
  'for (const a of acs) {',
  '  try {',
  '    out[a] = { rows: specRows(slug, a) };',
  '  } catch (e) {',
  '    out[a] = { error: String(e && e.message), isError: e instanceof Error };',
  '  }',
  '}',
  'process.stdout.write(JSON.stringify(out));',
].join('\n');

function load(root, slug, acs) {
  const r = spawnSync('node', ['-e', LOADER_CHILD, slug, ...acs], { cwd: root, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}

const T3 = table(['ex', 'quem', 'estado', 'esperado: status'], [
  ['a', 'dono', 'aberto', '200'],
  ['b', 'outra conta', 'aberto', '403'],
  ['c', 'dono', '`x \\| y`', '400'],
]);
const T2 = table(['ex', 'entrada', 'esperado'], [
  ['a', 'um', 'sim'],
  ['b', 'dois', 'não'],
]);
// AC-3 (table), AC-1 (Sem tabela), AC-2 (table): doc order is not numeric order.
const SPECS = [ac(3), ...T3, ac(1, SEM_TABELA), '', ac(2), ...T2];
const MOTIVO = 'o esperado contradiz a regra de permissão';

// --- AC-21: gen --------------------------------------------------------------

test('AC-21: gen writes spec-rows/<slug>.json with slug, fingerprint and the rows of each AC, in doc order', () => {
  const text = doc({ specs: SPECS });
  const { root } = item(text);
  const r = ok(rows(root, 'gen'), 'gen');
  assert.ok(r.json !== null && r.stdout.trim().split('\n').length === 1, `one JSON line on stdout: ${r.stdout}`);

  const file = read(root, ROWS_FILE);
  assert.ok(file, 'spec-rows/x.json exists');
  const data = JSON.parse(file);
  assert.deepEqual(data, {
    slug: 'x',
    fingerprint: rowsFingerprint(text),
    acs: {
      'AC-3': {
        columns: ['quem', 'estado', 'esperado: status'],
        rows: [
          { ex: 'a', quem: 'dono', estado: 'aberto', 'esperado: status': '200' },
          { ex: 'b', quem: 'outra conta', estado: 'aberto', 'esperado: status': '403' },
          { ex: 'c', quem: 'dono', estado: '`x | y`', 'esperado: status': '400' },
        ],
      },
      'AC-2': {
        columns: ['entrada', 'esperado'],
        rows: [
          { ex: 'a', entrada: 'um', esperado: 'sim' },
          { ex: 'b', entrada: 'dois', esperado: 'não' },
        ],
      },
    },
  });
  assert.match(data.fingerprint, /^[0-9a-f]{64}$/);
  // Canonical form: key order, 2-space JSON, final newline.
  assert.deepEqual(Object.keys(data), ['slug', 'fingerprint', 'acs']);
  assert.deepEqual(Object.keys(data.acs), ['AC-3', 'AC-2'], 'ACs in the order of the doc');
  assert.deepEqual(Object.keys(data.acs['AC-3'].rows[1]), ['ex', 'quem', 'estado', 'esperado: status']);
  assert.equal(file, JSON.stringify(data, null, 2) + '\n');
  rmSync(root, { recursive: true, force: true });
});

test('AC-21: a row cited in ## Linhas contestadas gets contestada = its reason; no other row has the key', () => {
  const text = doc({ specs: SPECS, contestadas: [`- \`AC-3.b\` — ${MOTIVO}`] });
  const { root } = item(text);
  ok(rows(root, 'gen'), 'gen');
  const data = JSON.parse(rowsFile(root));
  const [a, b, c] = data.acs['AC-3'].rows;
  assert.equal(b.contestada, MOTIVO);
  assert.deepEqual(Object.keys(b).slice(0, 4), ['ex', 'quem', 'estado', 'esperado: status'], 'ex first, then the columns');
  for (const row of [a, c, ...data.acs['AC-2'].rows]) assert.ok(!('contestada' in row), JSON.stringify(row));
  // The contested row of AC-3 is `b`; AC-2 has a `b` too and keeps it clean.
  assert.deepEqual(data.acs['AC-2'].rows[1], { ex: 'b', entrada: 'dois', esperado: 'não' });
  rmSync(root, { recursive: true, force: true });
});

test('AC-21: gen is deterministic — the same doc gives the same bytes, run twice and in another tree', () => {
  const text = doc({ specs: SPECS, contestadas: [`- \`AC-3.b\` — ${MOTIVO}`] });
  const one = item(text);
  ok(rows(one.root, 'gen'), 'gen');
  const first = read(one.root, ROWS_FILE);
  assert.ok(first, 'spec-rows/x.json exists');
  ok(rows(one.root, 'gen'), 'gen again');
  assert.equal(read(one.root, ROWS_FILE), first);

  const two = item(text);
  ok(rows(two.root, 'gen'), 'gen in another tree');
  assert.equal(read(two.root, ROWS_FILE), first);

  // …and a different doc gives different bytes.
  write(one.root, one.docPath, text.replace('| a | um | sim |', '| a | um | talvez |'));
  ok(rows(one.root, 'gen'), 'gen after an edit');
  assert.notEqual(read(one.root, ROWS_FILE), first);
  rmSync(one.root, { recursive: true, force: true });
  rmSync(two.root, { recursive: true, force: true });
});

// --- AC-22: check ------------------------------------------------------------

// The generated file; a missing one fails as an assertion.
function rowsFile(root) {
  const file = read(root, ROWS_FILE);
  assert.ok(file, 'spec-rows/x.json exists');
  return file;
}

function checked(root) {
  const r = rows(root, 'check');
  assert.ok(r.json && typeof r.json.ok === 'boolean' && Array.isArray(r.json.problems), `check prints { ok, problems }: ${r.stdout}${r.stderr}`);
  return r;
}
function assertClean(r) {
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(r.json, { ok: true, problems: [] });
}
function assertDrift(r) {
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.equal(r.json.ok, false);
  assert.ok(r.json.problems.length > 0, 'the problem is listed');
}

test('AC-22.a: check exits 0 when the file is what gen would write', () => {
  const { root } = item(doc({ specs: SPECS, contestadas: [`- \`AC-3.b\` — ${MOTIVO}`] }));
  ok(rows(root, 'gen'), 'gen');
  assertClean(checked(root));
  rmSync(root, { recursive: true, force: true });
});

test('AC-22.b: check exits 1 when a cell was edited in the JSON', () => {
  const { root } = item(doc({ specs: SPECS }));
  ok(rows(root, 'gen'), 'gen');
  const file = read(root, ROWS_FILE);
  assert.ok(file && file.includes('"403"'), 'the generated file carries the cell');
  write(root, ROWS_FILE, file.replace('"403"', '"200"'));
  assertDrift(checked(root));
  rmSync(root, { recursive: true, force: true });
});

test('AC-22.b: check exits 1 when the doc moved on after gen, and 0 again after a new gen', () => {
  const text = doc({ specs: SPECS });
  const { root, docPath } = item(text);
  ok(rows(root, 'gen'), 'gen');
  write(root, docPath, text.replace('| a | um | sim |', '| a | um | talvez |'));
  assertDrift(checked(root));
  ok(rows(root, 'gen'), 'gen again');
  assertClean(checked(root));
  rmSync(root, { recursive: true, force: true });
});

test('AC-22.c: check exits 1 when the file is missing and the doc has a table', () => {
  const { root } = item(doc({ specs: SPECS }));
  assert.equal(existsSync(join(root, ROWS_FILE)), false);
  assertDrift(checked(root));
  assert.equal(existsSync(join(root, ROWS_FILE)), false, 'check never writes the file');
  rmSync(root, { recursive: true, force: true });
});

test('AC-22.d: check exits 0 when the doc has no table at all and the file is missing', () => {
  const { root } = item(doc({ specs: [ac(1, SEM_TABELA), '', ac(2, SEM_TABELA)] }));
  assert.equal(existsSync(join(root, ROWS_FILE)), false);
  assertClean(checked(root));
  rmSync(root, { recursive: true, force: true });
});

test('AC-22.e: check exits 1 when ## Linhas contestadas cites a row that does not exist', () => {
  const specs = [ac(9), ...T2];
  const { root, docPath } = item(doc({ specs }));
  ok(rows(root, 'gen'), 'gen');
  assertClean(checked(root));
  write(root, docPath, doc({ specs, contestadas: ['- `AC-9.z` — linha que não existe'] }));
  rows(root, 'gen');
  const r = checked(root);
  assertDrift(r);
  assert.match(JSON.stringify(r.json.problems), /AC-9\.z|"z"/, 'the problem names the missing row');
  rmSync(root, { recursive: true, force: true });
});

// --- AC-24: the loader -------------------------------------------------------

const HAND_FILE =
  JSON.stringify(
    {
      slug: 'x',
      fingerprint: 'f'.repeat(64),
      acs: {
        'AC-3': {
          columns: ['quem', 'esperado: status'],
          rows: [
            { ex: 'a', quem: 'dono', 'esperado: status': '200' },
            { ex: 'b', quem: 'outra conta', 'esperado: status': '403', contestada: MOTIVO },
            { ex: 'c', quem: 'ninguém', 'esperado: status': '401' },
          ],
        },
        'AC-5': {
          columns: ['esperado'],
          rows: [{ ex: 'a', esperado: 'sim', contestada: 'sem saída' }],
        },
      },
    },
    null,
    2,
  ) + '\n';

function loaderRepo() {
  const root = repo();
  write(root, ROWS_FILE, HAND_FILE);
  return root;
}

test('AC-24: specRows(slug, ac) returns the rows of that AC that are not contested, in order', () => {
  const root = loaderRepo();
  const out = load(root, 'x', ['AC-3', 'AC-5']);
  assert.equal(out['AC-3'].error, undefined);
  assert.deepEqual(out['AC-3'].rows, [
    { ex: 'a', quem: 'dono', 'esperado: status': '200' },
    { ex: 'c', quem: 'ninguém', 'esperado: status': '401' },
  ]);
  assert.equal(out['AC-5'].error, undefined, 'an AC whose rows are all contested is known: no error');
  assert.deepEqual(out['AC-5'].rows, []);
  rmSync(root, { recursive: true, force: true });
});

test('AC-24: an unknown AC throws an Error whose message carries `spec-rows:`', () => {
  const root = loaderRepo();
  const out = load(root, 'x', ['AC-4', 'AC-33', 'ac-3']);
  for (const id of ['AC-4', 'AC-33', 'ac-3']) {
    assert.equal(out[id].rows, undefined, `${id} returns nothing`);
    assert.equal(out[id].isError, true);
    assert.match(out[id].error, /spec-rows:/);
  }
  rmSync(root, { recursive: true, force: true });
});

test('AC-24: an unknown slug throws an Error whose message carries `spec-rows:`', () => {
  const root = loaderRepo();
  const out = load(root, 'outro-slug', ['AC-3']);
  assert.equal(out['AC-3'].rows, undefined);
  assert.equal(out['AC-3'].isError, true);
  assert.match(out['AC-3'].error, /spec-rows:/);
  rmSync(root, { recursive: true, force: true });
});

// --- R-1: specRows = parseExamples minus the contested rows ------------------
// fast-check is not installed at the repo root: a seeded generator stands in.

function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}
const pick = (rand, list) => list[Math.floor(rand() * list.length)];
const WORDS = ['um', 'dois', 'conta A', 'vazio', '`null`', 'x \\| y', 'sem permissão', '200', 'recusa', 'não'];

function randomCase(rand) {
  const specs = [];
  const contested = [];
  const tabled = [];
  const nAcs = 1 + Math.floor(rand() * 4);
  for (let n = 1; n <= nAcs; n++) {
    if (rand() < 0.2) {
      specs.push(ac(n, SEM_TABELA), '');
      continue;
    }
    const cols = ['ex', ...['entrada', 'quem', 'estado'].slice(0, 1 + Math.floor(rand() * 3)), 'esperado'];
    const nRows = 1 + Math.floor(rand() * 5);
    const body = [];
    for (let r = 0; r < nRows; r++) {
      const ex = String.fromCharCode(97 + r);
      body.push([ex, ...cols.slice(1).map(() => pick(rand, WORDS))]);
      if (rand() < 0.3) contested.push({ ac: `AC-${n}`, ex });
    }
    if (rand() < 0.3) specs.push(`### Parte ${n}`, '');
    specs.push(ac(n), ...table(cols, body));
    tabled.push(`AC-${n}`);
  }
  const contestadas = contested.length ? contested.map((c) => `- \`${c.ac}.${c.ex}\` — ${pick(rand, WORDS)}`) : null;
  return { text: doc({ specs, contestadas }), contested, tabled };
}

test('R-1: for every doc and every AC with a table, specRows = the parseExamples rows minus the contested ones, in doc order', () => {
  const rand = rng(424242);
  const root = repo();
  const docPath = startItem(root, doc({ specs: [ac(1, SEM_TABELA)] }));
  let compared = 0;
  let dropped = 0;
  for (let i = 0; i < 25; i++) {
    const c = randomCase(rand);
    write(root, docPath, c.text);
    ok(rows(root, 'gen'), `gen (case ${i})`);
    const parsed = parseExamples(c.text);
    const list = Array.isArray(parsed) ? parsed : Object.values(parsed);
    assert.deepEqual(list.map((e) => e.ac), c.tabled, `case ${i}: parseExamples sees every table\n${c.text}`);
    const got = c.tabled.length ? load(root, 'x', c.tabled) : {};
    for (const entry of list) {
      const out = new Set(c.contested.filter((x) => x.ac === entry.ac).map((x) => x.ex));
      const expected = entry.rows.filter((row) => !out.has(row.ex));
      assert.equal(got[entry.ac].error, undefined, `case ${i} ${entry.ac}`);
      assert.deepEqual(got[entry.ac].rows, expected, `case ${i} ${entry.ac}\n${c.text}`);
      compared += 1;
      dropped += entry.rows.length - expected.length;
    }
  }
  assert.ok(compared >= 25, `the generator produced tables (${compared})`);
  assert.ok(dropped > 0, 'the generator contested some rows');
  rmSync(root, { recursive: true, force: true });
});

// --- AC-25: runners ----------------------------------------------------------

// A test file of the item, the way the test-writer writes a table runner.
function runnerFile({ call = "specRows('x', 'AC-3')", cites = ['esperado', 'esperado: status'] } = {}) {
  return [
    "import { test } from 'node:test';",
    "import assert from 'node:assert/strict';",
    "import { createRequire } from 'node:module';",
    "import { decide } from './decide.mjs';",
    "const { specRows } = createRequire(import.meta.url)('../spec-rows/load.cjs');",
    call ? `const ROWS = ${call};` : 'const ROWS = [{ ex: "a", entrada: "um" }];',
    'for (const row of ROWS) {',
    '  test(`AC-3.${row.ex}: decides the row`, () => {',
    '    const got = decide(row.entrada);',
    ...cites.map((c, i) => `    assert.equal(String(got[${i}]), row[${JSON.stringify(c).replace(/"/g, "'")}]);`),
    '    assert.ok(got);',
    '  });',
    '}',
    '',
  ].join('\n');
}
const DECIDE_STUB = "// @pipeline-stub\nexport function decide() {\n  throw new Error('NotImplemented: decide');\n}\n";

const T_RUN = table(['ex', 'entrada', 'esperado', 'esperado: status'], [
  ['a', 'um', 'sim', '200'],
  ['b', 'dois', 'não', '403'],
]);
const RUN_SPECS = [ac(3), ...T_RUN, ac(4, SEM_TABELA)];

function runnersRepo(testFile, { contestadas = null } = {}) {
  const { root } = item(doc({ specs: RUN_SPECS, contestadas }));
  ok(rows(root, 'gen'), 'gen');
  write(root, 'lib/decide.mjs', DECIDE_STUB);
  if (testFile) write(root, 'lib/ac3.test.mjs', testFile);
  return root;
}
function runners(root) {
  const r = rows(root, 'runners');
  assert.ok(r.json && typeof r.json.ok === 'boolean' && Array.isArray(r.json.problems), `runners prints { ok, problems }: ${r.stdout}${r.stderr}`);
  return r;
}
function assertRunnerProblem(r) {
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.equal(r.json.ok, false);
  const text = JSON.stringify(r.json.problems);
  assert.match(text, /AC-3\b/, 'the problem names the AC');
  assert.doesNotMatch(text, /AC-4\b/, 'a Sem tabela AC is left out');
}

test('AC-25.a: a test file that calls specRows(slug, AC) and cites every esperado* column is no problem', () => {
  const root = runnersRepo(runnerFile());
  const r = runners(root);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(r.json, { ok: true, problems: [] }, 'AC-4 is Sem tabela and needs no runner');
  rmSync(root, { recursive: true, force: true });
});

test('AC-25.b: a test file that names the AC in its title but never calls specRows is a problem', () => {
  const root = runnersRepo(runnerFile({ call: null }));
  assertRunnerProblem(runners(root));
  rmSync(root, { recursive: true, force: true });
});

test('AC-25.b: no test file at all, another slug or another AC in the call are problems too', () => {
  const none = runnersRepo(null);
  assertRunnerProblem(runners(none));
  const otherSlug = runnersRepo(runnerFile({ call: "specRows('y', 'AC-3')" }));
  assertRunnerProblem(runners(otherSlug));
  const otherAc = runnersRepo(runnerFile({ call: "specRows('x', 'AC-30')" }));
  assertRunnerProblem(runners(otherAc));
  for (const root of [none, otherSlug, otherAc]) rmSync(root, { recursive: true, force: true });
});

test('AC-25.c: a runner that calls specRows but never cites the column `esperado: status` is a problem', () => {
  const root = runnersRepo(runnerFile({ cites: ['esperado'] }));
  assertRunnerProblem(runners(root));
  // The other esperado* column missing is a problem just the same.
  const other = runnersRepo(runnerFile({ cites: ['esperado: status'] }));
  assertRunnerProblem(runners(other));
  rmSync(root, { recursive: true, force: true });
  rmSync(other, { recursive: true, force: true });
});

test('AC-25.d: an AC whose rows are all contested still needs its runner', () => {
  const contestadas = ['- `AC-3.a` — contradiz o texto do critério', '- `AC-3.b` — contradiz o texto do critério'];
  const without = runnersRepo(runnerFile({ call: null }), { contestadas });
  assertRunnerProblem(runners(without));
  const withRunner = runnersRepo(runnerFile(), { contestadas });
  const r = runners(withRunner);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(r.json, { ok: true, problems: [] });
  rmSync(without, { recursive: true, force: true });
  rmSync(withRunner, { recursive: true, force: true });
});

// --- AC-3: wf stage tests refuses a spec whose examples have problems --------

test('AC-3: stage tests of a /feature and of a /fix refuses while checkExamples has a problem, and cites the AC', () => {
  for (const type of ['feature', 'fix']) {
    const root = repo();
    startItem(root, doc({ specs: [ac(1), ...T2, ac(2)] }), type);
    const r = wf(root, ['stage', 'tests']);
    assert.equal(r.status, 1, `${type}: ${r.stdout}`);
    assert.match(r.stderr, /\bAC-2\b/, `${type}: the AC without a table is cited`);
    assert.doesNotMatch(r.stderr, /\bAC-1\b/, `${type}: the AC with a valid table is not`);
    assert.equal(JSON.parse(read(root, '.claude/state/current.json')).stage, 'specs', `${type}: the stage did not move`);
    rmSync(root, { recursive: true, force: true });
  }
});

test('AC-3: an invalid table is refused the same way; a /hotfix (which starts in tests) is not held to tables', () => {
  const root = repo();
  const dup = table(['ex', 'entrada', 'esperado'], [
    ['a', 'um', 'sim'],
    ['a', 'dois', 'não'],
  ]);
  startItem(root, doc({ specs: [ac(1), ...T2, ac(7), ...dup] }));
  const r = wf(root, ['stage', 'tests']);
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stderr, /\bAC-7\b/);
  assert.doesNotMatch(r.stderr, /\bAC-1\b/);
  rmSync(root, { recursive: true, force: true });

  const hot = repo();
  const started = ok(wf(hot, ['start', 'x', 'hotfix', 'small']), 'hotfix start');
  assert.equal(started.json.stage, 'tests');
  write(hot, started.json.artifacts.doc, doc({ specs: [ac(1), '', ac(2)] }));
  ok(wf(hot, ['stage', 'implementation', '--no-red-check', 'fixture without tests']), 'hotfix stage implementation');
  rmSync(hot, { recursive: true, force: true });
});

// --- AC-23 / AC-25: stage implementation and the mechanic --------------------

const LINK = 'https://claude.ai/public/artifacts/0f1e2d3c-spec';

// Walk a /feature from specs to tests the way the new flow demands: the spec
// page is linked, the user answered the exact question, `stage tests` wrote
// the rows file.
function testsStageRepo() {
  const root = repo();
  startItem(root, doc({ specs: RUN_SPECS, extra: ['## Spec publicada', `- ${LINK}`, ''] }));
  const q = ok(wf(root, ['spec-question']), 'wf spec-question').json;
  const questions = [{ question: q.question, header: 'Spec', options: [{ label: q.approve }, { label: q.reject }], multiSelect: false }];
  const h = hook(root, 'answer-gate.mjs', {
    hook_event_name: 'PostToolUse',
    tool_name: 'AskUserQuestion',
    session_id: 's-1',
    tool_input: { questions },
    tool_response: { questions, answers: { [q.question]: q.approve } },
  });
  assert.equal(h.status, 0, h.stderr);
  ok(wf(root, ['stage', 'tests']), 'wf stage tests');
  assert.ok(read(root, ROWS_FILE), 'stage tests generated spec-rows/x.json');
  write(root, 'lib/decide.mjs', DECIDE_STUB);
  return root;
}
const toImplementation = (root) => wf(root, ['stage', 'implementation', '--no-red-check', 'fixture: the runner is not run here']);

test('AC-23 AC-25: stage implementation opens when the rows file matches the doc and every table has its runner', () => {
  const root = testsStageRepo();
  write(root, 'lib/ac3.test.mjs', runnerFile());
  // agent-split-token-cut AC-7: the move also needs the test-writer's run plan.
  recordLots((args) => wf(root, args), 'test-writer', doc({ specs: RUN_SPECS, extra: ['## Spec publicada', `- ${LINK}`, ''] }));
  ok(toImplementation(root), 'wf stage implementation');
  assert.equal(JSON.parse(read(root, '.claude/state/current.json')).stage, 'implementation');
  rmSync(root, { recursive: true, force: true });
});

test('AC-23: stage implementation refuses when spec-rows check fails (a cell edited in the JSON)', () => {
  const root = testsStageRepo();
  write(root, 'lib/ac3.test.mjs', runnerFile());
  write(root, ROWS_FILE, rowsFile(root).replace('"403"', '"200"'));
  const r = toImplementation(root);
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stderr, /spec-rows/);
  assert.equal(JSON.parse(read(root, '.claude/state/current.json')).stage, 'tests');
  rmSync(root, { recursive: true, force: true });
});

test('AC-25: stage implementation refuses when a table has no runner, and names the AC', () => {
  const root = testsStageRepo();
  write(root, 'lib/ac3.test.mjs', runnerFile({ call: null }));
  const r = toImplementation(root);
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stderr, /\bAC-3\b/);
  assert.equal(JSON.parse(read(root, '.claude/state/current.json')).stage, 'tests');
  rmSync(root, { recursive: true, force: true });
});

function mechanic(root) {
  const r = spawnSync('node', [join(root, '.claude', 'hooks', 'gate-mechanic.mjs'), '--scope', 'specific'], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, CLAUDE_CODE_SESSION_ID: 's-1', CLAUDE_CODE_CHILD_SESSION: '', ...strykerEnv(root) },
  });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

test('AC-23: the mechanic runs spec-rows check — a drifted file is `Spec rows: drift` in the FACTS and a non-zero exit', () => {
  const { root } = item(doc({ specs: SPECS }));
  ok(rows(root, 'gen'), 'gen');
  const clean = mechanic(root);
  assert.equal(clean.status, 0, `a matching file is no mechanical failure: ${clean.stdout}${clean.stderr}`);
  assert.doesNotMatch(clean.stdout, /Spec rows: drift/);

  write(root, ROWS_FILE, rowsFile(root).replace('"403"', '"200"'));
  const drift = mechanic(root);
  assert.match(drift.stdout, /Spec rows: drift/);
  assert.notEqual(drift.status, 0, 'drift is a mechanical failure');
  rmSync(root, { recursive: true, force: true });
});
