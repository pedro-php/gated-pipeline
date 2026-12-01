// Feature retire-lane — AC-21 (nominations: templates, start, finish), AC-24 (OKF vocabulary gets
// Retire) and AC-25 (skill, template and coverage dependency of the lane). R-10 is pinned in
// retire-lane-verify.test.mjs; the finish text of AC-21 is checked only for its fragments.
// Run: node --test .claude/hooks/retire-lane-okf.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import * as kit from './okf-kit.test.mjs';
import * as kit2 from './okf-pipeline2-kit.test.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
const SLUG = 'retire-lane';
const REPO = kit.REPO;

// The backtick fragments of a spec cell (an escaped backtick `\`` stays inside its fragment).
function ticks(cell) {
  const out = [];
  let cur = null;
  const s = String(cell);
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '\\' && s[i + 1] === '`') {
      if (cur !== null) cur += '`';
      i++;
    } else if (s[i] === '`') {
      if (cur === null) cur = '';
      else {
        out.push(cur);
        cur = null;
      }
    } else if (cur !== null) cur += s[i];
  }
  return out;
}

const readRepo = (rel) => {
  const abs = join(REPO, rel);
  assert.ok(existsSync(abs), `${rel} exists`);
  return readFileSync(abs, 'utf8');
};

// ------------------------------------------------------------------- AC-21

const AC21 = specRows('retire-lane', 'AC-21');
const rowD = AC21.find((r) => r.ex === 'd');
const LINE_D = ticks(rowD['seção no doc'])[0];
const PLACEHOLDER = '- _(nenhum)_';

// The nominations section of a row, or null when the section is absent.
function sectionOf(row) {
  const cell = row['seção no doc'];
  if (cell === 'ausente') return null;
  const lines = [];
  const t = ticks(cell);
  if (/^a linha de d/.test(cell)) {
    lines.push(/ASCII/.test(cell) ? LINE_D.replace(' — ', ' - ') : LINE_D);
  } else if (/^`- _\(nenhum\)_` e a linha de d/.test(cell)) {
    lines.push(t[0], LINE_D);
  } else lines.push(t[0]);
  return `## Candidatos a aposentar\n${lines.join('\n')}\n`;
}

for (const row of AC21.filter((r) => !/^`start x feature`|^`?start /.test(r.item))) {
  test(`AC-21.${row.ex}: finish of ${row.item}, section ${row['seção no doc']} → ${row.esperado}`, async () => {
    const type = /^(feature|fix|hotfix)/.exec(row.item)[1];
    const withNominations = /com `nominations`/.test(row.item);
    const fx = await kit2.gitFixture({ hooks: true, scripts: true });
    const { dir } = fx;
    try {
      const state = kit2.writeState(dir, { type, stage: 'docs', ...(withNominations ? { nominations: true } : {}) });
      const docRel = state.artifacts.doc;
      const section = sectionOf(row);
      kit2.put(dir, docRel, kit2.itemDoc(docRel.slice('docs/'.length), { spec: section ?? '' }));
      kit2.stampFixture(dir);
      const r = kit2.wf(dir, ['finish']);
      if (/conclui/.test(row.esperado)) {
        assert.equal(r.status, 0, `finish concludes: ${r.stderr.slice(0, 500)}`);
        assert.equal(kit2.readState(dir), null, 'the item is archived');
      } else {
        assert.equal(r.status, Number(/exit (\d+)/.exec(row.esperado)[1]), `finish refuses: ${r.stdout.slice(0, 300)}`);
        for (const frag of ticks(row.esperado)) assert.ok(r.stderr.includes(frag), `stderr has ${frag}:\n${r.stderr}`);
        assert.equal(kit2.readState(dir)?.stage, 'docs', 'the item stays in docs');
      }
    } finally {
      kit2.rm(dir);
    }
  });
}

for (const row of AC21.filter((r) => /^`?start /.test(r.item))) {
  test(`AC-21.${row.ex}: ${row.item}, ${row['seção no doc']} → ${row.esperado}`, async () => {
    const withTemplate = /template com a seção/.test(row.item);
    const template = ['# Feature: <name>', '', '- **Slug:** <slug>', '- **Date:** <YYYY-MM-DD>', '', '## Especificações', '', `## Candidatos a aposentar`, PLACEHOLDER, ''].join('\n');
    const fx = await kit2.gitFixture({
      bundle: false,
      hooks: true,
      docs: { 'features/2026-01-01-outro.md': '# Feature: outro\n', ...(withTemplate ? { 'templates/feature.md': template } : {}) },
    });
    try {
      const r = kit2.wf(fx.dir, ['start', 'x', 'feature']);
      assert.equal(r.status, 0, `start: ${r.stderr.slice(0, 300)}`);
      const state = kit2.readState(fx.dir);
      if (/`nominations` = `true`/.test(row.esperado)) {
        assert.equal(state.nominations, true, 'nominations recorded');
        assert.ok(kit.get(fx.dir, r.json.artifacts.doc).includes(`## Candidatos a aposentar\n${PLACEHOLDER}`), 'doc seeded with the section');
      } else {
        assert.ok(!('nominations' in state), 'no nominations key');
      }
    } finally {
      kit2.rm(fx.dir);
    }
  });
}

test('AC-21: the real feature.md and fix.md templates carry the section with the placeholder', () => {
  for (const name of ['feature.md', 'fix.md']) {
    const lines = readRepo(`docs/templates/${name}`).split('\n');
    const at = lines.indexOf('## Candidatos a aposentar');
    assert.ok(at >= 0, `${name} has ## Candidatos a aposentar`);
    const body = [];
    for (const l of lines.slice(at + 1)) {
      if (l.startsWith('## ')) break;
      if (l.trim() !== '') body.push(l);
    }
    assert.ok(body.includes(PLACEHOLDER), `${name} section carries ${PLACEHOLDER}`);
  }
});

// ------------------------------------------------------------------- AC-24

const AC24 = specRows('retire-lane', 'AC-24');
const TYPES14 = (() => {
  const cell = AC24.find((r) => r.ex === 'a')['esperado'];
  return cell.split(' · ');
})();

async function migrateType(relPath, extraArgs = []) {
  const { base, root } = kit.tmpBundle();
  try {
    const title = /retires\//.test(relPath) ? 'Retire: limpa demo' : 'Feature: x';
    kit.put(root, relPath, `# ${title}\n\nTexto.\n`);
    const r = kit.cli(kit.MIGRATE, ['--root', root, ...extraArgs]);
    assert.equal(r.status, 0, `okf-migrate: ${r.stderr.slice(0, 300)}`);
    return { fm: kit.fmOf(root, relPath), log: kit.get(root, 'log.md') };
  } finally {
    kit.drop(base);
  }
}

for (const row of AC24) {
  test(`AC-24.${row.ex}: ${row.entrada} → ${row.esperado}`, async () => {
    if (row.ex === 'a') {
      const m = await import('./okf-check.mjs');
      assert.deepEqual([...m.OKF_TYPES], TYPES14);
    } else if (row.ex === 'b' || row.ex === 'c') {
      const { fm } = await migrateType(ticks(row.entrada)[0]);
      assert.equal(fm.data.type, ticks(row.esperado)[0].replace(/^type: /, ''));
    } else if (row.ex === 'd') {
      const { seedItemDoc } = await import('./okf-seed.mjs');
      const templateText = readRepo('docs/templates/retire.md');
      const out = seedItemDoc({ templateText, type: 'retire', slug: 'limpa-demo', date: '2026-11-03', now: '2026-11-03T12:00:00Z' });
      assert.ok(typeof out.text === 'string', `seed gives text: ${JSON.stringify(out).slice(0, 200)}`);
      for (const frag of ticks(row.esperado)) assert.ok(out.text.split('\n').includes(frag), `seeded frontmatter has ${frag}`);
    } else if (row.ex === 'e') {
      const { seedItemDoc } = await import('./okf-seed.mjs');
      const msg = ticks(row.esperado)[0];
      assert.throws(() => seedItemDoc({ templateText: '# <name>\n', type: 'aposenta', slug: 'limpa-demo', date: '2026-11-03', now: '2026-11-03T12:00:00Z' }), { message: msg });
    } else if (row.ex === 'f') {
      const rel = ticks(row.entrada.split(',')[0] || row.entrada)[0];
      const fx = await kit2.gitFixture({ bundle: false, hooks: true, scripts: true, docs: { [rel]: '# Retire: limpa demo\n\n- **Date:** 2026-11-03\n\nTexto.\n' } });
      let log;
      try {
        const r = kit2.runNode(fx.dir, 'scripts/okf-migrate.mjs', ['--root', 'docs', '--stamp']);
        assert.equal(r.status, 0, `okf-migrate --stamp: ${r.stderr.slice(0, 300)}`);
        log = kit.get(fx.root, 'log.md');
      } finally {
        kit2.rm(fx.dir);
      }
      assert.ok(log !== null, 'log.md written');
      assert.ok(log.includes(rel.split('/').pop().replace(/\.md$/, '')), `log.md lists the retire:\n${log}`);
    } else if (row.ex === 'g') {
      const card = readRepo('docs/knowledge/okf.md');
      const at = card.indexOf('**Vocabulário de `type`**');
      assert.ok(at >= 0, 'card has the type vocabulary');
      const paragraph = card.slice(at, card.indexOf('Pelo caminho', at));
      const listed = ticks(paragraph.slice(paragraph.indexOf('(')));
      assert.deepEqual(listed, TYPES14);
    } else assert.fail(`unhandled row ${row.ex}`);
  });
}

// AC-25 (the /retire skill and template files) is replaced by retire-lane-llm-speedup AC-24.

// ------------------------------------------------------------------ fixes of the validation round

test('AC-21: the example line inside the comment of the real feature/fix templates is no nomination', async () => {
  const retire = await import('./retire.mjs');
  const LINE = '- `server/src/demo/demo.service.spec.ts` › `DemoService soma dois valores` — redundante no portão';
  for (const rel of ['docs/templates/feature.md', 'docs/templates/fix.md']) {
    const text = readRepo(rel);
    assert.match(text, /<!--[^]*- `<arquivo>` › `<título>` — <motivo>[^]*-->/, `${rel} keeps its example inside a comment`);
    assert.deepEqual(retire.parseNominations(text), { entries: [], problems: [] }, rel);
    assert.deepEqual(retire.nominationProblems(text), [], rel);
    const filled = text.replace(/(## Candidatos a aposentar\n<!--[^]*?-->\n)- _\(nenhum\)_\n/, `$1${LINE}\n`);
    assert.notEqual(filled, text, `${rel}: the placeholder line follows the comment`);
    assert.deepEqual(retire.parseNominations(filled).entries.map((e) => e.title), ['DemoService soma dois valores'], rel);
    assert.deepEqual(retire.nominationProblems(filled), [], rel);
  }
});

test('AC-21: a nomination written as a `*`, `+` or `1.` bullet, or as prose, is a line parseNominations does not read — `linha fora do formato`, never skipped', async () => {
  const retire = await import('./retire.mjs');
  const body = '`server/src/demo/demo.service.spec.ts` › `DemoService soma dois valores` — coberto pelo novo teste de soma';
  const doc = (lines) => `# Feature: x\n\n## Candidatos a aposentar\n\n${lines.join('\n')}\n\n## Outra\n`;
  assert.deepEqual(retire.nominationProblems(doc([`- ${body}`])), []);
  for (const line of [`* ${body}`, `+ ${body}`, `1. ${body}`, body, 'algum teste redundante']) {
    assert.deepEqual(retire.parseNominations(doc([line])), { entries: [], problems: ['linha fora do formato'] }, line);
    assert.deepEqual(retire.nominationProblems(doc([line])), ['linha fora do formato'], line);
  }
  const mixed = doc(['- _(nenhum)_', `- ${body}`, `* ${body}`]);
  assert.deepEqual(retire.parseNominations(mixed).entries.map((e) => e.title), ['DemoService soma dois valores']);
  assert.deepEqual(retire.nominationProblems(mixed), ['linha fora do formato']);
});
