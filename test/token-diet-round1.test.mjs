// Feature token-diet — defects of the first gate round, pinned before their fix.
//
// 1. AC-27: the judges' tail `Read` of the FACTS file named no `limit`; the
//    Read tool refuses a file over 256 KB read without one.
// 2. AC-24: `maskSecrets` masked ordinary code that names a token, a secret or
//    a password (`tokenEnc: plainToken,`), and its key regex was quadratic.
// 3. AC-16/AC-17: `lensWindowStats` read the round table from the doc's first
//    mention of `Rodadas do portão`, so a prose mention before the heading hid
//    every finding of the item.
// 4. AC-15/AC-17: the protocol recorded a docs-only G finding fixed in the
//    round as `G — corrigido na rodada`, a cell read as unconfirmed.
// 5. AC-17/AC-18/AC-19: the fold's inputs — the waived preflight, the tier of
//    the window, the active item, the risk axes of the diff now.
// 6. AC-4/AC-16: `bail` lands in docs without the docs slices; a ledger line
//    with an unknown lens (`__proto__`) counted as a run.
//
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/token-diet-round1.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as mechanic from './gate-mechanic.mjs';
import * as stats from './gate-stats.mjs';
import * as slices from './protocol-slices.mjs';
import {
  REPO,
  cleanup,
  fixtureEnv,
  fixtureRepo,
  frontmatter,
  ledgerFile,
  ok,
  openRoundChecked,
  readRepo,
  roundsDoc,
  scratch,
  state,
  walkItem,
  wfx,
  writeAbs,
} from './token-diet-kit.test.mjs';

after(cleanup);

const pad = (n) => String(n).padStart(2, '0');
const at = (i) => new Date(Date.UTC(2026, 1, 1, 0, 0, i)).toISOString();
const ledgerLine = (slug, lens, i, tier = 'reduced') => JSON.stringify({ slug, round: 1, lens, tier, at: at(i) });

// ------------------------------------------------- 1. the tail Read's limit

// The paragraph of an agent text that tells the judge to Read the FACTS file.
function readParagraph(file) {
  const { body } = frontmatter(readRepo(file));
  const para = body.split(/\n\s*\n/).find((p) => p.includes('facts-round-') && /\bRead\b/.test(p));
  assert.ok(para, `${file}: a paragraph says to Read the facts-round file`);
  return para;
}
// The tail instruction: from the word `tail` to the first page from `offset` 1.
function tailRead(text, where) {
  const i = text.search(/\btail\b/);
  const j = text.indexOf('`offset` 1', i);
  assert.ok(i !== -1 && j > i, `${where}: the tail is read before paging from \`offset\` 1`);
  return text.slice(i, j);
}

// pipeline-essencial AC-7 cut the paging rule down to one place: the judge
// agent (inventory: "todo Read do FACTS leva limit" — onde depois
// validator-judge.md); validator-depth.md and the validation-judges slice
// defer to it.
test('AC-27: .claude/agents/validator-judge.md — the tail Read and the no-count paging carry an explicit `limit` (a file over 256 KB read without one is refused)', () => {
  const file = '.claude/agents/validator-judge.md';
  const para = readParagraph(file);
  assert.match(tailRead(para, file), /`limit`\s+\d+/, 'the tail read names its limit');
  assert.doesNotMatch(para, /no `limit`/, 'no Read of the file goes without a limit');
  assert.match(para, /every `Read` carries a `limit`/i, 'the rule is stated for every Read of the file');
  const sentence = para.split('.').find((s) => /no\s+count/i.test(s));
  assert.ok(sentence, 'the text says what to do with no count in the prompt');
  assert.match(sentence, /every `Read` carries a `limit`/i, 'the no-count paging falls under the every-Read limit rule');
  assert.match(sentence.slice(0, sentence.search(/no\s+count/i)), /pages of `limit`\s+\d+/, 'the pages read with no count name their limit');
});

test('AC-27: .claude/agents/validator-depth.md — FACTS paging follows the judge\'s `limit` rule, and no Read goes without a limit', () => {
  const { body } = frontmatter(readRepo('.claude/agents/validator-depth.md'));
  const para = body.split(/\n\s*\n/).find((p) => /FACTS file/.test(p) && /`Read` paging/.test(p));
  assert.ok(para, 'a paragraph names the FACTS file and its `Read` paging');
  assert.match(para, /exactly the rules of `\.claude\/agents\/validator-judge\.md`/, 'the paging defers to the judge agent');
  assert.doesNotMatch(body, /no `limit`/, 'no Read of the file goes without a limit');
});

test('AC-27: the validation-judges slice — the judge pages the FACTS file by its line count, never without a `limit`', () => {
  const text = slices.sliceText(REPO, 'validation-judges');
  assert.match(text, /`FACTS file: <n> lines`/, 'the line count is copied into the prompt');
  assert.match(text, /the judge pages the file by it/);
  assert.doesNotMatch(text, /no `limit`/);
  assert.ok(Buffer.byteLength(text) <= slices.PROTOCOL_SLICE_MAX, 'the slice stays within PROTOCOL_SLICE_MAX');
});

// ------------------------------------------------- 2. maskSecrets: literals only

// Code that names a token, a secret or a password but holds no literal: the
// judges read it as written.
const CODE_LINES = [
  'tokenEnc: plainToken,',
  'maxTokens: 40960,',
  'const token = await this.meta.exchangeCode(code);',
  'secrets = []',
  'verify(token: string, secret: Buffer)',
  'const secretOk = timingSafeEqual(a, b);',
  '@IsString() password: string;',
  'const bearer = /^Bearer (.+)$/',
  '+export function verify(token: string, secret: Buffer): boolean {',
  '+  const accessToken = this.jwt.sign(payload, { secret: this.jwtSecret });',
  '+    tokenEnc: plainToken,',
  'process.env.API_TOKEN = fallback;',
  '  token: string',
  'GITHUB_TOKEN: ${{ secrets.GITHUB_TOKEN }}',
  'headers.authorization = `Bearer ${token}`;',
  'WWW-Authenticate: Bearer realm=api',
  'a Bearer token is sent on every call',
];

for (const line of CODE_LINES) {
  test(`AC-24: maskSecrets leaves code with no literal whole — ${JSON.stringify(line)}`, () => {
    assert.equal(mechanic.maskSecrets(line), line);
  });
}

// [input, expected output, a fragment that must never survive].
const LEAKS = [
  ['API_KEY=abc123', 'API_KEY=***', 'abc123'],
  ['// API_KEY=abc123', '// API_KEY=***', 'abc123'],
  ['+password=hunter2', '+password=***', 'hunter2'],
  ['+    password: hunter2', '+    password: ***', 'hunter2'],
  ['+    password: hunter2  # dev only', '+    password: ***  # dev only', 'hunter2'],
  ['      - POSTGRES_PASSWORD=pg-local-77', '      - POSTGRES_PASSWORD=***', 'pg-local-77'],
  ['DB_PASSWORD=s3cret node dist/main.js', 'DB_PASSWORD=*** node dist/main.js', 's3cret'],
  ['export JWT_SECRET=s3cr3t # dev', 'export JWT_SECRET=*** # dev', 's3cr3t'],
  ['ENV JWT_SECRET=dev-secret-1', 'ENV JWT_SECRET=***', 'dev-secret-1'],
  ["fetch('https://api.example.com/v1?api_key=abc123def&page=2');", "fetch('https://api.example.com/v1?api_key=***&page=2');", 'abc123def'],
  ["const auth = 'Authorization: Bearer abc123';", "const auth = 'Authorization: Bearer ***';", 'abc123'],
  ['Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.e30.c2ln', 'Authorization: Bearer ***', 'eyJhbGci'],
  ['const token = "abc123";', 'const token = "***";', 'abc123'],
  ["+    tokenEnc: 'enc-literal-1',", "+    tokenEnc: '***',", 'enc-literal-1'],
  ['redis://:s3cret@cache:6379/0', 'redis://***@cache:6379/0', 's3cret'],
];

for (const [input, want, gone] of LEAKS) {
  test(`AC-24: maskSecrets still masks the literal — ${JSON.stringify(input)} → ${JSON.stringify(want)}`, () => {
    const got = mechanic.maskSecrets(input);
    assert.equal(got, want);
    assert.ok(!got.includes(gone), `${gone} does not survive`);
  });
}

test('AC-24: the FACTS file diff keeps code lines as written and masks the literal next to them', () => {
  const code = CODE_LINES.filter((l) => l.startsWith('+'));
  const diff = ['diff --git a/server/src/auth/auth.service.ts b/server/src/auth/auth.service.ts', ...code, '+// API_KEY=abc123'].join('\n');
  const facts = { scope: 'specific', round: 1, tier: 'full', axes: ['perms'], files: ['server/src/auth/auth.service.ts'], commands: [], greps: { acCoverage: { covered: [], uncovered: [] }, repositories: [], swagger: [], asyncApi: [], pinned: [], docsLanguage: [], sourceText: [] }, db: { run: false, reason: 'no repository changed' }, weakened: 'clean', mutants: 'clean', specRows: 'clean', registry: 'clean', lenses: ['tenancy-perms'] };
  const text = mechanic.renderFactsFile(facts, { header: { slug: 'item-a', round: 1 }, diff, secrets: [] });
  for (const line of code) assert.ok(text.split('\n').includes(line), `kept: ${line}`);
  assert.ok(text.includes('+// API_KEY=***') && !text.includes('abc123'), 'the literal is masked');
});

test('AC-24: maskSecrets is linear — 60 000 characters of identifier text, or 60 000 bare assignments on one line, are masked in well under a second', () => {
  const inputs = ['ab-'.repeat(20000), 'token-'.repeat(20000), 'token= '.repeat(60000), 'a://'.repeat(20000), `https://${'x.y-'.repeat(20000)}`, 'Bearer '.repeat(20000)];
  for (const text of inputs) {
    const t = performance.now();
    mechanic.maskSecrets(text);
    const ms = performance.now() - t;
    assert.ok(ms < 1000, `${JSON.stringify(text.slice(0, 12))}… took ${ms.toFixed(0)} ms`);
  }
});

// ------------------------------------------- 3. the table under the heading

const P = '|';
const row = (cells) => `${P} ${cells.join(` ${P} `)} ${P}`;
// An item doc whose `Resultado` line may name the table before its heading.
function proseDoc(slug, { mention, rows, heading = '### Rodadas do portão' }) {
  return [
    `# Feature: ${slug}`,
    '',
    '## Validação',
    '',
    mention ? '- Resultado: PASS (rodada 2 de 3, rodada 1 FAIL, ver `Rodadas do portão`)' : '- Resultado: PASS',
    '',
    heading,
    '',
    row(['rodada', 'achado', 'lente', 'categoria', 'teste RED', 'resultado']),
    row(['---', '---', '---', '---', '---', '---']),
    ...rows.map((r) => row(['1', r.achado, r.lente, 'A', 'x.test.mjs', r.resultado])),
    '',
  ].join('\n');
}
// 20 reduced items, every one ran input-validation and contract; item-07
// holds the only finding — contract's alone, CONFIRMED.
function proseWindow(docOf) {
  const root = scratch('token-diet-r1-prose-');
  const ledger = scratch('token-diet-r1-ledger-');
  mkdirSync(join(root, 'docs', 'features'), { recursive: true });
  const lines = [];
  for (let i = 1; i <= 20; i++) {
    const slug = `item-${pad(i)}`;
    const rows = i === 7 ? [{ achado: '[major] a.ts:1 — contrato quebrado', lente: 'contract', resultado: 'CONFIRMED · corrigido' }] : [];
    writeFileSync(join(root, 'docs', 'features', `2026-01-${pad(i)}-${slug}.md`), docOf(slug, i === 7, rows));
    for (const lens of ['input-validation', 'contract']) lines.push(ledgerLine(slug, lens, i));
  }
  writeFileSync(join(ledger, 'lens-runs.jsonl'), `${lines.join('\n')}\n`);
  return stats.lensWindowStats(root, { tier: 'reduced', ledgerDir: ledger });
}
const foldedOf = (s) => stats.foldLenses({ type: 'feature', tier: 'reduced', axes: [], lenses: [...stats.FOLDABLE_LENSES], stats: s, preflight: 'ran' }).folded.map((f) => f.lens);

test('AC-16/AC-17: a prose mention of `Rodadas do portão` before the heading — the finding under the heading still counts and contract runs', () => {
  const s = proseWindow((slug, mention, rows) => proseDoc(slug, { mention, rows }));
  assert.deepEqual(s.lenses.contract, { runs: 20, found: 1, confirmed: 1, soloConfirmed: 1 });
  assert.deepEqual(foldedOf(s), ['input-validation'], 'contract confirmed a finding alone: it is not folded');
});

test('AC-16: with no `Rodadas do portão` heading, the table after the first mention is read', () => {
  const s = proseWindow((slug, _mention, rows) => proseDoc(slug, { mention: false, rows, heading: '**Rodadas do portão**' }));
  assert.deepEqual(s.lenses.contract, { runs: 20, found: 1, confirmed: 1, soloConfirmed: 1 });
});

// ----------------------------- 4. a confirmed finding fixed in the round

const FIXED_IN_ROUND = 'G — corrigido na rodada';
// The `resultado` forms the protocol prescribes for a confirmed finding fixed
// inside the round: backticked spans that name it and say CONFIRMED.
function recordForms(id) {
  return [...slices.sliceText(REPO, id).matchAll(/`([^`\n]*)`/g)].map((m) => m[1]).filter((s) => s.includes(FIXED_IN_ROUND) && /CONFIRMED/.test(s));
}

for (const id of ['validation-vote', 'validation-fix']) {
  test(`AC-15/AC-17: the ${id} slice records a confirmed finding fixed in the round with CONFIRMED in its resultado`, () => {
    const forms = recordForms(id);
    assert.ok(forms.length >= 1, `${id} names a record like \`CONFIRMED — ${FIXED_IN_ROUND}\``);
    for (const form of forms) assert.equal(stats.isConfirmedResult(form), true, `${form} reads as confirmed`);
    assert.ok(Buffer.byteLength(slices.sliceText(REPO, id)) <= slices.PROTOCOL_SLICE_MAX, 'the slice stays within PROTOCOL_SLICE_MAX');
  });
}

test('AC-17/R-4: a docs-only G raised by contract alone, recorded the way the protocol says, keeps contract running', () => {
  const forms = [...new Set([...recordForms('validation-vote'), ...recordForms('validation-fix')])];
  assert.ok(forms.length >= 1, 'the protocol names the record of a G fixed in the round');
  for (const form of forms) {
    const root = scratch('token-diet-r1-g-');
    const ledger = scratch('token-diet-r1-gl-');
    mkdirSync(join(root, 'docs', 'features'), { recursive: true });
    const lines = [];
    for (let i = 1; i <= 20; i++) {
      const slug = `item-${pad(i)}`;
      writeFileSync(
        join(root, 'docs', 'features', `2026-11-${pad(i)}-${slug}.md`),
        roundsDoc(slug, [{ achado: '[major] docs/knowledge/contracts/asyncapi.md — payload errado', lente: 'contract', resultado: form }])
      );
      for (const lens of ['input-validation', 'contract', 'preflight']) lines.push(ledgerLine(slug, lens, i));
    }
    writeFileSync(join(ledger, 'lens-runs.jsonl'), `${lines.join('\n')}\n`);
    const s = stats.lensWindowStats(root, { tier: 'reduced', ledgerDir: ledger });
    assert.equal(s.lenses.contract.soloConfirmed, 20, `${form}: every item's finding is contract's alone, confirmed`);
    assert.deepEqual(foldedOf(s), ['input-validation'], `${form}: contract is not folded`);
  }
});

// ------------------------------------------------- 5. the fold's inputs

// 20 reduced items; contract ran in the 12 most recent, input-validation in
// none; no finding. A clean window that folds contract (AC-18.a).
const WINDOW = Array.from({ length: 20 }, (_, i) => `item-${pad(i + 1)}`);
function windowRepo({ tier = 'reduced', size = 20 } = {}) {
  const slugs = WINDOW.slice(0, size);
  const files = {};
  slugs.forEach((slug, i) => {
    files[`docs/features/2026-01-${pad(i + 1)}-${slug}.md`] = roundsDoc(slug, []);
  });
  const root = fixtureRepo(files);
  const env = fixtureEnv(root);
  writeAbs(ledgerFile(root), `${slugs.map((s, i) => ledgerLine(s, i >= size - 12 ? 'contract' : 'depth', i, tier)).join('\n')}\n`);
  return { root, env };
}
const foldedAtRound1 = (root) => state(root)?.gate?.fold?.folded?.map((f) => f.lens);

test('AC-17.h/AC-18: an item that entered validation with --no-preflight folds nothing at round 1 (the same window folds contract with the preflight run)', () => {
  const control = windowRepo();
  walkItem(control.root, { stage: 'validation', env: control.env });
  ok(openRoundChecked(control.root, control.env), 'control round start');
  assert.deepEqual(foldedAtRound1(control.root), ['contract'], 'fixture: with the preflight run, the window folds contract');

  const { root, env } = windowRepo();
  walkItem(root, { stage: 'implementation', env });
  const pre = wfx(root, ['round', 'premutate'], env);
  assert.ok(pre.status === 0 || pre.status === 1, `fixture: round premutate: ${pre.stderr}`);
  const args = ['stage', 'validation', '--no-preflight', 'fixture: no preflight judge'];
  if (pre.status === 1) args.push('--survivors', 'fixture: survivors accepted');
  ok(wfx(root, args, env), 'stage validation --no-preflight');
  const r = ok(openRoundChecked(root, env), 'round start');
  assert.deepEqual(state(root).gate.fold.folded, [], 'a waived preflight never folds');
  assert.deepEqual(r.json?.fold?.folded, [], 'the round start reply says so');
});

test('AC-16.d/AC-18: a window of 20 items whose last ledger line is `full` — contract ran 12 times — folds nothing at round 1', () => {
  const { root, env } = windowRepo({ tier: 'full' });
  walkItem(root, { stage: 'validation', env });
  ok(openRoundChecked(root, env), 'round start');
  assert.deepEqual(state(root).gate.fold.folded, [], 'only reduced items make the window');
});

test('AC-16.f/AC-18: the active item\'s own ledger lines never fill the window — 19 reduced items plus the item folds nothing', () => {
  const { root, env } = windowRepo({ size: 19 });
  walkItem(root, { stage: 'validation', env });
  // The item itself ran contract on the reduced tier: its last ledger line.
  appendFileSync(ledgerFile(root), `${ledgerLine('x', 'contract', 500)}\n`);
  ok(openRoundChecked(root, env), 'round start');
  assert.deepEqual(state(root).gate.fold.folded, [], 'the window has 19 items: nothing folds');
});

test('AC-19.e: applyFold — a fold recorded on a clean diff is ignored once the diff has a risk axis (perms)', () => {
  const routed = ['tenancy-perms', 'input-validation', 'contract', 'depth', 'spec-blind'];
  const out = mechanic.applyFold(routed, { round: 1, folded: [{ lens: 'contract', runs: 12, soloConfirmed: 0 }] }, ['perms']);
  assert.deepEqual(out.lenses, routed, 'contract runs again');
  assert.deepEqual(out.foldedLenses, [], 'no lens is listed as folded');
  const facts = { scope: 'specific', round: 1, tier: 'full', axes: ['perms'], files: ['server/src/a/a.service.ts'], commands: [], greps: { acCoverage: { covered: [], uncovered: [] }, repositories: [], swagger: [], asyncApi: [], pinned: [], docsLanguage: [], sourceText: [] }, db: { run: false, reason: 'no repository changed' }, weakened: 'clean', mutants: 'clean', specRows: 'clean', registry: 'clean', lenses: out.lenses, foldedLenses: out.foldedLenses };
  const lines = mechanic.renderFacts(facts).split('\n');
  assert.ok(!lines.some((l) => l.startsWith('Folded:')), 'no Folded: line');
  assert.ok(lines.some((l) => l.startsWith('Lenses:') && l.includes('contract')), 'contract is in Lenses:');
});

// ------------------------------------- 6. bail's protocol, the ledger's lenses

test('AC-4: `wf.mjs bail` lands in docs and its reply carries the docs slices', () => {
  const root = fixtureRepo();
  const env = fixtureEnv(root);
  walkItem(root, { stage: 'implementation', env });
  const r = ok(wfx(root, ['bail', 'fixture: sem saída'], env), 'bail');
  assert.equal(state(root).stage, 'docs');
  const want = slices.stageProtocol(REPO, 'feature', 'docs');
  assert.ok(r.json?.protocol, `the bail reply carries protocol: ${r.stdout.slice(0, 300)}`);
  assert.deepEqual(r.json.protocol.slices, want.slices);
  assert.equal(r.json.protocol.markdown, want.markdown);
});

test('AC-16: a ledger line whose lens the ledger never writes (`__proto__`, `judge-x`) is a ledger error — never a run, never on a prototype', () => {
  const root = scratch('token-diet-r1-proto-');
  const ledger = scratch('token-diet-r1-protol-');
  mkdirSync(join(root, 'docs', 'features'), { recursive: true });
  writeFileSync(join(root, 'docs', 'features', '2026-01-01-item-a.md'), roundsDoc('item-a', []));
  writeFileSync(
    join(ledger, 'lens-runs.jsonl'),
    [ledgerLine('item-a', 'input-validation', 1), ledgerLine('item-a', '__proto__', 2), ledgerLine('item-a', 'judge-x', 3)].join('\n') + '\n'
  );
  let s;
  try {
    s = stats.lensWindowStats(root, { tier: 'reduced', ledgerDir: ledger });
    assert.equal(({}).runs, undefined, 'Object.prototype gained no counter');
  } finally {
    delete Object.prototype.runs;
    delete Object.prototype.found;
  }
  assert.equal(s.ledgerErrors, 2, 'both foreign lines are errors');
  assert.deepEqual(Object.keys(s.lenses), ['input-validation']);
  assert.ok(!Object.hasOwn(s.lenses, '__proto__') && !Object.hasOwn(s.lenses, 'judge-x'));
  assert.equal(s.lenses['input-validation'].runs, 1);
});

// ------------------------------- 7. maskSecrets: the second round's findings
//
// Round 2 found the literal-only masker of section 2 letting literals through
// (a value that runs into a quote, a `;`, an `&` or a brace; a CLI flag; an
// `.npmrc` line; a key inside a string; a JSON number), masking code whose
// string literal ends in `token=`, and branches no row pinned.

// [input, expected output, fragments that must never survive].
const LEAKS_R2 = [
  ['      - "POSTGRES_PASSWORD=pg-local-77"', '      - "POSTGRES_PASSWORD=***"', ['pg-local-77']],
  ["  env: ['JWT_SECRET=abc123']", "  env: ['JWT_SECRET=***']", ['abc123']],
  ['API_KEY=abc123;', 'API_KEY=***;', ['abc123']],
  ['API_KEY=abc123,', 'API_KEY=***,', ['abc123']],
  ['API_KEY=abc123)', 'API_KEY=***', ['abc123']],
  ['curl -d "token=abc123" https://x', 'curl -d "token=***" https://x', ['abc123']],
  ['+      POSTGRES_PASSWORD: Xk9&mQ2!', '+      POSTGRES_PASSWORD: ***', ['Xk9', 'mQ2']],
  ['+  password: s3cr{et}', '+  password: ***', ['s3cr', '{et}']],
  ['+//registry.npmjs.org/:_authToken=npm_AbC123xyz', '+//registry.npmjs.org/:_authToken=***', ['npm_AbC123xyz']],
  ['+  run: mysql -uroot --password=root123 -e "select 1"', '+  run: mysql -uroot --password=*** -e "select 1"', ['root123']],
  ['mysql --user=root --password=hunter2 app < dump.sql', 'mysql --user=root --password=*** app < dump.sql', ['hunter2']],
  ['curl -H "x-api-key: sk_live_51Hx9" https://api.x.com', 'curl -H "x-api-key: ***" https://api.x.com', ['sk_live_51Hx9']],
  ['psql "host=db user=app password=hunter2 dbname=x"', 'psql "host=db user=app password=*** dbname=x"', ['hunter2']],
  ['+  "apiKey": 98765432101,', '+  "apiKey": ***,', ['98765432101']],
  // Branches no row pinned: a key-line lead (`export`, a YAML list item, a
  // dotted key), a URL parameter after `&`, a long Bearer token with no digit.
  ['+export token=abc123', '+export token=***', ['abc123']],
  ['+  - password: hunter2', '+  - password: ***', ['hunter2']],
  ['+db.password=hunter2', '+db.password=***', ['hunter2']],
  ['fetch("https://x/v1?page=2&token=abc123");', 'fetch("https://x/v1?page=2&token=***");', ['abc123']],
  ['fetch("https://x/v1?page=2&token=abc123&x=1");', 'fetch("https://x/v1?page=2&token=***&x=1");', ['abc123']],
  ['GET /v1?page=2&token=abc123 HTTP/1.1', 'GET /v1?page=2&token=*** HTTP/1.1', ['abc123']],
  ['Authorization: Bearer abcdefghijkl', 'Authorization: Bearer ***', ['abcdefghijkl']],
  // The operator took the key's closing quote: the next quote opens a value.
  ['password": "hunter2"', 'password": "***"', ['hunter2']],
  // A key line however deep its indentation; a commented-out key line.
  [`${' '.repeat(300)}password: hunter2`, `${' '.repeat(300)}password: ***`, ['hunter2']],
  ['+# password: hunter2', '+# password: ***', ['hunter2']],
  // Two strings open at the key: the value ends at the inner one's quote.
  ['+// `"token=abc123"` is sent', '+// `"token=***"` is sent', ['abc123']],
  // Only the mask itself is skipped: a literal that starts with `*` is not.
  ['+DB_PASSWORD=*Xk9mQ2', '+DB_PASSWORD=***', ['Xk9mQ2']],
];

for (const [input, want, gone] of LEAKS_R2) {
  test(`AC-24: maskSecrets masks the literal (round 2) — ${JSON.stringify(input)} → ${JSON.stringify(want)}`, () => {
    const got = mechanic.maskSecrets(input);
    assert.equal(got, want);
    for (const g of gone) assert.ok(!got.includes(g), `${g} does not survive`);
  });
}

// Code the round-2 masker must leave whole: a string literal that ENDS in
// `token=` (its closing quote is no value), a quoted key holding a variable, an
// interpolation, an assignment inside an `if`.
const CODE_LINES_R2 = [
  "+        tokenHash: sha256Hex(link.split('token=')[1]),",
  "+      c.startsWith('usuario_access_token='),",
  '+const url = "https://graph.facebook.com/me?access_token=" + accessToken;',
  "const s = 'a=1&token=' + t;",
  "const msg = 'token: ' + token;",
  '  "API_KEY": apiKeyFromVault',
  'API_KEY=$API_KEY',
  '+  if (ok) token = refreshed',
  '+    secret: this.jwtSecret,',
  '+  token: string | null;',
  'const re = /token=([^&]+)/;',
  // A generic, an index, a closing parenthesis: code, even ending a key line.
  '+  token: Promise<string>',
  '+  token: tokens[0]',
  // Comments that quote code in Markdown spans: a quote inside a span still
  // counts, and `Buffer)` is code.
  '+// (`verify(token: string, secret: Buffer)`, `tokenEnc: plainToken,`,',
  "+// (`split('token=')`, `\"…?access_token=\" + t`): an operator with no quote of",
  // An env-style constant whose value does not end a key line: code.
  '+const ARROW_SECRET = new RegExp(source, "gi");',
  'const COL_TOKENS = 10',
  // `key = value` at the end of a test title is prose, not a header.
  "  it('AC-59: the judge asks for maxTokens = 16', async () => {",
  // A `//` comment is prose: a word after `Token:` is no literal.
  '+    // Token: encoded.',
  // A key line that opens a call or an object, or goes on in words.
  '+    token: this.jwt.sign(',
  '+  token: {',
  '- token: o valor que a Meta devolve no login',
  // An escaped quote opens no string: the last quote still closes one.
  "const s = 'it\\'s token=' + t;",
];

for (const line of CODE_LINES_R2) {
  test(`AC-24: maskSecrets leaves code with no literal whole (round 2) — ${JSON.stringify(line)}`, () => {
    assert.equal(mechanic.maskSecrets(line), line);
  });
}

test('AC-24: maskSecrets is idempotent — masking the masked text changes nothing', () => {
  const inputs = [...CODE_LINES, ...LEAKS.map(([i]) => i), ...CODE_LINES_R2, ...LEAKS_R2.map(([i]) => i)];
  for (const input of inputs) {
    const once = mechanic.maskSecrets(input);
    assert.equal(mechanic.maskSecrets(once), once, `twice: ${JSON.stringify(input)}`);
  }
});

// The diff names each file: outside source code (YAML, shell, `.npmrc`,
// Markdown…) every bare value after a secret key is a literal; in a `.ts`
// file the code rule above keeps code whole.
test('AC-24: the FACTS diff masks every bare value after a secret key outside source code, and keeps code whole in a .ts file', () => {
  const diff = [
    'diff --git a/docker-compose.yml b/docker-compose.yml',
    '--- a/docker-compose.yml',
    '+++ b/docker-compose.yml',
    '@@ -1,0 +1,3 @@',
    '+      POSTGRES_PASSWORD: hunter two  # dev only',
    '+  token: refresh-me,',
    '+    password: hunter3;',
    'diff --git a/scripts/seed.sh b/scripts/seed.sh',
    'new file (untracked)',
    '--- /dev/null',
    '+++ b/scripts/seed.sh',
    '@@ -0,0 +1,1 @@',
    '+run_migrations token=abc123',
    'diff --git a/server/src/auth/auth.service.ts b/server/src/auth/auth.service.ts',
    '--- a/server/src/auth/auth.service.ts',
    '+++ b/server/src/auth/auth.service.ts',
    '@@ -1,0 +1,3 @@',
    '+  token: refreshToken,',
    '+    tokenEnc: plainToken,',
    '+// API_KEY=abc999',
  ].join('\n');
  const got = mechanic.maskSecrets(diff).split('\n');
  assert.equal(got[4], '+      POSTGRES_PASSWORD: ***  # dev only', 'YAML: the value up to its comment');
  assert.equal(got[5], '+  token: ***,', 'YAML: a bare value before a comma');
  assert.equal(got[6], '+    password: ***;', 'YAML: a bare value before a semicolon');
  assert.equal(got[12], '+run_migrations token=***', 'shell: a bare value after `=`');
  assert.equal(got[17], '+  token: refreshToken,', '.ts: code stays whole');
  assert.equal(got[18], '+    tokenEnc: plainToken,', '.ts: code stays whole');
  assert.equal(got[19], '+// API_KEY=***', '.ts: the literal is masked');
  for (const leaked of ['hunter', 'two', 'refresh-me', 'abc123', 'abc999']) assert.ok(!got.join('\n').includes(leaked), `no ${leaked}`);
});

// Prose and markup follow the code rule (a sentence `tokens: fatias` is no
// assignment); so does a `#` comment line of a configuration file — where a
// commented-out key line or `KEY=value` is still a literal.
test('AC-24: the FACTS diff keeps prose whole — Markdown, HTML, a `#` comment of a YAML file — and still masks the literals in them', () => {
  const block = (path, lines) => [`diff --git a/${path} b/${path}`, `--- a/${path}`, `+++ b/${path}`, '@@ -1,0 +1,2 @@', ...lines];
  const kept = {
    md: '+a dieta de tokens: fatias, saída enxuta e o arquivo de FACTS',
    html: '+  const MIME_TOKEN = /^[\\w.+-]+$/;',
    yml: '+# A composite action has no access to the repository secrets: the caller passes them',
  };
  const diff = [
    ...block('docs/knowledge/pipeline.md', [kept.md, '+JWT_SECRET=abc444']),
    ...block('templates/frontend/app.html', [kept.html, '+  <script>const API_KEY = "abc555";</script>']),
    ...block('.github/actions/login/action.yml', [kept.yml, '+# JWT_SECRET=abc666', '+#   password: abc777']),
  ].join('\n');
  const got = mechanic.maskSecrets(diff).split('\n');
  for (const [ext, line] of Object.entries(kept)) assert.ok(got.includes(line), `${ext}: kept whole — ${line}`);
  assert.ok(got.includes('+JWT_SECRET=***'), 'md: a KEY=value line is masked');
  assert.ok(got.includes('+# JWT_SECRET=***'), 'yml comment: KEY=value is masked');
  assert.ok(got.includes('+#   password: ***'), 'yml comment: a commented-out key line is masked');
  for (const leaked of ['abc444', 'abc555', 'abc666', 'abc777']) assert.ok(!got.join('\n').includes(leaked), `no ${leaked}`);
});

test('AC-24: maskSecrets stays linear on 1 MB adversarial inputs — each well under a second', () => {
  const MB = 1 << 20;
  const fill = (unit) => unit.repeat(Math.ceil(MB / unit.length));
  const inputs = [
    fill('token:'),
    fill('"token:'),
    fill('token="'),
    fill("token='"),
    fill('API_KEY='),
    fill('&token='),
    fill('--token='),
    fill('"x-api-key: '),
    fill('"token: a'),
    fill('POSTGRES_PASSWORD: a&'),
    fill('+  password: s3cr{et} '),
    `token: ${'x'.repeat(MB)}`,
    `${'token:'.repeat(1000)}${' '.repeat(MB)}#`,
    `token="${'\\"'.repeat(MB / 2)}`,
    `token=${"'".repeat(MB)}`,
    `diff --git a/x.yml b/x.yml\n${fill('+password: a b c\n')}`,
    `diff --git a/x.yml b/x.yml\n${fill('token:')}`,
    `diff --git a/x.yml b/x.yml\n+password: ${'a '.repeat(MB / 2)}`,
    fill('diff --git a/x.yml b/x.yml\n+token=a\n'),
    // A long key-line lead, then thousands of keys: only the first is tried
    // as a key line.
    `${'a.'.repeat(1 << 17)}token=x${' token=y'.repeat(4000)}`,
  ];
  for (const text of inputs) {
    const t = performance.now();
    mechanic.maskSecrets(text);
    const ms = performance.now() - t;
    assert.ok(ms < 1000, `${JSON.stringify(text.slice(0, 24))}… took ${ms.toFixed(0)} ms`);
  }
});
