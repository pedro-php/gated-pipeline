// Feature pipeline-escreve-okf — "changed in the item" and the stamp: the stamp
// rule of `okf-migrate --stamp` (AC-8), its command line (AC-9), the rule
// description-mechanical (AC-10), changedSinceBase (AC-24) and the properties
// R-1 (fixed point) and R-2 (the stamp only touches timestamp lines).
// Git fixtures: branch `development` holds the base commit (committer date
// 2026-03-01T10:00:00Z), the item works on branch `item`.
// Run: node --test .claude/hooks/okf-pipeline2-stamp.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import {
  BASE_DATE,
  BASE_MS,
  CASES,
  MIGRATE,
  NOW,
  NOW_ISO,
  SEED,
  asTriples,
  cli,
  code,
  commitItem,
  curatedIndex,
  descriptionOf,
  drop,
  get,
  git,
  gitFixture,
  int,
  migrateOnce,
  mulberry32,
  okDoc,
  okfCheck,
  okfMigrate,
  pick,
  put,
  readFm,
  report,
  rm,
  setField,
  sorted,
  specRows,
  spans,
  tmp,
  tmpBundle,
  tree,
  triples,
  word,
  writeBundle2,
} from './okf-pipeline2-kit.test.mjs';

const A = 'knowledge/a.md';
const B = 'knowledge/b.md';
const appendBody = (root, rel, text = 'New paragraph written in the item.') => put(root, rel, `${get(root, rel)}\n${text}\n`);
const tsOf = (root, rel) => readFm(get(root, rel) ?? '')?.data.timestamp;

async function withFixture(opts, fn) {
  const fx = await gitFixture(opts);
  try {
    return await fn(fx);
  } finally {
    rm(fx.dir);
  }
}

// ------------------------------------------------------------------- AC-8

const AC8 = specRows('pipeline-escreve-okf', 'AC-8');
const AC8_COL = 'situation of `knowledge/a.md` (default fixture)';

// The git fixture of an AC-8 situation; returns { fx, file } where `file` is
// the path the row is about.
async function ac8Fixture(cell) {
  const ts = /`timestamp: ([^`]+)`/.exec(cell)?.[1] ?? null;
  const like = /^as in a\b/.test(cell) ? AC8.find((r) => r.ex === 'a')[AC8_COL] : cell;
  const baseTs = /`timestamp: ([^`]+)`/.exec(like)?.[1] ?? ts;
  const about = /about (?:a curated )?`([^`]+)`/.exec(cell)?.[1] ?? A;
  const docs = {};
  if (about === A) docs[A] = okDoc(A, { timestamp: baseTs });
  if (/a curated `knowledge\/index\.md`/.test(cell)) docs['knowledge/index.md'] = setField(curatedIndex('knowledge/', ['/knowledge/a.md', '/knowledge/b.md']), 'timestamp', ts);
  const fx = await gitFixture({ docs });
  const { root, dir } = fx;
  if (/deleted in the item/.test(cell)) {
    rmSync(join(root, A));
    appendBody(root, B);
  } else if (/never committed and without frontmatter/.test(cell)) put(root, about, '# New\n\nNew text of the item.\n');
  else if (/with the body changed in the item/.test(cell)) appendBody(root, about, 'New line of the curated index.');
  else if (/body changed/.test(like)) {
    appendBody(root, A);
    if (/in a commit/.test(like)) commitItem(dir);
  } else if (!/unchanged since the base/.test(cell)) assert.fail(`AC-8: no fixture for ${cell}`);
  return { fx, file: about };
}

for (const row of AC8) {
  const cell = row[AC8_COL];
  test(`AC-8.${row.ex}: ${cell} → ${row['expected: timestamp']}`, async () => {
    const { fx, file } = await ac8Fixture(cell);
    try {
      const want = row['expected: timestamp'];
      if (/stays absent/.test(want)) {
        const r = cli(MIGRATE, ['--root', fx.root, '--stamp']);
        assert.equal(r.status, Number(/exit `(\d+)`/.exec(want)[1]), `exit; stderr ${r.stderr.slice(0, 300)}`);
        assert.equal(get(fx.root, code(want)), null, `${code(want)} stays absent`);
        return;
      }
      const { migrateBundle } = await okfMigrate();
      migrateBundle({ root: fx.root, now: NOW, stamp: !/without `--stamp`/.test(cell) });
      assert.equal(tsOf(fx.root, file), code(want));
    } finally {
      rm(fx.dir);
    }
  });
}

// ------------------------------------------------------------------- AC-9

const AC9 = specRows('pipeline-escreve-okf', 'AC-9');
const AC8_A = AC8.find((r) => r.ex === 'a')[AC8_COL];

for (const row of AC9) {
  const state = row.state;
  const output = row['expected: output'];
  test(`AC-9.${row.ex}: okf-migrate ${row.arguments} with ${state} → exit ${row['expected: exit']}, ${output}`, async () => {
    let dir = null;
    let root = null;
    if (/outside a git repository/.test(state)) {
      const b = tmpBundle();
      dir = b.base;
      root = b.root;
      await writeBundle2(root);
    } else if (/without the `development` branch/.test(state)) {
      const fx = await gitFixture({ baseBranch: 'main', branch: null });
      ({ dir, root } = fx);
      appendBody(root, A);
    } else {
      const { fx } = await ac8Fixture(AC8_A);
      ({ dir, root } = fx);
      if (/`knowledge\/b\.md` with `\\r`/.test(state)) put(root, B, get(root, B).replaceAll('\n', '\r\n'));
    }
    try {
      const args = code(row.arguments)
        .split(' ')
        .map((t) => (t === '<fixture>' ? root : t));
      const before = tree(root);
      const b0 = get(root, B);
      const r = cli(MIGRATE, args);
      const exit = Number(code(row['expected: exit']));
      assert.equal(r.status, exit, `exit ${exit}; stdout ${r.stdout.slice(0, 300)}; stderr ${r.stderr.slice(0, 300)}`);
      if (/empty stdout/.test(output)) assert.equal(r.stdout, '');
      const cited = /stderr names `([^`]+)`/.exec(output)?.[1];
      if (cited) assert.ok(r.stderr.includes(cited), `stderr cites ${cited}: ${r.stderr}`);
      const usage = /stderr starts with `([^`]+)`/.exec(output)?.[1];
      if (usage) assert.ok(r.stderr.split('\n').some((l) => l.startsWith(usage)), `usage line: ${r.stderr}`);
      if (exit === 2) return;
      const out = report(r);
      assert.deepEqual(Object.keys(out), ['changed', 'files', 'broken', 'outside', 'invalid', 'anonymized', 'anonymizeSkipped'], 'no new key');
      const has = /`files` contains `([^`]+)`/.exec(output)?.[1];
      if (has) assert.ok(out.files.includes(has), `files has ${has}: ${JSON.stringify(out.files)}`);
      if (/no file changes on disk/.test(output)) assert.deepEqual(tree(root), before, 'nothing written');
      if (/`knowledge\/a\.md` stamped/.test(output)) {
        const ts = tsOf(root, A);
        assert.ok(Date.parse(ts) > BASE_MS, `knowledge/a.md stamped after the base: ${ts}`);
      }
      const invalid = /`invalid` names `([^`]+)`/.exec(output)?.[1];
      if (invalid) {
        assert.ok(out.invalid.some((e) => e.file === invalid), `invalid has ${invalid}: ${JSON.stringify(out.invalid)}`);
        assert.equal(get(root, invalid), b0, `${invalid} untouched`);
      }
    } finally {
      drop(dir);
    }
  });
}

// ------------------------------------------------------------------- AC-10

const AC10_DESC = '`description` of `knowledge/a.md` (rest of the bundle valid)';

for (const row of specRows('pipeline-escreve-okf', 'AC-10')) {
  const sit = row.situation;
  test(`AC-10.${row.ex}: description ${row[AC10_DESC]} when ${sit} → ${row['expected: errors']}`, async () => {
    const desc = await descriptionOf(row[AC10_DESC]);
    const { checkBundle } = await okfCheck();
    const want = sorted(triples(row['expected: errors']));
    if (/outside git/.test(sit)) {
      const { base, root } = tmpBundle();
      try {
        await writeBundle2(root, { [A]: okDoc(A, { description: desc }) });
        assert.deepEqual(sorted(asTriples(checkBundle(root).errors)), want);
      } finally {
        drop(base);
      }
      return;
    }
    let docs = { [A]: okDoc(A, { description: desc }) };
    let beforeCommit = null;
    if (/new file/.test(sit)) docs = { [A]: null };
    if (/only the `description`/.test(sit)) docs = { [A]: okDoc(A, { description: 'Explains a case written by hand.' }) };
    if (/link target/.test(sit)) beforeCommit = (root) => put(root, A, okDoc(A, { description: desc, body: '# a\n\nSee [b](./b.md) here.\n' }));
    await withFixture({ docs, beforeCommit }, async ({ root }) => {
      if (/new file/.test(sit)) put(root, A, okDoc(A, { description: desc }));
      else if (/body changed/.test(sit)) appendBody(root, A);
      else if (/only the `description`/.test(sit)) put(root, A, setField(get(root, A), 'description', JSON.stringify(desc)));
      else if (/link target/.test(sit)) put(root, A, setField(get(root, A).replace('](./b.md)', '](/knowledge/b.md)'), 'timestamp', NOW_ISO));
      else if (!/unchanged/.test(sit)) assert.fail(`AC-10: no fixture for ${sit}`);
      await migrateOnce(root);
      assert.deepEqual(sorted(asTriples(checkBundle(root).errors)), want);
    });
  });
}

// ------------------------------------------------------------------- AC-24

const AC24_COL = "situation in the default fixture (bundle root = the repository's `docs/`)";

const ac24 = {
  a: { change: (root, s) => put(root, s[0], okDoc(s[0])) },
  b: { change: (root, s, dir) => (appendBody(root, s[0]), commitItem(dir)) },
  c: { change: (root, s) => put(root, s[1], setField(get(root, s[1]), 'timestamp', '2026-03-20T00:00:00Z')) },
  d: {
    beforeCommit: (root) => put(root, A, okDoc(A, { body: '# a\n\nSee [b](./b.md) here.\n' })),
    change: (root, s) => put(root, A, get(root, A).replace(`](${s[1]})`, `](${s[2]})`)),
  },
  e: { change: (root, s) => put(root, s[1], setField(get(root, s[1]), 'description', JSON.stringify('Another description written by hand.'))) },
  f: { change: (root, s) => rmSync(join(root, s[0])) },
  g: { change: (root, s, dir) => (git(dir, ['mv', `docs/${s[0]}`, `docs/${s[1]}`]), commitItem(dir)) },
  h: {
    branch: null,
    change: (root, s, dir) => {
      git(dir, ['update-ref', 'refs/remotes/origin/development', 'HEAD']);
      git(dir, ['checkout', '-qb', 'item']);
      git(dir, ['branch', '-D', 'development']);
    },
  },
  i: { extra: { 'server/notes.md': '# Notes\n' }, change: (root, s, dir) => put(dir, s[0], '# Notes\n\nChanged in the item.\n') },
};

for (const row of specRows('pipeline-escreve-okf', 'AC-24')) {
  const cell = row[AC24_COL];
  const want = row['expected'];
  test(`AC-24.${row.ex}: ${cell} → ${want}`, async () => {
    const m = await okfCheck();
    assert.equal(typeof m.changedSinceBase, 'function', 'okf-check.mjs exports changedSinceBase()');
    const plan = ac24[row.ex];
    assert.ok(plan, `AC-24.${row.ex} has a fixture`);
    await withFixture({ extra: plan.extra ?? {}, beforeCommit: plan.beforeCommit ?? null, branch: plan.branch === null ? null : 'item' }, async ({ dir, root }) => {
      plan.change(root, spans(cell), dir);
      const res = m.changedSinceBase(root, 'development');
      if (code(want) === 'null') {
        assert.equal(res, null);
        return;
      }
      assert.ok(res && res.paths, `changedSinceBase gives { paths, instant }: ${JSON.stringify(res)}`);
      const paths = new Set(res.paths);
      const w = spans(want);
      if (/^`paths` contains/.test(want)) assert.ok(paths.has(w[1]), `paths has ${w[1]}: ${[...paths]}`);
      if (/^`paths` without/.test(want)) assert.ok(!paths.has(w[1]), `paths lacks ${w[1]}: ${[...paths]}`);
      if (/and not `/.test(want)) assert.ok(!paths.has(w.at(-1)), `paths lacks ${w.at(-1)}: ${[...paths]}`);
      if (/no path outside/.test(want)) {
        for (const p of paths) assert.ok(!p.startsWith('..') && !p.startsWith('/') && !p.startsWith('docs/') && !p.includes('notes.md'), `${p} is under the bundle root`);
        assert.ok(paths.size >= 0);
      }
    });
  });
}

test('AC-24: changedSinceBase returns a Set of paths and the committer date of the base in ms', async () => {
  const m = await okfCheck();
  assert.equal(typeof m.changedSinceBase, 'function', 'okf-check.mjs exports changedSinceBase()');
  await withFixture({}, async ({ root }) => {
    appendBody(root, A);
    const res = m.changedSinceBase(root, 'development');
    assert.ok(res?.paths instanceof Set, 'paths is a Set');
    assert.equal(res.instant, BASE_MS);
    assert.deepEqual([...res.paths], [A]);
  });
});

test('AC-24: changedSinceBase is null outside git', async () => {
  const m = await okfCheck();
  assert.equal(typeof m.changedSinceBase, 'function', 'okf-check.mjs exports changedSinceBase()');
  const { base, root } = tmpBundle();
  try {
    await writeBundle2(root);
    assert.equal(m.changedSinceBase(root, 'development'), null);
  } finally {
    drop(base);
  }
});

// ------------------------------------------------------------------- R-1 / R-2

const TS = {
  before: (rng) => `2026-02-1${int(rng, 0, 9)}T08:00:00Z`,
  equal: () => BASE_DATE,
  after: (rng) => `2026-03-2${int(rng, 0, 8)}T08:00:00Z`,
  absent: () => null,
};

// A repository-fixture of R-1: 1–6 converted files in knowledge/ and reports/,
// each new or in the base, changed in the item or not, committed or not, with
// a timestamp before, equal to or after the base instant, or none.
async function genRepo(rng) {
  const n = int(rng, 1, 6);
  const files = [];
  while (files.length < n) {
    const rel = `${pick(rng, ['knowledge/', 'reports/'])}${word(rng)}.md`;
    if (files.some((f) => f.rel === rel)) continue;
    const isNew = rng() < 0.15;
    files.push({ rel, isNew, changed: isNew || rng() < 0.5, tsKind: pick(rng, Object.keys(TS)), commit: rng() < 0.5 });
  }
  const docs = Object.fromEntries(files.filter((f) => !f.isNew).map((f) => [f.rel, okDoc(f.rel, { timestamp: TS.before(rng) })]));
  const fx = await gitFixture({ docs });
  const { root, dir } = fx;
  for (const f of files) {
    const ts = TS[f.tsKind](rng);
    let text = f.isNew ? okDoc(f.rel, { timestamp: ts ?? '2026-01-01T00:00:00Z' }) : get(root, f.rel);
    text = setField(text, 'timestamp', ts);
    if (f.changed && !f.isNew) text = `${text}\nNew paragraph ${word(rng)}.\n`;
    put(root, f.rel, text);
  }
  if (files.some((f) => f.commit)) {
    for (const f of files.filter((x) => x.commit)) git(dir, ['add', `docs/${f.rel}`]);
    git(dir, ['-c', 'user.name=T', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'item', '--allow-empty'], { GIT_COMMITTER_DATE: '2026-03-12T10:00:00Z', GIT_AUTHOR_DATE: '2026-03-12T10:00:00Z' });
  }
  // Candidates of AC-8: changed in the item and timestamp not after the base.
  const candidates = files.filter((f) => f.changed && f.tsKind !== 'after').map((f) => f.rel);
  return { fx, files, candidates };
}

test('R-1: after migrateBundle({ stamp: true, now }), migrateBundle({ check: true, stamp: true, now: now + 1 h }) gives changed: 0 (100 seeded repositories)', async () => {
  const { migrateBundle } = await okfMigrate();
  const rng = mulberry32(SEED);
  const later = new Date(NOW.getTime() + 3600_000);
  for (let c = 0; c < CASES; c++) {
    const { fx, candidates } = await genRepo(rng);
    try {
      migrateBundle({ root: fx.root, stamp: true, now: NOW });
      // Not a fixed point of a no-op: the first run stamped every candidate.
      for (const rel of candidates) assert.equal(tsOf(fx.root, rel), NOW_ISO, `case ${c}: ${rel} stamped by the first run`);
      const again = migrateBundle({ root: fx.root, check: true, stamp: true, now: later });
      assert.equal(again.changed, 0, `case ${c}: second run changes nothing: ${JSON.stringify(again.files)}`);
    } finally {
      rm(fx.dir);
    }
  }
});

test('R-2: migrate(B, stamp) differs from migrate(B) only in timestamp lines of the AC-8 candidates, the generated indexes and log.md (100 seeded repositories)', async () => {
  const { migrateBundle } = await okfMigrate();
  const rng = mulberry32(SEED + 1);
  for (let c = 0; c < CASES; c++) {
    const { fx, candidates } = await genRepo(rng);
    const twin = tmp('okf2-twin-');
    try {
      cpSync(fx.dir, twin, { recursive: true });
      const twinRoot = join(twin, 'docs');
      migrateBundle({ root: fx.root, stamp: true, now: NOW });
      migrateBundle({ root: twinRoot, now: NOW });
      for (const rel of candidates) assert.equal(tsOf(fx.root, rel), NOW_ISO, `case ${c}: ${rel} stamped`);
      const a = tree(fx.root);
      const b = tree(twinRoot);
      assert.deepEqual(Object.keys(a), Object.keys(b), `case ${c}: same files`);
      for (const rel of Object.keys(a)) {
        if (a[rel] === b[rel]) continue;
        const la = Buffer.from(a[rel], 'base64').toString('utf8').split('\n');
        const lb = Buffer.from(b[rel], 'base64').toString('utf8').split('\n');
        assert.equal(la.length, lb.length, `case ${c}: ${rel} keeps its lines`);
        for (let i = 0; i < la.length; i++) {
          if (la[i] !== lb[i]) assert.ok(la[i].startsWith('timestamp:') && lb[i].startsWith('timestamp:'), `case ${c}: ${rel} line ${i + 1} differs outside timestamp: ${la[i]} | ${lb[i]}`);
        }
        const body = readFm(get(fx.root, rel))?.body ?? '';
        const generated = (body.split('\n').find((l) => l.trim()) ?? '') === '<!-- okf:generated -->';
        assert.ok(candidates.includes(rel) || generated || rel === 'log.md', `case ${c}: ${rel} is a candidate, a generated index or log.md`);
      }
    } finally {
      rm(fx.dir);
      rm(twin);
    }
  }
});

