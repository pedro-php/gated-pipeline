// Item premutate-server-rapido — AC-14: progress that is not valid is discarded with a
// warning and the run starts from zero. Rows: spec-rows/premutate-server-rapido.json.
// The decision goes through readProgress(root) + progressPlan({ progress, current })
// (`current` = the header fields of the progress file for the run of now, with `plan`);
// rows whose file does not depend on the run of now also go through the CLI (the
// `progress` output field and the ranges Stryker receives).
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/gate-mutate-progress-validity.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as gm from './gate-mutate.mjs';
import { splitRepo, runSplit, cleanupAll, src } from './gate-mutate-split-kit.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
const temps = [];
after(() => {
  cleanupAll();
  temps.forEach((d) => rmSync(d, { recursive: true, force: true }));
});

const fn = (name) => {
  assert.equal(typeof gm[name], 'function', `gate-mutate.mjs exports ${name}()`);
  return gm[name];
};
const STATE_DIR = ['.claude', 'state'];
const FILE = [...STATE_DIR, 'mutate-progress.json'].join('/');
function stateRoot() {
  const root = mkdtempSync(join(tmpdir(), 'gp-validity-'));
  temps.push(root);
  mkdirSync(join(root, ...STATE_DIR), { recursive: true });
  return root;
}
const put = (root, text) => writeFileSync(join(root, FILE), typeof text === 'string' ? text : JSON.stringify(text));

const key = (pkg, i) => `${pkg}${i}`.padEnd(64, '0');
const entry = (pkg, i, extra = {}) => ({
  key: key(pkg, i),
  pkg,
  file: `src/f${i % 5}.ts`,
  location: { start: { line: i + 1, column: 1 }, end: { line: i + 1, column: 5 } },
  mutatorName: 'ConditionalExpression',
  replacement: 'true',
  status: 'Killed',
  statusReason: null,
  static: false,
  testsCompleted: 1,
  killedBy: ['src/a.spec.ts › tag'],
  coveredBy: ['src/a.spec.ts › tag'],
  duration: 3,
  pass: 1,
  ...extra,
});
const NOW = {
  root: '/tmp/fixture-root',
  item: 'item-atual',
  window: { round: 1, from: 'from1', rewinds: 0, toBase: 'base1', mode: '--pending' },
  tree: 'tree1',
  configHash: 'cfg-all',
  strykerVersions: { server: '10.1.1', socket: '10.1.1' },
  plan: { server: Array.from({ length: 300 }, (_, i) => key('server', i)), socket: [] },
};
const saved = (over = {}, n = 40, pkg = 'server') => ({
  format: 1,
  ...NOW,
  ...over,
  entries: Array.from({ length: n }, (_, i) => entry(pkg, i)),
});
const decide = (progress, current = NOW) => fn('progressPlan')({ progress, current });
const win = (over) => ({ ...NOW.window, ...over });

const cases = {
  a: () => decide(saved({ window: win({ round: 1, mode: 'round 1' }) }), { ...NOW, window: win({ round: 2, mode: 'round 2' }) }),
  b: () => decide(saved(), { ...NOW, window: win({ rewinds: 1 }) }),
  c: () => decide(saved(), { ...NOW, window: win({ round: 1, mode: 'round 1' }) }),
  d: () => decide(saved(), { ...NOW, window: win({ toBase: 'base2' }) }),
  g: () => decide(saved({ strykerVersions: { server: '10.1.0', socket: '10.1.1' } })),
  h: () => decide(saved(), { ...NOW, configHash: 'cfg-specific' }),
  i: () => decide(saved({ root: '/tmp/fixture-outro-worktree' })),
  k: () => decide(saved({}, 0)),
  n: () => decide(saved({ item: 'item-anterior' }), NOW),
  o: () => decide(saved({ window: win({ round: 1, mode: 'round 1' }) }, 0), { ...NOW, window: win({ round: 2, mode: 'round 2' }) }),
  p: () => {
    const progress = saved({}, 200);
    progress.entries.push(...Array.from({ length: 40 }, (_, i) => entry('socket', i)));
    return decide(progress, { ...NOW, plan: { server: NOW.plan.server } });
  },
};

// The files whose bytes do not depend on the run of now.
const noPlan = saved();
delete noPlan.plan;
const fileCases = {
  e: '{"format":1,"entr',
  f: { ...saved(), format: 0 },
  l: noPlan,
  m: { ...saved(), format: 2 },
};

const cellObject = (text) => (/`(\{.*\})`/.exec(text) ? JSON.parse(/`(\{.*\})`/.exec(text)[1]) : undefined);

for (const row of specRows('premutate-server-rapido', 'AC-14')) {
  const want = cellObject(row['esperado: `progress`']);
  const title = `AC-14.${row.ex}: ${row['progresso gravado']} / ${row['execução de agora']} — ${row['esperado: `progress`']}`;

  test(`${title} [decision]`, () => {
    if (row.ex in fileCases) {
      const root = stateRoot();
      put(root, fileCases[row.ex]);
      assert.deepEqual(fn('readProgress')(root), { discardedReason: want.discardedReason });
      return;
    }
    if (row.ex === 'j') {
      const got = fn('readProgress')(stateRoot());
      assert.equal(got.discardedReason, undefined, 'no file is no discard');
      return;
    }
    const got = cases[row.ex]();
    if (want?.discardedReason) {
      assert.equal(got.discardedReason, want.discardedReason);
      assert.equal(got.resume, undefined, 'nothing is resumed');
      return;
    }
    assert.equal(got.discardedReason, undefined, JSON.stringify(got).slice(0, 300));
    assert.equal(got.discarded, want?.discarded ?? 0);
    assert.equal(got.resume.length, want?.resumed ?? 0);
  });

  if (row.ex in fileCases || row.ex === 'j') {
    test(`${title} [CLI: progress field and the whole window to Stryker]`, () => {
      const { root } = splitRepo([{ rel: src('a') }, { rel: src('b') }]);
      if (row.ex !== 'j') put(root, fileCases[row.ex]);
      const res = runSplit(root, {});
      assert.equal(res.status, 0, `${res.stdout.slice(0, 400)}${res.stderr.slice(-400)}`);
      if (want) assert.deepEqual(res.json.progress, want);
      else assert.equal('progress' in res.json, false, 'field absent');
      const first = res.calls.filter((c) => !c.retry && c.cwd.endsWith('/server'));
      assert.match(row['esperado: Stryker'], /janela inteira/, 'CLI cases are the whole-window rows');
      assert.deepEqual(first[0].files, [src('a'), src('b')], 'the whole window goes to Stryker');
    });
  }
}

test('AC-14 corrupt: readable JSON with a wrong shape is `corrupt` (field missing, unknown status, empty)', () => {
  const root = stateRoot();
  const noItem = saved();
  delete noItem.item;
  put(root, noItem);
  assert.deepEqual(fn('readProgress')(root), { discardedReason: 'corrupt' });
  put(root, { ...saved(), entries: [entry('server', 1, { status: 'Exploded' })] });
  assert.deepEqual(fn('readProgress')(root), { discardedReason: 'corrupt' });
  put(root, '');
  assert.deepEqual(fn('readProgress')(root), { discardedReason: 'corrupt' });
});

test('AC-14 valid: a well-formed file reads back as progress', () => {
  const root = stateRoot();
  put(root, saved());
  const got = fn('readProgress')(root);
  assert.equal(got.discardedReason, undefined);
  assert.equal(got.progress.entries.length, 40);
});
