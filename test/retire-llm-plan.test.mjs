// Fix retire-lane-llm-speedup — `retire.mjs plan <assunto> <arquivo>`: AC-5 (the lines of the picker's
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
const OUTRO = 'server/src/outro/outro.spec.ts';
const PIX = 'server/src/pix/pix.service.spec.ts';
const HARNESS = 'server/src/demo/demo.harness.ts';
const PIX_HARNESS = 'server/src/pix/pix.harness.ts';
const OTHER_SUBJECT = 'server/src/demo/outro';
const FEATURE_TARGET = 'server/src/demo/**';

const enc = (s) => retire.encodeCodeSpan(s);
const K = (file, title) => `${enc(file)} › ${enc(title)}`;
const T = (name) => `DemoService ${name}`;
const DOIS = T('soma dois valores');
const TRES = T('soma três valores');
const UM = T('soma um valor');
const ZERO = T('soma zero');

function demoSpec({ dupZero = false } = {}) {
  const its = ['soma dois valores', 'soma três valores', 'soma um valor', 'soma zero', ...(dupZero ? ['soma zero'] : []), 'soma › caso · zero', 'recusa outra conta'].map(
    (n) => `  it('${n}', () => {});\n`,
  );
  return `import { soma } from './demo.service';\ndescribe('DemoService', () => {\n${its.join('')}  it("lê \`x\`", () => {});\n});\n`;
}
const specOf = (name, ...its) => `import { x } from './${name}';\ndescribe('${name}', () => {\n${its.map((n) => `  it('${n}', () => {});\n`).join('')}});\n`;

function treeFiles({ dupZero = false } = {}) {
  return {
    [DEMO]: demoSpec({ dupZero }),
    [EXTRA]: `import { soma } from './demo.service';\ndescribe('DemoExtra', () => {\n  it('a', () => {});\n  it('b', () => {});\n  it('c', () => {});\n});\n`,
    [TEXT]: "import { readFileSync } from 'node:fs';\nconst text = readFileSync('src/demo/demo.service.ts', 'utf8');\ndescribe('DemoText', () => {\n  it('lê', () => {});\n});\n",
    [HARNESS]: 'export const preparo = () => 1;\n',
    'server/src/demo/outro.service.spec.ts': "describe('Outro', () => {\n  it('faz', () => {});\n  it('faz mais', () => {});\n  it('faz tudo', () => {});\n});\n",
    [OUTRO]: "describe('Outro', () => {\n  it('faz', () => {});\n  it('faz mais', () => {});\n});\n",
    'server/src/outro/outro.ts': 'export const o = 1;\n',
    [PIX]: "import { pix } from './pix.service';\ndescribe('PixService', () => {\n  it('soma', () => {});\n  it('soma dois', () => {});\n});\n",
    'server/src/pix/pix.service.ts': 'export const pix = 1;\n',
    [PIX_HARNESS]: 'export const preparoPix = () => 1;\n',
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

const FRONT = '---\ntype: Retire\ntitle: "Limpa demo"\ndescription: "fixture"\ntimestamp: 2026-11-23T14:14:30Z\n---\n';
function docText({ pre = [], oldFlow = false } = {}) {
  return [
    FRONT + '# Retire: Limpa demo',
    '',
    ...(oldFlow ? ['## Escopo da aposentadoria', '', 'Alvo: `server/src/demo/**`', '', '- **L-1** — server · 5 min · `server/src/demo/demo`', ''] : []),
    '## Especificações',
    '',
    ...(pre.length ? [...pre, ''] : []),
    '## Plano publicado',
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
const withPrint = (fp, ...lines) => [`impressão: ${fp}`, ...lines];

// ------------------------------------------------------------------ cell readers

const frags = (cell) => [...String(cell).matchAll(/`([^`]+)`/g)].map((m) => m[1]);
const unspan = (cell) => String(cell).trim().replace(/^`/, '').replace(/`$/, '').replaceAll('\\`', '`');
const rowOf = (ac, ex) => specRows(SLUG, ac).find((r) => r.ex === ex);

// "`impressão: <atual>` + `<linha>`" → the picker's line.
const pickerLineOf = (cell) => unspan(String(cell).match(/ \+ (`.*`)$/s)[1]);

// "`added` = [`P-1`] · …" / "`added` com 2 ids" / "2 ids" / "1 id" / "nenhuma" → { ids } | { count }.
function wantAdded(cell) {
  const text = String(cell).split(' · ').find((p) => /added|ids?$|nenhuma/.test(p)) ?? String(cell);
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

const A_DOC = unspan(rowOf('AC-5', 'a')['esperado: doc']);

for (const row of specRows('retire-lane-llm-speedup', 'AC-5')) {
  test(`${SLUG} AC-5.${row.ex}: ${row['doc antes']}`, async () => {
    const wantOut = row['esperado: saída'];
    const aLine = pickerLineOf(rowOf('AC-5', 'a')['arquivo do escolhedor']);
    let subject = SUBJECT;
    let opts = {};
    let lines;
    let eol = '\n';
    let bom = false;
    const oldLine = (id, g = null, file = OUTRO, title = 'Outro faz') =>
      g ? `- **${id}** — fundir G-${g} · ${K(file, title)} · mesmo ramo, outro dado · coberto por G-${g} · achado · risco: não` : `- **${id}** — apagar · ${K(file, title)} · duplicado · coberto por ${K(OUTRO, 'Outro faz mais')} · achado · risco: não`;
    switch (row.ex) {
      case 'b':
        opts = { pre: [oldLine('P-1'), oldLine('P-2', null, OUTRO, 'Outro faz mais')] };
        break;
      case 'c':
        opts = { docs: { 'docs/features/x.md': `# Doc\n\n## Candidatos a aposentar\n\n- ${K(DEMO, DOIS)} — duplicado\n\n## Outra seção\n\ntexto\n` } };
        break;
      case 'd':
        opts = { pre: [oldLine('P-1', 1, OUTRO, 'Outro faz'), oldLine('P-2', 1, OUTRO, 'Outro faz mais')] };
        break;
      case 'f':
        subject = 'server/src/pix/pix';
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
        [SUBJECT]: [apagarLine(DEMO, DOIS, 'duplicado', K(DEMO, TRES)), apagarLine(DEMO, UM, 'subsumido', K(DEMO, TRES))],
        [OTHER_SUBJECT]: [
          apagarLine('server/src/demo/outro.service.spec.ts', 'Outro faz', 'duplicado', K('server/src/demo/outro.service.spec.ts', 'Outro faz tudo')),
          apagarLine('server/src/demo/outro.service.spec.ts', 'Outro faz mais', 'duplicado', K('server/src/demo/outro.service.spec.ts', 'Outro faz tudo')),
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
        lines = [unspan(row['arquivo do escolhedor'])];
        break;
      case 'f':
        lines = [apagarLine(PIX, 'PixService soma', 'duplicado', K(PIX, 'PixService soma dois'))];
        break;
      case 'g':
        lines = [];
        break;
      case 'i': {
        const title = String(row['arquivo do escolhedor']).match(/`` (.+?) ``/)[1];
        lines = [apagarLine(DEMO, title, 'duplicado', K(DEMO, TRES))];
        break;
      }
      case 'k':
        lines = [aLine.replace(' · duplicado · ', ' · parecido · ')];
        break;
      case 'l': {
        const title = frags(row['arquivo do escolhedor']).find((f) => f.startsWith('DemoService'));
        lines = [apagarLine(DEMO, title, 'duplicado', K(DEMO, TRES))];
        break;
      }
      case 'm':
        lines = [fundirLine(1, DEMO, T('recusa outra conta')), fundirLine(1, DEMO, DOIS)];
        break;
      case 'n':
        lines = [`- harness ${enc(PIX_HARNESS)} · ${enc(DEMO)} · preparo repetido`];
        break;
      case 'd':
        lines = [fundirLine(1, DEMO, DOIS), fundirLine(1, DEMO, TRES)];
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
    const cell = row['esperado: doc'];
    if (row.ex === 'a' || row.ex === 'j') assert.ok(doc.split('\n').includes(A_DOC), `the exact line of the spec in the doc:\n${doc}`);
    if (row.ex === 'b') assert.ok(docLineOf(doc, 'P-3'), 'new line numbered P-3');
    if (row.ex === 'c') assert.ok(docLineOf(doc, 'P-1').includes('· indicado ·'), docLineOf(doc, 'P-1'));
    if (row.ex === 'd') {
      const [g, c] = frags(cell);
      for (const id of got.json.added) {
        const line = docLineOf(doc, id);
        assert.ok(line.includes(`fundir ${g.replace(/^fundir /, '')}`) && line.includes(c), line);
      }
      assert.equal((doc.match(new RegExp(`coberto por ${c.replace('coberto por ', '')}`, 'g')) ?? []).length, 2);
    }
    if (row.ex === 'e') assert.ok(doc.includes(unspan(cell)), `${unspan(cell)} in\n${doc}`);
    if (row.ex === 'f' || row.ex === 'm' || row.ex === 'n') {
      for (const id of got.json.added) assert.ok(docLineOf(doc, id).includes('risco: sim'), docLineOf(doc, id));
    }
    if (row.ex === 'g') {
      assert.deepEqual(idsOfDoc(doc), []);
      assert.equal(JSON.parse(readEvidence(root)).subjects[subject].accepted, 0);
    }
    if (row.ex === 'i' || row.ex === 'l') {
      const title = row.ex === 'i' ? String(row['arquivo do escolhedor']).match(/`` (.+?) ``/)[1] : frags(row['arquivo do escolhedor']).find((f) => f.startsWith('DemoService'));
      const parsed = retire.parsePlan(doc);
      assert.equal(parsed.entries[0]?.title, title);
      assert.equal(retire.decodeCodeSpan(retire.encodeCodeSpan(title)), title);
    }
    const ev = JSON.parse(readEvidence(root));
    assert.equal(ev.subjects[subject].fingerprint, subjectFp, 'evidence keeps the fingerprint');
    assert.equal(ev.subjects[subject].accepted, got.json.added.length);
  });
}

function apagarLine(file, title, motivo, cover) {
  return `- apagar · ${K(file, title)} · ${motivo}${cover === null ? '' : ` · coberto por ${cover}`}`;
}
function fundirLine(g, file, title, motivo = 'mesmo ramo, outro dado', cover = `G-${g}`) {
  return `- fundir G-${g} · ${K(file, title)} · ${motivo} · coberto por ${cover}`;
}

// ------------------------------------------------------------------ AC-6

const LINE2 = apagarLine(DEMO, DOIS, 'duplicado', K(DEMO, TRES));
const LINE4 = apagarLine(DEMO, UM, 'subsumido', K(DEMO, TRES));
const GOOD3 = apagarLine(DEMO, ZERO, 'duplicado', K(DEMO, TRES));

function line3Of(ex, fp) {
  switch (ex) {
    case 'a':
      return apagarLine(DEMO, T('não existe'), 'duplicado', K(DEMO, TRES));
    case 'b':
      return apagarLine(DEMO, ZERO, 'duplicado', K(DEMO, T('soma quatro valores')));
    case 'c':
      return apagarLine(DEMO, ZERO, 'duplicado', K(OUTRO, 'Outro faz'));
    case 'd':
      return apagarLine(OUTRO, 'Outro faz', 'duplicado', K(DEMO, TRES));
    case 'e':
      return apagarLine(DEMO, ZERO, 'parecido', K(DEMO, TRES));
    case 'f':
      return apagarLine(DEMO, ZERO, 'mesmo ramo, outro dado', K(DEMO, TRES));
    case 'g':
      return `- fundir G-1 · ${K(DEMO, ZERO)} · duplicado · coberto por G-1`;
    case 'h':
      return apagarLine(TEXT, 'DemoText lê', 'duplicado', K(DEMO, TRES));
    case 'i':
      return apagarLine(DBSPEC, 'DemoDb grava', 'duplicado', K(DEMO, TRES));
    case 'j':
      return apagarLine(DEMO, ZERO, 'duplicado', null);
    case 'k':
      return apagarLine(DEMO, DOIS, 'duplicado', K(DEMO, TRES));
    case 'l':
      return fundirLine(1, EXTRA, 'DemoExtra a');
    case 'm':
      return apagarLine(DEMO, ZERO, 'duplicado', K(DEMO, ZERO));
    case 'n':
      return `- harness ${enc(EXTRA)} · ${enc(DEMO)} · preparo repetido`;
    case 'o':
      return `- apagar · ${K(DEMO, ZERO)} · duplicado · porque sim · coberto por ${K(DEMO, TRES)}`;
    case 'p':
      return fundirLine(1, EXTRA, 'DemoExtra a', 'mesmo ramo, outro dado', K(DEMO, TRES));
    case 'q':
      return fundirLine(1, EXTRA, 'DemoExtra a', 'mesmo ramo, outro dado', 'G-2');
    case 'r':
      return `- harness ${enc(HARNESS)} · ${enc(DEMO)} · preparo repetido · coberto por ${K(DEMO, TRES)}`;
    case 's':
      return apagarLine(DEMO, ZERO, 'duplicado', 'G-1');
    case 't':
      return apagarLine(DEMO, ZERO, 'duplicado', K(DEMO, TRES));
    case 'u':
      return apagarLine(DEMO, UM.replace('um valor', 'três valores'), 'duplicado', K(DEMO, ZERO));
    case 'v':
      return `- apagar · ${enc(DEMO)} › ${enc('')} · duplicado · coberto por ${K(DEMO, TRES)}`;
    case 'w':
      return fundirLine(1, EXTRA, 'DemoExtra a');
    case 'x':
      return apagarLine(DEMO, T('não existe'), 'parecido', K(DEMO, TRES));
    case 'y':
      return `impressão: ${fp}`;
    default:
      throw new Error(`AC-6.${ex}: no setup`);
  }
}

for (const row of specRows('retire-lane-llm-speedup', 'AC-6')) {
  test(`${SLUG} AC-6.${row.ex}: ${row[Object.keys(row).find((k) => k.startsWith('linha 3'))]}`, () => {
    const { root, fp } = itemRepo({ dupZero: row.ex === 't' || row.ex === 'u' });
    let line3 = line3Of(row.ex, fp[SUBJECT]);
    let line4 = LINE4;
    let line2 = LINE2;
    if (row.ex === 'w') line4 = fundirLine(1, DEMO, UM);
    if (row.ex === 'u') {
      // the cover is the duplicated title; the candidate stays a real, unique test
      line3 = apagarLine(DEMO, UM.replace('um valor', 'três valores'), 'duplicado', K(DEMO, ZERO));
      line4 = apagarLine(DEMO, UM, 'subsumido', K(DEMO, TRES));
    }
    const got = plan(root, SUBJECT, pickerFile(withPrint(fp[SUBJECT], line2, line3, line4)));
    assert.equal(got.status, 0, got.text);
    assertAdded(got.json, wantAdded(row['esperado: `added`']), `AC-6.${row.ex}`);
    assert.deepEqual([...got.json.refused].sort(byLine), wantRefused(row['esperado: `refused`']).sort(byLine));
    assert.equal(idsOfDoc(readDoc(root)).length, got.json.added.length, 'every added id is a line of the doc');
  });
}

// ------------------------------------------------------------------ AC-7

const A7 = {
  a: [apagarLine(DEMO, DOIS, 'duplicado', K(DEMO, TRES)), apagarLine(DEMO, TRES, 'duplicado', K(DEMO, ZERO))],
  c: [apagarLine(DEMO, DOIS, 'duplicado', K(DEMO, TRES)), fundirLine(1, DEMO, TRES), fundirLine(1, DEMO, ZERO)],
  d: [apagarLine(DEMO, DOIS, 'duplicado', K(DEMO, TRES)), apagarLine(DEMO, ZERO, 'duplicado', K(DEMO, TRES))],
};
A7.b = [...A7.a].reverse();

// "2 e 3 `x` · 4 `y`" / "as duas, `x`" → [{ line, reason }]
function wantRefused7(cell) {
  const text = String(cell);
  if (text === 'nenhuma') return [];
  return text.split(' · ').flatMap((seg) => {
    const reason = seg.match(/`([^`]+)`/)[1];
    const lines = /^as duas/.test(seg) ? [2, 3] : (seg.match(/^[\d e]+/)[0].match(/\d+/g) ?? []).map(Number);
    return lines.map((line) => ({ line, reason }));
  });
}

for (const row of specRows('retire-lane-llm-speedup', 'AC-7')) {
  test(`${SLUG} AC-7.${row.ex}: ${row[Object.keys(row).find((k) => k.startsWith('linhas do arquivo'))]}`, () => {
    const { root, fp } = itemRepo();
    const got = plan(root, SUBJECT, pickerFile(withPrint(fp[SUBJECT], ...A7[row.ex])));
    assert.equal(got.status, 0, got.text);
    const accepted = String(row['esperado: aceitas']);
    assertAdded(got.json, accepted === 'nenhuma' ? { ids: [] } : { count: (accepted.match(/\d+/g) ?? []).length }, `AC-7.${row.ex}`);
    assert.deepEqual([...got.json.refused].sort(byLine), wantRefused7(row['esperado: recusadas']).sort(byLine));
    assert.equal(idsOfDoc(readDoc(root)).length, got.json.added.length);
  });
}

// ------------------------------------------------------------------ AC-8

const GOOD = (fp) => withPrint(fp, apagarLine(DEMO, DOIS, 'duplicado', K(DEMO, TRES)));
const exitOf = (cell) => Number(String(cell).match(/^exit (\d)/)[1]);

function deadPidLock(root) {
  const dead = spawnSync(process.execPath, ['-e', '']).pid;
  const lock = join(root, `${EVIDENCE_REL}.lock`);
  mkdirSync(lock, { recursive: true });
  writeFileSync(join(lock, 'owner.json'), JSON.stringify({ pid: dead, pidStart: '1' }));
}

for (const row of specRows('retire-lane-llm-speedup', 'AC-8')) {
  test(`${SLUG} AC-8.${row.ex}: ${row['situação']}`, async () => {
    const want = row['esperado: saída'];
    const message = frags(want)[0];
    const ex = row.ex;
    const { root, fp } = itemRepo({ oldFlow: ex === 'g', stage: ex === 'e' || ex === 'n' ? 'tests' : 'specs' });
    const print = fp[SUBJECT];
    const good = pickerFile(GOOD(print));
    const docCell = row['esperado: doc e evidência'];
    const unchanged = (before) => {
      if (docCell === 'iguais') assert.deepEqual(snapshot(root), before, 'doc and evidence untouched');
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
        refusal(plan(root, SUBJECT, pickerFile([apagarLine(DEMO, DOIS, 'duplicado', K(DEMO, TRES))])), before);
        break;
      case 'm':
        refusal(plan(root, SUBJECT, pickerFile([apagarLine(DEMO, DOIS, 'duplicado', K(DEMO, TRES)), `impressão: ${print}`])), before);
        break;
      case 'c':
        refusal(plan(root, 'server/src/outro/outro', pickerFile(withPrint('a'.repeat(64), apagarLine(OUTRO, 'Outro faz', 'duplicado', K(OUTRO, 'Outro faz mais'))))), before);
        break;
      case 'd':
      case 'l': {
        const lines =
          ex === 'd'
            ? [apagarLine(DEMO, DOIS, 'duplicado', K(DEMO, TRES))]
            : [apagarLine(DEMO, T('não existe'), 'duplicado', K(DEMO, TRES)), apagarLine(DEMO, T('também não existe'), 'duplicado', K(DEMO, TRES))];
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
        refusal(plan(root, SUBJECT, join(tempDir(), 'nao-existe.txt')), before);
        break;
      case 'g':
        refusal(plan(root, SUBJECT, good), before);
        break;
      case 'h': {
        const got = runRetire(root, ['plan']);
        assert.equal(got.status, 2, got.text);
        assert.match(got.stderr, /uso: node \.claude\/hooks\/retire\.mjs/);
        assert.ok(got.stderr.includes('plan <assunto> <arquivo>'), `the usage line names plan: ${got.stderr}`);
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
  { key: DOIS, line: apagarLine(DEMO, DOIS, 'duplicado', K(DEMO, TRES)) },
  { key: UM, line: apagarLine(DEMO, UM, 'subsumido', K(DEMO, TRES)) },
  { key: ZERO, line: apagarLine(DEMO, ZERO, 'duplicado', K(DEMO, DOIS)) },
  { key: 'DemoExtra a', line: fundirLine(1, EXTRA, 'DemoExtra a') },
  { key: 'DemoExtra b', line: fundirLine(1, EXTRA, 'DemoExtra b') },
  { key: 'DemoExtra c', line: apagarLine(EXTRA, 'DemoExtra c', 'duplicado', K(DEMO, TRES)) },
  { key: T('não existe'), line: apagarLine(DEMO, T('não existe'), 'duplicado', K(DEMO, TRES)) },
  { key: TRES, line: apagarLine(DEMO, TRES, 'parecido', K(DEMO, UM)) },
  { key: 'DemoText lê', line: apagarLine(TEXT, 'DemoText lê', 'duplicado', K(DEMO, TRES)) },
  { key: 'DemoDb grava', line: apagarLine(DBSPEC, 'DemoDb grava', 'duplicado', K(DEMO, TRES)) },
  { key: T('recusa outra conta'), line: apagarLine(DEMO, T('recusa outra conta'), 'duplicado', K(DEMO, T('recusa outra conta'))) },
  { key: 'x1', line: fundirLine(2, DEMO, T('soma › caso · zero')) },
  { key: 'x2', line: fundirLine(2, EXTRA, 'DemoExtra c') },
  { key: 'h1', line: fundirLine(3, DEMO, T('lê `x`')) },
];
const normalize = (s) => s.replace(/G-\d+/g, 'G-x').replace(/linha \d+/g, 'linha n');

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
    const text = [`impressão: ${fp[SUBJECT]}`, ...lines].join('\n') + '\n';
    const file = pickerFile([`impressão: ${fp[SUBJECT]}`, ...lines]);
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
// hold an `it(...)`) holds no test of the subject: `parsePlan` refuses it as `não é arquivo de teste`,
// so `plan` refuses it first, at the place of `teste não existe` (or `cobertura não existe`) in the order.
const NOT_TEST = 'server/src/demo/demo.helper.ts';
const NOT_TEST_TEXT = "describe('Helper', () => { it('faz', () => {}); });\n";

test(`${SLUG} AC-6 a line whose file field names no test file is refused at plan time with teste não existe`, () => {
  const cases = [
    { bad: `- harness ${enc(HARNESS)} · ${enc('server/src/demo/demo.service.ts')} · preparo repetido`, reason: 'teste não existe' },
    { bad: `- harness ${enc(HARNESS)} · ${enc(HARNESS)} · preparo repetido`, reason: 'teste não existe' },
    { bad: apagarLine(NOT_TEST, 'Helper faz', 'duplicado', K(DEMO, TRES)), reason: 'teste não existe' },
    { bad: apagarLine(DEMO, ZERO, 'duplicado', K(NOT_TEST, 'Helper faz')), reason: 'cobertura não existe' },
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
// line on it is `fora do assunto` (else `plan-question` refuses it as `fora do alvo` and the subject
// cannot be read again, AC-8.l); a cover on it is `cobertura em outro assunto`, as is a cover in a
// db-spec of the subject's name, which the coverage never runs either. Every accepted line stands on
// files `subjects` lists.
const DBSPEC_TEXT = "describe('DemoDb', () => {\n  it('grava', () => {});\n});\n";

function assertOnListedFiles(root, doc) {
  const listed = runRetire(root, ['subjects']).json?.subjects?.find((s) => s.subject === SUBJECT)?.tests;
  assert.ok(Array.isArray(listed), 'subjects lists the subject');
  for (const e of retire.parsePlan(doc).entries) {
    assert.ok(listed.includes(e.file), `${e.id} on ${e.file}, listed ${JSON.stringify(listed)}`);
    for (const c of e.covers) assert.ok(listed.includes(c.split(' › ')[0]), `${e.id} covered by ${c}, listed ${JSON.stringify(listed)}`);
  }
}

test('retire-lane-llm-speedup AC-6 a candidate or harness line on a same-name test file outside a narrow target is refused with fora do assunto', () => {
  const cases = [
    apagarLine(EXTRA, 'DemoExtra a', 'duplicado', K(EXTRA, 'DemoExtra b')),
    fundirLine(1, EXTRA, 'DemoExtra a'),
    `- harness ${enc(HARNESS)} · ${enc(EXTRA)} · preparo repetido`,
  ];
  for (const bad of cases) {
    const { root, fp } = itemRepo({ target: DEMO });
    const got = plan(root, SUBJECT, pickerFile(withPrint(fp[SUBJECT], LINE2, bad, LINE4)));
    assert.equal(got.status, 0, got.text);
    assert.deepEqual(got.json?.refused, [{ line: 3, reason: 'fora do assunto' }], `${bad}: ${got.stdout}`);
    assert.equal(got.json.added.length, 2, `${bad}: ${got.stdout}`);
    const doc = readDoc(root);
    assert.ok(!doc.includes(enc(EXTRA)), `the refused line stays out of the doc:\n${doc}`);
    assertOnListedFiles(root, doc);
  }
});

test('retire-lane-llm-speedup AC-6 a cover in a test file the subject listing does not hold is refused with cobertura em outro assunto', () => {
  const cases = [
    { opts: { target: DEMO }, bad: apagarLine(DEMO, ZERO, 'duplicado', K(EXTRA, 'DemoExtra a')) },
    { opts: { target: DEMO }, bad: apagarLine(DEMO, ZERO, 'subsumido', `${K(DEMO, TRES)}, ${K(EXTRA, 'DemoExtra b')}`) },
    { opts: { files: { [DBSPEC]: DBSPEC_TEXT } }, bad: apagarLine(DEMO, ZERO, 'duplicado', K(DBSPEC, 'DemoDb grava')) },
  ];
  for (const { opts, bad } of cases) {
    const { root, fp } = itemRepo(opts);
    const got = plan(root, SUBJECT, pickerFile(withPrint(fp[SUBJECT], LINE2, bad, LINE4)));
    assert.equal(got.status, 0, got.text);
    assert.deepEqual(got.json?.refused, [{ line: 3, reason: 'cobertura em outro assunto' }], `${bad}: ${got.stdout}`);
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
const ptSource = (tests, { prelude = '' } = {}) => `import { soma } from './demo.service';\n${prelude}${tests.map((t) => ptEmit(t)).join('\n')}\n`;

const PT_D = ptLit('DemoService', 'soma dois valores');
const PT_O = ptLit('OutroService', 'soma dois valores');
const PT_TRES = ptLit('DemoService', 'soma três valores');
const PT_DEEP = ptLit('DemoService', 'soma', 'dois valores');

const PT_AC1_TESTS = {
  a: [PT_D],
  b: [PT_DEEP],
  c: [PT_DEEP],
  d: [PT_D],
  e: [ptLit('soma dois valores'), PT_D],
  f: [PT_D, PT_O],
  g: [PT_D, PT_O],
  h: [PT_DEEP, PT_O],
  i: [PT_D, PT_D],
  j: [PT_D, PT_D],
  k: [PT_D],
  l: [PT_D],
  m: [ptLit('DemoService soma', 'dois valores')],
  n: [ptLit('DemoService soma', 'dois valores')],
  o: [PT_DEEP],
  p: [PT_DEEP],
  q: [PT_D],
  r: [PT_D],
  s: [ptEachIt('DemoService', 'soma fixa')],
  t: [ptEachIt('DemoService', 'soma fixa')],
  u: [PT_D, ptEachIt('OutroService', 'soma dois valores')],
  v: [ptTplIt('DemoService', 'soma ${n} valores')],
  w: [ptLit('DemoService', 'soma 2 valores'), ptTplIt('OutroService', 'soma ${n} valores')],
  x: [ptEachDescribe('DemoService', 'soma dois valores')],
  y: [ptLit('DemoService', 'lê `x`')],
  z: [ptLit('DemoService', 'lê `x`')],
};

// A cell holding one span written the way `encodeCodeSpan` writes it: ``lê `x` `` escrito como ...
const ptSpanTitle = (cell) => {
  const m = String(cell).match(/^``\s*(.+?)\s*`` escrito/s);
  return m ? m[1] : unspan(cell);
};
const ptWantRefusal = (cell) => (String(cell).trim() === '—' ? null : frags(cell)[0]);
const PT_ESCAPED_X = '`lê\\`x\\``'; // "lê, crase, x, crase, with \ before each crase and a crase each side"

function ptCandidateTitle(ex, cell) {
  if (ex === 'q') return '   ';
  if (ex === 'r') return '';
  if (ex === 'y') return ptSpanTitle(cell);
  return unspan(cell);
}

for (const row of specRows('retire-picker-titulo-completo', 'AC-1')) {
  test(`retire-picker-titulo-completo AC-1.${row.ex}: ${row['testes do arquivo']} · ${row['título do candidato']}`, () => {
    const ex = row.ex;
    const prelude = ex === 'v' || ex === 'w' ? 'const n = 2;\n' : '';
    const source = ptSource([...PT_AC1_TESTS[ex], PT_TRES], { prelude });
    const { root, fp } = itemRepo({ files: { [DEMO]: source } });
    const title = ptCandidateTitle(ex, row['título do candidato']);
    const candidateKey = ex === 'z' ? `${enc(DEMO)} › ${PT_ESCAPED_X}` : ex === 'r' ? `${enc(DEMO)} › \`\`` : K(DEMO, title);
    const line = `- apagar · ${candidateKey} · duplicado · coberto por ${K(DEMO, TRES)}`;
    const got = plan(root, SUBJECT, pickerFile(withPrint(fp[SUBJECT], line)));
    assert.equal(got.status, 0, got.text);
    const refusal = ptWantRefusal(row['esperado: recusa']);
    if (refusal) {
      assert.deepEqual(got.json?.added, [], got.stdout);
      assert.deepEqual(got.json?.refused, [{ line: 2, reason: refusal }], got.stdout);
      assert.deepEqual(idsOfDoc(readDoc(root)), []);
      return;
    }
    const written = ptSpanTitle(row['esperado: título gravado']);
    assert.deepEqual(got.json?.refused, [], got.stdout);
    assert.deepEqual(got.json?.added, ['P-1'], got.stdout);
    const doc = readDoc(root);
    assert.ok(docLineOf(doc, 'P-1').includes(`apagar · ${K(DEMO, written)} · `), `the whole name on the line:\n${docLineOf(doc, 'P-1')}`);
    assert.equal(retire.parsePlan(doc).entries[0]?.title, written);
    assert.equal(retire.decodeCodeSpan(retire.encodeCodeSpan(written)), written);
  });
}

const PT_AC2_TESTS = {
  a: [PT_TRES],
  b: [PT_TRES, ptLit('DemoService', 'soma quatro valores')],
  c: [PT_TRES, ptLit('OutroService', 'soma três valores')],
  d: [PT_TRES],
  e: [ptLit('DemoService', 'lê `x`')],
  f: [PT_TRES, ptLit('OutroService', 'soma três valores')],
  g: [PT_TRES, PT_TRES, PT_O],
  h: [PT_TRES, ptLit('OutroService', 'soma três valores')],
  i: [],
  j: [PT_TRES],
  k: [PT_TRES],
  l: [PT_TRES],
};
const PT_OUTRO_FILE = 'server/src/outro/outro.service.spec.ts';

for (const row of specRows('retire-picker-titulo-completo', 'AC-2')) {
  test(`retire-picker-titulo-completo AC-2.${row.ex}: ${row['cobertura']} · ${row['esperado: recusa']}`, () => {
    const ex = row.ex;
    const coverCell = row['cobertura'];
    const candidate = unspan(frags(row['candidato'])[0]);
    const base = ptSource([PT_D, ...PT_AC2_TESTS[ex]]);
    const source = ex === 'j' ? `${base}const rows = specRows('retire-picker-titulo-completo', 'AC-1');\n` : base;
    const files = { [DEMO]: source };
    if (ex === 'i') files[PT_OUTRO_FILE] = ptSource([ptLit('OutroService', 'conta itens')]);
    const { root, fp } = itemRepo({ files });
    let keys;
    if (ex === 'e') keys = [`${enc(DEMO)} › ${PT_ESCAPED_X}`];
    else if (ex === 'i') keys = [K(PT_OUTRO_FILE, frags(coverCell)[0])];
    else keys = frags(coverCell).map((c) => K(DEMO, c));
    const line = `- apagar · ${K(DEMO, candidate)} · duplicado · coberto por ${keys.join(', ')}`;
    const got = plan(root, SUBJECT, pickerFile(withPrint(fp[SUBJECT], line)));
    assert.equal(got.status, 0, got.text);
    const refusal = ptWantRefusal(row['esperado: recusa']);
    if (refusal) {
      assert.deepEqual(got.json?.added, [], got.stdout);
      assert.deepEqual(got.json?.refused, [{ line: 2, reason: refusal }], got.stdout);
      assert.deepEqual(idsOfDoc(readDoc(root)), []);
      return;
    }
    assert.deepEqual(got.json?.refused, [], got.stdout);
    assert.deepEqual(got.json?.added, ['P-1'], got.stdout);
    const wanted = frags(row['esperado: cobertura gravada']);
    const twice = /duas vezes/.test(row['esperado: cobertura gravada']);
    const written = wanted.flatMap((t) => (twice ? [t, t] : [t])).map((t) => K(DEMO, t));
    const doc = readDoc(root);
    assert.ok(docLineOf(doc, 'P-1').includes(`coberto por ${written.join(', ')} · `), `the whole covers on the line:\n${docLineOf(doc, 'P-1')}`);
  });
}

// ------------------------------------------------------------------ R-1 (property, seeded)

const PT_WORDS = ['soma', 'dois valores', 'três', 'a b', 'x', 'soma dois', 'valores'];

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
      return t.it ? { title: 'raiz', each: false, children: [t] } : t;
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
// The picker lines come from the row's "linhas do picker" cell: `linha N ...` segments joined by `; `.

const PT_QUATRO = ptLit('DemoService', 'soma quatro valores');
const PT_CINCO = ptLit('DemoService', 'soma cinco valores');
const PT_SEIS = ptLit('DemoService', 'soma seis valores');
const PT_FIXTURE = 'server/src/demo/demo.fixture.ts';

// One segment ("linha 3 `t` coberto por `c`" / "linha 2 `fundir G-1` · `t` · `m` · coberto por `G-1`" /
// "linha 2 `harness` `f` · `s` · `m`" / "linha 3 igual, com `t`" — the previous segment's line with
// title `t`) → { n, text, f }.
function ptPickerLine(segment, prev) {
  const n = Number(segment.match(/^linha (\d+) /)[1]);
  let f = frags(segment);
  if (/^linha \d+ igual, com /.test(segment)) f = prev[0].startsWith('fundir ') ? [prev[0], f[0], ...prev.slice(2)] : [f[0], ...prev.slice(1)];
  if (f[0] === 'harness') return { n, f, text: `- harness ${enc(f[1])} · ${enc(f[2])} · ${f[3]}` };
  if (f[0].startsWith('fundir ')) return { n, f, text: `- ${f[0]} · ${K(DEMO, f[1])} · ${f[2]} · coberto por ${f[3]}` };
  return { n, f, text: `- apagar · ${K(DEMO, f[0])} · duplicado · coberto por ${f.slice(1).map((c) => K(DEMO, c)).join(', ')}` };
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

const PT_AC3_FILES = (ex) => {
  const tests = [PT_D, PT_TRES, PT_QUATRO];
  if (ex === 'g') return { [DEMO]: ptSource([ptLit('DemoService', 'outra conta', 'soma dois valores'), PT_TRES, PT_QUATRO]) };
  return { [DEMO]: ptSource(tests) };
};

for (const row of specRows('retire-picker-titulo-completo', 'AC-3')) {
  test(`retire-picker-titulo-completo AC-3.${row.ex}: ${row['linhas do picker']} · ${row['esperado']}`, () => {
    const ex = row.ex;
    const lines = ptPickerLines(row['linhas do picker']);
    let docs = {};
    if (ex === 'd' || ex === 'e') {
      const nominated = frags(row['estado']).at(-1);
      docs = { 'docs/fixes/2026-11-01-demo.md': `# Doc\n\n## Candidatos a aposentar\n\n- ${K(DEMO, nominated)} — duplicado\n\n## Outra seção\n\ntexto\n` };
    }
    const { root, got } = ptRun(PT_AC3_FILES(ex), lines, docs);
    const want = frags(row['esperado']);
    const doc = readDoc(root);
    if (ex === 'a' || ex === 'b') {
      assert.deepEqual(got.json?.refused, [{ line: 3, reason: want[0] }], got.stdout);
      assert.deepEqual(got.json?.added, ['P-1'], got.stdout);
      assert.ok(docLineOf(doc, 'P-1').includes(K(DEMO, 'DemoService soma dois valores')), docLineOf(doc, 'P-1'));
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
        assert.ok(l.includes(kind) && l.includes(K(DEMO, title)), `fundir line with the whole name:\n${l}`);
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

const PT_AC4_TESTS = [PT_D, PT_TRES, PT_QUATRO, PT_CINCO, PT_SEIS];
// "[2, 4]" / "[]" → numbers; `[{ line: 3, reason: "x" }]` → [{ line, reason }].
const ptNumbers = (cell) => [...String(cell).matchAll(/\d+/g)].map((m) => Number(m[0]));
const ptRefusedCell = (cell) => [...String(cell).matchAll(/line:\s*(\d+),\s*reason:\s*"([^"]+)"/g)].map((m) => ({ line: Number(m[1]), reason: m[2] }));

for (const row of specRows('retire-picker-titulo-completo', 'AC-4')) {
  test(`retire-picker-titulo-completo AC-4.${row.ex}: ${row['linhas do picker']} · ${row['esperado: `completed`']}`, () => {
    const ex = row.ex;
    const lines = ptPickerLines(row['linhas do picker']);
    const tests = ex === 'h' ? [...PT_AC4_TESTS, PT_O] : PT_AC4_TESTS;
    const files = { [DEMO]: ptSource(tests) };
    if (ex === 'd') files[PT_FIXTURE] = 'export const preparo = () => 1;\n';
    const { got } = ptRun(files, lines);
    assert.ok(got.json && Array.isArray(got.json.completed), `plan prints completed: ${got.stdout}`);
    assert.deepEqual(got.json.completed, ptNumbers(row['esperado: `completed`']), got.stdout);
    assert.deepEqual(got.json.refused, ptRefusedCell(row['esperado: `refused`']), got.stdout);
  });
}

for (const row of specRows('retire-picker-titulo-completo', 'AC-5')) {
  test(`retire-picker-titulo-completo AC-5.${row.ex}: ${row['arquivo do picker']} · ${row['o que se lê']}`, () => {
    const ex = row.ex;
    const empty = ex === 'c';
    const lines = empty ? [] : ptPickerLines(row['arquivo do picker'].replace('`impressão:` + ', ''));
    const { root, fp, got } = ptRun({ [DEMO]: ptSource(PT_AC4_TESTS) }, lines);
    const want = row['esperado'];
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
      assert.ok(!JSON.stringify(got.json.completed).includes(frags(row['o que se lê'])[0]), 'no title in completed');
      assert.deepEqual(got.json.completed, [2], 'the line is still counted by its number');
    }
  });
}

// ------------------------------------------------------------------ R-2 (property, seeded)

const PT_R2_SHORT = ['soma dois valores', 'soma três valores', 'soma quatro valores', 'soma cinco valores', 'soma seis valores', 'soma sete valores', 'valores'];
const PT_R2_FULL = PT_R2_SHORT.slice(0, 5).map((t) => `DemoService ${t}`);
const PT_R2_STRIP = / · (achado|indicado) · risco: (sim|não)$/;

test('retire-picker-titulo-completo R-2: completed is strictly increasing, inside the accepted lines, and holds the lines whose written title differs (seeded)', () => {
  const r = rng(23);
  const pick = (xs) => xs[Math.floor(r() * xs.length)];
  const title = () => (r() < 0.55 ? pick(PT_R2_SHORT) : pick(PT_R2_FULL));
  const stats = { completed: 0, keptWhole: 0, refused: 0 };
  for (let i = 0; i < 14; i++) {
    const count = 2 + Math.floor(r() * 4);
    const lines = Array.from({ length: count }, (_, k) => {
      const n = k + 2;
      if (r() < 0.3) return { n, text: `- fundir G-1 · ${K(DEMO, title())} · mesmo ramo, outro dado · coberto por G-1` };
      const covers = Array.from({ length: 1 + Math.floor(r() * 2) }, title).map((c) => K(DEMO, c));
      return { n, text: `- apagar · ${K(DEMO, title())} · duplicado · coberto por ${covers.join(', ')}` };
    });
    const { root, got } = ptRun({ [DEMO]: ptSource([...PT_AC4_TESTS, ptLit('DemoService', 'conta', 'soma sete valores')]) }, lines);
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
