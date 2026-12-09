// Feature retire-lane — the lane itself: start (AC-1), the guard and the dirty-src refusal (AC-12),
// and the rule R-1 (a retire item changes only tests, docs/ and .claude/test-harness.json). The row
// runners of AC-2, AC-10 and AC-11 were replaced by retire-lane-llm-speedup AC-12
// (docs/fixes/2026-11-23-retire-lane-llm-speedup.md › ## Replaces).
// Every AC with an example table is a runner over the approved rows (spec-rows/retire-lane.json).
// Setup the prose cannot give is keyed by the row's `ex`; every expected value is read from the
// row's cells (`exit N`, `key` = `value` pairs, backtick fragments).
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/retire-lane-lane.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtempSync, existsSync, readdirSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as stateMod from './state.mjs';
import { makeRepo, wf, hook, write, read, commitAll, walkTo } from './test-kit.mjs';
import { retireRepo, walkRetireTo, planLine, retireDocPath, today, DEMO_SPEC, DEMO_SRC } from './retire-lane-kit.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');

const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});
const tmp = (p) => {
  const d = mkdtempSync(join(tmpdir(), `retire-${p}-`));
  temps.push(d);
  return d;
};
const repo = (extra) => {
  const r = retireRepo(extra);
  temps.push(r);
  return r;
};
const NOW = '2026-11-03T18:00:00.000Z';
const nightEnv = (dir) => ({ TZ: 'Etc/GMT+3', NIGHT_RUN_NOW: NOW, NIGHT_QUEUE_DIR: dir });
const said = (r) => r.stdout + r.stderr;

// ---- cell parsing: `exit N`, `key` = `value`, and the remaining backtick fragments
const PAIR = /`([\w.]+)` = `([^`]+)`/g;
function cellParts(cell) {
  const text = String(cell).replaceAll('\\|', '|');
  const pairs = [...text.matchAll(PAIR)].map((m) => [m[1], m[2]]);
  const rest = text.replace(PAIR, '');
  const frags = [...rest.matchAll(/`([^`]+)`/g)].map((m) => m[1]);
  const exit = text.match(/exit (\d)/)?.[1];
  return { exit: exit === undefined ? null : Number(exit), pairs, frags };
}
const dig = (obj, path) => path.split('.').reduce((o, k) => o?.[k], obj);
function assertExit(cell, r) {
  const { exit } = cellParts(cell);
  if (exit !== null) assert.equal(r.status, exit, said(r));
}
function assertFrags(cell, r, skip = () => false, map = (f) => f) {
  for (const raw of cellParts(cell).frags) {
    if (skip(raw)) continue;
    const f = map(raw);
    assert.ok(said(r).includes(f), `${f} in ${said(r)}`);
  }
}
function assertState(cell, root) {
  const got = wf(root, ['get']);
  for (const [k, v] of cellParts(cell).pairs) assert.equal(dig(got.json, k), v, `state ${k}: ${got.stdout}${got.stderr}`);
}
const noItem = (root) => assert.notEqual(wf(root, ['get']).status, 0, 'no item was opened');
const retireDocs = (root) => {
  const dir = join(root, 'docs', 'retires');
  return existsSync(dir) ? readdirSync(dir) : [];
};

// ------------------------------------------------------------------ AC-1

// The rows were frozen with three target apps; AC-1 builds the refusal from the
// registry (`<p>/src` joined by `, `, the last by ` or `, registry order), and
// mobile-expo-foundation AC-1.p adds `mobile` after `landing` (retire takes it by
// the registry, no extra code). So the refusal row's list gains `mobile/src` as
// its last element; everything else is the row.
const withMobileTarget = (text) => text.replace(/^(target outside .*?) or (frontend\/src)$/, '$1, $2 or mobile/src');
// Feature retire-any-path takes any repo-relative target: the `target outside …` refusal is gone.
// Row d's `.claude/hooks` is the engine's own vendored copy here, row h reaches into node_modules:
// both are still refused, by their own reason.
const ANY_PATH_REFUSAL = { d: 'invalid target: the engine', h: 'invalid target: node_modules' };
const anyPath = (ex) => (f) => (ANY_PATH_REFUSAL[ex] && /^target outside /.test(f) ? ANY_PATH_REFUSAL[ex] : withMobileTarget(f));

for (const row of specRows('retire-lane', 'AC-1')) {
  test(`AC-1.${row.ex}: ${row['command']}`, () => {
    let files = {};
    if (row.ex === 'd') files = { '.claude/hooks/a.test.mjs': 'x\n', '.claude/hooks/b.test.mjs': 'x\n' };
    if (row.ex === 'e') {
      files = { 'server/src/demo/demo.db-spec.ts': 'x\n', 'server/src/demo/demo.e2e-spec.ts': 'x\n' };
    }
    if (row.ex === 'i') files = { 'frontend/src/demo/Demo.test.tsx': "it('a', () => {});\n" };
    let root;
    if (row.ex === 'e') {
      root = makeRepo(files);
      temps.push(root);
    } else {
      root = repo(files);
    }
    // The item's slug is the one of the row's command (`start <slug> retire …`).
    const args = cellParts(row['command']).frags[0].split(/\s+/);
    const docRel = retireDocPath(args[1]);
    let other = null;
    if (row.ex === 'j') other = walkTo(root, 'tests');
    if (row.ex === 'l') write(root, docRel, 'existing\n');
    const r = wf(root, args, nightEnv(tmp('q')));
    const out = row['expected: output'];
    assertExit(out, r);
    assertFrags(out, r, (f) => f.startsWith('docs/') || f === 'type: Retire', anyPath(row.ex));
    const state = row['expected: state'];
    if (/no item/.test(state)) {
      if (row.ex !== 'j') noItem(root);
      if (row.ex === 'l') assert.equal(read(root, docRel), 'existing\n', 'existing doc intact');
      else if (row.ex !== 'j') assert.deepEqual(retireDocs(root), [], 'no doc written');
    }
    if (row.ex === 'j') {
      assert.equal(wf(root, ['get']).json?.stage, 'tests', 'previous item intact');
      assert.ok(other);
    }
    if (cellParts(out).exit === 0) {
      assert.ok(existsSync(join(root, docRel)), `${docRel} seeded`);
      for (const f of cellParts(out).frags.filter((x) => x === 'type: Retire')) assert.ok(read(root, docRel).includes(f));
      assertState(state, root);
    }
  });
}

// ------------------------------------------------------------------ AC-12

const HARNESS = 'server/src/demo/test-utils/demo-harness.ts';
const PLAN12 = [planLine(), planLine({ id: 'P-2', action: 'harness', harness: HARNESS })];
const DOC_REL = `docs/retires/${today()}-cleanup-demo.md`;
const edit = (root, tool, rel) => hook(root, 'guard-stage.mjs', { hook_event_name: 'PreToolUse', tool_name: tool, tool_input: { file_path: join(root, rel) } });

function guardTarget(cellAction) {
  const m = String(cellAction).match(/(Edit|Write)[^`]*`([^`]+)`/);
  return { tool: m[1], rel: m[2].replace('2026-11-03', today()) };
}
const AC12_GUARD = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l', 'm', 'n'];
for (const row of specRows('retire-lane', 'AC-12')) {
  if (AC12_GUARD.includes(row.ex)) {
    test(`AC-12.${row.ex}: ${row['stage']} ${row['action']}`, () => {
      const root = repo();
      if (row.ex === 'n') walkTo(root, 'implementation', 'feature');
      else walkRetireTo(root, row['stage'], { plan: PLAN12 });
      const { tool, rel } = guardTarget(row['action']);
      const r = edit(root, tool, rel);
      const exp = row['expected'];
      if (/^allowed/.test(exp)) {
        assert.equal(r.decision, 'allow', r.reason);
      } else {
        assert.equal(r.decision, 'deny', 'denied');
        for (const f of cellParts(exp).frags) assert.ok(r.reason.includes(f), `${f} in ${r.reason}`);
      }
    });
    continue;
  }
  test(`AC-12.${row.ex}: ${row['stage']} ${row['action']}`, () => {
    const root = repo();
    const stage = { o: 'tests', p: 'specs', q: 'validation', r: 'validation' }[row.ex];
    const step = { o: 'validation', p: 'tests', q: 'docs', r: 'docs' }[row.ex];
    walkRetireTo(root, stage);
    if (row.ex === 'o') write(root, DEMO_SRC, 'export const sum = () => 0;\n');
    if (row.ex === 'p') write(root, 'server/src/demo/new.ts', 'export {};\n');
    if (row.ex === 'q') {
      write(root, DEMO_SRC, 'export const sum = () => 1;\n');
      commitAll(root, 'edit src');
    }
    const r = wf(root, ['stage', step], nightEnv(tmp('q')));
    assertExit(row['expected'], r);
    assertFrags(row['expected'], r);
    if (cellParts(row['expected']).exit === 0) assert.equal(wf(root, ['get']).json?.stage, step);
  });
}

// ------------------------------------------------------------------ R-1

// Deterministic sample of paths: for every stage of a retire item, whatever the guard lets an
// Edit/Write touch is a test, under docs/, or .claude/test-harness.json.
test('R-1: a retire item can only change tests, docs/ and .claude/test-harness.json', () => {
  let seed = 7;
  const rnd = (n) => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed % n;
  };
  const dirs = ['server/src/demo', 'server/src/demo/test-utils', 'socket/src/x', 'frontend/src/ui', 'docs/retires', 'docs/knowledge', '.claude/hooks', 'e2e/specs', 'server', 'server/prisma', 'packages/p/src', '.', 'gateway-go/pkg'];
  const names = ['a.ts', 'a.spec.ts', 'a.test.tsx', 'a.db-spec.ts', 'a.e2e-spec.ts', 'a.md', 'a.json', 'package.json', 'schema.prisma', 'a.sql', 'a.test.mjs', 'a.go', 'a_test.go', 'test-harness.json', 'setup.ts'];
  const paths = new Set([HARNESS, DEMO_SPEC, DEMO_SRC, '.claude/test-harness.json', '.claude/hooks/wf.mjs', DOC_REL]);
  while (paths.size < 40) paths.add(`${dirs[rnd(dirs.length)]}/${names[rnd(names.length)]}`.replace(/^\.\//, ''));
  for (const stage of ['specs', 'tests', 'validation', 'docs']) {
    const root = repo();
    walkRetireTo(root, stage, { plan: PLAN12 });
    for (const rel of paths) {
      for (const tool of ['Edit', 'Write']) {
        const r = edit(root, tool, rel);
        if (r.decision !== 'allow') continue;
        const ok = stateMod.classifyPath(root, rel) === 'test' || rel.startsWith('docs/') || rel === '.claude/test-harness.json';
        assert.ok(ok, `${stage}: ${tool} ${rel} was allowed to a retire item`);
      }
    }
  }
});

// retire-restore-complete AC-10 — step 1 of `## Run` › tests in the retire skill carries three rules.
for (const row of specRows('retire-restore-complete', 'AC-10')) {
  test(`retire-restore-complete AC-10.${row.ex}: step 1 of the tests bullet says it`, () => {
    const skill = readFileSync(new URL('../skills/retire/SKILL.md', import.meta.url), 'utf8');
    const step1 = skill.match(/^ {2}1\. one `test-owner` per file[\s\S]*?(?=^ {2}2\. )/m);
    assert.ok(step1, 'step 1 of the tests bullet exists');
    const phrase = row['expected: step 1 says'].match(/`([^`]+)`/)[1];
    assert.ok(step1[0].includes(phrase), `step 1 says: ${phrase}`);
  });
}
