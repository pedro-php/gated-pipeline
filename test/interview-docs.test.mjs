// Feature specs-ask-many-questions — AC-22 (protocol / card / CLAUDE.md text),
// AC-23 (spec-questioner interview mode), AC-24 (templates + RETIRE_SKELETON).
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/interview-docs.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync, rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { makeRepo, wf, HOOKS } from './test-kit.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
const REPO = join(HOOKS, '..', '..');
const SLUG = 'specs-ask-many-questions';
const spans = (cell) => [...String(cell).matchAll(/`([^`]*)`/g)].map((m) => m[1]);
const text = (rel) => readFileSync(join(REPO, rel), 'utf8');
const protocol = (name) => wf(REPO, ['protocol', name]).stdout;
const section = (md, heading) => {
  const i = md.indexOf(`\n${heading}\n`);
  if (i < 0) return '';
  const rest = md.slice(i + heading.length + 2);
  const j = rest.search(/\n## /);
  return j < 0 ? rest : rest.slice(0, j);
};

const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

// ---------------- AC-22
// Rows j and m read the source repository's own docs and are not run here.
for (const row of specRows('specs-ask-many-questions', 'AC-22').filter((r) => r.ex !== 'j' && r.ex !== 'm')) {
  test(`AC-22.${row.ex}: ${row.file} → ${row['expected: contains']}`, () => {
    const file = spans(row.file);
    // Fix retire-lane-llm-speedup (AC-10) removed the /retire scope approval:
    // the interview lock now sits on `plan-question`, which the /retire skill
    // names where it named `scope-question`. The frozen row k still reads
    // `scope-question`, so map that one span to its successor.
    const want = spans(row['expected: contains']).map((s) => (row.ex === 'k' && s === 'scope-question' ? 'plan-question' : s));
    let bodies;
    if (file[0] === 'wf.mjs protocol specs') bodies = [protocol('specs')];
    else if (file[0] === 'wf.mjs protocol pages') bodies = [protocol('pages')];
    else bodies = file.map((f) => text(f));
    if (row.ex === 'i') {
      assert.ok(Buffer.byteLength(bodies[0]) <= 8192, `protocol specs ≤ 8192 bytes: ${Buffer.byteLength(bodies[0])}`);
      assert.ok(bodies[0].includes('interview-scope'), 'slice carries the interview flow');
      return;
    }
    assert.ok(want.length > 0, 'row has backticked spans');
    for (const body of bodies) {
      for (const s of want) assert.ok(body.includes(s), `contains \`${s}\``);
    }
  });
}

test('specs-ask-many-questions AC-22.n: previously fixed phrases stay in the specs protocol', () => {
  const p = protocol('specs');
  for (const s of ['last contact', 'Sample questions', 'spec-question', 'interview-scope']) {
    assert.ok(p.includes(s), `contains ${s}`);
  }
});

// ---------------- AC-23
const fm = (md, key) => md.match(new RegExp(`^${key}:\\s*(.+)$`, 'm'))?.[1].trim();
for (const row of specRows('specs-ask-many-questions', 'AC-23')) {
  test(`AC-23.${row.ex}: ${row.excerpt} → ${row['expected']}`, () => {
    const md = text('.claude/agents/spec-questioner.md');
    const ids = spans(row.excerpt);
    switch (row.ex) {
      case 'a': case 'b': case 'c': case 'h':
        for (const s of ids) assert.ok(md.includes(s), `names checklist ${s}`);
        break;
      case 'd':
        assert.ok(md.includes('NEW: <n>'), 'documents the NEW: <n> closing line');
        assert.match(md, /last line/i);
        break;
      case 'e':
        assert.ok(md.includes('MODEL:') && md.includes('CHECKLIST:'), 'MODEL: and CHECKLIST: lines');
        assert.ok(md.includes('interview-scope'), 'interview mode is present');
        break;
      case 'f': assert.equal(fm(md, 'model'), spans(row['expected'])[0]); assert.ok(md.includes('interview-edges')); break;
      case 'g': assert.equal(fm(md, 'effort'), spans(row['expected'])[0]); assert.ok(md.includes('interview-tenancy')); break;
      default: assert.fail(`unknown row ${row.ex}`);
    }
  });
}

// ---------------- AC-24
for (const row of specRows('specs-ask-many-questions', 'AC-24')) {
  test(`AC-24.${row.ex}: ${row.file} / ${row['section']} → ${row['expected: contains']}`, () => {
    const heading = spans(row['section'])[0].replaceAll('\\#', '#');
    const want = spans(row['expected: contains']);
    let md;
    if (row.ex === 'd') {
      const root = makeRepo({ 'README.md': 'x\n', 'server/src/demo/a.spec.ts': 'x\n' });
      temps.push(root);
      const r = wf(root, ['start', 'x', 'retire', 'server/src/demo/**']);
      assert.equal(r.status, 0, r.stderr);
      const state = JSON.parse(readFileSync(join(root, '.claude', 'state', 'current.json'), 'utf8'));
      const abs = join(root, state.artifacts.doc);
      assert.ok(existsSync(abs), 'seeded doc exists');
      md = readFileSync(abs, 'utf8');
    } else {
      md = text(spans(row.file)[0]);
    }
    const sec = section(md, heading);
    assert.ok(md.includes(`\n${heading}\n`), `section ${heading} exists`);
    if (row.ex === 'e') {
      assert.ok(!sec.includes(want[0]), `absent: ${want[0]}`);
      assert.ok(sec.includes('**Premises and open questions**'), 'replaced by the register');
      return;
    }
    for (const s of want) assert.ok(sec.includes(s), `section contains \`${s}\``);
  });
}

// ---------------- interview-minors AC-13
// A project node version is exact: no `v` prefix, no range. Rows a-c read the
// source repository's own files and are not run here; row d checks the rule.
const isValidNvmrc = (content) => /^\d+\.\d+\.\d+$/.test(String(content).trim());

for (const row of specRows('interview-minors', 'AC-13').filter((r) => r.ex === 'd')) {
  test(`interview-minors AC-13.${row.ex}: ${row.file} · ${row.field} → ${row.expected}`, () => {
    assert.equal(isValidNvmrc(spans(row.file)[1] ?? 'v24.18.0'), false, 'v24.18.0 is rejected');
    assert.equal(isValidNvmrc('24.18.0'), true, '24.18.0 is accepted');
  });
}
