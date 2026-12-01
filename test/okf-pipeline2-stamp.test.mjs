// Feature pipeline-escreve-okf — "mudou no item" and the stamp: the stamp
// rule of `okf-migrate --stamp` (AC-8), its command line (AC-9), the rule
// description-mecanica (AC-10), changedSinceBase (AC-24) and the properties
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
const appendBody = (root, rel, text = 'Parágrafo novo escrito no item.') => put(root, rel, `${get(root, rel)}\n${text}\n`);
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
const AC8_COL = 'situação de `knowledge/a.md` (fixture padrão)';

// The git fixture of an AC-8 situation; returns { fx, file } where `file` is
// the path the row is about.
async function ac8Fixture(cell) {
  const ts = /`timestamp: ([^`]+)`/.exec(cell)?.[1] ?? null;
  const like = /^como a/.test(cell) ? AC8.find((r) => r.ex === 'a')[AC8_COL] : cell;
  const baseTs = /`timestamp: ([^`]+)`/.exec(like)?.[1] ?? ts;
  const about = /sobre `([^`]+)`/.exec(cell)?.[1] ?? A;
  const docs = {};
  if (about === A) docs[A] = okDoc(A, { timestamp: baseTs });
  if (/`knowledge\/index\.md` curado/.test(cell)) docs['knowledge/index.md'] = setField(curatedIndex('knowledge/', ['/knowledge/a.md', '/knowledge/b.md']), 'timestamp', ts);
  const fx = await gitFixture({ docs });
  const { root, dir } = fx;
  if (/apagado no item/.test(cell)) {
    rmSync(join(root, A));
    appendBody(root, B);
  } else if (/nunca commitado e sem frontmatter/.test(cell)) put(root, about, '# Novo\n\nTexto novo do item.\n');
  else if (/corpo mudado no item/.test(cell)) appendBody(root, about, 'Linha nova do índice curado.');
  else if (/corpo mudou/.test(like)) {
    appendBody(root, A);
    if (/num commit/.test(like)) commitItem(dir);
  } else if (!/não mudou desde a base/.test(cell)) assert.fail(`AC-8: no fixture for ${cell}`);
  return { fx, file: about };
}

for (const row of AC8) {
  const cell = row[AC8_COL];
  test(`AC-8.${row.ex}: ${cell} → ${row['esperado: timestamp']}`, async () => {
    const { fx, file } = await ac8Fixture(cell);
    try {
      const want = row['esperado: timestamp'];
      if (/continua ausente/.test(want)) {
        const r = cli(MIGRATE, ['--root', fx.root, '--stamp']);
        assert.equal(r.status, Number(/exit `(\d+)`/.exec(want)[1]), `exit; stderr ${r.stderr.slice(0, 300)}`);
        assert.equal(get(fx.root, code(want)), null, `${code(want)} stays absent`);
        return;
      }
      const { migrateBundle } = await okfMigrate();
      migrateBundle({ root: fx.root, now: NOW, stamp: !/sem `--stamp`/.test(cell) });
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
  const estado = row.estado;
  const saida = row['esperado: saída'];
  test(`AC-9.${row.ex}: okf-migrate ${row.argumentos} with ${estado} → exit ${row['esperado: exit']}, ${saida}`, async () => {
    let dir = null;
    let root = null;
    if (/fora de repositório git/.test(estado)) {
      const b = tmpBundle();
      dir = b.base;
      root = b.root;
      await writeBundle2(root);
    } else if (/sem a branch `development`/.test(estado)) {
      const fx = await gitFixture({ baseBranch: 'main', branch: null });
      ({ dir, root } = fx);
      appendBody(root, A);
    } else {
      const { fx } = await ac8Fixture(AC8_A);
      ({ dir, root } = fx);
      if (/`knowledge\/b\.md` com `\\r`/.test(estado)) put(root, B, get(root, B).replaceAll('\n', '\r\n'));
    }
    try {
      const args = code(row.argumentos)
        .split(' ')
        .map((t) => (t === '<fixture>' ? root : t));
      const before = tree(root);
      const b0 = get(root, B);
      const r = cli(MIGRATE, args);
      const exit = Number(code(row['esperado: exit']));
      assert.equal(r.status, exit, `exit ${exit}; stdout ${r.stdout.slice(0, 300)}; stderr ${r.stderr.slice(0, 300)}`);
      if (/stdout vazio/.test(saida)) assert.equal(r.stdout, '');
      const cited = /stderr cita `([^`]+)`/.exec(saida)?.[1];
      if (cited) assert.ok(r.stderr.includes(cited), `stderr cites ${cited}: ${r.stderr}`);
      const usage = /stderr começa por `([^`]+)`/.exec(saida)?.[1];
      if (usage) assert.ok(r.stderr.split('\n').some((l) => l.startsWith(usage)), `usage line: ${r.stderr}`);
      if (exit === 2) return;
      const out = report(r);
      assert.deepEqual(Object.keys(out), ['changed', 'files', 'broken', 'outside', 'invalid', 'anonymized', 'anonymizeSkipped'], 'no new key');
      const has = /`files` contém `([^`]+)`/.exec(saida)?.[1];
      if (has) assert.ok(out.files.includes(has), `files has ${has}: ${JSON.stringify(out.files)}`);
      if (/nenhum arquivo muda em disco/.test(saida)) assert.deepEqual(tree(root), before, 'nothing written');
      if (/`knowledge\/a\.md` carimbado/.test(saida)) {
        const ts = tsOf(root, A);
        assert.ok(Date.parse(ts) > BASE_MS, `knowledge/a.md stamped after the base: ${ts}`);
      }
      const invalid = /`invalid` cita `([^`]+)`/.exec(saida)?.[1];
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

const AC10_DESC = '`description` de `knowledge/a.md` (resto do bundle válido)';

for (const row of specRows('pipeline-escreve-okf', 'AC-10')) {
  const sit = row.situação;
  test(`AC-10.${row.ex}: description ${row[AC10_DESC]} when ${sit} → ${row['esperado: erros']}`, async () => {
    const desc = await descriptionOf(row[AC10_DESC]);
    const { checkBundle } = await okfCheck();
    const want = sorted(triples(row['esperado: erros']));
    if (/fora de git/.test(sit)) {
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
    if (/arquivo novo/.test(sit)) docs = { [A]: null };
    if (/só a `description`/.test(sit)) docs = { [A]: okDoc(A, { description: 'Explica um caso escrito à mão.' }) };
    if (/alvo de link/.test(sit)) beforeCommit = (root) => put(root, A, okDoc(A, { description: desc, body: '# a\n\nVer [b](./b.md) aqui.\n' }));
    await withFixture({ docs, beforeCommit }, async ({ root }) => {
      if (/arquivo novo/.test(sit)) put(root, A, okDoc(A, { description: desc }));
      else if (/corpo mudou/.test(sit)) appendBody(root, A);
      else if (/só a `description`/.test(sit)) put(root, A, setField(get(root, A), 'description', JSON.stringify(desc)));
      else if (/alvo de link/.test(sit)) put(root, A, setField(get(root, A).replace('](./b.md)', '](/knowledge/b.md)'), 'timestamp', NOW_ISO));
      else if (!/não mudou/.test(sit)) assert.fail(`AC-10: no fixture for ${sit}`);
      await migrateOnce(root);
      assert.deepEqual(sorted(asTriples(checkBundle(root).errors)), want);
    });
  });
}

// ------------------------------------------------------------------- AC-24

const AC24_COL = 'situação no fixture padrão (raiz do bundle = `docs/` do repositório)';

const ac24 = {
  a: { change: (root, s) => put(root, s[0], okDoc(s[0])) },
  b: { change: (root, s, dir) => (appendBody(root, s[0]), commitItem(dir)) },
  c: { change: (root, s) => put(root, s[1], setField(get(root, s[1]), 'timestamp', '2026-03-20T00:00:00Z')) },
  d: {
    beforeCommit: (root) => put(root, A, okDoc(A, { body: '# a\n\nVer [b](./b.md) aqui.\n' })),
    change: (root, s) => put(root, A, get(root, A).replace(`](${s[1]})`, `](${s[2]})`)),
  },
  e: { change: (root, s) => put(root, s[1], setField(get(root, s[1]), 'description', JSON.stringify('Outra descrição escrita à mão.'))) },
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
  i: { extra: { 'server/notas.md': '# Notas\n' }, change: (root, s, dir) => put(dir, s[0], '# Notas\n\nMudou no item.\n') },
};

for (const row of specRows('pipeline-escreve-okf', 'AC-24')) {
  const cell = row[AC24_COL];
  const want = row['esperado'];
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
      if (/^`paths` contém/.test(want)) assert.ok(paths.has(w[1]), `paths has ${w[1]}: ${[...paths]}`);
      if (/^`paths` sem/.test(want)) assert.ok(!paths.has(w[1]), `paths lacks ${w[1]}: ${[...paths]}`);
      if (/e não `/.test(want)) assert.ok(!paths.has(w.at(-1)), `paths lacks ${w.at(-1)}: ${[...paths]}`);
      if (/nenhum caminho fora/.test(want)) {
        for (const p of paths) assert.ok(!p.startsWith('..') && !p.startsWith('/') && !p.startsWith('docs/') && !p.includes('notas.md'), `${p} is under the bundle root`);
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
    if (f.changed && !f.isNew) text = `${text}\nParágrafo novo ${word(rng)}.\n`;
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

