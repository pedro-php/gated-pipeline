// Fix gate-runs-go-submodule — mutation of the gateway-go submodule: the
// plan (AC-10), the gremlins report and its vote (AC-11), the command (R-1)
// and repo-relative names (R-5).
// Run: node --test .claude/hooks/go-submodule-mutation.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { planMutation, parseGremlinsReport, EQUIVALENT_SECTION } from './gate-mutate.mjs';
import { sectionTokens } from './gate-diff.mjs';
import { riskAxes } from './risk-paths.mjs';
import { hookRegistry, commandArgv } from './packages.mjs';
import { classifyPath } from './state.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SLUG = 'gate-runs-go-submodule';
const PREFIX = 'gateway-go';

const spans = (s) => [...String(s).matchAll(/`([^`]*)`/g)].map((m) => m[1]);
const text = (v) => (typeof v === 'string' ? v : `${v.path}:${v.line}`);
const names = (list) => list.map(text);

const registry = () => {
  const reg = hookRegistry();
  assert.ok(reg.some((e) => e.id === PREFIX), 'registry has an gateway-go entry');
  return reg;
};
const fileOf = (path, status, ranges) => ({ path, class: classifyPath(ROOT, path), status, ranges });
const reasonOf = (plan, path) => plan.notMutated.find((n) => n.path === path)?.reason;

// ---------------------------------------------------------------- AC-10
for (const row of specRows('gate-runs-go-submodule', 'AC-10')) {
  test(`AC-10.${row.ex}: ${row['item file']} ${row['state']}`, () => {
    const reg = registry();
    const paths = spans(row['item file']);
    const state = row['state'];
    const quoted = spans(row['expected']);
    const range = /lines (\d+)[–-](\d+)/.exec(state);
    const files = [];
    if (/renamed/.test(state) && paths.length === 2) {
      files.push(fileOf(paths[0], 'deleted', []), fileOf(paths[1], 'added', [[1, 5]]));
    } else {
      for (const p of paths) {
        if (/deleted/.test(state)) files.push(fileOf(p, 'deleted', []));
        else files.push(fileOf(p, 'modified', range ? [[Number(range[1]), Number(range[2])]] : [[1, 5]]));
      }
    }
    const plan = planMutation(files, reg);
    const reason = quoted.find((q) => /^[a-z-]+$/.test(q) && q !== 'notMutated');

    if (row.ex === 'i') {
      // The planned file is absent from the gremlins report: no helper turns
      // report + plan into notMutated, so the check is made from the parse.
      const rep = parseGremlinsReport(JSON.stringify({ files: [] }), PREFIX);
      const seen = new Set([...rep.survivors, ...rep.killed, ...rep.notRun].map((e) => text(e).replace(/:\d+$/, '')));
      const planned = (plan.packages[PREFIX] ?? []).map((r) => `${PREFIX}/${r.replace(/:\d+-\d+$/, '')}`);
      assert.ok(planned.length > 0, 'file planned');
      assert.ok(planned.every((f) => !seen.has(f)));
      assert.equal(reason, 'no-mutants');
      return;
    }
    if (row.ex === 'a') {
      assert.deepEqual(plan.packages[PREFIX], [`pkg/a/x.go:${range[1]}-${range[2]}`]);
      return;
    }
    if (row.ex === 'c') {
      assert.deepEqual(plan.packages[PREFIX], ['pkg/a/x.go:1-5']);
      assert.equal(reasonOf(plan, paths[1]), undefined);
      return;
    }
    if (row.ex === 'g') {
      assert.equal(reasonOf(plan, paths[0]), 'deleted');
      assert.deepEqual(plan.packages[PREFIX], ['pkg/a/y.go:1-5']);
      return;
    }
    assert.equal(reasonOf(plan, paths[0]), reason);
    assert.equal(plan.packages[PREFIX], undefined);
  });
}

// ---------------------------------------------------------------- AC-11
// Location: the first `file:line` span after " at "; rows naming none (bare
// status) get a fixed default location.
const LOCATION = / at `([^`]+):(\d+)`/;
const DEFAULT_LOCATION = ['pkg/a/x.go', '12'];
const STATUS = /^[A-Z][A-Z ]*$/;
const UNKNOWN_STATUS = 'SOME_UNKNOWN_STATUS';
const MODULE_DIR = '/tmp/gateway-go-module';
const CONCURRENT_GO = 'func f() { go func() { mu.Lock() }() }\n';

// One gremlins report per status the row names ("A, B or an unknown status"
// → one report each), all at the row's location.
function reportsFor(row) {
  const cell = row['status in the report'];
  const m = LOCATION.exec(cell);
  const [rawFile, line] = m ? [m[1], m[2]] : DEFAULT_LOCATION;
  const file = rawFile.startsWith('/path/to/module/') ? rawFile.replace('/path/to/module', MODULE_DIR) : rawFile;
  const statuses = spans(cell).filter((s) => STATUS.test(s));
  if (/unknown status/.test(cell)) statuses.push(UNKNOWN_STATUS);
  assert.ok(statuses.length > 0, 'row names a status');
  const count = /\btwo identical `/.test(cell) ? 2 : 1;
  return statuses.map((status) => ({
    status,
    report: { files: [{ file_name: file, mutations: Array.from({ length: count }, () => ({ line: Number(line), status, type: 'CONDITIONALS_BOUNDARY' })) }] },
  }));
}

function vote(rep, doc) {
  const listed = sectionTokens(doc, EQUIVALENT_SECTION);
  const loose = names(rep.survivors).filter((s) => !listed.has(s));
  const axes = riskAxes([`${PREFIX}/pkg/a/x.go`], () => CONCURRENT_GO, registry());
  return { justified: names(rep.survivors).filter((s) => listed.has(s)), fail: loose.length > 0 && axes.length > 0, axes };
}

for (const row of specRows('gate-runs-go-submodule', 'AC-11')) {
  test(`AC-11.${row.ex}: ${row['status in the report']}`, () => {
    const exp = spans(row['expected']);
    if (row.ex === 'k') {
      for (const bad of [undefined, '', '{not json']) {
        assert.throws(() => parseGremlinsReport(bad, PREFIX), /gremlins wrote no report/);
      }
      return;
    }
    for (const { status, report } of reportsFor(row)) {
      const rep = parseGremlinsReport(JSON.stringify(report), PREFIX);
      if (row.ex === 'a' || row.ex === 'b') {
        assert.deepEqual(names(rep.survivors), [exp[0]]);
        const v = vote(rep, '');
        assert.equal(v.fail, true);
        assert.ok(v.axes.includes('concurrency'));
      } else if (row.ex === 'c' || row.ex === 'd') {
        assert.deepEqual(names(rep.survivors), [`${PREFIX}/pkg/a/x.go:12`]);
      } else if (row.ex === 'e' || row.ex === 'f') {
        assert.equal(rep.killed.length, 1);
        assert.deepEqual(rep.survivors, []);
      } else if (row.ex === 'g') {
        assert.deepEqual([rep.survivors, rep.killed, rep.notRun], [[], [], []]);
      } else if (row.ex === 'h') {
        const notRunKey = exp.find((q) => q.startsWith(`${PREFIX}/`));
        assert.ok(notRunKey, 'row names the notRun key');
        assert.deepEqual(names(rep.notRun), [notRunKey], `status ${status}`);
        assert.equal(rep.notRun[0].status, status, 'the status is kept');
        assert.deepEqual(rep.survivors, [], `status ${status}`);
      } else if (row.ex === 'l') {
        assert.deepEqual([rep.survivors, rep.killed, rep.notRun], [[], [], []]);
        assert.deepEqual(names(rep.skipped), [`${PREFIX}/pkg/a/x.go:20`]);
      } else if (row.ex === 'i' || row.ex === 'j') {
        const listedKey = row.ex === 'i' ? `${PREFIX}/pkg/a/x.go:12` : 'pkg/a/x.go:12';
        const doc = `# Item\n\n## ${EQUIVALENT_SECTION}\n\n- \`${listedKey}\` — equivalent\n`;
        assert.deepEqual(names(rep.survivors), [`${PREFIX}/pkg/a/x.go:12`]);
        const v = vote(rep, doc);
        if (row.ex === 'i') assert.deepEqual(v.justified, [`${PREFIX}/pkg/a/x.go:12`]);
        else assert.equal(v.fail, true);
      }
    }
  });
}

// ---------------------------------------------------------------- R-1 / R-5
test('R-1: the gate-mutate command for gateway-go passes commandArgv and runs node', () => {
  const reg = registry();
  const plan = planMutation([fileOf(`${PREFIX}/pkg/a/x.go`, 'modified', [[1, 2]])], reg);
  assert.ok(plan.packages[PREFIX]?.length > 0);
  const cmd = plan.commands?.[PREFIX] ?? plan.command?.[PREFIX];
  assert.equal(typeof cmd, 'string', 'plan exposes the mutate command');
  assert.equal(commandArgv(cmd)[0], 'node');
  assert.match(cmd, /go-run\.mjs mutate [0-9a-f]{7,40}$/);
});

test('R-5: survivors and notRun are repo-relative, with no host path', () => {
  const json = JSON.stringify({
    files: [
      { file_name: `${MODULE_DIR}/pkg/a/x.go`, mutations: [
        { line: 3, status: 'LIVED', type: 'T' },
        { line: 4, status: 'NOT COVERED', type: 'T' },
        { line: 5, status: 'SKIPPED', type: 'T' },
        { line: 6, status: 'KILLED', type: 'T' },
      ] },
      { file_name: './pkg/b/y.go', mutations: [{ line: 1, status: 'LIVED', type: 'T' }] },
    ],
  });
  const rep = parseGremlinsReport(json, PREFIX);
  const all = names([...rep.survivors, ...rep.notRun]);
  assert.equal(all.length, 3, 'SKIPPED is neither survivor nor notRun');
  assert.deepEqual(names(rep.skipped), [`${PREFIX}/pkg/a/x.go:5`]);
  for (const n of all) assert.match(n, /^gateway-go\/[^/].*:\d+$/);
  for (const n of all) assert.ok(!n.includes(MODULE_DIR) && !n.includes('./'));
});
