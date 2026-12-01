// Feature docs-open-knowledge-format — what the migration means for the rest
// of the repository: the pipeline's doc readers see a migrated doc as before
// (AC-24), the agent-facing files point at index.md (AC-25), the real docs/ is
// structurally valid with no real data left to anonymize (AC-27, AC-28, cut
// to the gate's scope by item 2 — see below), the okf.md
// card (AC-29) and the suites that read docs/ (AC-30).
// Run: node --test .claude/hooks/okf-pipeline.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { extractSpec } from './spec-extract.mjs';
import { docSection } from './state.mjs';
import { rowsFingerprint } from './spec-rows.mjs';
import { specAcIds } from './red-check.mjs';
import { protocolText } from './protocol-slices.mjs';
import {
  CHECK,
  HOOKS,
  MIGRATE,
  REPO,
  TYPES,
  block,
  cli,
  code,
  drop,
  get,
  migrate,
  okfCheck,
  put,
  readFm,
  report,
  specRows,
  spans,
  tmpBundle,
} from './okf-kit.test.mjs';

const readRepo = (rel) => {
  assert.equal(existsSync(join(REPO, rel)), true, `${rel} exists`);
  return readFileSync(join(REPO, rel), 'utf8');
};
const count = (text, needle) => text.split(needle).length - 1;

// ------------------------------------------------------------------- AC-24

const AC24 = specRows('docs-open-knowledge-format', 'AC-24');
const a24 = AC24.find((r) => r.ex === 'a')['doc de fixture'];
const H1 = spans(a24).find((x) => x.startsWith('# '));
const SECTIONS = spans(a24).filter((x) => x.startsWith('## '));
const N_ACS = Number(/\((\d+) ACs\)/.exec(a24)[1]);

// `D`: the item doc of row a, with or without its `## Interface`.
function docD({ withInterface = true } = {}) {
  const acs = [];
  for (let i = 1; i <= N_ACS; i++) {
    acs.push(`- [ ] **AC-${i}** — Critério ${i}. · **Falha:** quebra ${i}.`, '');
    if (i === 1) acs.push('  | ex | entrada | esperado: saída |', '  |---|---|---|', '  | a | `1` | `2` |', '');
  }
  const [spec, regras, iface] = SECTIONS;
  return [
    H1,
    '',
    '**Objetivo / valor para o usuário:** exemplo sintético.',
    '',
    spec,
    '',
    ...acs,
    regras,
    '',
    '- Uma regra sem identificador.',
    '',
    ...(withInterface ? [iface, '', '- novo: `exemplo`', ''] : []),
    '## Notas',
    '',
    'Fim.',
    '',
  ].join('\n');
}

// `D'`: D run through the migration (with `fmLine` already in its frontmatter).
async function migrated(d, fmLine) {
  const { base, root } = tmpBundle();
  try {
    const rel = 'features/2026-01-02-exemplo.md';
    put(root, rel, (fmLine ? block([fmLine]) : '') + d);
    await migrate(root);
    const text = get(root, rel);
    assert.ok(readFm(text), `D' opens with a frontmatter:\n${text.slice(0, 200)}`);
    return text;
  } finally {
    drop(base);
  }
}

// `node .claude/hooks/summary-facts.mjs --doc <file>` → the `title` field.
function summaryTitle(docText) {
  const { base } = tmpBundle();
  try {
    const file = put(base, 'doc.md', docText);
    const r = spawnSync(process.execPath, [join(HOOKS, 'summary-facts.mjs'), '--doc', relative(REPO, file)], {
      cwd: REPO,
      encoding: 'utf8',
      timeout: 120000,
    });
    try {
      return JSON.parse(r.stdout).title;
    } catch {
      return assert.fail(`summary-facts printed no JSON: ${r.stdout.slice(0, 200)} ${r.stderr.slice(0, 200)}`);
    }
  } finally {
    drop(base);
  }
}

for (const row of AC24) {
  test(`AC-24.${row.ex}: ${row.leitor} on ${row['doc de fixture']} → ${row['esperado']}`, async () => {
    const cell = row['doc de fixture'];
    const reader = row.leitor;
    const want = row['esperado'];
    const withInterface = !/sem a seção/.test(cell);
    const fmLine = spans(cell).find((x) => /^[a-z]+: /.test(x));
    const d = docD({ withInterface });
    const dPrime = await migrated(d, fmLine);
    const section = /"([^"]+)"/.exec(reader)?.[1];
    const read = (doc) => {
      if (/extractSpec/.test(reader)) return extractSpec(doc);
      if (/docSection/.test(reader)) return docSection(doc, section);
      if (/rowsFingerprint/.test(reader)) return rowsFingerprint(doc);
      if (/specAcIds/.test(reader)) return specAcIds(doc);
      if (/summary-facts/.test(reader)) return summaryTitle(doc);
      return assert.fail(`AC-24.${row.ex}: unknown reader ${reader}`);
    };
    if (/igual/.test(want)) {
      assert.deepEqual(read(dPrime), read(docD({ withInterface })));
      return;
    }
    const expected = code(want);
    if (expected === 'null') assert.equal(read(dPrime), null);
    else if (expected.startsWith('[')) assert.deepEqual(read(dPrime), JSON.parse(expected));
    else assert.equal(read(dPrime), expected);
  });
}

// ------------------------------------------------------------------- AC-25

// Feature token-diet (AC-9) moved the text of pipeline.md and gate.md word
// for word into the protocol slices: a row naming either file reads the whole
// protocol (`protocolText`), every assertion unchanged.
const PROTOCOL_FILES = ['.claude/skills/_pipeline/pipeline.md', '.claude/skills/_pipeline/gate.md'];
const readSource = (rel) => (PROTOCOL_FILES.includes(rel) ? protocolText(REPO) : readRepo(rel));

// Feature token-diet AC-23 (approved later) forbids some agents to cite
// docs/knowledge/index.md — their brief names the cards. For the files its
// table marks `não`, this row's `cita` expectation no longer holds and is not
// asserted; the INDEX.md / README.md counts still are.
const NO_INDEX_CITE = new Set(
  specRows('token-diet', 'AC-23')
    .filter((r) => r['esperado: cita `docs/knowledge/index.md`'].trim() === 'não')
    .map((r) => code(r.arquivo)),
);

for (const row of specRows('docs-open-knowledge-format', 'AC-25')) {
  test(`AC-25.${row.ex}: ${row.arquivo} cites ${row['esperado: cita']}, no INDEX.md / README.md`, () => {
    const file = code(row.arquivo);
    const text = readSource(file);
    assert.equal(count(text, 'INDEX.md'), Number(code(row['esperado: ocorrências de `INDEX.md`'])), 'INDEX.md occurrences');
    assert.equal(count(text, 'README.md'), Number(code(row['esperado: ocorrências de `README.md`'])), 'README.md occurrences');
    if (NO_INDEX_CITE.has(file) && code(row['esperado: cita']) === 'docs/knowledge/index.md') return;
    assert.ok(text.includes(code(row['esperado: cita'])), `cites ${code(row['esperado: cita'])}`);
  });
}

// ------------------------------------------------------------------- AC-26
// The readCard helpers are pinned by server/src/read-card.docs.spec.ts and
// socket/src/read-card.docs.spec.ts.

// AC-27 and AC-28 are permanent tests over the real docs/. Item 2
// (pipeline-escreve-okf, AC-20, user answer 8) cuts them to what the gate
// checks: okf-check --structure, and okf-migrate --check --anonymize with
// anonymized: [] and nothing broken, outside or invalid. The full fixed point
// (okf-check without flags, --check / --check --stamp with changed: 0) is
// enforced by `wf.mjs finish` (item 2, AC-17): mid-item, the seeded item doc
// is not in its index yet — the indexes are regenerated at `stage docs`.

// ------------------------------------------------------------------- AC-27

test('AC-27: okf-check --structure over the real docs/ exits 0 with ok: true', () => {
  const r = cli(CHECK, ['--structure'], { cwd: REPO });
  const out = report(r);
  assert.deepEqual(out.errors, [], 'no structure error in docs/');
  assert.equal(out.ok, true);
  assert.equal(r.status, 0);
});

// ------------------------------------------------------------------- AC-28

test('AC-28: okf-migrate --check over the real docs/ runs (exit 0 or 1) with nothing broken, outside or invalid', () => {
  const r = cli(MIGRATE, ['--check'], { cwd: REPO });
  const out = report(r);
  assert.ok([0, 1].includes(r.status), `exit 0 or 1 (1 = pending changes, checked by finish); got ${r.status}`);
  assert.deepEqual(out.broken, []);
  assert.deepEqual(out.outside, []);
  assert.deepEqual(out.invalid, []);
});

test('AC-28: okf-migrate --check --anonymize over the real docs/ anonymizes nothing and skips exactly the listed files that still hold data', async () => {
  const r = cli(MIGRATE, ['--check', '--anonymize'], { cwd: REPO });
  const out = report(r);
  assert.ok([0, 1].includes(r.status), `exit 0 or 1 (1 = pending changes, checked by finish); got ${r.status}`);
  assert.deepEqual(out.anonymized, []);
  assert.deepEqual(out.broken, []);
  assert.deepEqual(out.outside, []);
  assert.deepEqual(out.invalid, []);
  const { findPii } = await okfCheck();
  const allow = JSON.parse(readRepo('docs/.okf-pii-allow.json'));
  const expected = allow
    .map((e) => e.file)
    .filter((f) => findPii(readRepo(join('docs', f))).length > 0)
    .sort();
  assert.deepEqual(out.anonymizeSkipped, expected);
});

// ------------------------------------------------------------------- AC-29

for (const row of specRows('docs-open-knowledge-format', 'AC-29')) {
  test(`AC-29.${row.ex}: ${row.arquivo} contains ${row['esperado: contém']}`, () => {
    const text = readRepo(code(row.arquivo));
    const want = row['esperado: contém'];
    if (/^frontmatter com/.test(want)) {
      const [key, value] = code(want).split(': ');
      assert.equal(readFm(text)?.data[key], value, `frontmatter ${code(want)}`);
    } else if (/^link /.test(want)) {
      const target = code(want).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      assert.match(text, new RegExp(`\\]\\(${target}(#[^)]*)?\\)`));
    } else if (/vocabulário inteiro/.test(want)) {
      for (const t of TYPES) assert.ok(text.includes(t), `names the type ${t}`);
    } else {
      assert.ok(text.includes(code(want)), `contains ${code(want)}`);
    }
  });
}

// ------------------------------------------------------------------- AC-30

const run = (cmd, args, cwd) => {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const r = spawnSync(cmd, args, { cwd, env, encoding: 'utf8', timeout: 600000 });
  return { status: r.status, out: `${r.stdout ?? ''}\n${r.stderr ?? ''}`.slice(-2000) };
};

test('AC-30: after the migration the suites that read docs/ stay green', () => {
  // The migration is applied to the real docs/: the knowledge index and the
  // five card folders now open with index.md.
  assert.equal(existsSync(join(REPO, 'docs/knowledge/index.md')), true, 'docs/knowledge/index.md');
  assert.equal(existsSync(join(REPO, 'docs/knowledge/INDEX.md')), false, 'no docs/knowledge/INDEX.md');
  for (const card of ['contracts/rest-api', 'contracts/socket-events', 'modules/chat', 'modules/agentes', 'modules/calendar']) {
    assert.equal(existsSync(join(REPO, 'docs/knowledge', card, 'index.md')), true, `${card}/index.md`);
    assert.equal(existsSync(join(REPO, 'docs/knowledge', card, 'README.md')), false, `no ${card}/README.md`);
  }
  const suites = [
    ['frontend', ['npx', 'vitest', 'run', 'src/admin/contas-responsive.test.ts']],
    ['landing', ['npx', 'vitest', 'run', 'src/sections/Planos.test.tsx']],
    [
      'server',
      [
        'npx',
        'jest',
        'docs.spec',
        'precificacao-doc',
        'rename-usuario-vocabulario',
        'created-by-agent.contract',
        'swagger.acao',
        'call-events.consumer.reject-accept',
      ],
    ],
    ['socket', ['node', '--experimental-vm-modules', 'node_modules/jest/bin/jest.js', 'asyncapi', 'read-card']],
    ['.', ['node', '--test', '.claude/hooks/pl-docs.test.mjs', '.claude/hooks/heavy-docs.test.mjs']],
  ];
  for (const [dir, [cmd, ...args]] of suites) {
    const r = run(cmd, args, join(REPO, dir));
    assert.equal(r.status, 0, `${dir}: ${[cmd, ...args].join(' ')}\n${r.out}`);
  }
});
