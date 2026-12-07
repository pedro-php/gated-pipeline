// Feature token-diet — two preflight findings, pinned before their fix.
//
// 1. One `Read` returns at most 2000 lines, so a judge that reads a long FACTS
//    file once never sees `<!-- end of facts -->` and stops with "incomplete"
//    (AC-27). The lean print names the file's line count right before its
//    last line `Full output: <path>` (which stays as AC-22 fixes it), and the
//    judge texts read the tail first, then page with `offset`/`limit`.
// 2. `maskSecrets` (AC-24) leaked part of a secret: a quoted value with a
//    space, a URL password holding `@`, and a key followed by `=>` (the
//    operator was eaten as the value and the literal stayed whole).
//
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/token-diet-preflight.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as mechanic from './gate-mechanic.mjs';
import * as slices from './protocol-slices.mjs';
import { write } from './test-kit.mjs';
import { REPO, cleanup, factsFile, fixtureEnv, fixtureRepo, frontmatter, mechanicRun, ok, openRoundChecked, readRepo, walkItem } from './token-diet-kit.test.mjs';

after(cleanup);

const END = '<!-- end of facts -->';
const READ_MAX_LINES = 2000;

// Lines of a text as the Read tool numbers them (a final newline ends the
// last line, it does not open a new one).
const linesOf = (text) => (text === '' ? 0 : text.split('\n').length - (text.endsWith('\n') ? 1 : 0));

function cleanFacts(over = {}) {
  return {
    scope: 'specific',
    round: 1,
    tier: 'reduced',
    axes: [],
    files: ['server/src/a.ts'],
    commands: [{ pkg: 'server', kind: 'lint', cmd: 'npm --prefix server run lint:ci', exit: 0, tail: '' }],
    greps: { acCoverage: { covered: ['AC-1'], uncovered: [] }, repositories: [], swagger: [], asyncApi: [], pinned: [], docsLanguage: [], sourceText: [] },
    db: { run: false, reason: 'no repository changed' },
    weakened: 'clean',
    mutants: 'clean',
    specRows: 'clean',
    registry: 'clean',
    lenses: ['input-validation'],
    ...over,
  };
}

// ------------------------------------------------------------ 1. line count

test('AC-27: a FACTS file over 2000 lines — the lean print names its line count right before `Full output:`, and the count matches the file', () => {
  const root = fixtureRepo();
  const env = fixtureEnv(root);
  walkItem(root, { stage: 'validation', env });
  write(root, 'server/src/a.ts', 'export const a = 2;\n');
  // 2100 untracked files: the diff itself lives in the per-package files
  // (AC-9), but the FACTS file still lists every changed file, one per line.
  for (let i = 1; i <= 2100; i += 1) write(root, `notes/n${i}.txt`, `line ${i}\n`);
  ok(openRoundChecked(root, env), 'round start');
  const r = mechanicRun(root, [], env);
  const text = readFileSync(factsFile(root, 1), 'utf8');
  const n = linesOf(text);
  assert.ok(n > READ_MAX_LINES, `fixture: the FACTS file has ${n} lines, more than one Read returns`);
  assert.equal(text.replace(/\n+$/, '').split('\n').at(-1), END, 'fixture: the file ends with the marker');
  const lines = r.stdout.split('\n');
  while (lines.length && lines.at(-1) === '') lines.pop();
  assert.equal(lines.at(-1), 'Full output: .claude/state/out/facts-round-1.md', `the last line stays as AC-22 fixes it (${r.status}): ${r.stderr.slice(-300)}`);
  assert.equal(lines.at(-2), `FACTS file: ${n} lines`, 'the line before names the line count of the file');
});

test('AC-27: renderFactsCapped prints `FACTS file: <n> lines` only with a written file and a count; the last line stays `Full output: …`', () => {
  const facts = cleanFacts();
  const path = '.claude/state/out/facts-round-1.md';
  const counted = mechanic.renderFactsCapped(facts, { factsPath: path, factsLines: 2345 }).split('\n');
  assert.deepEqual(counted.slice(-2), ['FACTS file: 2345 lines', `Full output: ${path}`]);
  const plain = mechanic.renderFactsCapped(facts, { factsPath: path }).split('\n');
  assert.equal(plain.at(-1), `Full output: ${path}`);
  assert.ok(!plain.some((l) => l.startsWith('FACTS file:')), 'no count given → no count line');
  const failed = mechanic.renderFactsCapped(facts, { writeError: 'EACCES', factsLines: 12 }).split('\n');
  assert.equal(failed.at(-1), 'Full output: not written — EACCES');
  assert.ok(!failed.some((l) => l.startsWith('FACTS file:')), 'no file → no count line');
  // The count line is not an entry of `Changed files` (R-5 counts those).
  const many = mechanic.renderFactsCapped(cleanFacts({ files: Array.from({ length: 12 }, (_, i) => `f${i}.ts`) }), { factsPath: path, factsLines: 9 }).split('\n');
  assert.equal(many.at(-2), 'FACTS file: 9 lines');
  assert.ok(!many.at(-2).startsWith('- '), 'not a list entry');
});

// The paragraph of an agent text that tells the judge to Read the FACTS file.
function readParagraph(file) {
  const { body } = frontmatter(readRepo(file));
  const paragraph = body.split(/\n\s*\n/).find((p) => p.includes('facts-round-') && /\bRead\b/.test(p));
  assert.ok(paragraph, `${file}: a paragraph says to Read the facts-round file`);
  return paragraph;
}

// pipeline-essentials AC-7 cut the texts: the paging rule ("tail first, page
// with limit; every Read of the FACTS carries a limit") now lives only in
// validator-judge.md (inventory › where after), validator-depth.md points to
// it, and the validation-judges slice only passes the count to the prompt.
test('AC-27: .claude/agents/validator-judge.md reads the tail first for the end marker, then pages with offset/limit to the end', () => {
  const file = '.claude/agents/validator-judge.md';
  const paragraph = readParagraph(file);
  for (const needle of ['`offset`', '`limit`', 'Every `Read` carries a `limit`', 'tail', 'FACTS file: <n> lines', END, 'FACTS file missing or incomplete']) {
    assert.ok(paragraph.replace(/\s+/g, ' ').includes(needle), `${file}: the Read paragraph names ${needle}`);
  }
  assert.ok(paragraph.indexOf('tail') < paragraph.indexOf('`offset` 1'), `${file}: the tail is read before paging from offset 1`);
});

test('AC-27: .claude/agents/validator-depth.md reads the FACTS file by the paging rules of validator-judge.md and stops on a missing or unmarked file', () => {
  const file = '.claude/agents/validator-depth.md';
  const { body } = frontmatter(readRepo(file));
  const paragraph = body.split(/\n\s*\n/).find((p) => p.includes('FACTS file') && p.includes('`Read` paging'));
  assert.ok(paragraph, `${file}: a paragraph governs the FACTS file and its Read paging`);
  const flat = paragraph.replace(/\s+/g, ' ');
  assert.ok(flat.includes('.claude/agents/validator-judge.md'), `${file}: the paging rules are those of validator-judge.md`);
  assert.ok(flat.includes('FACTS file missing or incomplete'), `${file}: a missing or unmarked FACTS file stops the pass`);
});

test('AC-27: the validation-judges slice passes the line count and says how the judge pages the file', () => {
  assert.equal(typeof slices.sliceText, 'function', 'protocol-slices.mjs exports sliceText');
  const text = slices.sliceText(REPO, 'validation-judges');
  const flat = text.replace(/\s+/g, ' ');
  for (const needle of ['FACTS file: <n> lines', 'the judge pages the file by it', 'FACTS file missing or incomplete', END]) assert.ok(flat.includes(needle), `validation-judges names ${needle}`);
  assert.ok(Buffer.byteLength(text) <= slices.PROTOCOL_SLICE_MAX, 'the slice stays within PROTOCOL_SLICE_MAX');
});

test('AC-27: the mechanic-facts slice shows the count line of the lean print', () => {
  const text = slices.sliceText(REPO, 'mechanic-facts');
  assert.ok(text.includes('FACTS file: <n> lines'), 'mechanic-facts shows FACTS file: <n> lines');
  assert.ok(Buffer.byteLength(text) <= slices.PROTOCOL_SLICE_MAX, 'the slice stays within PROTOCOL_SLICE_MAX');
});

// ---------------------------------------------------------- 2. maskSecrets

// [input, expected output, a fragment that must never survive (or null)].
const MASK_ROWS = [
  // The leaks found by the preflight.
  ['password: "hunter two"', 'password: "***"', 'two'],
  ['postgres://u:p@ss@host/db', 'postgres://***@host/db', 'ss@'],
  ['password => "abc"', 'password => "***"', 'abc'],
  // The AC-24 cases stay masked.
  ['API_KEY=abc123', 'API_KEY=***', 'abc123'],
  ["export const auth = 'Authorization: Bearer abc123';", "export const auth = 'Authorization: Bearer ***';", 'abc123'],
  ["export const url = 'postgres://user:pass@db.example:5432/app';", "export const url = 'postgres://***@db.example:5432/app';", 'pass@'],
  // The same defect in its neighbours: a quote kept by the value, an escaped
  // quote inside it, a value with no closing quote, `:=`, JSON.
  ["secret = 'a b c'", "secret = '***'", 'b c'],
  ['"password": "a \\"b\\" c"', '"password": "***"', 'c"'],
  ['token: "never closed here', 'token: "***', 'closed'],
  ['password := "abc def"', 'password := "***"', 'def'],
  ['{"apiKey":"k-1 2"}', '{"apiKey":"***"}', 'k-1'],
  ['https://user:p@ss:w@rd@example.com/path?q=1', 'https://***@example.com/path?q=1', 'rd@'],
  // A comparison is not an assignment: left whole, operator included.
  ['if (token == "abc") return;', 'if (token == "abc") return;', null],
  ['if (token === other) return;', 'if (token === other) return;', null],
  ['return token =~ /^sk-/;', 'return token =~ /^sk-/;', null],
  // `=>` with no literal after it (an arrow function) is left whole.
  ['tokens.map(token => token.id)', 'tokens.map(token => token.id)', null],
  // A key at the end of a line never masks the next line.
  ['+  token:\n+    string;', '+  token:\n+    string;', null],
  // Already masked, or nothing assigned: unchanged.
  ['password=***', 'password=***', null],
  ['PASSWORD=', 'PASSWORD=', null],
];

for (const [input, want, gone] of MASK_ROWS) {
  test(`AC-24: maskSecrets ${JSON.stringify(input)} → ${JSON.stringify(want)}`, () => {
    const got = mechanic.maskSecrets(input);
    assert.equal(got, want);
    if (gone) assert.ok(!got.includes(gone), `${gone} does not survive`);
  });
}

test('AC-24: the FACTS file masks the three leaks in its diff', () => {
  const diff = ['+password: "hunter two"', "+const db = 'postgres://u:p@ss@host/db';", "+$cfg = ['password' => 'abc'];"].join('\n');
  const text = mechanic.renderFactsFile(cleanFacts(), { header: { slug: 'item-a', round: 1 }, diff, secrets: [] });
  for (const leaked of ['hunter', 'two"', 'p@ss', 'ss@host', "'abc'"]) assert.ok(!text.includes(leaked), `no ${leaked}`);
  assert.ok(text.includes('+password: "***"'), 'the quoted value is masked whole');
  assert.ok(text.includes("postgres://***@host/db"), 'the URL credential is masked to its last @');
  assert.ok(text.includes("'password' => '***'"), 'the => operator stays and the literal is masked');
});
