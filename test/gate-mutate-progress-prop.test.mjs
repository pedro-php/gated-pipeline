// premutate-server-rapido, run RES: R-2 — for any run of N mutants and any stop point k in [0, N], the verdicts
// after "stop at k + resume" equal the verdicts of the uninterrupted run, and the resume asks Stryker for at
// most N - k mutants plus the one in flight. No fast-check in the hooks package: a seeded generator.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/gate-mutate-progress-prop.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { SLUG, cleanupAll, reportMutants } from './gate-mutate-static-kit.mjs';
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
  askedKeys,
  progressPath,
  killed,
  survived,
  TESTS,
  TESTS_2,
  cleanup,
} from './gate-mutate-resume-kit.mjs';

after(() => {
  cleanup();
  cleanupAll();
});

function lcg(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

// Cases: random N in 1..8 and k in 0..N, plus the two edges (k = 0 and k = N) of a mid-size run.
const cases = [];
for (let seed = 1; seed <= 6; seed++) {
  const rnd = lcg(seed * 7919);
  const n = 1 + Math.floor(rnd() * 8);
  const k = Math.floor(rnd() * (n + 1));
  cases.push({ seed, n, k, dead: Array.from({ length: n }, () => rnd() < 0.6) });
}
cases.push({ seed: 100, n: 6, k: 0, dead: [true, false, true, true, false, true] });
cases.push({ seed: 101, n: 6, k: 6, dead: [false, true, true, false, true, true] });

const verdictsOf = (root) =>
  Object.fromEntries(
    reportMutants(root)
      .map((m) => [`${m.file}:${m.location.start.line}`, { status: m.status, killers: m.killers }])
      .sort(([a], [b]) => a.localeCompare(b))
  );

for (const c of cases) {
  test(`${SLUG} R-2: N=${c.n} stop after k=${c.k} (${c.dead.map((d) => (d ? 'K' : 'S')).join('')}): resume = uninterrupted run, at most N-k judged`, async () => {
    const lines = range(1, c.n);
    const over = (T) => Object.fromEntries(lines.map((l, i) => [l, { p1: c.dead[i] ? killed(T) : survived(T) }]));
    const mk = (T) => ({ 'src/a.ts': mutantsOf(lines, { T, over: over(T) }) });
    const whole = scene({ a: c.n });
    const straight = runGate(whole.root, plan({ mutants: mk(2), tests: TESTS }));
    assert.ok(straight.status === 0 || straight.status === 1, `fixture: the uninterrupted run ends 0 or 1: ${straight.stderr.slice(-300)}`);
    const want = verdictsOf(whole.root);
    assert.equal(Object.keys(want).length, c.n, 'fixture: the uninterrupted report holds every mutant');

    const stopped = scene({ a: c.n });
    const uni = universeOf(mk(7));
    const held = await firstRun(stopped.root, mk(7), { behaviour: { after: c.k, hold: true, instrument: 'src/a.ts' } });
    await interrupt(held, 'SIGTERM');
    if (c.k > 0) writePlan(stopped.root, uni);
    const res = runGate(stopped.root, plan({ mutants: mk(2), tests: TESTS_2 }));
    assert.equal(res.status, straight.status, `the resume ends like the uninterrupted run: ${res.stderr.slice(-300)}`);
    assert.deepEqual(verdictsOf(stopped.root), want, 'the verdicts are the ones of the uninterrupted run');
    const judgedNow = askedKeys(
      res.calls.filter((x) => !x.retry),
      uni
    );
    assert.ok(res.calls.length === 0 ? true : judgedNow.size <= c.n - c.k + 1, `Stryker judges at most N-k (+1 in flight): ${judgedNow.size} of ${c.n - c.k}`);
    if (c.k === c.n) assert.equal(res.calls.length, 0, 'everything was judged: no Stryker run');
    assert.ok(!existsSync(progressPath(stopped.root)), 'the progress is deleted at the end');
  });
}
