// Feature pipeline-escreve-okf — `wf.mjs start` seeds the item doc from the
// template (AC-11) and refuses a slug outside kebab-case or a hotfix kind
// outside incident/small (AC-26). Fixtures: a git repository in os.tmpdir()
// with the repository's hooks and templates copied in.
// Run: node --test .claude/hooks/wf-okf-start.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { TODAY, argvOf, code, get, gitFixture, put, readFm, rm, specRows, spans, tree, wf } from './okf-pipeline2-kit.test.mjs';

const CAP = { features: 'Feature', fixes: 'Fix', hotfixes: 'Hotfix' };
const pathOf = (cell) => code(cell).replace('<hoje>', TODAY());
const docsTree = (dir) => tree(join(dir, 'docs'));

// A repository with templates and docs/features/ (unless `noFeatures`).
async function startRepo({ noFeatures = false } = {}) {
  const fx = await gitFixture({ bundle: false, hooks: true, templates: true, docs: noFeatures ? {} : { 'features/2026-01-01-outro.md': '# Feature: outro\n' } });
  return fx.dir;
}

// ------------------------------------------------------------------- AC-11

for (const row of specRows('pipeline-escreve-okf', 'AC-11')) {
  const estado = row['estado do repositório'];
  const wantFile = row['esperado: arquivo'];
  const wantSeed = row['esperado: `docSeed`'];
  test(`AC-11.${row.ex}: ${row.comando} with ${estado} → ${wantFile}, docSeed ${wantSeed}`, async () => {
    const dir = await startRepo({ noFeatures: /sem a pasta `docs\/features\/`/.test(estado) });
    try {
      const args = argvOf(code(row.comando));
      const docRel = `docs/features/${TODAY()}-${args[1]}.md`;
      if (/já existe com `# Rascunho`/.test(estado)) put(dir, docRel, `${spans(estado)[0]}\n`);
      if (/sem `docs\/templates\/feature\.md`/.test(estado)) rmSync(join(dir, 'docs', 'templates', 'feature.md'));
      if (/`---` sem fechamento/.test(estado)) put(dir, 'docs/templates/feature.md', '---\ntype: Template\ntitle: "Template"\n# Feature: <name>\n\n- **Slug:** <slug>\n');
      if (/outro item ativo/.test(estado)) {
        const other = wf(dir, ['start', 'item-ativo', 'fix']);
        assert.equal(other.status, 0, `fixture: another item is active: ${other.stderr}`);
      }
      const before = docsTree(dir);
      const r = wf(dir, args);
      const exit = /exit `(\d+)`/.exec(wantFile)?.[1];
      assert.equal(r.status, exit === undefined ? 0 : Number(exit), `exit; stderr ${r.stderr.slice(0, 300)}`);
      if (/^ausente/.test(wantSeed.trim())) assert.ok(!r.stdout.includes('docSeed'), `no docSeed: ${r.stdout}`);
      else assert.equal(r.json?.docSeed, code(wantSeed), `docSeed: ${r.stdout.slice(0, 300)}`);
      if (/^nenhum arquivo criado/.test(wantFile)) assert.deepEqual(docsTree(dir), before, 'no file created');
      else if (/^bytes iguais aos de antes/.test(wantFile)) assert.deepEqual(docsTree(dir), before, 'the existing doc is untouched');
      else {
        const rel = pathOf(wantFile);
        const text = get(dir, rel);
        assert.ok(text !== null, `${rel} created`);
        assert.equal(r.json?.artifacts?.doc, rel, 'the doc is the one of artifacts.doc');
        const fm = readFm(text);
        assert.ok(fm, `${rel} opens with a frontmatter:\n${text.slice(0, 300)}`);
        assert.equal(fm.data.type, CAP[rel.split('/')[1]]);
        const created = Object.keys(docsTree(dir)).filter((f) => !(f in before));
        assert.deepEqual(created, [rel.slice('docs/'.length)], 'only the item doc is created');
      }
    } finally {
      rm(dir);
    }
  });
}

// ------------------------------------------------------------------- AC-26

for (const row of specRows('pipeline-escreve-okf', 'AC-26')) {
  const want = row['esperado'];
  test(`AC-26.${row.ex}: ${row.comando} → ${want}`, async () => {
    const dir = await startRepo();
    try {
      const before = docsTree(dir);
      const r = wf(dir, argvOf(code(row.comando)));
      if (/^aceito/.test(want)) {
        assert.equal(r.status, 0, `accepted: ${r.stderr.slice(0, 300)}`);
        const rel = spans(want)[0].replace('<hoje>', TODAY());
        assert.ok(get(dir, rel) !== null, `${rel} created`);
        return;
      }
      assert.equal(r.status, Number(/exit `(\d+)`/.exec(want)[1]), `refused: ${r.stdout.slice(0, 200)}`);
      const cited = /stderr cita `([^`]+)`/.exec(want)?.[1];
      if (cited) assert.ok(r.stderr.includes(cited), `stderr cites ${cited}: ${r.stderr}`);
      assert.equal(get(dir, '.claude/state/current.json'), null, 'no state written');
      assert.deepEqual(docsTree(dir), before, 'no file written');
    } finally {
      rm(dir);
    }
  });
}
