// Feature docs-open-knowledge-format — what the migration means for the rest
// of the repository: the pipeline's doc readers see a migrated doc as before
// (AC-24), the agent-facing files point at index.md (AC-25) and the real docs/
// is structurally valid with nothing broken (AC-27, AC-28, cut to the gate's
// scope by item 2 — see below).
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
  block,
  cli,
  code,
  drop,
  get,
  migrate,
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
const a24 = AC24.find((r) => r.ex === 'a')['fixture doc'];
const H1 = spans(a24).find((x) => x.startsWith('# '));
const SECTIONS = spans(a24).filter((x) => x.startsWith('## '));
const N_ACS = Number(/\((\d+) ACs\)/.exec(a24)[1]);

// `D`: the item doc of row a, with or without its `## Interface`.
function docD({ withInterface = true } = {}) {
  const acs = [];
  for (let i = 1; i <= N_ACS; i++) {
    acs.push(`- [ ] **AC-${i}** — Criterion ${i}. · **Failure:** breaks ${i}.`, '');
    if (i === 1) acs.push('  | ex | input | expected: output |', '  |---|---|---|', '  | a | `1` | `2` |', '');
  }
  const [spec, rules, iface] = SECTIONS;
  return [
    H1,
    '',
    '**Goal / user value:** synthetic example.',
    '',
    spec,
    '',
    ...acs,
    rules,
    '',
    '- A rule without an identifier.',
    '',
    ...(withInterface ? [iface, '', '- new: `example`', ''] : []),
    '## Notes',
    '',
    'End.',
    '',
  ].join('\n');
}

// `D'`: D run through the migration (with `fmLine` already in its frontmatter).
async function migrated(d, fmLine) {
  const { base, root } = tmpBundle();
  try {
    const rel = 'features/2026-01-02-example.md';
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
  test(`AC-24.${row.ex}: ${row.reader} on ${row['fixture doc']} → ${row['expected']}`, async () => {
    const cell = row['fixture doc'];
    const reader = row.reader;
    const want = row['expected'];
    const withInterface = !/without the `## Interface` section/.test(cell);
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
    if (/equal to/.test(want)) {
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
// table marks `no`, this row's `cites` expectation no longer holds and is not
// asserted; the INDEX.md / README.md counts still are.
const NO_INDEX_CITE = new Set(
  specRows('token-diet', 'AC-23')
    .filter((r) => r['expected: cites `docs/knowledge/index.md`'].trim() === 'no')
    .map((r) => code(r.file)),
);

// Row a reads the source repository's own CLAUDE.md, which this repository
// does not have.
for (const row of specRows('docs-open-knowledge-format', 'AC-25').filter((r) => r.ex !== 'a')) {
  test(`AC-25.${row.ex}: ${row.file} cites ${row['expected: cites']}, no INDEX.md / README.md`, () => {
    const file = code(row.file);
    const text = readSource(file);
    assert.equal(count(text, 'INDEX.md'), Number(code(row['expected: occurrences of `INDEX.md`'])), 'INDEX.md occurrences');
    assert.equal(count(text, 'README.md'), Number(code(row['expected: occurrences of `README.md`'])), 'README.md occurrences');
    if (NO_INDEX_CITE.has(file) && code(row['expected: cites']) === 'docs/knowledge/index.md') return;
    assert.ok(text.includes(code(row['expected: cites'])), `cites ${code(row['expected: cites'])}`);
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
