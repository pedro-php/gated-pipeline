// Feature pipeline-escreve-okf — `wf.mjs finish` checks the full OKF state
// (AC-17) and accepts the recorded escape `--no-okf "<motivo>"`, which never
// covers pii-suspect (AC-18). Fixtures: a git repository with a valid bundle
// (unless the row drops it), hooks and scripts copied in, an item in `docs`
// written straight into the state.
// Run: node --test .claude/hooks/wf-okf-finish.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  archived,
  argvOf,
  get,
  gitFixture,
  itemDoc,
  phoneInCell,
  plainWithLines,
  provisional,
  put,
  readState,
  rm,
  setField,
  specRows,
  spans,
  stampFixture,
  stripFm,
  wf,
  writeState,
} from './okf-pipeline2-kit.test.mjs';

const A = 'knowledge/a.md';
const appendBody = (root, rel, text = 'Parágrafo novo escrito no item.') => put(root, rel, `${get(root, rel)}\n${text}\n`);

// What the stderr of a refusal must and must not carry, from an `esperado` cell.
function stderrParts(want) {
  const seg = /stderr com (.*?)(?:; |$)/.exec(want)?.[1] ?? '';
  const [pos, neg = ''] = seg.split(/ e sem /);
  return { has: spans(pos), lacks: spans(neg), summary: /recusa do resumo/.test(want) };
}

function assertOutcome(r, dir, want) {
  if (/conclui/.test(want)) {
    assert.equal(r.status, 0, `finish concludes: ${r.stderr.slice(0, 500)}`);
    assert.equal(readState(dir), null, 'the item is archived');
    const arch = archived(dir);
    assert.ok(arch, 'an archived state exists');
    for (const [, key, value] of want.matchAll(/`(\w+)` = `([^`]+)`/g)) assert.equal(arch[key], value, `archived ${key}`);
    return;
  }
  assert.equal(r.status, Number(/exit `(\d+)`/.exec(want)[1]), `finish refuses: ${r.stdout.slice(0, 300)}`);
  const { has, lacks, summary } = stderrParts(want);
  for (const s of has) assert.ok(r.stderr.includes(s), `stderr has ${s}:\n${r.stderr}`);
  for (const s of lacks) assert.ok(!r.stderr.includes(s), `stderr lacks ${s}:\n${r.stderr}`);
  if (summary) assert.match(r.stderr, /Resumo publicado/, 'the summary refusal');
  const state = readState(dir);
  assert.equal(state?.stage, 'docs', 'the item stays in docs');
  if (/estado sem `okfWaived`/.test(want)) assert.ok(!('okfWaived' in state), 'no okfWaived recorded');
}

// ------------------------------------------------------------------- AC-17

const AC17 = specRows('pipeline-escreve-okf', 'AC-17');
const COL17 = 'estado do bundle (resto do `finish` em ordem)';

for (const row of AC17) {
  const estado = row[COL17];
  test(`AC-17.${row.ex}: finish of a ${row.item} with ${estado} → ${row['esperado']}`, async () => {
    const like = /^como na linha (\w)/.exec(estado) ? AC17.find((r) => r.ex === /^como na linha (\w)/.exec(estado)[1])[COL17] : estado;
    const fx = await gitFixture({ hooks: true, scripts: true, bundle: !/sem `docs\/index\.md`/.test(estado) });
    const { dir, root } = fx;
    try {
      const state = writeState(dir, { type: row.item, stage: 'docs' });
      const docRel = state.artifacts.doc;
      put(dir, docRel, itemDoc(docRel.slice('docs/'.length), { published: !/sem link em `## Resumo publicado`/.test(estado) }));
      if (!/sem `docs\/index\.md`/.test(estado)) stampFixture(dir);
      const link = spans(like).find((x) => x.startsWith('['));
      if (/com o link/.test(like)) appendBody(root, A, `Ver ${link} aqui.`);
      if (/`description` de `knowledge\/a\.md` mudada/.test(like)) put(root, A, setField(get(root, A), 'description', JSON.stringify('Outra descrição escrita à mão.')));
      if (/doc do item com `description` = o texto provisório/.test(like)) put(dir, docRel, setField(get(dir, docRel), 'description', JSON.stringify(await provisional())));
      if (/corpo de `knowledge\/a\.md` mudou/.test(like)) appendBody(root, A);
      const cmd = spans(estado).find((x) => x.startsWith('finish'));
      const r = wf(dir, cmd ? argvOf(cmd) : ['finish']);
      assertOutcome(r, dir, row['esperado']);
    } finally {
      rm(dir);
    }
  });
}

// ------------------------------------------------------------------- AC-18

const AC18 = specRows('pipeline-escreve-okf', 'AC-18');

// The state cell with every "o mesmo da linha X" expanded.
function estado18(row) {
  const m = /^o mesmo da linha (\w)(.*)$/.exec(row.estado);
  return m ? `${estado18(AC18.find((r) => r.ex === m[1]))}${m[2]}` : row.estado;
}

for (const row of AC18) {
  const estado = estado18(row);
  test(`AC-18.${row.ex}: ${row.comando} with ${row.estado} → ${row['esperado']}`, async () => {
    const fx = await gitFixture({ hooks: true, scripts: true });
    const { dir, root } = fx;
    try {
      const cmds = spans(row.comando).filter((x) => /^(finish|bail)/.test(x));
      const bail = cmds.find((x) => x.startsWith('bail'));
      const type = /\(hotfix\)/.test(row.comando) ? 'hotfix' : 'feature';
      const startStage = bail ? spans(row.comando).find((x) => x === 'implementation') : 'docs';
      const state = writeState(dir, { type, stage: startStage });
      const published = !/sem resumo publicado|sem link em `## Resumo publicado`/.test(estado);
      put(dir, state.artifacts.doc, itemDoc(state.artifacts.doc.slice('docs/'.length), { published }));
      if (/telefone/.test(estado)) {
        const n = Number(/linha (\d+)/.exec(estado)[1]);
        put(root, A, plainWithLines({ [n]: `Ligue ${phoneInCell(estado)} hoje` }));
      } else if (/`knowledge\/a\.md` sem frontmatter/.test(estado)) put(root, A, stripFm(get(root, A)));
      if (bail) {
        const b = wf(dir, argvOf(bail));
        assert.equal(b.status, 0, `fixture: ${bail}: ${b.stderr}`);
      }
      const r = wf(dir, argvOf(cmds.find((x) => x.startsWith('finish'))));
      assertOutcome(r, dir, row['esperado']);
    } finally {
      rm(dir);
    }
  });
}
