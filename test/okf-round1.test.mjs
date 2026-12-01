// Feature docs-open-knowledge-format — gate round 1 defects, pinned:
//  A. a CommonMark link destination written in `<…>` is the text between the
//     brackets: it is classified, resolved and rewritten like any other
//     destination (AC-7, AC-8, AC-19, AC-21, R-3), and a rewritten one keeps
//     its brackets so a path with a space stays one destination;
//  B. a converted file whose bytes are not UTF-8 is never decoded with U+FFFD
//     and written back: the migration leaves it byte for byte and reports it
//     in `invalid` with `linha <n>` (the first bad line, AC-6), the validator
//     reports `frontmatter-invalid` with the same line (AC-14); the files the
//     script owns (log.md, a generated index.md) are regenerated as always;
//  C. `anonymized` names only files the run writes (AC-33): a generated index
//     that copies a phone from an allow-listed child is a fixed point of
//     `--anonymize`, and `--check --anonymize` is clean on it.
// Run: node --test .claude/hooks/okf-round1.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  CHECK,
  MIGRATE,
  block,
  check,
  cli,
  drop,
  fmOf,
  get,
  migrate,
  okFile,
  okfCheck,
  put,
  report,
  tmpBundle,
  tree,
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

const bytesOf = (root, rel) => readFileSync(join(root, rel));
const strictUtf8 = (buf) => new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buf);
const isUtf8 = (buf) => {
  try {
    strictUtf8(buf);
    return true;
  } catch {
    return false;
  }
};
const latin1 = (s) => Buffer.from(s, 'latin1');

// ------------------------------------------------------------------ A. <…> destinations

test('AC-7, AC-19, R-3: angle-bracket destinations — relative ones become root-absolute, an external one and a valid root-absolute one stay; nothing broken; okf-check passes; a second run changes nothing', () =>
  withBundle(async (root) => {
    put(
      root,
      'features/2026-01-01-a.md',
      '# Feature: A\n\nSee [x](<../knowledge/a b.md>) and [y](<./2026-01-02-b.md>) and [s](<https://example.com/x>) and [d](</knowledge/b c.md>).\n',
    );
    put(root, 'features/2026-01-02-b.md', '# Feature: B\n\nTexto.\n');
    put(root, 'knowledge/a b.md', '# A B\n\nTexto.\n');
    put(root, 'knowledge/b c.md', '# B C\n\nTexto.\n');

    const res = await migrate(root);
    assert.deepEqual(res.broken, []);
    assert.deepEqual(res.outside, []);
    assert.deepEqual(res.invalid, []);
    const body = fmOf(root, 'features/2026-01-01-a.md').body;
    assert.ok(
      body.includes('See [x](</knowledge/a b.md>) and [y](</features/2026-01-02-b.md>) and [s](<https://example.com/x>) and [d](</knowledge/b c.md>).'),
      body,
    );

    assert.deepEqual((await check(root)).errors, []);
    const c = cli(CHECK, ['--root', root]);
    assert.equal(c.status, 0, c.stdout + c.stderr);

    const again = await migrate(root);
    assert.equal(again.changed, 0);
    assert.deepEqual(again.files, []);
  }));

test('AC-19: okf-check reads the destination between `<` and `>` — external, anchor, empty and existing root-absolute are fine; relative is link-relative and a missing target link-broken, each with the destination as detail', () =>
  withBundle(async (root) => {
    validBundle(root, {
      'knowledge/a.md': true,
      'knowledge/A B.md': true,
      'features/2026-01-01-a.md': okFile('features/2026-01-01-a.md', {
        body:
          '# A\n\n' +
          '[s](<https://example.com/x>) [m](<mailto:alguem@example.com>) [h](<#secao>) [z](<>)\n\n' +
          '[a](</knowledge/a.md>) [ab](</knowledge/A B.md#topo> "dica") [q](</knowledge/a.md?v=1>)\n\n' +
          '[r](<./b.md>) [n](</knowledge/nao existe.md>)\n',
      }),
    });
    const c = cli(CHECK, ['--root', root]);
    assert.equal(c.status, 1, c.stderr);
    assert.deepEqual(report(c).errors, [
      { file: 'features/2026-01-01-a.md', rule: 'link-broken', detail: '/knowledge/nao existe.md' },
      { file: 'features/2026-01-01-a.md', rule: 'link-relative', detail: './b.md' },
    ]);
  }));

test('findLinks: the href of `<…>` is the text between the brackets; destStart/destEnd still span the brackets', async () => {
  const { findLinks } = await okfCheck();
  const text = 'Ver [x](<a b.md> "t") e [y](<https://example.com/x>).';
  const links = findLinks(text);
  assert.deepEqual(
    links.map((l) => l.href),
    ['a b.md', 'https://example.com/x'],
  );
  assert.deepEqual(
    links.map((l) => text.slice(l.destStart, l.destEnd)),
    ['<a b.md>', '<https://example.com/x>'],
  );
});

test('AC-21, AC-11: a curated index that links a sibling through `<…>` counts it as linked — no index-incomplete, no okf:index block', () =>
  withBundle(async (root) => {
    const index =
      block(['type: Index', 'title: "Conhecimento"', 'description: "Curado."', 'timestamp: 2026-01-01T00:00:00Z']) +
      '# Conhecimento\n\n- [AB](</knowledge/a b.md>)\n';
    validBundle(root, { 'knowledge/a b.md': true, 'knowledge/index.md': index });
    assert.deepEqual((await check(root)).errors, []);
    await migrate(root);
    assert.equal(get(root, 'knowledge/index.md'), index);
    assert.deepEqual((await check(root)).errors, []);
  }));

test('AC-8: a `<…>` link that leaves the bundle to an existing repo file becomes plain text and fills resource; one to a missing file stays and is broken', () =>
  withBundle(async (root, base) => {
    mkdirSync(join(base, 'deploy'), { recursive: true });
    writeFileSync(join(base, 'deploy', 'README.md'), '# Deploy\n');
    put(root, 'features/2026-01-01-a.md', '# Feature: A\n\nVer [d](<../../deploy/README.md>) e [n](<./nao existe.md>).\n');
    const res = await migrate(root);
    assert.deepEqual(res.outside, [{ file: 'features/2026-01-01-a.md', href: '../../deploy/README.md' }]);
    assert.deepEqual(res.broken, [{ file: 'features/2026-01-01-a.md', href: './nao existe.md' }]);
    const fm = fmOf(root, 'features/2026-01-01-a.md');
    assert.equal(fm.data.resource, 'deploy/README.md');
    assert.ok(fm.body.includes('Ver d (`deploy/README.md`) e [n](<./nao existe.md>).'), fm.body);
  }));

// ------------------------------------------------------------------ B. bytes that are not UTF-8

// `# Config` / blank / `Texto com a<ç><ã>o.` — Latin-1 bytes on line 3.
const LATIN1_LINE3 = latin1('# Config\n\nTexto com a\xe7\xe3o.\n');
// A valid block, then a Latin-1 byte on line 7 (`# B<é>`).
const LATIN1_LINE7 = latin1('---\ntype: Guide\ntitle: "B"\ndescription: "B."\ntimestamp: 2026-01-01T00:00:00Z\n---\n# B\xe9\n\nTexto.\n');
// A `\r` (line 2) before a Latin-1 byte (line 4): the first bad line wins.
const CR_THEN_LATIN1 = latin1('# C\n\r\nTexto.\n\xe9\n');

test('AC-6, AC-13: a converted file that is not UTF-8 stays byte for byte, is reported in `invalid` with the line of its first bad byte (or an earlier bad line), is listed by no index; exit 1; no content in the report', () =>
  withBundle(async (root) => {
    put(root, 'knowledge/a.md', LATIN1_LINE3);
    put(root, 'knowledge/b.md', LATIN1_LINE7);
    put(root, 'knowledge/c.md', CR_THEN_LATIN1);
    put(root, 'knowledge/d.md', '# D\n\nTexto.\n');

    const m = cli(MIGRATE, ['--root', root]);
    assert.equal(m.status, 1, m.stderr);
    const res = report(m);
    assert.deepEqual(res.invalid, [
      { file: 'knowledge/a.md', detail: 'linha 3' },
      { file: 'knowledge/b.md', detail: 'linha 7' },
      { file: 'knowledge/c.md', detail: 'linha 2' },
    ]);
    assert.ok(!res.files.includes('knowledge/a.md') && !res.files.includes('knowledge/b.md') && !res.files.includes('knowledge/c.md'), res.files.join());
    assert.ok(!/Config|Texto|�/.test(m.stdout + m.stderr), m.stdout + m.stderr);
    assert.deepEqual(bytesOf(root, 'knowledge/a.md'), LATIN1_LINE3);
    assert.deepEqual(bytesOf(root, 'knowledge/b.md'), LATIN1_LINE7);
    assert.deepEqual(bytesOf(root, 'knowledge/c.md'), CR_THEN_LATIN1);
    const index = fmOf(root, 'knowledge/index.md').body;
    assert.ok(index.includes('(/knowledge/d.md)') && !/\/knowledge\/[abc]\.md/.test(index), index);

    const before = tree(root);
    const again = cli(MIGRATE, ['--root', root]);
    assert.equal(again.status, 1);
    assert.equal(report(again).changed, 0);
    assert.deepEqual(tree(root), before);
  }));

test('AC-33: --anonymize never touches a converted file that is not UTF-8, even with a phone in it', () =>
  withBundle(async (root) => {
    const bytes = latin1('# Contato\n\nLigue (21) 98888-1234, a\xe7\xe3o.\n');
    put(root, 'knowledge/a.md', bytes);
    const res = await migrate(root, { anonymize: true });
    assert.deepEqual(res.invalid, [{ file: 'knowledge/a.md', detail: 'linha 3' }]);
    assert.deepEqual(res.anonymized.filter((f) => f === 'knowledge/a.md'), []);
    assert.deepEqual(bytesOf(root, 'knowledge/a.md'), bytes);
  }));

test('AC-14, AC-23: okf-check reports `frontmatter-invalid` with the first bad line for a converted file that is not UTF-8 — no field error, link errors still reported; a non-converted one is ignored', () =>
  withBundle(async (root) => {
    validBundle(root, {
      'knowledge/a.md': LATIN1_LINE3,
      'knowledge/b.md': LATIN1_LINE7,
      'knowledge/c.md': CR_THEN_LATIN1,
      'knowledge/e.md': latin1('# E\xe9\n\nVer [x](./d.md).\n'),
    });
    // Item 2 (AC-1, AC-2): every `.md` is converted, so a non-converted file
    // is one under a hidden folder (AC-1 k) or one that is not `.md` (AC-2 e).
    put(root, '.rascunhos/r.md', latin1('# R\xe9\n'));
    put(root, 'templates/artifact-pagina.html', latin1('<p>R\xe9</p>\n'));
    const c = cli(CHECK, ['--root', root]);
    assert.equal(c.status, 1, c.stderr);
    assert.deepEqual(report(c).errors, [
      { file: 'knowledge/a.md', rule: 'frontmatter-invalid', detail: 'linha 3' },
      { file: 'knowledge/b.md', rule: 'frontmatter-invalid', detail: 'linha 7' },
      { file: 'knowledge/c.md', rule: 'frontmatter-invalid', detail: 'linha 2' },
      { file: 'knowledge/e.md', rule: 'frontmatter-invalid', detail: 'linha 1' },
      { file: 'knowledge/e.md', rule: 'link-relative', detail: './d.md' },
    ]);
  }));

test('AC-6 l, AC-14 n: reading bytes keeps a BOM in sight — a UTF-8 file with a BOM and a valid block is still invalid at line 1 for both scripts, and stays byte for byte', () =>
  withBundle(async (root) => {
    const bom = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(okFile('knowledge/a.md'))]);
    validBundle(root, { 'knowledge/a.md': bom });
    assert.deepEqual((await check(root)).errors, [{ file: 'knowledge/a.md', rule: 'frontmatter-invalid', detail: 'linha 1' }]);
    const res = await migrate(root);
    assert.deepEqual(res.invalid, [{ file: 'knowledge/a.md', detail: 'linha 1' }]);
    assert.deepEqual(bytesOf(root, 'knowledge/a.md'), bom);
  }));

test('AC-10, AC-12, R-3: log.md and a generated index.md with a byte that is not UTF-8 are the script\'s own — regenerated as UTF-8, even when their U+FFFD reading equals the regenerated text', () =>
  withBundle(async (root) => {
    // A title holding U+FFFD makes the index and the log carry EF BF BD; on
    // disk it is then swapped for the lone byte FF, which reads back as U+FFFD.
    put(root, 'features/2026-01-01-a.md', '# Feature: A�\n\n- **Date:** 2026-01-01\n\nTexto.\n');
    put(root, 'knowledge/c.md', '# C\n\nTexto.\n');
    await migrate(root);
    const fffd = Buffer.from('�', 'utf8');
    for (const rel of ['features/index.md', 'log.md']) {
      const buf = bytesOf(root, rel);
      const at = buf.indexOf(fffd);
      assert.ok(at > 0, `${rel} carries the title`);
      writeFileSync(join(root, rel), Buffer.concat([buf.subarray(0, at), Buffer.from([0xff]), buf.subarray(at + fffd.length)]));
      assert.ok(!isUtf8(bytesOf(root, rel)), `${rel} is broken on disk`);
    }
    assert.deepEqual(
      (await check(root)).errors.filter((e) => e.rule === 'frontmatter-invalid').map((e) => e.file),
      ['features/index.md', 'log.md'],
    );

    const res = await migrate(root);
    assert.deepEqual(res.invalid, []);
    assert.deepEqual(res.files, ['features/index.md', 'log.md']);
    for (const rel of ['features/index.md', 'log.md']) assert.ok(isUtf8(bytesOf(root, rel)), `${rel} is UTF-8 again`);
    assert.deepEqual((await check(root)).errors, []);
    assert.equal((await migrate(root)).changed, 0);
  }));

// ------------------------------------------------------------------ C. anonymized ⊆ files

test('AC-33: a generated index copying a phone from an allow-listed child — `anonymized` ⊆ `files` on every run, the second run gives changed 0 and anonymized [], `--check --anonymize` exits 0', () =>
  withBundle(async (root) => {
    const DOC = 'fixes/2026-01-01-a.md';
    put(root, DOC, '# Fix: A\n\n- **Date:** 2026-01-01\n\n**Objetivo:** o CTA ligava para (21) 98888-1234.\n');
    // AC-27, AC-28: every entry carries `max` (an integer >= 1); without it the run exits 2.
    put(root, '.okf-pii-allow.json', JSON.stringify([{ file: DOC, motivo: 'evidencia', max: 1 }]));

    const first = await migrate(root, { anonymize: true });
    assert.ok(first.anonymized.includes('fixes/index.md'), JSON.stringify(first));
    assert.ok(first.anonymized.every((f) => first.files.includes(f)), JSON.stringify(first));
    assert.deepEqual(first.anonymizeSkipped, [DOC]);
    assert.ok(get(root, 'fixes/index.md').includes('(11) 99999-0001'));
    assert.ok(get(root, DOC).includes('(21) 98888-1234'));

    const second = await migrate(root, { anonymize: true });
    assert.equal(second.changed, 0);
    assert.deepEqual(second.files, []);
    assert.deepEqual(second.anonymized, []);
    assert.deepEqual(second.anonymizeSkipped, [DOC]);

    const before = tree(root);
    const c = cli(MIGRATE, ['--root', root, '--check', '--anonymize']);
    const out = report(c);
    assert.equal(c.status, 0, c.stdout);
    assert.equal(out.changed, 0);
    assert.deepEqual(out.anonymized, []);
    assert.deepEqual(tree(root), before);
  }));

test('AC-33: `anonymized` lists a file the swap alters and the run writes — a stale phone back in the generated index is swapped again and reported', () =>
  withBundle(async (root) => {
    const DOC = 'fixes/2026-01-01-a.md';
    put(root, DOC, '# Fix: A\n\n- **Date:** 2026-01-01\n\n**Objetivo:** o CTA ligava para (21) 98888-1234.\n');
    // AC-27, AC-28: every entry carries `max` (an integer >= 1); without it the run exits 2.
    put(root, '.okf-pii-allow.json', JSON.stringify([{ file: DOC, motivo: 'evidencia', max: 1 }]));
    await migrate(root, { anonymize: true });
    // A plain run regenerates the index with the child's phone.
    await migrate(root);
    assert.ok(get(root, 'fixes/index.md').includes('(21) 98888-1234'));

    const c = cli(MIGRATE, ['--root', root, '--check', '--anonymize']);
    assert.equal(c.status, 1);
    assert.deepEqual(report(c).anonymized, ['fixes/index.md']);
    const res = await migrate(root, { anonymize: true });
    assert.deepEqual(res.anonymized, ['fixes/index.md']);
    assert.deepEqual(res.files, ['fixes/index.md']);
    assert.ok(get(root, 'fixes/index.md').includes('(11) 99999-0001'));
  }));
