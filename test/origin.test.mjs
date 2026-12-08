// Item defect-origin-trace (T1) — the `## Origin` section: parse, final line, problems, write.
//   AC-1  parseOrigin        AC-2  finalOrigin       AC-3  originProblems (form + content)
//   AC-4  originProblems (personal data) + originContext      AC-9  writeOrigin      R-2  writeOrigin property
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { writeFileSync } from 'node:fs';
import { makeRepo, git } from './test-kit.mjs';
import { piiMatches } from './okf-check.mjs';
import { parseOrigin, finalOrigin, originProblems, writeOrigin, originContext } from './origin.mjs';
import { readFileSync } from 'node:fs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
const SLUG = 'defect-origin-trace';

// ---------------------------------------------------------------- fixtures
const slugs = (o) => (o.length ? o.map((s) => `\`${s}\``).join(', ') : '—');
const L = (source, cls, { o = [], c = 'medium', e = '—', m = 'the filter lost the time zone' } = {}) =>
  `- **${source}:** ${cls} · origin: ${slugs(o)} · confidence: ${c} · evidence: ${e} · reason: ${m}`;
const docWith = (lines, { inShort = true, comment } = {}) =>
  `# Fix x\n\n## Specifications\n\n- **AC-1** — text\n\n## Origin\n${comment ? comment + '\n' : ''}${lines.join('\n')}\n${inShort ? '\n## In short\n\nsummary of the item\n' : ''}`;
const lineNo = (doc, text) => doc.split('\n').findIndex((l) => l === text) + 1;
const sectionLines = (doc) => {
  const m = /^## Origin\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(doc);
  return m ? m[1].split('\n').filter((l) => l.trim()) : null;
};
const outside = (doc) =>
  doc.replace(/^## Origin\n[\s\S]*?(?=^## |(?![\s\S]))/m, '').replace(/\n{3,}/g, '\n\n').trim();
const quoted = (s) => (s.match(/"([^"]+)"/g) || []).map((q) => q.slice(1, -1));

// ---------------------------------------------------------------- AC-1
const D1 = L('docs', 'regression', { o: ['item-a'], e: 'abc1234', m: 'x broke y' });
const AC1 = {
  a: { doc: docWith([D1]), n: 1, check: (r) => {
    const e = r.entries[0];
    assert.equal(e.source, 'docs'); assert.equal(e.class, 'regression');
    assert.deepEqual(e.origins, ['item-a']); assert.equal(e.confidence, 'medium');
    assert.deepEqual(e.evidence, ['abc1234']); assert.equal(e.reason, 'x broke y');
  } },
  b: { doc: docWith([L('specs', 'regression', { o: ['item-a'] }), D1]), n: 2, check: (r) =>
    assert.deepEqual(r.entries.map((e) => e.source), ['specs', 'docs']) },
  c: { doc: docWith([L('docs', 'regression', { o: ['item-a', 'item-b'] })]), n: 1, check: (r) =>
    assert.deepEqual(r.entries[0].origins, ['item-a', 'item-b']) },
  d: { doc: docWith([L('docs', 'external')]), n: 1, check: (r) => {
    assert.deepEqual(r.entries[0].origins, []); assert.deepEqual(r.entries[0].evidence, []);
  } },
  e: { doc: docWith([L('docs', 'bug', { o: ['item-a'] })]), n: 0, inv: (r, d) => assert.equal(r.invalid[0].line, lineNo(d, L('docs', 'bug', { o: ['item-a'] }))) },
  f: { doc: docWith(['- **docs:** regression · origin: `item-a` · confidence: medium · evidence: abc1234']), n: 0 },
  g: { doc: docWith([D1, L('docs', 'external')]), n: 1, check: (r) => assert.equal(r.entries[0].class, 'regression'),
    inv: (r) => assert.match(r.invalid[0].problem, /repeated source/) },
  h: { doc: '# Fix x\n\n## Specifications\n\ntext\n', n: 0 },
  i: { doc: '# Fix x\n\n## Origin\n   \n\n## In short\n\nr\n', n: 0 },
  j: { doc: docWith([], { comment: '<!-- template comment text -->' }), n: 0 },
  k: { doc: docWith([D1], { comment: '<!-- one\ntwo\nthree -->' }), n: 1 },
  l: { doc: docWith(['see the previous fix']), n: 0, inv: (r, d) => {
    assert.equal(r.invalid[0].problem, 'out of format'); assert.equal(r.invalid[0].line, lineNo(d, 'see the previous fix'));
  } },
  m: { doc: docWith([L('docs', 'regression', { o: ['item-a'], e: 'abc1234, [okf](/knowledge/okf.md), AC-3' })]), n: 1, check: (r) =>
    assert.deepEqual(r.entries[0].evidence, ['abc1234', '[okf](/knowledge/okf.md)', 'AC-3']) },
  n: { doc: docWith([L('docs', 'regression', { o: ['item-a'], m: 'm'.repeat(201) })]), n: 0, inv: (r) =>
    assert.match(r.invalid[0].problem, /reason over 200/) },
};
for (const row of specRows('defect-origin-trace', 'AC-1')) {
  test(`AC-1.${row.ex}: ${row['section']}`, () => {
    const b = AC1[row.ex];
    assert.ok(b, `no builder for row ${row.ex}`);
    const r = parseOrigin(b.doc);
    assert.equal(String(r.present), row['expected: present']);
    const wantN = /^\d/.test(row['expected: entries']) ? parseInt(row['expected: entries'], 10) : b.n;
    assert.equal(r.entries.length, wantN);
    assert.equal(r.invalid.length, parseInt(row['expected: invalid'], 10));
    b.check?.(r);
    b.inv?.(r, b.doc);
  });
}

// ---------------------------------------------------------------- AC-2
const E = (source, cls, origins, confidence = 'medium') => ({ source, class: cls, origins, confidence, evidence: [], reason: 'm', line: 1 });
const AC2 = {
  a: [E('specs', 'regression', ['a'])],
  b: [E('specs', 'regression', ['a']), E('docs', 'regression', ['a'])],
  c: [E('specs', 'regression', ['a']), E('docs', 'implementation', ['b'])],
  d: [E('specs', 'regression', ['a']), E('docs', 'implementation', ['b']), E('correction', 'spec-gap', ['c'], 'high')],
  e: [E('docs', 'regression', ['a', 'b']), E('specs', 'regression', ['b', 'a'])],
  f: [E('backfill', 'external', []), E('correction', 'external', [], 'high')],
  g: [],
  h: [E('backfill', 'regression', ['a']), E('docs', 'regression', ['b'])],
  i: [E('specs', 'regression', ['a'], 'low'), E('docs', 'regression', ['a'], 'high')],
  j: [E('specs', 'regression', ['a'])],
  k: [E('specs', 'regression', ['a']), E('docs', 'regression', ['a']), E('correction', 'regression', ['a'], 'high')],
};
for (const row of specRows('defect-origin-trace', 'AC-2')) {
  test(`AC-2.${row.ex}: ${row['lines present']}`, () => {
    const entries = AC2[row.ex];
    assert.ok(entries, `no builder for row ${row.ex}`);
    const r = finalOrigin(entries);
    const want = row['expected: final'];
    if (want === 'null') assert.equal(r.final, null);
    else assert.equal(r.final.source, want);
    assert.equal(r.divergences.length, parseInt(row['expected: divergences'], 10));
  });
}

// ---------------------------------------------------------------- AC-3
const ctxOf = (o = {}) => ({ shaExists: () => true, slugHasDoc: () => true, selfSlug: 'self-item', authors: [], denyNames: [], ...o });
const NEUTRAL = 'the filter lost the time zone';
const V = (cls, o = {}) => L('docs', cls, o);
const AC3 = {
  a: { line: V('regression', { o: ['item-a'], e: 'abc1234' }), ctx: ctxOf({ shaExists: (s) => s === 'abc1234', slugHasDoc: (s) => s === 'item-a' }) },
  b: { doc: '# Fix x\n\n## Specifications\n\ntext\n' },
  c: { doc: '# Fix x\n\n## Origin\n  \n\n## In short\n\nr\n' },
  d: { line: 'loose prose with no format' },
  e: { line: V('regression', { o: ['item-z'] }), ctx: ctxOf({ slugHasDoc: (s) => s !== 'item-z' }) },
  f: { line: V('spec-gap', { o: ['pre-pipeline'] }), ctx: ctxOf({ slugHasDoc: (s) => s !== 'pre-pipeline' }) },
  g: { line: V('external', { e: 'deadbee' }), ctx: ctxOf({ shaExists: () => false }) },
  h: { line: V('unknown', { m: 'n/a' }) },
  i: { line: V('undetermined', { m: 'cap of 40 calls reached' }) },
  j: { line: V('not-applicable', { m: 'no clear reason yet' }) },
  k: { line: V('regression', { o: [] }) },
  l: { line: V('external', { o: [] }) },
  m: { line: L('correction', 'regression', { o: ['item-a'], c: 'low' }) },
  n: { line: '- **docs:** regression · origin: `Item A` · confidence: medium · evidence: — · reason: ' + NEUTRAL },
  o: { line: V('regression', { o: ['self-item'] }), ctx: ctxOf({ selfSlug: 'self-item' }) },
  p: { doc: '# Fix x\n\n## Origin\n<!-- one line per source; see the format in the item doc -->\n\n## In short\n\nr\n' },
};
for (const row of specRows('defect-origin-trace', 'AC-3')) {
  test(`AC-3.${row.ex}: ${row['section']}`, () => {
    const b = AC3[row.ex];
    assert.ok(b, `no builder for row ${row.ex}`);
    const doc = b.doc ?? docWith([b.line]);
    const n = b.line ? lineNo(doc, b.line) : 0;
    const want = quoted(row['expected']).map((q) => q.replace(/\bN\b/, String(n)));
    assert.deepEqual(originProblems(doc, b.ctx ?? ctxOf()), want);
  });
}

// ---------------------------------------------------------------- AC-4
const NON_SYNTH_PHONE = '(21) 97531-8642';
const M = (reason, o = {}) => L('docs', 'external', { m: reason, ...o });
const AC4 = {
  a: { line: M('the filter lost the zone'), ctx: ctxOf({ authors: ['Jane Tester', 'jane@example.test'] }) },
  b: { line: M('Jane Tester got the filter wrong'), ctx: ctxOf({ authors: ['Jane Tester'] }), leak: ['Jane'] },
  c: { line: M('see jane@example.test'), ctx: ctxOf({ authors: ['jane@example.test'] }), leak: ['jane@example.test'] },
  d: { line: M(`customer called from ${NON_SYNTH_PHONE}`), ctx: ctxOf(), leak: ['97531', '8642'] },
  e: { line: M('the Synthétic Store Alpha lost orders'), ctx: ctxOf({ denyNames: ['Synthétic Store Alpha'] }), leak: ['Alpha'] },
  f: { line: M('the cart of another account'), ctx: ctxOf({ denyNames: [] }) },
  g: { line: M('Ann changed'), ctx: ctxOf({ authors: ['Ann'] }) },
  h: { line: M('phone (11) 99999-0000 synthetic'), ctx: ctxOf() },
  i: { line: M('JANE TESTER erred'), ctx: ctxOf({ authors: ['Jane Tester'] }), leak: ['JANE'] },
  j: { line: M('the synthetic store alpha lost'), ctx: ctxOf({ denyNames: ['Synthétic Store Alpha'] }), leak: ['alpha'] },
  k: { line: M('the janetester broke'), ctx: ctxOf({ authors: ['Jane Tester'] }) },
  l: { line: L('docs', 'regression', { o: ['jane-tester-filter'], m: NEUTRAL }), ctx: ctxOf({ authors: ['Jane Tester'] }) },
  m: { line: L('docs', 'external', { e: '1234567890123', m: NEUTRAL }), ctx: ctxOf() },
};
test('AC-4.d: the test phone is non synthetic and the (11) 99999-0000 one is synthetic for piiMatches', () => {
  assert.equal(piiMatches(NON_SYNTH_PHONE)[0].synthetic, false);
  assert.equal(piiMatches('(11) 99999-0000')[0].synthetic, true);
});
const seedRepo = () => {
  const root = makeRepo({ 'a.txt': 'a' });
  git(root, ['config', 'user.name', 'Jane Tester']);
  git(root, ['config', 'user.email', 'jane@example.test']);
  writeFileSync(join(root, 'b.txt'), 'b');
  git(root, ['add', '-A']);
  git(root, ['commit', '-qm', 'feat: b\n\nCo-authored-by: dependabot[bot] <49699333+dependabot[bot]@users.noreply.github.com>\nCo-authored-by: Claude <noreply@anthropic.com>']);
  return root;
};
for (const row of specRows('defect-origin-trace', 'AC-4')) {
  test(`AC-4.${row.ex}: ${row['reason text']}`, () => {
    if (row.ex === 'n') {
      const root = seedRepo();
      const common = git(root, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
      writeFileSync(join(common, 'origin-denied-names.txt'), '# comment\n\nSynthétic Store Alpha\n');
      const c = originContext({ cwd: root });
      assert.ok(c.authors.includes('Jane Tester'));
      assert.ok(!c.authors.includes('dependabot[bot]'));
      assert.ok(!c.authors.some((a) => /noreply|Claude/.test(a)));
      assert.deepEqual(c.denyNames, ['Synthétic Store Alpha']);
      return;
    }
    const b = AC4[row.ex];
    assert.ok(b, `no builder for row ${row.ex}`);
    const doc = docWith([b.line]);
    const n = lineNo(doc, b.line);
    const want = quoted(row['expected']).map((q) => (q.startsWith('line') ? q : `line N: ${q}`).replace(/\bN\b/, String(n)));
    const got = originProblems(doc, b.ctx);
    assert.deepEqual(got, want);
    for (const secret of b.leak ?? []) assert.ok(!got.join('\n').includes(secret), `leaks ${secret}`);
  });
}
test('AC-4.f: originContext without the deny file gives an empty list and a warning, never a refusal', () => {
  const root = seedRepo();
  const c = originContext({ cwd: root });
  assert.deepEqual(c.denyNames, []);
  assert.ok(c.warnings.length >= 1);
});

// ---------------------------------------------------------------- AC-9
const S = L('specs', 'regression', { o: ['item-a'] });
const D = L('docs', 'regression', { o: ['item-a'] });
const Dold = L('docs', 'implementation', { o: ['item-b'] });
const C = L('correction', 'spec-gap', { o: ['item-c'], c: 'high' });
const INV = 'loose invalid line';
const CMT = '<!-- template comment -->';
const AC9 = {
  a: { doc: '# Fix x\n\n## Specifications\n\ntext\n\n## In short\n\nr\n', line: D, sec: [D] },
  b: { doc: docWith([S]), line: D, sec: [S, D] },
  c: { doc: docWith([Dold]), line: D, sec: [D] },
  d: { doc: docWith([C, Dold]), line: L('docs', 'external'), sec: [C, L('docs', 'external')] },
  e: { doc: docWith([C]), line: L('correction', 'spec-gap', { o: ['item-d'], c: 'high' }), sec: [L('correction', 'spec-gap', { o: ['item-d'], c: 'high' })] },
  f: { doc: '# Fix x\n\n## Specifications\n\ntext\n', line: L('backfill', 'unknown', { m: 'history without enough evidence' }), sec: [L('backfill', 'unknown', { m: 'history without enough evidence' })], atEnd: true },
  g: { doc: docWith([S], { comment: CMT }), line: D, sec: [CMT, S, D] },
  h: { doc: docWith([D, INV]), line: L('specs', 'external'), after: [D, L('specs', 'external')], keep: [INV] },
  i: { doc: docWith([D]), line: D, same: true },
  j: { doc: docWith([S]), line: `${D}\nextra`, throws: true },
  k: { doc: docWith([S, Dold, C]), line: L('docs', 'implementation', { o: ['item-x'] }), sec: [S, L('docs', 'implementation', { o: ['item-x'] }), C] },
};
for (const row of specRows('defect-origin-trace', 'AC-9')) {
  test(`AC-9.${row.ex}: ${row['doc before']} + ${row.entry}`, () => {
    const b = AC9[row.ex];
    assert.ok(b, `no builder for row ${row.ex}`);
    if (b.throws) {
      assert.throws(() => writeOrigin(b.doc, b.line), (err) => !/NotImplemented/.test(err.message));
      return;
    }
    const out = writeOrigin(b.doc, b.line);
    if (b.same) assert.equal(out, b.doc);
    assert.equal(outside(out), outside(b.doc));
    if (b.sec) assert.deepEqual(sectionLines(out), b.sec);
    if (b.after) {
      const sec = sectionLines(out);
      for (const l of b.keep) assert.ok(sec.includes(l));
      assert.ok(sec.indexOf(b.after[1]) > sec.indexOf(b.after[0]));
    }
    if (b.atEnd) assert.ok(out.trimEnd().endsWith(b.sec[0]));
    if (row.ex === 'a') assert.ok(out.indexOf('## Origin') < out.indexOf('## In short'));
    assert.equal(writeOrigin(out, b.line), out, 'same line again changes nothing');
  });
}

// ---------------------------------------------------------------- R-2
test('R-2: writeOrigin keeps the other sources and the text outside ## Origin (generated cases)', () => {
  let seed = 12345;
  const rnd = (n) => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff), seed % n);
  const SOURCES = ['specs', 'docs', 'backfill', 'correction'];
  const CLASSES = ['regression', 'implementation', 'spec-gap', 'external'];
  const mk = (f) => {
    const cl = CLASSES[rnd(4)];
    const o = cl === 'external' ? [] : [`item-${'abc'[rnd(3)]}`];
    return L(f, cl, { o, c: f === 'correction' ? 'high' : ['high', 'medium', 'low'][rnd(3)], m: `generated reason ${rnd(1000)}` });
  };
  for (let i = 0; i < 40; i++) {
    const present = SOURCES.filter(() => rnd(2));
    const lines = present.map(mk);
    if (rnd(3) === 0) lines.splice(rnd(lines.length + 1), 0, 'generated invalid line');
    const before = `# Fix ${i}\n\n## Specifications\n\ntext ${rnd(99)}\n\n`;
    const after = rnd(2) ? `\n## In short\n\nsummary ${rnd(99)}\n` : '';
    const doc = `${before}${lines.length || rnd(2) ? `## Origin\n${lines.join('\n')}\n` : ''}${after}`;
    const f = SOURCES[rnd(4)];
    const line = mk(f);
    const out = writeOrigin(doc, line);
    const others = (d) => parseOrigin(d).entries.filter((e) => e.source !== f);
    assert.deepEqual(others(out), others(doc), `case ${i}: other sources kept`);
    assert.equal(outside(out), outside(doc), `case ${i}: text outside kept`);
    assert.equal(parseOrigin(out).entries.filter((e) => e.source === f).length, 1);
  }
});

// ---------------------------------------------------------------- gate round 1 (folded)
test('defect-origin-trace AC-1: an evidence token outside the forms (sha, path:line, AC-n, root link) makes the line invalid', () => {
  const prose = L('docs', 'external', { e: 'the customer complained to support yesterday' });
  const r = parseOrigin(docWith([prose]));
  assert.equal(r.entries.length, 0);
  assert.equal(r.invalid[0].problem, 'out of format');
  for (const e of ['abc1234', 'ABC1234', '1234567890123', 'server/src/a.ts:12', 'server/src/a.ts:12-30', 'AC-3', '[okf](/knowledge/okf.md)', 'abc1234, AC-3, [okf](/knowledge/okf.md)']) {
    assert.equal(parseOrigin(docWith([L('docs', 'external', { e })])).entries.length, 1, e);
  }
  for (const e of ['abc1234 and more', 'abc12', 'AC-', 'http://x.y/z', '[okf](knowledge/okf.md)', 'abc1234, the log showed']) {
    assert.equal(parseOrigin(docWith([L('docs', 'external', { e })])).entries.length, 0, e);
  }
});

test('defect-origin-trace AC-3: an uppercase sha goes through the existence check like a lowercase one', () => {
  const asked = [];
  const ctx = ctxOf({ shaExists: (s) => { asked.push(s); return false; } });
  const probs = (e) => originProblems(docWith([V('external', { e })]), ctx);
  assert.notDeepEqual(probs('ABCDEF1'), []);
  assert.deepEqual(probs('ABCDEF1'), probs('abcdef1'));
  assert.ok(asked.includes('ABCDEF1'), 'shaExists was never asked about the uppercase sha');
});

test('defect-origin-trace AC-3: an index.md is not an item doc — slugHasDoc("index") is false, a dated doc counts', () => {
  const root = makeRepo({ 'docs/fixes/index.md': '# Fixes\n', 'docs/features/index.md': '# Features\n', 'docs/hotfixes/index.md': '# Hotfixes\n', 'docs/fixes/2026-11-02-item-x.md': '# x\n' });
  const c = originContext({ cwd: root });
  assert.equal(c.slugHasDoc('index'), false);
  assert.equal(c.slugHasDoc('item-x'), true);
  assert.equal(c.slugHasDoc('2026-11-02-item-x'), false);
});

for (const type of ['fix', 'hotfix']) {
  test(`defect-origin-trace AC-9: writeOrigin on a doc seeded from the ${type} template leaves no placeholder bullet`, () => {
    const tpl = readFileSync(new URL(`../../docs/templates/${type}.md`, import.meta.url), 'utf8');
    assert.ok(tpl.includes('_(filled by the origin-tracer)_'), 'the template carries the placeholder');
    const one = writeOrigin(tpl, D);
    assert.deepEqual(originProblems(one, ctxOf()), []);
    assert.ok(!one.includes('_(filled by the origin-tracer)_'), 'placeholder left after write');
    assert.equal(outside(one), outside(tpl));
    const two = writeOrigin(one, S);
    assert.deepEqual(parseOrigin(two).entries.map((e) => e.source), ['docs', 'specs']);
    assert.deepEqual(originProblems(two, ctxOf()), []);
  });
}

test('defect-origin-trace AC-9: a placeholder bullet is replaced in place, and dropped when the section already has entries', () => {
  const PH = '- _(filled by the origin-tracer)_';
  assert.deepEqual(sectionLines(writeOrigin(docWith([PH], { comment: CMT }), D)), [CMT, D]);
  assert.deepEqual(sectionLines(writeOrigin(docWith([S, PH]), D)), [S, D]);
  assert.deepEqual(sectionLines(writeOrigin(docWith([S, INV]), D)), [S, D, INV]);
});
