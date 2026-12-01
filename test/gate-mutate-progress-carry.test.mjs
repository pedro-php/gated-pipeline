// premutate-server-rapido, run RES: AC-13 — a resume over a tree that is not the recorded one (`--pending`
// only) follows today's carry rules per verdict. Each row stops the first command mid-pass-1 (fake Stryker of
// gate-mutate-resume-kit.mjs, SIGTERM), changes the tree as the row says, and resumes with a plan whose mutants
// sit where the new source puts them. Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/gate-mutate-progress-carry.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { specRows, SLUG, cleanupAll, entriesOf } from './gate-mutate-static-kit.mjs';
import {
  plan,
  scene,
  mutantsOf,
  universeOf,
  range,
  firstRun,
  interrupt,
  runGate,
  writePlan,
  instrumented,
  expectFinal,
  expectAsked,
  TESTS_2,
  survived,
  read,
  write,
  cleanup,
} from './gate-mutate-resume-kit.mjs';

after(() => {
  cleanup();
  cleanupAll();
});

const rows = Object.fromEntries(specRows('premutate-server-rapido', 'AC-13').map((r) => [r.ex, r]));
const A = 'src/a.ts';
const A_ABS = 'server/src/a.ts';
const K = 300; // verdicts in the progress
const REST = 186; // mutants still without a verdict
const title = (ex) => `${SLUG} AC-13.${ex}: ${rows[ex]['mudança desde o progresso']} · ${rows[ex]['veredito gravado']} → ${rows[ex]['esperado']}`;
const lineIn = (cell) => Number(/linha (\d+)/.exec(cell)[1]);

const mutantsMap = (T, aLines, opts = {}) => ({ [A]: mutantsOf(aLines, { T, ...opts }) });

// Rewrites one line of server/src/a.ts (a real source change).
function editLine(root, n) {
  const lines = read(root, A_ABS).split('\n');
  lines[n - 1] = `export const w${n} = ${n} * 2;`;
  write(root, A_ABS, lines.join('\n'));
}

// The first command: pass 1 over lines 1..N, parked after K verdicts and stopped by SIGTERM.
// `skip`: lines of a.ts that hold no mutant (the file grows by as many lines, so N mutants remain).
async function stopped({ over1 = {}, statics = [], survive2 = [], sceneOpts = {}, hold = { key: 'server:1#1', behaviour: { after: K, hold: true, instrument: A } }, N = K + REST, skip = [] } = {}) {
  const sc = scene({ a: N + skip.length, ...sceneOpts });
  const lines = range(1, N + skip.length).filter((l) => !skip.includes(l));
  const m1 = mutantsMap(7, lines, { over: over1, statics, survive2 });
  const uni1 = universeOf(m1);
  const held = await firstRun(sc.root, m1, hold);
  await interrupt(held, 'SIGTERM');
  assert.ok(!instrumented(sc.root), 'the source is put back after the stop');
  assert.ok(entriesOf(sc.root, 1).length > 0, 'the stopped run left progress entries');
  writePlan(sc.root, uni1);
  return { ...sc, N, lines, uni1, judged1: new Set(uni1.slice(0, K).map((m) => m.key)), statics, survive2 };
}

// The resume over a plan of the same lines (`lines`, the new numbering); first K of them carry the old verdicts.
function resume(s, { lines = range(1, s.N), extraLines = [], pass = {} } = {}) {
  const m2 = mutantsMap(2, [...lines, ...extraLines], { statics: s.statics, survive2: s.survive2 });
  const uni2 = universeOf(m2);
  const res = runGate(s.root, plan({ mutants: m2, tests: TESTS_2, pass }));
  assert.ok(res.status === 0 || res.status === 1, `the resume ends 0 or 1, not ${res.status}: ${res.stderr.slice(-500)}${res.stdout.slice(0, 300)}`);
  return { res, uni2, keyAt: (line) => uni2.find((m) => m.line === line && m.file === A)?.key };
}

const keysOf = (uni, from = 0, to) => uni.slice(from, to).map((m) => m.key);
const expectNothingElse = (res, uni) => {
  expectAsked(res.calls, uni, 2, []);
  expectAsked(res.calls, uni, 3, []);
};

test(title('a'), async () => {
  const s = await stopped();
  const { res, uni2 } = resume(s);
  expectAsked(res.calls, uni2, 1, keysOf(uni2, K));
  expectNothingElse(res, uni2);
  assert.equal(res.json.progress?.resumed, K, 'the 300 verdicts are kept');
  expectFinal(s.root, uni2, { reused: new Set(keysOf(uni2, 0, K)) });
});

test(title('b'), async () => {
  const row = rows.b;
  const line = lineIn(row['mudança desde o progresso']);
  const s = await stopped();
  editLine(s.root, line);
  const { res, uni2, keyAt } = resume(s);
  expectAsked(res.calls, uni2, 1, [...keysOf(uni2, K), keyAt(line)]);
  expectNothingElse(res, uni2);
  assert.equal(res.json.progress?.resumed, K - 1, 'a dead mutant in a touched span is judged again');
  expectFinal(s.root, uni2, { reused: new Set(keysOf(uni2, 0, K).filter((x) => x !== keyAt(line))) });
});

test(title('c'), async () => {
  const row = rows.c;
  const edited = lineIn(row['mudança desde o progresso']);
  const kept = lineIn(row['veredito gravado']);
  const s = await stopped();
  editLine(s.root, edited);
  const { res, uni2, keyAt } = resume(s);
  const asked = [...keysOf(uni2, K), keyAt(edited)];
  expectAsked(res.calls, uni2, 1, asked);
  expectNothingElse(res, uni2);
  assert.ok(!asked.includes(keyAt(kept)), 'fixture: the kept mutant is not asked');
  assert.equal(res.json.progress?.resumed, K - 1, 'only the mutant of the edited line is judged again');
  expectFinal(s.root, uni2, { reused: new Set(keysOf(uni2, 0, K).filter((x) => x !== keyAt(edited))) });
});

test(title('d'), async () => {
  const row = rows.d;
  const edited = lineIn(row['mudança desde o progresso']);
  const alive = lineIn(row['veredito gravado']);
  const s = await stopped({ over1: { [alive]: { p1: survived(7) } } });
  editLine(s.root, edited);
  const { res, uni2, keyAt } = resume(s);
  expectAsked(res.calls, uni2, 1, [...keysOf(uni2, K), keyAt(alive), keyAt(edited)]);
  expectNothingElse(res, uni2);
  assert.equal(res.json.progress?.resumed, K - 2, 'a survivor is judged again, even in a span that was not touched');
  expectFinal(s.root, uni2, { reused: new Set(keysOf(uni2, 0, K).filter((x) => x !== keyAt(alive) && x !== keyAt(edited))) });
});

// A config or guard change: the whole package is judged again, from the first pass.
async function packageReset(change) {
  const s = await stopped();
  change(s);
  const { res, uni2 } = resume(s);
  expectAsked(res.calls, uni2, 1, keysOf(uni2), { columns: false });
  expectNothingElse(res, uni2);
  assert.ok(!res.json.progress?.resumed, `nothing of the progress is reused: ${JSON.stringify(res.json.progress)}`);
  expectFinal(s.root, uni2, { reused: new Set() });
}

test(title('e'), async () => {
  assert.match(rows.e['mudança desde o progresso'], /`server\/jest\.config\.ts` editado/);
  await packageReset((s) => write(s.root, 'server/jest.config.ts', 'export default { testTimeout: 30000 };\n'));
});

test(title('f'), async () => {
  assert.match(rows.f['mudança desde o progresso'], /`server\/src\/b\.spec\.ts`.*apagado/);
  await packageReset((s) => {
    assert.ok(existsSync(join(s.root, 'server/src/b.spec.ts')), 'fixture: the guard exists');
    rmSync(join(s.root, 'server/src/b.spec.ts'));
  });
});

test(title('g'), async () => {
  const row = rows.g;
  const line = lineIn(row['veredito gravado']);
  const s = await stopped();
  write(s.root, 'server/src/a.spec.ts', `${read(s.root, 'server/src/a.spec.ts')}it('new', () => {});\n`);
  const { res, uni2, keyAt } = resume(s);
  const asked = keysOf(uni2, K);
  expectAsked(res.calls, uni2, 1, asked);
  expectNothingElse(res, uni2);
  assert.ok(!asked.includes(keyAt(line)), 'fixture: the dead mutant is not asked');
  assert.equal(res.json.progress?.resumed, K, 'a modified test keeps the dead mutants');
  expectFinal(s.root, uni2, { reused: new Set(keysOf(uni2, 0, K)) });
});

test(title('h'), async () => {
  const row = rows.h;
  const line = lineIn(row['veredito gravado']);
  const socketLines = Array.from({ length: 20 }, (_, i) => `export const s${i + 1} = ${i + 1};`).join('\n') + '\n';
  const s = await stopped({
    sceneOpts: {
      base: { 'socket/package.json': '{}\n', 'socket/src/c.ts': 'export {};\n', 'socket/src/c.spec.ts': "it('c', () => {});\n" },
      change: { 'socket/src/c.ts': socketLines },
    },
  });
  const edit = lineIn(row['mudança desde o progresso']);
  const text = read(s.root, 'socket/src/c.ts').split('\n');
  text[edit - 1] = `export const edited${edit} = 0;`;
  write(s.root, 'socket/src/c.ts', text.join('\n'));
  const { res, uni2, keyAt } = resume(s);
  const asked = keysOf(uni2, K);
  expectAsked(res.calls, uni2, 1, asked);
  expectNothingElse(res, uni2);
  assert.ok(!asked.includes(keyAt(line)), 'fixture: the mutant of server is not asked');
  assert.equal(res.json.progress?.resumed, K, 'a change in socket leaves the verdicts of server alone');
  expectFinal(s.root, uni2, { reused: new Set(keysOf(uni2, 0, K)) });
});

// A change that moves lines: the kept verdicts follow the line map; `lines` maps each old mutant line to its new one.
// An insertion leaves no mutant on the two lines that border it: the carry rule (`spanFate`) counts a pure
// insertion at a span's edge as touching that span, so those verdicts would be judged again — not what rows i/j
// are about (a dead mutant away from the change).
async function moved({ at, insert = [], drop = null, lines }) {
  const s = await stopped({ skip: insert.length ? [at - 1, at] : [] });
  const text = read(s.root, A_ABS).split('\n');
  if (drop !== null) text.splice(drop - 1, 1);
  if (insert.length) text.splice(at - 1, 0, ...insert);
  write(s.root, A_ABS, text.join('\n'));
  const mapped = s.lines
    .map(lines)
    .filter((l) => l !== null);
  return { s, mapped };
}

test(title('i'), async () => {
  const row = rows.i;
  const [count, above] = [Number(/(\d+) linhas inseridas/.exec(row['mudança desde o progresso'])[1]), Number(/linha (\d+)/.exec(row['mudança desde o progresso'])[1])];
  const { s, mapped } = await moved({
    at: above,
    insert: Array.from({ length: count }, (_, i) => `export const inserted${i} = ${i};`),
    lines: (l) => (l < above ? l : l + count),
  });
  const { res, uni2 } = resume(s, { lines: mapped });
  expectAsked(res.calls, uni2, 1, keysOf(uni2, K));
  expectNothingElse(res, uni2);
  const killedAt = lineIn(row['veredito gravado']);
  assert.ok(uni2.some((m) => m.line === killedAt + count), 'fixture: the kept mutant sits on its new line');
  assert.equal(res.json.progress?.resumed, K, 'the kept verdicts move to the lines of now');
  expectFinal(s.root, uni2, { reused: new Set(keysOf(uni2, 0, K)) });
});

test(title('j'), async () => {
  const row = rows.j;
  const [from, to] = [...row['mudança desde o progresso'].matchAll(/linhas (\d+) a (\d+)/g)][0].slice(1).map(Number);
  const size = to - from + 1;
  const { s, mapped } = await moved({
    at: from,
    insert: Array.from({ length: size }, (_, i) => `export function fresh${i}() { return ${i}; }`),
    lines: (l) => (l < from ? l : l + size),
  });
  const fresh = range(from, to);
  const { res, uni2 } = resume(s, { lines: mapped, extraLines: fresh });
  expectAsked(res.calls, uni2, 1, keysOf(uni2, K));
  expectNothingElse(res, uni2);
  assert.ok(fresh.every((l) => keysOf(uni2, K).includes(uni2.find((m) => m.line === l)?.key)), 'fixture: the new function is among the mutants asked');
  assert.equal(res.json.progress?.resumed, K, 'the 300 verdicts outside the new function are kept');
  expectFinal(s.root, uni2, { reused: new Set(keysOf(uni2, 0, K)) });
});

test(title('k'), async () => {
  const row = rows.k;
  const gone = lineIn(row['mudança desde o progresso']);
  const { s, mapped } = await moved({ drop: gone, lines: (l) => (l === gone ? null : l < gone ? l : l - 1) });
  const { res, uni2 } = resume(s, { lines: mapped });
  expectAsked(res.calls, uni2, 1, keysOf(uni2, K - 1));
  expectNothingElse(res, uni2);
  assert.equal(res.json.progress?.resumed, K - 1, 'the other verdicts are kept');
  assert.equal(res.json.progress?.discarded, 1, 'the mutant that no longer exists leaves the progress and counts in discarded');
  expectFinal(s.root, uni2, { reused: new Set(keysOf(uni2, 0, K - 1)) });
});

test(title('l'), async () => {
  const row = rows.l;
  const line = lineIn(row['mudança desde o progresso']);
  const statics = [line - 1, line, line + 1];
  const s = await stopped({
    statics,
    survive2: [line],
    N: 60,
    hold: { key: 'server:3#1', behaviour: { after: 0, hold: true, instrument: A } },
  });
  // stopped() assumed K verdicts of pass 1; this scene judged all 60 of pass 1 and the 3 statics of pass 2
  assert.equal(entriesOf(s.root, 1).length, s.N, 'pass 1 is whole in the progress');
  assert.equal(entriesOf(s.root, 2).length, statics.length, 'pass 2 is whole in the progress');
  assert.ok(entriesOf(s.root, 2).some((e) => e.status === 'Survived' && e.location.start.line === line), 'the static of the row survived pass 2');
  editLine(s.root, line);
  rmSync(join(s.root, '.claude', 'state', 'fake-seen.json'), { force: true });
  const { res, uni2, keyAt } = resume(s);
  const key = keyAt(line);
  expectAsked(res.calls, uni2, 1, [key]);
  expectAsked(res.calls, uni2, 2, [key]);
  expectAsked(res.calls, uni2, 3, [key]);
  assert.equal(res.json.progress?.resumed, s.N - 1 + statics.length - 1, 'every verdict but the edited static is kept');
  expectFinal(s.root, uni2, { tc: false });
});
