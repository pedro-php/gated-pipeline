// Item token-ledger — AC-10 (`card --write` rewrites docs/knowledge/custo-tokens.md).
// Run: node --test .claude/hooks/token-ledger-card.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { withWorld, callLine, docText, sectionMd, sectionOf, iso } from './token-ledger-kit.mjs';
import { rmSync } from 'node:fs';
import { join } from 'node:path';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');

const CARD = 'docs/knowledge/custo-tokens.md';
const NO_DATA = '## Custo em tokens\n\n<!-- gerado por token-ledger.mjs; não edite -->\n\n- **Total:** sem dados — nenhum transcrito do item\n';
const out = (id, ts, input, branch = 'main') => callLine({ id, ts, branch, usage: { input_tokens: input } });
const OPUS_USD = (n) => (n * 4) / 1e6; // 1.250.000 input -> US$ 5,00

function foraDeItem(card) {
  return sectionOf(card, '## Fora de item') ?? [];
}
function rowOf(lines, day) {
  return lines.find((l) => l.includes(day));
}
function cardRun(w, extra = []) {
  const r = w.run(['card', '--write', ...extra]);
  assert.equal(r.status, 0, r.stderr);
  return w.read(CARD);
}

for (const row of specRows('token-ledger', 'AC-10')) {
  test(`AC-10 ${row.ex}: ${row['entrada']} -> ${row['esperado']}`, () => {
    if (row.ex === 'a') {
      const docs = {
        'docs/features/2026-10-01-f1.md': docText({ section: sectionMd({ usd: '10,00' }) }),
        'docs/features/2026-10-02-f2.md': docText({ section: sectionMd({ usd: '30,00' }) }),
        'docs/features/2026-10-03-f3.md': docText({ section: NO_DATA }),
      };
      withWorld({ docs }, (w) => {
        const card = cardRun(w);
        const faixa = sectionOf(card, '## Por faixa');
        assert.ok(faixa, '## Por faixa present');
        const line = faixa.find((l) => /\bfeature\b/.test(l));
        assert.ok(line, 'feature line');
        const cells = line.split('|').map((c) => c.trim());
        assert.ok(cells.includes('2'), `2 items: ${line}`);
        assert.ok(cells.filter((c) => c === '20,00').length >= 2, `mean and median 20,00: ${line}`);
        const item = sectionOf(card, '## Por item');
        assert.ok(item.some((l) => l.includes('f3') && l.includes('sem dados')), 'item without data is listed as sem dados');
      });
      return;
    }
    if (row.ex === 'b') {
      withWorld({}, (w) => {
        w.transcripts([out('o1', iso('2026-10-01'), 250000)]);
        const first = foraDeItem(cardRun(w));
        const line = rowOf(first, '2026-10-01');
        assert.ok(line, 'day 2026-10-01 row created while the transcript still exists');
        w.resetTranscripts();
        w.transcripts([out('o2', iso('2026-10-13'), 1000)]);
        const second = foraDeItem(cardRun(w));
        assert.equal(rowOf(second, '2026-10-01'), line, 'row before the oldest transcript is copied unchanged');
        assert.ok(rowOf(second, '2026-10-13'));
      });
      return;
    }
    if (row.ex === 'c') {
      withWorld({}, (w) => {
        w.transcripts([out('o1', iso('2026-10-20'), 1250000)]);
        const first = rowOf(foraDeItem(cardRun(w)), '2026-10-20');
        assert.ok(first.includes('5,00'), first);
        w.resetTranscripts();
        w.transcripts([out('o0', iso('2026-10-13'), 1000), out('o2', iso('2026-10-20'), 1750000)]);
        const second = rowOf(foraDeItem(cardRun(w)), '2026-10-20');
        assert.ok(second.includes('7,00'), second);
        assert.ok(!second.includes('5,00'));
        assert.equal(OPUS_USD(1750000), 7);
      });
      return;
    }
    if (row.ex === 'd' || row.ex === 'h') {
      withWorld({}, (w) => {
        const ts = row.ex === 'd' ? '2026-10-21T02:00:00.000Z' : '2026-10-21T03:00:00.000Z';
        w.transcripts([out('o1', ts, 1000)]);
        const lines = foraDeItem(cardRun(w));
        const want = row.ex === 'd' ? '2026-10-20' : '2026-10-21';
        const other = row.ex === 'd' ? '2026-10-21' : '2026-10-20';
        assert.ok(rowOf(lines, want), `counts on ${want}`);
        assert.ok(!rowOf(lines, other), `no row for ${other}`);
      });
      return;
    }
    if (row.ex === 'e') {
      withWorld({}, (w) => {
        const card = cardRun(w);
        assert.match(card, /^---\n[\s\S]*?\n---\n/, 'OKF frontmatter');
        for (const h of ['## Por item', '## Por faixa', '## Fora de item']) assert.ok(card.includes(`${h}\n`), h);
      });
      return;
    }
    if (row.ex === 'f') {
      withWorld({ docs: { 'docs/features/2026-10-01-f1.md': docText({ section: sectionMd() }) } }, (w) => {
        const faixa = sectionOf(cardRun(w), '## Por faixa');
        const line = faixa.find((l) => /\bretire\b/.test(l));
        assert.ok(line, 'retire line present');
        const cells = line.split('|').map((c) => c.trim());
        assert.ok(cells.includes('0'), 'zero items');
        assert.ok(cells.includes('—'), 'dash in the averages');
      });
      return;
    }
    // g: unreadable US$ in a Fora de item line of the current card
    withWorld({}, (w) => {
      w.transcripts([out('o1', iso('2026-10-01'), 250000)]);
      cardRun(w);
      w.resetTranscripts();
      w.transcripts([out('o2', iso('2026-10-13'), 1000)]);
      const lines = w.read(CARD).split('\n');
      const n = lines.findIndex((l) => l.includes('2026-10-01'));
      assert.ok(n >= 0);
      lines[n] = lines[n].replace(/(\d+(?:\.\d{3})*,\d{2})(?!.*\d+(?:\.\d{3})*,\d{2})/, 'abc');
      assert.ok(lines[n].includes('abc'));
      w.write(CARD, lines.join('\n'));
      const before = w.snap();
      const r = w.run(['card', '--write']);
      assert.equal(r.status, 1);
      assert.ok(r.stderr.includes(`custo-tokens.md: linha ${n + 1} ilegível`), r.stderr);
      assert.deepEqual(w.snap(), before, 'card (and everything else) intact');
    });
  });
}

test('AC-10 Por item: date descending, slug ascending, one line per doc; a doc without the section is "sem dados — seção ausente"; same slug in two folders gives two lines', () => {
  const docs = {
    'docs/features/2026-10-05-zeta.md': docText({ section: sectionMd() }),
    'docs/features/2026-10-05-alfa.md': docText({ section: sectionMd() }),
    'docs/fixes/2026-10-09-conserto.md': docText({ section: sectionMd() }),
    'docs/hotfixes/2026-10-01-sem-secao.md': docText(),
    'docs/features/2026-10-02-dupla.md': docText({ section: sectionMd() }),
    'docs/fixes/2026-10-02-dupla.md': docText({ section: sectionMd() }),
  };
  withWorld({ docs }, (w) => {
    const item = sectionOf(cardRun(w), '## Por item').filter((l) => /\d{4}-\d{2}-\d{2}/.test(l) && !/^\|\s*-/.test(l) && !/^\|\s*data\b/i.test(l));
    const slugs = item.map((l) => /(?:zeta|alfa|conserto|sem-secao|dupla)/.exec(l)?.[0]);
    assert.deepEqual(slugs, ['conserto', 'alfa', 'zeta', 'dupla', 'dupla', 'sem-secao']);
    assert.ok(item.find((l) => l.includes('sem-secao')).includes('sem dados — seção ausente'));
  });
});

test('AC-10 without --write card prints and touches no file', () => {
  withWorld({ docs: { 'docs/features/2026-10-01-f1.md': docText({ section: sectionMd() }) } }, (w) => {
    const before = w.snap();
    const r = w.run(['card']);
    assert.equal(r.status, 0, r.stderr);
    assert.ok(r.stdout.includes('## Por faixa'));
    assert.deepEqual(w.snap(), before);
  });
});

test('token-ledger AC-10 Falha outside-item row of a day whose sessions were deleted survives card --write', () => {
  withWorld({}, (w) => {
    // Session A (main checkout): active on 10-19 and resumed on 10-21, so it outlives session B.
    w.transcripts([out('a1', iso('2026-10-19', '15:00'), 250000, 'development'), out('a2', iso('2026-10-21', '15:00'), 250000, 'development')], { session: 'sessA' });
    // Session B: only 10-20, deleted first by cleanupPeriodDays (by last activity).
    w.transcripts([out('b1', iso('2026-10-20', '15:00'), 1250000, 'development')], { session: 'sessB' });
    const rows = (card) => foraDeItem(card).filter((l) => /^\| \d{4}-/.test(l));
    const before = rows(cardRun(w));
    assert.deepEqual(before, [
      '| 2026-10-21 | 250.000 | 0 | 0 | 0 | 0 | 1,00 |',
      '| 2026-10-20 | 1.250.000 | 0 | 0 | 0 | 0 | 5,00 |',
      '| 2026-10-19 | 250.000 | 0 | 0 | 0 | 0 | 1,00 |',
    ]);
    rmSync(join(w.root, 'proj', 'sessB.jsonl'));
    assert.deepEqual(rows(cardRun(w)), before, 'the 10-20 row (no transcript left for that day) is kept');
  });
});

test('token-ledger AC-10 c a day still covered by transcripts is recomputed even when its outside calls moved to an item', () => {
  withWorld({}, (w) => {
    // No doc for foo yet: its worktree calls are outside any item (AC-2.g).
    w.transcripts([out('f1', iso('2026-10-20'), 1250000, 'worktree-foo')]);
    assert.ok(rowOf(foraDeItem(cardRun(w)), '2026-10-20'));
    // The item's doc lands: the same calls now belong to foo, so the 10-20 outside row goes away (R-3).
    w.write('docs/features/2026-10-20-foo.md', docText());
    assert.equal(rowOf(foraDeItem(cardRun(w)), '2026-10-20'), undefined);
  });
});
