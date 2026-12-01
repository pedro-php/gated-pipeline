// Feature pipeline-escreve-okf — the repository's own docs/ and instructions
// at the item's final commit: the exception list with `max` (AC-6), the new
// converted folders (AC-7), the bundle in the gate's cut (AC-20), templates,
// protocol and skills (AC-21), agents (AC-22), cards and CLAUDE.md (AC-23).
// Run: node --test .claude/hooks/okf-pipeline2-real.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { protocolText } from './protocol-slices.mjs';
import { CHECK, MIGRATE, REPO, cli, code, okfCheck, readFm, report, specRows } from './okf-pipeline2-kit.test.mjs';

const read = (rel) => {
  const abs = join(REPO, rel);
  assert.ok(existsSync(abs), `${rel} exists`);
  return readFileSync(abs, 'utf8');
};
const allowList = () => JSON.parse(read('docs/.okf-pii-allow.json'));
// Feature token-diet (AC-9) moved the text of pipeline.md and gate.md word
// for word into the protocol slices: a row naming either file reads the whole
// protocol (`protocolText`), every assertion unchanged.
const PROTOCOL_FILES = ['.claude/skills/_pipeline/pipeline.md', '.claude/skills/_pipeline/gate.md'];
const readSource = (rel) => (PROTOCOL_FILES.includes(rel) ? protocolText(REPO) : read(rel));

// ------------------------------------------------------------------- AC-6

for (const row of specRows('pipeline-escreve-okf', 'AC-6')) {
  const file = code(row['entrada de `docs/.okf-pii-allow.json`']);
  const listed = row['esperado: na lista'];
  const max = row['esperado: `max`'];
  test(`AC-6.${row.ex}: ${file} in docs/.okf-pii-allow.json → ${listed}, max ${max}`, async () => {
    const entry = allowList().find((e) => e.file === file);
    if (/^não/.test(listed.trim())) {
      assert.equal(entry, undefined, `${file} is not in the list`);
      return;
    }
    assert.ok(entry, `${file} is in the list`);
    if (/contagem de `findPii`/.test(max)) {
      const { findPii } = await okfCheck();
      assert.equal(entry.max, findPii(read(`docs/${file}`)).length, `max of ${file} is its findPii count`);
    }
  });
}

test('AC-6: every entry of docs/.okf-pii-allow.json has a max ≥ 1 equal to the findPii count of its doc', async () => {
  const { findPii } = await okfCheck();
  for (const e of allowList()) {
    assert.ok(Number.isInteger(e.max) && e.max >= 1, `${e.file}: max is an integer ≥ 1 (${e.max})`);
    assert.equal(e.max, findPii(read(`docs/${e.file}`)).length, `${e.file}: max = findPii count`);
  }
});

// ------------------------------------------------------------------- AC-7

for (const row of specRows('pipeline-escreve-okf', 'AC-7')) {
  const file = code(row.arquivo);
  test(`AC-7.${row.ex}: ${file} → type ${row['esperado: type']}, description ${row['esperado: description']}`, async () => {
    const fm = readFm(read(file));
    assert.ok(fm, `${file} opens with a frontmatter`);
    assert.equal(fm.data.type, code(row['esperado: type']));
    const want = row['esperado: description'];
    if (/`descriptionProblems` = `\[\]`/.test(want)) {
      const m = await okfCheck();
      assert.equal(typeof m.descriptionProblems, 'function', 'okf-check.mjs exports descriptionProblems()');
      assert.ok(typeof fm.data.description === 'string' && fm.data.description.trim(), `${file} has a description`);
      assert.deepEqual(m.descriptionProblems(fm.data.description), []);
    } else assert.equal(fm.data.description, code(want));
  });
}

test('AC-7: docs/reports/, docs/qa/, docs/reunions/ and docs/templates/ each have an index.md', () => {
  for (const folder of ['reports', 'qa', 'reunions', 'templates']) assert.ok(existsSync(join(REPO, 'docs', folder, 'index.md')), `docs/${folder}/index.md exists`);
});

// ------------------------------------------------------------------- AC-20

test('AC-20: the real docs/ passes okf-check --structure and --check --anonymize has nothing to anonymize', () => {
  const s = cli(CHECK, ['--structure'], { cwd: REPO });
  assert.equal(s.status, 0, `okf-check --structure exits 0: ${s.stdout.slice(0, 600)} ${s.stderr.slice(0, 300)}`);
  assert.equal(report(s).ok, true);
  const m = cli(MIGRATE, ['--check', '--anonymize'], { cwd: REPO });
  assert.ok(m.status === 0 || m.status === 1, `okf-migrate --check --anonymize runs: ${m.stderr.slice(0, 300)}`);
  const out = report(m);
  assert.deepEqual(out.anonymized, []);
  assert.deepEqual(out.broken, []);
  assert.deepEqual(out.outside, []);
  assert.deepEqual(out.invalid, []);
});

// ------------------------------------------------------------------- AC-21 / AC-22

for (const ac of ['AC-21', 'AC-22']) {
  const rows = ac === 'AC-21' ? specRows('pipeline-escreve-okf', 'AC-21') : specRows('pipeline-escreve-okf', 'AC-22');
  for (const row of rows) {
    const file = code(row.arquivo);
    const want = row['esperado: contém'];
    test(`${ac}.${row.ex}: ${file} contains ${want}`, () => {
      const text = readSource(file);
      if (/^frontmatter com `type: (\w+)`/.test(want)) assert.equal(readFm(text)?.data.type, /`type: (\w+)`/.exec(want)[1]);
      else assert.ok(text.includes(code(want)), `${file} contains ${code(want)}`);
    });
  }
}

// ------------------------------------------------------------------- AC-23

for (const row of specRows('pipeline-escreve-okf', 'AC-23')) {
  const file = code(row.arquivo);
  const want = row['esperado'];
  test(`AC-23.${row.ex}: ${file} → ${want}`, () => {
    const text = read(file);
    if (/^não contém/.test(want)) assert.ok(!text.includes(code(want)), `${file} lacks ${code(want)}`);
    else if (/^contém/.test(want)) assert.ok(text.includes(code(want)), `${file} has ${code(want)}`);
    else if (/bloco `mermaid` que contém `([^`]+)`/.test(want)) {
      const part = /que contém `([^`]+)`/.exec(want)[1];
      const blocks = [...text.matchAll(/```mermaid\n([\s\S]*?)```/g)].map((m) => m[1]);
      assert.ok(blocks.some((b) => b.includes(part)), `${file} has a mermaid block with ${part}`);
    } else if (/até (\d+) bytes/.test(want)) assert.ok(Buffer.byteLength(text) <= Number(/até (\d+) bytes/.exec(want)[1]), `${file} is ${Buffer.byteLength(text)} bytes`);
    else assert.fail(`AC-23.${row.ex}: no assertion for ${want}`);
  });
}
