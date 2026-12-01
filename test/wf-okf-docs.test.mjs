// Feature pipeline-escreve-okf — entering `docs` by `wf.mjs stage docs` runs
// `okf-migrate --root docs --stamp` and reports it as `okfStamp`, never
// refusing the stage (AC-16). Fixtures: a git repository with a valid bundle
// (unless the row drops it), hooks and scripts copied in, an item in
// `validation` written straight into the state.
// Run: node --test .claude/hooks/wf-okf-docs.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { BASE_MS, code, get, gitFixture, itemDoc, put, readFm, readState, rm, specRows, spans, stampFixture, tree, wf, writeState } from './okf-pipeline2-kit.test.mjs';

const A = 'knowledge/a.md';
const B = 'knowledge/b.md';
const docsTree = (dir) => tree(join(dir, 'docs'));
const appendBody = (root, rel) => put(root, rel, `${get(root, rel)}\nParágrafo novo escrito no item.\n`);

// `{ exit: 2, changed: 0, … }` as written in a cell → object.
const objectOf = (s) => JSON.parse(s.replace(/([{,]\s*)(\w+):/g, '$1"$2":'));

const AC16 = specRows('pipeline-escreve-okf', 'AC-16');
const COL = 'estado na entrada de `docs`';

for (const row of AC16) {
  const estado = row[COL];
  const wantStamp = row['esperado: `okfStamp`'];
  const wantDisk = row['esperado: disco'];
  test(`AC-16.${row.ex}: stage docs with ${estado} → okfStamp ${wantStamp}; disk ${wantDisk}`, async () => {
    const like = /como na linha (\w)/.exec(estado) ? AC16.find((r) => r.ex === /como na linha (\w)/.exec(estado)[1])[COL] : estado;
    const fx = await gitFixture({
      hooks: true,
      scripts: true,
      bundle: !/sem `docs\/index\.md`/.test(estado),
      baseBranch: /sem a branch `development`/.test(estado) ? 'main' : 'development',
    });
    const { dir, root } = fx;
    try {
      const type = /hotfix/.test(estado) ? 'hotfix' : 'fix';
      const state = writeState(dir, { type, stage: 'validation' });
      put(dir, state.artifacts.doc, itemDoc(state.artifacts.doc.slice('docs/'.length)));
      if (/já regenerado e carimbado/.test(estado)) stampFixture(dir);
      if (/corpo de `knowledge\/a\.md` mudou/.test(like)) appendBody(root, A);
      if (/`knowledge\/b\.md` com `\\r`/.test(estado)) put(root, B, get(root, B).replaceAll('\n', '\r\n'));
      const before = docsTree(dir);
      const b0 = get(root, B);

      const r = wf(dir, ['stage', 'docs']);
      assert.equal(r.status, 0, `stage docs is never refused by the stamp: ${r.stderr.slice(0, 300)}`);
      assert.equal(readState(dir)?.stage, 'docs', 'the item is in docs');
      assert.ok(r.json && 'okfStamp' in r.json, `the answer carries okfStamp: ${r.stdout.slice(0, 300)}`);
      const s = r.json.okfStamp;

      if (code(wantStamp) === 'null') assert.equal(s, null);
      else if (/^`\{/.test(wantStamp.trim())) assert.deepEqual(s, objectOf(code(wantStamp)));
      else {
        assert.ok(s && typeof s === 'object', `okfStamp is an object: ${JSON.stringify(s)}`);
        assert.deepEqual(Object.keys(s).sort(), ['changed', 'exit', 'files', 'invalid', 'next']);
        const has = /`files` contém `([^`]+)`/.exec(wantStamp)?.[1];
        if (has) assert.ok(s.files.includes(has), `files has ${has}: ${JSON.stringify(s.files)}`);
        const next = /`next` contém `([^`]+)`/.exec(wantStamp)?.[1];
        if (next) assert.ok(String(s.next).includes(next), `next has ${next}: ${s.next}`);
        if (/`next` `null`/.test(wantStamp)) assert.equal(s.next, null);
        const changed = /`changed` `(\d+)`/.exec(wantStamp)?.[1];
        if (changed !== undefined) assert.equal(s.changed, Number(changed));
        const exit = /`exit` `(\d+)`/.exec(wantStamp)?.[1];
        if (exit !== undefined) assert.equal(s.exit, Number(exit));
        const invalid = /`invalid` cita `([^`]+)`/.exec(wantStamp)?.[1];
        if (invalid) assert.ok(JSON.stringify(s.invalid).includes(invalid), `invalid cites ${invalid}: ${JSON.stringify(s.invalid)}`);
      }

      if (/nenhum arquivo muda/.test(wantDisk)) assert.deepEqual(docsTree(dir), before, 'no file changes');
      if (/intocado/.test(wantDisk)) assert.equal(get(root, spans(wantDisk)[0]), b0, `${spans(wantDisk)[0]} untouched`);
      if (/posterior ao instante da base|carimbado/.test(wantDisk)) {
        const ts = readFm(get(root, A) ?? '')?.data.timestamp;
        assert.ok(Date.parse(ts) > BASE_MS, `knowledge/a.md stamped after the base instant: ${ts}`);
      }
    } finally {
      rm(dir);
    }
  });
}
