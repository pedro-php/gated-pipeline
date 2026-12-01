// Feature docs-open-knowledge-format — the rules (`## Regras`) of the
// migration and the validator as properties over 200 seeded synthetic bundles
// (mulberry32, seed 20261005; `now` fixed, root outside git): R-1 to R-10.
// R-11 and R-12 (the phone/e-mail swap) live in okf-pii.test.mjs.
// Run: node --test .claude/hooks/okf-rules.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { posix } from 'node:path';
import {
  CASES,
  CHECK,
  MIGRATE,
  SEED,
  block,
  check,
  cli,
  drop,
  genBundle,
  get,
  gitCommit,
  gitInit,
  indexedFolders,
  int,
  isConverted,
  list,
  migrate,
  mulberry32,
  okfCheck,
  pick,
  put,
  randText,
  readFm,
  report,
  tmpBundle,
  tree,
  word,
  writeBundle,
} from './okf-kit.test.mjs';

async function withBundle(fn) {
  const { base, root } = tmpBundle();
  try {
    return await fn(root, base);
  } finally {
    drop(base);
  }
}

// Runs `fn(g, root, c)` over the 200 seeded bundles.
async function forBundles(fn, opts = {}) {
  const rng = mulberry32(SEED);
  for (let c = 0; c < CASES; c++) {
    const g = genBundle(rng, opts.sentinel ? { sentinel: opts.sentinel(rng) } : {});
    await withBundle(async (root, base) => {
      writeBundle(root, g.files);
      await fn(g, root, c, base);
    });
  }
}

const text = (b64) => Buffer.from(b64, 'base64').toString('utf8');
const BLOCK_AT_END = /\n?<!-- okf:index:start -->\n[\s\S]*<!-- okf:index:end -->\n$/;
const afterPath = (g, rel) => (g.legacy.includes(rel) ? `${posix.dirname(rel)}/index.md` : rel);

// ------------------------------------------------------------------- R-1

test('R-1: migrate(migrate(B)) is byte for byte migrate(B) over 200 seeded bundles', async () => {
  await forBundles(async (g, root, c) => {
    await migrate(root);
    const once = tree(root);
    const res = await migrate(root);
    assert.equal(res.changed, 0, `case ${c}: changed`);
    assert.deepEqual(tree(root), once, `case ${c}: second run`);
  });
});

test('R-1: a commit between the two runs changes nothing either', async () => {
  const rng = mulberry32(SEED);
  const g = genBundle(rng);
  await withBundle(async (root, base) => {
    gitInit(base);
    writeBundle(root, g.files);
    gitCommit(base, '2026-02-02T10:00:00Z');
    await migrate(root);
    const once = tree(root);
    gitCommit(base, '2026-03-03T10:00:00Z');
    const res = await migrate(root);
    assert.equal(res.changed, 0);
    assert.deepEqual(tree(root), once);
  });
});

// ------------------------------------------------------------------- R-2

test('R-2: files out of scope keep their bytes; only indexes and log.md appear, only renamed legacy indexes go (200 seeded bundles)', async () => {
  await forBundles(async (g, root, c) => {
    const before = tree(root);
    await migrate(root);
    const after = tree(root);
    for (const rel of Object.keys(before)) {
      if (!isConverted(rel)) assert.equal(after[rel], before[rel], `case ${c}: ${rel} untouched`);
    }
    const allowed = new Set([...indexedFolders(Object.keys(before)).map((f) => `${f}index.md`), 'log.md']);
    for (const rel of Object.keys(after)) {
      if (!(rel in before)) assert.ok(allowed.has(rel), `case ${c}: unexpected new path ${rel}`);
    }
    for (const rel of Object.keys(before)) {
      if (!(rel in after)) assert.ok(g.legacy.includes(rel), `case ${c}: unexpected deletion of ${rel}`);
    }
  });
});

// ------------------------------------------------------------------- R-3

test('R-3: checkBundle(migrate(B)).ok for every seeded bundle without broken links (200)', async () => {
  await forBundles(async (g, root, c) => {
    await migrate(root);
    const res = await check(root);
    assert.deepEqual(res.errors, [], `case ${c}`);
    assert.equal(res.ok, true, `case ${c}`);
  });
});

// ------------------------------------------------------------------- R-4

test('R-4: every non-empty frontmatter value already there survives the migration (200 seeded bundles)', async () => {
  await forBundles(async (g, root, c) => {
    await migrate(root);
    for (const [rel, data] of Object.entries(g.pre)) {
      const fm = readFm(get(root, rel));
      assert.ok(fm, `case ${c}: ${rel} keeps a frontmatter`);
      for (const [k, v] of Object.entries(data)) {
        assert.deepEqual(fm.data[k], v, `case ${c}: ${rel} › ${k}`);
      }
    }
  });
});

// ------------------------------------------------------------------- R-5

test('R-5: a rewritten link resolves from the root to what it resolved from its folder, anchor kept (200 seeded bundles)', async () => {
  await forBundles(async (g, root, c) => {
    await migrate(root);
    for (const l of g.links.filter((x) => !x.inCode)) {
      const body = get(root, afterPath(g, l.file)) ?? '';
      const m = new RegExp(`\\[${l.text}\\]\\(([^)\\s]*)\\)`).exec(body);
      assert.ok(m, `case ${c}: ${l.text} still a link in ${l.file}`);
      const href = m[1];
      assert.ok(href.startsWith('/') && !href.startsWith('//'), `case ${c}: ${l.text} → ${href} is root-absolute`);
      const hash = href.indexOf('#');
      const path = (hash < 0 ? href : href.slice(0, hash)).split('?')[0];
      assert.equal(decodeURIComponent(path.slice(1)), l.target, `case ${c}: ${l.text} (${l.href}) target`);
      assert.equal(hash < 0 ? '' : href.slice(hash), l.anchor, `case ${c}: ${l.text} anchor`);
    }
  });
});

// ------------------------------------------------------------------- R-6

test('R-6: with the link targets put back, the body of a converted file is the original body (200 seeded bundles)', async () => {
  await forBundles(async (g, root, c) => {
    const before = tree(root);
    await migrate(root);
    for (const rel of Object.keys(before)) {
      if (!isConverted(rel)) continue;
      const original = text(before[rel]);
      const origBody = readFm(original)?.body ?? original;
      const now = get(root, afterPath(g, rel));
      const fm = readFm(now);
      assert.ok(fm, `case ${c}: ${rel} has a frontmatter`);
      let body = fm.body;
      for (const l of g.links.filter((x) => x.file === rel && !x.inCode)) {
        body = body.replace(new RegExp(`\\[${l.text}\\]\\([^)\\s]*\\)`), `[${l.text}](${l.href})`);
      }
      if (g.legacy.includes(rel)) body = body.replace(BLOCK_AT_END, '');
      assert.equal(body, origBody, `case ${c}: ${rel}`);
    }
  });
});

// ------------------------------------------------------------------- R-7

test('R-7: the H1 `# Feature: ` + t becomes title t.trim(), read back by parseFrontmatter, no frontmatter-invalid (200 texts)', async () => {
  const { parseFrontmatter } = await okfCheck();
  const rng = mulberry32(SEED);
  for (let c = 0; c < CASES; c++) {
    let t = randText(rng);
    while (!t.trim()) t = randText(rng);
    await withBundle(async (root) => {
      const rel = 'features/2026-01-01-x.md';
      put(root, rel, `# Feature: ${t}\n\nTexto.\n`);
      await migrate(root);
      const parsed = parseFrontmatter(get(root, rel));
      assert.equal(parsed.error, null, `case ${c}: ${JSON.stringify(t)}`);
      assert.equal(parsed.data.title, t.trim(), `case ${c}: ${JSON.stringify(t)}`);
      const res = await check(root);
      assert.deepEqual(
        res.errors.filter((e) => e.rule === 'frontmatter-invalid'),
        [],
        `case ${c}: ${JSON.stringify(t)}`,
      );
    });
  }
});

// ------------------------------------------------------------------- R-8

test('R-8: a migrated file has one leading block and no block line starts with # (200 seeded bundles)', async () => {
  await forBundles(async (g, root, c) => {
    const res = await migrate(root);
    const invalid = new Set(res.invalid.map((e) => e.file));
    for (const [rel, b64] of Object.entries(tree(root))) {
      if (!isConverted(rel) || invalid.has(rel)) continue;
      const lines = text(b64).split('\n');
      assert.equal(lines[0], '---', `case ${c}: ${rel} opens with ---`);
      const end = lines.indexOf('---', 1);
      assert.ok(end > 0, `case ${c}: ${rel} closes its block`);
      for (const l of lines.slice(1, end)) assert.equal(l.startsWith('#'), false, `case ${c}: ${rel} › ${l}`);
    }
  });
});

// ------------------------------------------------------------------- R-9

test('R-9: every folder that needs an index has exactly index.md and no INDEX.md/README.md or case twins (200 seeded bundles)', async () => {
  await forBundles(async (g, root, c) => {
    await migrate(root);
    for (const folder of indexedFolders(Object.keys(tree(root)))) {
      const names = list(root, folder || '.');
      assert.ok(names.includes('index.md'), `case ${c}: ${folder}index.md`);
      for (const n of names) {
        if (n !== 'index.md') assert.equal(/^(index|readme)\.md$/i.test(n), false, `case ${c}: ${folder}${n}`);
      }
      const lower = names.map((n) => n.toLowerCase());
      assert.equal(new Set(lower).size, lower.length, `case ${c}: ${folder} has names that differ only in case`);
    }
  });
});

// ------------------------------------------------------------------- R-10

const sentinelOf = (rng) => `S${Array.from({ length: int(rng, 12, 16) }, () => pick(rng, [...'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ'])).join('')}`;

test('R-10: no sentinel, phone or e-mail of the files reaches the output of okf-check or okf-migrate (200 seeded bundles)', async () => {
  // A second stream of the same seed for the phones and e-mails.
  const rng = mulberry32(SEED);
  await forBundles(
    async (g, root, c) => {
      const sentinel = g.files['knowledge/quebrado.md'].split('\n')[1].slice('title: "'.length, -1);
      const phone = `(2${int(rng, 1, 9)}) 9${String(int(rng, 1000, 9999))}-${String(int(rng, 1000, 9999))}`;
      const email = `${word(rng)}@${word(rng)}-ficticia.com.br`;
      put(
        root,
        'knowledge/sentinela.md',
        block([`title: ${JSON.stringify(`T ${sentinel}`)}`, `description: ${JSON.stringify(`D ${sentinel}`)}`]) +
          `# ${sentinel}\n\nLigue ${phone} ou escreva para ${email}; ${sentinel}.\n`,
      );
      const secrets = [sentinel, phone, email];
      for (const [label, r] of [
        ['okf-check before', cli(CHECK, ['--root', root])],
        ['okf-migrate', cli(MIGRATE, ['--root', root])],
        ['okf-check after', cli(CHECK, ['--root', root])],
      ]) {
        report(r);
        for (const s of secrets) {
          assert.equal(r.stdout.includes(s), false, `case ${c}: ${label} stdout carries ${s}`);
          assert.equal(r.stderr.includes(s), false, `case ${c}: ${label} stderr carries ${s}`);
        }
      }
    },
    { sentinel: sentinelOf },
  );
});
