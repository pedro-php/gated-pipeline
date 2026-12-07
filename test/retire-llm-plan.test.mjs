// Fix retire-lane-llm-speedup — `retire.mjs plan <subject> <file>`: AC-5 (the lines of the picker's
// file become `P-n` lines), AC-6 (a bad line is refused, the others stay), AC-7 (a cover that is a
// candidate drops both lines), AC-8 (the whole file is refused, exit 1, nothing written) and R-3
// (the order of the candidate lines changes nothing).
// Every AC with an example table is a runner over the approved rows (spec-rows/retire-lane-llm-speedup.json).
// Setup the prose cannot give is keyed by the row's `ex`; every expected value is read from the row's cells.
// The command is spawned in a throwaway repo (the real hook modules are copied there by makeRepo).
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/retire-llm-plan.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as retire from './retire.mjs';
import { write } from './test-kit.mjs';
import { retireDocPath, retireRepo, startRetire } from './retire-lane-kit.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
const SLUG = 'retire-lane-llm-speedup';

const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});
const tempDir = () => {
  const d = mkdtempSync(join(tmpdir(), 'retire-llm-plan-'));
  temps.push(d);
  return d;
};

// ------------------------------------------------------------------ fixture tree

const SUBJECT = 'server/src/demo/demo';
const DEMO = 'server/src/demo/demo.service.spec.ts';
const EXTRA = 'server/src/demo/demo.extra.spec.ts';
const TEXT = 'server/src/demo/demo.text.spec.ts';
const DBSPEC = 'server/src/demo/demo.db-spec.ts';
const OTHER = 'server/src/other/other.spec.ts';
const BILLING = 'server/src/billing/billing.service.spec.ts';
const HARNESS = 'server/src/demo/demo.harness.ts';
const BILLING_HARNESS = 'server/src/billing/billing.harness.ts';
const OTHER_SUBJECT = 'server/src/demo/other';
const FEATURE_TARGET = 'server/src/demo/**';

const enc = (s) => retire.encodeCodeSpan(s);
const K = (file, title) => `${enc(file)} › ${enc(title)}`;
const T = (name) => `DemoService ${name}`;
const TWO = T('adds two values');
const THREE = T('adds three values');
const ONE = T('adds one value');
const ZERO = T('adds zero');

function demoSpec({ dupZero = false } = {}) {
  const its = ['adds two values', 'adds three values', 'adds one value', 'adds zero', ...(dupZero ? ['adds zero'] : []), 'adds › case · zero', 'refuses another tenant'].map(
    (n) => `  it('${n}', () => {});\n`,
  );
  return `import { sum } from './demo.service';\ndescribe('DemoService', () => {\n${its.join('')}  it("reads \`x\`", () => {});\n});\n`;
}
const specOf = (name, ...its) => `import { x } from './${name}';\ndescribe('${name}', () => {\n${its.map((n) => `  it('${n}', () => {});\n`).join('')}});\n`;

function treeFiles({ dupZero = false } = {}) {
  return {
    [DEMO]: demoSpec({ dupZero }),
    [EXTRA]: `import { sum } from './demo.service';\ndescribe('DemoExtra', () => {\n  it('a', () => {});\n  it('b', () => {});\n  it('c', () => {});\n});\n`,
    [TEXT]: "import { readFileSync } from 'node:fs';\nconst text = readFileSync('src/demo/demo.service.ts', 'utf8');\ndescribe('DemoText', () => {\n  it('reads', () => {});\n});\n",
    [HARNESS]: 'export const setup = () => 1;\n',
    'server/src/demo/other.service.spec.ts': "describe('Other', () => {\n  it('works', () => {});\n  it('works more', () => {});\n  it('works fully', () => {});\n});\n",
    [OTHER]: "describe('Other', () => {\n  it('works', () => {});\n  it('works more', () => {});\n});\n",
    'server/src/other/other.ts': 'export const o = 1;\n',
    [BILLING]: "import { billing } from './billing.service';\ndescribe('BillingService', () => {\n  it('adds', () => {});\n  it('adds two', () => {});\n});\n",
    'server/src/billing/billing.service.ts': 'export const billing = 1;\n',
    [BILLING_HARNESS]: 'export const billingSetup = () => 1;\n',
  };
}

// ------------------------------------------------------------------ the command

function childEnv(extra = {}) {
  const env = { ...process.env, CLAUDE_CODE_SESSION_ID: 's-1', CLAUDE_CODE_CHILD_SESSION: '', ...extra };
  delete env.NODE_TEST_CONTEXT;
  return env;
}
const parseJson = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};
const retireBin = (root) => join(root, '.claude', 'hooks', 'retire.mjs');

function runRetire(root, args) {
  const r = spawnSync(process.execPath, [retireBin(root), ...args], { cwd: root, encoding: 'utf8', timeout: 90000, env: childEnv() });
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '', text: `${r.stdout}\n${r.stderr}`, json: parseJson(r.stdout ?? '') };
}
function runRetireAsync(root, args) {
  return new Promise((resolve) => {
    const c = spawn(process.execPath, [retireBin(root), ...args], { cwd: root, env: childEnv() });
    let stdout = '';
    let stderr = '';
    c.stdout.on('data', (d) => (stdout += d));
    c.stderr.on('data', (d) => (stderr += d));
    c.on('close', (status) => resolve({ status, stdout, stderr, text: `${stdout}\n${stderr}`, json: parseJson(stdout) }));
  });
}
const plan = (root, subject, file) => runRetire(root, ['plan', subject, file]);

// ------------------------------------------------------------------ the item

const EVIDENCE_REL = '.claude/state/retire-evidence.json';
const readDoc = (root) => readFileSync(join(root, retireDocPath()), 'utf8');
const readEvidence = (root) => (existsSync(join(root, EVIDENCE_REL)) ? readFileSync(join(root, EVIDENCE_REL), 'utf8') : null);
const snapshot = (root) => ({ doc: readDoc(root), evidence: readEvidence(root) });

const FRONT = '---\ntype: Retire\ntitle: "Demo cleanup"\ndescription: "fixture"\ntimestamp: 2026-11-23T14:14:30Z\n---\n';
function docText({ pre = [], oldFlow = false } = {}) {
  return [
    FRONT + '# Retire: Demo cleanup',
    '',
    ...(oldFlow ? ['## Retirement scope', '', 'Target: `server/src/demo/**`', '', '- **L-1** — server · 5 min · `server/src/demo/demo`', ''] : []),
    '## Specifications',
    '',
    ...(pre.length ? [...pre, ''] : []),
    '## Published plan',
    '',
  ].join('\n');
}

function setStage(root, stage) {
  const file = join(root, '.claude', 'state', 'current.json');
  const state = JSON.parse(readFileSync(file, 'utf8'));
  writeFileSync(file, JSON.stringify({ ...state, stage }, null, 2) + '\n');
}

// Start a retire on a throwaway repo, read the current fingerprints of its subjects with
// `subjects` (before the doc is changed, as `subjects` refuses an old-flow doc), then write the doc.
function itemRepo({ target = FEATURE_TARGET, dupZero = false, pre = [], oldFlow = false, stage = 'specs', files = {}, docs = {} } = {}) {
  const root = retireRepo({ ...treeFiles({ dupZero }), ...files });
  temps.push(root);
  const started = startRetire(root, target);
  assert.equal(started.status, 0, `wf start: ${started.stderr}`);
  const listed = runRetire(root, ['subjects']);
  assert.equal(listed.status, 0, `retire.mjs subjects: ${listed.text}`);
  const subjects = listed.json?.subjects;
  assert.ok(Array.isArray(subjects), `subjects prints { subjects: [...] }: ${listed.stdout}`);
  const fp = Object.fromEntries(subjects.map((s) => [s.subject, s.fingerprint]));
  for (const [rel, text] of Object.entries(docs)) write(root, rel, text);
  write(root, retireDocPath(), docText({ pre, oldFlow }));
  if (stage !== 'specs') setStage(root, stage);
  return { root, fp };
}

const pickerFile = (lines, { bom = false, eol = '\n' } = {}) => {
  const dir = tempDir();
  const file = join(dir, 'picker.txt');
  writeFileSync(file, (bom ? '﻿' : '') + lines.join(eol) + eol);
  return file;
};
const withPrint = (fp, ...lines) => [`fingerprint: ${fp}`, ...lines];

// ------------------------------------------------------------------ cell readers

const frags = (cell) => [...String(cell).matchAll(/`([^`]+)`/g)].map((m) => m[1]);
const unspan = (cell) => String(cell).trim().replace(/^`/, '').replace(/`$/, '').replaceAll('\\`', '`');
const rowOf = (ac, ex) => specRows(SLUG, ac).find((r) => r.ex === ex);

// "`fingerprint: <current>` + `<line>`" → the picker's line.
const pickerLineOf = (cell) => unspan(String(cell).match(/ \+ (`.*`)$/s)[1]);

// "`added` = [`P-1`] · …" / "`added` with 2 ids" / "2 ids" / "1 id" / "none" → { ids } | { count }.
function wantAdded(cell) {
  const text = String(cell).split(' · ').find((p) => /added|ids?$|none/.test(p)) ?? String(cell);
  const count = text.match(/(\d+) ids?/);
  if (count) return { count: Number(count[1]) };
  return { ids: text.match(/P-\d+/g) ?? [] };
}
// "[{ `line`: 3, `reason`: `x` }]" / "[{ 3, `x` }, { 4, `y` }]" / "[]" → [{ line, reason }].
function wantRefused(cell) {
  const text = String(cell).replace(/^.*`refused` = /, '');
  return [...text.matchAll(/\{\s*(?:`line`:\s*)?(\d+),\s*(?:`reason`:\s*)?`([^`]+)`\s*\}/g)].map((m) => ({ line: Number(m[1]), reason: m[2] }));
}
const byLine = (a, b) => a.line - b.line || a.reason.localeCompare(b.reason);
const idsOfDoc = (doc) => [...doc.matchAll(/^- \*\*(P-\d+)\*\* — /gm)].map((m) => m[1]);
const docLineOf = (doc, id) => doc.split('\n').find((l) => l.startsWith(`- **${id}** — `));

function assertAdded(got, want, label) {
  assert.ok(got && Array.isArray(got.added), `${label}: plan prints { subject, added, refused }`);
  if (want.count !== undefined) assert.equal(got.added.length, want.count, `${label}: added ${JSON.stringify(got.added)}`);
  else assert.deepEqual(got.added, want.ids, label);
}

// ------------------------------------------------------------------ AC-5

const A_DOC = unspan(rowOf('AC-5', 'a')['expected: doc']);

for (const row of specRows('retire-lane-llm-speedup', 'AC-5')) {
  test(`${SLUG} AC-5.${row.ex}: ${row['doc before']}`, async () => {
    const wantOut = row['expected: output'];
    const aLine = pickerLineOf(rowOf('AC-5', 'a')['picker file']);
    let subject = SUBJECT;
    let opts = {};
    let lines;
    let eol = '\n';
    let bom = false;
    const oldLine = (id, g = null, file = OTHER, title = 'Other works') =>
      g ? `- **${id}** — combine G-${g} · ${K(file, title)} · same branch, other data · covered by G-${g} · found · risk: no` : `- **${id}** — delete · ${K(file, title)} · duplicate · covered by ${K(OTHER, 'Other works more')} · found · risk: no`;
    switch (row.ex) {
      case 'b':
        opts = { pre: [oldLine('P-1'), oldLine('P-2', null, OTHER, 'Other works more')] };
        break;
      case 'c':
        opts = { docs: { 'docs/features/x.md': `# Doc\n\n## Retirement candidates\n\n- ${K(DEMO, TWO)} — duplicate\n\n## Another section\n\ntext\n` } };
        break;
      case 'd':
        opts = { pre: [oldLine('P-1', 1, OTHER, 'Other works'), oldLine('P-2', 1, OTHER, 'Other works more')] };
        break;
      case 'f':
        subject = 'server/src/billing/billing';
        opts = { target: 'server/src/**' };
        break;
      case 'j':
        bom = true;
        eol = '\r\n';
        break;
      default:
    }
    if (row.ex === 'h') {
      const { root, fp } = itemRepo({ pre: [] });
      const lineSets = {
        [SUBJECT]: [deleteLine(DEMO, TWO, 'duplicate', K(DEMO, THREE)), deleteLine(DEMO, ONE, 'subsumed', K(DEMO, THREE))],
        [OTHER_SUBJECT]: [
          deleteLine('server/src/demo/other.service.spec.ts', 'Other works', 'duplicate', K('server/src/demo/other.service.spec.ts', 'Other works fully')),
          deleteLine('server/src/demo/other.service.spec.ts', 'Other works more', 'duplicate', K('server/src/demo/other.service.spec.ts', 'Other works fully')),
        ],
      };
      const runs = await Promise.all(
        Object.entries(lineSets).map(([s, ls]) => runRetireAsync(root, ['plan', s, pickerFile(withPrint(fp[s], ...ls))])),
      );
      for (const r of runs) {
        assert.equal(r.status, 0, r.text);
        assert.equal(r.json?.added?.length, 2, `each output with 2 ids: ${r.stdout}`);
      }
      assert.deepEqual(idsOfDoc(readDoc(root)).sort(), ['P-1', 'P-2', 'P-3', 'P-4']);
      return;
    }
    const { root, fp } = itemRepo({ target: FEATURE_TARGET, ...opts });
    switch (row.ex) {
      case 'e':
        lines = [unspan(row['picker file'])];
        break;
      case 'f':
        lines = [deleteLine(BILLING, 'BillingService adds', 'duplicate', K(BILLING, 'BillingService adds two'))];
        break;
      case 'g':
        lines = [];
        break;
      case 'i': {
        const title = String(row['picker file']).match(/`` (.+?) ``/)[1];
        lines = [deleteLine(DEMO, title, 'duplicate', K(DEMO, THREE))];
        break;
      }
      case 'k':
        lines = [aLine.replace(' · duplicate · ', ' · similar · ')];
        break;
      case 'l': {
        const title = frags(row['picker file']).find((f) => f.startsWith('DemoService'));
        lines = [deleteLine(DEMO, title, 'duplicate', K(DEMO, THREE))];
        break;
      }
      case 'm':
        lines = [combineLine(1, DEMO, T('refuses another tenant')), combineLine(1, DEMO, TWO)];
        break;
      case 'n':
        lines = [`- harness ${enc(BILLING_HARNESS)} · ${enc(DEMO)} · repeated setup`];
        break;
      case 'd':
        lines = [combineLine(1, DEMO, TWO), combineLine(1, DEMO, THREE)];
        break;
      default:
        lines = [aLine];
    }
    const subjectFp = fp[subject];
    assert.ok(subjectFp, `fingerprint of ${subject}`);
    const got = plan(root, subject, pickerFile(withPrint(subjectFp, ...lines), { bom, eol }));
    assert.equal(got.status, 0, got.text);
    assertAdded(got.json, wantAdded(wantOut), `AC-5.${row.ex}`);
    assert.equal(got.json.subject, subject);
    const doc = readDoc(root);
    const cell = row['expected: doc'];
    if (row.ex === 'a' || row.ex === 'j') assert.ok(doc.split('\n').includes(A_DOC), `the exact line of the spec in the doc:\n${doc}`);
    if (row.ex === 'b') assert.ok(docLineOf(doc, 'P-3'), 'new line numbered P-3');
    if (row.ex === 'c') assert.ok(docLineOf(doc, 'P-1').includes('· nominated ·'), docLineOf(doc, 'P-1'));
    if (row.ex === 'd') {
      const [g, c] = frags(cell);
      for (const id of got.json.added) {
        const line = docLineOf(doc, id);
        assert.ok(line.includes(`combine ${g.replace(/^combine /, '')}`) && line.includes(c), line);
      }
      assert.equal((doc.match(new RegExp(`covered by ${c.replace('covered by ', '')}`, 'g')) ?? []).length, 2);
    }
    if (row.ex === 'e') assert.ok(doc.includes(unspan(cell)), `${unspan(cell)} in\n${doc}`);
    if (row.ex === 'f' || row.ex === 'm' || row.ex === 'n') {
      for (const id of got.json.added) assert.ok(docLineOf(doc, id).includes('risk: yes'), docLineOf(doc, id));
    }
    if (row.ex === 'g') {
      assert.deepEqual(idsOfDoc(doc), []);
      assert.equal(JSON.parse(readEvidence(root)).subjects[subject].accepted, 0);
    }
    if (row.ex === 'i' || row.ex === 'l') {
      const title = row.ex === 'i' ? String(row['picker file']).match(/`` (.+?) ``/)[1] : frags(row['picker file']).find((f) => f.startsWith('DemoService'));
      const parsed = retire.parsePlan(doc);
      assert.equal(parsed.entries[0]?.title, title);
      assert.equal(retire.decodeCodeSpan(retire.encodeCodeSpan(title)), title);
    }
    const ev = JSON.parse(readEvidence(root));
    assert.equal(ev.subjects[subject].fingerprint, subjectFp, 'evidence keeps the fingerprint');
    assert.equal(ev.subjects[subject].accepted, got.json.added.length);
  });
}

function deleteLine(file, title, reason, cover) {
  return `- delete · ${K(file, title)} · ${reason}${cover === null ? '' : ` · covered by ${cover}`}`;
}
function combineLine(g, file, title, reason = 'same branch, other data', cover = `G-${g}`) {
  return `- combine G-${g} · ${K(file, title)} · ${reason} · covered by ${cover}`;
}

// ------------------------------------------------------------------ AC-6

const LINE2 = deleteLine(DEMO, TWO, 'duplicate', K(DEMO, THREE));
const LINE4 = deleteLine(DEMO, ONE, 'subsumed', K(DEMO, THREE));
const GOOD3 = deleteLine(DEMO, ZERO, 'duplicate', K(DEMO, THREE));

function line3Of(ex, fp) {
  switch (ex) {
    case 'a':
      return deleteLine(DEMO, T('does not exist'), 'duplicate', K(DEMO, THREE));
    case 'b':
      return deleteLine(DEMO, ZERO, 'duplicate', K(DEMO, T('adds four values')));
    case 'c':
      return deleteLine(DEMO, ZERO, 'duplicate', K(OTHER, 'Other works'));
    case 'd':
      return deleteLine(OTHER, 'Other works', 'duplicate', K(DEMO, THREE));
    case 'e':
      return deleteLine(DEMO, ZERO, 'similar', K(DEMO, THREE));
    case 'f':
      return deleteLine(DEMO, ZERO, 'same branch, other data', K(DEMO, THREE));
    case 'g':
      return `- combine G-1 · ${K(DEMO, ZERO)} · duplicate · covered by G-1`;
    case 'h':
      return deleteLine(TEXT, 'DemoText reads', 'duplicate', K(DEMO, THREE));
    case 'i':
      return deleteLine(DBSPEC, 'DemoDb saves', 'duplicate', K(DEMO, THREE));
    case 'j':
      return deleteLine(DEMO, ZERO, 'duplicate', null);
    case 'k':
      return deleteLine(DEMO, TWO, 'duplicate', K(DEMO, THREE));
    case 'l':
      return combineLine(1, EXTRA, 'DemoExtra a');
    case 'm':
      return deleteLine(DEMO, ZERO, 'duplicate', K(DEMO, ZERO));
    case 'n':
      return `- harness ${enc(EXTRA)} · ${enc(DEMO)} · repeated setup`;
    case 'o':
      return `- delete · ${K(DEMO, ZERO)} · duplicate · just because · covered by ${K(DEMO, THREE)}`;
    case 'p':
      return combineLine(1, EXTRA, 'DemoExtra a', 'same branch, other data', K(DEMO, THREE));
    case 'q':
      return combineLine(1, EXTRA, 'DemoExtra a', 'same branch, other data', 'G-2');
    case 'r':
      return `- harness ${enc(HARNESS)} · ${enc(DEMO)} · repeated setup · covered by ${K(DEMO, THREE)}`;
    case 's':
      return deleteLine(DEMO, ZERO, 'duplicate', 'G-1');
    case 't':
      return deleteLine(DEMO, ZERO, 'duplicate', K(DEMO, THREE));
    case 'u':
      return deleteLine(DEMO, ONE.replace('one value', 'three values'), 'duplicate', K(DEMO, ZERO));
    case 'v':
      return `- delete · ${enc(DEMO)} › ${enc('')} · duplicate · covered by ${K(DEMO, THREE)}`;
    case 'w':
      return combineLine(1, EXTRA, 'DemoExtra a');
    case 'x':
      return deleteLine(DEMO, T('does not exist'), 'similar', K(DEMO, THREE));
    case 'y':
      return `fingerprint: ${fp}`;
    default:
      throw new Error(`AC-6.${ex}: no setup`);
  }
}

for (const row of specRows('retire-lane-llm-speedup', 'AC-6')) {
  test(`${SLUG} AC-6.${row.ex}: ${row[Object.keys(row).find((k) => k.startsWith('line 3'))]}`, () => {
    const { root, fp } = itemRepo({ dupZero: row.ex === 't' || row.ex === 'u' });
    let line3 = line3Of(row.ex, fp[SUBJECT]);
    let line4 = LINE4;
    let line2 = LINE2;
    if (row.ex === 'w') line4 = combineLine(1, DEMO, ONE);
    if (row.ex === 'u') {
      // the cover is the duplicated title; the candidate stays a real, unique test
      line3 = deleteLine(DEMO, ONE.replace('one value', 'three values'), 'duplicate', K(DEMO, ZERO));
      line4 = deleteLine(DEMO, ONE, 'subsumed', K(DEMO, THREE));
    }
    const got = plan(root, SUBJECT, pickerFile(withPrint(fp[SUBJECT], line2, line3, line4)));
    assert.equal(got.status, 0, got.text);
    assertAdded(got.json, wantAdded(row['expected: `added`']), `AC-6.${row.ex}`);
    assert.deepEqual([...got.json.refused].sort(byLine), wantRefused(row['expected: `refused`']).sort(byLine));
    assert.equal(idsOfDoc(readDoc(root)).length, got.json.added.length, 'every added id is a line of the doc');
  });
}

// ------------------------------------------------------------------ AC-7

const A7 = {
  a: [deleteLine(DEMO, TWO, 'duplicate', K(DEMO, THREE)), deleteLine(DEMO, THREE, 'duplicate', K(DEMO, ZERO))],
  c: [deleteLine(DEMO, TWO, 'duplicate', K(DEMO, THREE)), combineLine(1, DEMO, THREE), combineLine(1, DEMO, ZERO)],
  d: [deleteLine(DEMO, TWO, 'duplicate', K(DEMO, THREE)), deleteLine(DEMO, ZERO, 'duplicate', K(DEMO, THREE))],
};
A7.b = [...A7.a].reverse();

// "2 and 3 `x` · 4 `y`" / "both, `x`" → [{ line, reason }]
function wantRefused7(cell) {
  const text = String(cell);
  if (text === 'none') return [];
  return text.split(' · ').flatMap((seg) => {
    const reason = seg.match(/`([^`]+)`/)[1];
    const lines = /^both/.test(seg) ? [2, 3] : (seg.match(/^\d+(?: and \d+)*/)[0].match(/\d+/g) ?? []).map(Number);
    return lines.map((line) => ({ line, reason }));
  });
}

for (const row of specRows('retire-lane-llm-speedup', 'AC-7')) {
  test(`${SLUG} AC-7.${row.ex}: ${row[Object.keys(row).find((k) => k.startsWith('file lines'))]}`, () => {
    const { root, fp } = itemRepo();
    const got = plan(root, SUBJECT, pickerFile(withPrint(fp[SUBJECT], ...A7[row.ex])));
    assert.equal(got.status, 0, got.text);
    const accepted = String(row['expected: accepted']);
    assertAdded(got.json, accepted === 'none' ? { ids: [] } : { count: (accepted.match(/\d+/g) ?? []).length }, `AC-7.${row.ex}`);
    assert.deepEqual([...got.json.refused].sort(byLine), wantRefused7(row['expected: refused']).sort(byLine));
    assert.equal(idsOfDoc(readDoc(root)).length, got.json.added.length);
  });
}

// ------------------------------------------------------------------ AC-8

const GOOD = (fp) => withPrint(fp, deleteLine(DEMO, TWO, 'duplicate', K(DEMO, THREE)));
const exitOf = (cell) => Number(String(cell).match(/^exit (\d)/)[1]);

function deadPidLock(root) {
  const dead = spawnSync(process.execPath, ['-e', '']).pid;
  const lock = join(root, `${EVIDENCE_REL}.lock`);
  mkdirSync(lock, { recursive: true });
  writeFileSync(join(lock, 'owner.json'), JSON.stringify({ pid: dead, pidStart: '1' }));
}

for (const row of specRows('retire-lane-llm-speedup', 'AC-8')) {
  test(`${SLUG} AC-8.${row.ex}: ${row.situation}`, async () => {
    const want = row['expected: output'];
    const message = frags(want)[0];
    const ex = row.ex;
    const { root, fp } = itemRepo({ oldFlow: ex === 'g', stage: ex === 'e' || ex === 'n' ? 'tests' : 'specs' });
    const print = fp[SUBJECT];
    const good = pickerFile(GOOD(print));
    const docCell = row['expected: doc and evidence'];
    const unchanged = (before) => {
      if (docCell === 'unchanged') assert.deepEqual(snapshot(root), before, 'doc and evidence untouched');
    };
    const refusal = (got, before) => {
      assert.equal(got.status, exitOf(want), got.text);
      assert.ok(got.text.includes(message), `${message} in ${got.text}`);
      unchanged(before);
    };
    const before = snapshot(root);
    switch (ex) {
      case 'a': {
        const flipped = (print[0] === 'a' ? 'b' : 'a') + print.slice(1);
        refusal(plan(root, SUBJECT, pickerFile(GOOD(flipped))), before);
        break;
      }
      case 'b':
        refusal(plan(root, SUBJECT, pickerFile([deleteLine(DEMO, TWO, 'duplicate', K(DEMO, THREE))])), before);
        break;
      case 'm':
        refusal(plan(root, SUBJECT, pickerFile([deleteLine(DEMO, TWO, 'duplicate', K(DEMO, THREE)), `fingerprint: ${print}`])), before);
        break;
      case 'c':
        refusal(plan(root, 'server/src/other/other', pickerFile(withPrint('a'.repeat(64), deleteLine(OTHER, 'Other works', 'duplicate', K(OTHER, 'Other works more'))))), before);
        break;
      case 'd':
      case 'l': {
        const lines =
          ex === 'd'
            ? [deleteLine(DEMO, TWO, 'duplicate', K(DEMO, THREE))]
            : [deleteLine(DEMO, T('does not exist'), 'duplicate', K(DEMO, THREE)), deleteLine(DEMO, T('also does not exist'), 'duplicate', K(DEMO, THREE))];
        const first = plan(root, SUBJECT, pickerFile(withPrint(print, ...lines)));
        assert.equal(first.status, 0, first.text);
        if (ex === 'l') {
          const ev = JSON.parse(readEvidence(root));
          assert.equal(ev.subjects[SUBJECT].accepted, 0);
          const refusedCount = ev.subjects[SUBJECT].refused;
          assert.equal(Array.isArray(refusedCount) ? refusedCount.length : refusedCount, 2);
        }
        const mid = snapshot(root);
        refusal(plan(root, SUBJECT, good), mid);
        break;
      }
      case 'e':
      case 'n': {
        const wrong = ex === 'n' ? pickerFile(GOOD((print[0] === 'a' ? 'b' : 'a') + print.slice(1))) : good;
        refusal(plan(root, SUBJECT, wrong), before);
        break;
      }
      case 'f':
        refusal(plan(root, SUBJECT, join(tempDir(), 'does-not-exist.txt')), before);
        break;
      case 'g':
        refusal(plan(root, SUBJECT, good), before);
        break;
      case 'h': {
        const got = runRetire(root, ['plan']);
        assert.equal(got.status, 2, got.text);
        assert.match(got.stderr, /usage: node \.claude\/hooks\/retire\.mjs/);
        assert.ok(got.stderr.includes('plan <subject> <file>'), `the usage line names plan: ${got.stderr}`);
        unchanged(before);
        break;
      }
      case 'i': {
        const runs = await Promise.all([runRetireAsync(root, ['plan', SUBJECT, good]), runRetireAsync(root, ['plan', SUBJECT, pickerFile(GOOD(print))])]);
        assert.deepEqual(runs.map((r) => r.status).sort(), [0, 1], runs.map((r) => r.text).join('\n--\n'));
        const loser = runs.find((r) => r.status === 1);
        assert.ok(loser.text.includes(message), `${message} in ${loser.text}`);
        const winner = runs.find((r) => r.status === 0);
        assert.deepEqual(winner.json?.added, ['P-1'], winner.stdout);
        assert.deepEqual(idsOfDoc(readDoc(root)), ['P-1']);
        const ev = JSON.parse(readEvidence(root));
        assert.equal(ev.subjects[SUBJECT].accepted, 1);
        break;
      }
      case 'j': {
        deadPidLock(root);
        const got = plan(root, SUBJECT, good);
        assert.equal(got.status, exitOf(want), got.text);
        assertAdded(got.json, wantAdded(want), 'AC-8.j');
        assert.ok(docLineOf(readDoc(root), 'P-1'), 'P-1 written');
        break;
      }
      case 'k': {
        const flipped = (print[0] === 'a' ? 'b' : 'a') + print.slice(1);
        const stale = plan(root, SUBJECT, pickerFile(GOOD(flipped)));
        assert.equal(stale.status, 1, stale.text);
        unchanged(before);
        const got = plan(root, SUBJECT, good);
        assert.equal(got.status, exitOf(want), got.text);
        assertAdded(got.json, wantAdded(want), 'AC-8.k');
        assert.ok(docLineOf(readDoc(root), 'P-1'), 'P-1 written');
        break;
      }
      default:
        throw new Error(`AC-8.${ex}: no setup`);
    }
  });
}

// ------------------------------------------------------------------ R-3

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function shuffled(r, xs) {
  const a = [...xs];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

const POOL = [
  { key: TWO, line: deleteLine(DEMO, TWO, 'duplicate', K(DEMO, THREE)) },
  { key: ONE, line: deleteLine(DEMO, ONE, 'subsumed', K(DEMO, THREE)) },
  { key: ZERO, line: deleteLine(DEMO, ZERO, 'duplicate', K(DEMO, TWO)) },
  { key: 'DemoExtra a', line: combineLine(1, EXTRA, 'DemoExtra a') },
  { key: 'DemoExtra b', line: combineLine(1, EXTRA, 'DemoExtra b') },
  { key: 'DemoExtra c', line: deleteLine(EXTRA, 'DemoExtra c', 'duplicate', K(DEMO, THREE)) },
  { key: T('does not exist'), line: deleteLine(DEMO, T('does not exist'), 'duplicate', K(DEMO, THREE)) },
  { key: THREE, line: deleteLine(DEMO, THREE, 'similar', K(DEMO, ONE)) },
  { key: 'DemoText reads', line: deleteLine(TEXT, 'DemoText reads', 'duplicate', K(DEMO, THREE)) },
  { key: 'DemoDb saves', line: deleteLine(DBSPEC, 'DemoDb saves', 'duplicate', K(DEMO, THREE)) },
  { key: T('refuses another tenant'), line: deleteLine(DEMO, T('refuses another tenant'), 'duplicate', K(DEMO, T('refuses another tenant'))) },
  { key: 'x1', line: combineLine(2, DEMO, T('adds › case · zero')) },
  { key: 'x2', line: combineLine(2, EXTRA, 'DemoExtra c') },
  { key: 'h1', line: combineLine(3, DEMO, T('reads `x`')) },
];
const normalize = (s) => s.replace(/G-\d+/g, 'G-x').replace(/line \d+/g, 'line n');

function outcome(root, text, got) {
  assert.equal(got.status, 0, got.text);
  assert.ok(Array.isArray(got.json?.added) && Array.isArray(got.json?.refused), `plan prints added and refused: ${got.stdout}`);
  const doc = readDoc(root);
  const accepted = got.json.added.map((id) => normalize(docLineOf(doc, id).replace(/^- \*\*P-\d+\*\* — /, ''))).sort();
  const physical = text.split('\n');
  const refused = got.json.refused.map((r) => `${normalize(physical[r.line - 1])} => ${normalize(r.reason)}`).sort();
  return { accepted, refused };
}

test(`${SLUG} R-3: the accepted keys and the reason of each refusal do not depend on the order of the candidate lines (seeded)`, () => {
  const { root, fp } = itemRepo();
  const docBefore = readDoc(root);
  const r = rng(3);
  const runOnce = (lines) => {
    write(root, retireDocPath(), docBefore);
    rmSync(join(root, EVIDENCE_REL), { force: true });
    const text = [`fingerprint: ${fp[SUBJECT]}`, ...lines].join('\n') + '\n';
    const file = pickerFile([`fingerprint: ${fp[SUBJECT]}`, ...lines]);
    return outcome(root, text, plan(root, SUBJECT, file));
  };
  for (let i = 0; i < 16; i++) {
    const picked = shuffled(r, POOL).slice(0, 3 + Math.floor(r() * 6));
    const lines = picked.map((p) => p.line);
    const first = runOnce(lines);
    const second = runOnce(shuffled(r, lines));
    assert.deepEqual(second, first, `case ${i}: ${JSON.stringify(lines)}`);
  }
});

// ------------------------------------------------------------------ AC-6: a file field that names no test file
// A file of the subject's name that is no test file (its source, its harness, a helper that happens to
// hold an `it(...)`) holds no test of the subject: `parsePlan` refuses it as `not a test file`,
// so `plan` refuses it first, at the place of `test does not exist` (or `cover does not exist`) in the order.
const NOT_TEST = 'server/src/demo/demo.helper.ts';
const NOT_TEST_TEXT = "describe('Helper', () => { it('works', () => {}); });\n";

test(`${SLUG} AC-6 a line whose file field names no test file is refused at plan time with test does not exist`, () => {
  const cases = [
    { bad: `- harness ${enc(HARNESS)} · ${enc('server/src/demo/demo.service.ts')} · repeated setup`, reason: 'test does not exist' },
    { bad: `- harness ${enc(HARNESS)} · ${enc(HARNESS)} · repeated setup`, reason: 'test does not exist' },
    { bad: deleteLine(NOT_TEST, 'Helper works', 'duplicate', K(DEMO, THREE)), reason: 'test does not exist' },
    { bad: deleteLine(DEMO, ZERO, 'duplicate', K(NOT_TEST, 'Helper works')), reason: 'cover does not exist' },
  ];
  for (const { bad, reason } of cases) {
    const { root, fp } = itemRepo({ files: { [NOT_TEST]: NOT_TEST_TEXT } });
    const got = plan(root, SUBJECT, pickerFile(withPrint(fp[SUBJECT], LINE2, bad, LINE4)));
    assert.equal(got.status, 0, got.text);
    assert.deepEqual(got.json?.refused, [{ line: 3, reason }], `${bad}: ${got.stdout}`);
    assert.equal(got.json.added.length, 2, `${bad}: ${got.stdout}`);
    const doc = readDoc(root);
    assert.ok(!doc.includes(bad.replace(/^- /, '')), `the refused line stays out of the doc:\n${doc}`);
    assert.equal(retire.parsePlan(doc).entries.length, 2, `parsePlan reads the two accepted lines:\n${doc}`);
  }
});

// ------------------------------------------------------------------ AC-6: the subject as the target lists it
// With a narrow target (one test file), a test file of the same subject name outside the target is not
// the subject's: `subjects` does not list it and `prove` never runs it (AC-15). A candidate or a harness
// line on it is `outside the subject` (else `plan-question` refuses it as `outside the target` and the subject
// cannot be read again, AC-8.l); a cover on it is `cover in another subject`, as is a cover in a
// db-spec of the subject's name, which the coverage never runs either. Every accepted line stands on
// files `subjects` lists.
const DBSPEC_TEXT = "describe('DemoDb', () => {\n  it('saves', () => {});\n});\n";

function assertOnListedFiles(root, doc) {
  const listed = runRetire(root, ['subjects']).json?.subjects?.find((s) => s.subject === SUBJECT)?.tests;
  assert.ok(Array.isArray(listed), 'subjects lists the subject');
  for (const e of retire.parsePlan(doc).entries) {
    assert.ok(listed.includes(e.file), `${e.id} on ${e.file}, listed ${JSON.stringify(listed)}`);
    for (const c of e.covers) assert.ok(listed.includes(c.split(' › ')[0]), `${e.id} covered by ${c}, listed ${JSON.stringify(listed)}`);
  }
}

test('retire-lane-llm-speedup AC-6 a candidate or harness line on a same-name test file outside a narrow target is refused with outside the subject', () => {
  const cases = [
    deleteLine(EXTRA, 'DemoExtra a', 'duplicate', K(EXTRA, 'DemoExtra b')),
    combineLine(1, EXTRA, 'DemoExtra a'),
    `- harness ${enc(HARNESS)} · ${enc(EXTRA)} · repeated setup`,
  ];
  for (const bad of cases) {
    const { root, fp } = itemRepo({ target: DEMO });
    const got = plan(root, SUBJECT, pickerFile(withPrint(fp[SUBJECT], LINE2, bad, LINE4)));
    assert.equal(got.status, 0, got.text);
    assert.deepEqual(got.json?.refused, [{ line: 3, reason: 'outside the subject' }], `${bad}: ${got.stdout}`);
    assert.equal(got.json.added.length, 2, `${bad}: ${got.stdout}`);
    const doc = readDoc(root);
    assert.ok(!doc.includes(enc(EXTRA)), `the refused line stays out of the doc:\n${doc}`);
    assertOnListedFiles(root, doc);
  }
});

test('retire-lane-llm-speedup AC-6 a cover in a test file the subject listing does not hold is refused with cover in another subject', () => {
  const cases = [
    { opts: { target: DEMO }, bad: deleteLine(DEMO, ZERO, 'duplicate', K(EXTRA, 'DemoExtra a')) },
    { opts: { target: DEMO }, bad: deleteLine(DEMO, ZERO, 'subsumed', `${K(DEMO, THREE)}, ${K(EXTRA, 'DemoExtra b')}`) },
    { opts: { files: { [DBSPEC]: DBSPEC_TEXT } }, bad: deleteLine(DEMO, ZERO, 'duplicate', K(DBSPEC, 'DemoDb saves')) },
  ];
  for (const { opts, bad } of cases) {
    const { root, fp } = itemRepo(opts);
    const got = plan(root, SUBJECT, pickerFile(withPrint(fp[SUBJECT], LINE2, bad, LINE4)));
    assert.equal(got.status, 0, got.text);
    assert.deepEqual(got.json?.refused, [{ line: 3, reason: 'cover in another subject' }], `${bad}: ${got.stdout}`);
    assert.equal(got.json.added.length, 2, `${bad}: ${got.stdout}`);
    const doc = readDoc(root);
    assert.ok(!doc.includes(enc(ZERO)), `the refused line stays out of the doc:\n${doc}`);
    assertOnListedFiles(root, doc);
  }
});

// ------------------------------------------------------------------ Fix retire-picker-titulo-completo
// AC-1 / AC-2: `plan` reads the candidate title and each cover key with the new title reader (a short
// title that names one literal test is completed and written whole). R-1: that reader as a property.
// Setup the prose cannot give is keyed by the row's `ex`; every expected value is read from the row.

const ptLit = (...chain) => ({ chain });
const ptEachIt = (...chain) => ({ chain, eachAt: chain.length - 1 });
const ptEachDescribe = (...chain) => ({ chain, eachAt: 0 });
const ptTplIt = (...chain) => ({ chain, tpl: true });

function ptEmit(t, i = 0) {
  const title = t.chain[i];
  const last = i === t.chain.length - 1;
  const each = t.eachAt === i ? '.each([1])' : '';
  const text = t.tpl && last ? `\`${title}\`` : JSON.stringify(title);
  if (last) return `it${each}(${text}, () => {});`;
  return `describe${each}(${text}, () => {\n${ptEmit(t, i + 1)}\n});`;
}
const ptSource = (tests, { prelude = '' } = {}) => `import { sum } from './demo.service';\n${prelude}${tests.map((t) => ptEmit(t)).join('\n')}\n`;

const PT_D = ptLit('DemoService', 'adds two values');
const PT_O = ptLit('OtherService', 'adds two values');
const PT_THREE = ptLit('DemoService', 'adds three values');
const PT_DEEP = ptLit('DemoService', 'adds', 'two values');

const PT_AC1_TESTS = {
  a: [PT_D],
  b: [PT_DEEP],
  c: [PT_DEEP],
  d: [PT_D],
  e: [ptLit('adds two values'), PT_D],
  f: [PT_D, PT_O],
  g: [PT_D, PT_O],
  h: [PT_DEEP, PT_O],
  i: [PT_D, PT_D],
  j: [PT_D, PT_D],
  k: [PT_D],
  l: [PT_D],
  m: [ptLit('DemoService adds', 'two values')],
  n: [ptLit('DemoService adds', 'two values')],
  o: [PT_DEEP],
  p: [PT_DEEP],
  q: [PT_D],
  r: [PT_D],
  s: [ptEachIt('DemoService', 'adds fixed')],
  t: [ptEachIt('DemoService', 'adds fixed')],
  u: [PT_D, ptEachIt('OtherService', 'adds two values')],
  v: [ptTplIt('DemoService', 'adds ${n} values')],
  w: [ptLit('DemoService', 'adds 2 values'), ptTplIt('OtherService', 'adds ${n} values')],
  x: [ptEachDescribe('DemoService', 'adds two values')],
  y: [ptLit('DemoService', 'reads `x`')],
  z: [ptLit('DemoService', 'reads `x`')],
};

// A cell holding one span written the way `encodeCodeSpan` writes it: ``reads `x` `` written the way ...
const ptSpanTitle = (cell) => {
  const m = String(cell).match(/^``\s*(.+?)\s*`` written/s);
  return m ? m[1] : unspan(cell);
};
const ptWantRefusal = (cell) => (String(cell).trim() === '—' ? null : frags(cell)[0]);
const PT_ESCAPED_X = '`reads\\`x\\``'; // "reads, backtick, x, backtick, with \ before each backtick and a backtick each side"

function ptCandidateTitle(ex, cell) {
  if (ex === 'q') return '   ';
  if (ex === 'r') return '';
  if (ex === 'y') return ptSpanTitle(cell);
  return unspan(cell);
}

for (const row of specRows('retire-picker-titulo-completo', 'AC-1')) {
  test(`retire-picker-titulo-completo AC-1.${row.ex}: ${row["file's tests"]} · ${row['candidate title']}`, () => {
    const ex = row.ex;
    const prelude = ex === 'v' || ex === 'w' ? 'const n = 2;\n' : '';
    const source = ptSource([...PT_AC1_TESTS[ex], PT_THREE], { prelude });
    const { root, fp } = itemRepo({ files: { [DEMO]: source } });
    const title = ptCandidateTitle(ex, row['candidate title']);
    const candidateKey = ex === 'z' ? `${enc(DEMO)} › ${PT_ESCAPED_X}` : ex === 'r' ? `${enc(DEMO)} › \`\`` : K(DEMO, title);
    const line = `- delete · ${candidateKey} · duplicate · covered by ${K(DEMO, THREE)}`;
    const got = plan(root, SUBJECT, pickerFile(withPrint(fp[SUBJECT], line)));
    assert.equal(got.status, 0, got.text);
    const refusal = ptWantRefusal(row['expected: refusal']);
    if (refusal) {
      assert.deepEqual(got.json?.added, [], got.stdout);
      assert.deepEqual(got.json?.refused, [{ line: 2, reason: refusal }], got.stdout);
      assert.deepEqual(idsOfDoc(readDoc(root)), []);
      return;
    }
    const written = ptSpanTitle(row['expected: recorded title']);
    assert.deepEqual(got.json?.refused, [], got.stdout);
    assert.deepEqual(got.json?.added, ['P-1'], got.stdout);
    const doc = readDoc(root);
    assert.ok(docLineOf(doc, 'P-1').includes(`delete · ${K(DEMO, written)} · `), `the whole name on the line:\n${docLineOf(doc, 'P-1')}`);
    assert.equal(retire.parsePlan(doc).entries[0]?.title, written);
    assert.equal(retire.decodeCodeSpan(retire.encodeCodeSpan(written)), written);
  });
}

const PT_AC2_TESTS = {
  a: [PT_THREE],
  b: [PT_THREE, ptLit('DemoService', 'adds four values')],
  c: [PT_THREE, ptLit('OtherService', 'adds three values')],
  d: [PT_THREE],
  e: [ptLit('DemoService', 'reads `x`')],
  f: [PT_THREE, ptLit('OtherService', 'adds three values')],
  g: [PT_THREE, PT_THREE, PT_O],
  h: [PT_THREE, ptLit('OtherService', 'adds three values')],
  i: [],
  j: [PT_THREE],
  k: [PT_THREE],
  l: [PT_THREE],
};
const PT_OTHER_FILE = 'server/src/other/other.service.spec.ts';

for (const row of specRows('retire-picker-titulo-completo', 'AC-2')) {
  test(`retire-picker-titulo-completo AC-2.${row.ex}: ${row.cover} · ${row['expected: refusal']}`, () => {
    const ex = row.ex;
    const coverCell = row.cover;
    const candidate = unspan(frags(row.candidate)[0]);
    const base = ptSource([PT_D, ...PT_AC2_TESTS[ex]]);
    const source = ex === 'j' ? `${base}const rows = specRows('retire-picker-titulo-completo', 'AC-1');\n` : base;
    const files = { [DEMO]: source };
    if (ex === 'i') files[PT_OTHER_FILE] = ptSource([ptLit('OtherService', 'counts items')]);
    const { root, fp } = itemRepo({ files });
    let keys;
    if (ex === 'e') keys = [`${enc(DEMO)} › ${PT_ESCAPED_X}`];
    else if (ex === 'i') keys = [K(PT_OTHER_FILE, frags(coverCell)[0])];
    else keys = frags(coverCell).map((c) => K(DEMO, c));
    const line = `- delete · ${K(DEMO, candidate)} · duplicate · covered by ${keys.join(', ')}`;
    const got = plan(root, SUBJECT, pickerFile(withPrint(fp[SUBJECT], line)));
    assert.equal(got.status, 0, got.text);
    const refusal = ptWantRefusal(row['expected: refusal']);
    if (refusal) {
      assert.deepEqual(got.json?.added, [], got.stdout);
      assert.deepEqual(got.json?.refused, [{ line: 2, reason: refusal }], got.stdout);
      assert.deepEqual(idsOfDoc(readDoc(root)), []);
      return;
    }
    assert.deepEqual(got.json?.refused, [], got.stdout);
    assert.deepEqual(got.json?.added, ['P-1'], got.stdout);
    const wanted = frags(row['expected: recorded cover']);
    const twice = /twice/.test(row['expected: recorded cover']);
    const written = wanted.flatMap((t) => (twice ? [t, t] : [t])).map((t) => K(DEMO, t));
    const doc = readDoc(root);
    assert.ok(docLineOf(doc, 'P-1').includes(`covered by ${written.join(', ')} · `), `the whole covers on the line:\n${docLineOf(doc, 'P-1')}`);
  });
}

// ------------------------------------------------------------------ R-1 (property, seeded)

const PT_WORDS = ['adds', 'two values', 'three', 'a b', 'x', 'adds two', 'values'];

function ptTree(r, depth) {
  const pick = () => PT_WORDS[Math.floor(r() * PT_WORDS.length)];
  const each = () => r() < 0.2;
  if (depth >= 3 || r() < 0.35) return { it: true, title: pick(), each: each() };
  const n = 1 + Math.floor(r() * 3);
  return { title: pick(), each: each(), children: Array.from({ length: n }, () => ptTree(r, depth + 1)) };
}
function ptFlatten(node, chain = [], eachSoFar = false, out = []) {
  const here = [...chain, node.title];
  const nonLiteral = eachSoFar || node.each;
  if (node.it) out.push({ chain: here, literal: !nonLiteral });
  else for (const c of node.children) ptFlatten(c, here, nonLiteral, out);
  return out;
}
function ptNode(node) {
  const each = node.each ? '.each([1])' : '';
  if (node.it) return `it${each}(${JSON.stringify(node.title)}, () => {});`;
  return `describe${each}(${JSON.stringify(node.title)}, () => {\n${node.children.map(ptNode).join('\n')}\n});`;
}
const ptJoin = (chain) => chain.join(' ');

// The oracle of R-1, computed from the generated tree only.
function ptOracle(tests, t) {
  const L = tests.filter((x) => x.literal);
  const E = L.filter((x) => ptJoin(x.chain) === t).length;
  if (E >= 2) return { status: 'repeated', title: t };
  const wholeNonLiteral = E === 0 && tests.some((x) => !x.literal && ptJoin(x.chain) === t);
  if (E === 1 || wholeNonLiteral) return { status: 'found', title: t };
  const C = L.filter((x) => {
    for (let k = 1; k < x.chain.length; k++) if (ptJoin(x.chain.slice(-k)) === t) return true;
    return false;
  });
  if (C.length === 1) return { status: 'completed', title: ptJoin(C[0].chain) };
  if (C.length >= 2) return { status: 'ambiguous', title: t };
  return { status: 'missing', title: t };
}

test('retire-picker-titulo-completo R-1: completeTitle over generated trees of describe/it follows the oracle of the tree (seeded)', () => {
  assert.equal(typeof retire.completeTitle, 'function', 'retire.mjs exports completeTitle(source, file, title)');
  const r = rng(11);
  const seen = new Set();
  for (let i = 0; i < 150; i++) {
    const top = Array.from({ length: 1 + Math.floor(r() * 3) }, () => {
      const t = ptTree(r, 0);
      return t.it ? { title: 'root', each: false, children: [t] } : t;
    });
    const tests = top.flatMap((n) => ptFlatten(n));
    const source = `${top.map(ptNode).join('\n')}\n`;
    const titles = new Set(PT_WORDS);
    for (const x of tests) {
      titles.add(ptJoin(x.chain));
      for (let k = 1; k < x.chain.length; k++) titles.add(ptJoin(x.chain.slice(-k)));
    }
    titles.add(`${PT_WORDS[Math.floor(r() * PT_WORDS.length)]} ${PT_WORDS[Math.floor(r() * PT_WORDS.length)]}`);
    for (const t of titles) {
      const want = ptOracle(tests, t);
      seen.add(want.status);
      assert.deepEqual(retire.completeTitle(source, DEMO, t), want, `case ${i}, title ${JSON.stringify(t)}:\n${source}`);
    }
  }
  for (const s of ['found', 'completed', 'repeated', 'ambiguous', 'missing']) assert.ok(seen.has(s), `the generator reaches ${s}`);
});

// ------------------------------------------------------------------ AC-3 / AC-4 / AC-5 / R-2
// The picker lines come from the row's "picker lines" cell: `line N ...` segments joined by `; `.

const PT_FOUR = ptLit('DemoService', 'adds four values');
const PT_FIVE = ptLit('DemoService', 'adds five values');
const PT_SIX = ptLit('DemoService', 'adds six values');
const PT_FIXTURE = 'server/src/demo/demo.fixture.ts';

// One segment ("line 3 `t` covered by `c`" / "line 2 `combine G-1` · `t` · `m` · covered by `G-1`" /
// "line 2 `harness` `f` · `s` · `m`" / "line 3 the same, with `t`" — the previous segment's line with
// title `t`) → { n, text, f }.
function ptPickerLine(segment, prev) {
  const n = Number(segment.match(/^line (\d+) /)[1]);
  let f = frags(segment);
  if (/^line \d+ the same, with /.test(segment)) f = prev[0].startsWith('combine ') ? [prev[0], f[0], ...prev.slice(2)] : [f[0], ...prev.slice(1)];
  if (f[0] === 'harness') return { n, f, text: `- harness ${enc(f[1])} · ${enc(f[2])} · ${f[3]}` };
  if (f[0].startsWith('combine ')) return { n, f, text: `- ${f[0]} · ${K(DEMO, f[1])} · ${f[2]} · covered by ${f[3]}` };
  return { n, f, text: `- delete · ${K(DEMO, f[0])} · duplicate · covered by ${f.slice(1).map((c) => K(DEMO, c)).join(', ')}` };
}
const ptPickerLines = (cell) =>
  String(cell)
    .split('; ')
    .reduce((acc, s) => [...acc, ptPickerLine(s, acc.at(-1)?.f)], [])
    .sort((a, b) => a.n - b.n);
const ptRisk = (doc, id) => docLineOf(doc, id);

function ptRun(files, lines, docs = {}) {
  const { root, fp } = itemRepo({ files, docs });
  const got = plan(root, SUBJECT, pickerFile(withPrint(fp[SUBJECT], ...lines.map((l) => l.text))));
  assert.equal(got.status, 0, got.text);
  return { root, fp, got };
}

// Row g: the middle describe is read from the row's `state` cell (a tenancy word makes the line a risk one).
const PT_AC3_FILES = (ex, middle) => {
  const tests = [PT_D, PT_THREE, PT_FOUR];
  if (ex === 'g') return { [DEMO]: ptSource([ptLit('DemoService', middle, 'adds two values'), PT_THREE, PT_FOUR]) };
  return { [DEMO]: ptSource(tests) };
};

for (const row of specRows('retire-picker-titulo-completo', 'AC-3')) {
  test(`retire-picker-titulo-completo AC-3.${row.ex}: ${row['picker lines']} · ${row.expected}`, () => {
    const ex = row.ex;
    const lines = ptPickerLines(row['picker lines']);
    let docs = {};
    if (ex === 'd' || ex === 'e') {
      const nominated = frags(row.state).at(-1);
      docs = { 'docs/fixes/2026-11-01-demo.md': `# Doc\n\n## Retirement candidates\n\n- ${K(DEMO, nominated)} — duplicate\n\n## Another section\n\ntext\n` };
    }
    const middle = String(row.state).match(/describe\('DemoService'\) > describe\('([^']+)'\)/)?.[1];
    const { root, got } = ptRun(PT_AC3_FILES(ex, middle), lines, docs);
    const want = frags(row.expected);
    const doc = readDoc(root);
    if (ex === 'a' || ex === 'b') {
      assert.deepEqual(got.json?.refused, [{ line: 3, reason: want[0] }], got.stdout);
      assert.deepEqual(got.json?.added, ['P-1'], got.stdout);
      assert.ok(docLineOf(doc, 'P-1').includes(K(DEMO, 'DemoService adds two values')), docLineOf(doc, 'P-1'));
      assert.equal(idsOfDoc(doc).length, 1, doc);
    } else if (ex === 'c') {
      assert.deepEqual(got.json?.refused, [{ line: 2, reason: want[0] }, { line: 3, reason: want[0] }], got.stdout);
      assert.deepEqual(got.json?.added, [], got.stdout);
      assert.deepEqual(idsOfDoc(doc), []);
    } else if (ex === 'h') {
      assert.deepEqual(got.json?.refused, [], got.stdout);
      assert.deepEqual(got.json?.added, ['P-1', 'P-2'], got.stdout);
      const [kind, ...titles] = want;
      for (const [i, title] of titles.entries()) {
        const l = docLineOf(doc, `P-${i + 1}`);
        assert.ok(l.includes(kind) && l.includes(K(DEMO, title)), `combine line with the whole name:\n${l}`);
      }
    } else {
      assert.deepEqual(got.json?.refused, [], got.stdout);
      assert.deepEqual(got.json?.added, ['P-1'], got.stdout);
      const l = ptRisk(doc, 'P-1');
      assert.ok(l.endsWith(want.at(-1)), `the line ends in ${want.at(-1)}:\n${l}`);
      if (ex === 'g') assert.ok(l.includes(K(DEMO, want[0])), `the whole deep name on the line:\n${l}`);
    }
  });
}

const PT_AC4_TESTS = [PT_D, PT_THREE, PT_FOUR, PT_FIVE, PT_SIX];
// "[2, 4]" / "[]" → numbers; `[{ line: 3, reason: "x" }]` → [{ line, reason }].
const ptNumbers = (cell) => [...String(cell).matchAll(/\d+/g)].map((m) => Number(m[0]));
const ptRefusedCell = (cell) => [...String(cell).matchAll(/line:\s*(\d+),\s*reason:\s*"([^"]+)"/g)].map((m) => ({ line: Number(m[1]), reason: m[2] }));

for (const row of specRows('retire-picker-titulo-completo', 'AC-4')) {
  test(`retire-picker-titulo-completo AC-4.${row.ex}: ${row['picker lines']} · ${row['expected: `completed`']}`, () => {
    const ex = row.ex;
    const lines = ptPickerLines(row['picker lines']);
    const tests = ex === 'h' ? [...PT_AC4_TESTS, PT_O] : PT_AC4_TESTS;
    const files = { [DEMO]: ptSource(tests) };
    if (ex === 'd') files[PT_FIXTURE] = 'export const setup = () => 1;\n';
    const { got } = ptRun(files, lines);
    assert.ok(got.json && Array.isArray(got.json.completed), `plan prints completed: ${got.stdout}`);
    assert.deepEqual(got.json.completed, ptNumbers(row['expected: `completed`']), got.stdout);
    assert.deepEqual(got.json.refused, ptRefusedCell(row['expected: `refused`']), got.stdout);
  });
}

for (const row of specRows('retire-picker-titulo-completo', 'AC-5')) {
  test(`retire-picker-titulo-completo AC-5.${row.ex}: ${row['picker file']} · ${row['what is read']}`, () => {
    const ex = row.ex;
    const empty = ex === 'c';
    const lines = empty ? [] : ptPickerLines(row['picker file'].replace('`fingerprint:` + ', ''));
    const { root, fp, got } = ptRun({ [DEMO]: ptSource(PT_AC4_TESTS) }, lines);
    const want = row.expected;
    if (ex === 'a') {
      assert.deepEqual(Object.keys(got.json ?? {}), frags(want), got.stdout);
    } else if (ex === 'b') {
      const ev = JSON.parse(readEvidence(root)).subjects[SUBJECT];
      assert.deepEqual(Object.keys(ev), ['fingerprint', 'accepted', 'refused']);
      const nums = [...want.matchAll(/(accepted|refused):\s*(\d+)/g)].map((m) => [m[1], Number(m[2])]);
      assert.equal(typeof ev.fingerprint, 'string');
      assert.equal(ev.fingerprint, fp[SUBJECT]);
      for (const [k, v] of nums) assert.equal(ev[k], v, `evidence ${k}`);
      assert.ok(Array.isArray(got.json?.completed), `plan prints completed: ${got.stdout}`);
    } else if (ex === 'c') {
      assert.deepEqual(got.json?.added, [], got.stdout);
      assert.deepEqual(got.json?.refused, [], got.stdout);
      assert.deepEqual(got.json?.completed, [], got.stdout);
    } else {
      assert.ok(Array.isArray(got.json?.completed), `plan prints completed: ${got.stdout}`);
      assert.ok(got.json.completed.every((x) => typeof x === 'number'), got.stdout);
      assert.ok(!JSON.stringify(got.json.completed).includes(frags(row['what is read'])[0]), 'no title in completed');
      assert.deepEqual(got.json.completed, [2], 'the line is still counted by its number');
    }
  });
}

// ------------------------------------------------------------------ R-2 (property, seeded)

const PT_R2_SHORT = ['adds two values', 'adds three values', 'adds four values', 'adds five values', 'adds six values', 'adds seven values', 'values'];
const PT_R2_FULL = PT_R2_SHORT.slice(0, 5).map((t) => `DemoService ${t}`);
const PT_R2_STRIP = / · (found|nominated) · risk: (yes|no)$/;

test('retire-picker-titulo-completo R-2: completed is strictly increasing, inside the accepted lines, and holds the lines whose written title differs (seeded)', () => {
  const r = rng(23);
  const pick = (xs) => xs[Math.floor(r() * xs.length)];
  const title = () => (r() < 0.55 ? pick(PT_R2_SHORT) : pick(PT_R2_FULL));
  const stats = { completed: 0, keptWhole: 0, refused: 0 };
  for (let i = 0; i < 14; i++) {
    const count = 2 + Math.floor(r() * 4);
    const lines = Array.from({ length: count }, (_, k) => {
      const n = k + 2;
      if (r() < 0.3) return { n, text: `- combine G-1 · ${K(DEMO, title())} · same branch, other data · covered by G-1` };
      const covers = Array.from({ length: 1 + Math.floor(r() * 2) }, title).map((c) => K(DEMO, c));
      return { n, text: `- delete · ${K(DEMO, title())} · duplicate · covered by ${covers.join(', ')}` };
    });
    const { root, got } = ptRun({ [DEMO]: ptSource([...PT_AC4_TESTS, ptLit('DemoService', 'counts', 'adds seven values')]) }, lines);
    const out = got.json;
    assert.ok(out && Array.isArray(out.completed), `plan prints completed: ${got.stdout}`);
    const refusedLines = new Set(out.refused.map((x) => x.line));
    const accepted = lines.filter((l) => !refusedLines.has(l.n));
    const doc = readDoc(root);
    const ids = idsOfDoc(doc);
    assert.equal(ids.length, accepted.length, `case ${i}: one P-line per accepted line\n${doc}`);
    const wantCompleted = accepted
      .filter((l, k) => {
        const written = docLineOf(doc, ids[k]).replace(/^- \*\*P-\d+\*\* — /, '').replace(PT_R2_STRIP, '');
        return written !== l.text.slice(2);
      })
      .map((l) => l.n);
    assert.ok(out.completed.every((n, k) => Number.isInteger(n) && (k === 0 || n > out.completed[k - 1])), `case ${i}: strictly increasing ${JSON.stringify(out.completed)}`);
    assert.ok(out.completed.every((n) => accepted.some((l) => l.n === n)), `case ${i}: inside the accepted lines`);
    assert.deepEqual(out.completed, wantCompleted, `case ${i}:\n${lines.map((l) => l.text).join('\n')}\n${got.stdout}`);
    stats.completed += wantCompleted.length;
    stats.keptWhole += accepted.length - wantCompleted.length;
    stats.refused += refusedLines.size;
  }
  assert.ok(stats.completed > 0 && stats.keptWhole > 0, `the generator reaches both outcomes ${JSON.stringify(stats)}`);
});
