// Feature specs-ask-many-questions — when `wf.mjs spec-question` refuses and what the hooks do with
// an unreadable state:
//   AC-8  the interview lock (precedence of the messages)   AC-12 order of every refusal
// The AC-13 runner was replaced by retire-lane-llm-speedup AC-10
// (docs/fixes/2026-11-23-retire-lane-llm-speedup.md › ## Substitui).
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/interview-refusal.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { write } from './test-kit.mjs';
import { phoneOf } from './okf-pipeline2-kit.test.mjs';
import { specsRepo, specDoc, seedQuestions, seedInterview, dryPass, run, CHECKLISTS, runWf, cleanup } from './specs-ask-many-questions-kit.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');

after(() => {
  cleanup();
});

const spans = (cell) => [...String(cell).matchAll(/`([^`]*)`/g)].map((m) => m[1]);
const STATE_FILES = ['questions.json', 'interview.json', 'questions.json.lock', 'interview.json.lock', 'spec-approval.json'];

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
  write(fx.root, fx.doc, specDoc({}));
  return fx;
}
const stateFile = (fx, name) => join(fx.root, '.claude/state', name);
const printed = (r) => {
  assert.equal(r.status, 0, `spec-question printed nothing: ${r.stderr.slice(0, 500)}`);
  assert.equal(typeof r.json?.question, 'string', 'the question is printed');
};
const refused = (r, frags) => {
  assert.equal(r.status, 1, `spec-question must refuse (exit 1): ${r.stdout.slice(0, 200)}`);
  for (const f of frags) assert.ok(r.stderr.includes(f), `stderr has \`${f}\`: ${r.stderr.slice(0, 600)}`);
};
const gated = (fx) => {
  rmSync(stateFile(fx, 'interview.json'), { force: true });
  refused(runWf(fx.root, ['spec-question']), ['entrevista não registrada']);
};

// ------------------------------------------------------------------ AC-8
// A "passada" = the three checklists in order; `late` = written after the spec; `invalid` = a `null`.
const pass = (novas = [0, 0, 0], opts = {}) => CHECKLISTS.map((c, i) => ({ ...run(c, opts.invalid && i === 0 ? null : novas[i], Boolean(opts.late)) }));
const WET = [1, 0, 0];
const STUCK = [0, 0, 1];
// ex → { runs, over (slug/startToken of the file), counts [válidas, inválidas, tardias] | null }
const AC8 = {
  a: { runs: [], counts: [0, 0, 0] },
  b: { runs: pass() },
  c: { runs: [...pass(), ...pass(STUCK)], counts: [2, 0, 0] },
  d: { runs: [...pass(WET), ...pass(WET), ...pass(WET)] },
  e: { runs: pass([0, 0, 0], { late: true }), counts: [0, 0, 1] },
  f: { runs: pass().slice(0, 2), counts: [0, 0, 0] },
  g: { runs: [...pass(), ...pass([0, 0, 0], { late: true })] },
  h: { runs: [], unmarked: true },
  i: { runs: pass(), over: { slug: 'y' }, counts: [0, 0, 0] },
  j: { runs: pass(), over: { startToken: 'outro-token' }, counts: [0, 0, 0] },
  k: { runs: [...pass([0, 0, 0], { late: true }), ...pass().slice(0, 2)], counts: [0, 0, 1] },
  l: { runs: [...pass(WET), ...pass([0, 0, 0], { late: true })], counts: [1, 0, 1] },
  m: { runs: [...pass([0, 0, 0], { invalid: true }), ...pass([0, 0, 0], { invalid: true }), ...pass([0, 0, 0], { invalid: true })], counts: [0, 3, 0] },
  n: { runs: [...pass(WET), ...pass(WET), ...pass([0, 0, 0], { invalid: true })], counts: [2, 1, 0] },
};

for (const row of specRows('specs-ask-many-questions', 'AC-8')) {
  test(`AC-8.${row.ex}: ${row.item} / ${row['entrevista gravada']} → ${row['esperado: saída']}`, async () => {
    const spec = AC8[row.ex];
    assert.ok(spec, `row ${row.ex} is mapped`);
    const fx = await fixture(spec.unmarked ? 'ac8-unmarked' : 'ac8', { marked: !spec.unmarked });
    if (spec.unmarked) assert.equal(JSON.parse(readFileSync(stateFile(fx, 'current.json'), 'utf8')).interview, undefined, 'unmarked fixture');
    if (spec.runs.length || spec.over) seedInterview(fx.root, spec.runs, spec.over ?? {});
    const r = runWf(fx.root, ['spec-question']);
    if (/pergunta impressa/.test(row['esperado: saída'])) {
      printed(r);
      if (!spec.unmarked) gated(fx);
      return;
    }
    refused(r, spans(row['esperado: saída']));
    assert.equal(r.status, Number(spans(row['esperado: exit'])[0]));
    if (spec.counts) {
      const [p, i, l] = spec.counts;
      assert.ok(r.stderr.includes(`${p} válidas, ${i} inválidas, ${l} tardias`), `the counts are in the message: ${r.stderr.slice(0, 500)}`);
    }
  });
}

// ------------------------------------------------------------------ AC-12
const RELATIVE = '- **R-1** — fixture.';
const AC12_ASSUMIDO = ['- A — assumido'];
const idx = (s, f) => {
  const i = s.indexOf(f);
  assert.ok(i >= 0, `stderr has \`${f}\`: ${s.slice(0, 700)}`);
  return i;
};

for (const row of specRows('specs-ask-many-questions', 'AC-12')) {
  test(`AC-12.${row.ex}: ${row['situação']} → ${row['esperado: stderr']}`, async () => {
    const fx = await fixture('ac12');
    const want = row['esperado: stderr'];
    const text = (opts) => write(fx.root, fx.doc, specDoc(opts));
    const ask = (args = []) => runWf(fx.root, ['spec-question', ...args]);
    switch (row.ex) {
      case 'a': {
        text({ premises: AC12_ASSUMIDO, specPage: null });
        const r = ask();
        assert.notEqual(r.status, 0);
        assert.ok(r.stderr.includes('publish the spec page'), r.stderr);
        assert.ok(!r.stderr.includes('premissa assumida'), 'no register message before the unpublished page');
        return;
      }
      case 'b': {
        write(fx.root, fx.doc, specDoc({ premises: AC12_ASSUMIDO }).replace(RELATIVE, '- **R-1** — ver [x](../knowledge/a.md).'));
        const r = ask();
        refused(r, ['bundle OKF inválido']);
        assert.ok(!r.stderr.includes('premissa assumida'), 'OKF comes before the register');
        return;
      }
      case 'c': {
        text({ premises: [`- Ligar para ${phoneOf('(DD) assinante', '21', '98888-1234')} — perguntado Q-1 → sim`] });
        refused(ask(), ['bundle OKF inválido']);
        return;
      }
      case 'd': {
        text({ premises: AC12_ASSUMIDO });
        write(fx.root, '.claude/state/interview.json', '{ "slug": "x", ');
        const r = ask();
        refused(r, ['estado da entrevista ilegível']);
        assert.ok(!r.stderr.includes('premissa assumida'), 'unreadable state comes before the register');
        return;
      }
      case 'e': {
        text({ premises: AC12_ASSUMIDO });
        seedQuestions(fx.root, [{ id: 'Q-1' }]);
        const r = ask();
        refused(r, ['premissa assumida', 'Q-1 sem premissa no registro', 'entrevista não registrada']);
        const a = idx(r.stderr, 'premissa assumida');
        const b = idx(r.stderr, 'Q-1 sem premissa no registro');
        const c = idx(r.stderr, 'entrevista não registrada');
        assert.ok(a < b && b < c, `order: register, orphan Q-n, interview (${a} ${b} ${c})`);
        return;
      }
      case 'f': {
        text({ premises: ['- _(nenhuma)_'] });
        const r = ask();
        refused(r, ['entrevista não registrada']);
        assert.ok(!/premissa|sem premissa no registro/.test(r.stderr), `only the interview refusal: ${r.stderr.slice(0, 400)}`);
        return;
      }
      case 'g': {
        text({ premises: ['- _(nenhuma)_'] });
        dryPass(fx.root);
        const r = ask();
        printed(r);
        gated(fx);
        return;
      }
      case 'h': {
        write(fx.root, fx.doc, specDoc({}).split('## Especificações')[0] + '## Regras\n- **R-1** — fixture.\n');
        const r = ask();
        assert.equal(r.status, 1, r.stdout.slice(0, 200));
        assert.ok(!r.stderr.includes('entrevista'), `the existing refusal, no interview message: ${r.stderr.slice(0, 400)}`);
        assert.ok(r.stderr.trim().length > 0, 'a refusal is printed');
        return;
      }
      case 'i': {
        text({ premises: AC12_ASSUMIDO, specPage: null });
        refused(ask(['--no-interview']), ['--no-interview needs a reason']);
        return;
      }
      default:
        assert.fail(`row ${row.ex} is not mapped (${want})`);
    }
  });
}
