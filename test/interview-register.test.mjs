// Feature specs-ask-many-questions — the register of premises as `wf.mjs spec-question` reads it:
//   AC-9  grammar of the register lines      AC-10 orphan `Q-n` (asked, never cited)
//   AC-11 the sources of `resolvido por`     R-1   a destination starting with `assumid` always refuses
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/interview-register.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { write, commitAll } from './test-kit.mjs';
import { specsRepo, specDoc, seedQuestions, dryPass, runWf, cleanup } from './specs-ask-many-questions-kit.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');

const outside = [];
after(() => {
  cleanup();
  for (const d of outside) rmSync(d, { recursive: true, force: true });
});

const spans = (cell) => [...String(cell).matchAll(/`([^`]*)`/g)].map((m) => m[1]);
const STATE_FILES = ['questions.json', 'interview.json', 'questions.json.lock', 'interview.json.lock', 'spec-approval.json'];

// One fixture repo per group: a row rewrites the doc and the interview state, never the repo.
const fixtures = new Map();
async function fixture(group, opts) {
  if (!fixtures.has(group)) {
    const fx = await specsRepo(opts);
    fx.snap = readFileSync(join(fx.root, '.claude/state/current.json'), 'utf8');
    fixtures.set(group, fx);
  }
  const fx = fixtures.get(group);
  for (const f of STATE_FILES) rmSync(join(fx.root, '.claude/state', f), { force: true });
  writeFileSync(join(fx.root, '.claude/state/current.json'), fx.snap);
  return fx;
}

const printed = (r, label = '') => {
  assert.equal(r.status, 0, `${label}spec-question printed nothing: ${r.stderr.slice(0, 500)}`);
  assert.equal(typeof r.json?.question, 'string', `${label}the question is printed`);
};
const refused = (r, frags, label = '') => {
  assert.equal(r.status, 1, `${label}spec-question must refuse (exit 1): ${r.stdout.slice(0, 200)}`);
  for (const f of frags) assert.ok(r.stderr.includes(f), `${label}stderr has \`${f}\`: ${r.stderr.slice(0, 600)}`);
};
// A row that prints must do so because of the register, not for lack of a lock: the same
// fixture without the interview is refused (`entrevista não registrada`).
function stillGated(fx) {
  rmSync(join(fx.root, '.claude/state/interview.json'), { force: true });
  refused(runWf(fx.root, ['spec-question']), ['entrevista não registrada'], 'gate: ');
}
const verdict = (fx, want, row = {}) => {
  const r = runWf(fx.root, ['spec-question']);
  if (/pergunta impressa/.test(want)) {
    printed(r);
    stillGated(fx);
  } else refused(r, spans(want));
  return r;
};

// ------------------------------------------------------------------ AC-9

// The register lines a row describes (a cell with ` + ` glues code spans: `x` + `` `y` `` + `z`).
function unwrap(p) {
  const t = p.trim();
  const dbl = /^``\s(.*)\s``$/.exec(t);
  if (dbl) return dbl[1];
  const one = /^`(.*)`$/.exec(t);
  return one ? one[1] : t;
}
function registerLines(row) {
  const cell = row['linha do registro'];
  if (/lista ausente/.test(cell)) return null;
  if (cell.includes(' + ')) return [cell.split(' + ').map(unwrap).join('')];
  const s = spans(cell);
  if (/dentro de um bloco de código cercado/.test(cell)) return ['```', s[0], '```', s[1]];
  return s;
}

for (const row of specRows('specs-ask-many-questions', 'AC-9')) {
  test(`AC-9.${row.ex}: ${row['linha do registro']} → ${row['esperado']}`, async () => {
    const fx = await fixture('ac9');
    const lines = registerLines(row);
    let text = specDoc({ premises: lines ?? [] });
    if (lines === null) text = text.replace('**Premissas e questões em aberto**\n', '');
    write(fx.root, fx.doc, text);
    const cell = row['`Q-n` gravadas'];
    const ids = [...cell.matchAll(/Q-\d+/g)].map((m) => m[0]);
    if (ids.length) seedQuestions(fx.root, ids.map((id) => ({ id })), /slug `y`/.test(cell) ? { slug: 'y' } : {});
    dryPass(fx.root);
    verdict(fx, row['esperado']);
  });
}

// ------------------------------------------------------------------ AC-10

for (const row of specRows('specs-ask-many-questions', 'AC-10')) {
  test(`AC-10.${row.ex}: Q-n ${row['`Q-n` gravadas']} / registro ${row.registro} → ${row['esperado']}`, async () => {
    const unmarked = /sem marcador/.test(row['`Q-n` gravadas']);
    const fx = await fixture(unmarked ? 'ac10-unmarked' : 'ac10', { marked: !unmarked });
    const lines = spans(row.registro).filter((s) => s.startsWith('- '));
    let text = specDoc({ premises: lines });
    if (/citada só em/.test(row.registro)) text = text.replace('## Perguntas das amostras\n- _(nenhuma)_', '## Perguntas das amostras\n- **E-1** — Q-1 foi respondida; ver a decisão no corpo');
    write(fx.root, fx.doc, text);
    const ids = [...row['`Q-n` gravadas'].matchAll(/Q-\d+/g)].map((m) => m[0]);
    if (ids.length) seedQuestions(fx.root, ids.map((id) => ({ id })));
    dryPass(fx.root);
    const waiver = spans(row.registro).find((s) => s.startsWith('--no-interview'));
    const args = ['spec-question', ...(waiver ? ['--no-interview', /"([^"]*)"/.exec(waiver)[1]] : [])];
    const r = runWf(fx.root, args);
    if (/pergunta impressa/.test(row['esperado'])) {
      printed(r);
      if (!unmarked) stillGated(fx);
    } else refused(r, spans(row['esperado']));
  });
}

// ------------------------------------------------------------------ AC-11

const AT = (n) => Array.from({ length: n }, (_, i) => `linha ${i + 1}`).join('\n') + '\n';
let sourcesPrepared = false;
async function sources() {
  const fx = await fixture('ac11');
  if (!sourcesPrepared) {
    sourcesPrepared = true;
    const far = mkdtempSync(join(tmpdir(), 'src-out-'));
    outside.push(far);
    writeFileSync(join(far, 'fora.ts'), 'x\n');
    write(fx.root, 'src/a.ts', AT(40));
    write(fx.root, 'src/vazio.ts', '');
    write(fx.root, 'src/meu arquivo.ts', AT(3));
    symlinkSync(join(far, 'fora.ts'), join(fx.root, 'src/link.ts'));
    write(fx.root, '.env.local', 'SEGREDO=1\n');
    write(fx.root, 'x.md', '# x\n');
    commitAll(fx.root, 'sources');
    write(fx.root, 'src/novo.ts', AT(2)); // untracked
  }
  return fx;
}

function fonteOf(row) {
  const cell = row.fonte;
  const list = spans(cell).filter((s) => s !== '·');
  const code = /em código/.test(cell);
  return list.map((s) => (s.startsWith('[') || !code ? s : `\`${s}\``)).join(' · ');
}

for (const row of specRows('specs-ask-many-questions', 'AC-11')) {
  test(`AC-11.${row.ex}: ${row.fonte} (${row['repositório']}) → ${row['esperado']}`, async () => {
    const fx = await sources();
    const fonte = fonteOf(row);
    const tail = row.ex === 'y' ? '' : ' → 10';
    const head = fonte ? `- O limite — resolvido por ${fonte}` : '- O limite — resolvido por';
    write(fx.root, fx.doc, specDoc({ premises: [head + tail] }));
    dryPass(fx.root);
    verdict(fx, row['esperado']);
  });
}

// ------------------------------------------------------------------ R-1

function mulberry32(a) {
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const SUFFIX = ['o', 'a', 'os', 'as', 'o pelo agente', 'a sem perguntar', 'o: o limite é 10', 'o — por padrão', 'a (default do sistema)', 'o -> sim'];
const SUBJECT = ['O limite por conta', 'A janela de envio', 'O formato do arquivo', 'Quem pode aprovar', 'O prazo'];

test('specs-ask-many-questions R-1: spec-question refuses any register line whose destination starts with `assumid`, with or without --no-interview (seeded property)', async () => {
  const rnd = mulberry32(20261112);
  const pick = (a) => a[Math.floor(rnd() * a.length)];
  const fx = await fixture('r1');
  for (let i = 0; i < 12; i++) {
    const line = `- ${pick(SUBJECT)} — assumid${pick(SUFFIX)}`;
    const others = rnd() < 0.5 ? ['- _(nenhuma)_ ignorado'] : [];
    write(fx.root, fx.doc, specDoc({ premises: [...others, line] }));
    dryPass(fx.root);
    for (const extra of [[], ['--no-interview', 'fixture']]) {
      const r = runWf(fx.root, ['spec-question', ...extra]);
      assert.equal(r.status, 1, `case ${i} ${extra.join(' ')}: ${line} must be refused`);
      assert.equal(r.json, null, `case ${i}: no question printed for ${line}`);
      assert.ok(/premissa assumida/.test(r.stderr), `case ${i} ${extra.join(' ')}: stderr names premissa assumida: ${r.stderr.slice(0, 300)}`);
    }
  }
});
