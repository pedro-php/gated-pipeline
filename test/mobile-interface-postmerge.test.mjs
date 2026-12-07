// Item mobile-expo-foundation, AC-10/AC-14/AC-15 — the Interface search reads
// mobile/src and postMergePlan installs a merged app's node_modules. Rows are
// the cases (specRows). AC-15 (duplication ratchet) is superseded by
// pipeline-essentials AC-1.a/AC-2.
// Run: node --test .claude/hooks/mobile-interface-postmerge.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { loadPackages } from './packages.mjs';
import { repoSearch, checkInterface } from './interface-check.mjs';
import { postMergePlan } from './merge-approved.mjs';
import { makeRepo, commitAll } from './test-kit.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SLUG = 'mobile-expo-foundation';

const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});
function put(root, rel, text) {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
}
const spans = (s) => [...String(s).matchAll(/`([^`]*)`/g)].map((m) => m[1]);
const code = (s) => spans(s)[0] ?? String(s).trim();
const repoRegistry = () => loadPackages(REPO).entries;
const mobileEntry = (registry = repoRegistry()) => {
  const e = registry.find((x) => x.id === 'mobile');
  assert.ok(e, `the registry has a mobile entry: ${JSON.stringify(registry.map((x) => x.id))}`);
  return e;
};

// ------------------------------------------------------------------ AC-10

const IN10 = 'Interface entry';
const WHERE10 = 'where the text exists';
const tsOf = (token) => `export const ${token} = 1;\n`;

for (const row of specRows('mobile-expo-foundation', 'AC-10')) {
  test(`AC-10.${row.ex}: checkInterface(${row[IN10]}) with the text ${row[WHERE10]} → ${row['expected']}`, () => {
    const [kind, ...rest] = code(row[IN10]).split(': ');
    const name = rest.join(': ');
    const where = row[WHERE10];
    const noMobileDir = /root without `mobile\/`/.test(where);
    const root = makeRepo(noMobileDir ? {} : { 'mobile/package.json': JSON.stringify({ name: 'mobile', private: true }) });
    temps.push(root);
    const entries = loadPackages(root).entries;
    mobileEntry(entries);
    if (!noMobileDir) {
      const s = spans(where);
      const pathSpan = s.filter((x) => x.includes('/')).at(-1);
      const token = s.find((x) => !x.includes('/')) ?? name;
      const target = pathSpan.endsWith('/…') ? pathSpan.replace('…', 'links.ts') : pathSpan.replace('…', 'links.');
      put(root, target, tsOf(token));
    }
    commitAll(root, 'fixture');
    const res = checkInterface([{ kind, name }], repoSearch(root, entries));
    assert.equal(res.ok, /^approved/.test(row['expected'].trim()), `checkInterface: ${JSON.stringify(res)}`);
  });
}

// ------------------------------------------------------------------ AC-14

const FILES14 = 'merged files';
const NM14 = '`node_modules` in the main checkout';
const WANT14 = 'expected: plan';
const ROWS14 = specRows('mobile-expo-foundation', 'AC-14');
const ciOf = (dir) => `npm --prefix ${dir} ci --ignore-scripts`;

for (const row of ROWS14) {
  test(`AC-14.${row.ex}: postMergePlan(${row[FILES14]}) with node_modules ${row[NM14]} → ${row[WANT14]}`, () => {
    const registry = repoRegistry();
    mobileEntry(registry);
    const files = spans(row[FILES14]);
    const cell = row[NM14];
    // "absent in `x/`": that dir lacks node_modules; "absent in both": every touched app;
    // "present": all there; "—": none exists (the strictest case).
    const missing = new Set(
      cell.trim() === '—' ? ['*'] : /absent in both/.test(cell) ? files.map((f) => f.split('/')[0]) : /absent/.test(cell) ? spans(cell).map((d) => d.replace(/\/$/, '')) : [],
    );
    const exists = (p) => {
      const m = /^([^/]+)\/node_modules$/.exec(p);
      return !m || !(missing.has('*') || missing.has(m[1]));
    };
    const plan = postMergePlan(files, { registry, exists });
    const at = `plan: ${JSON.stringify(plan)}`;
    const postMergeOf = (id) => registry.find((e) => e.id === id).postMerge;
    const want = row[WANT14].trim();
    switch (row.ex) {
      case 'a':
      case 'b':
      case 'd':
      case 'e':
        assert.deepEqual(plan, spans(want), at);
        break;
      case 'c':
        assert.deepEqual(plan, spans(ROWS14.find((r) => r.ex === 'b')[WANT14]), at);
        break;
      case 'f': {
        const ci = ciOf('server');
        const at0 = plan.indexOf(ci);
        assert.ok(at0 >= 0, at);
        for (const c of postMergeOf('server')) assert.ok(plan.indexOf(c) > at0, `${c} after ci — ${at}`);
        break;
      }
      case 'g':
        assert.deepEqual(plan, [ciOf('frontend'), ...postMergeOf('frontend'), ciOf('mobile'), ...postMergeOf('mobile')], at);
        break;
      case 'h':
        assert.deepEqual(plan.filter((c) => /\bci\b/.test(c) && /gateway-go/.test(c)), [], at);
        break;
      case 'i':
        assert.deepEqual(plan, [], at);
        break;
      default:
        assert.fail(`unknown row ${row.ex}`);
    }
  });
}

// ------------------------------------------------------------------ AC-15
// Every AC-15 row (jscpdGlobs/jscpdPackages of the duplication ratchet) is
// SUPERSEDED by pipeline-essentials AC-1.a/AC-2: the ratchet module is deleted
// and the gate no longer depends on it. The new rule is pinned instead.

test('AC-15: superseded by pipeline-essentials AC-1.a/AC-2 — the duplication ratchet module no longer exists', () => {
  assert.equal(existsSync(join(REPO, '.claude', 'hooks', 'jscpd-ratchet.mjs')), false);
});
