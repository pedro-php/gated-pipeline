// Item mobile-expo-foundation, AC-13 — `conventionGreps` flags `webApis`: a DOM /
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
const LINE_COL = 'added line';
const WANT_COL = 'expected: `webApis`';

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

for (const row of specRows('mobile-expo-foundation', 'AC-13')) {
  test(`AC-13.${row.ex}: webApis ${row.file} ${row[LINE_COL]} → ${row[WANT_COL]}`, () => {
    const want = row[WANT_COL];
    if (row.ex === 'x') {
      const verdicts = want.split(/\s*·\s*/).map((p) => /true/.test(p));
      const base = { commands: [] };
      const facts = [
        { ...base, greps: { webApis: ['mobile/src/a.ts:1'] } },
        { ...base, greps: { webApis: [] } },
        { ...base, greps: {} },
      ];
      assert.deepEqual(facts.map((f) => mechanicFailed(f)), verdicts);
      return;
    }
    const files = spans(row.file);
    let lines;
    if (row.ex === 'w') lines = []; // a removed line is no added line
    else if (row.ex === 'r') lines = spans(row[LINE_COL]); // [`// web-ok`, `window.x`]
    else lines = spans(row[LINE_COL]);
    const added = files.flatMap((file) => lines.map((text, i) => ({ file, line: i + 1, text })));
    const got = hits(files, added);
    if (/^empty/.test(want.trim())) assert.deepEqual(got, []);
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

test('mobile-expo-foundation AC-13: FACTS name the webApis hit that fails the mechanic', async () => {
  const { renderFacts } = await import('./gate-mechanic.mjs');
  const facts = webFacts(['mobile/src/screens/HomeScreen.tsx:12']);
  assert.equal(mechanicFailed(facts), true);
  assert.match(renderFacts(facts), /HomeScreen\.tsx:12/);
  assert.match(renderFacts(facts), /^- Web APIs: mobile\/src\/screens\/HomeScreen\.tsx:12$/m);
});

test('mobile-expo-foundation AC-13: FACTS print a clean Web APIs line for an empty webApis, none without the key', async () => {
  const { renderFacts } = await import('./gate-mechanic.mjs');
  const clean = webFacts([]);
  assert.equal(mechanicFailed(clean), false);
  assert.match(renderFacts(clean), /^- Web APIs: clean$/m);
  const old = webFacts([]);
  delete old.greps.webApis;
  assert.doesNotMatch(renderFacts(old), /Web APIs/);
});

// mobile-api-client-session AC-19 — `mobileSession` session grep on added mobile src lines.
function sessionHits(files, added) {
  const root = mkdtempSync(join(tmpdir(), 'mobile-session-'));
  temps.push(root);
  const out = conventionGreps({ root, files, doc: '', tests: [], added, registry: registry() });
  assert.ok(Array.isArray(out.mobileSession), `conventionGreps reports mobileSession: ${JSON.stringify(Object.keys(out))}`);
  return out.mobileSession;
}
const SESSION_WANT = 'expected: `mobileSession`';

for (const row of specRows('mobile-api-client-session', 'AC-19')) {
  test(`mobile-api-client-session AC-19.${row.ex}: mobileSession ${row.file} ${row[LINE_COL]} → ${row[SESSION_WANT]}`, async () => {
    const want = row[SESSION_WANT];
    if (row.ex === 'x') {
      const { renderFacts } = await import('./gate-mechanic.mjs');
      const verdicts = want.split(';')[0].split(/\s*·\s*/).map((p) => /true/.test(p));
      const mk = (greps) => ({ ...webFacts([]), greps: { ...webFacts([]).greps, ...greps } });
      const facts = [mk({ mobileSession: ['mobile/src/x.ts:1'] }), mk({ mobileSession: [] }), mk({})];
      assert.deepEqual(facts.map((f) => mechanicFailed(f)), verdicts);
      const shown = facts.map((f) => /^- Mobile session:/m.test(renderFacts(f)));
      assert.deepEqual(shown, [true, true, false]);
      assert.match(renderFacts(facts[0]), /^- Mobile session: .*mobile\/src\/x\.ts:1/m);
      return;
    }
    const files = spans(row.file);
    const lines = row.ex === 'v' ? [] : spans(row[LINE_COL]);
    const added = files.flatMap((file) => lines.map((text, i) => ({ file, line: i + 1, text })));
    const got = sessionHits(files, added);
    if (/^empty/.test(want.trim())) assert.deepEqual(got, []);
    else assert.deepEqual(got, files.map((f) => `${f}:1`));
  });
}
