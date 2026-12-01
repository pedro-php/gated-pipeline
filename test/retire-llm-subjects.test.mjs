// Fix retire-lane-llm-speedup — `retire.mjs subjects` (AC-1), `candidateRisk` (AC-2), `tenancyMatch`
// (AC-3, R-7), the `retire-picker` agent (AC-4) and the P-n plan line format of `parsePlan` (AC-9).
// Every AC with an example table is a runner over the approved rows
// (spec-rows/retire-lane-llm-speedup.json): setup the prose cannot give is keyed by the row's `ex`,
// every expected value is read from the row's cells.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/retire-llm-subjects.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeRepo, wf, write } from './test-kit.mjs';
import { retireDocPath, scopeSection, walkRetireTo } from './retire-lane-kit.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
// Namespace import: a name the module does not export yet is an assertion, not a SyntaxError.
const retire = await import('./retire.mjs');
const SLUG = 'retire-lane-llm-speedup';
const HERE = dirname(fileURLToPath(import.meta.url));

const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});
const tempRoot = () => {
  const d = mkdtempSync(join(tmpdir(), 'retire-llm-'));
  temps.push(d);
  return d;
};
const need = (name) => {
  assert.equal(typeof retire[name], 'function', `${name} is exported by retire.mjs`);
  return retire[name];
};
const frags = (cell) => [...String(cell).matchAll(/`([^`]+)`/g)].map((m) => m[1]);
const isEmptyCell = (cell) => String(cell).trim() === '[]';
const ENDS = (s) => s.slice(1, -1);

const DEMO_SPEC = 'server/src/demo/demo.service.spec.ts';
const DEMO_SRC = 'server/src/demo/demo.service.ts';
const DEMO_BODY = "import { soma } from './demo.service';\ndescribe('DemoService', () => {\n  it('soma dois valores', () => { soma(1, 2); });\n});\n";
const SRC_BODY = 'export const soma = (a: number, b: number) => a + b;\n';

// ------------------------------------------------------------------ AC-1

function subjectsFiles(ex) {
  const files = {
    [DEMO_SPEC]: DEMO_BODY,
    [DEMO_SRC]: SRC_BODY,
    'server/src/util/formata.ts': 'export const formata = (s: string) => s;\n',
    'server/src/outro/outro.ts': 'export const outro = 1;\n',
    'server/package.json': '{}\n',
    '.claude/test-harness.json': '{}\n',
    'docs/knowledge/pipeline.md': '# pipeline\n',
  };
  if (ex === 'b') files['server/src/demo/demo.extra.spec.ts'] = "import { formata } from '../util/formata';\ndescribe('Extra', () => { it('faz', () => { formata('a'); }); });\n";
  if (ex === 'c') files['server/src/demo/demo.db-spec.ts'] = "describe('DemoDb', () => { it('grava', () => {}); });\n";
  if (ex === 'h') files['server/src/demo/extra.db-spec.ts'] = "describe('ExtraDb', () => { it('grava', () => {}); });\n";
  return files;
}

function fakeDeps() {
  const calls = { runMutation: 0, runCoverage: 0, runTests: 0 };
  const count = (name) => async () => {
    calls[name] += 1;
    throw new Error(`${name} must not run`);
  };
  const deps = { ...retire.retireDeps, runMutation: count('runMutation'), runCoverage: count('runCoverage'), runTests: count('runTests') };
  return { deps, calls };
}

async function runSubjects(root, deps) {
  const run = need('retireCommand');
  return run(root, ['subjects'], deps);
}
const outputOf = (r) => `${r.stdout ?? ''}${r.stderr ?? ''}`;

async function subjectsFor(ex) {
  const { deps, calls } = fakeDeps();
  const state = { calls, deps, second: null };
  if (ex === 'i') {
    state.root = makeRepo(subjectsFiles('a'));
    temps.push(state.root);
    walkRetireTo(state.root, 'tests');
    state.first = await runSubjects(state.root, deps);
    return state;
  }
  state.root = makeRepo(subjectsFiles(ex));
  temps.push(state.root);
  const s = ex === 'g' ? wf(state.root, ['start', 'x', 'fix']) : wf(state.root, ['start', 'limpa-demo', 'retire', 'server/src/demo/**']);
  assert.equal(s.status, 0, `wf start: ${s.stderr}`);
  if (ex === 'f') write(state.root, retireDocPath(), scopeSection({ batches: [{ id: 'L-1', pkg: 'server', minutes: 5, subjects: ['server/src/demo/demo'] }] }));
  if (ex === 'j') rmSync(join(state.root, DEMO_SPEC));
  state.first = await runSubjects(state.root, deps);
  if (ex === 'd') {
    write(state.root, DEMO_SRC, `${SRC_BODY}// changed\n`);
    state.second = await runSubjects(state.root, deps);
  }
  if (ex === 'e') {
    write(state.root, 'server/src/outro/outro.ts', 'export const outro = 2;\n');
    state.second = await runSubjects(state.root, deps);
  }
  return state;
}

const listOf = (segments, name) => {
  const seg = segments.find((s) => s.startsWith(`\`${name}\` = `));
  return seg ? frags(seg).slice(1) : null;
};

for (const row of specRows('retire-lane-llm-speedup', 'AC-1')) {
  test(`${SLUG} AC-1.${row.ex}: ${String(row['árvore']).slice(0, 70)}`, async () => {
    const st = await subjectsFor(row.ex);
    const want = String(row['esperado: saída']);
    const segs = want.split(' · ');
    const code = Number(want.match(/exit (\d)/)?.[1] ?? 0);
    assert.equal(st.first.code, code, outputOf(st.first));
    assert.equal(st.calls.runMutation + st.calls.runCoverage + st.calls.runTests, Number(row['esperado: chamadas de `retireDeps`']));
    if (code !== 0) {
      assert.ok(outputOf(st.first).includes(frags(want)[0]), `message ${frags(want)[0]}`);
      return;
    }
    const out = JSON.parse(st.first.stdout);
    if (want.includes('{ subjects: [] }')) {
      assert.deepEqual(out, { subjects: [] });
      return;
    }
    if (/um assunto/.test(want)) {
      assert.equal(out.subjects.length, 1);
      const name = want.match(/um assunto(?: só)?,? `([^`]+)`/)?.[1];
      if (name) assert.equal(out.subjects[0].subject, name);
    }
    const one = out.subjects[0];
    const tests = listOf(segs, 'tests');
    if (tests) assert.deepEqual([...one.tests].sort(), [...tests].sort());
    const n = want.match(/com os (\d+) arquivos/)?.[1];
    if (n) assert.equal(one.tests.length, Number(n));
    const source = listOf(segs, 'source');
    if (source) assert.deepEqual([...one.source].sort(), [...source].sort());
    if (/64 hex/.test(want)) assert.match(one.fingerprint, /^[0-9a-f]{64}$/);
    for (const m of want.matchAll(/nenhum `([^`]+)`/g)) assert.ok(!out.subjects.some((s) => s.subject === m[1]), `no ${m[1]}`);
    if (/diferente/.test(want)) {
      const again = JSON.parse(st.second.stdout);
      assert.notEqual(again.subjects[0].fingerprint, one.fingerprint);
    } else if (/igual/.test(want)) {
      const again = JSON.parse(st.second.stdout);
      assert.equal(again.subjects[0].fingerprint, one.fingerprint);
    }
    if (/a mesma saída de a/.test(want)) {
      const a = await subjectsFor('a');
      assert.equal(st.first.stdout, a.first.stdout);
    }
  });
}

// ------------------------------------------------------------------ AC-2

const PIX_SERVICE = 'export const pix = 1;\n';
const bodyOf = (title, extra = '') => {
  const [d, ...rest] = title.split(' ');
  return `describe('${d}', () => {\n  it('${rest.join(' ')}', () => {${extra}});\n});\n`;
};

// Setup keyed by `ex`: { file, header, files, title | harness }. Titles and paths come from the row cells.
function riskSetup(ex, cell) {
  const spans = frags(cell);
  const title = spans.find((f) => /^(DemoService|PixService) /.test(f));
  const base = { [DEMO_SRC]: SRC_BODY, 'server/package.json': '{}\n' };
  const pix = { 'server/src/pix/pix.service.ts': PIX_SERVICE, 'server/src/pix/index.ts': "export * from './pix.service';\n" };
  const demo = (header, t = title, extra = '') => ({ file: DEMO_SPEC, title: t, files: { ...base, ...pix, [DEMO_SPEC]: `${header}${bodyOf(t ?? 'DemoService soma dois valores', extra)}` } });
  const harness = spans.find((f) => /\.harness\.ts$/.test(f));
  switch (ex) {
    case 'a':
      return demo("import { soma } from './demo.service';\n");
    case 'b':
      return { file: 'server/src/pix/pix.service.spec.ts', title, files: { ...base, ...pix, 'server/src/pix/pix.service.spec.ts': `import { pix } from './pix.service';\n${bodyOf(title)}` } };
    case 'c':
      return demo("import { pix } from '../pix/pix.service';\n");
    case 'd': {
      const s = demo("import { ponte } from './ponte';\n", 'DemoService soma dois valores');
      s.files['server/src/demo/ponte.ts'] = "import { pix } from '../pix/pix.service';\nexport const ponte = pix;\n";
      return s;
    }
    case 'e':
      return demo("import { x } from './nao-existe';\n", 'DemoService soma dois valores');
    case 'f':
      return demo("const nome = './' + 'x';\nconst m = await import(nome);\n", 'DemoService soma dois valores');
    case 'g':
      return demo("import { Injectable } from '@nestjs/common';\nimport { soma } from './demo.service';\n", 'DemoService soma dois valores');
    case 'h':
      return demo("import { soma } from './demo.service';\n");
    case 'i': {
      const t = `${cell.match(/describe\('([^']+)'\)/)[1]} ${spans[spans.length - 1]}`;
      const s = demo("import { soma } from './demo.service';\n", 'x y');
      s.title = t;
      s.files[DEMO_SPEC] = `import { soma } from './demo.service';\ndescribe('${cell.match(/describe\('([^']+)'\)/)[1]}', () => {\n  it('${spans[spans.length - 1]}', () => {});\n});\n`;
      return s;
    }
    case 'j':
      return demo("import { pix } from 'src/pix/pix.service';\n", 'DemoService soma dois valores');
    case 'k':
      return demo("jest.mock('../pix/pix.service');\n");
    case 'l':
      return demo("const { pix } = require('../pix/pix.service');\n");
    case 'm':
      return demo("import type { Pix } from '../pix/pix.service';\n");
    case 'n':
      return demo("import { pix } from '../pix';\n");
    case 'o':
      return { file: 'server/src/pix/pix.service.spec.ts', harness, files: { ...base, ...pix, 'server/src/pix/pix.harness.ts': 'export const h = 1;\n', 'server/src/pix/pix.service.spec.ts': `import { pix } from './pix.service';\n${bodyOf('PixService soma')}` } };
    case 'p':
      return { file: DEMO_SPEC, harness, files: { ...base, ...pix, 'server/src/pix/pix.harness.ts': 'export const h = 1;\n', [DEMO_SPEC]: `import { soma } from './demo.service';\n${bodyOf('DemoService soma dois valores')}` } };
    case 'q':
      return { file: DEMO_SPEC, harness, files: { ...base, ...pix, 'server/src/demo/demo.harness.ts': 'export const h = 1;\n', [DEMO_SPEC]: `import { soma } from './demo.service';\ndescribe('DemoService', () => {\n  it('soma dois valores', () => {});\n  it('recusa outra conta', () => {});\n});\n` } };
    case 'r':
      return { file: DEMO_SPEC, harness, files: { ...base, ...pix, 'server/src/demo/demo.harness.ts': 'export const h = 1;\n', [DEMO_SPEC]: `import { soma } from './demo.service';\ndescribe('DemoService', () => {\n  it('soma dois valores', () => {});\n  it('soma três valores', () => {});\n  it('soma quatro valores', () => {});\n});\n` } };
    case 's':
      return demo("import { soma } from './demo.service';\n", 'DemoService soma dois valores', " const contaId = 'a'; const outra = 'contaId';");
    default:
      throw new Error(`no setup for AC-2.${ex}`);
  }
}

for (const row of specRows('retire-lane-llm-speedup', 'AC-2')) {
  test(`${SLUG} AC-2.${row.ex}: ${String(row['imports e título']).slice(0, 70)}`, () => {
    const candidateRisk = need('candidateRisk');
    const root = tempRoot();
    const setup = riskSetup(row.ex, String(row['imports e título']));
    for (const [p, c] of Object.entries(setup.files)) write(root, p, c);
    const arg = setup.harness ? { root, file: setup.file, harness: setup.harness } : { root, file: setup.file, title: setup.title };
    const got = candidateRisk(arg);
    assert.equal(got.risk, frags(row['esperado: `risk`'])[0] === 'true');
    const why = frags(row['esperado: `why`'])[0];
    assert.equal(got.why, why === 'null' ? null : why);
  });
}

// ------------------------------------------------------------------ AC-3

const textOf = (cell) => {
  const c = String(cell);
  return /vazio/.test(c) ? '' : c.slice(1, -1);
};

for (const row of specRows('retire-lane-llm-speedup', 'AC-3')) {
  test(`${SLUG} AC-3.${row.ex}: ${textOf(row['texto (caminho e título)']).slice(0, 70) || '(vazio)'}`, () => {
    const tenancyMatch = need('tenancyMatch');
    assert.equal(tenancyMatch(textOf(row['texto (caminho e título)'])), frags(row['esperado'])[0] === 'true');
  });
}

// ------------------------------------------------------------------ AC-4

function agentParts() {
  const file = join(HERE, '..', 'agents', 'retire-picker.md');
  assert.ok(existsSync(file), '.claude/agents/retire-picker.md exists');
  const text = readFileSync(file, 'utf8');
  const m = text.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  assert.ok(m, 'frontmatter');
  const fm = Object.fromEntries(m[1].split('\n').map((l) => [l.slice(0, l.indexOf(':')).trim(), l.slice(l.indexOf(':') + 1).trim()]));
  return { fm, body: m[2] };
}

for (const row of specRows('retire-lane-llm-speedup', 'AC-4')) {
  test(`${SLUG} AC-4.${row.ex}: ${row['o que se lê']}`, () => {
    const { fm, body } = agentParts();
    const what = String(row['o que se lê']);
    const want = String(row['esperado']);
    const key = what.match(/^`(\w+)`/)?.[1];
    if (key) {
      assert.equal(fm[key], frags(want)[0]);
      if (key === 'tools') for (const bad of ['Edit', 'Write', 'Bash']) assert.ok(!fm.tools.split(/,\s*/).includes(bad), `no ${bad}`);
    } else {
      for (const f of frags(want)) assert.ok(body.includes(f), `body has ${f}`);
    }
  });
}

// ------------------------------------------------------------------ AC-9

const PF = DEMO_SPEC;
const T1 = 'DemoService soma dois valores';
const T2 = 'DemoService soma três valores';
const sp = (s) => need('encodeCodeSpan')(s);
const key = (f, t) => `${sp(f)} › ${sp(t)}`;
function pl({ id = 'P-1', action = 'apagar', file = PF, title = T1, reason = 'duplicado', cov = key(PF, T2), origin = 'achado', risk = 'não' } = {}) {
  return `- **${id}** — ${action} · ${key(file, title)} · ${reason} · coberto por ${cov} · ${origin} · risco: ${risk}`;
}
const hl = (extra = '') => `- **P-1** — harness ${sp('server/src/demo/demo.harness.ts')} · ${sp(PF)} · preparo repetido${extra} · achado · risco: não`;
const planDoc = (...lines) => `# Item\n\n## Especificações\n\nTexto do plano.\n\n${lines.join('\n')}\n\n## Regras\n\nnada\n`;

function planLines(ex) {
  const fuse = (id, o = {}) => pl({ id, action: 'fundir G-1', reason: 'mesmo ramo, outro dado', cov: 'G-1', ...o });
  switch (ex) {
    case 'a':
      return [pl()];
    case 'b':
      return [fuse('P-1'), fuse('P-2', { title: T2 })];
    case 'c':
      return [hl()];
    case 'd':
      return [`- **P-1** — apagar · ${key(PF, T1)} · indicado · risco: não — m1 também morto`];
    case 'e':
      return [pl({ reason: 'subsumido', cov: `${key(PF, T2)}, ${key(PF, 'DemoService soma quatro valores')}` })];
    case 'f':
      return [pl({ reason: 'parecido' })];
    case 'g':
      return [pl({ reason: 'preparo repetido' })];
    case 'h':
      return [pl({ file: 'server/src/demo/demo.db-spec.ts', title: 'DemoDb grava' })];
    case 'i':
      return [];
    case 'j':
      return [pl({ title: 'DemoService soma dois valores' })];
    case 'k':
      return [hl(` · coberto por ${key(PF, T2)}`)];
    case 'l':
      return [fuse('P-1', { cov: key(PF, T2) }), fuse('P-2', { title: T2, cov: key(PF, T1) })];
    case 'm':
      return [pl({ title: 'DemoService soma › caso · zero' })];
    case 'n':
      return [fuse('P-1'), fuse('P-2', { file: 'server/src/demo/demo.extra.spec.ts', title: 'Extra faz' })];
    default:
      throw new Error(`no setup for AC-9.${ex}`);
  }
}

const readCover = (v) => (v.startsWith('[') ? frags(v) : [ENDS(v)]);

for (const row of specRows('retire-lane-llm-speedup', 'AC-9')) {
  test(`${SLUG} AC-9.${row.ex}: ${String(row['linha(s) em `## Especificações`']).slice(0, 70)}`, () => {
    need('encodeCodeSpan');
    const got = retire.parsePlan(planDoc(...planLines(row.ex)));
    const wantProblems = isEmptyCell(row['esperado: problemas']) ? [] : frags(row['esperado: problemas']);
    assert.deepEqual(got.problems, wantProblems);
    const want = String(row['esperado: entrada']);
    if (want === 'nenhuma') {
      assert.deepEqual(got.entries, []);
      return;
    }
    // `apagar` lines are read back with their full coberto-por keys (AC-9.a) and every entry must carry the new fields.
    const pairs = [...want.matchAll(/`(\w+)` = (`[^`]*`|\[[^\]]*\])/g)].map((m) => [m[1], m[2]]);
    if (/duas entradas/.test(want)) assert.equal(got.entries.length, 2);
    else assert.ok(got.entries.length >= 1, 'an entry');
    for (const e of got.entries) {
      for (const [k, v] of pairs) {
        if (k === 'covers') assert.deepEqual(e.covers, readCover(v));
        else assert.equal(e[k], ENDS(v));
      }
      if (/covers` com 2 chaves/.test(want)) assert.equal(e.covers.length, 2);
    }
    if (row.ex === 'j') assert.equal(got.entries[0].title, 'DemoService soma dois valores');
  });
}

// ------------------------------------------------------------------ R-7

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
const ci = (s) => [...s].map((c) => `[${c.toLowerCase()}${c.toUpperCase()}]`).join('');
const RADICALS = ['contaid', 'outraconta', 'permiss', 'tenant', 'forbidden'];

// The rule of R-7, written over the text.
function oracle(t) {
  const lower = t.toLowerCase();
  if (/\b(contaid|outra conta|permiss|tenant|forbidden)/.test(lower)) return true;
  if (/\b403(?!\d)/.test(lower)) return true;
  if (/\bperms?\b/.test(lower)) return true;
  for (const r of RADICALS) if (new RegExp(`[a-z]${r[0].toUpperCase()}${ci(r.slice(1))}`).test(t)) return true;
  return new RegExp(`[a-z]P${ci('erm')}(?:${ci('s')})?(?![a-z])`).test(t);
}

const POOL = ['contaId', 'ContaId', 'minhaContaId', 'outra conta', 'outraConta', 'permiss', 'Permissões', 'minhaPermissao', 'tenant', 'multiTenant', 'forbidden', 'isForbidden', '403', '403abc', 'req-403f', '4031', 'ms403', 'perm', 'perms', 'userPerms', 'hasPermBit', 'minhaPermutation', 'performance', 'permutation', 'permitido', 'descontaid', 'soma', 'dois valores', 'DemoService', 'server/src/demo', 'x.spec.ts', 'acessoPermitido', 'minhaConta'];
const NEG = ['performance', 'permutation', 'permitido', '4031', 'ms403'];
const SEPS = [' ', '/', ' ', '-', '.'];

function flip(rand, s) {
  const mode = rand();
  if (mode < 0.5) return s;
  if (mode < 0.65) return s.toUpperCase();
  if (mode < 0.8) return s.toLowerCase();
  return [...s].map((c) => (rand() < 0.4 ? (rand() < 0.5 ? c.toUpperCase() : c.toLowerCase()) : c)).join('');
}
function textFrom(rand, pool, max) {
  const n = 1 + Math.floor(rand() * max);
  let out = '';
  for (let i = 0; i < n; i++) {
    const w = flip(rand, pool[Math.floor(rand() * pool.length)]);
    out += i === 0 ? w : rand() < 0.15 ? w : SEPS[Math.floor(rand() * SEPS.length)] + w;
  }
  return out;
}

test(`${SLUG} R-7 tenancyMatch(t) equals the rule over seeded texts`, () => {
  const tenancyMatch = need('tenancyMatch');
  const rand = rng(7);
  for (let i = 0; i < 3000; i++) {
    const t = textFrom(rand, POOL, 5);
    assert.equal(tenancyMatch(t), oracle(t), JSON.stringify(t));
  }
});

test(`${SLUG} R-7 texts made only of performance, permutation, permitido, 4031 and ms403 never match`, () => {
  const tenancyMatch = need('tenancyMatch');
  const rand = rng(11);
  for (let i = 0; i < 1500; i++) {
    const n = 1 + Math.floor(rand() * 5);
    let t = '';
    for (let k = 0; k < n; k++) t += (k ? SEPS[Math.floor(rand() * SEPS.length)] : '') + flip(rand, NEG[Math.floor(rand() * NEG.length)]);
    assert.equal(tenancyMatch(t), false, JSON.stringify(t));
  }
});

// ------------------------------------------------------------------ retire-picker-titulo-completo AC-8
// The body of the picker contract defines the full title, the code-span fence and the cover rules.
// Every snippet comes from the row's cells.

function spansOf(cell) {
  const text = String(cell);
  const doubles = [...text.matchAll(/``\s(.+?)\s``/g)].map((m) => m[1]);
  const rest = text.replace(/``\s.+?\s``/g, ' ');
  const singles = [...rest.matchAll(/`([^`]+)`/g)].map((m) => m[1]);
  return { doubles, singles };
}

for (const row of specRows('retire-picker-titulo-completo', 'AC-8')) {
  test(`retire-picker-titulo-completo AC-8.${row.ex}: ${row['o que se lê']} contém ${row['esperado: contém']}`, () => {
    const { body } = agentParts();
    const { doubles, singles } = spansOf(row['esperado: contém']);
    const want = [...singles];
    for (const d of doubles) {
      const call = d.match(/^encodeCodeSpan\((".*")\)$/);
      if (call) want.push(need('encodeCodeSpan')(JSON.parse(call[1])));
      else want.push(d);
    }
    assert.ok(want.length >= 1, 'the row names at least one snippet');
    for (const f of want) assert.ok(body.includes(f), `the contract body has ${f}`);
    const no = String(row['esperado: não contém']).trim();
    if (no !== '—') for (const f of frags(no)) assert.ok(!body.includes(f), `the contract body does not have ${f}`);
  });
}

// The escape `plan` undoes inside a span (`\\`, `\n`, `\r`) is stated, and the contract's own spans are
// written as the lane's encoder writes them. Every expected span comes from encodeCodeSpan.
test('retire-picker-titulo-completo AC-8: the contract body states the backslash and line-break escape and fences its own spans as encodeCodeSpan does', () => {
  const { body } = agentParts();
  const encode = need('encodeCodeSpan');
  for (const c of ['\\', '\n', '\r']) assert.ok(body.includes(encode(c)), `the contract body writes ${JSON.stringify(c)} as ${encode(c)}`);
  const value = 'DemoService literal \\n break lines';
  assert.ok(body.includes(encode(value)), `the contract body has the worked escape ${encode(value)}`);
  const own = [
    '- <apagar|fundir G-n> · `<arquivo>` › `<título completo>` · <motivo> · coberto por <cobertura>',
    '- harness `<apoio>` · `<arquivo>` · preparo repetido',
    'encodeCodeSpan("DemoService lê `x`")',
  ];
  for (const text of own) assert.ok(body.includes(encode(text)), `the contract body fences ${text} as ${encode(text)}`);
});

// The contract states the title rules as completeTitle applies them, and every span it writes is
// one the lane's own reader and writer agree on.

// The code spans of a markdown text, one line at a time, as CommonMark opens them: a run of n
// backticks closes at the next run of exactly n backticks of the line; a run that never closes is
// literal text.
function codeSpansOf(text) {
  const spans = [];
  for (const line of String(text).split('\n')) {
    let i = 0;
    while (i < line.length) {
      if (line[i] !== '`') {
        i += 1;
        continue;
      }
      let j = i;
      while (line[j] === '`') j += 1;
      let k = j;
      let close = -1;
      while (k < line.length && close < 0) {
        if (line[k] !== '`') {
          k += 1;
          continue;
        }
        let m = k;
        while (line[m] === '`') m += 1;
        if (m - k === j - i) close = m;
        k = m;
      }
      if (close < 0) {
        i = j;
        continue;
      }
      spans.push(line.slice(i, close));
      i = close;
    }
  }
  return spans;
}

test('retire-picker-titulo-completo AC-8: every code span of the contract body round-trips through decodeCodeSpan and encodeCodeSpan, with no backslash before a backtick', () => {
  const { body } = agentParts();
  const encode = need('encodeCodeSpan');
  const decode = need('decodeCodeSpan');
  const spans = codeSpansOf(body);
  assert.ok(spans.length >= 10, 'the contract body has its spans');
  for (const s of spans) {
    const text = decode(s);
    assert.notEqual(text, null, `${s} is one code span`);
    assert.equal(encode(text), s, `${s} is written as encodeCodeSpan writes its text`);
  }
});

test('retire-picker-titulo-completo AC-8: the contract keeps as written a short title that the full name of an .each or template test can be, as completeTitle does', () => {
  const { body } = agentParts();
  const completeTitle = need('completeTitle');
  const literal = "describe('A', () => {\n  it('y x', () => {});\n});\n";
  assert.deepEqual(completeTitle(literal, DEMO_SPEC, 'y x'), { status: 'completed', title: 'A y x' });
  assert.deepEqual(completeTitle(`${literal}it(\`\${a} x\`, () => {});\n`, DEMO_SPEC, 'y x'), { status: 'found', title: 'y x' });
  const section = body.split('\n## ').find((s) => s.startsWith('The full title')) ?? '';
  assert.ok(section.includes('`${}`') && section.includes('`.each`'), 'the full-title section names the `${}` and `.each` tests');
  assert.ok(section.includes('kept as written'), 'the full-title section says such a short title is kept as written');
});

test('retire-picker-titulo-completo AC-8: the contract names cobertura não existe for a short cover that matches no test', () => {
  const { body } = agentParts();
  const encode = need('encodeCodeSpan');
  for (const reason of ['título ambíguo', 'teste não existe', 'cobertura não existe']) assert.ok(body.includes(encode(reason)), `the contract body has ${encode(reason)}`);
});

test("retire-picker-titulo-completo AC-8: the contract gives the store's as the value of the string, with no span of source text the encoder would write otherwise", () => {
  const { body } = agentParts();
  const encode = need('encodeCodeSpan');
  const decode = need('decodeCodeSpan');
  assert.ok(body.includes('value of its string, not its source'), 'the contract body says a title is the value of its string');
  assert.ok(body.includes(encode("the store's")), `the contract body has the title ${encode("the store's")}`);
  for (const s of codeSpansOf(body).filter((x) => x.includes('store'))) assert.equal(encode(decode(s)), s, `${s} is written as encodeCodeSpan writes its text`);
});

test('retire-picker-titulo-completo AC-8: the contract says a text made only of spaces gets no space inside the fence, as encodeCodeSpan writes it', () => {
  const { body } = agentParts();
  const encode = need('encodeCodeSpan');
  assert.equal(encode('  '), '`  `');
  assert.equal(encode(' a '), '`  a  `');
  assert.ok(body.includes('only spaces'), 'the contract body states the all-spaces exception');
});

test('retire-picker-titulo-completo AC-8: the worked backslash example is no span that decodes to a line feed', () => {
  const { body } = agentParts();
  const decode = need('decodeCodeSpan');
  const worked = codeSpansOf(body).map(decode).filter((t) => t !== null && t.includes('DemoService literal'));
  assert.deepEqual(worked, ['DemoService literal \\n break lines']);
});

test('retire-picker-titulo-completo AC-8: no code span of the contract body has a backslash before a backtick inside its fence', () => {
  const { body } = agentParts();
  const spans = codeSpansOf(body);
  assert.ok(spans.length >= 10, 'the contract body has its spans');
  for (const s of spans) {
    const fence = s.match(/^`+/)[0].length;
    assert.ok(!s.slice(fence, -fence).includes('\\`'), `${s} has no backslash before a backtick inside its fence`);
  }
});
