// Feature: published-summary-decision — the templates and protocol the page is
// built from. A section the renderer reads but the template never asks for is
// a gap on every page; a comment in the shell leaks onto every page.
// Run: node --test .claude/hooks/templates.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { parseExamples } from './spec-rows.mjs';
import { extractSpec } from './spec-extract.mjs';
import { protocolText } from './protocol-slices.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (p) => readFileSync(join(REPO, p), 'utf8');

const PROSE_SECTIONS = ['What changed', 'Visual proof', 'Pre-mortem', 'Rollback', 'Not tested', 'Decisions'];

for (const t of ['feature', 'fix', 'hotfix']) {
  test(`AC-20: ${t}.md asks for every prose section the page renders`, () => {
    const md = read(`docs/templates/${t}.md`);
    for (const s of PROSE_SECTIONS) {
      assert.match(md, new RegExp(`^## ${s}\\s*$`, 'm'), `${t}.md lacks ## ${s}`);
    }
    assert.match(md, /\*\*Signal:\*\*/);
    assert.match(md, /\*\*Threshold:\*\*/);
  });
}

for (const t of ['feature', 'fix']) {
  test(`AC-20: ${t}.md asks for the severity prefix in the gate rounds table`, () => {
    const md = read(`docs/templates/${t}.md`);
    const table = md.slice(md.indexOf('### Gate rounds'));
    assert.match(table, /\[blocker\]/);
    assert.match(table, /\[major\]/);
    assert.match(table, /\[minor\]/);
  });
}

test('AC-3: the page shell carries no instruction comment', () => {
  assert.ok(!read('docs/templates/artifact-page.html').includes('<!--'));
});

test('AC-20: the protocol describes the generated page and the asset upload', () => {
  // token-diet AC-9: the protocol's text moved word for word into the slices.
  const md = protocolText(REPO);
  const pages = md.slice(md.indexOf('## Published pages'), md.indexOf('## Validation gate'));
  assert.match(pages, /summary-page\.mjs/);
  assert.match(pages, /e2e\/evidence\//);
  assert.match(pages, /assets/);
  assert.match(pages, /MERGE WITH CONDITIONS/);
});

// ------------------------------------------- pipeline-examples-autonomy
// The spec templates teach the example table; the writer follows the template.

// The text of a `## <title>` section, up to the next `## ` (a `###` stays in).
function section(md, title) {
  const lines = md.split('\n');
  const start = lines.findIndex((l) => l.trim() === `## ${title}`);
  assert.notEqual(start, -1, `## ${title} is missing`);
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((l) => /^## /.test(l));
  return rest.slice(0, end === -1 ? rest.length : end).join('\n');
}

for (const t of ['feature', 'fix']) {
  test(`AC-5: ${t}.md carries an AC with an example table (ex, inputs, expected) under ## Specifications`, () => {
    const md = read(`docs/templates/${t}.md`);
    const specs = section(md, 'Specifications');
    assert.ok(/^- \[ \] \*\*AC-1\*\*/m.test(specs), 'the ACs sit under ## Specifications');
    assert.ok(/^\s*\|\s*ex\s*\|.+\|\s*expected[^|]*\|\s*$/m.test(specs), 'a table whose first column is ex and that has an expected column');
    const parsed = parseExamples(md);
    const tables = (Array.isArray(parsed) ? parsed : Object.values(parsed)).filter((e) => e.rows.length > 0);
    assert.ok(tables.length >= 1, 'parseExamples reads the template table');
    const [first] = tables;
    assert.ok(first.columns.some((c) => c.startsWith('expected')), JSON.stringify(first.columns));
    assert.ok(first.columns.some((c) => !c.startsWith('expected')), 'at least one input column');
  });

  test(`AC-5: ${t}.md shows the No table marker and asks for the four new sections`, () => {
    const md = read(`docs/templates/${t}.md`);
    assert.ok(md.includes('**No table:**'), 'the marker is shown');
    for (const s of ['Rules', 'Contested rows', 'Weakened tests', 'Cap warnings']) {
      assert.ok(new RegExp(`^## ${s}\\s*$`, 'm').test(md), `${t}.md lacks ## ${s}`);
    }
    assert.ok(section(md, 'Specifications').includes('**No table:**'), 'the marker sits on an AC line');
    assert.ok(/\*\*R-(n|\d+)\*\* —/.test(section(md, 'Rules')), 'a rule is written `- **R-n** — <formula>`');
    assert.ok(/`AC-(n|\d+)\.[a-z]`\s+—/.test(section(md, 'Contested rows')), 'a contested row is written `AC-n.x` — reason');
  });

  test(`AC-5: ${t}.md no longer mentions spec mutants`, () => {
    const md = read(`docs/templates/${t}.md`);
    assert.ok(!/spec mutants?|mutants? of (the )?spec/i.test(md), `${t}.md still says "spec mutants"`);
    assert.ok(!/spec-mutants?/i.test(md), `${t}.md still names spec-mutants`);
  });
}

test('AC-5: in fix.md no AC is left under ## Problem, so the spec extract carries them', () => {
  const md = read('docs/templates/fix.md');
  assert.ok(/\*\*AC-1\*\*/.test(section(md, 'Specifications')), 'AC-1 sits under ## Specifications');
  const problem = md.includes('## Problem') ? section(md, 'Problem') : '';
  assert.ok(!/\*\*AC-\d+\*\*/.test(problem), 'no AC under ## Problem');
  assert.ok(/\*\*AC-1\*\*/.test(extractSpec(md)), 'what the agents receive has the ACs');
});

// The agent card that turns approved rows into tests. Every assertion carries
// its own message: the default one quotes the whole card, and the card quotes
// error names the red check would read as a setup failure of this test.
const card = () => read('.claude/agents/test-writer.md').replace(/\s+/g, ' ');
const says = (re, what) => assert.ok(re.test(card()), `test-writer.md ${what}`);

test('AC-26: test-writer.md orders a specRows runner for an AC with a table, titled with the AC-n and the row ex', () => {
  says(/specRows/, 'names specRows');
  says(/spec-rows\/load\.cjs/, 'says where specRows comes from');
  says(/\brunner\b/i, 'asks for a runner');
  says(/`ex`/, 'puts the row id in the title');
  says(/`AC-n`/, 'puts the AC id in the title');
});

test('AC-26: test-writer.md forbids copying row values into the test file', () => {
  says(/\b(never|do not|don't)\b[^.]*\bcop(y|ies|ied|ying)\b/i, 'forbids copying row values');
});

test('AC-26: test-writer.md keeps a No table AC and an R-n as hand-written tests', () => {
  says(/No table/, 'names the No table ACs');
  says(/`R-n`/, 'names the rules');
  says(
    /(No table|R-n)[^.]*\b(by hand|hand-?written)\b|\b(by hand|hand-?written)\b[^.]*(No table|R-n)/i,
    'sends No table ACs and rules to hand-written tests',
  );
});

// ---------------------------------------------------------------------------
// defect-origin-trace AC-16 — templates, protocol slices and skills that make
// every stage run the origin-tracer. Wording is pinned by phrase, not copy.
// The command is `gated origin …` in the plugin, `node .claude/hooks/origin.mjs …` vendored.
import { createRequire as originCreateRequire } from 'node:module';
import { sliceText as originSlice } from './protocol-slices.mjs';
import { originProblems } from './origin.mjs';

const specRows = originCreateRequire(import.meta.url)('../../spec-rows/load.cjs').specRows;
const ORIGIN_CTX = { shaExists: () => true, slugHasDoc: () => true, selfSlug: 'item-x', authors: [], denyNames: [] };
const ORIGIN_CMD = '(?:gated origin|origin\\.mjs)';

function originTemplate(row) {
  const path = row.file.replace(/`/g, '');
  const md = read(path);
  const at = md.search(/^## Origin\s*$/m);
  assert.notEqual(at, -1, `${path} lacks ## Origin`);
  assert.ok(at < md.search(/^## In short\s*$/m), `${path}: ## Origin comes before ## In short`);
  const text = `## Origin\n${section(md, 'Origin')}\n`;
  const problems = originProblems(text, ORIGIN_CTX);
  assert.ok(Array.isArray(problems) && problems.length > 0, 'the template placeholder must fail originProblems');
}

const ORIGIN_CHECKS = {
  a: originTemplate,
  b: originTemplate,
  c: () => {
    const specs = originSlice(REPO, 'specs');
    assert.match(specs, /origin-tracer/);
    assert.match(specs, new RegExp(`${ORIGIN_CMD} write`));
  },
  d: () => {
    const docs = originSlice(REPO, 'docs');
    assert.match(docs, /origin-tracer/);
    assert.match(docs, /diff/i);
    assert.match(docs, /`docs`/);
  },
  e: (row) => {
    const md = read(row.file.replace(/`/g, ''));
    const step = md.slice(md.search(/(?:gated wf|wf\.mjs) stage docs/));
    assert.match(step, /origin-tracer/, 'the docs step names origin-tracer');
  },
  f: (row) => {
    const md = read(row.file.replace(/`/g, ''));
    assert.match(md, /`correction`/);
    assert.match(md, new RegExp(`${ORIGIN_CMD} write <doc> --entry|${ORIGIN_CMD} write --entry`));
  },
  g: () => {
    assert.match(originSlice(REPO, 'pages'), /## Origin/);
  },
  h: () => {
    const specs = originSlice(REPO, 'specs');
    assert.match(specs, /(new attempt|one retry|retry once|second attempt)/i);
    assert.match(specs, /--undetermined/);
  },
};

for (const row of specRows('defect-origin-trace', 'AC-16')) {
  test(`defect-origin-trace AC-16.${row.ex}: ${row.file} — ${row.expected}`, () => {
    assert.ok(ORIGIN_CHECKS[row.ex], `no check for row ${row.ex}`);
    ORIGIN_CHECKS[row.ex](row);
  });
}
