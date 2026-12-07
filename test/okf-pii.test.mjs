// Feature docs-open-knowledge-format — phones and e-mails: `findPii` of
// `.claude/hooks/okf-check.mjs` (AC-31) and the swap `okf-migrate --anonymize`
// applies to a converted file (AC-32), plus the two properties of the swap
// (R-11, R-12) over seeded generated texts.
// Run: node --test .claude/hooks/okf-pii.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CASES,
  SEED,
  block,
  drop,
  get,
  int,
  migrate,
  mulberry32,
  okfCheck,
  pick,
  put,
  readFm,
  specRows,
  spans,
  tmpBundle,
  word,
} from './okf-kit.test.mjs';

const FULL = ['type: Guide', 'title: "A"', 'description: "A"', 'timestamp: 2026-01-01T00:00:00Z'];
const FILE = 'knowledge/a.md';

// ------------------------------------------------------------------- AC-31

for (const row of specRows('docs-open-knowledge-format', 'AC-31')) {
  test(`AC-31.${row.ex}: findPii(${row.text}) → ${row['expected']}`, async () => {
    const { findPii } = await okfCheck();
    const text = (/line 1 empty/.test(row.text) ? '\n' : '') + spans(row.text).join(' and ');
    const want = [...row['expected'].matchAll(/line: (\d+), kind: "(\w+)"/g)].map((m) => ({ line: Number(m[1]), kind: m[2] }));
    assert.deepEqual(findPii(text), want);
  });
}

// ------------------------------------------------------------------- AC-32

// `knowledge/a.md`, already migrated, holding `body` (and `fields` as its
// frontmatter); returns the file after `--anonymize`.
async function anonymizeFile(body, fields = FULL) {
  const { base, root } = tmpBundle();
  try {
    const before = block(fields) + body;
    put(root, FILE, before);
    await migrate(root, { anonymize: true });
    return { before, after: get(root, FILE) };
  } finally {
    drop(base);
  }
}

for (const row of specRows('docs-open-knowledge-format', 'AC-32')) {
  test(`AC-32.${row.ex}: ${row['text in the file before']} → ${row['expected: after']}`, async () => {
    const cell = row['text in the file before'];
    const want = row['expected: after'];
    const s = spans(cell);
    const same = /^unchanged/.test(want);
    const w = same ? s : spans(want);
    if (/no phone nor e-mail/.test(cell)) {
      const { before, after } = await anonymizeFile('# A\n\nText without personal data.\n');
      assert.equal(after, before, 'byte for byte');
      return;
    }
    if (/in the frontmatter/.test(cell)) {
      const fields = FULL.map((l) => (l.startsWith('description:') ? s[0] : l));
      const { after } = await anonymizeFile('# A\n\nText.\n', fields);
      assert.ok(readFm(after)?.block.includes(w[0]), `frontmatter has ${w[0]}:\n${after}`);
      return;
    }
    const wrap = (parts) => (/fenced block/.test(cell) ? `\`\`\`\n${parts[0]}\n\`\`\`\n` : `Text ${parts.join(' and ')} end.\n`);
    const { after } = await anonymizeFile(`# A\n\n${wrap(s)}`);
    assert.equal(readFm(after)?.body, `# A\n\n${wrap(w)}`);
  });
}

// ------------------------------------------------------------------- generator

const digits = (rng, n) => Array.from({ length: n }, () => String(int(rng, 0, 9))).join('');

// A real (non-synthetic) phone in one of the three forms of AC-31.
function realPhone(rng) {
  const ddd = `${int(rng, 1, 9)}${int(rng, 1, 9)}`;
  const nine = rng() < 0.6;
  let sub = (nine ? '9' : '') + digits(rng, 8);
  if (ddd === '11' && sub.startsWith(nine ? '99999' : '9999')) sub = `${nine ? '98' : '8'}${sub.slice(2)}`;
  const head = sub.slice(0, -4);
  const tail = sub.slice(-4);
  const mid = pick(rng, ['-', ' ', '']);
  switch (int(rng, 1, 3)) {
    case 1:
      return `(${ddd})${pick(rng, [' ', ''])}${head}${mid}${tail}`;
    case 2:
      return `${pick(rng, ['+55', '55'])}${pick(rng, [' ', '-'])}${pick(rng, [ddd, `(${ddd})`])}${pick(rng, [' ', '-'])}${head}${mid}${tail}`;
    default:
      return `${pick(rng, ['+', ''])}55${ddd}${sub}`;
  }
}

const syntheticPhone = (rng) =>
  pick(rng, [`(11) 99999-${digits(rng, 4)}`, `5511999990${digits(rng, 3)}`, `+55 11 9999-${digits(rng, 4)}`]);

const realEmail = (rng) => pick(rng, [`${word(rng)}@${word(rng)}-fictional.co.uk`, `${word(rng)}.${word(rng)}@${word(rng)}.com`]);
// `exemplo.com` is one of the engine's reserved example domains.
const technicalEmail = (rng) =>
  pick(rng, ['pn@c.us', 'group@g.us', 'x@c.us', 'someone@example.com', 'user@1000.service', `${word(rng)}@exemplo.com`]);

// Digit noise that is not a phone: short runs glued to letters, or long runs.
function digitNoise(rng) {
  switch (int(rng, 1, 3)) {
    case 1:
      return `v${digits(rng, int(rng, 1, 4))}x`;
    case 2:
      return `${int(rng, 1, 4)}${digits(rng, 12)}`;
    default:
      return digits(rng, int(rng, 14, 18));
  }
}

const words = (rng) => Array.from({ length: int(rng, 1, 4) }, () => word(rng, 2, 6)).join(pick(rng, [' ', ', ', '. ']));

// A text as segments: { kind: 'noise' | 'phone' | 'email', text }. Phones and
// e-mails are always bounded by a space.
function genPii(rng) {
  const segs = [{ kind: 'noise', text: `P ${words(rng)} ` }];
  const n = int(rng, 1, 7);
  for (let i = 0; i < n; i++) {
    const k = pick(rng, ['phone', 'phone', 'email', 'tech', 'synthetic', 'digits', 'chat-id']);
    if (k === 'phone') segs.push({ kind: 'phone', text: realPhone(rng) });
    else if (k === 'email') segs.push({ kind: 'email', text: realEmail(rng) });
    else if (k === 'chat-id') {
      segs.push({ kind: 'phone', text: `${pick(rng, ['+', ''])}55${int(rng, 1, 9)}${int(rng, 1, 9)}9${digits(rng, 8)}` });
      segs.push({ kind: 'noise', text: '@c.us' });
    } else if (k === 'tech') segs.push({ kind: 'noise', text: technicalEmail(rng) });
    else if (k === 'synthetic') segs.push({ kind: 'noise', text: syntheticPhone(rng) });
    else segs.push({ kind: 'noise', text: digitNoise(rng) });
    segs.push({ kind: 'noise', text: rng() < 0.2 ? ` ${words(rng)}\nP ` : ` ${words(rng)} ` });
  }
  return segs;
}

// anon(t): the body of a migrated file after `--anonymize`.
async function anon(t) {
  const { after } = await anonymizeFile(`${t}\n`);
  const fm = readFm(after);
  assert.ok(fm, 'the file keeps its frontmatter');
  return fm.body.slice(0, -1);
}

// ------------------------------------------------------------------- R-11

test('R-11: anon(anon(t)) = anon(t) and findPii(anon(t)) = [] over 200 seeded texts', async () => {
  const { findPii } = await okfCheck();
  const rng = mulberry32(SEED);
  for (let c = 0; c < CASES; c++) {
    const t = genPii(rng)
      .map((s) => s.text)
      .join('');
    const once = await anon(t);
    assert.deepEqual(findPii(once), [], `case ${c}: nothing found after the swap\n${once}`);
    assert.equal(await anon(once), once, `case ${c}: the swap is idempotent`);
  }
});

// ------------------------------------------------------------------- R-12

test('R-12: only phone digits and e-mail addresses change, each phone keeps its length (200 seeded texts)', async () => {
  const rng = mulberry32(SEED);
  for (let c = 0; c < CASES; c++) {
    const segs = genPii(rng);
    const t = segs.map((s) => s.text).join('');
    const out = await anon(t);
    let p = 0;
    for (const seg of segs) {
      if (seg.kind === 'phone') {
        const got = out.slice(p, p + seg.text.length);
        assert.equal(got.length, seg.text.length, `case ${c}: phone ${seg.text} keeps its length`);
        for (let i = 0; i < seg.text.length; i++) {
          if (/\d/.test(seg.text[i])) assert.match(got[i], /\d/, `case ${c}: ${seg.text} → ${got}`);
          else assert.equal(got[i], seg.text[i], `case ${c}: ${seg.text} → ${got} keeps its separators`);
        }
        p += seg.text.length;
      } else if (seg.kind === 'email') {
        const swapped = 'contato@exemplo.com';
        assert.equal(out.slice(p, p + swapped.length), swapped, `case ${c}: ${seg.text} swapped`);
        p += swapped.length;
      } else {
        assert.equal(out.slice(p, p + seg.text.length), seg.text, `case ${c}: noise ${JSON.stringify(seg.text)} untouched`);
        p += seg.text.length;
      }
    }
    assert.equal(p, out.length, `case ${c}: nothing else in the text`);
  }
});
