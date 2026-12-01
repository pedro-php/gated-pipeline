// Feature pipeline-escreve-okf — choices of the implementation that the
// approved rows leave open (`## Decisões` of the item doc), pinned:
//   - `stage docs` stamps also when the item is already in docs (AC-16; a
//     re-run is a fixed point, R-1);
//   - `spec-question` refuses when the validator cannot run at all (AC-14,
//     fail closed: nothing was checked);
//   - `--no-summary` follows the value rule of `--no-okf` in any position
//     (AC-18): a flag is never taken as the reason.
// Run: node --test .claude/hooks/wf-okf-decisions.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync } from 'node:fs';
import { join } from 'node:path';
import { get, gitFixture, itemDoc, okDoc, put, readState, rm, stripFm, wf, writeState } from './okf-pipeline2-kit.test.mjs';

test('AC-16: stage docs on an item already in docs runs the stamp again — okfStamp with changed 0 on a stamped bundle', async () => {
  const fx = await gitFixture({ hooks: true, scripts: true });
  try {
    const state = writeState(fx.dir, { type: 'fix', stage: 'validation' });
    put(fx.dir, state.artifacts.doc, itemDoc(state.artifacts.doc.slice('docs/'.length)));
    const first = wf(fx.dir, ['stage', 'docs']);
    assert.equal(first.status, 0, first.stderr);
    assert.ok(first.json?.okfStamp?.changed > 0, `the first entry stamps the new item doc: ${JSON.stringify(first.json?.okfStamp)}`);
    const again = wf(fx.dir, ['stage', 'docs']);
    assert.equal(again.status, 0, again.stderr);
    assert.equal(readState(fx.dir)?.stage, 'docs');
    assert.deepEqual(again.json?.okfStamp, { exit: 0, changed: 0, files: [], invalid: [], next: null });
  } finally {
    rm(fx.dir);
  }
});

test('AC-14: spec-question refuses with "bundle OKF inválido" when the validator cannot read the bundle — and names no content', async () => {
  const fx = await gitFixture({ hooks: true });
  const unreadable = join(fx.root, 'knowledge', 'b.md');
  try {
    const started = wf(fx.dir, ['start', 'x', 'feature']);
    assert.equal(started.status, 0, started.stderr);
    const docRel = started.json.artifacts.doc;
    const body = [
      '# Feature: x',
      '',
      '## Especificações',
      '- [ ] **AC-1** — faz X · **Sem tabela:** fixture sem exemplos · **Falha:** X não acontece',
      '',
      '## Regras',
      '- **R-1** — vale sempre.',
      '',
      '## Interface',
      '- _(nenhum)_',
      '',
      '## Perguntas das amostras',
      '- _(nenhuma)_',
      '',
      '## Spec publicada',
      '- https://claude.ai/public/artifacts/fixture-spec',
      '',
    ].join('\n');
    put(fx.dir, docRel, okDoc(docRel.slice('docs/'.length), { title: 'x', description: 'Faz o envio agendado escolher o horário certo.', body }));
    // The control: with the bundle readable the question is printed. A new
    // feature is marked `interview: 1`; the escape skips only that check.
    const ok = wf(fx.dir, ['spec-question', '--no-interview', 'fixture']);
    assert.equal(ok.status, 0, `control: ${ok.stderr}`);
    chmodSync(unreadable, 0o000);
    const r = wf(fx.dir, ['spec-question']);
    assert.equal(r.status, 1, `refused: ${r.stdout}`);
    assert.match(r.stderr, /bundle OKF inválido/);
    assert.match(r.stderr, /knowledge\/b\.md/, 'the refusal names the file the validator could not read');
  } finally {
    chmodSync(unreadable, 0o644);
    rm(fx.dir);
  }
});

test('AC-18: finish --no-summary --no-okf "x" refuses — a flag is never the reason of --no-summary — and the item stays in docs', async () => {
  const fx = await gitFixture({ hooks: true, scripts: true });
  try {
    const state = writeState(fx.dir, { type: 'hotfix', stage: 'docs' });
    put(fx.dir, state.artifacts.doc, itemDoc(state.artifacts.doc.slice('docs/'.length), { published: false }));
    put(fx.root, 'knowledge/a.md', stripFm(get(fx.root, 'knowledge/a.md')));
    const r = wf(fx.dir, ['finish', '--no-summary', '--no-okf', 'x']);
    assert.equal(r.status, 1, `refused: ${r.stdout.slice(0, 300)}`);
    assert.match(r.stderr, /--no-summary needs a reason/);
    const after = readState(fx.dir);
    assert.equal(after?.stage, 'docs');
    assert.ok(!('summaryWaived' in after) && !('okfWaived' in after), 'nothing recorded');
  } finally {
    rm(fx.dir);
  }
});
