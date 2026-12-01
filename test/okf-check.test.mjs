// Feature docs-open-knowledge-format — the validator `.claude/hooks/okf-check.mjs`
// (checkBundle and its command line) over synthetic bundles in os.tmpdir():
// frontmatter (AC-14), type (AC-15), fields (AC-16 to AC-18), links (AC-19),
// indexes (AC-20, AC-21), files out of scope (AC-22), the CLI (AC-23), personal
// data (AC-34) and the exception list (AC-35). Every case is an approved row.
// Run: node --test .claude/hooks/okf-check.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import {
  CHECK,
  block,
  check,
  cli,
  code,
  drop,
  isConverted,
  okFile,
  okfCheck,
  pairList,
  put,
  report,
  ruleList,
  specRows,
  spans,
  tmpBundle,
  tree,
  unescapeNl,
  validBundle,
} from './okf-kit.test.mjs';

async function withBundle(fn) {
  const { base, root } = tmpBundle();
  try {
    return await fn(root, base);
  } finally {
    drop(base);
  }
}

const FULL = ['type: Guide', 'title: "A"', 'description: "A"', 'timestamp: 2026-01-01T00:00:00Z'];
const BODY = '# A\n\nTexto.\n';
const of = (res, file) => res.errors.filter((e) => e.file === file);
const rules = (res, file) => of(res, file).map((e) => e.rule);
const pairs = (errs) => errs.map((e) => `${e.rule} · ${e.detail}`);
const isLink = (x) => /^(!?\[|<)/.test(x);

// A block where `line` replaces the field of the same key (or is added).
function withLine(line, fields = FULL) {
  const key = /^([a-z][a-z0-9_-]*):/.exec(line)?.[1];
  const kept = key ? fields.filter((l) => !l.startsWith(`${key}:`)) : fields;
  return block([...kept, line]);
}

// ------------------------------------------------------------------- AC-14

function ac14(cell) {
  const s = spans(cell);
  if (/^bloco válido com `type`/.test(cell)) return block(FULL) + BODY;
  if (/sem bloco; linha 1/.test(cell)) return `${s[0]}\n\nTexto.\n`;
  if (/linha em branco e depois o bloco/.test(cell)) return `\n${block(FULL)}${BODY}`;
  if (/arquivo vazio/.test(cell)) return '';
  if (/sem `---` de fechamento/.test(cell)) return `---\n${FULL.join('\n')}\n${BODY}`;
  if (/duas vezes/.test(cell)) return block([...FULL, 'title: "B"']) + BODY;
  if (/régua/.test(cell)) return `${block(FULL)}# A\n\nUm.\n\n---\n\nDois.\n`;
  if (/BOM/.test(cell)) return `﻿${block(FULL)}${BODY}`;
  if (/fim de linha/.test(cell)) return `${block(FULL)}${BODY}`.replaceAll('\n', '\r\n');
  if (/linha de fechamento/.test(cell)) return `---\n${FULL.join('\n')}\n${s[0]}\n${BODY}`;
  if (/indentado com tab/.test(cell)) return block([...FULL, 'tags:', '\t- a']) + BODY;
  if (/sem bloco e com link/.test(cell)) return `# A\n\nVer ${s[0]} aqui.\n`;
  return withLine(s[0]) + BODY;
}

for (const row of specRows('docs-open-knowledge-format', 'AC-14')) {
  const cell = row['início de `knowledge/a.md` (resto do bundle válido)'];
  test(`AC-14.${row.ex}: knowledge/a.md opening with ${cell} → ${row['esperado: erros']}`, () =>
    withBundle(async (root) => {
      const content = ac14(cell);
      validBundle(root, { 'knowledge/a.md': content });
      const res = await check(root);
      assert.deepEqual(rules(res, 'knowledge/a.md'), ruleList(row['esperado: erros']));
      const read = /`title` lido como (.*)$/.exec(row['esperado: erros']);
      if (read) {
        const { parseFrontmatter } = await okfCheck();
        assert.equal(parseFrontmatter(content).data.title, code(read[1]));
      }
    }));
}

// ------------------------------------------------------------------- AC-15

for (const row of specRows('docs-open-knowledge-format', 'AC-15')) {
  test(`AC-15.${row.ex}: ${row.arquivo} with type ${row['`type` no bloco']} → ${row['esperado: erros']}`, () =>
    withBundle(async (root) => {
      const file = code(row.arquivo);
      const content = /sem frontmatter/.test(row.arquivo) ? BODY : withLine(`type: ${code(row['`type` no bloco'])}`) + BODY;
      validBundle(root, { [file]: content });
      const res = await check(root);
      assert.deepEqual(rules(res, file), ruleList(row['esperado: erros']));
    }));
}

// The closed OKF_TYPES vocabulary (14 types, in order) is pinned by retire-lane AC-24.a in
// retire-lane-okf.test.mjs, which replaces the 13-type test of item 2 AC-2.

// ------------------------------------------------------------------- AC-16

function ac16(cell) {
  let fields = [...FULL];
  for (const m of cell.matchAll(/sem `([a-z]+)`/g)) fields = fields.filter((l) => !l.startsWith(`${m[1]}:`));
  for (const line of spans(cell).filter((x) => x.includes(':'))) {
    const key = line.split(':')[0];
    fields = [...fields.filter((l) => !l.startsWith(`${key}:`)), line];
  }
  return block(fields) + BODY;
}

for (const row of specRows('docs-open-knowledge-format', 'AC-16')) {
  test(`AC-16.${row.ex}: block of knowledge/a.md ${row['bloco de `knowledge/a.md`']} → ${row['esperado: erros (rule · detail)']}`, () =>
    withBundle(async (root) => {
      validBundle(root, { 'knowledge/a.md': ac16(row['bloco de `knowledge/a.md`']) });
      const res = await check(root);
      assert.deepEqual(pairs(of(res, 'knowledge/a.md')), pairList(row['esperado: erros (rule · detail)']));
    }));
}

// ------------------------------------------------------------------- AC-17

for (const row of specRows('docs-open-knowledge-format', 'AC-17')) {
  test(`AC-17.${row.ex}: timestamp ${row['`timestamp`']} → ${row['esperado: erros']}`, () =>
    withBundle(async (root) => {
      validBundle(root, { 'knowledge/a.md': withLine(`timestamp: ${code(row['`timestamp`'])}`) + BODY });
      const res = await check(root);
      assert.deepEqual(rules(res, 'knowledge/a.md'), ruleList(row['esperado: erros']));
    }));
}

// ------------------------------------------------------------------- AC-18

for (const row of specRows('docs-open-knowledge-format', 'AC-18')) {
  const cell = row['linha(s) no bloco de `knowledge/a.md`'];
  test(`AC-18.${row.ex}: ${cell} → ${row['esperado: erros']}`, () =>
    withBundle(async (root) => {
      validBundle(root, { 'knowledge/a.md': block([...FULL, ...spans(cell)]) + BODY });
      const res = await check(root);
      assert.deepEqual(rules(res, 'knowledge/a.md'), ruleList(row['esperado: erros']));
    }));
}

// ------------------------------------------------------------------- AC-19

const AC19 = specRows('docs-open-knowledge-format', 'AC-19');
const AC19_COL = Object.keys(AC19[0]).find((k) => k.startsWith('link em'));
const [AC19_FILE, ...AC19_EXISTING] = spans(AC19_COL);

function ac19Body(cell) {
  const s = spans(cell);
  const links = s.filter(isLink);
  if (/código inline/.test(cell)) return `Ver \`${links[0]}\` aqui.\n`;
  if (/bloco cercado/.test(cell)) return `\`\`\`\n${links[0]}\n\`\`\`\n`;
  if (/comentário HTML/.test(cell)) return `<!-- ${links[0]} -->\n`;
  if (/duas linhas/.test(cell)) return `Ver [um\ndois](${s[0]}) aqui.\n`;
  return `${links.map((l) => `Ver ${l} aqui.`).join('\n\n')}\n`;
}

for (const row of AC19) {
  test(`AC-19.${row.ex}: link ${row[AC19_COL]} in ${AC19_FILE} → ${row['esperado: erros']}`, () =>
    withBundle(async (root) => {
      const files = { [AC19_FILE]: okFile(AC19_FILE, { body: `# A\n\n${ac19Body(row[AC19_COL])}` }) };
      for (const f of AC19_EXISTING) files[f] = isConverted(f) ? true : '# R\n';
      validBundle(root, files);
      const res = await check(root);
      assert.deepEqual(rules(res, AC19_FILE), ruleList(row['esperado: erros']));
      const order = spans(row['esperado: erros']).filter((x) => x.startsWith('/'));
      if (order.length) assert.deepEqual(of(res, AC19_FILE).map((e) => e.detail), order);
    }));
}

// ------------------------------------------------------------------- AC-20

// Rows whose premise item 2 (pipeline-escreve-okf) replaced. AC-2 of item 2:
// every `.md` outside dot names is converted, so `reports/README.md` (row g, once
// "not converted") now makes `reports/` need an index and is itself a legacy
// name — this AC's own rule, as in row d: index-legacy for it, index-missing for
// the folder.
const AC20_ITEM2 = {
  g: (s) => ({ by: 'item 2 AC-2', want: [`index-legacy · ${s[0]}${s[1]}`, `index-missing · ${s[0]}`] }),
};

for (const row of specRows('docs-open-knowledge-format', 'AC-20')) {
  const cell = row['árvore do fixture (resto válido)'];
  const now = AC20_ITEM2[row.ex]?.(spans(cell));
  const title = now ? `AC-20.${row.ex} (${now.by}): ${cell} → ${now.want.join(' and ')}` : `AC-20.${row.ex}: ${cell} → ${row['esperado: erros (rule · file)']}`;
  test(title, () =>
    withBundle(async (root) => {
      const s = spans(cell);
      const folder = s[0];
      let dir = folder;
      let ownIndex = false;
      const files = {};
      for (const x of s.slice(1)) {
        if (x.endsWith('/')) {
          dir = folder + x;
          continue;
        }
        if (x === 'index.md') {
          if (dir === folder && !/sem `index\.md`/.test(cell)) ownIndex = true;
          continue;
        }
        const rel = dir + x;
        files[rel] = isConverted(rel) ? true : x.endsWith('.md') ? '# X\n' : 'x';
      }
      validBundle(root, files, { noIndex: ownIndex ? [] : [folder] });
      const res = await check(root);
      const got = res.errors.filter((e) => e.rule === 'index-missing' || e.rule === 'index-legacy').map((e) => `${e.rule} · ${e.file}`);
      assert.deepEqual(got.sort(), (now ? now.want : pairList(row['esperado: erros (rule · file)'])).sort());
    }));
}

// ------------------------------------------------------------------- AC-21

const BASE21 = { 'knowledge/c.md': true, 'knowledge/modules/m.md': true, 'features/2026-01-01-a.md': true };
const KNOW = ['/knowledge/c.md', '/knowledge/modules/index.md'];
const BLOCK = (line) => `\n<!-- okf:index:start -->\n${line}\n<!-- okf:index:end -->\n`;

const ac21 = {
  a: () => [{}, {}],
  b: (s) => [{}, { skip: { 'knowledge/': [s[1]] } }],
  c: (s) => [{}, { skip: { 'knowledge/': [s[1]] } }],
  d: (s) => [{ 'knowledge/index.md': indexOf('knowledge/', KNOW.map((t) => (t === s[2] ? s[1] : t))) }, {}],
  e: (s) => [{}, { skip: { '': [s[1]] } }],
  // Item 2 AC-2: reports/r.md and analise.md are now converted (valid here);
  // the root index.md still leaves both out.
  f: (s) => [{ [`${s[1]}r.md`]: true, [s[2]]: true }, { skip: { '': [`/${s[1]}index.md`, `/${s[2]}`] } }],
  g: (s) => [{ 'knowledge/index.md': indexOf('knowledge/', KNOW.filter((t) => t !== `/${s[0]}`), BLOCK(`- [C](/${s[0]}) — Desc C`)) }, {}],
  h: (s) => [{ 'knowledge/index.md': indexOf('knowledge/', KNOW.filter((t) => t !== s[1]), `\nVer \`[c](${s[1]})\` aqui.\n`) }, {}],
  i: (s) => [{ 'knowledge/index.md': indexOf('knowledge/', KNOW.filter((t) => !t.endsWith(s[1].slice(1))), `\n- [c](${s[1]})\n`) }, {}],
  j: (s) => [{ [`${s[0]}x.md`]: true }, { noIndex: [s[0]], skip: { 'knowledge/': [`/${s[0]}index.md`] } }],
  k: (s) => [{}, { skip: { '': [s[1]] } }],
};

// A curated index of `folder` linking `targets` (and `extra` after them).
function indexOf(folder, targets, extra = '') {
  return (
    block(['type: Index', `title: ${JSON.stringify(`Índice ${folder}`)}`, 'description: "Índice curado."', 'timestamp: 2026-01-01T00:00:00Z']) +
    `# Índice\n\n${targets.map((t) => `- [${t}](${t})`).join('\n')}\n${extra}`
  );
}

// Rows whose premise item 2 (pipeline-escreve-okf) replaced. Row f said
// `reports/` and `analise.md` were "not converted"; item 2 AC-2 (row d) makes the
// root index.md link `/reports/index.md`, and this AC's own rule (every converted
// sibling) makes it link `analise.md`, now converted by item 2 AC-1 f.
const AC21_ITEM2 = {
  f: (s) => ({ by: 'item 2 AC-2 d', want: [`index-incomplete · ${s[1]}index.md`, `index-incomplete · ${s[2]}`] }),
};

for (const row of specRows('docs-open-knowledge-format', 'AC-21')) {
  const now = AC21_ITEM2[row.ex]?.(spans(row.situação));
  const title = now
    ? `AC-21.${row.ex} (${now.by}): ${row.situação.replace(/ \(não convertidos\)$/, '')} → ${now.want.join(' and ')}`
    : `AC-21.${row.ex}: ${row.situação} → ${row['esperado: erros (rule · detail)']}`;
  test(title, () =>
    withBundle(async (root) => {
      const build = ac21[row.ex];
      assert.ok(build, `AC-21.${row.ex} has a fixture`);
      const [extra, opts] = build(spans(row.situação));
      validBundle(root, { ...BASE21, ...extra }, opts);
      const res = await check(root);
      const want = now ? now.want : pairList(row['esperado: erros (rule · detail)']);
      if (!want.length && /todos os índices/.test(row.situação)) assert.deepEqual(res.errors, []);
      const got = pairs(res.errors.filter((e) => e.rule === 'index-incomplete' || e.rule === 'link-relative'));
      assert.deepEqual(got.sort(), want.sort());
    }));
}

// ------------------------------------------------------------------- AC-22

// Rows whose premise item 2 (pipeline-escreve-okf) replaced. Item 2 AC-1/AC-2:
// every `.md` outside dot names is now converted and validated like any converted
// file, so these files are no longer "not converted". Each now carries the errors
// of the item-1 AC-14 row with the same opening (b: no block; e: block never
// closed; s: no block and a relative link).
const AC14 = specRows('docs-open-knowledge-format', 'AC-14');
const AC22_ITEM2 = {
  a: { by: 'item 2 AC-2 a', like: 'b' },
  b: { by: 'item 2 AC-2', like: 's' },
  c: { by: 'item 2 AC-1 e, AC-2', like: 'b' },
  d: { by: 'item 2 AC-1 f, AC-2', like: 'b' },
  g: { by: 'item 2 AC-2', like: 'e' },
};

for (const row of specRows('docs-open-knowledge-format', 'AC-22')) {
  const sup = AC22_ITEM2[row.ex];
  const likeRow = sup && AC14.find((r) => r.ex === sup.like);
  const title = sup
    ? `AC-22.${row.ex} (${sup.by}): ${row['arquivo não convertido']} (${row.conteúdo}), now converted → its errors as AC-14.${sup.like}: ${likeRow?.['esperado: erros']}`
    : `AC-22.${row.ex}: ${row['arquivo não convertido']} (${row.conteúdo}) → ${row['esperado: erros']}`;
  test(title, () =>
    withBundle(async (root) => {
      const files = { 'knowledge/a.md': true };
      const content = /link/.test(row.conteúdo)
        ? `# R\n\nVer ${spans(row.conteúdo).find(isLink)} aqui.\n`
        : /inválido/.test(row.conteúdo)
          ? '---\ntitle "x"\n# X\n'
          : '# X\n\nTexto.\n';
      const targets = spans(row['arquivo não convertido']);
      for (const f of targets) files[f] = content;
      validBundle(root, files);
      const res = await check(root);
      if (sup) {
        assert.ok(likeRow, `AC-14.${sup.like} exists`);
        assert.equal(targets.length, 1, `AC-22.${row.ex} names one file`);
        assert.deepEqual(rules(res, targets[0]), ruleList(likeRow['esperado: erros']));
        return;
      }
      assert.deepEqual(res.errors.map((e) => e.rule), ruleList(row['esperado: erros']));
    }));
}

// ------------------------------------------------------------------- AC-23

const AC23 = specRows('docs-open-knowledge-format', 'AC-23');

function ac23Args(cmd, root, base) {
  return cmd
    .split(' ')
    .filter(Boolean)
    .map((t) => {
      if (t === '<fixture>') return root;
      if (t.startsWith('<tmp>/')) return join(base, t.slice(6));
      if (t === '<arquivo-comum>') return put(base, 'arquivo-comum.txt', 'x\n');
      if (t === '<link-simbólico-para-o-fixture>') {
        const link = join(base, 'link');
        symlinkSync(root, link);
        return link;
      }
      return t;
    });
}

for (const row of AC23) {
  test(`AC-23.${row.ex}: okf-check ${row.comando} on ${row.bundle} → exit ${row['esperado: exit']}, ${row['esperado: stdout']}`, () =>
    withBundle(async (root, base) => {
      const bundle = row.bundle;
      const s = spans(bundle);
      let secret = null;
      if (/^válido$|^—$/.test(bundle.trim())) validBundle(root, { 'knowledge/a.md': true });
      else if (/com link/.test(bundle)) {
        const [linker, target, noTitle] = s;
        validBundle(root, {
          [linker]: okFile(linker, { body: `# B\n\nVer [c](${target}) aqui.\n` }),
          [noTitle]: block(FULL.filter((l) => !l.startsWith('title:'))) + BODY,
        });
      } else if (/bundle vazio/.test(bundle)) {
        // only the root folder
      } else if (/^inválido$/.test(bundle.trim())) validBundle(root, { 'knowledge/a.md': BODY });
      else if (/linha 2 do bloco/.test(bundle)) {
        secret = /"([^"]+)"/.exec(s[1])[1];
        validBundle(root, { [s[0]]: `---\n${s[1]}\n${FULL.join('\n')}\n---\n${BODY}` });
      } else if (/sem índice/.test(bundle)) {
        validBundle(root, { [`${s[0]}${s[1]}`]: BODY }, { noIndex: [s[0]] });
      } else if (/sem permissão de leitura/.test(bundle)) {
        validBundle(root, { [s[0]]: true });
        chmodSync(join(root, s[0]), 0o000);
      } else assert.fail(`AC-23.${row.ex}: no fixture for "${bundle}"`);

      const cmd = code(row.comando);
      const args = ac23Args(cmd, root, base);
      const exit = Number(code(row['esperado: exit']));
      const unreadable = /sem permissão de leitura/.test(bundle);
      const before = unreadable ? null : tree(root);
      const r = cli(CHECK, args);
      const want = row['esperado: stdout'];
      assert.equal(r.status, exit, `exit ${exit}; stdout ${r.stdout.slice(0, 300)}; stderr ${r.stderr.slice(0, 300)}`);
      if (exit === 2) {
        assert.equal(r.stdout, '', 'stdout empty');
        const cited = spans(bundle).find((x) => x.endsWith('.md'));
        if (/sem permissão/.test(bundle)) assert.ok(r.stderr.includes(cited), r.stderr);
        return;
      }
      if (/^exatamente/.test(want)) {
        const [json, nl] = spans(want);
        assert.equal(r.stdout, json + unescapeNl(nl));
      } else if (/^`\{/.test(want)) {
        assert.equal(r.stdout, `${code(want)}\n`);
      }
      const out = report(r);
      if (/duas vezes/.test(cmd + row.comando)) {
        const again = cli(CHECK, args);
        assert.equal(again.status, exit);
        assert.equal(again.stdout, r.stdout, 'same output twice');
        assert.deepEqual(tree(root), before, 'nothing written');
      }
      if (secret) {
        assert.ok(out.errors.some((e) => e.file === s[0] && e.rule === 'frontmatter-invalid' && e.detail === 'linha 2'), r.stdout);
        assert.equal(r.stdout.includes(secret) || r.stderr.includes(secret), false, 'the line content stays out of the report');
      }
      if (/antes de qualquer erro/.test(want)) {
        const first = JSON.parse(code(want));
        const at = out.errors.findIndex((e) => e.file === first.file && e.rule === first.rule && e.detail === first.detail);
        const file = `${s[0]}${s[1]}`;
        const firstOfFile = out.errors.findIndex((e) => e.file === file);
        assert.ok(at >= 0, `has ${JSON.stringify(first)}`);
        assert.ok(firstOfFile > at, `${file} has errors and they come after the folder's: ${r.stdout}`);
      }
      if (before) assert.deepEqual(tree(root), before, 'okf-check writes nothing');
    }));
}

// ------------------------------------------------------------------- AC-34

const AC34 = specRows('docs-open-knowledge-format', 'AC-34');
const a34 = AC34.find((r) => r.ex === 'a');
const PHONE = spans(a34['arquivo e conteúdo (resto válido)'])[1];
// Item 2 (pipeline-escreve-okf) AC-27: an entry carries `max` = the exact count
// of findPii occurrences in the doc (without it the entry protects nothing).
const ALLOW = (file, max) => JSON.stringify([{ file, motivo: 'o número é a evidência do bug', max }]);

// knowledge/a.md with `text` on line `n` (frontmatter = lines 1–6).
function onLine(n, text, { fence = false } = {}) {
  const lines = block(FULL).split('\n').slice(0, -1);
  while (lines.length < n - 1 - (fence ? 1 : 0)) lines.push(lines.length === 6 ? '# A' : 'Texto.');
  if (fence) lines.push('```');
  lines.push(text);
  if (fence) lines.push('```');
  lines.push('Fim.');
  return `${lines.join('\n')}\n`;
}

// Rows whose premise item 2 (pipeline-escreve-okf) replaced: d's list entry now
// needs `max` (AC-27 a: the doc carries the phone of row a once, so max 1); e's
// `reports/r.md` is now converted, so its phone is flagged (AC-2 f).
const AC34_ITEM2 = { d: 'item 2 AC-27 a: entry with max', e: 'item 2 AC-2 f: reports/ is converted' };

for (const row of AC34) {
  const cell = row['arquivo e conteúdo (resto válido)'];
  const by = AC34_ITEM2[row.ex];
  const reportsRow = /^`reports\//.test(cell);
  const title = by
    ? `AC-34.${row.ex} (${by}): ${cell} → ${reportsRow ? 'pii-suspect · linha <n of the phone>' : row['esperado: erros (rule · detail)']}`
    : `AC-34.${row.ex}: ${cell} → ${row['esperado: erros (rule · detail)']}`;
  test(title, () =>
    withBundle(async (root) => {
      const s = spans(cell);
      const lineN = (c) => Number(/linha (\d+)/.exec(c)?.[1] ?? 8);
      const files = {};
      let want = pairList(row['esperado: erros (rule · detail)']);
      if (/^o do exemplo a/.test(cell)) {
        files['knowledge/a.md'] = onLine(lineN(a34['arquivo e conteúdo (resto válido)']), `Ligue ${PHONE} hoje.`);
        if (/pii-allow/.test(cell)) files['.okf-pii-allow.json'] = ALLOW(s[0], 1);
      } else if (/bloco cercado/.test(cell)) files[s[0]] = onLine(lineN(cell), `Ligue ${PHONE} hoje.`, { fence: true });
      else if (/do frontmatter/.test(cell)) files[s[0]] = block(['type: Guide', 'title: "A"', s[1], 'timestamp: 2026-01-01T00:00:00Z']) + BODY;
      else if (reportsRow) {
        files['knowledge/a.md'] = true;
        files[s[0]] = `# R\n\nLigue ${s[1]} hoje.\n`;
        const at = files[s[0]].split('\n').findIndex((l) => l.includes(s[1])) + 1;
        want = [`pii-suspect · linha ${at}`];
      } else files[s[0]] = onLine(lineN(cell), `Contato ${s.slice(1).join(' e ')} hoje.`);
      validBundle(root, files);

      if (/conferindo a saída/.test(cell)) {
        const r = cli(CHECK, ['--root', root]);
        const out = report(r);
        assert.ok(out.errors.some((e) => e.rule === 'pii-suspect'), r.stdout);
        const leak = code(row['esperado: erros (rule · detail)']);
        assert.equal(r.stdout.includes(leak) || r.stderr.includes(leak), false, `${leak} stays out of the output`);
        return;
      }
      const res = await check(root);
      const got = res.errors.filter((e) => e.rule === 'pii-suspect');
      assert.deepEqual(pairs(got), want);
      if (reportsRow) for (const e of got) assert.equal(e.file, s[0]);
    }));
}

// ------------------------------------------------------------------- AC-35

const AC35 = specRows('docs-open-knowledge-format', 'AC-35');
const b35 = AC35.find((r) => r.ex === 'b');

// Rows whose premise item 2 (pipeline-escreve-okf) replaced: b's entry has no
// `max`, which AC-27 d makes `pii-allow-invalid` with the entry's path.
const AC35_ITEM2 = {
  b: (cell) => ({ by: 'item 2 AC-27 d: entry without max', want: JSON.parse(code(cell)).map((e) => `pii-allow-invalid · ${e.file}`) }),
};

for (const row of AC35) {
  const cell = row['conteúdo de `.okf-pii-allow.json`'];
  const now = AC35_ITEM2[row.ex]?.(cell);
  const title = now
    ? `AC-35.${row.ex} (${now.by}): .okf-pii-allow.json ${cell} → ${now.want.join(' and ')}`
    : `AC-35.${row.ex}: .okf-pii-allow.json ${cell} → ${row['esperado: erros (rule · detail)']}`;
  test(title, () =>
    withBundle(async (root) => {
      const files = { 'knowledge/a.md': true, 'reports/r.md': '# R\n' };
      if (/a mesma entrada de b duas vezes/.test(cell)) {
        const [entry] = JSON.parse(code(b35['conteúdo de `.okf-pii-allow.json`']));
        files['.okf-pii-allow.json'] = JSON.stringify([entry, entry]);
      } else if (!/arquivo ausente/.test(cell)) files['.okf-pii-allow.json'] = code(cell);
      validBundle(root, files);
      const res = await check(root);
      const got = res.errors.filter((e) => e.rule === 'pii-allow-invalid');
      for (const e of got) assert.equal(e.file, '.okf-pii-allow.json');
      assert.deepEqual(pairs(got), now ? now.want : pairList(row['esperado: erros (rule · detail)']));
    }));
}
