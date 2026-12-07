// Feature pipeline-exemplos-autonomia — round 1 addendum rows of the example
// reader: AC-2.h to AC-2.m (no AC of the spec may be invisible to
// `checkExamples`) and AC-24.b (a server runner that imports the loader lints
// clean), plus what AC-26 now prescribes to the test writer.
// Run: node --test .claude/hooks/spec-rows-round1.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { checkExamples, checkRows, contestedRows, generateRows, noTableAcs, parseExamples } from './spec-rows.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

// --- fixtures ----------------------------------------------------------------

const table = (rows, header = ['ex', 'input', 'expected']) =>
  [`  | ${header.join(' | ')} |`, `  |${'---|'.repeat(header.length)}`, ...rows.map((r) => `  | ${r.join(' | ')} |`)].join('\n');
const acLine = (n, text = 'does the thing') => `- [ ] **AC-${n}** — ${text} · **Failure:** it does not`;
const withTable = (n, rows = [['a', '1', '2']], header) => `${acLine(n)}\n\n${table(rows, header)}\n`;
const NO_TABLE = ' · **No table:** UI text';
const spec = (...blocks) => `# Feature: x\n## Specifications\n\n${blocks.join('\n')}\n\n## Interface\n- new: \`x\`\n`;

const problemsOf = (doc, problem) => checkExamples(doc).filter((p) => p.problem === problem);
const acsOf = (doc, problem) => problemsOf(doc, problem).map((p) => p.ac);

// --- AC-2.h ------------------------------------------------------------------

test('AC-2.h: two ACs with the same id under ## Specifications are the problem duplicate-ac, naming the id', () => {
  const doc = spec(withTable(1, [['a', '1', '2']]), withTable(1, [['z', '9', '9']]), withTable(2));
  assert.deepEqual(acsOf(doc, 'duplicate-ac'), ['AC-1']);
});

test('AC-2.h: distinct ids are not duplicate-ac', () => {
  assert.deepEqual(checkExamples(spec(withTable(1), withTable(2))), []);
});

// --- AC-2.i ------------------------------------------------------------------

test('AC-2.i: a table with two equal column headers is the problem duplicate-column', () => {
  const doc = spec(withTable(1, [['a', '1', '2', '3']], ['ex', 'x', 'x', 'expected']));
  assert.deepEqual(acsOf(doc, 'duplicate-column'), ['AC-1']);
});

test('AC-2.i: a second `ex` column is a duplicated header too', () => {
  const doc = spec(withTable(1, [['a', 'b', '2']], ['ex', 'ex', 'expected']));
  assert.deepEqual(acsOf(doc, 'duplicate-column'), ['AC-1']);
});

// --- AC-2.j ------------------------------------------------------------------

for (const [what, ex] of [
  ['a dot', '1.2'],
  ['a space', 'a b'],
  ['a backtick', '`a`'],
  ['an accent', 'é'],
]) {
  test(`AC-2.j: an ex with ${what} (${ex}) is the problem invalid-ex`, () => {
    assert.deepEqual(acsOf(spec(withTable(1, [[ex, '1', '2']])), 'invalid-ex'), ['AC-1']);
  });
}

test('AC-2.j: letters, digits, `_` and `-` are a valid ex', () => {
  assert.deepEqual(checkExamples(spec(withTable(1, [['a', '1', '2'], ['B_2-x', '1', '2'], ['7', '1', '2']]))), []);
});

test('AC-2.j: a contested row is matched with the same alphabet as ex', () => {
  const doc = `${spec(withTable(1, [['B_2-x', '1', '2']]))}\n## Contested rows\n\n- \`AC-1.B_2-x\` — real reason\n- \`AC-1.é\` — another reason\n`;
  assert.deepEqual(
    contestedRows(doc).map((c) => c.row),
    ['AC-1.B_2-x'],
  );
});

test('AC-2.j: a bullet of ## Contested rows that names no row (AC-1.1.2, an ex with a space) fails the rows check instead of being dropped', () => {
  for (const bullet of ['- `AC-1.1.2` — real reason', '- `AC-1.a b` — real reason', '- AC-1.a — real reason']) {
    const dir = mkdtempSync(join(tmpdir(), 'rows-r1-'));
    try {
      const base = spec(withTable(1, [['a', '1', '2']]));
      const doc = `${base}\n## Contested rows\n\n${bullet}\n`;
      writeFileSync(join(dir, 'doc.md'), doc);
      mkdirSync(join(dir, 'spec-rows'));
      writeFileSync(join(dir, 'spec-rows', 's.json'), generateRows(doc, 's'));
      const res = checkRows(dir, { slug: 's', artifacts: { doc: 'doc.md' } });
      assert.equal(res.ok, false, `${bullet}: ${JSON.stringify(res)}`);
      assert.match(res.problems.join('\n'), /spec-rows:.*Contested rows/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

test('AC-2.j: the template placeholder bullets of ## Contested rows are not a problem', () => {
  for (const bullet of ['- _(no entries)_', '- `AC-n.x` — <reason>', '<!-- - `AC-1.1.2` — example -->']) {
    const dir = mkdtempSync(join(tmpdir(), 'rows-r1-'));
    try {
      const doc = `${spec(withTable(1, [['a', '1', '2']]))}\n## Contested rows\n\n${bullet}\n`;
      writeFileSync(join(dir, 'doc.md'), doc);
      mkdirSync(join(dir, 'spec-rows'));
      writeFileSync(join(dir, 'spec-rows', 's.json'), generateRows(doc, 's'));
      assert.deepEqual(checkRows(dir, { slug: 's', artifacts: { doc: 'doc.md' } }), { ok: true, problems: [] }, bullet);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

// --- AC-2.k ------------------------------------------------------------------

test('AC-2.k: a doc without ## Specifications is the problem no-acs', () => {
  const doc = '# Feature: x\n## Design\n\ntext\n';
  assert.equal(problemsOf(doc, 'no-acs').length, 1);
});

test('AC-2.k: a ## Specifications with no AC line is the problem no-acs', () => {
  const doc = '# Feature: x\n## Specifications\n\n**Goal:** something\n\n- some bullet\n\n## Interface\n';
  assert.equal(problemsOf(doc, 'no-acs').length, 1);
});

test('AC-2.k: an empty doc is no-acs, and a doc with one AC is not', () => {
  assert.equal(problemsOf('', 'no-acs').length, 1);
  assert.deepEqual(problemsOf(spec(withTable(1)), 'no-acs'), []);
});

// --- AC-2.l ------------------------------------------------------------------

const unrecognised = [
  ['a numbered list item', spec(withTable(1), '1. **AC-2** — another thing · **Failure:** x'), 'AC-2'],
  ['a titled AC (**AC-2 — Title**)', spec(withTable(1), '- [ ] **AC-2 — Title** does something · **Failure:** x'), 'AC-2'],
  ['AC-2b', spec(withTable(1), '- [ ] **AC-2b** — another thing · **Failure:** x'), 'AC-2b'],
  ['an AC without bold', spec(withTable(1), '- [ ] AC-2 — another thing · **Failure:** x'), 'AC-2'],
  ['an AC under ## Problem', `# Fix: x\n## Problem\n\n${withTable(1)}\n## Interface\n`, 'AC-1'],
  ['an AC under ### Specifications', `# Fix: x\n## Problem\n\n### Specifications\n\n${withTable(1)}\n## Interface\n`, 'AC-1'],
];
for (const [what, doc, id] of unrecognised) {
  test(`AC-2.l: ${what} is the problem unrecognized-ac naming ${id}`, () => {
    assert.deepEqual(acsOf(doc, 'unrecognized-ac'), [id]);
  });
}

test('AC-2.l: an AC cited in the prose or in a row of another AC is recognised, not a problem', () => {
  const doc = spec(`${acLine(1, 'holds together with AC-2 and with `AC-2.a`')}\n\n${table([['a', 'contests AC-2', '2']])}\n`, withTable(2));
  assert.deepEqual(checkExamples(doc), []);
});

// --- AC-2.m ------------------------------------------------------------------

test('AC-2.m: an AC inside an HTML comment is not an AC — no problem, no rows', () => {
  const doc = spec(`${acLine(1)}${NO_TABLE}`, `<!-- old:\n${withTable(9)}-->`);
  assert.deepEqual(checkExamples(doc), []);
  assert.deepEqual(parseExamples(doc), []);
});

test('AC-2.m: a one-line commented AC is ignored too', () => {
  assert.deepEqual(checkExamples(spec(withTable(1), `<!-- ${acLine(9)} -->`)), []);
});

test('AC-2.m: a **No table:** marker inside an HTML comment exempts nothing', () => {
  const doc = spec(`${acLine(1)} <!-- · **No table:** UI text -->`);
  assert.deepEqual(acsOf(doc, 'no-table'), ['AC-1']);
  assert.deepEqual(noTableAcs(doc), []);
});

test('AC-2.m: a comment marker quoted in a code span comments nothing out', () => {
  const doc = spec(`${acLine(1, 'replaces `<!--` with nothing')}${NO_TABLE}`, `${acLine(2, 'closes with `-->`')}`);
  assert.deepEqual(checkExamples(doc), [{ ac: 'AC-2', problem: 'no-table' }]);
});

// --- AC-24.b -----------------------------------------------------------------

const RUNNER = `import { specRows } from '../../spec-rows/load.cjs';

describe('AC-3', () => {
  for (const row of specRows('x', 'AC-3')) {
    it(\`AC-3.\${row.ex}: status\`, () => {
      expect(row['input'].trim()).toBe(row['expected: status']);
    });
  }
});
`;
const ESLINT = join(REPO, 'server', 'node_modules', '.bin', 'eslint');
// The typed rules need a file the server's TypeScript project knows: the
// sample is linted under the name of a spec that already sits in server/src.
const LINT_AS = 'src/app.controller.spec.ts';
const lintSkip = !existsSync(ESLINT)
  ? 'server/node_modules is absent — run `npm --prefix server ci` to lint the sample runner'
  : !existsSync(join(REPO, 'server', LINT_AS))
    ? `server/${LINT_AS} is gone — point LINT_AS at another spec directly under server/src`
    : false;

function lint(source) {
  const r = spawnSync(ESLINT, ['--stdin', '--stdin-filename', LINT_AS, '--max-warnings=0', '--format', 'json'], {
    cwd: join(REPO, 'server'),
    input: source,
    encoding: 'utf8',
    timeout: 300000,
  });
  const messages = JSON.parse(r.stdout)[0].messages;
  return { status: r.status, rules: messages.map((m) => m.ruleId ?? m.message) };
}

test('AC-24.b: a server runner that imports specRows from spec-rows/load.cjs passes the rules of lint:ci', { skip: lintSkip }, () => {
  assert.deepEqual(lint(RUNNER), { status: 0, rules: [] });
});

test('AC-24.b: the declaration types the rows as strings — a row cell used as a number is a lint error', { skip: lintSkip }, () => {
  const wrong = RUNNER.replace("row['input'].trim()", "row['input'].toFixed(2)");
  const res = lint(wrong);
  assert.equal(res.status, 1);
  assert.ok(res.rules.some((rule) => /no-unsafe/.test(rule)), JSON.stringify(res.rules));
});

test('AC-24.b: spec-rows/load.d.cts declares specRows(slug: string, ac: string): Record<string, string>[]', () => {
  const file = join(REPO, 'spec-rows', 'load.d.cts');
  assert.ok(existsSync(file), 'spec-rows/load.d.cts is missing');
  const text = readFileSync(file, 'utf8').replace(/\s+/g, ' ');
  assert.match(text, /specRows\(\s*slug: string,\s*ac: string\s*\): Record<string, string>\[\]/);
});

// --- AC-26 -------------------------------------------------------------------

test('AC-26 AC-24.b: test-writer.md prescribes the `import` form of the loader, not a bare `require`', () => {
  const text = readFileSync(join(REPO, '.claude', 'agents', 'test-writer.md'), 'utf8');
  assert.match(text, /import \{ specRows \} from '[^']*spec-rows\/load\.cjs'/);
  assert.doesNotMatch(text, /\(`require`, or `createRequire` in ESM\)/);
});
