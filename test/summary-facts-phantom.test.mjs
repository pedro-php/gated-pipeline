// Fix: gate-mutate-phantom-rerun — the summary page never calls a phantom
// (`Survived` with `testsCompleted: 0`: no test ran) a survivor "without
// justification": summary-facts counts it apart and lists it in `missing`.
// Run: node --test .claude/hooks/summary-facts-phantom.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { makeRepo, mutantAt, write } from './test-kit.mjs';

const REPORT = 'server/reports/mutation/mutation.json';
const RETRY_REPORT = 'server/reports/mutation/mutation-phantom-retry.json';

function node(root, script, args = []) {
  const r = spawnSync('node', [join(root, '.claude', 'hooks', script), ...args], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, CLAUDE_CODE_SESSION_ID: 's-1', CLAUDE_CODE_CHILD_SESSION: '' },
  });
  let json = null;
  try {
    json = JSON.parse(r.stdout);
  } catch {
    /* non-JSON output */
  }
  return { ...r, json };
}

function facts(root) {
  const r = node(root, 'summary-facts.mjs');
  assert.equal(r.status, 0, r.stderr);
  return r.json;
}

const PROSE = `
## In short
The gate re-runs only the phantoms.

## What changed
- Stryker runs again only on the phantoms

## Pre-mortem
- slow retry → round runs late

## Rollback
- **Signal:** ROUND CAP on small items
- **Threshold:** 2 in a row
`;

// An item with a plain service file (no arid line) and a doc with a result.
function item() {
  const root = makeRepo({ 'server/src/a.ts': 'export {};\n' });
  const started = node(root, 'wf.mjs', ['start', 'x', 'fix', 'auto']);
  assert.equal(started.status, 0, started.stderr);
  write(root, started.json?.artifacts?.doc ?? 'docs/fixes/x.md', `# Fix: x\n\n## Validation\n- Result: PASS\n${PROSE}`);
  // pipeline-examples-autonomy AC-42: only a survivor on a risk axis is "without
  // justification", so the last line names `accountId` (axis `perms`).
  write(root, 'server/src/a.ts', Array.from({ length: 8 }, (_, i) => `export const v${i + 1} = ${i + 1} > 0;`).join('\n') + '\n// accountId\n');
  return root;
}

function mutant(line, status, testsCompleted) {
  const m = { ...mutantAt(line, status), id: `${line}-${status}-${String(testsCompleted)}` };
  if (testsCompleted !== undefined) m.testsCompleted = testsCompleted;
  return m;
}
const report = (mutants) => JSON.stringify({ files: { 'src/a.ts': { mutants } } });
const phantomMissing = (f) => (f.missing ?? []).filter((m) => m.includes(REPORT) && m.includes('phantom mutant'));
const noJustification = (f) => (f.decision?.conditions ?? []).filter((c) => /without justification/.test(c));

test('AC-10: a Survived with testsCompleted 0 is not a survivor; it counts in phantoms and in missing', () => {
  const root = item();
  write(root, REPORT, report([mutant(2, 'Survived', 0), mutant(3, 'Survived', 4), mutant(4, 'Survived', undefined), mutant(5, 'Killed', 2)]));
  const f = facts(root);
  const m = f.integrity?.mutation?.server;
  assert.ok(m, JSON.stringify(f.integrity));
  assert.equal(m.survived, 2, 'only the survivors a test ran against');
  assert.deepEqual(m.survivors.map((s) => s.line).sort(), [3, 4]);
  assert.equal(m.phantoms, 1);
  assert.equal(phantomMissing(f).length, 1, JSON.stringify(f.missing));
  rmSync(root, { recursive: true, force: true });
});

test('AC-10: a phantom alone never makes the page say "without justification"', () => {
  const root = item();
  write(root, REPORT, report([mutant(2, 'Survived', 0), mutant(5, 'Killed', 2)]));
  const f = facts(root);
  assert.equal(noJustification(f).length, 0, JSON.stringify(f.decision));
  assert.equal(f.integrity?.mutation?.server?.survived, 0);
  assert.deepEqual(f.integrity?.mutation?.server?.survivors, []);
  assert.equal(f.integrity?.mutation?.server?.phantoms, 1);
  assert.equal(phantomMissing(f).length, 1, JSON.stringify(f.missing));
  rmSync(root, { recursive: true, force: true });
});

test('AC-10: without phantom, phantoms is 0 and no phantom entry in missing; real survivors still count', () => {
  const root = item();
  write(root, REPORT, report([mutant(3, 'Survived', 1), mutant(4, 'Survived', undefined), mutant(5, 'Killed', 2)]));
  const f = facts(root);
  const m = f.integrity?.mutation?.server;
  assert.equal(m?.phantoms, 0, JSON.stringify(m));
  assert.equal(m.survived, 2);
  assert.deepEqual(phantomMissing(f), []);
  assert.ok(noJustification(f).length > 0, `a real survivor stays "without justification": ${JSON.stringify(f.decision)}`);
  rmSync(root, { recursive: true, force: true });
});

test('AC-10: mutation-phantom-retry.json beside mutation.json is never read', () => {
  const root = item();
  write(root, REPORT, report([mutant(2, 'Killed', 3), mutant(3, 'Killed', 1)]));
  write(root, RETRY_REPORT, report([mutant(2, 'Survived', 0), mutant(6, 'Survived', 5)]));
  const f = facts(root);
  const m = f.integrity?.mutation?.server;
  assert.equal(m?.phantoms, 0, JSON.stringify(m));
  assert.equal(m.survived, 0);
  assert.equal(m.killed, 2);
  assert.deepEqual(m.survivors, []);
  assert.deepEqual((f.missing ?? []).filter((x) => /phantom mutant/.test(x)), []);
  rmSync(root, { recursive: true, force: true });
});
