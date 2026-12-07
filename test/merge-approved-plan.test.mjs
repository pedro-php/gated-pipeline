// Item merge-approved-checks-first, AC-2 — preMergePlan (union of the development and the
// merged-tree plans, ci of consumers first, prepareMerge, postMerge; absent dirs skipped),
// mergedRegistry projecting `prepareMerge`, the real registry's `server` entry, and
// postMergePlan staying the e2e-only post-commit source. Rows are the cases (specRows).
// Run: node --test .claude/hooks/merge-approved-plan.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { writeFileSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import * as M from './merge-approved.mjs';
import { loadPackages } from './packages.mjs';
import { makeRepo } from './test-kit.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SLUG = 'merge-approved-checks-first';
const need = (n) =>
  M[n] ??
  (() => {
    throw new Error(`NotImplemented: ${n}`);
  });

const ROWS = specRows('merge-approved-checks-first', 'AC-2');
const FILES = 'branch files';
const DEV = 'development registry';
const MERGED = 'merged tree registry';
const PLAN = 'expected: pre-merge plan (in order)';
const POST = 'expected: post-merge';
const REPORT = /^(skipped|did not run): /;

const spans = (text) => [...text.matchAll(/`([^`]+)`/g)].map((m) => m[1]);
const rowOf = (ex) => ROWS.find((r) => r.ex === ex);

// A registry cell is prose: "app `a`: `prepareMerge` [..], `postMerge` [..]; package `p`:
// `consumers` [`a`]", "as in a", "same", "does not load", "no `b`", or an override such
// as "`a`: `postMerge` []". `base` is the registry an override or "same" applies to.
function parseRegistry(cell, base) {
  let map = new Map([...base].map(([k, v]) => [k, { ...v }]));
  const segments = cell.split(/;|,\s*and\s+(?=`)|,\s*(?=without )/).map((s) => s.trim());
  for (const seg of segments) {
    let m;
    if (/^same/.test(seg)) continue;
    if (/^any/.test(seg)) continue;
    if (/^does not load/.test(seg)) return null;
    if ((m = /^as in (\w)/.exec(seg))) {
      map = parseRegistry(rowOf(m[1])[DEV], new Map());
    } else if ((m = /^without `(\w+)` in `(\w+)`/.exec(seg))) {
      map.get(m[2])[m[1]] = [];
    } else if ((m = /^no `(\w+)`/.exec(seg))) {
      map.delete(m[1]);
    } else if ((m = /^(app|package)?\s*`(\w+)`:\s*(.*)$/.exec(seg))) {
      const prev = map.get(m[2]) ?? {
        id: m[2],
        dir: m[2],
        kind: m[1] === 'package' ? 'package' : 'app',
        consumers: [],
        prepareMerge: [],
        postMerge: [],
      };
      for (const f of m[3].matchAll(/`(prepareMerge|postMerge|consumers)`\s*\[([^\]]*)\]/g)) prev[f[1]] = spans(f[2]);
      map.set(m[2], prev);
    } else {
      throw new Error(`unparsed registry segment: ${seg}`);
    }
  }
  return map;
}
// Packages precede apps, as in the real registry.
const asRegistry = (map) =>
  map === null
    ? { error: 'merge registry invalid' }
    : { entries: [...map.values()].sort((x, y) => (x.kind === 'package' ? 0 : 1) - (y.kind === 'package' ? 0 : 1)) };

const filesOf = (cell) => spans(cell).filter((t) => /[/.]/.test(t)).map((t) => (t.endsWith('/') ? `${t}x.txt` : t));

function expectedPlan(row) {
  const text = row[PLAN];
  const tokens = spans(text);
  const cmds = tokens.filter((t) => !REPORT.test(t));
  const report = tokens.filter((t) => REPORT.test(t));
  if (/^empty/.test(text)) return { cmds: [], report };
  const base = /^(the same as|that of) a\b/.exec(text);
  if (!base) return { cmds, report };
  const a = expectedPlan(rowOf('a')).cmds;
  const without = /\bwithout `([^`]+)`/.exec(text);
  const more = /\bplus\b/.test(text) ? cmds : [];
  return { cmds: [...a.filter((c) => !(without && c === without[1])), ...more], report };
}

for (const row of ROWS) {
  test(`merge-approved-checks-first AC-2.${row.ex}: preMergePlan(${row[FILES]}) → ${row[PLAN]}`, () => {
    const devMap = parseRegistry(row[DEV], new Map());
    const dev = asRegistry(devMap);
    const merged = asRegistry(parseRegistry(row[MERGED], devMap));
    const exists = (dir) => merged.error !== undefined || merged.entries.some((e) => e.dir === dir);
    const files = filesOf(row[FILES]);
    const { plan, skipped } = need('preMergePlan')(files, { dev, merged, exists });
    const want = expectedPlan(row);
    assert.deepEqual(
      plan.filter((l) => !REPORT.test(l)),
      want.cmds,
      JSON.stringify({ plan, skipped }),
    );
    for (const line of want.report) {
      const where = /^skipped: /.test(line) ? skipped : [...plan, ...skipped];
      assert.ok(where.includes(line), `${line} in ${JSON.stringify({ plan, skipped })}`);
    }
    if (want.report.length === 0) assert.deepEqual(skipped, [], JSON.stringify(skipped));

    // Post-merge column: postMergePlan is unchanged; the e2e command is the post-commit work.
    const post = M.postMergePlan(files, { registry: dev.entries, exists: () => true });
    const e2eCmds = post.filter((c) => c.includes('scripts/e2e/run.mjs'));
    assert.deepEqual(e2eCmds, spans(row[POST]), JSON.stringify(post));
  });
}

const temps = [];
after(() => temps.forEach((t) => rmSync(t, { recursive: true, force: true })));
const stub = (entries) => {
  const root = makeRepo({}, { branch: null });
  temps.push(root);
  writeFileSync(join(root, '.claude/hooks/packages.mjs'), `export const loadPackages = () => (${JSON.stringify({ entries })});\n`);
  return root;
};
const good = { id: 'server', dir: 'server', kind: 'app', consumers: [], postMerge: ['npm --prefix server run typecheck'] };

test('merge-approved-checks-first AC-2: mergedRegistry projects prepareMerge, absent = []', () => {
  const withGen = { ...good, prepareMerge: ['npm --prefix server exec -- gen'] };
  assert.deepEqual(M.mergedRegistry(stub([withGen])), { entries: [withGen] });
  assert.deepEqual(M.mergedRegistry(stub([good])), { entries: [{ ...good, prepareMerge: [] }] });
});

test('merge-approved-checks-first AC-2: mergedRegistry rejects a prepareMerge that is not a list of text as `merge registry invalid`', () => {
  for (const bad of ['npm --prefix server exec -- gen', [1], ['ok', null], {}]) {
    const res = M.mergedRegistry(stub([{ ...good, prepareMerge: bad }]));
    assert.equal(res.entries, undefined, JSON.stringify(bad));
    assert.equal(res.error, 'merge registry invalid', JSON.stringify(bad));
  }
});

test('merge-approved-checks-first AC-2: the real registry gives server prepareMerge = [prisma generate]', () => {
  const server = loadPackages(REPO).entries.find((e) => e.id === 'server');
  assert.ok(server);
  assert.deepEqual(server.prepareMerge, ['npm --prefix server run prisma:generate']);
});

// Gate round 2 (refute R1): the server's prepareMerge, run the way the pre-merge phase runs it — the real
// run-check path, cwd = the root of the merge tree. A tiny schema whose client is generated inside the scratch
// tree, never in the real node_modules. It needs the real server/ (package.json, prisma.config.ts,
// node_modules): a copy of the hooks alone has none and skips (backwards-proof.mjs links server/ into its copy).
import { mkdtempSync, mkdirSync, copyFileSync, symlinkSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';

const NO_SERVER = !existsSync(new URL('../../server/package.json', import.meta.url)) && 'no server/ beside these hooks (a copy of the hooks alone)';
test('merge-approved-checks-first AC-2: the server prepareMerge command generates the client when run with cwd = the merge tree root', { skip: NO_SERVER }, () => {
  const server = loadPackages(REPO).entries.find((e) => e.id === 'server');
  const tree = mkdtempSync(join(tmpdir(), 'r2-prisma-'));
  temps.push(tree);
  mkdirSync(join(tree, 'server/prisma'), { recursive: true });
  copyFileSync(join(REPO, 'server/package.json'), join(tree, 'server/package.json'));
  copyFileSync(join(REPO, 'server/prisma.config.ts'), join(tree, 'server/prisma.config.ts'));
  writeFileSync(
    join(tree, 'server/prisma/schema.prisma'),
    'generator client {\n  provider = "prisma-client-js"\n  output   = "./out"\n}\ndatasource db {\n  provider = "postgresql"\n}\nmodel T {\n  id Int @id\n}\n',
  );
  symlinkSync(join(REPO, 'server/node_modules'), join(tree, 'server/node_modules'));
  const r = M.defaultRunCheck(tree)(server.prepareMerge[0], { cwd: tree });
  assert.equal(r.status, 0, r.tail);
  assert.ok(existsSync(join(tree, 'server/prisma/out')), 'client generated');
});
