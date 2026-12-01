// Item mobile-expo-fundacao, AC-13 — `conventionGreps` flags `webApis`: a DOM /
// browser API or a web import on a line ADDED to a `src`-class file of a
// package with `webApisBanned`; `mechanicFailed` fails on a non-empty `webApis`.
// The approved example rows are the cases (specRows).
// Run: node --test .claude/hooks/mobile-web-apis.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { loadPackages } from './packages.mjs';
import { conventionGreps, mechanicFailed } from './gate-mechanic.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

const spans = (s) => [...String(s).matchAll(/`([^`]*)`/g)].map((m) => m[1]);
const LINE_COL = 'linha adicionada';
const WANT_COL = 'esperado: `webApis`';

const registry = () => {
  const reg = loadPackages(REPO).entries;
  assert.ok(reg.find((e) => e.id === 'mobile'), `the registry has a mobile entry: ${JSON.stringify(reg.map((e) => e.id))}`);
  return reg;
};
function hits(files, added) {
  const root = mkdtempSync(join(tmpdir(), 'mobile-web-'));
  temps.push(root);
  const out = conventionGreps({ root, files, doc: '', tests: [], added, registry: registry() });
  assert.ok(Array.isArray(out.webApis), `conventionGreps reports webApis: ${JSON.stringify(Object.keys(out))}`);
  return out.webApis;
}

for (const row of specRows('mobile-expo-fundacao', 'AC-13')) {
  test(`AC-13.${row.ex}: webApis ${row.arquivo} ${row[LINE_COL]} → ${row[WANT_COL]}`, () => {
    const want = row[WANT_COL];
    if (row.ex === 'x') {
      const verdicts = want.split(/\s*·\s*/).map((p) => /verdadeiro/.test(p));
      const base = { commands: [] };
      const facts = [
        { ...base, greps: { webApis: ['mobile/src/a.ts:1'] } },
        { ...base, greps: { webApis: [] } },
        { ...base, greps: {} },
      ];
      assert.deepEqual(facts.map((f) => mechanicFailed(f)), verdicts);
      return;
    }
    const files = spans(row.arquivo);
    let lines;
    if (row.ex === 'w') lines = []; // a removed line is no added line
    else if (row.ex === 'r') lines = spans(row[LINE_COL]); // [`// web-ok`, `window.x`]
    else lines = spans(row[LINE_COL]);
    const added = files.flatMap((file) => lines.map((text, i) => ({ file, line: i + 1, text })));
    const got = hits(files, added);
    if (/^vazio/.test(want.trim())) assert.deepEqual(got, []);
    else if (row.ex === 'r') assert.deepEqual(got, [`${files[0]}:${lines.indexOf('window.x') + 1}`]);
    else assert.deepEqual(got, files.map((f) => `${f}:1`));
  });
}

const webFacts = (webApis) => ({
  round: 1,
  scope: 'specific',
  tier: 'full',
  axes: ['native'],
  commands: [],
  greps: { acCoverage: 'n/a', repositories: [], swagger: [], asyncApi: [], pinned: [], docsLanguage: [], sourceText: [], webApis },
  db: { run: false },
  weakened: 'clean',
  mutants: 'clean',
  lenses: [],
  files: ['mobile/src/screens/HomeScreen.tsx'],
});

test('mobile-expo-fundacao AC-13: FACTS name the webApis hit that fails the mechanic', async () => {
  const { renderFacts } = await import('./gate-mechanic.mjs');
  const facts = webFacts(['mobile/src/screens/HomeScreen.tsx:12']);
  assert.equal(mechanicFailed(facts), true);
  assert.match(renderFacts(facts), /HomeScreen\.tsx:12/);
  assert.match(renderFacts(facts), /^- Web APIs: mobile\/src\/screens\/HomeScreen\.tsx:12$/m);
});

test('mobile-expo-fundacao AC-13: FACTS print a clean Web APIs line for an empty webApis, none without the key', async () => {
  const { renderFacts } = await import('./gate-mechanic.mjs');
  const clean = webFacts([]);
  assert.equal(mechanicFailed(clean), false);
  assert.match(renderFacts(clean), /^- Web APIs: clean$/m);
  const old = webFacts([]);
  delete old.greps.webApis;
  assert.doesNotMatch(renderFacts(old), /Web APIs/);
});

// mobile-api-client-sessao AC-19 — `sessaoMobile` session grep on added mobile src lines.
function sessaoHits(files, added) {
  const root = mkdtempSync(join(tmpdir(), 'mobile-sessao-'));
  temps.push(root);
  const out = conventionGreps({ root, files, doc: '', tests: [], added, registry: registry() });
  assert.ok(Array.isArray(out.sessaoMobile), `conventionGreps reports sessaoMobile: ${JSON.stringify(Object.keys(out))}`);
  return out.sessaoMobile;
}
const SESSAO_WANT = 'esperado: `sessaoMobile`';

for (const row of specRows('mobile-api-client-sessao', 'AC-19')) {
  test(`mobile-api-client-sessao AC-19.${row.ex}: sessaoMobile ${row.arquivo} ${row[LINE_COL]} → ${row[SESSAO_WANT]}`, async () => {
    const want = row[SESSAO_WANT];
    if (row.ex === 'x') {
      const { renderFacts } = await import('./gate-mechanic.mjs');
      const verdicts = want.split(';')[0].split(/\s*·\s*/).map((p) => /verdadeiro/.test(p));
      const mk = (greps) => ({ ...webFacts([]), greps: { ...webFacts([]).greps, ...greps } });
      const facts = [mk({ sessaoMobile: ['mobile/src/x.ts:1'] }), mk({ sessaoMobile: [] }), mk({})];
      assert.deepEqual(facts.map((f) => mechanicFailed(f)), verdicts);
      const shown = facts.map((f) => /^- Sessão mobile:/m.test(renderFacts(f)));
      assert.deepEqual(shown, [true, true, false]);
      assert.match(renderFacts(facts[0]), /^- Sessão mobile: .*mobile\/src\/x\.ts:1/m);
      return;
    }
    const files = spans(row.arquivo);
    const lines = row.ex === 'v' ? [] : spans(row[LINE_COL]);
    const added = files.flatMap((file) => lines.map((text, i) => ({ file, line: i + 1, text })));
    const got = sessaoHits(files, added);
    if (/^vazio/.test(want.trim())) assert.deepEqual(got, []);
    else assert.deepEqual(got, files.map((f) => `${f}:1`));
  });
}
