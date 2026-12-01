// Fix test-weight-reduce — the two new mechanic checks: harnessHits (AC-5),
// mutantNameHits (AC-6) and their wiring into gate-mechanic's conventionGreps
// and mechanicFailed (AC-7). The approved example rows are the cases.
// Run: node --test .claude/hooks/test-weight-harness.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, posix } from 'node:path';

import { harnessHits, mutantNameHits } from './test-weight.mjs';
import { conventionGreps, mechanicFailed } from './gate-mechanic.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');

const text = (cell) => String(cell).replaceAll(' ⏎ ', '\n');
const list = (cell) => (/^\((nenhum|nenhuma|vazio)\)$/.test(String(cell).trim()) ? [] : String(cell).split(' · '));
const yes = (cell) => {
  assert.ok(cell === 'sim' || cell === 'não', `a yes/no cell: ${cell}`);
  return cell === 'sim';
};

const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

// ------------------------------------------------------------------- AC-5

// A registry cell `files=…; harness=…; forbid=…; strict=…` as one entry.
// Fields the cell does not name take neutral values: forbid [], strict false,
// and — an entry needs a harness — `<dir of files>/test-utils/harness.ts`.
function entryOf(cell) {
  const e = {};
  for (const part of String(cell).split('; ')) {
    const at = part.indexOf('=');
    assert.ok(at > 0, `registry field: ${part}`);
    e[part.slice(0, at)] = part.slice(at + 1);
  }
  assert.ok(e.files, `registry cell names files: ${cell}`);
  return {
    files: e.files,
    harness: e.harness ?? `${posix.dirname(e.files)}/test-utils/harness.ts`,
    forbid: e.forbid === undefined ? [] : [e.forbid],
    strict: e.strict === 'true',
  };
}

const AC5 = specRows('test-weight-reduce', 'AC-5');
const rowA = AC5.find((r) => r.ex === 'a');

// The registry text a row describes: its own cell, `igual a a` (row a's), or
// `igual a a, com <field>=<value>` (row a's with one field changed), or row
// a's registry with its JSON broken.
function registryText(cell) {
  if (/JSON quebrado/.test(cell)) return JSON.stringify([entryOf(rowA.registro)]).slice(0, -2);
  const same = /^igual a a(?:, com (\w+)=(.*))?$/.exec(cell);
  if (!same) return JSON.stringify([entryOf(cell)]);
  const e = entryOf(rowA.registro);
  if (same[1]) e[same[1]] = same[1] === 'forbid' ? [same[2]] : same[2];
  return JSON.stringify([e]);
}

// The files of the row's repository (path → text): the row's file, plus each
// harness its registry names — a harness exists unless its name says it does
// not (`nao-existe`). A broken registry names no harness: row a's is there.
function filesOf(row, registry) {
  let entries;
  try {
    entries = JSON.parse(registry);
  } catch {
    entries = [entryOf(rowA.registro)];
  }
  const files = {};
  for (const e of entries) if (!/nao-existe/.test(e.harness)) files[e.harness] = '';
  files[row.arquivo] = text(row['conteúdo']);
  return files;
}

for (const row of AC5) {
  const want = row['esperado: acertos'];
  test(`AC-5.${row.ex}: harnessHits(${row.arquivo}, ${row.registro}) → ${want}`, () => {
    const registry = registryText(row.registro);
    assert.deepEqual(harnessHits(filesOf(row, registry), registry), list(want));
  });
}

// ------------------------------------------------------------------- AC-6

for (const row of specRows('test-weight-reduce', 'AC-6')) {
  const hit = yes(row['esperado: acerto']);
  test(`AC-6.${row.ex}: mutantNameHits([${row.adicionado}]) ${hit ? 'flags' : 'passes'} it`, () => {
    const hits = mutantNameHits([row.adicionado]);
    assert.ok(Array.isArray(hits), 'mutantNameHits returns an array');
    if (hit) {
      assert.equal(hits.length, 1, JSON.stringify(hits));
      assert.ok(hits[0].includes(row.adicionado), `${hits[0]} names ${row.adicionado}`);
    } else assert.deepEqual(hits, []);
  });
}

// ------------------------------------------------------------------- AC-7

function git(root, args) {
  const r = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout;
}
function put(root, rel, content) {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), content);
}

// A clean registered module every fixture carries: its test imports the harness.
const OK_TEST = 'frontend/src/ok/Ok.test.tsx';
const OK_ENTRY = { files: 'frontend/src/ok/Ok*.test.tsx', harness: 'frontend/src/ok/test-utils/harness.tsx', forbid: [], strict: false };
// An old mutants file that is already on `development`: the item editing it is no hit.
const OLD_MUTANTS = 'server/src/old/a.mutants.spec.ts';

// A git root on `development` with `.claude/test-harness.json`, then a feature
// branch. `harness` hits `sem harness: <path>` become a tracked test at <path>
// that does not import its harness; `mutantNames` paths become test files the
// item added (lines in `added`, absent from development).
function ac7Root(harness, mutantNames) {
  const root = mkdtempSync(join(tmpdir(), 'tw-ac7-'));
  temps.push(root);
  git(root, ['init', '-q', '-b', 'development']);
  git(root, ['config', 'user.email', 't@t']);
  git(root, ['config', 'user.name', 't']);
  const entries = [OK_ENTRY];
  put(root, OK_ENTRY.harness, 'export const h = 1\n');
  put(root, OK_TEST, "import { h } from './test-utils/harness'\nit('ok', () => { expect(h).toBe(1) })\n");
  put(root, OLD_MUTANTS, "it('old', () => {})\n");
  for (const hit of harness) {
    const m = /^sem harness: (.+)$/.exec(hit);
    assert.ok(m, `AC-7 fixture: a harness hit this fixture can build: ${hit}`);
    const path = m[1];
    const harnessPath = `${posix.dirname(path)}/test-utils/harness.tsx`;
    entries.push({ files: path, harness: harnessPath, forbid: [], strict: false });
    put(root, harnessPath, 'export const h = 1\n');
    put(root, path, "import { render } from '@testing-library/react'\nit('x', () => {})\n");
  }
  put(root, '.claude/test-harness.json', JSON.stringify(entries, null, 2));
  git(root, ['add', '-A']);
  git(root, ['commit', '-qm', 'base']);
  git(root, ['checkout', '-qb', 'feature/x']);
  const added = [{ file: OLD_MUTANTS, line: 2, text: "it('old 2', () => {})" }];
  put(root, OLD_MUTANTS, "it('old', () => {})\nit('old 2', () => {})\n");
  for (const path of mutantNames) {
    const line = "it('kills a mutant', () => {})";
    put(root, path, `${line}\n`);
    added.push({ file: path, line: 1, text: line });
  }
  git(root, ['add', '-A']);
  git(root, ['commit', '-qm', 'item']);
  return { root, added };
}

// FACTS of a clean round; only `greps` comes from the fixture.
const cleanFacts = (greps) => ({
  scope: 'specific',
  round: 1,
  tier: 'reduced',
  axes: [],
  files: [],
  commands: [],
  greps,
  db: { run: false, reason: 'no repository changed' },
  weakened: 'clean',
  mutants: 'clean',
  specRows: 'clean',
  registry: 'clean',
  okfBundle: 'ok',
  lenses: [],
});

for (const row of specRows('test-weight-reduce', 'AC-7')) {
  const fails = yes(row['esperado: falha']);
  test(`AC-7.${row.ex}: harness ${row.harness}, mutantNames ${row.mutantNames} → mechanicFailed ${fails}`, () => {
    const harness = list(row.harness);
    const mutants = list(row.mutantNames);
    const { root, added } = ac7Root(harness, mutants);
    const greps = conventionGreps({ root, files: [], doc: '', tests: [], added });
    assert.deepEqual(greps.harness, harness, 'conventionGreps().harness');
    assert.ok(Array.isArray(greps.mutantNames), `conventionGreps().mutantNames is a list: ${JSON.stringify(greps.mutantNames)}`);
    assert.equal(greps.mutantNames.length, mutants.length, JSON.stringify(greps.mutantNames));
    for (const p of mutants) assert.ok(greps.mutantNames.some((h) => h.includes(p)), `${JSON.stringify(greps.mutantNames)} names ${p}`);
    assert.equal(mechanicFailed(cleanFacts(greps)), fails);
  });
}
