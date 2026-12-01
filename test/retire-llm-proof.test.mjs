// Fix retire-lane-llm-speedup — pins AC-14 (plano velho on leaving specs), AC-17 (prove resumes by
// subject), AC-18 (witness reads the subject), AC-19 (closed list of restore reasons) and AC-20
// (retireProblems per subject) over `.claude/hooks/retire.mjs`.
// Every AC is a runner over the approved rows (spec-rows/retire-lane-llm-speedup.json): the setup the
// prose cannot give is keyed by the row's `ex`, every expected value is read from the row's cells.
// `retireCommand` and the new behaviour do not exist yet: the module is read through its namespace and
// every use is guarded by an assertion that the export is a function.
// Fakes of `retireDeps` are hybrid objects (see fakeDeps) because the Interface gives no return shape.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/retire-llm-proof.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import * as retire from './retire.mjs';
import { commitAll, git, read, wf, write } from './test-kit.mjs';
import { retireDocPath, retireRepo, startRetire, approvePlan, planLine, readAllSubjects, DEMO_SPEC, DEMO_SRC, PLAN_PAGE } from './retire-lane-kit.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
const SLUG = 'retire-lane-llm-speedup';

const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

// ------------------------------------------------------------------ cell readers
const frags = (cell) => [...String(cell).matchAll(/`([^`]*)`/g)].map((m) => m[1]);
const isEmptyList = (cell) => /^\[\]/.test(String(cell).trim());
const exitOf = (cell) => Number(String(cell).match(/exit (\d)/)?.[1]);
const minutesIn = (cell) => Number(String(cell).match(/(\d+) min/)[1]);

// ------------------------------------------------------------------ fixture universe
const HARNESS = 'server/src/demo/test-utils/demo-harness.ts';
const T1 = 'soma dois valores';
const T2 = 'soma três valores';
const BODY = '{ expect(1).toBe(1); }';
const specText = (describeName, titles, { imports = [], bodies = {} } = {}) =>
  `${imports.map((i) => `import ${i};\n`).join('')}describe('${describeName}', () => {\n${titles.map((t) => `  it('${t}', () => ${bodies[t] ?? BODY});\n`).join('')}});\n`;
const demoSpec = (titles = [T1, T2], opts) => specText('DemoService', titles, opts);
// The second subject lives inside the target (`server/src/demo/**`): a plan line outside it is
// `P-n: fora do alvo` (AC-10.k) and the plan could never be approved.
const EXTRA_SPEC = 'server/src/demo/extra.service.spec.ts';
const EXTRA_SRC = 'server/src/demo/extra.service.ts';
const extraSpec = (titles = ['faz um', 'faz dois']) => specText('ExtraService', titles);
const SRC20 = Array.from({ length: 20 }, (_, i) => `export const v${i + 1} = ${i + 1};`).join('\n') + '\n';

const SUBJECTS = {
  demo: { name: 'server/src/demo/demo', tests: [DEMO_SPEC], source: [DEMO_SRC] },
  extra: { name: 'server/src/demo/extra', tests: [EXTRA_SPEC], source: [EXTRA_SRC] },
};

const planOf = (id, title, extra = {}) => planLine({ id, title: `DemoService ${title}`, ...extra });
const extraPlan = (id, title) => planLine({ id, file: EXTRA_SPEC, title: `ExtraService ${title}` });

function evidencePath(root) {
  assert.equal(typeof retire.retireEvidencePath, 'function', 'retire.mjs exports retireEvidencePath');
  return retire.retireEvidencePath(root);
}
function readEv(root) {
  const p = evidencePath(root);
  return existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : null;
}
function writeEv(root, ev) {
  const p = evidencePath(root);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, JSON.stringify(ev, null, 2));
}
const editEv = (root, fn) => {
  const ev = readEv(root);
  fn(ev);
  writeEv(root, ev);
};

// A started retire with its plan lines, subjects and evidence as `plan` would have left them: every
// subject of the target is read through `plan` (AC-10: the plan question wants them all read; an
// `impressão:`-only file counts as read, AC-5.g), then the plan is approved (AC-11) and, for
// stage 'tests', the item leaves `specs` (AC-12). `unread` drops the `subjects[...]` entries of
// those subjects after the approval (AC-14.d: a line with no fingerprint recorded).
function build({ plan, keys = ['demo'], defs = SUBJECTS, files = {}, stage = 'tests', evidence = {}, unread = [] }) {
  const root = retireRepo({
    [DEMO_SPEC]: demoSpec(),
    [DEMO_SRC]: SRC20,
    [EXTRA_SPEC]: extraSpec(),
    [EXTRA_SRC]: SRC20,
    'server/src/outro/outro.ts': SRC20,
    'server/src/util/formata.ts': SRC20,
    ...files,
  });
  temps.push(root);
  const s = startRetire(root);
  assert.equal(s.status, 0, `fixture: wf start retire: ${s.stderr}`);
  write(
    root,
    retireDocPath(),
    ['---', 'type: Retire', '---', '# Retire: limpa-demo', '', '## Especificações', 'Alvo: `server/src/demo/**`', ...plan, '', '## Plano publicado', `- ${PLAN_PAGE}`, ''].join('\n'),
  );
  try {
    readAllSubjects(root);
  } catch {
    /* the row's own assertions tell what is missing */
  }
  const ev = readEv(root) ?? {};
  const subjects = { ...(ev.subjects ?? {}) };
  for (const k of keys) {
    const d = defs[k];
    if (subjects[d.name]?.fingerprint) continue;
    assert.equal(typeof retire.subjectFingerprint, 'function', 'retire.mjs exports subjectFingerprint');
    subjects[d.name] = { ...(subjects[d.name] ?? {}), tests: d.tests, source: d.source, fingerprint: retire.subjectFingerprint(root, { tests: d.tests, source: d.source }) };
  }
  writeEv(root, { slug: 'limpa-demo', verdicts: {}, kept: [], testLines: {}, ...ev, ...evidence, subjects });
  try {
    approvePlan(root);
  } catch {
    /* the row's own assertions tell what is missing */
  }
  if (unread.length) editEv(root, (e) => {
    for (const name of unread) delete e.subjects?.[name];
  });
  const staged = stage === 'tests' ? wf(root, ['stage', 'tests']) : null;
  return { root, staged, defs };
}
const stateOf = (root) => JSON.parse(read(root, '.claude/state/current.json'));

// ------------------------------------------------------------------ fake retireDeps
// The Interface does not give the return shapes of runMutation/runCoverage/runTests, so the fakes
// return objects that answer to the shapes a caller could read: a plain map of file -> lines (with
// non-enumerable `covered`/`lines`/`coverage`) for coverage, and ok/status/code/exitCode/failed/
// timedOut for a runner.
function runResult({ fail = false, timedOut = false } = {}) {
  return {
    ok: !fail && !timedOut,
    status: timedOut ? null : fail ? 1 : 0,
    code: timedOut ? null : fail ? 1 : 0,
    exitCode: timedOut ? null : fail ? 1 : 0,
    failed: fail || timedOut,
    timedOut,
    killed: timedOut,
    signal: timedOut ? 'SIGTERM' : null,
    stdout: '',
    stderr: '',
  };
}
function coverageResult() {
  const map = { 'server/src/demo/demo.service.ts': [1, 2, 3], 'server/src/demo/extra.service.ts': [1, 2, 3] };
  for (const [k, v] of Object.entries({ covered: { ...map }, lines: { ...map }, coverage: { ...map } })) Object.defineProperty(map, k, { value: v, enumerable: false });
  for (const [k, v] of Object.entries(runResult())) Object.defineProperty(map, k, { value: v, enumerable: false });
  return map;
}
const optionsOf = (args) => args.find((a) => a && typeof a === 'object' && !Array.isArray(a) && ('pattern' in a || 'timeoutMs' in a));

function fakeDeps({ harness = false, runnerMinutes = 0 } = {}) {
  const calls = { runMutation: [], runCoverage: [], runTests: [] };
  const deps = {
    ...retire.retireDeps,
    runCoverage: async (...a) => {
      calls.runCoverage.push(a);
      return coverageResult();
    },
    runMutation: async (...a) => {
      calls.runMutation.push(a);
      return runResult();
    },
    runTests: async (...a) => {
      const n = calls.runTests.length;
      calls.runTests.push(a);
      const opts = optionsOf(a);
      if (runnerMinutes * 60000 > (opts?.timeoutMs ?? Infinity)) return runResult({ timedOut: true });
      const retiredRun = harness ? n === 0 : opts?.pattern !== undefined && opts?.pattern !== null;
      return runResult({ fail: retiredRun });
    },
  };
  return { deps, calls };
}
const total = (calls) => calls.runMutation.length + calls.runCoverage.length + calls.runTests.length;

async function cmd(root, argv, deps = fakeDeps().deps) {
  assert.equal(typeof retire.retireCommand, 'function', 'retire.mjs exports retireCommand');
  return retire.retireCommand(root, argv, deps);
}
const textOf = (r) => `${r.stdout ?? ''}${r.stderr ?? ''}`;
function jsonOf(r) {
  const out = String(r.stdout ?? '').trim();
  try {
    return JSON.parse(out);
  } catch {
    try {
      return JSON.parse(out.split('\n').pop());
    } catch {
      return undefined;
    }
  }
}

async function prove(root, name, deps) {
  const fake = deps ? { deps, calls: null } : fakeDeps();
  const r = await cmd(root, ['prove', name], fake.deps);
  return { r, calls: fake.calls };
}

// ------------------------------------------------------------------ AC-14
// a/c/e: `demo.service.ts` changes after `plan`; b: nothing changes; d: a single hand-written `P-1`
// and no `subjects[server/src/demo/demo]` in the evidence (the tree itself is left as it was).
function stale14(ex) {
  const plan = ex === 'd' ? [planOf('P-1', T1)] : [planOf('P-1', T1), planOf('P-2', T2)];
  if (ex === 'c') plan.push(extraPlan('P-3', 'faz um'));
  const keys = ex === 'c' ? ['demo', 'extra'] : ['demo'];
  const b = build({ plan, keys, stage: 'specs', unread: ex === 'd' ? [SUBJECTS.demo.name] : [] });
  // the change arrives from the base (`development` moved and was merged into the item): a source
  // change of the item itself is `src sujo` (a retire never changes code), not the situation of the row
  if (ex !== 'b' && ex !== 'd') {
    const item = git(b.root, ['rev-parse', '--abbrev-ref', 'HEAD']);
    git(b.root, ['checkout', '-q', 'development']);
    write(b.root, DEMO_SRC, `${SRC20}export const mudou = true;\n`);
    commitAll(b.root, 'demo.service.ts changed after plan');
    git(b.root, ['checkout', '-q', item]);
    git(b.root, ['merge', '-q', '--no-edit', 'development']);
  }
  return b;
}
const linesOfSubject = { 'server/src/demo/demo': ['P-1', 'P-2'], 'server/src/demo/extra': ['P-3'] };

for (const row of specRows('retire-lane-llm-speedup', 'AC-14')) {
  test(`retire-lane-llm-speedup AC-14.${row.ex}: ${row['situação ao sair de `specs`']}`, async () => {
    const outCell = row['esperado: saída de `stage tests`'];
    const keptCell = row['esperado: `kept`'];
    if (row.ex === 'e') {
      const b = stale14('a');
      wf(b.root, ['stage', 'tests']);
      const fake = fakeDeps();
      const r = await cmd(b.root, ['prove', frags(keptCell)[0].split(' ').pop()], fake.deps);
      assert.equal(r.code, exitOf(outCell), textOf(r));
      assert.equal(jsonOf(r)?.subject, 'server/src/demo/demo');
      assert.equal(jsonOf(r)?.skipped, frags(outCell).join(' ').match(/nada a provar/)?.[0]);
      assert.equal(fake.calls.runMutation.length, 0, 'runMutation not called');
      assert.equal(fake.calls.runCoverage.length, 0, 'runCoverage not called');
      return;
    }
    const b = stale14(row.ex);
    const specBefore = read(b.root, DEMO_SPEC);
    const r = wf(b.root, ['stage', 'tests']);
    assert.equal(r.status, exitOf(outCell), `${r.stderr}${r.stdout}`);
    const text = `${r.stderr}${r.stdout}`;
    const kept = (readEv(b.root)?.kept ?? []).map((k) => [k.id, k.reason]).sort((x, y) => (x[0] < y[0] ? -1 : 1));
    if (isEmptyList(keptCell)) {
      assert.deepEqual(kept, []);
      assert.ok(!text.includes('plano velho'), text);
    } else {
      const want = row.ex === 'c' ? linesOfSubject[frags(keptCell)[0]].map((id) => [id, 'plano velho']) : frags(keptCell).reduce((acc, c, i, all) => (i % 2 ? acc : [...acc, [c, all[i + 1]]]), []);
      assert.deepEqual(kept, want);
      const lines = text.split('\n').filter((l) => l.includes('plano velho:'));
      if (row.ex === 'c') assert.equal(lines.length, 1, text);
      else assert.ok(text.includes(frags(outCell)[0]), text);
      assert.equal(read(b.root, DEMO_SPEC), specBefore, 'the tree is untouched');
    }
  });
}

// ------------------------------------------------------------------ AC-17
const TWO = [planOf('P-1', T1), planOf('P-2', T2)];
// A test file of the subject edited without touching a test out of the plan (`fora do plano` stays,
// AC-20): a comment line above the describe.
const editedSpec = (titles) => `// edited after the proof\n${demoSpec(titles)}`;
const applyP1 = (root) => {
  write(root, DEMO_SPEC, demoSpec([T2]));
  commitAll(root, 'retire P-1');
};

for (const row of specRows('retire-lane-llm-speedup', 'AC-17')) {
  test(`retire-lane-llm-speedup AC-17.${row.ex}: ${row['situação']}`, async () => {
    const subject = SUBJECTS.demo.name;
    const outCell = row['esperado: saída'];
    const wantsRun = row['esperado: chamadas'] !== '0';
    if (row.ex === 'g') {
      const b = build({ plan: TWO, stage: 'specs' });
      const { r, calls } = await prove(b.root, subject);
      assert.equal(r.code, exitOf(outCell), textOf(r));
      assert.ok(textOf(r).includes(frags(outCell)[0]), textOf(r));
      assert.equal(total(calls) > 0, wantsRun, 'calls of the route');
      return;
    }
    if (row.ex === 'e') {
      const b = build({ plan: TWO });
      const other = frags(row['comando'])[0].split(' ')[1];
      const { r, calls } = await prove(b.root, other);
      assert.equal(r.code, exitOf(outCell), textOf(r));
      assert.ok(textOf(r).includes(frags(outCell)[0]), textOf(r));
      assert.equal(total(calls) > 0, wantsRun, 'calls of the route');
      return;
    }
    if (row.ex === 'f') {
      const b = build({ plan: TWO });
      editEv(b.root, (ev) => {
        ev.kept = [
          { id: 'P-1', key: `${DEMO_SPEC} › DemoService ${T1}`, reason: 'plano velho' },
          { id: 'P-2', key: `${DEMO_SPEC} › DemoService ${T2}`, reason: 'plano velho' },
        ];
      });
      const { r, calls } = await prove(b.root, subject);
      assert.equal(r.code, 0, textOf(r));
      assert.equal(jsonOf(r)?.skipped, frags(outCell)[1]);
      assert.equal(total(calls) > 0, wantsRun, 'calls of the route');
      return;
    }
    const plan = row.ex === 'c' ? [...TWO, extraPlan('P-3', 'faz um')] : TWO;
    const b = build({ plan, keys: row.ex === 'c' ? ['demo', 'extra'] : ['demo'] });
    if (row.ex === 'd') {
      write(b.root, DEMO_SPEC, demoSpec([]));
      commitAll(b.root, 'retire P-1 P-2');
      const back = await cmd(b.root, ['restore', 'P-1', '--reason', 'portão']);
      assert.equal(back.code, 0, textOf(back));
      const fake = fakeDeps();
      const r = await cmd(b.root, ['prove', subject], fake.deps);
      assert.equal(r.code, 0, textOf(r));
      assert.ok(total(fake.calls) > 0, 'the route ran');
      const spec = read(b.root, DEMO_SPEC);
      assert.ok(spec.includes(`'${T1}'`), 'P-1 stays in the tree');
      assert.ok(!spec.includes(`'${T2}'`), 'P-2 stays out');
      assert.ok((readEv(b.root).kept ?? []).some((k) => k.id === 'P-1'));
      assert.equal(typeof readEv(b.root).subjects[subject].proof?.tree, 'string', 'the subject is proved');
      return;
    }
    applyP1(b.root);
    if (row.ex === 'c') {
      write(b.root, EXTRA_SPEC, extraSpec(['faz dois']));
      commitAll(b.root, 'retire P-3');
    }
    const first = await prove(b.root, subject);
    assert.equal(first.r.code, 0, textOf(first.r));
    assert.equal(typeof readEv(b.root).subjects[subject].proof?.tree, 'string', 'proof.tree recorded');
    if (row.ex === 'a') {
      const again = await prove(b.root, subject);
      assert.equal(again.r.code, 0, textOf(again.r));
      assert.equal(total(again.calls), 0, 'a proved subject runs nothing');
      assert.equal(jsonOf(again.r)?.skipped, frags(outCell)[1]);
    } else if (row.ex === 'b') {
      editEv(b.root, (ev) => {
        ev.subjects[subject].route = 'rota-antiga';
      });
      write(b.root, DEMO_SPEC, editedSpec([T2]));
      commitAll(b.root, 'test of the subject changed');
      const again = await prove(b.root, subject);
      assert.equal(again.r.code, 0, textOf(again.r));
      assert.ok(total(again.calls) > 0, 'the route of the subject ran again');
      const route = readEv(b.root).subjects[subject].route;
      assert.ok(route !== 'rota-antiga' && route !== undefined, `route recorded again: ${route}`);
    } else {
      const second = SUBJECTS.extra.name;
      const snapshot = JSON.stringify(readEv(b.root).subjects[subject]);
      const again = await prove(b.root, second);
      assert.equal(again.r.code, 0, textOf(again.r));
      assert.ok(total(again.calls) > 0, 'the route of the second ran');
      assert.equal(JSON.stringify(readEv(b.root).subjects[subject]), snapshot, 'subjects of the first are equal');
    }
  });
}

// ------------------------------------------------------------------ AC-18
const hunk = (n, bad = false) => `@@ -${n - 1},3 +${n - 1},3 @@\n export const v${n - 1} = ${n - 1};\n-export const v${n} = ${bad ? 999 : n};\n+export const v${n} = ${n * 100};\n export const v${n + 1} = ${n + 1};\n`;
const headerFor = (p) => `diff --git a/${p} b/${p}\n--- a/${p}\n+++ b/${p}\n`;
const patchFor = (p) => headerFor(p) + hunk(5);

function treeHash(root, rel, keep = () => true) {
  const h = createHash('sha256');
  const walk = (d) => {
    if (!existsSync(join(root, d))) return;
    for (const f of readdirSync(join(root, d)).sort()) {
      const p = `${d}/${f}`;
      if (statSync(join(root, p)).isDirectory()) walk(p);
      else if (keep(p)) h.update(`${p}\0${readFileSync(join(root, p))}\0`);
    }
  };
  walk(rel);
  return h.digest('hex');
}

function witnessItem(ex) {
  let plan = [planOf('P-1', T1)];
  let files = {};
  if (ex === 'c') files = { [DEMO_SPEC]: demoSpec([T1, T2], { imports: ["{ v1 } from '../util/formata'"] }) };
  if (ex === 'j') plan = [planOf('P-1', T1, { action: 'fundir G-1' }), planOf('P-2', T2, { action: 'fundir G-1' })];
  if (ex === 'k') {
    plan = [planLine({ id: 'P-1', action: 'harness', harness: HARNESS, file: DEMO_SPEC })];
    files = { [DEMO_SPEC]: demoSpec([T1, T2]) };
  }
  const b = build({ plan, files });
  if (ex === 'k') {
    write(b.root, HARNESS, 'export const h = 1;\n');
    write(b.root, DEMO_SPEC, demoSpec([T1, T2], { imports: ["{ h } from './test-utils/demo-harness'"] }));
  } else if (ex === 'j') write(b.root, DEMO_SPEC, demoSpec(['soma valores']));
  else write(b.root, DEMO_SPEC, demoSpec([T2], { imports: ex === 'c' ? ["{ v1 } from '../util/formata'"] : [] }));
  commitAll(b.root, 'retire applied');
  return b;
}

for (const row of specRows('retire-lane-llm-speedup', 'AC-18')) {
  test(`retire-lane-llm-speedup AC-18.${row.ex}: ${row['patch e situação']}`, async () => {
    const sit = row['patch e situação'];
    const out = row['esperado: saída'];
    const b = witnessItem(row.ex);
    const { root } = b;
    const target = row.ex === 'j' ? 'P-2' : row.ex === 'e' ? 'P-9' : 'P-1';
    const patchPath = frags(sit).find((c) => /\.ts$/.test(c) && c.includes('/')) ?? DEMO_SRC;
    let patch = patchFor(row.ex === 'b' || row.ex === 'c' ? patchPath : DEMO_SRC);
    if (row.ex === 'f') patch = '';
    if (row.ex === 'g') patch = `diff --git a/${DEMO_SRC} b/${DEMO_SRC}\nold mode 100644\nnew mode 120000\n--- a/${DEMO_SRC}\n+++ b/${DEMO_SRC}\n@@ -1,1 +1,1 @@\n-x\n+../util/formata.ts\n`;
    write(root, 'witness.patch', patch);
    const evBefore = JSON.stringify(readEv(root));
    const srcBefore = treeHash(root, 'server/src');
    // the source alone (no test file): on a fail-closed witness the test comes back (`kept`), and the
    // source must stay byte for byte equal (AC-18).
    const notTest = (p) => !/\.(spec|test|db-spec|e2e-spec)\.[cm]?[jt]sx?$/.test(p);
    const sourceBefore = treeHash(root, 'server/src', notTest);
    const harness = row.ex === 'k';
    const runnerMinutes = /passa de (\d+) min/.test(sit) ? minutesIn(sit) + 1 : /leva (\d+) min/.test(sit) ? minutesIn(sit) : 0;
    const fake = fakeDeps({ harness, runnerMinutes });
    const r = await cmd(root, ['witness', target, join(root, 'witness.patch')], fake.deps);

    if (row.ex === 'i') {
      assert.equal(r.code, 0, textOf(r));
      assert.ok(fake.calls.runTests.length > 0, 'the runner ran');
      const want = minutesIn(out) * 60000;
      for (const a of fake.calls.runTests) assert.equal(optionsOf(a)?.timeoutMs, want, 'the runner has the fixed limit');
      return;
    }
    if (row.ex === 'k') {
      assert.equal(r.code, 0, textOf(r));
      assert.ok(fake.calls.runTests.length > 0, 'the runner ran');
      for (const a of fake.calls.runTests) assert.ok(optionsOf(a)?.pattern === undefined || optionsOf(a)?.pattern === null, 'no name filter on a harness line');
      assert.ok(readEv(root).verdicts['P-1'], 'verdict recorded');
      return;
    }
    if (/^exit 1/.test(out)) {
      assert.equal(r.code, 1, textOf(r));
      assert.ok(textOf(r).includes(frags(out)[0]), textOf(r));
      assert.equal(JSON.stringify(readEv(root)), evBefore, 'evidence equal');
      assert.equal(treeHash(root, 'server/src'), srcBefore, 'source equal');
      return;
    }
    assert.equal(r.code, exitOf(out) || 0, textOf(r));
    const ev = readEv(root);
    if (row.ex === 'd') {
      assert.deepEqual(jsonOf(r), JSON.parse(frags(out)[0]));
      assert.deepEqual(
        (ev.kept ?? []).map((k) => [k.id, k.reason]),
        // the cell reads "`kept` com { `P-1`, `testemunha falhou` }": the pair is the 2nd and 3rd span
        [[frags(row['esperado: evidência'])[1], frags(row['esperado: evidência'])[2]]],
      );
      assert.equal(ev.verdicts?.['P-1'], undefined, 'no verdict recorded');
      assert.equal(treeHash(root, 'server/src', notTest), sourceBefore, 'source byte for byte equal');
      assert.ok(read(root, DEMO_SPEC).includes(`'${T1}'`), 'the test is back');
      return;
    }
    const verdictId = row.ex === 'j' ? 'P-2' : 'P-1';
    if (frags(out)[0]?.startsWith('{')) assert.deepEqual(jsonOf(r), JSON.parse(frags(out)[0]));
    assert.ok(ev.verdicts?.[verdictId], 'verdict recorded');
    if (row.ex === 'a') assert.deepEqual(ev.verdicts['P-1'], { verdict: frags(row['esperado: evidência'])[1], subject: frags(row['esperado: evidência'])[3] });
    else assert.equal(ev.verdicts[verdictId].subject, SUBJECTS.demo.name);
    if (row.ex === 'j') {
      const spec = read(root, DEMO_SPEC);
      assert.ok(spec.includes(`'${T1}'`) && spec.includes(`'${T2}'`), 'the whole group is back in the tree');
    }
  });
}

// ------------------------------------------------------------------ AC-19
for (const row of specRows('retire-lane-llm-speedup', 'AC-19')) {
  test(`retire-lane-llm-speedup AC-19.${row.ex}: --reason ${row['`--reason`']}`, async () => {
    const reason = String(row['`--reason`']).match(/^`([^`]*)`/)[1];
    const b = build({ plan: [planOf('P-1', T1)] });
    write(b.root, DEMO_SPEC, demoSpec([T2]));
    commitAll(b.root, 'retire P-1');
    const r = await cmd(b.root, ['restore', 'P-1', '--reason', reason]);
    assert.equal(r.code, exitOf(row['esperado']), textOf(r));
    if (r.code === 0) {
      assert.deepEqual((readEv(b.root).kept ?? []).map((k) => [k.id, k.reason]), [['P-1', reason]]);
    } else {
      assert.ok(textOf(r).includes(frags(row['esperado'])[0]), textOf(r));
      assert.deepEqual(readEv(b.root).kept ?? [], [], 'nothing kept');
    }
  });
}

// ------------------------------------------------------------------ AC-20
const apoio = (n) => `export const apoio = ${n};\n`;
// AC-20.j: the shared support file both subjects' tests import. A `harness` line takes a support
// file (AC-6.n `harness não é arquivo de apoio`, AC-5.e `demo.harness.ts`) and a retire diff on a
// source file is `fora da faixa`, so the row's `apoio.ts` lives where a harness does (`test-utils/`,
// as HARNESS).
const APOIO = 'server/src/demo/test-utils/apoio.ts';
const APOIO_IMPORT = "{ apoio } from './test-utils/apoio'";

async function problems20(ex) {
  const subject = SUBJECTS.demo.name;
  const verdict = (root, id = 'P-1', name = subject) =>
    editEv(root, (ev) => {
      ev.verdicts[id] = { verdict: 'sem testemunha', subject: name };
    });
  let b;
  // P-1 kept while still in the tree with its base block: `retire-restore-completo` AC-4 does not
  // accuse it, so rows d and f show only their own message.
  const keepP1 = (root) =>
    editEv(root, (ev) => {
      ev.kept = [{ id: 'P-1', key: `${DEMO_SPEC} › DemoService ${T1}`, reason: 'plano velho' }];
    });
  if (ex === 'd') {
    b = build({ plan: [planOf('P-1', T1)] });
    keepP1(b.root);
    editEv(b.root, (ev) => {
      ev.batches = { 'L-1': { tree: 'x', restored: [] } };
    });
  } else if (ex === 'f') {
    b = build({ plan: [planOf('P-1', T1)] });
    keepP1(b.root);
    write(b.root, 'docs/knowledge/nota.md', '# nota\n');
    commitAll(b.root, 'docs only');
  } else if (ex === 'c') {
    // P-2 stays out (deleted, proved, `sem testemunha`), so the changed spec has a candidate out and
    // `retire-restore-completo` AC-6 does not apply; P-1 is the row's kept-but-deleted line.
    const T3 = 'soma quatro valores';
    b = build({ plan: [planOf('P-1', T1), planOf('P-2', T2)], files: { [DEMO_SPEC]: demoSpec([T1, T2, T3]) } });
    write(b.root, DEMO_SPEC, demoSpec([T3]));
    commitAll(b.root, 'retire P-1 and P-2');
    const p = await prove(b.root, subject);
    assert.equal(p.r.code, 0, textOf(p.r));
    verdict(b.root, 'P-2');
    keepP1(b.root);
  } else if (ex === 'j') {
    const defs = {
      demo: { name: subject, tests: [DEMO_SPEC], source: [DEMO_SRC] },
      extra: { name: 'server/src/demo/extra', tests: ['server/src/demo/extra.service.spec.ts'], source: [] },
    };
    const files = {
      [APOIO]: apoio(1),
      [DEMO_SPEC]: demoSpec([T1, T2], { imports: [APOIO_IMPORT] }),
      'server/src/demo/extra.service.spec.ts': specText('ExtraDemo', ['faz um'], { imports: [APOIO_IMPORT] }),
    };
    b = build({
      plan: [planOf('P-1', T1), planLine({ id: 'P-2', action: 'harness', harness: APOIO, file: 'server/src/demo/extra.service.spec.ts' })],
      keys: ['demo', 'extra'],
      defs,
      files,
    });
    write(b.root, DEMO_SPEC, demoSpec([T2], { imports: [APOIO_IMPORT] }));
    commitAll(b.root, 'retire P-1');
    const p1 = await prove(b.root, subject);
    assert.equal(p1.r.code, 0, textOf(p1.r));
    verdict(b.root);
    write(b.root, APOIO, apoio(2));
    commitAll(b.root, 'harness line of extra');
    const p2 = await prove(b.root, defs.extra.name);
    assert.equal(p2.r.code, 0, textOf(p2.r));
    verdict(b.root, 'P-2', defs.extra.name);
  } else {
    let plan = [planOf('P-1', T1)];
    let files = {};
    if (ex === 'h') {
      plan = [planLine({ id: 'P-1', action: 'harness', harness: HARNESS, file: DEMO_SPEC })];
    }
    if (ex === 'i') files = { [DEMO_SPEC]: demoSpec([T1, T2], { bodies: { [T1]: '{ expect(soma(1, 2)).toBe(3); }' } }) };
    b = build({ plan, files });
    if (ex === 'h') {
      write(b.root, HARNESS, 'export const h = 1;\n');
      write(b.root, DEMO_SPEC, demoSpec([T1, T2], { imports: ["{ h } from './test-utils/demo-harness'"] }));
    } else if (ex === 'i') write(b.root, DEMO_SPEC, demoSpec([T1, T2], { bodies: { [T1]: '{}' } }));
    else applyP1(b.root);
    commitAll(b.root, 'applied');
    const p = await prove(b.root, subject);
    assert.equal(p.r.code, 0, textOf(p.r));
    if (['a', 'b', 'g'].includes(ex)) verdict(b.root);
    if (ex === 'b') {
      write(b.root, DEMO_SPEC, editedSpec([T2]));
      commitAll(b.root, 'spec edited after the proof');
    }
    if (ex === 'g') {
      const routed = wf(b.root, ['cascade', 'witness', 'P-1', 'none']);
      assert.equal(routed.status, 0, routed.stderr);
    }
  }
  assert.equal(typeof retire.retireProblems, 'function');
  return retire.retireProblems(b.root, stateOf(b.root), retire.retireDeps);
}

for (const row of specRows('retire-lane-llm-speedup', 'AC-20')) {
  test(`retire-lane-llm-speedup AC-20.${row.ex}: ${row['situação']}`, async () => {
    const cell = row['esperado: `retireProblems`'];
    const got = await problems20(row.ex);
    assert.deepEqual(got, isEmptyList(cell) ? [] : frags(cell));
  });
}

// ------------------------------------------------------------------ refutation round: one listing of a subject
// A subject is the one `subjects` lists for the item's target (AC-1): `plan` records its fingerprint,
// `stage tests` compares it, `prove` runs its tests. A sibling test of the same subject name outside a
// narrow target is no file of it.
import { retireDoc } from './retire-lane-kit.mjs';
import * as PK from './retire-llm-prove-kit.mjs';

const NARROW_SIBLING = 'server/src/demo/demo.extra.spec.ts';
function narrowItem() {
  const root = retireRepo({ [NARROW_SIBLING]: "describe('DemoExtra', () => { it('faz', () => {}); });\n" });
  temps.push(root);
  const s = startRetire(root, DEMO_SPEC);
  assert.equal(s.status, 0, s.stderr);
  write(root, retireDocPath(), retireDoc({ target: DEMO_SPEC, plan: [planLine()], scope: true, batches: [] }));
  readAllSubjects(root);
  approvePlan(root);
  return root;
}

test('retire-lane-llm-speedup AC-14 a target narrower than its subject: nothing changed after plan, so stage tests marks no line plano velho', () => {
  const root = narrowItem();
  const r = wf(root, ['stage', 'tests']);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(readEv(root).kept, [], `kept: ${JSON.stringify(readEv(root).kept)} stderr: ${r.stderr}`);
  assert.doesNotMatch(r.stderr, /plano velho/);
});

test('retire-lane-llm-speedup AC-15 a target narrower than its subject: prove runs the coverage of the listed test files only', async () => {
  const root = narrowItem();
  const moved = wf(root, ['stage', 'tests']);
  assert.equal(moved.status, 0, moved.stderr);
  write(root, DEMO_SPEC, "describe('DemoService', () => {\n  it('soma três valores', () => {});\n});\n");
  commitAll(root, 'retire P-1');
  const p = await prove(root, 'server/src/demo/demo');
  assert.equal(p.r.code, 0, textOf(p.r));
  const ran = p.calls.runCoverage.flatMap((a) => a[2]);
  assert.ok(ran.some((t) => t.startsWith('src/demo/demo.service.')), `coverage ran: ${JSON.stringify(ran)}`);
  assert.ok(!ran.some((t) => t.includes('demo.extra.')), `a test outside the target is no file of the subject: ${JSON.stringify(ran)}`);
});

test('retire-lane-llm-speedup AC-17 a support file outside src/ that a kept test imports directly changes after the proof: prove proves again', async () => {
  const x = PK.buildWorld({ kind: 'demo', tests: [{ k: 'a', title: 'soma dois valores', lines: [3] }, { k: 'b', title: 'soma três valores', lines: [3], body: 'require("../../test/apoio");' }], plan: [{ id: 'P-1', key: 'a', action: 'apagar', risk: false }], removed: ['a'] });
  write(x.root, 'server/test/apoio.ts', 'export const a = 1;\n');
  try {
    const first = await PK.runProve(x);
    assert.equal(first.res.code, 0, first.res.stderr);
    assert.equal(first.json.route, 'cobertura', first.res.stdout);
    const again = await PK.runProve(x);
    assert.equal(again.json?.skipped, 'já provado', `the same tree is proved once: ${again.res.stdout}`);
    write(x.root, 'server/test/apoio.ts', 'export const a = 2; // changed by another subject harness line\n');
    const second = await PK.runProve(x);
    assert.equal(second.res.code, 0, second.res.stderr);
    assert.notEqual(second.json?.skipped, 'já provado', `second prove: ${second.res.stdout}`);
    assert.equal(second.json?.route, 'cobertura', second.res.stdout);
  } finally {
    PK.cleanup(x);
  }
});

// The witness of AC-18 over the prove kit's world, with `runTests` answering `answers` in call order.
async function witnessWith(answers) {
  const x = PK.buildWorld({ kind: 'demo', tests: [{ k: 'a', title: 'soma dois valores', lines: [3] }, { k: 'b', title: 'soma três valores', lines: [3] }], plan: [{ id: 'P-1', key: 'a', action: 'apagar', risk: false }], removed: ['a'] });
  const patch = join(x.aux, 'w.patch');
  writeFileSync(patch, ['diff --git a/server/src/demo/demo.service.ts b/server/src/demo/demo.service.ts', '--- a/server/src/demo/demo.service.ts', '+++ b/server/src/demo/demo.service.ts', '@@ -1,3 +1,3 @@', '-export const v1 = 1;', '+export const v1 = 0;', ' export const v2 = 2;', ' export const v3 = 3;', ''].join('\n'));
  const source = read(x.root, 'server/src/demo/demo.service.ts');
  const realRun = retire.retireDeps.runTests;
  const calls = [];
  retire.retireDeps.runTests = async (r, e, o) => {
    calls.push(o);
    return answers[calls.length - 1];
  };
  try {
    const out = await PK.runProve(x, { argv: ['witness', 'P-1', patch] });
    return { out, calls, evidence: PK.evidenceOf(x.root), source, after: read(x.root, 'server/src/demo/demo.service.ts'), spec: read(x.root, x.mainSpec) };
  } finally {
    retire.retireDeps.runTests = realRun;
    PK.cleanup(x);
  }
}
const assertRunnerFailed = (w, runs) => {
  assert.equal(w.calls.length, runs, `runTests calls: ${w.calls.length} ${w.out.res.stderr}`);
  assert.equal(w.out.res.code, 0, w.out.res.stderr);
  assert.deepEqual(w.out.json, { verdict: null, restored: 'testemunha falhou' }, `witness printed: ${w.out.res.stdout}`);
  assert.equal(w.evidence?.verdicts?.['P-1'], undefined, 'no verdict recorded');
  assert.ok((w.evidence?.kept ?? []).some((k) => k.id === 'P-1' && k.reason === 'testemunha falhou'), `kept: ${JSON.stringify(w.evidence?.kept)}`);
  assert.match(w.spec, /soma dois valores/, 'the candidate is back in the tree');
  assert.equal(w.after, w.source, 'the source is byte for byte the same');
};

test('retire-lane-llm-speedup AC-18 the rest run of the witness crashes (exit 1, no failure count): testemunha falhou, no verdict', async () => {
  assertRunnerFailed(await witnessWith([{ status: 1, failed: 1, timedOut: false }, { status: 1, failed: null, timedOut: false }]), 2);
});

test('retire-lane-llm-speedup AC-18 a run that exits non-zero with no failing test counted is a runner failure, in either run', async () => {
  assertRunnerFailed(await witnessWith([{ status: 1, failed: 0, timedOut: false }]), 1);
  assertRunnerFailed(await witnessWith([{ status: 1, failed: 1, timedOut: false }, { status: 1, failed: 0, timedOut: false }]), 2);
});

// ------------------------------------------------------------------ a target narrower than its subject: check and witness
// `retireProblems` (after `stage tests` and `prove`) and the witness's rest run read the subject's files
// as the item's target lists them, never the whole directory.
const narrowResult = (fail) => ({ ok: !fail, status: fail ? 1 : 0, code: fail ? 1 : 0, exitCode: fail ? 1 : 0, failed: fail ? 1 : 0, timedOut: false, stdout: '', stderr: '' });
const NARROW_GIT_HEAD = ['diff', '--' + 'gi' + 't'].join(' ');

function narrowStagedItem() {
  const root = narrowItem();
  const moved = wf(root, ['stage', 'tests']);
  assert.equal(moved.status, 0, moved.stderr);
  write(root, DEMO_SPEC, "describe('DemoService', () => {\n  it('soma três valores', () => {});\n});\n");
  commitAll(root, 'retire P-1');
  return root;
}

test('retire-lane-llm-speedup AC-15 a target narrower than its subject: check after prove owes no proof of the whole directory', async () => {
  const root = narrowStagedItem();
  const deps = {
    ...retire.retireDeps,
    runCoverage: async () => Object.assign({}, { [DEMO_SRC]: [1] }),
    runMutation: async () => narrowResult(false),
    runTests: async () => narrowResult(false),
  };
  const r = await retire.retireCommand(root, ['prove', 'server/src/demo/demo'], deps);
  assert.equal(r.code, 0, `${r.stdout}${r.stderr}`);
  const got = retire.retireProblems(root, stateOf(root), retire.retireDeps);
  assert.ok(!got.some((x) => /sem prova/.test(x)), JSON.stringify(got));
});

test('retire-lane-llm-speedup AC-15 a target narrower than its subject: the witness rest run covers the listed test files only', async () => {
  const root = narrowStagedItem();
  write(root, 'witness.patch', [`${NARROW_GIT_HEAD} a/${DEMO_SRC} b/${DEMO_SRC}`, '--- a/' + DEMO_SRC, '+++ b/' + DEMO_SRC, '@@ -1,1 +1,1 @@', '-export const soma = (a: number, b: number) => a + b;', '+export const soma = (a: number, b: number) => a - b;', ''].join('\n'));
  const calls = [];
  const deps = {
    ...retire.retireDeps,
    runTests: async (...a) => {
      calls.push(a);
      return narrowResult(calls.length === 1);
    },
  };
  const r = await retire.retireCommand(root, ['witness', 'P-1', join(root, 'witness.patch')], deps);
  assert.equal(r.code, 0, `${r.stdout}${r.stderr}`);
  assert.equal(calls.length, 2, `runTests calls: ${calls.length} ${r.stdout}${r.stderr}`);
  const rest = calls[1][2].tests;
  assert.ok(rest.some((t) => t.startsWith('src/demo/demo.service.')), JSON.stringify(rest));
  assert.ok(!rest.some((t) => t.includes('demo.extra.') || t.includes('demo.db-spec')), `a test outside the target is no file of the subject: ${JSON.stringify(rest)}`);
});

// ------------------------------------------------------------------ retire-restore-completo AC-8
// The witness runs the base copy filtered by the title, and — when that passes — the whole base copy.
// `runTests` answers are scripted per row (call order = run order); `failedTitles` are fullNames.
const RETIRED_FULL = 'DemoService soma dois valores';
const OTHER_FULL = 'DemoService outro caso alheio';
const answer8 = ({ status = 0, failed = 0, timedOut = false, failedTitles = [] } = {}) => ({ ok: status === 0 && !timedOut, status: timedOut ? null : status, code: timedOut ? null : status, exitCode: timedOut ? null : status, failed, timedOut, failedTitles, stdout: '', stderr: '' });
const failing8 = (titles) => answer8({ status: 1, failed: titles.length, failedTitles: titles });
const passing8 = () => answer8();
const ANSWERS_8 = {
  a: () => [failing8([RETIRED_FULL]), passing8()],
  b: () => [passing8(), failing8([RETIRED_FULL, OTHER_FULL]), passing8()],
  c: () => [passing8(), passing8()],
  d: () => [passing8(), failing8([OTHER_FULL])],
  e: () => [passing8(), answer8({ status: 1, failed: 1, timedOut: true, failedTitles: null })],
  f: () => [passing8(), answer8({ status: 1, failed: 1, failedTitles: null })],
  g: () => [passing8(), answer8({ status: 1, failed: 0, failedTitles: [] })],
};

for (const row of specRows('retire-restore-completo', 'AC-8')) {
  test(`retire-restore-completo AC-8.${row.ex}: filtrada ${row['corrida filtrada']} · inteira ${row['corrida inteira']}`, async () => {
    const w = await witnessWith(ANSWERS_8[row.ex]());
    const runs = String(row['esperado: corridas']).split(',').map((s) => s.trim());
    assert.equal(w.calls.length, runs.length, `runTests calls (${runs.join(', ')}): ${w.calls.length} ${w.out.res.stderr}`);
    assert.ok(w.calls[0]?.pattern !== undefined && w.calls[0]?.pattern !== null, 'the first run is the title-filtered one');
    for (const i of runs.keys()) if (i >= 1) assert.ok(w.calls[i]?.pattern === undefined || w.calls[i]?.pattern === null, `run ${i + 1} (${runs[i]}) has no name filter`);
    if (runs[1] === 'inteira') assert.equal(w.calls[1]?.timeoutMs, w.calls[0]?.timeoutMs, 'the whole run has the same time limit');
    const want = String(row['esperado: veredito']);
    if (/^nenhum/.test(want)) {
      assertRunnerFailed(w, runs.length);
    } else {
      assert.equal(w.out.res.code, 0, w.out.res.stderr);
      assert.equal(w.evidence?.verdicts?.['P-1']?.verdict, frags(want)[0], `verdict: ${JSON.stringify(w.evidence?.verdicts)} ${w.out.res.stdout}`);
      const keptP1 = (w.evidence?.kept ?? []).filter((k) => k.id === 'P-1');
      // a witness verdict keeps the candidate (restored by its witness, as today); `não reproduziu` keeps it out
      if (frags(want)[0] === 'testemunha') assert.deepEqual(keptP1.map((k) => k.reason), ['testemunha'], `kept: ${JSON.stringify(keptP1)}`);
      else assert.deepEqual(keptP1, [], 'the candidate is not kept');
    }
    const printed = `${w.out.res.stdout}${w.out.res.stderr}${JSON.stringify(w.evidence ?? {})}`;
    assert.ok(!printed.includes(OTHER_FULL) && !printed.includes('failedTitles'), 'failedTitles stays in memory: not on stdout, not in the evidence');
  });
}

test(`retire-restore-completo AC-8 runTests carries failedTitles: the fullName of every failed test, null when the report is unreadable`, async () => {
  const x = PK.buildWorld({ kind: 'demo', tests: [{ k: 'a', title: 'soma dois valores', lines: [3] }], plan: [{ id: 'P-1', key: 'a', action: 'apagar', risk: false }], removed: ['a'] });
  try {
    const runTests = retire.runTests ?? retire.retireDeps.runTests;
    assert.equal(typeof runTests, 'function', 'retire.mjs exposes runTests (export or retireDeps)');
    const report = JSON.stringify({ numFailedTests: 2, testResults: [{ name: 'a', assertionResults: [{ fullName: RETIRED_FULL, status: 'failed' }, { fullName: 'DemoService passa', status: 'passed' }, { fullName: 'DemoService pulado', status: 'pending' }, { fullName: OTHER_FULL, status: 'failed' }] }] });
    const fakeJest = (body) => ["const fs = require('node:fs');", 'const a = process.argv.slice(2);', "const i = a.findIndex((s) => s === '--outputFile' || s.startsWith('--outputFile='));", "const out = i < 0 ? null : a[i].includes('=') ? a[i].split('=')[1] : a[i + 1];", body, ''].join('\n');
    // the first two arguments are taken from a real witness call (the Interface gives no signature)
    let seen = null;
    const realRun = retire.retireDeps.runTests;
    retire.retireDeps.runTests = async (...args) => {
      seen ??= args;
      return passing8();
    };
    try {
      const patch = join(x.aux, 'w.patch');
      writeFileSync(patch, ['diff --git a/server/src/demo/demo.service.ts b/server/src/demo/demo.service.ts', '--- a/server/src/demo/demo.service.ts', '+++ b/server/src/demo/demo.service.ts', '@@ -1,3 +1,3 @@', '-export const v1 = 1;', '+export const v1 = 0;', ' export const v2 = 2;', ' export const v3 = 3;', ''].join('\n'));
      await PK.runProve(x, { argv: ['witness', 'P-1', patch] });
    } finally {
      retire.retireDeps.runTests = realRun;
    }
    assert.ok(seen, 'a witness run calls runTests');
    // The slot the witness held is released once its run ends: the direct call gets a slot of its own
    // that spawns the runner in place (no queue).
    const ownSlot = {
      reentrant: true,
      run: async (cmd, args, opts = {}) => {
        const r = spawnSync(cmd, args, { cwd: opts.cwd, timeout: opts.timeout, encoding: 'utf8' });
        return { status: r.status, signal: r.signal, stdout: r.stdout ?? '', stderr: r.stderr ?? '', timedOut: r.error?.code === 'ETIMEDOUT' };
      },
    };
    const run = async () => {
      try {
        return await runTests.call(retire.retireDeps, ...seen.map((a, i) => (i === 2 ? { ...a, tests: [x.mainSpec], timeoutMs: 60000 } : i === 3 ? ownSlot : a)));
      } catch (e) {
        return { threw: String(e?.stack ?? e).split("\n").slice(0, 4).join(" | ") };
      }
    };
    write(x.root, 'server/node_modules/jest/bin/jest.js', fakeJest(`if (out) fs.writeFileSync(out, ${JSON.stringify(report)}); process.exit(1);`));
    const got = await run();
    assert.ok(!got.threw, got.threw);
    assert.deepEqual(got.failedTitles, [RETIRED_FULL, OTHER_FULL]);
    write(x.root, 'server/node_modules/jest/bin/jest.js', fakeJest('process.exit(1);'));
    const none = await run();
    assert.ok(!none.threw, none.threw);
    assert.equal(none.failedTitles, null, 'no report: null');
  } finally {
    PK.cleanup(x);
  }
});

test('retire-restore-completo AC-8 the whole run runs the .retire-base. copy, not the live subject files', async () => {
  const RETIRED_FULL_R3 = 'DemoService soma dois valores';
  const result = ({ status = 0, failed = 0, failedTitles = [] } = {}) => ({ ok: status === 0, status, code: status, exitCode: status, failed, timedOut: false, failedTitles, stdout: '', stderr: '' });
  const x = PK.buildWorld({ kind: 'demo', tests: [{ k: 'a', title: 'soma dois valores', lines: [3] }, { k: 'b', title: 'soma três valores', lines: [3] }], plan: [{ id: 'P-1', key: 'a', action: 'apagar', risk: false }], removed: ['a'] });
  const patch = join(x.aux, 'w.patch');
  writeFileSync(patch, ['diff --git a/server/src/demo/demo.service.ts b/server/src/demo/demo.service.ts', '--- a/server/src/demo/demo.service.ts', '+++ b/server/src/demo/demo.service.ts', '@@ -1,3 +1,3 @@', '-export const v1 = 1;', '+export const v1 = 0;', ' export const v2 = 2;', ' export const v3 = 3;', ''].join('\n'));
  const realRun = retire.retireDeps.runTests;
  const calls = [];
  retire.retireDeps.runTests = async (r, e, o) => {
    const texts = o.tests.map((t) => (existsSync(join(r, e.dir, t)) ? readFileSync(join(r, e.dir, t), 'utf8') : null));
    calls.push({ tests: [...o.tests], pattern: o.pattern, timeoutMs: o.timeoutMs });
    if (o.pattern !== undefined && o.pattern !== null) return result();
    if (calls.length === 2 && texts.some((s) => s !== null && s.includes("'soma dois valores'"))) return result({ status: 1, failed: 1, failedTitles: [RETIRED_FULL_R3] });
    return result();
  };
  try {
    const out = await PK.runProve(x, { argv: ['witness', 'P-1', patch] });
    const ev = PK.evidenceOf(x.root);
    assert.equal(out.res.code, 0, out.res.stderr);
    assert.ok(calls.length >= 2, `runTests calls: ${JSON.stringify(calls)}`);
    assert.ok(calls[0].tests.length === 1 && calls[0].tests[0].includes('.retire-base.'), `the filtered run is on the base copy: ${JSON.stringify(calls[0].tests)}`);
    assert.deepEqual(calls[1].tests, calls[0].tests, 'the whole run runs the same base copy as the filtered run');
    assert.equal(calls[1].pattern ?? null, null, 'the whole run has no name filter');
    assert.equal(calls.length, 3, `filtrada, inteira, resto: ${JSON.stringify(calls)}`);
    assert.equal(ev?.verdicts?.['P-1']?.verdict, 'testemunha', `verdict: ${JSON.stringify(ev?.verdicts)} ${out.res.stdout}`);
  } finally {
    retire.retireDeps.runTests = realRun;
    PK.cleanup(x);
  }
});
