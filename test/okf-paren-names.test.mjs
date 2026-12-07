// Feature docs-open-knowledge-format — a file or folder whose name holds an
// unbalanced `(` or `)` stays linked by everything the script writes: the
// generated index.md (AC-10), the block of a curated index (AC-11), log.md
// (AC-12) and the relative links it rewrites (AC-7). A markdown link
// destination outside `<…>` takes parentheses only in balanced pairs, so such
// a segment must carry them as %28/%29 (the validator decodes %xx, AC-19); a
// balanced name keeps them as written (AC-10 l: `/features/2026-01-03-c%20(v2).md`).
// Run: node --test .claude/hooks/okf-paren-names.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CHECK,
  MIGRATE,
  block,
  check,
  cli,
  drop,
  entries,
  fmOf,
  get,
  migrate,
  okFile,
  okfCheck,
  put,
  report,
  tmpBundle,
} from './okf-kit.test.mjs';

async function withBundle(fn) {
  const { base, root } = tmpBundle();
  try {
    return await fn(root);
  } finally {
    drop(base);
  }
}

// CommonMark: a link destination not in <…> holds `(`/`)` only as balanced
// pairs (an unescaped `)` with nothing open ends the destination).
function balanced(dest) {
  let depth = 0;
  for (const c of dest) {
    if (c === '(') depth++;
    else if (c === ')' && --depth < 0) return false;
  }
  return depth === 0;
}

// The bundle file a root-absolute destination names: `?`/`#` cut, each
// segment decoded from %xx.
const fileOf = (dest) =>
  dest
    .replace(/[?#].*$/, '')
    .slice(1)
    .split('/')
    .map(decodeURIComponent)
    .join('/');

// `- [title](dest) — description` (AC-10) and `- date · type · [title](dest)` (AC-12).
const INDEX_LINE = /^- \[(?:\\.|[^\\\]])*\]\((\S*)\) — /;
const LOG_LINE = / · \[(?:\\.|[^\\\]])*\]\((\S*)\)$/;

// The destination of every list entry of `rel`'s body, each asserted to be
// a destination markdown can parse.
function destinations(root, rel, re) {
  return entries(fmOf(root, rel).body).map((line) => {
    const m = re.exec(line);
    assert.ok(m, `${rel}: entry has the expected form: ${line}`);
    assert.ok(balanced(m[1]), `${rel}: destination parentheses balance: ${line}`);
    return m[1];
  });
}

const item = (rel, title, date) => okFile(rel, { title, body: `# ${title}\n\n- **Date:** ${date}\n\nText.\n` });

test('AC-10, AC-12: items named with an unbalanced `)` and `(` — migrate exits 0, okf-check passes, index.md and log.md link both files', () =>
  withBundle(async (root) => {
    put(root, 'knowledge/c.md', okFile('knowledge/c.md'));
    put(root, 'features/2026-01-01-a).md', item('features/2026-01-01-a).md', 'A', '2026-01-01'));
    put(root, 'features/b(.md', item('features/b(.md', 'B', '2026-01-02'));

    const m = cli(MIGRATE, ['--root', root]);
    const rm = report(m);
    assert.equal(m.status, 0, m.stderr);
    assert.deepEqual(rm.broken, []);
    assert.deepEqual(rm.invalid, []);

    const c = cli(CHECK, ['--root', root]);
    assert.deepEqual(report(c).errors, []);
    assert.equal(c.status, 0);

    assert.deepEqual(destinations(root, 'features/index.md', INDEX_LINE).map(fileOf), ['features/2026-01-01-a).md', 'features/b(.md']);
    assert.deepEqual(destinations(root, 'log.md', LOG_LINE).map(fileOf), ['features/b(.md', 'features/2026-01-01-a).md']);
    for (const rel of ['features/2026-01-01-a).md', 'features/b(.md']) assert.ok(get(root, rel) !== null, `${rel} is still there`);
  }));

test('AC-10 l, AC-12: a balanced name keeps its parentheses as written, next to an unbalanced one', () =>
  withBundle(async (root) => {
    put(root, 'features/2026-01-03-c (v2).md', item('features/2026-01-03-c (v2).md', 'C', '2026-01-03'));
    put(root, 'features/b(.md', item('features/b(.md', 'B', '2026-01-02'));
    await migrate(root);
    const index = entries(fmOf(root, 'features/index.md').body);
    const desc = fmOf(root, 'features/2026-01-03-c (v2).md').data.description;
    assert.ok(index.includes(`- [C](/features/2026-01-03-c%20(v2).md) — ${desc}`), index.join('\n'));
    const log = entries(fmOf(root, 'log.md').body);
    assert.ok(log.includes('- 2026-01-03 · Feature · [C](/features/2026-01-03-c%20(v2).md)'), log.join('\n'));
    assert.deepEqual(destinations(root, 'features/index.md', INDEX_LINE).map(fileOf), ['features/2026-01-03-c (v2).md', 'features/b(.md']);
    assert.deepEqual((await check(root)).errors, []);
  }));

test('AC-7, AC-10: a folder named `x(` — its index, its files and the links rewritten inside it stay links; a second run changes nothing', () =>
  withBundle(async (root) => {
    put(root, 'knowledge/x(/y.md', '# Y\n\nSee [z](./z.md) and [q](?v=1).\n');
    put(root, 'knowledge/x(/z.md', '# Z\n\nText.\n');
    const res = await migrate(root);
    assert.deepEqual(res.broken, []);
    assert.deepEqual(res.invalid, []);

    assert.deepEqual(destinations(root, 'knowledge/index.md', INDEX_LINE).map(fileOf), ['knowledge/x(/index.md']);
    assert.deepEqual(destinations(root, 'knowledge/x(/index.md', INDEX_LINE).map(fileOf), ['knowledge/x(/y.md', 'knowledge/x(/z.md']);

    const body = fmOf(root, 'knowledge/x(/y.md').body;
    const { findLinks } = await okfCheck();
    const hrefs = findLinks(body).map((l) => l.href);
    assert.equal(hrefs.length, 2, `both links of y.md are still links:\n${body}`);
    for (const h of hrefs) assert.ok(balanced(h), h);
    assert.deepEqual(hrefs.map(fileOf), ['knowledge/x(/z.md', 'knowledge/x(/y.md']);
    assert.ok(hrefs[1].endsWith('?v=1'), hrefs[1]);

    assert.deepEqual((await check(root)).errors, []);
    assert.equal((await migrate(root)).changed, 0);
  }));

test('AC-11: the block a curated index gets for a missing sibling named `d)` links it', () =>
  withBundle(async (root) => {
    put(root, 'knowledge/c.md', okFile('knowledge/c.md'));
    put(root, 'knowledge/d).md', okFile('knowledge/d).md', { title: 'D' }));
    put(
      root,
      'knowledge/index.md',
      block(['type: Index', 'title: "Knowledge"', 'description: "Curated."', 'timestamp: 2026-01-01T00:00:00Z']) +
        '# Knowledge\n\n- [C](/knowledge/c.md)\n',
    );
    await migrate(root);
    const lines = entries(fmOf(root, 'knowledge/index.md').body);
    const d = lines.filter((l) => l.startsWith('- [D]('));
    assert.equal(d.length, 1, lines.join('\n'));
    const m = INDEX_LINE.exec(d[0]);
    assert.ok(m && balanced(m[1]), d[0]);
    assert.equal(fileOf(m[1]), 'knowledge/d).md');
    assert.deepEqual((await check(root)).errors, []);
  }));

test('encodePath: every segment comes out with balanced parentheses and decodes back; a balanced segment is plain encodeURIComponent', async () => {
  const { encodePath } = await okfCheck();
  const names = ['a)', 'b(', ')(', 'a)(b', '((a)', '(a))', 'c (v2)', '(a)(b)', '((a))', 'x', 'é ç', 'a%28', 'a\\)'];
  for (const name of names) {
    const enc = encodePath(name);
    assert.ok(balanced(enc), `${JSON.stringify(name)} → ${enc}`);
    assert.equal(decodeURIComponent(enc), name);
    if (balanced(encodeURIComponent(name))) assert.equal(enc, encodeURIComponent(name), name);
  }
  // Per segment: removing a segment (a `..` in a later join) cannot unbalance the rest.
  const path = encodePath('a(/b)/c (v2).md');
  assert.ok(path.split('/').every(balanced), path);
  assert.equal(path.split('/').map(decodeURIComponent).join('/'), 'a(/b)/c (v2).md');
  assert.equal(path.split('/')[2], 'c%20(v2).md');
});
