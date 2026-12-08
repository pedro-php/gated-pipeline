// rastreio-origem-defeito — report (AC-13), backfill (AC-14), write (AC-10), R-3.
// The CLI runs with cwd = a throwaway git repo built here. Interface decisions:
// lock = <git-common-dir>/origem-backfill.lock (age = mtime); `next` prints
// JSON [{ path, slug, date }] (path relative to the repo root, `/`); `report --json`
// prints one JSON object on stdout.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, utimesSync, statSync, rmSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { HOOKS } from './test-kit.mjs';
import { backfillPending } from './origem.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
const SLUG = 'rastreio-origem-defeito';
const CLI = join(HOOKS, 'origem.mjs');
const MOTIVO = 'o critério antigo deixou de valer após mudança posterior';

function sh(root, args) {
  const r = spawnSync('git', args, {
    cwd: root, encoding: 'utf8',
    env: { ...process.env, GIT_AUTHOR_NAME: 'Fulano Teste', GIT_AUTHOR_EMAIL: 'fulano@exemplo.test', GIT_COMMITTER_NAME: 'Fulano Teste', GIT_COMMITTER_EMAIL: 'fulano@exemplo.test' },
  });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}
function repo() {
  const root = mkdtempSync(join(tmpdir(), 'origem-rep-'));
  sh(root, ['init', '-q', '-b', 'main']);
  writeFileSync(join(root, 'README.md'), 'x\n');
  sh(root, ['add', '-A']);
  sh(root, ['commit', '-qm', 'base']);
  return root;
}
function put(root, rel, text) {
  const abs = join(root, rel);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, text);
  return abs;
}
const slugOf = (cls, origem = '—', motivo = MOTIVO, fonte = 'docs', conf = 'alta', ev = 'AC-1') =>
  `- **${fonte}:** ${cls} · origem: ${origem} · confiança: ${conf} · evidência: ${ev} · motivo: ${motivo}`;
const slugs = (...s) => s.map((x) => `\`${x}\``).join(', ');
// doc text: date line optional, Origem section optional
function doc({ date = '2026-12-01', lines, rawOrigem } = {}) {
  let t = '# Fix: x\n\n';
  if (date !== null) t += `**Date:** ${date}\n\n`;
  if (lines || rawOrigem) t += `## Origem\n\n${rawOrigem ?? lines.join('\n')}\n\n`;
  t += '## Em resumo\n\nresumo\n';
  return t;
}
const cli = (root, ...args) => spawnSync('node', [CLI, ...args], { cwd: root, encoding: 'utf8' });
const out = (r) => `${r.stdout}\n${r.stderr}`;
function json(r) {
  assert.equal(r.status, 0, out(r));
  assert.ok(r.stdout.trim().length > 0, 'no stdout');
  return JSON.parse(r.stdout);
}
function snapshot(root) {
  const acc = {};
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (e.name === '.git') continue;
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p); else acc[p] = readFileSync(p, 'utf8');
    }
  };
  walk(root);
  return acc;
}
const lockPath = (root) => join(root, '.git', 'origem-backfill.lock');
const ageLock = (root, hours) => {
  writeFileSync(lockPath(root), 'x');
  const t = new Date(Date.now() - hours * 3600 * 1000);
  utimesSync(lockPath(root), t, t);
};

// ---------------------------------------------------------------- AC-13
function week(r, date, expected) {
  put(r, 'docs/fixes/2026-12-01-f1.md', doc({ date, lines: [slugOf('externa')] }));
  return (j) => assert.deepEqual(j.porSemana, { [expected]: 1 });
}
const A13 = {
  a: (r) => {
    put(r, 'docs/fixes/2026-12-01-f1.md', doc({ date: '2026-12-01', lines: [slugOf('regressão', slugs('item-a'))] }));
    put(r, 'docs/fixes/2026-12-02-f2.md', doc({ date: '2026-12-02', lines: [slugOf('regressão', slugs('item-a'))] }));
    put(r, 'docs/hotfixes/2026-12-08-h1.md', doc({ date: '2026-12-08', lines: [slugOf('externa')] }));
    return (j) => {
      assert.deepEqual(j.porClasse, { 'regressão': 2, externa: 1 });
      assert.deepEqual(j.porSemana, { '2026-W49': 2, '2026-W50': 1 });
      assert.deepEqual(j.porItem, { 'item-a': 2 });
    };
  },
  b: (r) => {
    put(r, 'docs/fixes/2026-12-01-f1.md', doc({ lines: [slugOf('regressão', slugs('item-a', 'item-b'))] }));
    return (j) => {
      assert.deepEqual(j.porClasse, { 'regressão': 1 });
      assert.deepEqual(j.porItem, { 'item-a': 1, 'item-b': 1 });
    };
  },
  c: (r) => {
    put(r, 'docs/fixes/2026-12-01-f1.md', doc({ lines: [slugOf('não-se-aplica')] }));
    return (j) => {
      assert.deepEqual(j.porClasse, {});
      assert.deepEqual(j.porSemana, {});
      assert.equal(j.naoSeAplica.length, 1);
      assert.ok(j.naoSeAplica[0].endsWith('docs/fixes/2026-12-01-f1.md'));
    };
  },
  d: (r) => {
    const t = doc({ lines: ['- **docs:** bug · origem: — · confiança: alta · evidência: — · motivo: x'] });
    put(r, 'docs/fixes/2026-12-01-f1.md', t);
    const line = t.split('\n').findIndex((l) => l.startsWith('- **docs:** bug')) + 1;
    return (j) => {
      assert.equal(j.invalidas.length, 1);
      assert.ok(j.invalidas[0].path.endsWith('docs/fixes/2026-12-01-f1.md'));
      assert.equal(j.invalidas[0].line, line);
      assert.deepEqual(j.porClasse, {});
    };
  },
  e: (r) => {
    put(r, 'docs/fixes/2026-12-01-f1.md', doc({}));
    return (j) => {
      assert.equal(j.semOrigem.length, 1);
      assert.ok(j.semOrigem[0].endsWith('docs/fixes/2026-12-01-f1.md'));
    };
  },
  f: (r) => {
    put(r, 'docs/fixes/2026-12-01-f1.md', doc({ date: null, lines: [slugOf('externa')] }));
    return (j) => {
      assert.deepEqual(j.porClasse, { externa: 1 });
      assert.deepEqual(j.porSemana, {});
      assert.equal(j.semData.length, 1);
      assert.ok(j.semData[0].endsWith('docs/fixes/2026-12-01-f1.md'));
    };
  },
  g: (r) => {
    put(r, 'docs/fixes/2026-12-01-f1.md', doc({ lines: [slugOf('regressão', slugs('a'), MOTIVO, 'specs'), slugOf('externa', '—', MOTIVO, 'correção')] }));
    return (j) => {
      assert.deepEqual(j.porClasse, { externa: 1 });
      assert.deepEqual(j.porItem, {});
    };
  },
  h: () => (j) => {
    assert.deepEqual(j.porClasse, {});
    assert.deepEqual(j.porSemana, {});
    assert.deepEqual(j.porItem, {});
    assert.deepEqual(j.invalidas, []);
    assert.deepEqual(j.semOrigem, []);
    assert.deepEqual(j.semData, []);
    assert.deepEqual(j.naoSeAplica, []);
  },
  i: (r) => {
    put(r, 'docs/fixes/2026-12-01-f1.md', doc({ lines: [slugOf('externa')] }));
    return (j) => {
      for (const k of ['porClasse', 'porSemana', 'porItem', 'invalidas', 'semOrigem', 'semData', 'naoSeAplica']) assert.ok(k in j, k);
    };
  },
  j: (r) => week(r, '2026-12-27', '2026-W52'),
  k: (r) => week(r, '2026-12-28', '2026-W53'),
  l: (r) => week(r, '2027-01-01', '2026-W53'),
  m: (r) => week(r, '2027-01-04', '2027-W01'),
  n: (r) => {
    put(r, 'docs/fixes/2026-12-01-f1.md', doc({ date: '2026-13-45', lines: [slugOf('externa')] }));
    return (j) => {
      assert.equal(j.semData.length, 1);
      assert.ok(j.semData[0].endsWith('docs/fixes/2026-12-01-f1.md'));
      assert.deepEqual(j.porSemana, {});
    };
  },
  o: (r) => {
    put(r, 'docs/fixes/2026-12-01-f1.md', doc({ lines: [slugOf('lacuna-de-spec', slugs('pré-pipeline'))] }));
    return (j) => assert.equal(j.porItem['pré-pipeline'], 1);
  },
  p: (r) => {
    put(r, 'docs/fixes/2026-12-01-f1.md', doc({ lines: [slugOf('externa')] }));
    return (j) => assert.deepEqual(j.porClasse, { externa: 1 });
  },
};

for (const row of specRows('rastreio-origem-defeito', 'AC-13')) {
  test(`AC-13.${row.ex}: report ${row.ex}`, () => {
    const root = repo();
    try {
      const check = A13[row.ex](root);
      const before = snapshot(root);
      const rep = json(cli(root, 'report', '--json'));
      check(rep);
      for (const m of row['esperado'].matchAll(/`(\w+)`/g)) assert.ok(m[1] in rep, `report has ${m[1]}`);
      assert.deepEqual(snapshot(root), before, 'report must not write files');
      if (row.ex === 'a') {
        const t = cli(root, 'report');
        assert.equal(t.status, 0, out(t));
        assert.ok(t.stdout.trim().length > 0, 'no stdout');
        assert.deepEqual(snapshot(root), before);
      }
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
}

// ---------------------------------------------------------------- AC-14
const ORIGEM_OK = [slugOf('lacuna-de-spec', slugs('pré-pipeline'))];
const pend = (r, rel, date) => put(r, rel, doc({ date }));
const A14 = {
  a: (r) => {
    pend(r, 'docs/fixes/2026-11-03-c.md', '2026-11-03');
    pend(r, 'docs/fixes/2026-11-01-a.md', '2026-11-01');
    pend(r, 'docs/hotfixes/2026-11-02-b.md', '2026-11-02');
    return { args: ['--batch', '2'], paths: ['docs/fixes/2026-11-01-a.md', 'docs/hotfixes/2026-11-02-b.md'], lock: true };
  },
  b: (r) => {
    put(r, 'docs/fixes/2026-11-01-a.md', doc({ date: '2026-11-01', lines: ORIGEM_OK }));
    pend(r, 'docs/fixes/2026-11-02-b.md', '2026-11-02');
    return { args: [], paths: ['docs/fixes/2026-11-02-b.md'], lock: true };
  },
  c: (r) => {
    put(r, 'docs/fixes/2026-11-01-a.md', doc({ date: '2026-11-01', lines: ORIGEM_OK }));
    return { args: ['--force'], paths: ['docs/fixes/2026-11-01-a.md'], lock: true };
  },
  d: (r) => {
    pend(r, 'docs/fixes/2026-09-30-a.md', '2026-09-30');
    return { args: [], paths: [], lock: false };
  },
  i: (r) => {
    pend(r, 'docs/fixes/2026-11-05-zeta.md', '2026-11-05');
    pend(r, 'docs/fixes/2026-11-05-alfa.md', '2026-11-05');
    return { args: [], paths: ['docs/fixes/2026-11-05-alfa.md', 'docs/fixes/2026-11-05-zeta.md'], lock: true };
  },
  j: (r) => {
    put(r, 'docs/fixes/2026-11-05-a.md', doc({ date: null }));
    pend(r, 'docs/fixes/2026-11-06-b.md', '2026-11-06');
    return { args: [], paths: ['docs/fixes/2026-11-06-b.md'], lock: true };
  },
  k: (r) => {
    put(r, 'docs/fixes/2026-11-05-a.md', doc({ date: '2026-11-05', rawOrigem: '<!-- preencher depois -->' }));
    return { args: [], paths: ['docs/fixes/2026-11-05-a.md'], lock: true };
  },
  l: (r) => {
    put(r, 'docs/fixes/2026-11-05-a.md', doc({ date: '2026-11-05', lines: ['- **docs:** bug · origem: — · confiança: alta · evidência: — · motivo: x'] }));
    return { args: [], paths: ['docs/fixes/2026-11-05-a.md'], lock: true };
  },
  h: () => ({ args: [], paths: [], lock: false }),
};

for (const row of specRows('rastreio-origem-defeito', 'AC-14')) {
  test(`AC-14.${row.ex}: backfill ${row.ex}`, () => {
    const root = repo();
    try {
      assert.equal(/^exit 1/.test(row['esperado']), ['e', 'm', 'n'].includes(row.ex), 'fixture outcome agrees with the row');
      if (A14[row.ex]) {
        const s = A14[row.ex](root);
        const j = json(cli(root, 'backfill', 'next', ...s.args));
        assert.deepEqual(j.map((x) => x.path), s.paths);
        for (const x of j) {
          assert.equal(x.slug, x.path.replace(/^.*\/\d{4}-\d{2}-\d{2}-/, '').replace(/\.md$/, ''));
          assert.match(x.date, /^\d{4}-\d{2}-\d{2}$/);
        }
        assert.equal(existsSync(lockPath(root)), s.lock);
      } else if (row.ex === 'e') {
        pend(root, 'docs/fixes/2026-11-01-a.md', '2026-11-01');
        ageLock(root, 1);
        const r = cli(root, 'backfill', 'next');
        assert.equal(r.status, 1);
        assert.match(out(r), /backfill já em andamento/);
      } else if (row.ex === 'f') {
        pend(root, 'docs/fixes/2026-11-01-a.md', '2026-11-01');
        ageLock(root, 7);
        const j = json(cli(root, 'backfill', 'next'));
        assert.equal(j.length, 1);
        assert.ok(existsSync(lockPath(root)));
        assert.ok(Date.now() - statSync(lockPath(root)).mtimeMs < 3600 * 1000, 'lock taken over (fresh)');
      } else if (row.ex === 'g') {
        ageLock(root, 1);
        const r = cli(root, 'backfill', 'release');
        assert.equal(r.status, 0, out(r));
        assert.equal(existsSync(lockPath(root)), false);
      } else if (row.ex === 'm') {
        pend(root, 'docs/fixes/2026-11-01-a.md', '2026-11-01');
        for (const b of ['0', '51', 'x']) {
          const r = cli(root, 'backfill', 'next', '--batch', b);
          assert.equal(r.status, 1, `batch ${b}`);
          assert.match(out(r), /batch entre 1 e 50/);
          assert.equal(existsSync(lockPath(root)), false);
        }
      } else if (row.ex === 'n') {
        pend(root, 'docs/fixes/2026-11-01-a.md', '2026-11-01');
        json(cli(root, 'backfill', 'next'));
        const r = cli(root, 'backfill', 'next');
        assert.equal(r.status, 1);
        assert.match(out(r), /backfill já em andamento/);
      } else assert.fail(`no fixture for row ${row.ex}`);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
}

// backfillPending (pure listing, no lock). docsRoot decision: the `docs` directory.
test('AC-14.a: backfillPending lists the oldest N without taking a lock', () => {
  const root = repo();
  try {
    pend(root, 'docs/fixes/2026-11-03-c.md', '2026-11-03');
    pend(root, 'docs/fixes/2026-11-01-a.md', '2026-11-01');
    pend(root, 'docs/fixes/2026-09-30-old.md', '2026-09-30');
    const l = backfillPending({ docsRoot: join(root, 'docs'), batch: 2, force: false, now: '2026-12-07T00:00:00Z' });
    assert.deepEqual(l.map((x) => x.slug), ['a', 'c']);
    assert.equal(existsSync(lockPath(root)), false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// ---------------------------------------------------------------- AC-10
const lineOk = slugOf('regressão', slugs('item-a'), 'o critério antigo foi quebrado por mudança posterior', 'docs');
const TARGET = 'docs/fixes/2026-12-01-bug-x.md';
function repoWithItems() {
  const root = repo();
  put(root, 'docs/fixes/2026-11-02-item-a.md', doc({ date: '2026-11-02' }));
  sh(root, ['add', '-A']);
  sh(root, ['commit', '-qm', 'docs']);
  put(root, TARGET, doc({}));
  return root;
}
const A10 = {
  a: { entry: lineOk, status: 0, changed: true },
  b: { entry: slugOf('bug', slugs('item-a')), status: 1, msg: /fora do formato/ },
  c: { entry: slugOf('regressão', slugs('ghost-item')), status: 1, msg: /slug sem doc/ },
  d: { entry: slugOf('regressão', slugs('item-a'), 'Fulano Teste alterou o critério sem revisar'), status: 1, msg: /nome de autor do git/ },
  e: { entry: '', status: 1 },
  f: { doc: 'docs/fixes/2026-12-01-nao-existe.md', entry: lineOk, status: 1, msg: /doc não encontrado/ },
  g: { doc: 'docs/features/2026-12-01-feat.md', entry: lineOk, status: 1, msg: /só docs de fix ou hotfix/ },
  h: { nd: ['docs', 'teto'], status: 0, changed: true, has: ['não-determinada', 'teto de 40 chamadas atingido', '**docs:**'] },
  i: { nd: ['docs', 'outro'], status: 1, msg: /código desconhecido/ },
  j: { nd: ['correção', 'teto'], status: 1, msg: /fonte não permitida/ },
};
for (const row of specRows('rastreio-origem-defeito', 'AC-10')) {
  test(`AC-10.${row.ex}: write ${row.ex}`, () => {
    const root = repoWithItems();
    try {
      const f = A10[row.ex];
      assert.equal(/^exit 0/.test(row['esperado: saída']), f.status === 0, 'fixture status agrees with the row');
      assert.equal(/^(igual|nenhum criado)/.test(row['esperado: arquivo']), !f.changed, 'fixture file effect agrees with the row');
      const rel = f.doc ?? TARGET;
      if (f.doc === 'docs/features/2026-12-01-feat.md') put(root, rel, doc({}));
      const before = existsSync(join(root, rel)) ? readFileSync(join(root, rel), 'utf8') : null;
      const args = f.nd ? ['write', rel, '--nao-determinada', ...f.nd] : ['write', rel, '--entry', f.entry];
      const r = cli(root, ...args);
      assert.equal(r.status, f.status, out(r));
      if (f.msg) assert.match(out(r), f.msg);
      const after = existsSync(join(root, rel)) ? readFileSync(join(root, rel), 'utf8') : null;
      if (f.changed) {
        assert.notEqual(after, before);
        for (const s of f.has ?? [f.entry]) assert.ok(after.includes(s), s);
      } else assert.equal(after, before, 'file must not change');
      if (row.ex === 'f') assert.equal(existsSync(join(root, rel)), false);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
}

// ---------------------------------------------------------------- R-3
test('R-3: sum of porClasse = docs with a valid final line whose class is not não-se-aplica', () => {
  const root = repo();
  let seed = 12345;
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  const withSlug = ['lacuna-de-spec', 'implementação', 'regressão'];
  const noSlug = ['externa', 'desconhecida', 'não-determinada', 'não-se-aplica'];
  try {
    for (let it = 0; it < 30; it++) {
      rmSync(join(root, 'docs'), { recursive: true, force: true });
      let expected = 0;
      const n = rnd(7);
      for (let i = 0; i < n; i++) {
        const dir = rnd(2) ? 'fixes' : 'hotfixes';
        const date = rnd(4) === 0 ? null : `2026-${String(10 + rnd(3)).padStart(2, '0')}-${String(1 + rnd(27)).padStart(2, '0')}`;
        const kind = rnd(6);
        let t;
        if (kind === 0) t = doc({ date });
        else if (kind === 1) t = doc({ date, lines: ['- **docs:** bug · origem: — · confiança: alta · evidência: — · motivo: x'] });
        else {
          const cls = kind < 4 ? withSlug[rnd(3)] : noSlug[rnd(4)];
          const line = withSlug.includes(cls) ? slugOf(cls, slugs(`item-${rnd(3)}`)) : slugOf(cls);
          t = doc({ date, lines: [line] });
          if (cls !== 'não-se-aplica') expected++;
        }
        put(root, `docs/${dir}/2026-12-01-d${i}.md`, t);
      }
      const j = json(cli(root, 'report', '--json'));
      const sum = Object.values(j.porClasse).reduce((a, b) => a + b, 0);
      assert.equal(sum, expected, `iteration ${it}`);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

import { originReport as bulletOriginReport } from './origem.mjs';

test('rastreio-origem-defeito AC-13 dates a doc built from the fix template (bulleted "- **Date:**"), not under semData', () => {
  const tpl = readFileSync(join(HOOKS, '..', '..', 'docs', 'templates', 'fix.md'), 'utf8')
    .replace('<YYYY-MM-DD>', '2026-12-01')
    .replace(/^## Origem\n[\s\S]*?(?=^## )/m, `## Origem\n- **docs:** regressão · origem: \`item-a\` · confiança: alta · evidência: — · motivo: o item a mudou o filtro sem o fuso\n\n`);
  const rep = bulletOriginReport([{ path: 'docs/fixes/2026-12-01-x.md', text: tpl }]);
  assert.deepEqual(rep.semData, []);
  assert.deepEqual(rep.porSemana, { '2026-W49': 1 });
});

test('rastreio-origem-defeito AC-14 backfillPending lists a fix doc dated only by the bulleted "- **Date:**" line', () => {
  const docsRoot = join(mkdtempSync(join(tmpdir(), 'bullet-bf-')), 'docs');
  mkdirSync(join(docsRoot, 'fixes'), { recursive: true });
  writeFileSync(join(docsRoot, 'fixes', '2026-11-20-x.md'), '# Fix: x\n\n- **Date:** 2026-11-20\n- **Kind:** bug\n\n## Em resumo\n\nr\n');
  assert.deepEqual(backfillPending({ docsRoot }), [{ path: 'docs/fixes/2026-11-20-x.md', slug: 'x', date: '2026-11-20' }]);
});

// ---------------------------------------------------------------- gate round 1 (folded)
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { main as origemMain } from './origem.mjs';

const lockFamily = (root) => readdirSync(join(root, '.git')).filter((n) => n.startsWith('origem-backfill.lock')).sort();

test('rastreio-origem-defeito AC-14: over a stale lock, a session that runs whole inside another one\'s takeover leaves one winner and its lock', () => {
  const root = repo();
  try {
    pend(root, 'docs/fixes/2026-11-01-a.md', '2026-11-01');
    ageLock(root, 7);
    const real = fs.readdirSync;
    const codes = {};
    let inner = null;
    fs.readdirSync = function (...a) {
      if (!inner) {
        fs.readdirSync = real;
        syncBuiltinESMExports();
        inner = statSync(lockPath(root), { throwIfNoEntry: false }) ? 'stale lock seen' : 'no lock';
        codes.B = origemMain(['backfill', 'next'], root);
        inner = statSync(lockPath(root)).mtimeMs;
      }
      return real.apply(this, a);
    };
    syncBuiltinESMExports();
    try {
      codes.A = origemMain(['backfill', 'next'], root);
    } finally {
      fs.readdirSync = real;
      syncBuiltinESMExports();
    }
    assert.equal(typeof inner, 'number', 'the inner session ran between the age check and the takeover');
    assert.deepEqual([codes.A, codes.B].sort(), [0, 1], `exactly one session takes the batch: ${JSON.stringify(codes)}`);
    assert.equal(codes.B, 0, 'the session that took the lock first wins');
    assert.equal(statSync(lockPath(root)).mtimeMs, inner, 'the winner\'s fresh lock stays in place');
    assert.deepEqual(lockFamily(root), ['origem-backfill.lock']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('rastreio-origem-defeito AC-14: taking over a stale lock leaves no copy of it behind', () => {
  const root = repo();
  try {
    pend(root, 'docs/fixes/2026-11-01-a.md', '2026-11-01');
    ageLock(root, 7);
    const r = cli(root, 'backfill', 'next');
    assert.equal(r.status, 0, out(r));
    assert.deepEqual(lockFamily(root), ['origem-backfill.lock']);
    assert.ok(Date.now() - statSync(lockPath(root)).mtimeMs < 3600 * 1000, 'a fresh lock replaced the stale one');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('rastreio-origem-defeito AC-13: report and backfill skip the index.md of docs/fixes and docs/hotfixes (only dated item docs count)', () => {
  const root = repo();
  try {
    put(root, 'docs/fixes/index.md', doc({ date: '2026-11-05' }));
    put(root, 'docs/hotfixes/index.md', doc({ date: '2026-11-05' }));
    pend(root, 'docs/fixes/2026-11-01-a.md', '2026-11-01');
    const j = json(cli(root, 'report', '--json'));
    assert.deepEqual(j.semOrigem, ['docs/fixes/2026-11-01-a.md']);
    assert.deepEqual(backfillPending({ docsRoot: join(root, 'docs') }).map((x) => x.path), ['docs/fixes/2026-11-01-a.md']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
