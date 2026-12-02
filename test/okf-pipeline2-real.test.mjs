// Feature pipeline-escreve-okf — the repository's own docs/ and instructions
// at the item's final commit: the bundle in the gate's cut (AC-20), templates,
// protocol and skills (AC-21) and agents (AC-22).
// Run: node --test .claude/hooks/okf-pipeline2-real.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { protocolText } from './protocol-slices.mjs';
import { CHECK, MIGRATE, REPO, cli, code, readFm, report, specRows } from './okf-pipeline2-kit.test.mjs';

const read = (rel) => {
  const abs = join(REPO, rel);
  assert.ok(existsSync(abs), `${rel} exists`);
  return readFileSync(abs, 'utf8');
};
// Feature token-diet (AC-9) moved the text of pipeline.md and gate.md word
// for word into the protocol slices: a row naming either file reads the whole
// protocol (`protocolText`), every assertion unchanged.
const PROTOCOL_FILES = ['.claude/skills/_pipeline/pipeline.md', '.claude/skills/_pipeline/gate.md'];
const readSource = (rel) => (PROTOCOL_FILES.includes(rel) ? protocolText(REPO) : read(rel));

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
    const file = code(row.file);
    const want = row['expected: contains'];
    test(`${ac}.${row.ex}: ${file} contains ${want}`, () => {
      const text = readSource(file);
      if (/^frontmatter with `type: (\w+)`/.test(want)) assert.equal(readFm(text)?.data.type, /`type: (\w+)`/.exec(want)[1]);
      else assert.ok(text.includes(code(want)), `${file} contains ${code(want)}`);
    });
  }
}
