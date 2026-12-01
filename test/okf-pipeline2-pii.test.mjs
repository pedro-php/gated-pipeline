// Feature pipeline-escreve-okf — personal data: the synthetic phone and e-mail
// forms findPii accepts (AC-4, AC-5), CPF and CNPJ (AC-29), the exception
// list with `max` in okf-check (AC-27) and in `okf-migrate --anonymize`
// (AC-28), the CPF/CNPJ swap (AC-30), and the properties R-3 and R-6.
// Every table case is an approved row (spec-rows/pipeline-escreve-okf.json).
// Run: node --test .claude/hooks/okf-pipeline2-pii.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CASES,
  MIGRATE,
  SEED,
  SLUG,
  asTriples,
  cli,
  cnpjDigits,
  code,
  cpfDigits,
  docNumber,
  docWithLines,
  drop,
  fmtCnpj,
  fmtCpf,
  get,
  int,
  migrateOnce,
  mulberry32,
  okDoc,
  okfCheck,
  phoneOf,
  pick,
  piiList,
  put,
  readFm,
  report,
  sorted,
  specRows,
  spans,
  tmpBundle,
  tree,
  triples,
  word,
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

const findPiiOf = async () => {
  const m = await okfCheck();
  assert.equal(typeof m.findPii, 'function', 'okf-check.mjs exports findPii()');
  return m.findPii;
};

// ------------------------------------------------------------------- AC-4

const AC4 = specRows('pipeline-escreve-okf', 'AC-4');
const phoneOfRow = (row) => phoneOf(row.forma, code(row.DDD), code(row.assinante));

for (const row of AC4) {
  test(`AC-4.${row.ex}: findPii of the phone ${row.forma} DDD ${row.DDD} assinante ${row.assinante} → ${row['esperado']}`, async () => {
    const findPii = await findPiiOf();
    const text = `Ligue ${phoneOfRow(row)} hoje`;
    assert.deepEqual(findPii(text), piiList(row['esperado']));
  });
}

// ------------------------------------------------------------------- AC-5

const AC5 = specRows('pipeline-escreve-okf', 'AC-5');
const emailOfRow = (row) => `${code(row['parte local'])}@${code(row['domínio'])}`;

for (const row of AC5) {
  test(`AC-5.${row.ex}: findPii of ${row['parte local']}@${row['domínio']} → ${row['esperado']}`, async () => {
    const findPii = await findPiiOf();
    const text = `Escreva para ${emailOfRow(row)} hoje`;
    assert.deepEqual(findPii(text), piiList(row['esperado']));
  });
}

// ------------------------------------------------------------------- AC-29

const AC29 = specRows('pipeline-escreve-okf', 'AC-29');
const numberOfRow = (row) => docNumber(row.forma, code(row['dígitos-base (sem os verificadores)']), /certos/.test(row.verificadores));

for (const row of AC29) {
  test(`AC-29.${row.ex}: findPii of ${row.forma} ${row['dígitos-base (sem os verificadores)']} with verifiers ${row.verificadores} → ${row['esperado']}`, async () => {
    const findPii = await findPiiOf();
    const text = `Documento ${numberOfRow(row)} aqui`;
    assert.deepEqual(findPii(text), piiList(row['esperado']));
  });
}

// ------------------------------------------------------------------- AC-27

const AC27 = specRows('pipeline-escreve-okf', 'AC-27');
const ENTRY_COL = 'entrada de `knowledge/a.md` na lista';
const OCC_COL = 'ocorrências em `knowledge/a.md` (telefones montados como em AC-4 f)';
const PHONE_F = phoneOfRow(AC4.find((r) => r.ex === 'f'));
const EMAIL_H = emailOfRow(AC5.find((r) => r.ex === 'h'));
const CNPJ_F = numberOfRow(AC29.find((r) => r.ex === 'f'));

// The allow-list entry of knowledge/a.md a cell describes (`max: 2`, `sem max`, `max: "2"`).
function entryOf(cell) {
  const entry = { file: 'knowledge/a.md', motivo: 'o valor exato é a evidência do caso' };
  const m = /`max: ([^`]+)`/.exec(cell);
  if (m && !/sem `max`/.test(cell)) entry.max = JSON.parse(m[1]);
  return entry;
}

// knowledge/a.md with the occurrences a cell describes, line by line.
function occurrencesDoc(cell) {
  if (/^nenhuma/.test(cell.trim())) return docWithLines('knowledge/a.md', {});
  if (/telefone, 1 e-mail/.test(cell)) return docWithLines('knowledge/a.md', { 9: `Ligue ${PHONE_F} hoje`, 10: `Escreva para ${EMAIL_H} hoje`, 11: `Empresa ${CNPJ_F} aqui` });
  const lines = /linhas? ([\d, e]+)$/.exec(cell.trim())?.[1];
  assert.ok(lines, `cell names the lines: ${cell}`);
  const ns = [...lines.matchAll(/\d+/g)].map((x) => Number(x[0]));
  assert.equal(ns.length, Number(/^(\d+)/.exec(cell.trim())[1]), `cell counts its lines: ${cell}`);
  return docWithLines('knowledge/a.md', Object.fromEntries(ns.map((n) => [n, `Ligue ${PHONE_F} hoje`])));
}

for (const row of AC27) {
  test(`AC-27.${row.ex}: allow entry ${row[ENTRY_COL]} with ${row[OCC_COL]} → ${row['esperado: erros (file · rule · detail)']}`, () =>
    withBundle(async (root) => {
      await writeBundle2(root, { 'knowledge/a.md': occurrencesDoc(row[OCC_COL]) });
      put(root, '.okf-pii-allow.json', JSON.stringify([entryOf(row[ENTRY_COL])], null, 2));
      const { checkBundle } = await okfCheck();
      const res = checkBundle(root);
      assert.deepEqual(sorted(asTriples(res.errors)), sorted(triples(row['esperado: erros (file · rule · detail)'])));
    }));
}

// ------------------------------------------------------------------- AC-28

const AC28 = specRows('pipeline-escreve-okf', 'AC-28');

for (const row of AC28) {
  const cell = row['lista e doc `knowledge/a.md`'];
  test(`AC-28.${row.ex}: --anonymize with ${cell} → exit ${row['esperado: exit']}, ${row['esperado: disco e saída']}`, () =>
    withBundle(async (root) => {
      const n = Number(/e (\d+) telefones?/.exec(cell)?.[1] ?? 2);
      const lines = Object.fromEntries(Array.from({ length: n }, (_, i) => [9 + i, `Ligue ${PHONE_F} hoje`]));
      await writeBundle2(root, { 'knowledge/a.md': docWithLines('knowledge/a.md', lines) });
      put(root, '.okf-pii-allow.json', JSON.stringify([entryOf(cell)], null, 2));
      const want = row['esperado: disco e saída'];
      // An unmigrated file: a run that writes anything would touch it.
      if (/nada escrito/.test(want)) put(root, 'knowledge/c.md', '# C\n\nTexto.\n');
      const before = tree(root);
      const a = get(root, 'knowledge/a.md');
      const r = cli(MIGRATE, ['--root', root, '--anonymize']);
      assert.equal(r.status, Number(code(row['esperado: exit'])), `exit; stdout ${r.stdout.slice(0, 300)}; stderr ${r.stderr.slice(0, 300)}`);
      if (/stdout vazio/.test(want)) assert.equal(r.stdout, '');
      const cited = /stderr cita `([^`]+)`/.exec(want)?.[1];
      if (cited) assert.ok(r.stderr.includes(cited), `stderr cites ${cited}: ${r.stderr}`);
      if (/nada escrito/.test(want)) assert.deepEqual(tree(root), before, 'nothing written');
      if (/`knowledge\/a\.md` intocado/.test(want)) assert.equal(get(root, 'knowledge/a.md'), a, 'knowledge/a.md untouched');
      const skipped = /`anonymizeSkipped` contém `([^`]+)`/.exec(want)?.[1];
      if (skipped) assert.ok(report(r).anonymizeSkipped.includes(skipped), `anonymizeSkipped has ${skipped}: ${r.stdout}`);
    }));
}

// ------------------------------------------------------------------- AC-30

const AC30 = specRows('pipeline-escreve-okf', 'AC-30');
const AC30_COL = 'texto no arquivo antes (montado das partes de AC-29)';
const rowA30 = AC30.find((r) => r.ex === 'a');
const A_FORM = /^(CPF|CNPJ) (formatado|corrido)/.exec(rowA30[AC30_COL])[0];
const A_BASE = code(rowA30[AC30_COL]);

// The numbers a cell puts in the file, in order.
function numbersOf(cell) {
  const own = (s) => {
    const m = /(CPF|CNPJ) (formatado|corrido) de base `(\d+)`/.exec(s);
    return m ? docNumber(`${m[1]} ${m[2]}`, m[3]) : null;
  };
  if (/^o mesmo CPF corrido/.test(cell)) return [docNumber('CPF corrido', A_BASE)];
  if (/^o CPF da linha a formatado e depois corrido/.test(cell)) return [docNumber('CPF formatado', A_BASE), docNumber('CPF corrido', A_BASE)];
  if (/^o CPF da linha a e depois/.test(cell)) return [docNumber(A_FORM, A_BASE), own(cell)];
  const n = own(cell);
  assert.ok(n, `cell describes a number: ${cell}`);
  return [n];
}

for (const row of AC30) {
  test(`AC-30.${row.ex}: --anonymize over ${row[AC30_COL]} → ${row['esperado: depois']}`, () =>
    withBundle(async (root) => {
      const nums = numbersOf(row[AC30_COL]);
      const line = (xs) => `Doc ${xs.join(' e ')} fim.`;
      put(root, 'knowledge/a.md', okDoc('knowledge/a.md', { body: `# A\n\n${line(nums)}\n` }));
      await migrateOnce(root, { anonymize: true });
      const want = /^igual/.test(row['esperado: depois'].trim()) ? nums : spans(row['esperado: depois']);
      assert.equal(readFm(get(root, 'knowledge/a.md'))?.body, `# A\n\n${line(want)}\n`);
    }));
}

// ------------------------------------------------------------------- generators

const DDDS = [11, 12, 13, 14, 15, 16, 17, 18, 19, 21, 22, 24, 27, 28, 31, 32, 33, 34, 35, 37, 38, 41, 42, 43, 44, 45, 46, 47, 48, 49, 51, 53, 54, 55, 61, 62, 63, 64, 65, 66, 67, 68, 69, 71, 73, 74, 75, 77, 79, 81, 82, 83, 84, 85, 86, 87, 88, 89, 91, 92, 93, 94, 95, 96, 97, 98, 99];
const digits = (rng, n) => Array.from({ length: n }, () => String(int(rng, 0, 9))).join('');

// A phone the spec calls synthetic: the last 8 subscriber digits are one of
// the AC-4 endings (with or without the ninth digit), or the item-1 form.
function syntheticPhone(rng) {
  if (rng() < 0.2) return pick(rng, [`(11) 99999-${digits(rng, 4)}`, `+55 11 9999-${digits(rng, 4)}`, `5511999990${digits(rng, 3)}`]);
  const last8 = pick(rng, ['87654321', '12345678', '23456789', `0000000${int(rng, 0, 9)}`]);
  const sub = (rng() < 0.6 ? '9' : '') + last8;
  const ddd = String(pick(rng, DDDS));
  const head = sub.slice(0, -4);
  const tail = sub.slice(-4);
  const mid = pick(rng, ['-', ' ', '']);
  switch (int(rng, 1, 3)) {
    case 1:
      return `(${ddd})${pick(rng, [' ', ''])}${head}${mid}${tail}`;
    case 2:
      return `+55${pick(rng, [' ', '-'])}${ddd}${pick(rng, [' ', '-'])}${head}${mid}${tail}`;
    default:
      return `55${ddd}${sub}`;
  }
}

function exemptEmail(rng) {
  const label = pick(rng, ['exemplo', 'example', 'Exemplo', 'EXAMPLE']);
  return pick(rng, [
    `${word(rng)}@${label}.com.br`,
    `${word(rng)}@mail.${label}.org`,
    `${word(rng)}@${label}.${word(rng)}.com`,
    `${word(rng)}@${word(rng)}.test`,
    `${word(rng)}@${word(rng)}.example`,
    'pn@s.whatsapp.net',
  ]);
}

// A CPF or CNPJ the spec calls synthetic (AC-29).
function syntheticDoc(rng) {
  const d = String(pick(rng, [0, 1, 2, 3, 4, 6, 7, 8, 9]));
  const cpf9 = `999999${digits(rng, 3)}`;
  const cnpj12 = `99999999${digits(rng, 4)}`;
  return pick(rng, [
    fmtCpf(d.repeat(11)),
    d.repeat(11),
    fmtCnpj(d.repeat(14)),
    d.repeat(14),
    '123.456.789-09',
    '12.345.678/0001-95',
    fmtCpf(cpfDigits(cpf9)),
    cpfDigits(cpf9),
    fmtCnpj(cnpjDigits(cnpj12)),
    cnpjDigits(cnpj12),
  ]);
}

const prose = (rng) => Array.from({ length: int(rng, 1, 4) }, () => word(rng, 2, 7)).join(' ');

// anon(t): the body of knowledge/a.md after `okf-migrate --anonymize`.
async function anonymized(text) {
  const { base, root } = tmpBundle();
  try {
    const before = okDoc('knowledge/a.md', { body: `# A\n\n${text}\n` });
    put(root, 'knowledge/a.md', before);
    await migrateOnce(root, { anonymize: true });
    const after = get(root, 'knowledge/a.md');
    return { before, after, body: readFm(after)?.body.slice('# A\n\n'.length, -1) ?? null };
  } finally {
    drop(base);
  }
}

// ------------------------------------------------------------------- R-3

test('R-3: a text of synthetic phones, exempt e-mails and synthetic CPF/CNPJ has no findPii hit, and --anonymize leaves its file byte for byte (100 seeded texts)', async () => {
  const findPii = await findPiiOf();
  const rng = mulberry32(SEED);
  for (let c = 0; c < CASES; c++) {
    const parts = [`P ${prose(rng)}`];
    const n = int(rng, 1, 6);
    for (let i = 0; i < n; i++) {
      const k = pick(rng, ['phone', 'email', 'doc']);
      parts.push(k === 'phone' ? syntheticPhone(rng) : k === 'email' ? exemptEmail(rng) : syntheticDoc(rng));
      parts.push(rng() < 0.2 ? `${prose(rng)}\nP` : prose(rng));
    }
    const t = parts.join(' ');
    assert.deepEqual(findPii(t), [], `case ${c}: nothing found in\n${t}`);
    const { before, after } = await anonymized(t);
    assert.equal(after, before, `case ${c}: the file is untouched by --anonymize`);
  }
});

// ------------------------------------------------------------------- R-6

// A real CPF/CNPJ base: not all-equal, not one of the synthetic families.
function realBase(rng, cnpj) {
  for (;;) {
    const b = cnpj ? digits(rng, 12) : digits(rng, 9);
    if (/^(\d)\1+$/.test(b)) continue;
    if (cnpj ? b.startsWith('99999999') || b === '123456780001' : b.startsWith('999999') || b === '123456789') continue;
    return b;
  }
}

function genDocs(rng) {
  const segs = [{ kind: 'noise', text: `P ${prose(rng)} ` }];
  const n = int(rng, 1, 6);
  for (let i = 0; i < n; i++) {
    const k = pick(rng, ['cpf', 'cnpj', 'wrong', 'synthetic', 'digits']);
    const formatted = rng() < 0.5;
    if (k === 'cpf') {
      const d = cpfDigits(realBase(rng, false));
      segs.push({ kind: 'cpf', text: formatted ? fmtCpf(d) : d });
    } else if (k === 'cnpj') {
      const d = cnpjDigits(realBase(rng, true));
      segs.push({ kind: 'cnpj', text: formatted ? fmtCnpj(d) : d });
    } else if (k === 'wrong') {
      const cnpj = rng() < 0.5;
      const d = cnpj ? cnpjDigits(realBase(rng, true), false) : cpfDigits(realBase(rng, false), false);
      segs.push({ kind: 'noise', text: formatted ? (cnpj ? fmtCnpj(d) : fmtCpf(d)) : d });
    } else if (k === 'synthetic') segs.push({ kind: 'noise', text: syntheticDoc(rng) });
    else segs.push({ kind: 'noise', text: pick(rng, [`v${digits(rng, int(rng, 1, 4))}x`, `id${digits(rng, 11)}`, digits(rng, int(rng, 15, 18)), `17${digits(rng, 8)}`]) });
    segs.push({ kind: 'noise', text: rng() < 0.2 ? ` ${prose(rng)}\nP ` : ` ${prose(rng)} ` });
  }
  return segs;
}

test('R-6: anon(anon(t)) = anon(t), findPii(anon(t)) has no cpf nor cnpj, and only the digits of the CPF/CNPJ found change, in place (100 seeded texts)', async () => {
  const findPii = await findPiiOf();
  const rng = mulberry32(SEED);
  for (let c = 0; c < CASES; c++) {
    const segs = genDocs(rng);
    const t = segs.map((s) => s.text).join('');
    // Not vacuous: every real CPF/CNPJ of the text is found before the swap.
    const found = findPii(t);
    for (const kind of ['cpf', 'cnpj']) {
      assert.equal(found.filter((f) => f.kind === kind).length, segs.filter((s) => s.kind === kind).length, `case ${c}: each ${kind} is found in\n${t}`);
    }
    const once = (await anonymized(t)).body;
    assert.ok(once !== null, `case ${c}: the file keeps its frontmatter`);
    assert.deepEqual(
      findPii(once).filter((f) => f.kind === 'cpf' || f.kind === 'cnpj'),
      [],
      `case ${c}: no cpf/cnpj after the swap\n${once}`,
    );
    assert.equal((await anonymized(once)).body, once, `case ${c}: the swap is idempotent`);
    let p = 0;
    for (const seg of segs) {
      const got = once.slice(p, p + seg.text.length);
      if (seg.kind === 'noise') assert.equal(got, seg.text, `case ${c}: ${JSON.stringify(seg.text)} untouched`);
      else
        for (let i = 0; i < seg.text.length; i++) {
          if (/\d/.test(seg.text[i])) assert.match(got[i] ?? '', /\d/, `case ${c}: ${seg.text} → ${got}`);
          else assert.equal(got[i], seg.text[i], `case ${c}: ${seg.text} → ${got} keeps its punctuation`);
        }
      p += seg.text.length;
    }
    assert.equal(p, once.length, `case ${c}: nothing else in the text`);
  }
});
