// Feature pipeline-escreve-okf — the bundle covers every `.md` of docs/: the
// type mapping of the migration (AC-1), the validator over the new converted
// files (AC-2), the indexes of the new folders (AC-3), the structure mode of
// the validator (AC-13), descriptionProblems (AC-25) and the property R-5.
// Every table case is an approved row (spec-rows/pipeline-escreve-okf.json).
// Run: node --test .claude/hooks/okf-pipeline2-scope.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lstatSync, mkdirSync, readlinkSync, rmSync, symlinkSync } from 'node:fs';
import { join, posix } from 'node:path';
import {
  CASES,
  CHECK,
  SEED,
  asTriples,
  cli,
  code,
  curatedIndex,
  descriptionOf,
  docWithLines,
  drop,
  genBundle,
  get,
  gitFixture,
  int,
  migrateOnce,
  mulberry32,
  okDoc,
  okfCheck,
  phoneInCell,
  pick,
  provisional,
  put,
  readFm,
  report,
  rm,
  setField,
  sorted,
  specRows,
  spans,
  stripFm,
  tmpBundle,
  tree,
  triples,
  writeBundle,
  writeBundle2,
} from './okf-pipeline2-kit.test.mjs';

async function withBundle(fn) {
  const { base, root } = tmpBundle();
  try {
    return await fn(root, base);
  } finally {
    drop(base);
  }
}

const GENERATED = '<!-- okf:generated -->';
const targetsOf = (text) => [...String(text).matchAll(/\]\((\/[^)\s]+)\)/g)].map((m) => m[1]);
const firstLine = (body) => body.split('\n').find((l) => l.trim() !== '') ?? '';

// ------------------------------------------------------------------- AC-1

for (const row of specRows('pipeline-escreve-okf', 'AC-1')) {
  const cell = row['caminho no bundle'];
  test(`AC-1.${row.ex}: migration of ${cell} (${row['estado antes']}) → type ${row['esperado: type']}`, () =>
    withBundle(async (root) => {
      await writeBundle2(root);
      const paths = spans(cell);
      const symlink = /link simbólico/.test(cell) ? paths.at(-1) : null;
      const files = paths.filter((p) => p !== symlink);
      for (const p of files) put(root, p, p.endsWith('.md') ? `# ${posix.basename(p, '.md')}\n\nTexto de ${p}.\n` : '<html><body>qualquer conteúdo</body></html>\n');
      if (symlink) {
        mkdirSync(join(root, posix.dirname(symlink)), { recursive: true });
        symlinkSync(posix.relative(posix.dirname(symlink), files[0]), join(root, symlink));
      }
      const before = Object.fromEntries(files.map((p) => [p, get(root, p)]));
      await migrateOnce(root);
      const want = row['esperado: type'];
      if (/^sem frontmatter/.test(want)) {
        for (const p of files) assert.equal(get(root, p), before[p], `${p} untouched`);
        if (symlink) {
          assert.ok(lstatSync(join(root, symlink)).isSymbolicLink(), `${symlink} is still a symlink`);
          assert.equal(readlinkSync(join(root, symlink)), posix.relative(posix.dirname(symlink), files[0]));
        }
        return;
      }
      const fm = readFm(get(root, files[0]));
      assert.ok(fm, `${files[0]} gained a frontmatter:\n${get(root, files[0])}`);
      assert.equal(fm.data.type, code(want));
    }));
}

test('AC-1: isConvertedPath is every .md outside a dot name or folder', async () => {
  const { isConvertedPath } = await okfCheck();
  for (const p of ['reports/r.md', 'qa/q.md', 'reunions/a.md', 'templates/feature.md', 'analise.md', 'outros/x/y.md', 'knowledge/a.md'])
    assert.equal(isConvertedPath(p), true, `${p} is converted`);
  for (const p of ['templates/artifact-pagina.html', '.rascunhos/x.md', 'reports/.oculto.md', 'reports/a.png'])
    assert.equal(isConvertedPath(p), false, `${p} is not converted`);
});

// ------------------------------------------------------------------- AC-2

// The ordered OKF_TYPES vocabulary is pinned by retire-lane AC-24.a in retire-lane-okf.test.mjs.

const ROOT_LINKS = ['/knowledge/index.md', '/log.md'];

// The fixture of each AC-2 row: built valid, then the row's defect applied.
const ac2 = {
  a: async (root, s) => {
    await writeBundle2(root, { [s[0]]: true });
    put(root, s[0], stripFm(get(root, s[0])));
  },
  b: async (root, s) => {
    await writeBundle2(root, { [s[0]]: true });
    put(root, s[0], setField(get(root, s[0]), 'type', s[1].split(': ')[1]));
  },
  c: async (root, s) => {
    const file = `${s[0]}${s[1]}`;
    await writeBundle2(root, { [file]: true });
    rmSync(join(root, s[0], 'index.md'), { force: true });
    put(root, s[2], curatedIndex('', [...ROOT_LINKS, s.find((x) => x.startsWith('/'))]));
  },
  d: async (root, s) => {
    await writeBundle2(root, { [s[0]]: true });
    put(root, s[2], curatedIndex('', ROOT_LINKS));
  },
  e: async (root, s) => {
    await writeBundle2(root);
    put(root, s[0], '<html><body>qualquer conteúdo</body></html>\n');
  },
  f: async (root, s, cell) => {
    const n = Number(/linha (\d+)/.exec(cell)[1]);
    await writeBundle2(root, { [s[0]]: docWithLines(s[0], { [n]: `Ligue ${phoneInCell(cell)} hoje` }) });
  },
};

for (const row of specRows('pipeline-escreve-okf', 'AC-2')) {
  const cell = row['arquivo e conteúdo (resto do bundle válido)'];
  test(`AC-2.${row.ex}: ${cell} → ${row['esperado: erros (file · rule · detail)']}`, () =>
    withBundle(async (root) => {
      assert.ok(ac2[row.ex], `AC-2.${row.ex} has a fixture`);
      await ac2[row.ex](root, spans(cell), cell);
      const { checkBundle } = await okfCheck();
      assert.deepEqual(sorted(asTriples(checkBundle(root).errors)), sorted(triples(row['esperado: erros (file · rule · detail)'])));
    }));
}

// ------------------------------------------------------------------- AC-3

const ac3 = {
  a: (root, s) => put(root, s[0], `${s[1]}\n\nTexto.\n`),
  b: (root, s) => {
    put(root, s[0], '# Feature: <name>\n\nTexto.\n');
    put(root, s[1], '<html></html>\n');
  },
  c: (root, s) => {
    put(root, s[0], '# Análise\n\nTexto.\n');
    put(root, s[1], '# Q\n\nTexto.\n');
  },
  d: (root, s) => put(root, s[0], '# Relatórios\n\nTexto curado.\n'),
  e: (root, s) => put(root, s[0], `# R\n\n${s[1]}\n\nTexto.\n`),
};

for (const row of specRows('pipeline-escreve-okf', 'AC-3')) {
  const cell = row['bundle (além de um `knowledge/a.md` válido)'];
  const want = row['esperado'];
  test(`AC-3.${row.ex}: ${cell} → ${want}`, () =>
    withBundle(async (root) => {
      assert.ok(ac3[row.ex], `AC-3.${row.ex} has a fixture`);
      put(root, 'knowledge/a.md', okDoc('knowledge/a.md'));
      ac3[row.ex](root, spans(cell));
      await migrateOnce(root);
      const w = spans(want);
      if (/gerado/.test(want)) {
        const text = get(root, w[0]);
        assert.ok(text !== null, `${w[0]} exists`);
        const fm = readFm(text);
        assert.ok(fm, `${w[0]} has a frontmatter`);
        assert.equal(firstLine(fm.body), GENERATED, `${w[0]} is generated`);
        const links = w.filter((x) => x.startsWith('/'));
        if (/linkando só/.test(want)) assert.deepEqual(targetsOf(fm.body), links);
        else for (const l of links) assert.ok(fm.body.split('\n').some((x) => x.includes(`](${l})`)), `a line links ${l}`);
      } else if (/da raiz linka/.test(want)) {
        const text = get(root, 'index.md') ?? '';
        for (const l of w.filter((x) => x.startsWith('/'))) assert.ok(targetsOf(text).includes(l), `index.md links ${l}:\n${text}`);
      } else if (/renomeado para/.test(want)) {
        assert.equal(get(root, spans(cell)[0]), null, `${spans(cell)[0]} renamed away`);
        const text = get(root, w[0]);
        assert.ok(text !== null, `${w[0]} exists`);
        assert.ok(!text.includes(w[1]), `${w[0]} is curated (no ${w[1]})`);
      } else if (/sem linha para/.test(want)) {
        const log = get(root, w[0]) ?? '';
        assert.ok(log.includes('# ') || readFm(log), 'log.md exists');
        assert.ok(!log.includes(`/${w[1]}`), `log.md has no line for ${w[1]}:\n${log}`);
        // The folder was converted at all (the row is not vacuous).
        assert.ok(get(root, 'reports/index.md') !== null, 'reports/index.md generated');
      } else assert.fail(`AC-3.${row.ex}: no assertion for ${want}`);
    }));
}

// ------------------------------------------------------------------- AC-13

// The fixture of each AC-13 row: a git fixture (base = valid bundle), then the
// row's change in the item's working tree.
async function ac13(row) {
  const cell = /^o mesmo da linha (\w)/.exec(row['estado (resto do bundle válido)'])
    ? specRows('pipeline-escreve-okf', 'AC-13').find((r) => r.ex === /^o mesmo da linha (\w)/.exec(row['estado (resto do bundle válido)'])[1])['estado (resto do bundle válido)']
    : row['estado (resto do bundle válido)'];
  const s = spans(cell);
  const fx = await gitFixture();
  const { root } = fx;
  const a = 'knowledge/a.md';
  if (/sem frontmatter/.test(cell)) put(root, s[0], stripFm(get(root, s[0])));
  else if (/curado sem link/.test(cell)) put(root, s[0], curatedIndex('knowledge/', ['/knowledge/b.md']));
  else if (/texto provisório/.test(cell)) {
    const text = setField(get(root, a), 'description', JSON.stringify(await provisional()));
    put(root, a, `${text}\nParágrafo novo do item.\n`);
  } else if (/pasta `reports\/`/.test(cell)) {
    put(root, `reports/${s[1]}`, okDoc(`reports/${s[1]}`));
    put(root, 'index.md', curatedIndex('', ['/knowledge/index.md', '/log.md', s.find((x) => x.startsWith('/'))]));
  } else if (/com o link/.test(cell)) put(root, a, `${get(root, a)}\nVer ${s[1]} aqui.\n`);
  else if (/link relativo cujo alvo/.test(cell)) {
    const n = Number(/linha (\d+)/.exec(cell)[1]);
    put(root, a, docWithLines(a, { [n]: `Ver [x](./${phoneInCell(cell)}.md) aqui.` }));
  } else if (/telefone/.test(cell)) {
    const n = Number(/linha (\d+)/.exec(cell)[1]);
    put(root, a, docWithLines(a, { [n]: `Ligue ${phoneInCell(cell)} hoje` }));
  } else if (!/^CLI/.test(cell)) assert.fail(`AC-13.${row.ex}: no fixture for ${cell}`);
  return fx;
}

for (const row of specRows('pipeline-escreve-okf', 'AC-13')) {
  const want = row['esperado: erros (file · rule · detail)'];
  test(`AC-13.${row.ex}: ${row['estado (resto do bundle válido)']} in mode ${row.modo} → ${want}`, async () => {
    const fx = await ac13(row);
    try {
      const { root } = fx;
      if (/^CLI/.test(row['estado (resto do bundle válido)'])) {
        const args = code(row['estado (resto do bundle válido)'])
          .split(' ')
          .map((t) => (t === '<fixture>' ? root : t));
        const r = cli(CHECK, args);
        assert.equal(r.status, Number(/exit `(\d+)`/.exec(want)[1]), r.stderr);
        const usage = /começa por `([^`]+)`/.exec(want)[1];
        assert.ok(r.stderr.split('\n').some((l) => l.startsWith(usage)), `stderr starts with the usage line: ${r.stderr}`);
        return;
      }
      const { checkBundle } = await okfCheck();
      const structure = row.modo === 'estrutura';
      const res = structure ? checkBundle(root, { mode: 'structure' }) : checkBundle(root);
      const expected = sorted(triples(want));
      assert.deepEqual(sorted(asTriples(res.errors)), expected);
      if (structure) {
        const r = cli(CHECK, ['--root', root, '--structure']);
        assert.ok(r.status === 0 || r.status === 1, `okf-check --structure runs (exit ${r.status}): ${r.stderr.slice(0, 300)}`);
        assert.deepEqual(sorted(asTriples(report(r).errors)), expected, 'the CLI --structure reports the same');
      }
    } finally {
      rm(fx.dir);
    }
  });
}

test('AC-13: FINISH_ONLY_RULES and SPEC_BLOCKING_RULES are the lists of the Interface', async () => {
  const m = await okfCheck();
  assert.deepEqual(m.FINISH_ONLY_RULES, ['index-missing', 'index-incomplete', 'description-mecanica']);
  assert.deepEqual(m.SPEC_BLOCKING_RULES, ['frontmatter-missing', 'frontmatter-invalid', 'link-relative', 'link-broken', 'pii-suspect']);
});

// ------------------------------------------------------------------- AC-25

for (const row of specRows('pipeline-escreve-okf', 'AC-25')) {
  test(`AC-25.${row.ex}: descriptionProblems(${row.description}) → ${row['esperado']}`, async () => {
    const m = await okfCheck();
    assert.equal(typeof m.descriptionProblems, 'function', 'okf-check.mjs exports descriptionProblems()');
    const want = JSON.parse(code(row['esperado']));
    assert.deepEqual(m.descriptionProblems(await descriptionOf(row.description)), want);
  });
}

test('AC-25: PROVISIONAL_DESCRIPTION is the provisional text of the vocabulary', async () => {
  assert.equal(await provisional(), 'Descrição provisória: troque por uma frase em pt-BR sobre o que o item entrega.');
});

// ------------------------------------------------------------------- R-5

// Structure and index defects seeded into a migrated bundle.
function seedDefects(rng, root) {
  const files = Object.keys(tree(root)).filter((f) => f.endsWith('.md'));
  const docs = files.filter((f) => posix.basename(f) !== 'index.md' && f !== 'log.md');
  const indexes = files.filter((f) => f !== 'index.md' && posix.basename(f) === 'index.md');
  if (indexes.length && rng() < 0.4) rmSync(join(root, pick(rng, indexes)));
  if (rng() < 0.3) put(root, `extra${int(rng, 1, 3)}/nota.md`, okDoc('extra/nota.md'));
  if (docs.length && rng() < 0.3) {
    const f = pick(rng, docs);
    put(root, f, stripFm(get(root, f) ?? ''));
  }
  if (docs.length && rng() < 0.3) {
    const f = pick(rng, docs);
    put(root, f, `${get(root, f)}\nVer [r](./nao-existe.md) aqui.\n`);
  }
  if (docs.length && rng() < 0.2) {
    const f = pick(rng, docs);
    const text = get(root, f);
    if (readFm(text)) put(root, f, setField(text, 'type', 'Relatorio'));
  }
}

test('R-5: checkBundle(B, { mode: "structure" }).errors = the errors of checkBundle(B) whose rule is not in FINISH_ONLY_RULES, same order (100 seeded bundles)', async () => {
  const m = await okfCheck();
  assert.ok(Array.isArray(m.FINISH_ONLY_RULES), 'okf-check.mjs exports FINISH_ONLY_RULES');
  const rng = mulberry32(SEED);
  let finishOnly = 0;
  for (let c = 0; c < CASES; c++) {
    const { base, root } = tmpBundle();
    try {
      writeBundle(root, genBundle(rng).files);
      if (rng() < 0.8) await migrateOnce(root);
      seedDefects(rng, root);
      const full = m.checkBundle(root).errors;
      const structure = m.checkBundle(root, { mode: 'structure' }).errors;
      finishOnly += full.filter((e) => m.FINISH_ONLY_RULES.includes(e.rule)).length;
      assert.deepEqual(structure, full.filter((e) => !m.FINISH_ONLY_RULES.includes(e.rule)), `case ${c}`);
    } finally {
      drop(base);
    }
  }
  assert.ok(finishOnly > 0, 'the seeded bundles exercised the finish-only rules');
});
