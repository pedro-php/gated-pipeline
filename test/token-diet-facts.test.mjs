// Feature token-diet — the lean FACTS print of `gate-mechanic.mjs`:
// `renderFactsCapped` (AC-22) and its rule (R-5): `Changed files` shows at
// most CHANGED_FILES_SHOWN (10) entries plus `- … +<N> (Full output: …)`, a
// key line over FACTS_LINE_MAX (1500) code points is cut with
// `… (+<N> chars — Full output)`, indented lines stay whole, and the last
// line names the FACTS file. `--full` prints renderFacts as today, `--json`
// does not change.
//
// Rows in the default mode run `renderFactsCapped` on a FACTS object built
// like collectMechanicFacts returns it; `--full`, `--json` and the
// not-writable `.claude/state/out` run the script in a fixture repo.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/token-diet-facts.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { chmodSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import * as mechanic from './gate-mechanic.mjs';
import { write } from './test-kit.mjs';
import { cleanup, cp, fixtureEnv, fixtureRepo, mechanicRun, ok, openRoundChecked, pick, rng, unwrap, walkItem, wfx } from './token-diet-kit.test.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
after(cleanup);

// FACTS of a clean round as collectMechanicFacts returns them.
function baseFacts(over = {}) {
  return {
    scope: 'specific',
    round: 1,
    tier: 'reduced',
    axes: [],
    files: [],
    commands: [{ pkg: 'server', kind: 'lint', cmd: 'npm --prefix server run lint:ci', exit: 0, tail: '' }],
    greps: { acCoverage: { covered: ['AC-1'], uncovered: [] }, repositories: [], swagger: [], asyncApi: [], pinned: [], docsLanguage: [], sourceText: [] },
    db: { run: false, reason: 'no repository changed' },
    weakened: 'clean',
    mutants: 'clean',
    specRows: 'clean',
    registry: 'clean',
    lenses: ['input-validation'],
    ...over,
  };
}

const MUTANTS = '- Mutants: ';
// A mutants value whose `- Mutants:` line has exactly n code points; `emoji`
// ends it with a surrogate pair.
function mutantsOfLength(n, emoji = false) {
  const room = n - cp(MUTANTS).length;
  return emoji ? `${'m'.repeat(room - 1)}😀` : 'm'.repeat(room);
}

// "`- Mutants:` line" cell → the mutants value.
function mutantsOf(cell) {
  const c = String(cell).trim();
  if (c === '`clean`') return 'clean';
  const n = /^(\d+) characters( ending in an emoji)?/.exec(c);
  assert.ok(n, `Mutants cell understood: ${c}`);
  return mutantsOfLength(Number(n[1]), Boolean(n[2]));
}

const filesOf = (n) => Array.from({ length: n }, (_, i) => `server/src/m/f${String(i + 1).padStart(2, '0')}.ts`);

// The entries under `Changed files:` (the `- ` lines right after it).
function changedEntries(lines) {
  const at = lines.indexOf('Changed files:');
  if (at < 0) return [];
  const out = [];
  for (let i = at + 1; i < lines.length && lines[i].startsWith('- '); i++) out.push(lines[i]);
  return out;
}

const factsRel = (round) => `.claude/state/out/facts-round-${round}.md`;

// Fixture: an item at validation, round 1 open, with exactly `n` changed files.
function cliItem(n, { unwritable = false } = {}) {
  const root = fixtureRepo();
  const env = fixtureEnv(root);
  walkItem(root, { stage: 'validation', env });
  write(root, 'server/src/a.ts', 'export const a = 2;\n');
  const now = ok(wfx(root, ['tier'], env), 'wf tier').json?.files ?? [];
  assert.ok(now.length <= n, `fixture: ${now.length} changed files ≤ ${n}`);
  for (let i = now.length; i < n; i++) write(root, `notes/n${String(i).padStart(2, '0')}.txt`, `note ${i}\n`);
  ok(openRoundChecked(root, env), 'round start');
  if (unwritable) {
    mkdirSync(join(root, '.claude', 'state', 'out'), { recursive: true });
    chmodSync(join(root, '.claude', 'state', 'out'), 0o500);
  }
  return { root, env };
}

for (const row of specRows('token-diet', 'AC-22')) {
  const mode = String(row.mode).trim();
  test(`AC-22.${row.ex}: ${mode} · ${row['changed files']} files · Mutants ${row['`- Mutants:` line']} → entries ${row['expected: entries under `Changed files:`']}, Mutants ${row['expected: `- Mutants:` line']}, last ${row['expected: last line']}`, () => {
    const n = Number(row['changed files']);
    const wantEntries = String(row['expected: entries under `Changed files:`']).trim();
    const wantMutants = String(row['expected: `- Mutants:` line']).trim();
    const wantLast = String(row['expected: last line']).trim();

    if (mode === 'no flag') {
      assert.equal(typeof mechanic.renderFactsCapped, 'function', 'gate-mechanic.mjs exports renderFactsCapped(facts, { factsPath })');
      const facts = baseFacts({ files: filesOf(n), mutants: mutantsOf(row['`- Mutants:` line']) });
      const full = mechanic.renderFacts(facts).split('\n');
      const fullMutants = full.find((l) => l.startsWith(MUTANTS));
      assert.ok(fullMutants, 'fixture: renderFacts prints a - Mutants: line');
      const capped = mechanic.renderFactsCapped(facts, { factsPath: factsRel(facts.round) }).split('\n');
      while (capped.length && capped.at(-1) === '') capped.pop();
      // Changed files.
      const entries = changedEntries(capped);
      const plus = /^(\d+) \+ `(.+)`$/.exec(wantEntries);
      if (plus) assert.deepEqual(entries, [...facts.files.slice(0, Number(plus[1])).map((f) => `- ${f}`), plus[2]]);
      else assert.deepEqual(entries, facts.files.slice(0, Number(wantEntries)).map((f) => `- ${f}`));
      // The Mutants line.
      const got = capped.filter((l) => l.startsWith(MUTANTS));
      const cut = /^(\d+) characters \+ `(.+)`$/.exec(wantMutants);
      if (/^whole/.test(wantMutants)) assert.deepEqual(got, [fullMutants], 'the Mutants line whole');
      else if (cut) assert.deepEqual(got, [cp(fullMutants).slice(0, Number(cut[1])).join('') + cut[2]]);
      else assert.deepEqual(got, [unwrap(wantMutants)]);
      for (const l of got) assert.ok(!/[\uD800-\uDBFF]$/.test(l.replace(/… \(\+\d+ chars — Full output\)$/, '')), 'no broken surrogate pair');
      assert.equal(capped.at(-1), unwrap(wantLast), 'last line');
      return;
    }

    // --full / --json / not writable: the script itself.
    const unwritable = /not writable/.test(mode);
    const { root, env } = cliItem(n, { unwritable });
    try {
      const json = mechanicRun(root, ['--json'], env);
      assert.ok(json.json, `gate-mechanic --json prints JSON (${json.status}): ${json.stderr.slice(-300)}`);
      const facts = json.json;
      if (mode === '`--json`') {
        assert.equal(facts.files.length, n, '`files` with 25');
        assert.equal(typeof facts.mutants, 'string');
        assert.ok(!facts.mutants.includes('Full output'), '`mutants` whole');
        assert.equal(wantLast, 'valid JSON');
        return;
      }
      const args = mode === '`--full`' ? ['--full'] : [];
      const r = mechanicRun(root, args, env);
      const lines = r.stdout.split('\n');
      while (lines.length && lines.at(-1) === '') lines.pop();
      assert.equal(changedEntries(lines).length, Number(wantEntries), 'entries under Changed files');
      assert.ok(/^whole/.test(wantMutants), `Mutants cell understood: ${wantMutants}`);
      assert.deepEqual(lines.filter((l) => l.startsWith(MUTANTS)), [`${MUTANTS}${facts.mutants}`], 'the Mutants line whole');
      if (mode === '`--full`') {
        assert.equal(r.status === 0 || r.status === 1, true, `exit: ${r.stderr.slice(-300)}`);
        assert.ok(!lines.some((l) => l.startsWith('Full output:')), '--full prints renderFacts, no Full output line');
        assert.deepEqual(lines, mechanic.renderFacts(facts).split('\n').filter((l, i, a) => i < a.length - 1 || l !== ''), '--full = renderFacts');
        assert.equal(lines.at(-1), `- ${facts.files[n - 1]}`, `last line ${wantLast}`);
        return;
      }
      const head = /^`([^`]+)` \+ reason$/.exec(wantLast);
      assert.ok(head, `last line cell understood: ${wantLast}`);
      assert.ok(lines.at(-1)?.startsWith(head[1]) && lines.at(-1).length > head[1].length, `last line: ${lines.at(-1)}`);
    } finally {
      if (unwritable) chmodSync(join(root, '.claude', 'state', 'out'), 0o700);
    }
  });
}

test('AC-22: CHANGED_FILES_SHOWN is 10 and FACTS_LINE_MAX is 1500', () => {
  assert.equal(mechanic.CHANGED_FILES_SHOWN, 10);
  assert.equal(mechanic.FACTS_LINE_MAX, 1500);
});

// ------------------------------------------------------------------- R-5

test('R-5: every renderFacts line but Changed-files entries starts a line of renderFactsCapped (first FACTS_LINE_MAX code points); at most CHANGED_FILES_SHOWN + 1 entries', () => {
  assert.equal(typeof mechanic.renderFactsCapped, 'function', 'gate-mechanic.mjs exports renderFactsCapped');
  const max = mechanic.FACTS_LINE_MAX;
  const shown = mechanic.CHANGED_FILES_SHOWN;
  assert.ok(Number.isInteger(max) && max > 0, 'FACTS_LINE_MAX');
  assert.ok(Number.isInteger(shown) && shown > 0, 'CHANGED_FILES_SHOWN');
  const r = rng(0x5e5);
  const text = (len) => Array.from({ length: len }, () => pick(r, ['a', 'b', ' ', 'ü', '😀', '—', 'x'])).join('');
  for (let i = 0; i < 300; i++) {
    const failing = r() < 0.3;
    const facts = baseFacts({
      round: pick(r, [0, 1, 2, 3]),
      files: filesOf(pick(r, [0, 1, 9, 10, 11, 25, 60])),
      mutants: r() < 0.2 ? 'clean' : text(pick(r, [5, 1488, 1489, 1490, 1491, 3000])),
      weakened: r() < 0.5 ? 'clean' : text(pick(r, [10, 1600])),
      specRows: r() < 0.7 ? 'clean' : text(pick(r, [10, 2000])),
      commands: [
        { pkg: 'server', kind: 'lint', cmd: 'npm --prefix server run lint:ci', exit: 0, tail: '' },
        { pkg: 'server', kind: 'test', cmd: 'npm --prefix server test', exit: failing ? 1 : 0, tail: failing ? `✕ failed\n${text(pick(r, [50, 2500]))}` : '' },
      ],
    });
    const capped = mechanic.renderFactsCapped(facts, { factsPath: factsRel(facts.round) }).split('\n');
    const full = mechanic.renderFacts(facts).split('\n');
    const entries = new Set(changedEntries(full));
    for (const l of full) {
      if (entries.has(l) && full.indexOf('Changed files:') < full.indexOf(l)) continue;
      const head = cp(l).slice(0, max).join('');
      assert.ok(capped.some((c) => c.startsWith(head)), `seed 0x5e5 case ${i}: line kept — ${head.slice(0, 60)}`);
    }
    assert.ok(changedEntries(capped).length <= shown + 1, `seed 0x5e5 case ${i}: ${changedEntries(capped).length} entries`);
  }
});
