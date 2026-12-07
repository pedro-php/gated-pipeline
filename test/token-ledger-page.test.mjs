// Item token-ledger — AC-8 (token cost on the summary page: summary-page.mjs --out, collectFacts, renderPage).
// Run: node --test .claude/hooks/token-ledger-page.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, copyFileSync, writeFileSync, readFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { HOOK_MODULES } from './test-kit.mjs';
import { parseSection, renderSection } from './token-ledger.mjs';
import { collectFacts } from './summary-facts.mjs';
import { renderPage } from './summary-page.mjs';
import { decide } from './summary-facts.mjs';
import { callLine, iso, put, strip, NOW_PREFIX } from './token-ledger-kit.mjs';
import { buildLedger } from './token-ledger.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');

const HOOKS = dirname(fileURLToPath(import.meta.url));
const REPO = join(HOOKS, '..', '..');
const NOW = '2026-11-11T12:00:00.000Z';
const OTHER = 'docs/features/2026-11-11-other.md';

function sh(cwd, cmd, args) {
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')}: ${r.stderr}`);
  return r.stdout;
}

const DOC = `# Feature: item x

## Specifications
- [x] **AC-1** — first
- [ ] **AC-2** — no test

## Validation
- Scope: specific · **Gate tier: reduced** — UI only
- Result: PASS

## In short
The reviewer now sees the total before submitting.

## What changed
- The reviewer sees the total

## Outcome and next steps
- **Deferred work**: tooltip
`;

// A temp repo with the hooks copied in (like summary-page.test.mjs), an active item, a fake gate-stats dir
// and a fake transcripts root (absent when `txExists` is false).
function makeRepo({ section = null, txExists = true } = {}) {
  const base = mkdtempSync(join(tmpdir(), 'ledger-page-'));
  const root = join(base, 'repo');
  const tx = join(base, 'tx');
  const stats = join(base, 'stats');
  const home = join(base, 'home');
  for (const d of [root, stats, home]) mkdirSync(d, { recursive: true });
  if (txExists) mkdirSync(tx, { recursive: true });
  mkdirSync(join(root, '.claude', 'hooks'), { recursive: true });
  for (const f of HOOK_MODULES) copyFileSync(join(HOOKS, f), join(root, '.claude', 'hooks', f));
  mkdirSync(join(root, 'docs', 'templates'), { recursive: true });
  copyFileSync(join(REPO, 'docs', 'templates', 'artifact-page.html'), join(root, 'docs', 'templates', 'artifact-page.html'));
  sh(root, 'git', ['init', '-q', '-b', 'development']);
  sh(root, 'git', ['config', 'user.email', 't@t']);
  sh(root, 'git', ['config', 'user.name', 't']);
  writeFileSync(join(root, 'README.md'), 'base\n');
  sh(root, 'git', ['add', '-A']);
  sh(root, 'git', ['commit', '-qm', 'base']);
  sh(root, 'git', ['checkout', '-qb', 'work']);
  const env = {
    ...process.env,
    CLAUDE_CODE_SESSION_ID: 's-1',
    HOME: home,
    GATE_STATS_DIR: stats,
    TOKEN_LEDGER_ROOT: tx,
    TOKEN_LEDGER_NOW: NOW,
  };
  const r = spawnSync('node', [join(root, '.claude', 'hooks', 'wf.mjs'), 'start', 'item-x', 'feature', 'auto'], { cwd: root, encoding: 'utf8', env });
  const state = JSON.parse(r.stdout);
  const docPath = state.artifacts.doc;
  put(join(root, docPath), section ? `${DOC}\n${section}` : DOC);
  return {
    base,
    root,
    tx,
    env,
    docPath,
    read: (p) => readFileSync(join(root, p), 'utf8'),
    write: (p, t) => put(join(root, p), t),
    transcripts: (lines) => put(join(tx, 'proj', 'sess1.jsonl'), lines.join('\n') + '\n'),
    render(extra = []) {
      const out = join(base, 'summary.html');
      const p = spawnSync('node', [join(root, '.claude', 'hooks', 'summary-page.mjs'), '--out', out, ...extra], { cwd: root, encoding: 'utf8', env });
      assert.equal(p.status, 0, p.stderr);
      return { html: readFileSync(out, 'utf8'), meta: JSON.parse(p.stdout), stderr: p.stderr };
    },
  };
}

const h2s = (html) => [...html.matchAll(/<h2[^>]*>([\s\S]*?)<\/h2>/g)].map((m) => m[1].replace(/<[^>]+>/g, '').trim());
const TOKENS_OPEN = '<section class="card tokens"><h2>Token cost</h2>';
function tokensSection(html) {
  const i = html.indexOf(TOKENS_OPEN);
  assert.ok(i >= 0, 'the page has <section class="card tokens"><h2>Token cost</h2>');
  const end = html.indexOf('</section>', i);
  return html.slice(i, end + '</section>'.length);
}
const textOf = (html) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const FINDINGS_END = (html) => {
  const i = html.indexOf('<h2>Findings and next steps</h2>');
  assert.ok(i >= 0, 'Findings section present');
  return html.indexOf('</section>', i) + '</section>'.length;
};

// A closed (merge) section, so the write of AC-7 leaves it intact (AC-11 d).
const money = (n) => n.toFixed(2).replace('.', ',');
function closedSection({ stages, roles = [] }) {
  const sum = (k) => stages.reduce((n, s) => n + s[k], 0);
  const tok = (s) => s.input + s.w5 + s.w1 + s.cr + s.out;
  const total = stages.reduce((n, s) => n + tok(s), 0);
  const usd = stages.reduce((n, s) => n + s.usd, 0);
  const dots = (n) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  const row = (name, s) => `| ${name} | ${dots(s.input)} | ${dots(s.w5)} | ${dots(s.w1)} | ${dots(s.cr)} | ${dots(s.out)} | ${money(s.usd)} |`;
  return [
    '## Token cost',
    '',
    '<!-- generated by token-ledger.mjs; do not edit -->',
    '',
    `- **Total:** ${dots(total)} tokens · US$ ${money(usd)} · cut 2026-10-21T12:00:00.000Z (merge)`,
    '',
    '| stage | input | write 5m | write 1h | cache read | output | US$ |',
    '|---|---|---|---|---|---|---|',
    ...stages.map((s) => row(s.name, s)),
    row('total', { input: sum('input'), w5: sum('w5'), w1: sum('w1'), cr: sum('cr'), out: sum('out'), usd }),
    '',
    '| stage | role | calls | tokens | US$ |',
    '|---|---|---|---|---|',
    ...roles.map((r) => `| ${r.stage} | ${r.role} | 1 | 1.000 | 0,01 |`),
    '',
  ].join('\n');
}
const THREE = [
  { name: 'specs', input: 1000000, w5: 0, w1: 0, cr: 0, out: 0, usd: 4 },
  { name: 'tests', input: 500000, w5: 0, w1: 0, cr: 0, out: 0, usd: 2 },
  { name: 'merge', input: 250000, w5: 0, w1: 0, cr: 0, out: 0, usd: 1 },
];
const FORTY = Array.from({ length: 40 }, (_, i) => ({ stage: THREE[i % 3].name, role: `role-number-${i}` }));
const UNAVAILABLE = (reason) => `token cost unavailable — ${reason}`;

function verdictOf(meta) {
  return { verdict: meta.verdict, missing: meta.missing };
}

for (const row of specRows('token-ledger', 'AC-8')) {
  const want = strip(row['expected: page']);
  const wantVerdictRule = row['expected: verdict'];
  test(`AC-8 ${row.ex}: ${row.state} -> ${want}`, () => {
    // baseline: the same item without the section (and with an empty transcripts root, so the AC-7 write has nothing to add)
    const base = makeRepo({ txExists: row.ex !== 'b' });
    const baseline = base.render();
    // the baseline page carries no tokens block of numbers; the verdict is the reference
    assert.match(wantVerdictRule, /^same/); // the column: the verdict does not change with the section
    const wantVerdict = verdictOf(baseline.meta);

    if (row.ex === 'a' || row.ex === 'c') {
      const roles = row.ex === 'c' ? FORTY : [{ stage: 'specs', role: 'main' }];
      const w = makeRepo({ section: closedSection({ stages: THREE, roles }) });
      const { html, meta } = w.render();
      // expected: page
      const sec = tokensSection(html);
      const txt = textOf(sec);
      assert.ok(txt.includes('Token cost'));
      assert.ok(txt.includes('1.750.000'), 'Total line: tokens');
      assert.ok(txt.includes('US$ 7,00'), 'Total line: US$');
      for (const s of THREE) assert.ok(txt.includes(s.name), `stage row ${s.name}`);
      assert.ok(/\btotal\b/.test(txt), 'total row');
      assert.ok(!/\brole\b|\bcalls\b/.test(txt), 'no per-role table');
      for (const r of FORTY) assert.ok(!txt.includes(r.role), 'no role line on the page');
      // right after Findings and next steps, outside the three limits
      const heads = h2s(html);
      assert.deepEqual(heads.slice(-2), ['Findings and next steps', 'Token cost']);
      assert.match(html.slice(FINDINGS_END(html)), /^\s*<section class="card tokens">/);
      assert.ok(typeof meta.tokensTextLength === 'number' && meta.tokensTextLength > 0, 'build has tokensTextLength');
      // textLength of the first three sections (and Findings) is the one of the page without the section
      assert.equal(meta.textLength, baseline.meta.textLength);
      assert.equal(meta.findingsTextLength, baseline.meta.findingsTextLength);
      // expected: verdict
      assert.deepEqual(verdictOf(meta), wantVerdict);
      return;
    }

    if (row.ex === 'b') {
      // transcripts dir does not exist; the doc has no section
      const w = makeRepo({ txExists: false });
      const { html, meta } = w.render();
      assert.ok(textOf(tokensSection(html)).includes(want), `${want} on the page`);
      assert.ok(!textOf(tokensSection(html)).includes('section missing'));
      assert.deepEqual(h2s(html).slice(-2), ['Findings and next steps', 'Token cost']);
      assert.ok(meta.tokensTextLength > 0);
      assert.equal(meta.textLength, baseline.meta.textLength);
      assert.deepEqual(verdictOf(meta), wantVerdict);
      // closed set of reasons: no path, session id or error message on the page
      for (const leak of [w.tx, w.root, w.base, 's-1', 'ENOENT', 'Error']) assert.ok(!html.includes(leak), `page leaks ${leak}`);
      // no stack frame (`at fn (file:…)`); a bare 'at ' would match English words such as 'that '
      assert.ok(!/\bat (?:\S+ \()?(?:file:|node:|\/)/.test(html), 'page leaks a stack frame');
      return;
    }

    if (row.ex === 'd') {
      // the active item's doc has a closed section; --doc names another item's doc, with no section (and read-only, so the write cannot add one)
      const w = makeRepo({ section: closedSection({ stages: THREE }) });
      w.write(OTHER, DOC);
      chmodSync(join(w.root, OTHER), 0o444);
      w.transcripts([callLine({ id: 'z1', ts: iso('2026-11-11', '10:00'), branch: 'worktree-other', usage: { input_tokens: 1000 } })]);
      const { html, meta } = w.render(['--doc', OTHER]);
      const txt = textOf(tokensSection(html));
      assert.ok(txt.includes(want), `${want} on the page`);
      assert.ok(!txt.includes('1.750.000'), 'the active item section is not shown: --doc wins');
      assert.equal(meta.textLength, baseline.meta.textLength);
      assert.deepEqual(verdictOf(meta), wantVerdict);
      return;
    }

    if (row.ex === 'e') {
      const w = makeRepo({ section: renderSection({ noData: 'no transcript of the item' }) });
      const { html, meta } = w.render();
      assert.ok(textOf(tokensSection(html)).includes(want), `${want} on the page`);
      assert.deepEqual(h2s(html).slice(-2), ['Findings and next steps', 'Token cost']);
      assert.ok(meta.tokensTextLength > 0);
      assert.equal(meta.textLength, baseline.meta.textLength);
      assert.deepEqual(verdictOf(meta), wantVerdict);
      return;
    }
    assert.fail(`row ${row.ex} has no case in this runner`);
  });
}

// ---- --out runs the AC-7 write first (cut = now, label page), --doc wins over the active item -----

test('AC-8 --out writes the section (cut = now, label page) before reading the facts; the page shows it', () => {
  const w = makeRepo();
  w.transcripts([callLine({ id: 'a1', ts: iso('2026-11-11', '10:00'), branch: 'worktree-item-x', usage: { input_tokens: 1000000 } })]);
  const { html } = w.render();
  const doc = w.read(w.docPath);
  const total = doc.split('\n').find((l) => l.startsWith('- **Total:**'));
  assert.ok(total, 'section written into the active item doc');
  assert.match(total, new RegExp(`cut ${NOW_PREFIX}(?:\\.\\d+)?Z \\(page\\)$`));
  const txt = textOf(tokensSection(html));
  assert.ok(txt.includes('1.000.000'), 'the page shows what was just written, not "section missing"');
  assert.ok(!txt.includes('unavailable'));
});

test('AC-8 --doc wins over the active item: the write and the page use the --doc item', () => {
  const w = makeRepo();
  w.write(OTHER, DOC);
  w.transcripts([
    callLine({ id: 'a1', ts: iso('2026-11-11', '10:00'), branch: 'worktree-item-x', usage: { input_tokens: 1000000 } }),
    callLine({ id: 'o1', ts: iso('2026-11-11', '10:05'), branch: 'worktree-other', usage: { input_tokens: 2000000 } }),
  ]);
  const { html } = w.render(['--doc', OTHER]);
  assert.ok(w.read(OTHER).includes('## Token cost'), 'the --doc item got the section');
  assert.ok(!w.read(w.docPath).includes('## Token cost'), 'the active item doc was not touched');
  const txt = textOf(tokensSection(html));
  assert.ok(txt.includes('2.000.000') && !txt.includes('1.000.000'));
});

// ---- collectFacts: facts.tokens = parseSection(md) / { unavailable: reason } ----------------------

test('AC-8 collectFacts: facts.tokens is parseSection of the doc section', () => {
  const md = closedSection({ stages: THREE });
  const w = makeRepo({ section: md });
  const facts = collectFacts({ cwd: w.root });
  assert.deepEqual(facts.tokens, parseSection(md));
  assert.equal(facts.tokens.total, 1750000);
  assert.deepEqual(facts.tokens.stages.map((s) => s.stage), ['specs', 'tests', 'merge']);
});

test('AC-8 collectFacts: no section -> { unavailable: "section missing" }, not in missing', () => {
  const w = makeRepo();
  const facts = collectFacts({ cwd: w.root });
  assert.deepEqual(facts.tokens, { unavailable: 'section missing' });
  assert.ok(!facts.missing.some((m) => /token|cost/i.test(m)), 'tokens never enter missing');
});

test('AC-8 collectFacts: garbled section -> { unavailable: "section unreadable" }', () => {
  const w = makeRepo({ section: '## Token cost\n\n- **Total:** unreadable garbage here\n\n| ??? |\n' });
  const facts = collectFacts({ cwd: w.root });
  assert.deepEqual(facts.tokens, { unavailable: 'section unreadable' });
  assert.ok(!facts.missing.some((m) => /token|cost/i.test(m)));
});

test('AC-8 collectFacts: "no data" section -> { unavailable: "no data — <reason>" }', () => {
  const w = makeRepo({ section: renderSection({ noData: 'transcripts before 2026-10-13' }) });
  const facts = collectFacts({ cwd: w.root });
  assert.deepEqual(facts.tokens, { unavailable: 'no data — transcripts before 2026-10-13' });
});

// ---- renderPage with facts.tokens (in-process) ----------------------------------------------------

const baseFacts = () => {
  const f = {
    type: 'fix',
    base: { ref: 'development' },
    gate: { verdict: 'PASS', scope: 'all', rows: [] },
    acEvidence: [],
    missing: [],
    testLock: { blocked: 0, unlocks: [], appends: [] },
  };
  return { ...f, item: 'x', flow: 2, decision: decide(f), prose: { summary: 'summary', changed: ['something changed'], findings: ['a finding'] }, integrity: {} };
};

for (const reason of ['transcripts not found', 'section missing', 'section unreadable', 'no data — no transcript of the item']) {
  test(`AC-8 renderPage: facts.tokens { unavailable: "${reason}" } -> token cost unavailable — ${reason}`, () => {
    const html = renderPage({ ...baseFacts(), tokens: { unavailable: reason } }, '');
    assert.ok(textOf(tokensSection(html)).includes(UNAVAILABLE(reason)));
    assert.deepEqual(h2s(html), ['Decision', 'In short', 'What changed', 'Findings and next steps', 'Token cost']);
  });
}

test('AC-8 renderPage: the tokens section does not change the verdict or the first three sections', () => {
  const without = renderPage(baseFacts(), '');
  const parsed = parseSection(closedSection({ stages: THREE, roles: FORTY }));
  const withSec = renderPage({ ...baseFacts(), tokens: parsed }, '');
  const upToFindings = (h) => h.slice(0, FINDINGS_END(h));
  assert.equal(upToFindings(withSec), upToFindings(without));
});

test('token-ledger AC-8 page total row US$ equals the doc total row US$', () => {
  const ev = (event, stage, hh) => ({ slug: 'x', startToken: 't', event, stage, round: null, at: `2026-11-01T${hh}:00:00.000Z` });
  const events = [ev('start', 'specs', '10'), ev('stage', 'tests', '11'), ev('stage', 'implementation', '12')];
  // Three opus calls of 1.300 input (US$ 0,0052 each), one per stage: each stage row rounds to 0,01,
  // the exact total (0,0156) to 0,02 — the sum of the rounded rows (0,03) is not the total.
  const mk = (hh) => ({ id: `m${hh}`, session: 's', file: 0, role: 'main', ts: Date.parse(`2026-11-01T${hh}:30:00.000Z`), model: 'claude-opus-5-5', speed: null, branch: 'worktree-x', input: 1300, cacheWrite5m: 0, cacheWrite1h: 0, cacheRead: 0, output: 0 });
  const md = renderSection(buildLedger([mk('10'), mk('11'), mk('12')], events, '2026-11-02T00:00:00.000Z', 'page'));
  const docTotal = md.split('\n').find((l) => l.startsWith('| total |')).split('|')[7].trim();
  assert.equal(docTotal, '0,02');
  const sec = tokensSection(renderPage({ ...baseFacts(), tokens: parseSection(md) }, ''));
  const pageTotal = /<tr><td>total<\/td>(?:<td>[^<]*<\/td>){5}<td>([^<]*)<\/td>/.exec(sec)?.[1];
  assert.equal(pageTotal, docTotal, 'the page total row is the doc total row');
  assert.ok(textOf(sec).includes(`US$ ${docTotal}`), 'and agrees with the Total line');
});
