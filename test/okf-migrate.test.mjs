// Feature docs-open-knowledge-format — the migration (`scripts/okf-migrate.mjs`
// › migrateBundle) over synthetic bundles in os.tmpdir(): frontmatter fields
// (AC-1 to AC-6), links (AC-7, AC-8), renames (AC-9), generated and curated
// indexes (AC-10, AC-11) and log.md (AC-12). Every case comes from the approved
// rows (`specRows`).
// Run: node --test .claude/hooks/okf-migrate.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, rmSync } from 'node:fs';
import { join, posix } from 'node:path';
import {
  MIGRATE,
  NOW,
  NOW_ISO,
  block,
  cli,
  code,
  drop,
  entries,
  fmOf,
  get,
  gitCommit,
  gitInit,
  indexFile,
  list,
  migrate,
  okfCheck,
  put,
  readFm,
  report,
  specRows,
  spans,
  tmpBundle,
  tree,
  typeFor,
  unescapeNl,
} from './okf-kit.test.mjs';

// A fixture bundle for one test, removed afterwards.
async function withBundle(fn) {
  const { base, root } = tmpBundle();
  try {
    return await fn(root, base);
  } finally {
    drop(base);
  }
}

// A converted file with a complete frontmatter.
function item(rel, { title, description = `Desc ${title}`, timestamp = '2026-01-01T00:00:00Z', type = typeFor(rel), extra = '' } = {}) {
  return (
    block([`type: ${type}`, `title: ${JSON.stringify(title)}`, `description: ${JSON.stringify(description)}`, `timestamp: ${timestamp}`]) +
    `# ${title}\n\n${extra}Texto.\n`
  );
}

// Lines of `text` holding `needle`, in order (index in the line list).
const lineOf = (lines, needle) => lines.findIndex((l) => l.includes(needle));
const firstBodyLine = (body) => body.split('\n').find((l) => l.trim() !== '');

// Item 2 (`pipeline-escreve-okf`) grew the bundle to every `.md` of `docs/`
// (its AC-1 and AC-3). The item-1 rows below pinned the old scope ("reports/,
// qa/, root `.md` not converted"); their premise still exists, so each keeps
// its fixture and asserts the NEW expected result, citing the item-2 row that
// replaces it.
const SUPERSEDED = {
  'AC-1.q': { by: 'pipeline-escreve-okf AC-1.a', type: 'Report' },
  'AC-9.e': { by: 'pipeline-escreve-okf AC-3.d', want: '`reports/index.md`, curado (corpo original)' },
  'AC-10.h': { by: 'pipeline-escreve-okf AC-3.c', alsoListed: ['/reports/index.md', '/analise.md'] },
  'AC-10.i': { by: 'pipeline-escreve-okf AC-3 (a, c)' },
};
const supersededNote = (id) => (SUPERSEDED[id] ? ` [superseded by ${SUPERSEDED[id].by}]` : '');

// ------------------------------------------------------------------- AC-1

for (const row of specRows('docs-open-knowledge-format', 'AC-1')) {
  const sup = SUPERSEDED[`AC-1.${row.ex}`];
  test(`AC-1.${row.ex}: ${row['caminho no bundle']} (${row['estado antes']}) gets type ${sup ? sup.type : row['esperado: type']}${supersededNote(`AC-1.${row.ex}`)}`, () =>
    withBundle(async (root) => {
      const cell = row['caminho no bundle'];
      const src = code(cell);
      const out = /renomeado/.test(cell) ? posix.join(posix.dirname(src), 'index.md') : src;
      const folder = posix.dirname(src) === '.' ? '' : `${posix.dirname(src)}/`;
      // A converted neighbour, so the folder (or the root) needs its index.
      put(root, folder && !folder.startsWith('reports/') ? `${folder}vizinho.md` : 'knowledge/vizinho.md', '# Vizinho\n\nTexto.\n');
      let before = null;
      if (!/gerado nesta execução/.test(row['estado antes'])) {
        const typeLine = spans(row['estado antes']).find((s) => s.startsWith('type:'));
        before = (typeLine ? block([typeLine]) : '') + '# Exemplo\n\nTexto.\n';
        put(root, src, before);
      }
      await migrate(root);
      // Item 2 AC-1: `.md` under `reports/` (not `prompt-*`) → `Report`.
      if (sup) {
        assert.equal(fmOf(root, out).data.type, sup.type);
        return;
      }
      const want = row['esperado: type'];
      if (/intocado/.test(want)) {
        assert.equal(get(root, src), before, `${src} untouched`);
        return;
      }
      assert.equal(fmOf(root, out).data.type, code(want));
    }));
}

// ------------------------------------------------------------------- AC-2

function ac2Content(cell) {
  const s = spans(cell);
  if (/no frontmatter/.test(cell)) return `---\n${s[0]}\n---\n${s[1]}\n\nTexto.\n`;
  if (/comentário HTML de várias linhas/.test(cell)) return `<!--\n${s[0]}\n-->\n${s[1]}\n\nTexto.\n`;
  if (/bloco cercado/.test(cell)) return `\`\`\`\n${s[0]}\n\`\`\`\n\nTexto.\n`;
  if (/setext/.test(cell)) return `${s[0]}\n${s[1]}\n\nTexto.\n`;
  if (/antes de/.test(cell)) return `${s[0]}\n${s[1]}\n\nTexto.\n`;
  if (/nenhum H1/.test(cell)) return 'Texto sem título.\n';
  return `${s[0]}\n\nTexto.\n`;
}

for (const row of specRows('docs-open-knowledge-format', 'AC-2')) {
  test(`AC-2.${row.ex}: ${row['conteúdo relevante']} gives title ${row['esperado: title']}`, () =>
    withBundle(async (root) => {
      const file = code(row.arquivo);
      put(root, file, ac2Content(row['conteúdo relevante']));
      await migrate(root);
      assert.equal(fmOf(root, file).data.title, code(row['esperado: title']));
    }));
}

// ------------------------------------------------------------------- AC-3

const H1 = '# Exemplo';

function ac3Content(cell) {
  const s = spans(cell);
  const n = /(\d+) caracteres `([^`]+)`(?: seguidos de `([^`]+)`)?/.exec(cell);
  if (n) return `${H1}\n\n**Objetivo:** ${n[2].repeat(Number(n[1]))}${n[3] ?? ''}\n`;
  if (/duas linhas/.test(cell)) return `${H1}\n\n**Objetivo:** ${s[0]}\n${s[1]}\n`;
  if (/já no frontmatter/.test(cell)) return `---\n${s[0]}\n---\n${H1}\n\nOutro texto.\n`;
  if (/bloco cercado/.test(cell)) return `${H1}\n\n\`\`\`\n${s[0]}\n\`\`\`\n\n${s[1]}\n`;
  // `**Objetivo:**` with no text, after the first paragraph.
  if (/sem texto/.test(cell)) return `${H1}\n\n${s[1]}\n\n${s[0]}\n`;
  if (/uma lista/.test(cell)) return `${s[0]}\n\n- item um\n- item dois\n`;
  if (/^`# /.test(cell)) return `${s[0]}\n\n${s[1]}\n`;
  if (/^Objetivo `/.test(cell)) return `${H1}\n\n**Objetivo:** ${s[0]}\n`;
  if (s.length === 2) return `${H1}\n\n${s[0]}\n\n${s[1]}\n`;
  return `${H1}\n\n${s[0]}\n`;
}

function ac3Expected(cell, content) {
  const cut = /^(\d+) caracteres `([^`]+)` seguidos de `([^`]+)`/.exec(cell);
  if (cut) return cut[2].repeat(Number(cut[1])) + cut[3];
  if (/os mesmos/.test(cell)) return /\*\*Objetivo:\*\* (.*)\n/.exec(content)[1];
  const emoji = /^(\d+) `([^`]+)`, um `([^`]+)` e `([^`]+)`/.exec(cell);
  if (emoji) return emoji[2].repeat(Number(emoji[1])) + emoji[3] + emoji[4];
  return code(cell);
}

for (const row of specRows('docs-open-knowledge-format', 'AC-3')) {
  test(`AC-3.${row.ex}: ${row['conteúdo relevante']} gives description ${row['esperado: description']}`, () =>
    withBundle(async (root) => {
      const file = code(row.arquivo);
      const content = ac3Content(row['conteúdo relevante']);
      put(root, file, content);
      await migrate(root);
      const want = ac3Expected(row['esperado: description'], content);
      assert.equal(fmOf(root, file).data.description, want);
      if (/parseFrontmatter/.test(row['esperado: description'])) {
        const { parseFrontmatter } = await okfCheck();
        assert.equal(parseFrontmatter(get(root, file)).data.description, want);
      }
    }));
}

// ------------------------------------------------------------------- AC-4

function ac4Content(cell) {
  const s = spans(cell);
  if (/já no frontmatter/.test(cell)) return `---\n${s[0]}\n---\n# Exemplo\n\nPacotes afetados: ${s[1]}\n`;
  if (cell.trim() === '—' || /sem linha/.test(cell)) return '# Exemplo\n\nTexto.\n';
  return `# Exemplo\n\n${s[0]}\n`;
}

for (const row of specRows('docs-open-knowledge-format', 'AC-4')) {
  test(`AC-4.${row.ex}: ${row.arquivo} ${row['conteúdo relevante']} gives tags ${row['esperado: tags']}`, () =>
    withBundle(async (root) => {
      const file = code(row.arquivo);
      put(root, file, ac4Content(row['conteúdo relevante']));
      await migrate(root);
      const { data } = fmOf(root, file);
      const want = row['esperado: tags'];
      if (/chave ausente/.test(want)) assert.equal(Object.hasOwn(data, 'tags'), false, `no tags key, got ${JSON.stringify(data.tags)}`);
      else assert.deepEqual(data.tags, JSON.parse(code(want)));
    }));
}

// ------------------------------------------------------------------- AC-5

const DATE_BULLET = (s) => s.find((x) => x.startsWith('- **Date:**'));
const INSTANT = (s) => s.find((x) => /^\d{4}-\d\d-\d\dT[\d:.]+(Z|[+-]\d\d:\d\d)$/.test(x));

for (const row of specRows('docs-open-knowledge-format', 'AC-5')) {
  test(`AC-5.${row.ex}: ${row['situação do arquivo']} → timestamp ${row['esperado: timestamp']}`, () =>
    withBundle(async (root, base) => {
      const sit = row['situação do arquivo'];
      const want = row['esperado: timestamp'];
      const s = spans(sit);
      let file = 'features/2026-01-02-exemplo.md';
      let now = NOW;
      let mode = 'api';
      let env = process.env;
      let expected = code(want);
      let author = null;
      const bullet = DATE_BULLET(s);
      const body = `# Exemplo\n\n${bullet ? `${bullet}\n\n` : ''}Texto.\n`;
      if (/committer date/.test(sit)) {
        gitInit(base);
        put(root, file, body);
        gitCommit(base, s[0]);
      } else if (/renomeado/.test(sit)) {
        gitInit(base);
        put(root, s[0], '# Conhecimento\n\nTexto.\n');
        gitCommit(base, INSTANT(s));
        file = posix.join(posix.dirname(s[0]), 'index.md');
      } else if (/já presente/.test(sit)) {
        gitInit(base);
        put(root, file, block([s[0]]) + body);
        const stamp = s[0].replace(/^timestamp:\s*/, '');
        gitCommit(base, new Date(Date.parse(stamp) + 90 * 86400000).toISOString());
      } else if (/modificado depois sem commit/.test(sit)) {
        gitInit(base);
        put(root, file, body);
        gitCommit(base, INSTANT(s));
        put(root, file, `${body}\nMudança sem commit.\n`);
      } else if (/fora do `PATH`/.test(sit)) {
        gitInit(base);
        put(root, file, body);
        gitCommit(base, '2020-01-01T00:00:00Z');
        const empty = join(base, 'path-sem-git');
        mkdirSync(empty);
        env = { ...process.env, PATH: empty };
        mode = 'cli';
      } else if (/commit feito por/.test(sit)) {
        const m = /^(.*) <([^>]+)>$/.exec(s[0]);
        author = { name: m[1], email: m[2] };
        gitInit(base);
        put(root, file, body);
        const when = '2026-03-04T13:20:30Z';
        gitCommit(base, when, author);
        expected = when;
        mode = 'cli';
      } else if (/fora de repositório git/.test(sit)) {
        put(root, file, body);
      } else if (/dois arquivos/.test(sit)) {
        put(root, 'features/2026-01-02-um.md', '# Um\n\nTexto.\n');
        put(root, 'knowledge/dois.md', '# Dois\n\nTexto.\n');
      } else {
        // never committed: a repository with another commit, the file untracked
        gitInit(base);
        put(base, 'outro.txt', 'x\n');
        gitCommit(base, '2020-01-01T00:00:00Z');
        put(root, file, body);
        if (INSTANT(s)) now = new Date(INSTANT(s));
      }

      let r = null;
      if (mode === 'api') await migrate(root, { now });
      else r = cli(MIGRATE, ['--root', root], { env });

      if (/dois arquivos/.test(sit)) {
        const a = fmOf(root, 'features/2026-01-02-um.md').data.timestamp;
        const b = fmOf(root, 'knowledge/dois.md').data.timestamp;
        assert.match(String(a), /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
        assert.equal(a, b, 'one now per execution');
        return;
      }
      assert.equal(fmOf(root, file).data.timestamp, expected);
      if (author) {
        for (const [rel, b64] of Object.entries(tree(root))) {
          assert.equal(Buffer.from(b64, 'base64').toString('utf8').includes(author.email), false, `${rel} carries no author e-mail`);
        }
        assert.equal(r.stdout.includes(author.email), false, 'stdout carries no author e-mail');
      }
    }));
}

// ------------------------------------------------------------------- AC-6

const FULL = ['type: Guide', 'title: "A"', 'description: "A"', 'timestamp: 2026-01-01T00:00:00Z'];
const lineDetail = (cell) => {
  const quoted = /detail: "([^"]+)"/.exec(cell);
  return quoted ? quoted[1] : spans(cell).find((x) => /^linha \d+$/.test(x));
};

for (const row of specRows('docs-open-knowledge-format', 'AC-6')) {
  test(`AC-6.${row.ex}: ${row['arquivo antes']} → ${row['esperado: depois']}`, () =>
    withBundle(async (root, base) => {
      const cell = row['arquivo antes'];
      const want = row['esperado: depois'];
      const s = spans(cell);
      let file = 'knowledge/a.md';
      let content;
      if (/^sem frontmatter, linha 1/.test(cell)) {
        file = 'knowledge/modules/a.md';
        content = `${s[0]}\n# A\n\nTexto.\n`;
      } else if (/bloco completo e válido/.test(cell)) content = block(FULL) + '# A\n\nTexto.\n';
      else if (/bloco só com/.test(cell)) content = `---\n${s[0]}\n${s[1]}\n---\n# A\n\nTexto.\n`;
      else if (/description: ""/.test(cell)) content = block(FULL.map((l) => (l.startsWith('description:') ? s[0] : l))) + '# A\n\nTexto de exemplo.\n';
      else if (/^H1/.test(cell)) {
        file = 'features/2026-01-02-a.md';
        content = `${s[0]}\n\nTexto.\n`;
      } else if (/arquivo vazio/.test(cell)) {
        file = s[0];
        content = '';
      } else if (/régua/.test(cell)) {
        file = 'knowledge/modules/a.md';
        content = '# Marca\n\nTexto um.\n\n---\n\nTexto dois.\n';
      } else if (/sem `---` de fechamento/.test(cell)) content = '---\ntitle: "A"\n# A\n\nTexto.\n';
      else if (/sem dois-pontos/.test(cell)) content = `---\n${s[0]}\n---\n# A\n\nTexto.\n`;
      else if (/lista de bloco/.test(cell)) content = `---\ntype: Guide\ntitle: "A"\ndescription: "A"\ntags:\n${s[1]}\n---\n# A\n\nTexto.\n`;
      else if (/tags: \[\]/.test(cell)) {
        // A card whose derived tags (AC-4) are not empty: a present `tags`,
        // even `[]`, must still win over the derivation (AC-6, R-4).
        file = 'knowledge/modules/a.md';
        content = block([...FULL, s[0]]) + '# A\n\nTexto.\n';
      }
      else if (/BOM/.test(cell)) content = `\uFEFF${block(FULL)}# A\n\nTexto.\n`;
      else if (/fim de linha/.test(cell)) content = `${block(FULL)}# A\n\nTexto.\n`.replaceAll('\n', '\r\n');
      else if (/conflito de merge/.test(cell)) content = `---\ntype: Guide\n${s[0]}\ntitle: "A"\n=======\ntitle: "B"\n>>>>>>> outro\n---\n# A\n\nTexto.\n`;
      else if (/sai do bundle/.test(cell)) {
        file = 'knowledge/modules/a.md';
        content = '# A\n\nVer [deploy](../../../deploy/README.md) aqui.\n';
        put(base, 'deploy/README.md', '# Deploy\n');
      } else assert.fail(`AC-6.${row.ex}: no fixture for "${cell}"`);
      put(root, file, content);
      const res = await migrate(root);
      const after = get(root, file);

      if (/intocado/.test(want)) {
        assert.equal(after, content, `${file} untouched`);
        assert.deepEqual(res.invalid, [{ file, detail: lineDetail(want) }]);
        return;
      }
      if (/byte a byte igual/.test(want)) {
        assert.equal(after, content);
        return;
      }
      const fm = readFm(after);
      assert.ok(fm, `${file} opens with a frontmatter block`);
      if (/^sem frontmatter, linha 1/.test(cell)) {
        assert.deepEqual(fm.keys, ['type', 'title', 'description', 'tags', 'timestamp']);
        assert.equal(after.split('\n')[fm.end + 1], s[0], 'the original line 1 follows the closing ---');
        assert.equal(fm.body, content);
      } else if (/bloco só com/.test(cell)) {
        assert.deepEqual(fm.block.slice(0, 2), [s[0], s[1]]);
        assert.deepEqual(fm.keys, ['title', 'owner', 'type', 'description', 'timestamp']);
      } else if (/description: ""/.test(cell)) {
        const old = content.split('\n');
        const now = after.split('\n');
        assert.equal(now.length, old.length);
        const changed = now.map((l, i) => (l === old[i] ? null : i)).filter((i) => i !== null);
        assert.deepEqual(changed.map((i) => old[i]), [s[0]], 'only the description line changes');
        assert.match(now[changed[0]], /^description: ".+"$/);
      } else if (/^H1/.test(cell)) {
        assert.ok(fm.block.includes(spans(want)[0]), `block has ${spans(want)[0]}:\n${fm.block.join('\n')}`);
      } else if (/arquivo vazio/.test(cell)) {
        const w = spans(want);
        assert.ok(fm.block.includes(w[0]) && fm.block.includes(w[1]), fm.block.join('\n'));
        assert.equal(fm.body, '');
        assert.ok(after.endsWith(`${w[2]}${unescapeNl(w[3])}`), 'ends in ---\\n');
      } else if (/régua/.test(cell)) {
        assert.equal(fm.body, content, 'the body, rule included, is intact');
        assert.equal(after.indexOf('---\n', 1) > 0, true);
      } else if (/lista de bloco/.test(cell)) {
        const old = readFm(content).block;
        assert.deepEqual(fm.block.slice(0, old.length), old);
        assert.deepEqual(fm.keys.slice(-1), ['timestamp']);
        assert.equal(fm.block.length, old.length + 1);
      } else if (/tags: \[\]/.test(cell)) {
        assert.ok(fm.block.includes(s[0]));
        // Every required key is there and `tags` counts as present: nothing
        // to add, so the file is neither changed nor written.
        assert.equal(after, content, `${file} byte for byte`);
        assert.equal(res.files.includes(file), false, `files has no ${file}: ${JSON.stringify(res.files)}`);
      } else if (/sai do bundle/.test(cell)) {
        assert.deepEqual(fm.keys, ['type', 'title', 'description', 'tags', 'resource', 'timestamp']);
      }
    }));
}

// ------------------------------------------------------------------- AC-7

const isLink = (x) => /^!?\[/.test(x) || x.includes('](');
const AC7 = specRows('docs-open-knowledge-format', 'AC-7');
// Files a row of the table states exist (the non-link paths of `link antes`,
// e.g. `(existe …)`). They are premises of the one bundle the table describes,
// so every row gets them: a row may reuse another row's target (a nested
// image link reuses the image of the plain image row).
const AC7_EXISTING = [...new Set(AC7.flatMap((r) => spans(r['link antes']).filter((x) => !isLink(x) && x.includes('/'))))];

function ac7Base(root) {
  for (const p of AC7_EXISTING) put(root, p, p.endsWith('.md') ? '# X\n\nTexto.\n' : 'x');
  put(root, 'fixes/2026-01-01-b.md', '# B\n\nTexto.\n');
  put(root, 'knowledge/modules/perms.md', '# Perms\n\nTexto.\n');
  put(root, 'knowledge/modules/chat/README.md', '# Chat\n\nTexto.\n');
  put(root, 'knowledge/INDEX.md', '# Conhecimento\n\nTexto.\n');
  put(root, 'knowledge/a.md', '# A\n\nTexto.\n');
  put(root, 'knowledge/c.md', '# C\n\nTexto.\n');
  put(root, 'reports/r.md', '# R\n');
  put(root, 'features/2026-01-01-z.md', '# Z\n\nTexto.\n');
  put(root, 'fixes/harness/x.html', '<p>x</p>\n');
}

function ac7Wrap(ctx, link) {
  if (/código inline/.test(ctx)) return `Texto \`${link}\` fim.\n`;
  if (/cercado por `~~~`/.test(ctx)) return `~~~\n${link}\n~~~\n`;
  if (/bloco cercado/.test(ctx)) return `\`\`\`\n${link}\n\`\`\`\n`;
  if (/comentário HTML/.test(ctx)) return `<!-- ${link} -->\n`;
  return `Texto ${link} fim.\n`;
}

for (const row of AC7) {
  test(`AC-7.${row.ex}: ${row['link antes']} (${row.contexto}) → ${row['esperado: link depois']}`, () =>
    withBundle(async (root) => {
      ac7Base(root);
      const file = code(row.arquivo);
      const s = spans(row['link antes']);
      const links = s.filter(isLink);
      const twoLines = /duas linhas/.test(row.contexto);
      const before = twoLines ? links.join('\n') : links.join(' e ');
      put(root, file, `# A\n\n${ac7Wrap(row.contexto, before)}`);
      const res = await migrate(root);
      const want = row['esperado: link depois'];
      let expected;
      if (/igual|iguais/.test(want)) expected = before;
      else if (/^alvo `/.test(want)) expected = before.replace(/\]\(([^)\s]*)\)/, `](${code(want)})`);
      else expected = code(want);
      const body = fmOf(root, file).body;
      assert.ok(body.includes(ac7Wrap(row.contexto, expected)), `body has ${expected}:\n${body}`);
      if (/broken/.test(want)) {
        const href = /\]\(([^)\s]*)\)/.exec(before)[1];
        assert.ok(
          res.broken.some((e) => e.file === file && e.href === href),
          `broken has ${file} ${href}: ${JSON.stringify(res.broken)}`,
        );
      }
    }));
}

// ------------------------------------------------------------------- AC-8

const hrefOf = (link) => /\]\(([^)\s]*)\)/.exec(link)[1];
const textOf = (link) => /^\[([\s\S]*)\]\(/.exec(link)[1];

for (const row of specRows('docs-open-knowledge-format', 'AC-8')) {
  test(`AC-8.${row.ex}: ${row.arquivo} ${row['link antes']} (${row.alvo})`, () =>
    withBundle(async (root, base) => {
      const file = code(row.arquivo);
      const fmLine = spans(row.arquivo)[1];
      let links = spans(row['link antes']).filter(isLink);
      if (/duas vezes/.test(row['link antes'])) links = [links[0], links[0]];
      // Where each link lands, relative to the repository (`<tmp>`).
      const repoPath = (link) => posix.normalize(posix.join('docs', posix.dirname(file), decodeURIComponent(hrefOf(link))));
      if (/existe/.test(row.alvo) && !/não existe/.test(row.alvo)) {
        for (const l of links) {
          const p = repoPath(l);
          if (hrefOf(l).endsWith('/')) put(base, posix.join(p, 'arquivo.txt'), 'x');
          else put(base, p, 'x');
        }
      }
      const content = `${fmLine ? block([fmLine]) : ''}# A\n\n${links.map((l) => `Ver ${l} aqui.`).join('\n\n')}${links.length ? '\n' : 'Sem links.\n'}`;
      put(root, file, content);
      const res = await migrate(root);
      const fm = fmOf(root, file);

      const corpo = row['esperado: corpo'];
      if (/^igual/.test(corpo)) {
        for (const l of links) assert.ok(fm.body.includes(`Ver ${l} aqui.`), `link kept: ${l}`);
      } else if (spans(corpo).length) {
        assert.ok(fm.body.includes(`Ver ${spans(corpo)[0]} aqui.`), `body has ${spans(corpo)[0]}:\n${fm.body}`);
        assert.equal(fm.body.includes('](../'), false, 'no relative link left');
      } else {
        for (const l of links) {
          const p = repoPath(l).replace(/\/$/, '');
          const text = textOf(l);
          const shown = text.replaceAll('`', '') === p ? text : `${text} (\`${p}\`)`;
          assert.equal(fm.body.includes(l), false, `link turned into text: ${l}`);
          assert.ok(fm.body.includes(`Ver ${shown} aqui.`), `body has ${shown}`);
        }
      }

      const resource = row['esperado: resource'];
      if (/ausente/.test(resource)) assert.equal(Object.hasOwn(fm.data, 'resource'), false, `no resource, got ${fm.data.resource}`);
      else assert.equal(fm.data.resource, code(resource));

      const rel = row['esperado: relatório'];
      const mine = (arr) => arr.filter((e) => e.file === file);
      const expectedEntries = links.map((l) => ({ file, href: hrefOf(l) })).sort((a, b) => (a.href < b.href ? -1 : a.href > b.href ? 1 : 0));
      if (/vazios/.test(rel)) {
        assert.deepEqual(res.outside, []);
        assert.deepEqual(res.broken, []);
      } else if (/^`outside`/.test(rel)) {
        assert.deepEqual(mine(res.outside), expectedEntries);
        assert.deepEqual(mine(res.broken), []);
      } else if (/^`broken`/.test(rel)) {
        assert.deepEqual(mine(res.broken), expectedEntries);
        assert.deepEqual(mine(res.outside), []);
      } else assert.fail(`AC-8.${row.ex}: unread report cell "${rel}"`);
    }));
}

// ------------------------------------------------------------------- AC-9

const original = (p) => `# Título de ${posix.basename(p)}\n\nCorpo original de ${p}.\n`;

for (const row of specRows('docs-open-knowledge-format', 'AC-9')) {
  // Item 2 AC-3 renames `INDEX.md`/`README.md` in every folder, `reports/`
  // included (its row d: renamed to `reports/index.md`, curated).
  const sup = SUPERSEDED[`AC-9.${row.ex}`];
  const want = sup ? sup.want : row['esperado: depois'];
  test(`AC-9.${row.ex}: ${row['arquivos antes']} → ${want}${supersededNote(`AC-9.${row.ex}`)}`, () =>
    withBundle(async (root) => {
      const cell = row['arquivos antes'];
      const paths = spans(cell).filter((x) => x.endsWith('.md'));
      for (const p of paths) put(root, p, original(p));
      const snap = tree(root);

      if (/exit `2`/.test(want)) {
        const r = cli(MIGRATE, ['--root', root]);
        assert.equal(r.status, 2, `exit 2 (stderr: ${r.stderr})`);
        assert.equal(r.stdout, '');
        const named = (x) => x.endsWith('.md') && /^(index|readme)\.md$/i.test(posix.basename(x));
        const cited = spans(want).filter(named);
        for (const p of cited.length ? cited : paths.filter(named)) {
          assert.ok(r.stderr.includes(p), `stderr cites ${p}: ${r.stderr}`);
        }
        assert.deepEqual(tree(root), snap, 'nothing written');
        return;
      }
      if (/--check/.test(cell)) {
        const r = cli(MIGRATE, ['--root', root, '--check']);
        assert.equal(r.status, Number(spans(want)[0]));
        const out = report(r);
        const [fresh, old] = spans(want).filter((x) => x.endsWith('.md'));
        assert.ok(out.files.includes(fresh), `files has ${fresh}`);
        assert.equal(out.files.includes(old), false, `files has no ${old}`);
        assert.deepEqual(tree(root), snap, 'nothing renamed');
        return;
      }
      const res = await migrate(root);
      const old = paths[0];
      if (/intocado/.test(want)) {
        assert.equal(get(root, old), original(old));
        return;
      }
      if (/nada renomeado/.test(want)) {
        assert.ok(get(root, old) !== null, `${old} still there`);
        assert.deepEqual(list(root, posix.dirname(old)), ['index.md']);
        return;
      }
      const fresh = spans(want)[0];
      const dir = posix.dirname(fresh);
      assert.ok(list(root, dir).includes('index.md'), `${fresh} exists`);
      assert.equal(list(root, dir).includes(posix.basename(old)), false, `${old} is gone`);
      assert.ok(res.files.includes(fresh) && !res.files.includes(old), `files lists ${fresh} only: ${JSON.stringify(res.files)}`);
      const { body } = fmOf(root, fresh);
      if (/curado|corpo original|corpo do/.test(want)) {
        assert.notEqual(firstBodyLine(body), '<!-- okf:generated -->', 'a curated index');
        assert.ok(body.startsWith(original(old)), `${fresh} keeps the original body:\n${body}`);
      }
    }));
}

// ------------------------------------------------------------------- AC-10

const ac10 = {
  // features/ with two files (title, description) and no index
  a(row, root) {
    const s = spans(row['pasta e conteúdo']);
    put(root, `${s[0]}${s[1]}`, item(`${s[0]}${s[1]}`, { title: s[2], description: s[3] }));
    put(root, `${s[0]}${s[4]}`, item(`${s[0]}${s[4]}`, { title: s[5], description: s[6] }));
    return async () => {
      await migrate(root);
      const { body } = fmOf(root, `${s[0]}index.md`);
      const w = spans(row['esperado: `index.md` da pasta']);
      assert.equal(firstBodyLine(body), w[0]);
      const lines = body.split('\n');
      assert.ok(lines.includes(w[1]) && lines.includes(w[2]), body);
      assert.ok(lines.indexOf(w[1]) < lines.indexOf(w[2]), 'byte order');
    };
  },
  // only subfolders with their own index
  b(row, root) {
    const s = spans(row['pasta e conteúdo']);
    for (const sub of s.slice(1, 3)) {
      const folder = `${s[0]}${sub}`;
      put(root, `${folder}index.md`, indexFile(folder, []));
    }
    return orderIn(row, root, `${s[0]}index.md`);
  },
  // a file and a subfolder
  c(row, root) {
    const s = spans(row['pasta e conteúdo']);
    put(root, `${s[0]}${s[1]}`, item(`${s[0]}${s[1]}`, { title: 'Perms' }));
    put(root, `${s[0]}${s[2]}x.md`, item(`${s[0]}${s[2]}x.md`, { title: 'X' }));
    return orderIn(row, root, `${s[0]}index.md`);
  },
  // a listed file deleted between two runs
  d(row, root) {
    const s = spans(row['pasta e conteúdo']);
    const folder = posix.dirname(s[0]);
    put(root, `${folder}/${s[1]}`, item(`${folder}/${s[1]}`, { title: 'A' }));
    put(root, `${folder}/2026-01-02-b.md`, item(`${folder}/2026-01-02-b.md`, { title: 'B' }));
    return async () => {
      await migrate(root);
      assert.ok(get(root, s[0]).includes(`/${folder}/${s[1]}`), 'listed after the first run');
      rmSync(join(root, folder, s[1]));
      await migrate(root);
      assert.equal(get(root, s[0]).includes(`/${folder}/${s[1]}`), false, 'gone after the second run');
    };
  },
  // a title with brackets
  e(row, root) {
    const title = code(row['pasta e conteúdo']);
    const w = code(row['esperado: `index.md` da pasta']);
    const rel = /\]\(\/([^)]+)\)/.exec(w)[1];
    put(root, rel, item(rel, { title }));
    return async () => {
      await migrate(root);
      const { body } = fmOf(root, `${posix.dirname(rel)}/index.md`);
      const [pre] = w.split('…');
      assert.ok(entries(body).some((l) => l.startsWith(pre)), `a line starts with ${pre}:\n${body}`);
    };
  },
  // a folder with only .html
  f(row, root) {
    const s = spans(row['pasta e conteúdo']);
    put(root, `${s[0]}${s[1]}`, '<p>x</p>\n');
    put(root, 'knowledge/a.md', item('knowledge/a.md', { title: 'A' }));
    return async () => {
      await migrate(root);
      assert.equal(get(root, `${s[0]}index.md`), null, `no ${s[0]}index.md`);
    };
  },
  // frontmatter of the generated index
  g(row, root) {
    const [t1, t2] = spans(row['pasta e conteúdo']);
    put(root, 'features/2026-01-01-a.md', item('features/2026-01-01-a.md', { title: 'A', timestamp: t1 }));
    put(root, 'features/2026-01-02-b.md', item('features/2026-01-02-b.md', { title: 'B', timestamp: t2 }));
    return async () => {
      await migrate(root);
      const fm = fmOf(root, 'features/index.md');
      for (const line of spans(row['esperado: `index.md` da pasta'])) assert.ok(fm.block.includes(line), `block has ${line}:\n${fm.block.join('\n')}`);
    };
  },
  // the root index
  h(row, root) {
    const s = spans(row['pasta e conteúdo']);
    for (const f of s.filter((x) => x.endsWith('/'))) {
      put(root, `${f}a.md`, f === 'reports/' ? '# R\n' : item(`${f}a.md`, { title: 'A' }));
    }
    for (const f of s.filter((x) => x.endsWith('.md'))) put(root, f, '# Análise\n');
    return async () => {
      await migrate(root);
      const { body } = fmOf(root, 'index.md');
      const w = spans(row['esperado: `index.md` da pasta']);
      const targets = w.filter((x) => x.startsWith('/'));
      const lines = entries(body);
      const at = targets.map((t) => lines.findIndex((l) => l.includes(`](${t})`)));
      assert.ok(at.every((i) => i >= 0), `root index lists ${targets.join(', ')}:\n${body}`);
      assert.deepEqual([...at].sort((x, y) => x - y), at, 'in that order');
      // Item 2 AC-3 (row c): the root index now lists the new folders and the
      // root `.md` too, so "no line for `reports/` nor `analise.md`" turned
      // into "a line for each". Item 2 gives no position for them, so only
      // their presence is pinned; the item-1 order above still holds.
      for (const t of SUPERSEDED['AC-10.h'].alsoListed) {
        assert.ok(lines.some((l) => l.includes(`](${t})`)), `root index lists ${t} (${SUPERSEDED['AC-10.h'].by}):\n${body}`);
      }
    };
  },
  // a folder outside the item-1 scope: item 2 AC-3 (rows a, c) gives `qa/`
  // a generated `index.md` that links its `.md`
  i(row, root) {
    const [folder] = spans(row['pasta e conteúdo']);
    put(root, `${folder}q.md`, '# Q\n');
    put(root, 'knowledge/a.md', item('knowledge/a.md', { title: 'A' }));
    return async () => {
      await migrate(root);
      const idx = fmOf(root, `${folder}index.md`);
      assert.equal(idx.data.type, 'Index');
      assert.equal(firstBodyLine(idx.body), '<!-- okf:generated -->', 'a generated index');
      assert.ok(entries(idx.body).some((l) => l.includes(`](/${folder}q.md)`)), `${folder}index.md links /${folder}q.md:\n${idx.body}`);
      assert.ok(entries(fmOf(root, 'index.md').body).some((l) => l.includes(`](/${folder}index.md)`)), `root index lists /${folder}index.md`);
    };
  },
  // byte order of names
  j(row, root) {
    const s = spans(row['pasta e conteúdo']);
    put(root, `${s[0]}${s[1]}`, item(`${s[0]}${s[1]}`, { title: s[2] }));
    put(root, `${s[0]}${s[3]}`, item(`${s[0]}${s[3]}`, { title: s[4] }));
    return orderIn(row, root, `${s[0]}index.md`);
  },
  // escapes: backslash in title, newline in description
  k(row, root) {
    const s = spans(row['pasta e conteúdo']);
    put(root, 'features/2026-01-01-a.md', item('features/2026-01-01-a.md', { title: s[0], description: `${s[1]}\n${s[2]}` }));
    return async () => {
      await migrate(root);
      const { body } = fmOf(root, 'features/index.md');
      const [pre, post] = code(row['esperado: `index.md` da pasta']).split('…');
      assert.ok(entries(body).some((l) => l.startsWith(pre) && l.endsWith(post)), `a line ${pre}…${post}:\n${body}`);
    };
  },
  // a file name with a space and parentheses
  l(row, root) {
    const rel = code(row['pasta e conteúdo']);
    put(root, rel, item(rel, { title: 'C' }));
    return async () => {
      await migrate(root);
      const { body } = fmOf(root, `${posix.dirname(rel)}/index.md`);
      assert.ok(body.includes(`](${code(row['esperado: `index.md` da pasta'])})`), body);
    };
  },
  // a hand edit of the generated description
  m(row, root) {
    const [rel, , value] = spans(row['pasta e conteúdo']);
    const folder = posix.dirname(rel);
    put(root, `${folder}/2026-01-01-a.md`, item(`${folder}/2026-01-01-a.md`, { title: 'A' }));
    return async () => {
      await migrate(root);
      const text = get(root, rel);
      assert.ok(text !== null, `${rel} generated`);
      put(root, rel, text.replace(/^description: .*$/m, `description: ${JSON.stringify(value)}`));
      await migrate(root);
      assert.equal(fmOf(root, rel).data.description, `Índice gerado: um arquivo de /${folder}/ por linha.`);
    };
  },
  // a curated index carrying the generated marker
  n(row, root) {
    const marker = code(row['pasta e conteúdo']);
    put(root, 'knowledge/a.md', item('knowledge/a.md', { title: 'A' }));
    put(root, 'knowledge/index.md', `${indexFile('knowledge/', []).split('# Índice')[0]}${marker}\n\nTexto curado à mão.\n`);
    return async () => {
      await migrate(root);
      const { body } = fmOf(root, 'knowledge/index.md');
      assert.equal(body.includes('Texto curado à mão.'), false, 'body regenerated');
      assert.ok(body.includes('](/knowledge/a.md)'), body);
    };
  },
  // the only file is invalid
  o(row, root) {
    put(root, 'features/2026-01-01-a.md', '---\ntitle: "A"\n# A\n');
    return async () => {
      const res = await migrate(root);
      assert.deepEqual(res.invalid.map((e) => e.file), ['features/2026-01-01-a.md']);
      const fm = fmOf(root, 'features/index.md');
      assert.equal(fm.body.includes('2026-01-01-a'), false, 'no line for the invalid file');
      assert.equal(fm.data.timestamp, NOW_ISO);
    };
  },
  // the max timestamp is an instant
  p(row, root) {
    const [t1, t2] = spans(row['pasta e conteúdo']);
    put(root, 'features/2026-01-01-a.md', item('features/2026-01-01-a.md', { title: 'A', timestamp: t1 }));
    put(root, 'features/2026-01-02-b.md', item('features/2026-01-02-b.md', { title: 'B', timestamp: t2 }));
    return async () => {
      await migrate(root);
      assert.ok(fmOf(root, 'features/index.md').block.includes(code(row['esperado: `index.md` da pasta'])));
    };
  },
  // a curated subfolder index shows its own title and description
  q(row, root) {
    const [folder, title, description] = spans(row['pasta e conteúdo']);
    put(root, `${folder}x.md`, item(`${folder}x.md`, { title: 'X' }));
    put(
      root,
      `${folder}index.md`,
      block(['type: Index', `title: ${JSON.stringify(title)}`, `description: ${JSON.stringify(description)}`, 'timestamp: 2026-01-01T00:00:00Z']) +
        `# ${title}\n\n- [X](/${folder}x.md)\n`,
    );
    put(root, 'knowledge/modules/perms.md', item('knowledge/modules/perms.md', { title: 'Perms' }));
    return async () => {
      await migrate(root);
      const parent = `${posix.dirname(folder.slice(0, -1))}/index.md`;
      assert.ok(entries(fmOf(root, parent).body).includes(code(row['esperado: `index.md` da pasta'])));
    };
  },
};

// The `/…` paths the expected cell names appear in the index in that order.
function orderIn(row, root, rel) {
  return async () => {
    await migrate(root);
    const { body } = fmOf(root, rel);
    const lines = entries(body);
    const targets = spans(row['esperado: `index.md` da pasta']).filter((x) => x.startsWith('/'));
    const at = targets.map((t) => lines.findIndex((l) => l.includes(`](${t})`)));
    assert.ok(at.every((i) => i >= 0), `${rel} lists ${targets.join(', ')}:\n${body}`);
    assert.deepEqual([...at].sort((x, y) => x - y), at, 'in that order');
  };
}

for (const row of specRows('docs-open-knowledge-format', 'AC-10')) {
  const note = supersededNote(`AC-10.${row.ex}`);
  const shown = note ? 'new behaviour, see fixture' : row['esperado: `index.md` da pasta'];
  test(`AC-10.${row.ex}: ${row['pasta e conteúdo']} → ${shown}${note}`, () =>
    withBundle(async (root) => {
      const build = ac10[row.ex];
      assert.ok(build, `AC-10.${row.ex} has a fixture`);
      await build(row, root)();
    }));
}

// ------------------------------------------------------------------- AC-11

const CURATED_HEAD = block(['type: Index', 'title: "Conhecimento"', 'description: "Índice curado."', 'timestamp: 2026-01-01T00:00:00Z']);
const START = '<!-- okf:index:start -->';
const END = '<!-- okf:index:end -->';
const links = (paths) => paths.map((p) => `- [${posix.basename(p)}](${p})`).join('\n');
// `a.md`, `c.md` (title `C`, description `Desc C`), subpasta `modules/`
function ac11Siblings(root, cell) {
  for (const m of cell.matchAll(/`([^`]+\.md)`(?: \(title `([^`]+)`, description `([^`]+)`\))?/g)) {
    const rel = `knowledge/${m[1]}`;
    const title = m[2] ?? m[1].replace(/\.md$/, '').toUpperCase();
    put(root, rel, item(rel, { title, description: m[3] ?? `Desc ${title}` }));
  }
  for (const m of cell.matchAll(/subpasta `([^`]+\/)`/g)) put(root, `knowledge/${m[1]}x.md`, item(`knowledge/${m[1]}x.md`, { title: 'X' }));
}

for (const row of specRows('docs-open-knowledge-format', 'AC-11')) {
  test(`AC-11.${row.ex}: ${row['`index.md` curado']} → ${row['esperado']}`, () =>
    withBundle(async (root) => {
      const cell = row['`index.md` curado'];
      const want = row['esperado'];
      ac11Siblings(root, row['irmãos convertidos']);
      const linked = spans(cell).filter((x) => x.startsWith('/'));
      let body;
      if (/bloco ainda lista/.test(cell)) {
        body = `# Conhecimento\n\n${links(['/knowledge/a.md', ...linked])}\n\n${START}\n- [C](/knowledge/c.md) — Desc C\n${END}\n`;
      } else if (/corpo termina em/.test(cell)) {
        body = `# Conhecimento\n\n${links(linked)}\n\n${spans(cell)[1]}\n`;
      } else if (/código inline/.test(cell)) {
        body = `# Conhecimento\n\nVer \`[c](${linked[0]})\` no texto.\n`;
      } else if (/sem o `end`/.test(cell)) {
        body = `# Conhecimento\n\n${links(['/knowledge/a.md'])}\n\n${START}\n- [x](/knowledge/a.md)\n`;
      } else if (/dois blocos/.test(cell)) {
        body = `# Conhecimento\n\n${links(['/knowledge/a.md'])}\n\n${START}\n- [x](/knowledge/a.md)\n${END}\n\n${START}\n- [y](/knowledge/a.md)\n${END}\n`;
      } else if (/editado à mão/.test(cell)) {
        body = `# Conhecimento\n\n${links(['/knowledge/a.md'])}\n`;
      } else {
        body = `# Conhecimento\n\n${links(linked)}\n`;
      }
      const content = CURATED_HEAD + body;
      put(root, 'knowledge/index.md', content);
      const res = await migrate(root);
      const after = get(root, 'knowledge/index.md');

      if (/arquivo intocado/.test(want)) {
        assert.equal(after, content, 'untouched');
        const marker = /2º marcador/.test(want) ? 2 : 1;
        const n = content.split('\n').reduce((acc, l, i) => (l === START ? [...acc, i + 1] : acc), [])[marker - 1];
        assert.deepEqual(res.invalid, [{ file: 'knowledge/index.md', detail: `linha ${n}` }]);
        return;
      }
      if (/editado à mão/.test(cell)) {
        const edited = after.replace('# Conhecimento\n', '# Conhecimento\n\nNota escrita à mão.\n');
        put(root, 'knowledge/index.md', edited);
        await migrate(root);
        assert.ok(get(root, 'knowledge/index.md').includes('\nNota escrita à mão.\n'), 'hand edit kept');
        return;
      }
      const fm = readFm(after);
      assert.ok(fm, 'frontmatter kept');
      if (/corpo intocado/.test(want)) {
        assert.equal(fm.body, body);
        assert.equal(after.includes(START), false);
      } else if (/bloco removido/.test(want)) {
        assert.equal(after.includes(START), false, 'block removed');
        assert.equal(after.includes(END), false);
      } else if (/corpo termina exatamente/.test(want)) {
        assert.ok(fm.body.endsWith(unescapeNl(code(want))), JSON.stringify(fm.body));
      } else if (/^bloco/.test(want)) {
        const start = fm.body.indexOf(START);
        assert.ok(start >= 0 && fm.body.trimEnd().endsWith(END), `a block at the end:\n${fm.body}`);
        const blockText = fm.body.slice(start);
        const expectedLine = spans(want).find((x) => x.startsWith('- ['));
        if (expectedLine) assert.ok(blockText.split('\n').includes(expectedLine), blockText);
        const target = spans(want).find((x) => x.startsWith('/')) ?? (/`c\.md`/.test(want) ? '/knowledge/c.md' : null);
        if (target) assert.ok(blockText.includes(`](${target})`), blockText);
      } else if (/link reescrito/.test(want)) {
        const [to] = spans(want);
        assert.ok(fm.body.includes(`](${to})`), fm.body);
        assert.equal(after.includes(START), false, 'no block');
      } else assert.fail(`AC-11.${row.ex}: unread expectation "${want}"`);
    }));
}

// ------------------------------------------------------------------- AC-12

const itemDoc = (title, date) => `# ${title}\n\n- **Slug:** x\n- **Date:** ${date}\n\nTexto.\n`;
const triples = (cell) => {
  const s = spans(cell);
  const out = [];
  for (let i = 0; i + 2 < s.length; i += 3) out.push({ rel: s[i], date: s[i + 1], title: s[i + 2] });
  return out;
};
const AC12 = specRows('docs-open-knowledge-format', 'AC-12');
const ac12a = AC12.find((r) => r.ex === 'a');
const logLines = (root) => entries(fmOf(root, 'log.md').body);

for (const row of AC12) {
  test(`AC-12.${row.ex}: ${row['docs de item no fixture']} → ${row['esperado: `log.md`']}`, () =>
    withBundle(async (root, base) => {
      const cell = row['docs de item no fixture'];
      const want = row['esperado: `log.md`'];
      const s = spans(cell);
      const fixtureA = () => {
        for (const t of triples(ac12a['docs de item no fixture'])) put(root, t.rel, itemDoc(t.title, t.date));
      };
      const linesA = () => spans(ac12a['esperado: `log.md`']).filter((x) => x.startsWith('- '));

      if (row.ex === ac12a.ex) {
        fixtureA();
        await migrate(root);
        assert.deepEqual(logLines(root), linesA());
      } else if (/os dois com Date/.test(cell)) {
        for (const rel of s.filter((x) => x.endsWith('.md'))) put(root, rel, itemDoc(posix.basename(rel), s.find((x) => /^\d{4}-/.test(x))));
        await migrate(root);
        const lines = logLines(root);
        const order = spans(want).map((p) => lines.findIndex((l) => l.includes(`](${p})`)));
        assert.ok(order.every((i) => i >= 0) && order[0] < order[1], lines.join('\n'));
      } else if (/sem bullet Date/.test(cell)) {
        put(root, s[0], '# Roadmap\n\nTexto.\n');
        await migrate(root);
        assert.equal(get(root, 'log.md').includes(posix.basename(s[0])), false);
      } else if (/com bullet/.test(cell)) {
        put(root, s[0], `# X\n\n${s[1]}\n\nTexto.\n`);
        await migrate(root);
        assert.equal(get(root, 'log.md').includes(posix.basename(s[0])), false);
      } else if (/Dates distintas/.test(cell)) {
        const n = Number(/(\d+) docs/.exec(cell)[1]);
        const keep = Number(/(\d+) linhas/.exec(want)[1]);
        const dates = [];
        for (let i = 0; i < n; i++) {
          const d = new Date(Date.UTC(2025, 0, 1) + i * 86400000).toISOString().slice(0, 10);
          dates.push(d);
          put(root, `features/${d}-x.md`, itemDoc(`Doc ${i}`, d));
        }
        await migrate(root);
        const lines = logLines(root);
        assert.equal(lines.length, keep);
        assert.deepEqual(
          lines.map((l) => l.slice(2, 12)),
          [...dates].sort().reverse().slice(0, keep),
        );
      } else if (/title `/.test(cell)) {
        put(root, 'features/2026-01-01-a.md', itemDoc(s[0], '2026-01-01'));
        await migrate(root);
        assert.ok(logLines(root).some((l) => l.includes(`[${code(want)}](`)), logLines(root).join('\n'));
      } else if (/nenhum doc de item/.test(cell)) {
        put(root, s[0], '# C\n\nTexto.\n');
        await migrate(root);
        const lines = fmOf(root, 'log.md').body.split('\n').filter((l) => l.trim() && !l.startsWith('#'));
        assert.deepEqual(lines, [code(want)]);
      } else if (/exemplo a mais `/.test(cell)) {
        fixtureA();
        put(root, s[0], '# C\n\nTexto.\n');
        await migrate(root);
        assert.deepEqual(logLines(root), linesA());
      } else if (/timestamps/.test(cell)) {
        const stamps = s.filter((x) => /T/.test(x));
        triples(ac12a['docs de item no fixture']).forEach((t, i) => {
          put(root, t.rel, item(t.rel, { title: t.title, timestamp: stamps[i], extra: `- **Date:** ${t.date}\n\n` }));
        });
        await migrate(root);
        const fm = fmOf(root, 'log.md');
        for (const line of spans(want)) assert.ok(fm.block.includes(line), `block has ${line}:\n${fm.block.join('\n')}`);
      } else if (/repositório git/.test(cell)) {
        gitInit(base);
        fixtureA();
        gitCommit(base, '2020-05-05T05:05:05Z');
        await migrate(root);
        assert.deepEqual(logLines(root), linesA());
      } else if (/201 docs/.test(cell)) {
        const n = Number(/(\d+) docs/.exec(cell)[1]);
        const [a, b] = s.map((x) => x.replace('…', '2024-12-31-x'));
        for (let i = 0; i < n - 2; i++) {
          const d = new Date(Date.UTC(2025, 0, 1) + i * 86400000).toISOString().slice(0, 10);
          put(root, `features/${d}-y.md`, itemDoc(`Doc ${i}`, d));
        }
        put(root, a, itemDoc('A', '2024-12-31'));
        put(root, b, itemDoc('B', '2024-12-31'));
        await migrate(root);
        const lines = logLines(root);
        assert.equal(lines.length, n - 1);
        assert.ok(lines.some((l) => l.includes(`](/${a})`)), `${a} kept`);
        assert.equal(lines.some((l) => l.includes(`](/${b})`)), false, `${b} cut`);
      } else if (/editado à mão no frontmatter/.test(cell)) {
        put(root, 'features/2026-01-01-a.md', `---\n${s.find((x) => x.startsWith('type:'))}\n---\n${itemDoc('A', '2026-01-01')}`);
        await migrate(root);
        assert.ok(logLines(root).some((l) => l.includes(code(want))), logLines(root).join('\n'));
      } else if (/editado à mão/.test(cell)) {
        fixtureA();
        put(root, 'log.md', block(['type: Guide', 'title: "Log"', 'description: "Log."', 'timestamp: 2026-01-01T00:00:00Z']) + 'Texto escrito à mão.\n');
        await migrate(root);
        const text = get(root, 'log.md');
        assert.equal(text.includes('Texto escrito à mão.'), false, 'body regenerated');
        assert.deepEqual(logLines(root), linesA());
      } else assert.fail(`AC-12.${row.ex}: no fixture for "${cell}"`);
    }));
}

