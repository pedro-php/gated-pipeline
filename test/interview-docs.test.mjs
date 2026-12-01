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
for (const row of specRows('specs-ask-many-questions', 'AC-22')) {
  test(`AC-22.${row.ex}: ${row.arquivo} → ${row['esperado: contém']}`, () => {
    const file = spans(row.arquivo);
    // Fix retire-lane-llm-speedup (AC-10) removed the /retire scope approval:
    // the interview lock now sits on `plan-question`, which the /retire skill
    // names where it named `scope-question`. The frozen row k still reads
    // `scope-question`, so map that one span to its successor.
    const want = spans(row['esperado: contém']).map((s) => (row.ex === 'k' && s === 'scope-question' ? 'plan-question' : s));
    let bodies;
    if (file[0] === 'wf.mjs protocol specs') bodies = [protocol('specs')];
    else if (file[0] === 'wf.mjs protocol pages') bodies = [protocol('pages')];
    else bodies = file.map((f) => text(f));
    if (row.ex === 'i') {
      assert.ok(Buffer.byteLength(bodies[0]) <= 8192, `protocol specs ≤ 8192 bytes: ${Buffer.byteLength(bodies[0])}`);
      assert.ok(bodies[0].includes('interview-scope'), 'slice carries the interview flow');
      return;
    }
    if (row.ex === 'm') {
      const lines = bodies[0].split('\n').filter((l) => /spec/i.test(l) && /interview/.test(l));
      assert.ok(lines.length > 0, 'a CLAUDE.md line about specs contains `interview`');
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
  for (const s of ['last contact', 'Perguntas das amostras', 'spec-question', 'interview-scope']) {
    assert.ok(p.includes(s), `contains ${s}`);
  }
});

// ---------------- AC-23
const fm = (md, key) => md.match(new RegExp(`^${key}:\\s*(.+)$`, 'm'))?.[1].trim();
for (const row of specRows('specs-ask-many-questions', 'AC-23')) {
  test(`AC-23.${row.ex}: ${row.trecho} → ${row['esperado']}`, () => {
    const md = text('.claude/agents/spec-questioner.md');
    const ids = spans(row.trecho);
    switch (row.ex) {
      case 'a': case 'b': case 'c': case 'h':
        for (const s of ids) assert.ok(md.includes(s), `names checklist ${s}`);
        break;
      case 'd':
        assert.ok(md.includes('NOVAS: <n>'), 'documents the NOVAS: <n> closing line');
        assert.match(md, /última linha|last line/i);
        break;
      case 'e':
        assert.ok(md.includes('MODEL:') && md.includes('CHECKLIST:'), 'MODEL: and CHECKLIST: lines');
        assert.ok(md.includes('interview-scope'), 'interview mode is present');
        break;
      case 'f': assert.equal(fm(md, 'model'), spans(row['esperado'])[0]); assert.ok(md.includes('interview-edges')); break;
      case 'g': assert.equal(fm(md, 'effort'), spans(row['esperado'])[0]); assert.ok(md.includes('interview-tenancy')); break;
      default: assert.fail(`unknown row ${row.ex}`);
    }
  });
}

// ---------------- AC-24
for (const row of specRows('specs-ask-many-questions', 'AC-24')) {
  test(`AC-24.${row.ex}: ${row.arquivo} / ${row['seção']} → ${row['esperado: contém']}`, () => {
    const heading = spans(row['seção'])[0].replaceAll('\\#', '#');
    const want = spans(row['esperado: contém']);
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
      md = text(spans(row.arquivo)[0]);
    }
    const sec = section(md, heading);
    assert.ok(md.includes(`\n${heading}\n`), `section ${heading} exists`);
    if (row.ex === 'e') {
      assert.ok(!sec.includes(want[0]), `absent: ${want[0]}`);
      assert.ok(sec.includes('**Premissas e questões em aberto**'), 'replaced by the register');
      return;
    }
    for (const s of want) assert.ok(sec.includes(s), `section contains \`${s}\``);
  });
}

// ---------------- interview-minors AC-13
// A project node version is exact: no `v` prefix, no range.
const isValidNvmrc = (content) => /^\d+\.\d+\.\d+$/.test(String(content).trim());

for (const row of specRows('interview-minors', 'AC-13')) {
  test(`interview-minors AC-13.${row.ex}: ${row.arquivo} · ${row.campo} → ${row.esperado}`, () => {
    const want = spans(row.esperado)[0];
    if (row.ex === 'd') {
      assert.equal(isValidNvmrc(spans(row.arquivo)[1] ?? 'v24.18.0'), false, 'v24.18.0 is rejected');
      assert.equal(isValidNvmrc('24.18.0'), true, '24.18.0 is accepted');
      return;
    }
    if (row.ex === 'a') {
      assert.ok(existsSync(join(REPO, '.nvmrc')), '.nvmrc exists at the root');
      const content = text('.nvmrc');
      assert.ok(isValidNvmrc(content), `.nvmrc is a bare exact version: ${JSON.stringify(content)}`);
      assert.equal(content.trim(), want);
      return;
    }
    assert.ok(existsSync(join(REPO, 'package.json')), 'package.json exists at the root');
    const pkg = JSON.parse(text('package.json'));
    if (row.ex === 'b') assert.equal(pkg.engines?.node, want);
    else assert.equal(pkg.private, JSON.parse(want));
  });
}

// ---------------- interview-minors AC-14
const RISK_LINES = {
  a: (l) => /stdin/.test(l),
  b: (l) => l.includes('por partes'),
  c: (l) => l.includes('node-options.test.mjs'),
};
for (const row of specRows('interview-minors', 'AC-14')) {
  test(`interview-minors AC-14.${row.ex}: ${row.risco} → ${row['esperado: a linha cita']}`, () => {
    const sec = section(text('docs/fixes/2026-11-12-interview-minors.md'), '## Riscos não provados');
    assert.ok(sec.length > 0, 'the section exists');
    const cite = String(row['esperado: a linha cita']).replaceAll('\\|', '|');
    const want = spans(cite);
    assert.ok(want.length >= 2, 'row cites at least two strings');
    const lines = sec.split('\n').filter((l) => l.startsWith('- ') && RISK_LINES[row.ex](l));
    assert.ok(lines.length >= 1, `a risk line for: ${row.risco}`);
    assert.ok(
      lines.some((l) => want.every((s) => l.includes(s))),
      `one line cites every of ${want.join(', ')}`,
    );
  });
}
