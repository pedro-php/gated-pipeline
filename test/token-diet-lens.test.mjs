// Feature token-diet — measuring the lenses: who raised a finding
// (`lensRaisers`, AC-14), whether a result cell is a confirmation
// (`isConfirmedResult`, AC-15), the window JSON of
// `gate-stats.mjs --lens` (AC-16) and the fold decision `foldLenses` (AC-17,
// R-4).
//
// AC-16 fixtures: git repos in os.tmpdir() with item docs carrying a
// `Rodadas do portão` table and the ledger at its default place
// (`<root>/.git/gated-gate/lens-runs.jsonl`).
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/token-diet-lens.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import * as stats from './gate-stats.mjs';
import { cleanup, fixtureRepo, ledgerFile, list, ok, pick, rng, roundsDoc, runHook, spans, state, unwrap, wfx, writeAbs } from './token-diet-kit.test.mjs';
import { write } from './test-kit.mjs';


const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
after(cleanup);

const fn = (name) => {
  assert.equal(typeof stats[name], 'function', `gate-stats.mjs exports ${name}`);
  return stats[name];
};

// ------------------------------------------------------------------ AC-14

for (const row of specRows('token-diet', 'AC-14')) {
  test(`AC-14.${row.ex}: lensRaisers(${row['célula']}) → ${row['esperado']}`, () => {
    assert.deepEqual(fn('lensRaisers')(unwrap(row['célula'])), list(row['esperado']));
  });
}

// ------------------------------------------------------------------ AC-15

for (const row of specRows('token-diet', 'AC-15')) {
  test(`AC-15.${row.ex}: isConfirmedResult(${row['célula']}) → ${row['esperado']}`, () => {
    assert.equal(fn('isConfirmedResult')(unwrap(row['célula'])), JSON.parse(unwrap(row['esperado'])));
  });
}

// ------------------------------------------------------------------ AC-16

const AC16 = specRows('token-diet', 'AC-16');

// Ledger cell → [{ slug, lens, tier } | { raw }] in file order.
function ledgerOf(cell) {
  const c = String(cell).trim();
  if (c === 'ausente') return null;
  const range = /^`item-(\d+)` … `item-(\d+)`, ([\w-]+), `(\w+)`, nessa ordem$/.exec(c);
  if (range) {
    const [, a, b, lens, tier] = range;
    const out = [];
    for (let i = Number(a); i <= Number(b); i++) out.push({ slug: `item-${String(i).padStart(a.length, '0')}`, lens, tier });
    return out;
  }
  const both = /; ambos `(\w+)`$/.exec(c);
  const tierAll = both ? both[1] : 'reduced';
  const body = both ? c.slice(0, both.index) : c;
  const out = [];
  for (const clause of body.split('; ')) {
    const m = /^(.+?): (.+)$/.exec(clause);
    assert.ok(m, `ledger clause understood: ${clause}`);
    // Subjects: `slug` optionally followed by (`tier`).
    const subjects = [...m[1].matchAll(/`([a-z0-9-]+)`(?: \(`(\w+)`\))?/g)].map((s) => ({ slug: s[1], tier: s[2] ?? tierAll }));
    assert.ok(subjects.length, `subjects in ${m[1]}`);
    const rhs = m[2];
    const seq = /^([\w-]+) `(\w+)` e depois ([\w-]+) `(\w+)`$/.exec(rhs);
    const trunc = /^([\w-]+) \+ 1 linha truncada \(`([^`]+)`\)$/.exec(rhs);
    for (const s of subjects) {
      if (seq) {
        out.push({ slug: s.slug, lens: seq[1], tier: seq[2] });
        out.push({ slug: s.slug, lens: seq[3], tier: seq[4] });
      } else if (trunc) {
        out.push({ slug: s.slug, lens: trunc[1], tier: s.tier });
        out.push({ raw: trunc[2] });
      } else {
        for (const lens of rhs.split(' e ')) {
          assert.match(lens, /^[\w-]+$/, `lens understood: ${lens}`);
          out.push({ slug: s.slug, lens, tier: s.tier });
        }
      }
    }
  }
  return out;
}

// Lines spec of a doc → table rows.
let seq = 0;
function rowsOf(spec) {
  const rows = [];
  for (const part of spec.split(' + ')) {
    const p = part.trim();
    let m;
    if ((m = /^1 linha `([^`]+)` CONFIRMED$/.exec(p))) rows.push({ lente: m[1], resultado: 'CONFIRMED' });
    else if ((m = /^1 linha `([^`]+)` com resultado `([^`]+)`$/.exec(p))) rows.push({ lente: m[1], resultado: m[2] });
    else if ((m = /^1 linha com lente `([^`]+)` e resultado `([^`]+)`$/.exec(p))) rows.push({ lente: m[1], resultado: m[2] });
    else if ((m = /^1 linha `([^`]+)` (\S+)$/.exec(p))) rows.push({ lente: m[1], resultado: m[2] });
    else if ((m = /^o mesmo achado nas rodadas (\d+) e (\d+), `([^`]+)`, (\S+)$/.exec(p))) {
      const achado = `[major] same${++seq}.ts:1 — o mesmo achado`;
      rows.push({ round: Number(m[1]), achado, lente: m[3], resultado: m[4] }, { round: Number(m[2]), achado, lente: m[3], resultado: m[4] });
    } else assert.fail(`doc lines understood: ${p}`);
  }
  return rows.map((r) => ({ achado: `[major] f${++seq}.ts:1 — achado ${seq}`, ...r }));
}

// Docs cell → Map slug → rows (the doc exists; rows may be empty).
function docsOf(cell, ledger) {
  const c = String(cell).trim();
  const docs = new Map();
  if (c === 'nenhum') return docs;
  const same = /^os mesmos de (\w)$/.exec(c);
  if (same) return docsOf(AC16.find((r) => r.ex === same[1])['docs na árvore'], ledger);
  const slugs = () => [...new Set((ledger ?? []).filter((l) => l.slug).map((l) => l.slug))];
  const all = /^todos; só `item-(\d+)` … `item-(\d+)` com (.+)$/.exec(c);
  if (all) {
    for (const s of slugs()) docs.set(s, []);
    for (let i = Number(all[1]); i <= Number(all[2]); i++) docs.set(`item-${String(i).padStart(all[1].length, '0')}`, rowsOf(all[3]));
    return docs;
  }
  const each = /^cada um: (.+)$/.exec(c);
  if (each) {
    for (const s of slugs()) docs.set(s, rowsOf(each[1]));
    return docs;
  }
  for (const clause of c.split('; ')) {
    let m;
    if ((m = /^(?:só )?`([a-z0-9-]+)`: (.+)$/.exec(clause))) docs.set(m[1], rowsOf(m[2]));
    else if ((m = /^`([a-z0-9-]+)` sem linhas$/.exec(clause))) docs.set(m[1], []);
    else if ((m = /^`([a-z0-9-]+)`$/.exec(clause))) docs.set(m[1], []);
    else assert.fail(`docs clause understood: ${clause}`);
  }
  return docs;
}

const ACTIVE = /o item ativo `([a-z0-9-]+)`/;

// "r/f/c/s" → { runs, found, confirmed, soloConfirmed }; null runs allowed.
function quad(cell) {
  const [runs, found, confirmed, solo] = unwrap(cell).split('/');
  const n = (v) => (v === 'null' ? null : Number(v));
  return { runs: n(runs), found: n(found), confirmed: n(confirmed), soloConfirmed: n(solo) };
}

// stats.lenses as an object keyed by lens, or an array of { lens, … }.
function lensEntry(lenses, name) {
  if (Array.isArray(lenses)) return lenses.find((l) => l?.lens === name);
  return lenses?.[name];
}

for (const row of AC16) {
  test(`AC-16.${row.ex}: gate-stats ${row['opções']} — ledger ${row.ledger} · docs ${row['docs na árvore']} → ${row['esperado: `runsSource`']}`, () => {
    const ledger = ledgerOf(row.ledger);
    const docs = docsOf(row['docs na árvore'], ledger);
    const active = ACTIVE.exec(row.ledger)?.[1] ?? null;
    const files = {};
    let day = 0;
    for (const [slug, rows] of docs) {
      if (slug === active) continue;
      day++;
      files[`docs/features/2026-01-${String(day).padStart(2, '0')}-${slug}.md`] = roundsDoc(slug, rows);
    }
    const root = fixtureRepo(files, { protocol: false, mutation: false });
    if (active) {
      ok(wfx(root, ['start', active, 'feature']), `wf start ${active}`);
      write(root, state(root).artifacts.doc, roundsDoc(active, docs.get(active) ?? []));
    }
    if (ledger) {
      const t0 = Date.parse('2026-02-01T00:00:00.000Z');
      const text = ledger.map((l, i) => (l.raw !== undefined ? l.raw : JSON.stringify({ slug: l.slug, round: 1, lens: l.lens, tier: l.tier, at: new Date(t0 + i * 1000).toISOString() }))).join('\n');
      writeAbs(ledgerFile(root), `${text}\n`);
    }
    const r = runHook(root, 'gate-stats.mjs', unwrap(row['opções']).split(' '));
    const src = String(row['esperado: `runsSource`']).trim();
    if (/exit 1/.test(src)) {
      assert.equal(r.status, 1, `exit 1: ${r.stdout.slice(0, 200)}`);
      assert.ok(r.stderr.includes(spans(src)[0]), `stderr names ${spans(src)[0]}: ${r.stderr}`);
      return;
    }
    assert.equal(r.status, 0, r.stderr);
    const out = r.json;
    assert.ok(out && typeof out === 'object', `JSON on stdout: ${r.stdout.slice(0, 200)}`);
    for (const k of ['runsSource', 'tier', 'window', 'items', 'lenses', 'unattributedConfirmed', 'ledgerErrors']) assert.ok(k in out, `key ${k}`);
    assert.equal(out.window, 20);
    assert.equal(out.runsSource, unwrap(src));
    assert.ok(Array.isArray(out.items) && out.items.length <= 20, 'items: at most 20 slugs');
    if (active) assert.ok(!out.items.includes(active), 'the active item is never in the window');
    for (const lens of ['input-validation', 'contract']) {
      const cell = row[`esperado: \`${lens}\` (runs/found/confirmed/solo)`];
      const got = lensEntry(out.lenses, lens);
      if (String(cell).trim() === 'ausente') assert.equal(got, undefined, `${lens} absent: ${JSON.stringify(got)}`);
      else {
        const { runs, found, confirmed, soloConfirmed } = got ?? {};
        assert.deepEqual({ runs, found, confirmed, soloConfirmed }, quad(cell), lens);
      }
    }
    const [u, e] = unwrap(row['esperado: `unattributedConfirmed` / `ledgerErrors`']).split('/').map(Number);
    assert.equal(out.unattributedConfirmed, u, 'unattributedConfirmed');
    assert.equal(out.ledgerErrors, e, 'ledgerErrors');
  });
}

// The column names read above, spelled out for the runner check:
// row['esperado: `input-validation` (runs/found/confirmed/solo)']
// row['esperado: `contract` (runs/found/confirmed/solo)']

test('AC-16: LENS_WINDOW is 20 and LENS_MIN_RUNS is 10', () => {
  assert.equal(stats.LENS_WINDOW, 20);
  assert.equal(stats.LENS_MIN_RUNS, 10);
});

// ------------------------------------------------------------------ AC-17

// One row → the foldLenses input.
function foldInput(row) {
  const lens = unwrap(row.lente);
  const runsCell = String(row['runs na janela']).trim();
  const outside = /fora de `stats\.lenses`/.test(runsCell);
  const dash = (v) => String(v).trim() === '—';
  const items = dash(row['itens na janela']) ? 20 : Number(row['itens na janela']);
  const s = {
    runsSource: 'ledger',
    tier: 'reduced',
    window: 20,
    items: Array.from({ length: items }, (_, i) => `item-${i + 1}`),
    lenses: {},
    unattributedConfirmed: 0,
    ledgerErrors: 0,
  };
  if (!outside) {
    s.lenses[lens] = {
      runs: dash(runsCell) ? null : Number(runsCell),
      found: 0,
      confirmed: 0,
      soloConfirmed: dash(row.soloConfirmed) ? 0 : Number(row.soloConfirmed),
    };
  }
  const st = String(row['estatística']).trim();
  if (st !== 'limpa') {
    const m = /^`(\w+)` `?(\w+)`?$/.exec(st);
    assert.ok(m, `estatística understood: ${st}`);
    s[m[1]] = /^\d+$/.test(m[2]) ? Number(m[2]) : m[2];
    if (m[1] === 'runsSource' && m[2] === 'none') for (const k of Object.keys(s.lenses)) s.lenses[k].runs = null;
  }
  return { type: row.tipo, tier: unwrap(row.tier), axes: list(row.eixos), lenses: [lens], stats: s, preflight: unwrap(row.preflight) };
}

for (const row of specRows('token-diet', 'AC-17')) {
  test(`AC-17.${row.ex}: ${row.tipo} ${row.tier} eixos ${row.eixos} ${row.lente} runs ${row['runs na janela']} solo ${row.soloConfirmed} itens ${row['itens na janela']} preflight ${row.preflight} ${row['estatística']} → dobrada ${row['esperado: dobrada']}`, () => {
    const input = foldInput(row);
    const lens = input.lenses[0];
    const out = fn('foldLenses')(input);
    assert.ok(out && Array.isArray(out.run) && Array.isArray(out.folded), `{ run, folded }: ${JSON.stringify(out)}`);
    if (row['esperado: dobrada'] === 'sim') {
      const entry = input.stats.lenses[lens];
      assert.deepEqual(out.folded, [{ lens, runs: entry.runs, soloConfirmed: entry.soloConfirmed }]);
      assert.ok(!out.run.includes(lens), 'a folded lens does not run');
    } else {
      assert.equal(row['esperado: dobrada'], 'não', `esperado understood: ${row['esperado: dobrada']}`);
      assert.deepEqual(out.folded, []);
      assert.ok(out.run.includes(lens), 'the lens runs');
    }
  });
}

test('AC-17: FOLDABLE_LENSES is input-validation then contract; folded follows that order', () => {
  assert.deepEqual([...(stats.FOLDABLE_LENSES ?? [])], ['input-validation', 'contract']);
  const s = {
    runsSource: 'ledger',
    tier: 'reduced',
    window: 20,
    items: Array.from({ length: 20 }, (_, i) => `item-${i + 1}`),
    lenses: { contract: { runs: 12, found: 0, confirmed: 0, soloConfirmed: 0 }, 'input-validation': { runs: 15, found: 0, confirmed: 0, soloConfirmed: 0 } },
    unattributedConfirmed: 0,
    ledgerErrors: 0,
  };
  const out = fn('foldLenses')({ type: 'feature', tier: 'reduced', axes: [], lenses: ['contract', 'input-validation'], stats: s, preflight: 'ran' });
  assert.deepEqual(out?.folded?.map((f) => f.lens), ['input-validation', 'contract']);
  assert.deepEqual(out?.run, []);
});

// ------------------------------------------------------------------- R-4

test('R-4: any blocking condition keeps the lens in run and out of folded (seeded generator)', () => {
  const foldLenses = fn('foldLenses');
  const window = stats.LENS_WINDOW;
  const min = stats.LENS_MIN_RUNS;
  assert.equal(window, 20, 'LENS_WINDOW');
  assert.equal(min, 10, 'LENS_MIN_RUNS');
  const foldable = [...(stats.FOLDABLE_LENSES ?? [])];
  assert.ok(foldable.length > 0, 'FOLDABLE_LENSES');
  const r = rng(0x4a4);
  let blocked = 0;
  for (let i = 0; i < 2000; i++) {
    const lens = pick(r, ['input-validation', 'contract', 'contract', 'input-validation', 'tenancy-perms', 'concurrency', 'depth']);
    const type = pick(r, ['feature', 'fix', 'feature', 'fix', 'hotfix']);
    const tier = pick(r, ['reduced', 'reduced', 'reduced', 'full']);
    const axes = pick(r, [[], [], [], ['perms'], ['socket', 'money'], ['pipeline']]);
    const preflight = pick(r, ['ran', 'ran', 'ran', 'waived', 'missing']);
    const runsSource = pick(r, ['ledger', 'ledger', 'ledger', 'none']);
    const items = pick(r, [20, 20, 20, 19, 21, 0]);
    const unattributedConfirmed = pick(r, [0, 0, 0, 1]);
    const ledgerErrors = pick(r, [0, 0, 0, 2]);
    const present = r() < 0.9;
    const runs = pick(r, [0, 5, 9, 10, 11, 20]);
    const solo = pick(r, [0, 0, 0, 1, 3]);
    const input = {
      type,
      tier,
      axes,
      lenses: [lens],
      preflight,
      stats: {
        runsSource,
        tier: 'reduced',
        window: 20,
        items: Array.from({ length: items }, (_, k) => `item-${k}`),
        lenses: present ? { [lens]: { runs: runsSource === 'none' ? null : runs, found: solo, confirmed: solo, soloConfirmed: solo } } : {},
        unattributedConfirmed,
        ledgerErrors,
      },
    };
    const blocking =
      type === 'hotfix' ||
      tier !== 'reduced' ||
      axes.length > 0 ||
      !foldable.includes(lens) ||
      preflight !== 'ran' ||
      runsSource !== 'ledger' ||
      items !== window ||
      unattributedConfirmed > 0 ||
      ledgerErrors > 0 ||
      !present ||
      runs < min ||
      solo > 0;
    if (!blocking) continue;
    blocked++;
    const out = foldLenses(input);
    assert.ok(out?.run?.includes(lens), `seed 0x4a4 case ${i}: ${lens} runs — ${JSON.stringify(input)}`);
    assert.ok(!out?.folded?.some((f) => f.lens === lens), `seed 0x4a4 case ${i}: ${lens} not folded`);
  }
  assert.ok(blocked > 500, `the generator exercised blocking inputs: ${blocked}`);
});


