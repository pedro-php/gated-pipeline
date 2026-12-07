// Fix: summary-three-sections — the summary page shows only Decision, In short and
// What changed, and its whole visible text fits in 1000 characters.
// gate-convergence-v2 (user decision 24/09): a fourth section, Findings and
// next steps, follows with its own budget; PAGE_TEXT_MAX measures the
// three first sections, whose algorithm does not change.
// pipeline-examples-autonomy AC-36: the budgets double — 2000 for the three
// first sections, 1000 for Findings, reserves 400 / 300 / 240.
// Run: node --test .claude/hooks/summary-three-sections.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, copyFileSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderPage, PAGE_TEXT_MAX } from './summary-page.mjs';
import { HOOK_MODULES } from './test-kit.mjs';

const HOOKS = dirname(fileURLToPath(import.meta.url));
const REPO = join(HOOKS, '..', '..');
const ENV = { ...process.env, CLAUDE_CODE_SESSION_ID: 's-1' };

function facts(over = {}) {
  const base = {
    item: 'x',
    type: 'fix',
    created: '2026-09-22',
    title: 'x',
    doc: 'docs/fixes/x.md',
    base: { ref: 'development' },
    stamp: { branch: 'work', head: 'abc1234', dirty: false, merged: false, generatedAt: '2026-09-22T00:00:00.000Z' },
    decision: { verdict: 'MERGE', action: 'merge into `development`', reasons: [], conditions: [] },
    gate: { verdict: 'PASS', tier: 'reduced', scope: 'specific', rounds: 1, roundCap: 3, rows: [{ round: '1', finding: 'ROWTEXT', lens: 'a', category: 'A', redTest: '—', result: 'deferred' }] },
    deltas: { testFilesAdded: 1, testFilesChanged: 0, testCasesAdded: 1, testCasesRemoved: 0 },
    acEvidence: [{ id: 'AC-9', text: 'ACTEXT', tests: [], verified: false }],
    integrity: { weakenedTests: [], focusSkips: [], mutation: null, escapes: { specPageWaived: null } },
    risk: { tags: [], migrations: [] },
    readingGuide: [],
    doubts: { refuted: [], notReproduced: [], notTested: [] },
    visual: { frontendTouched: true, candidates: [] },
    prose: {
      summary: 'Short summary of the item.',
      changed: ['First change', 'Second change'],
      visual: { images: [], declared: 'no visual proof — x' },
      premortem: [{ cause: 'PREMORTEM', signal: null }],
      rollback: { signal: 'SIGNALTEXT', threshold: null },
      notTested: [],
      decisions: [],
    },
    diff: { files: [{ path: 'FILEPATH.mjs', added: 1, removed: 0 }], totals: { files: 1 } },
    e2e: null,
    deferred: ['DEFERRED'],
    missing: ['GAPTEXT'],
  };
  return {
    ...base,
    ...over,
    decision: { ...base.decision, ...(over.decision ?? {}) },
    prose: { ...base.prose, ...(over.prose ?? {}) },
  };
}

// What a reader sees: no <title>/<style>, tags out, entities decoded,
// whitespace collapsed. Tags become a space, so this never undercounts.
function visible(html) {
  return html
    .replace(/<title>[\s\S]*?<\/title>/g, ' ')
    .replace(/<style>[\s\S]*?<\/style>/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
}
const len = (s) => Array.from(s).length;
const h2s = (html) => [...html.matchAll(/<h2[^>]*>([\s\S]*?)<\/h2>/g)].map((m) => m[1].replace(/<[^>]+>/g, '').trim());
function sectionOf(html, title) {
  const i = html.indexOf(`>${title}</h2>`);
  assert.ok(i !== -1, `section ${title} not found`);
  const next = html.indexOf('<h2', i + 1);
  // From past the `>`, so visible() of a section starts at its title.
  return html.slice(i + 1, next === -1 ? undefined : next);
}
// gate-convergence-v2: what PAGE_TEXT_MAX measures — everything before the
// Findings heading.
function firstThree(html) {
  const i = html.indexOf('>Findings and next steps</h2>');
  assert.ok(i !== -1, 'section Findings and next steps not found');
  return html.slice(0, html.lastIndexOf('<h2', i));
}

// pipeline-examples-autonomy AC-36: every part is longer than the 2000 page,
// so each one is still cut.
const HUGE = {
  decision: {
    verdict: 'MERGE WITH CONDITIONS',
    action: `check before merging: ${'long action '.repeat(40)}`,
    reasons: Array.from({ length: 12 }, (_, i) => `reason ${i} ${'x'.repeat(80)}`),
    conditions: Array.from({ length: 12 }, (_, i) => `condition ${i} ${'y'.repeat(80)}`),
  },
  prose: {
    summary: 'summary '.repeat(394).trim(),
    changed: Array.from({ length: 30 }, (_, i) => `change ${i} ${'z'.repeat(120)}`),
  },
};

test('summary-three-sections AC-1: only Decision, In short and What changed, in that order', () => {
  const html = renderPage(facts(), 'body{}');
  // gate-convergence-v2 AC-14: plus Findings and next steps, last.
  assert.deepEqual(h2s(html), ['Decision', 'In short', 'What changed', 'Findings and next steps']);
  assert.ok(!/<(header|footer|details|h1)\b/.test(html), 'no header, footer, annex or h1');
  for (const gone of ['ACTEXT', 'ROWTEXT', 'PREMORTEM', 'SINAL', 'DEFERRED', 'GAPTEXT', 'FILEPATH', 'abc1234', 'Visual proof', 'no visual proof']) {
    assert.ok(!html.includes(gone), `${gone} leaked onto the page`);
  }
  assert.match(html, /^<title>/);
  assert.ok(html.includes('<style>\nbody{}\n</style>'), 'shell stylesheet still inlined');
});

test('AC-36: PAGE_TEXT_MAX is 2000 — the three first sections never pass it, and Findings never passes 1000', () => {
  assert.equal(PAGE_TEXT_MAX, 2000);
  const cases = [
    facts(),
    facts(HUGE),
    facts({ decision: HUGE.decision }),
    facts({ prose: HUGE.prose }),
    facts({ decision: { verdict: 'DO NOT MERGE', action: 'a'.repeat(2000), reasons: ['<&>'.repeat(300)] } }),
    facts({ prose: { summary: '&'.repeat(1200), changed: ['<'.repeat(1200)] } }),
    facts({ prose: { summary: '`c`'.repeat(600), changed: ['😀'.repeat(1200)] } }),
  ];
  for (const f of cases) {
    const html = renderPage(f, '');
    const text = visible(firstThree(html));
    assert.ok(len(text) <= 2000, `${len(text)} > 2000: ${text.slice(0, 120)}…`);
    // The fourth section has its own budget.
    assert.ok(len(visible(sectionOf(html, 'Findings and next steps'))) <= 1000);
  }
  // The doubled limit is real room, not only a bigger constant.
  const roomy = len(visible(firstThree(renderPage(facts(HUGE), ''))));
  assert.ok(roomy > 1900, `a page with more text than fits uses the 2000: ${roomy}`);
});

// With every section longer than the page, the decision and the changes are
// cut down to their reserves and the summary takes the rest. The decision
// reserve does not count the title and the verdict; the changes one does not
// count the title.
test('AC-36: the reserves double — decision 400, changes 240, summary at least 300', () => {
  const all = facts({
    decision: HUGE.decision,
    prose: {
      summary: 'word '.repeat(600).trim(),
      changed: Array.from({ length: 30 }, (_, i) => `change ${i} ${'z'.repeat(120)}`),
    },
  });
  const html = renderPage(all, '');
  const dec = len(visible(sectionOf(html, 'Decision')).replace(/^Decision\s*MERGE WITH CONDITIONS\s*/, ''));
  const sum = len(visible(sectionOf(html, 'In short')).replace(/^In short\s*/, ''));
  const chg = len(visible(sectionOf(html, 'What changed')).replace(/^What changed\s*/, ''));
  assert.ok(dec > 380 && dec <= 400, `decision reserve 400, got ${dec}`);
  assert.ok(chg > 220 && chg <= 240, `changes reserve 240, got ${chg}`);
  assert.ok(sum >= 300, `summary reserve 300, got ${sum}`);
  assert.ok(len(visible(firstThree(html))) <= 2000);
});

test('summary-three-sections AC-3: when everything fits, nothing is cut', () => {
  const f = facts({
    decision: { verdict: 'MERGE WITH CONDITIONS', action: 'check before merging: c1', reasons: [], conditions: ['c1', 'c2'] },
  });
  const html = renderPage(f, '');
  const text = visible(html);
  for (const s of ['MERGE WITH CONDITIONS', 'check before merging: c1', 'c2', 'Short summary of the item.', 'First change', 'Second change']) {
    assert.ok(text.includes(s), `${s} missing from ${text}`);
  }
  assert.ok(!text.includes('…'), text);
});

// Hotfix summary-page-1000: a page past the old 600 cap but within 1000 is
// shown whole — the raised limit is real room, not only a bigger constant.
test('summary-three-sections AC-3: a 1000-character page fits prose the 600 cap used to cut', () => {
  const summary = 'word '.repeat(112).trim();
  const f = facts({ prose: { summary, changed: ['c'.repeat(200)] } });
  const text = visible(firstThree(renderPage(f, '')));
  assert.ok(len(text) > 600 && len(text) <= 1000, String(len(text)));
  assert.ok(text.includes(summary), text);
  assert.ok(text.includes('c'.repeat(200)), text);
  assert.ok(!text.includes('…'), text);
});

// Gate round 1 (adversarial): backticks of a `code` span render as a tag, not
// as text — charging them cut prose that fit in the visible-character limit.
test('summary-three-sections AC-3: code spans are charged by what shows, not by their backticks', () => {
  const f = facts({
    decision: { verdict: 'MERGE', action: 'merge into `development`', reasons: [], conditions: [] },
    prose: {
      summary: Array.from({ length: 57 }, (_, i) => `uses \`f${i}\``).join(' '),
      changed: ['`wf.mjs` moves', '`summary-page.mjs` cuts'],
    },
  });
  const text = visible(firstThree(renderPage(f, '')));
  assert.ok(len(text) <= 1000, String(len(text)));
  assert.ok(!text.includes('…'), text);
  assert.ok(text.includes('uses f56'), text);
});

// Gate round 2 (adversarial): a cut inside a code span left its opening
// backtick unpaired, printed as a literal '`'.
test('summary-three-sections AC-4: a cut inside a code span leaves no literal backtick', () => {
  for (const summary of ['a '.repeat(10) + '`' + 'k'.repeat(3000) + '`', '`c`'.repeat(3000)]) {
    const html = renderPage(facts({ prose: { summary } }), '');
    const sec = visible(sectionOf(html, 'In short'));
    assert.ok(!sec.includes('`'), sec);
    assert.match(sec, /…$/);
  }
});

test('summary-three-sections AC-4: cut by priority, verdict whole, summary and first change always shown, cuts marked', () => {
  const html = renderPage(facts(HUGE), '');
  const dec = visible(sectionOf(html, 'Decision'));
  assert.ok(dec.includes('MERGE WITH CONDITIONS'), 'verdict whole');
  assert.ok(dec.includes('…'), 'decision cut is marked');
  const sum = visible(sectionOf(html, 'In short')).replace(/^In short\s*/, '');
  assert.ok(len(sum) >= 80, `summary starved: "${sum}"`);
  assert.match(sum, /…$/);
  const chg = visible(sectionOf(html, 'What changed')).replace(/^What changed\s*/, '');
  assert.match(chg, /^change 0 z/, `first change starved: "${chg}"`);
  assert.match(chg, /…$/);
});

test('summary-three-sections AC-4: a long decision alone gives way, the prose stays whole', () => {
  const html = renderPage(facts({ decision: HUGE.decision }), '');
  const text = visible(firstThree(html));
  assert.ok(text.includes('Short summary of the item.'));
  assert.ok(text.includes('Second change'));
  // pipeline-examples-autonomy AC-36: the page budget is 2000.
  assert.ok(len(text) <= 2000);
});

test('summary-three-sections AC-5: absent prose is missing; doc text is escaped', () => {
  const miss = renderPage(facts({ prose: { summary: null, changed: [] } }), '');
  assert.match(sectionOf(miss, 'In short'), /missing/);
  assert.match(sectionOf(miss, 'What changed'), /missing/);
  const xss = renderPage(facts({ prose: { summary: 'a <img src=x onerror=alert(1)> `b<c`', changed: ['<script>alert(1)</script>'] } }), '');
  assert.ok(!xss.includes('<img') && !xss.includes('<script>'), xss);
  assert.ok(xss.includes('&lt;img src=x onerror=alert(1)&gt;'));
  assert.ok(xss.includes('<code>b&lt;c</code>'));
});

// ---------------------------------------------------------------------- CLI
function sh(cwd, cmd, args) {
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf8', env: ENV });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')}: ${r.stderr}`);
  return r.stdout;
}
function repo(summary) {
  const root = mkdtempSync(join(tmpdir(), 'wt-three-'));
  mkdirSync(join(root, '.claude', 'hooks'), { recursive: true });
  // gate-convergence-v2: summary-facts may import its gate siblings now.
  for (const f of HOOK_MODULES) {
    copyFileSync(join(HOOKS, f), join(root, '.claude', 'hooks', f));
  }
  mkdirSync(join(root, 'docs', 'templates'), { recursive: true });
  copyFileSync(join(REPO, 'docs', 'templates', 'artifact-page.html'), join(root, 'docs', 'templates', 'artifact-page.html'));
  sh(root, 'git', ['init', '-q', '-b', 'development']);
  sh(root, 'git', ['config', 'user.email', 't@t']);
  sh(root, 'git', ['config', 'user.name', 't']);
  writeFileSync(join(root, 'README.md'), 'base\n');
  sh(root, 'git', ['add', '-A']);
  sh(root, 'git', ['commit', '-qm', 'base']);
  sh(root, 'git', ['checkout', '-qb', 'work']);
  const state = JSON.parse(sh(root, 'node', [join(root, '.claude', 'hooks', 'wf.mjs'), 'start', 'item-x', 'fix', 'auto']));
  mkdirSync(dirname(join(root, state.artifacts.doc)), { recursive: true });
  writeFileSync(
    join(root, state.artifacts.doc),
    `# Fix: x\n\n## Validation\n- Result: PASS\n\n## In short\n${summary}\n\n## What changed\n- something changed\n`
  );
  return root;
}
function cli(root) {
  const out = join(mkdtempSync(join(tmpdir(), 'wt-three-out-')), 'summary.html');
  const r = spawnSync('node', [join(root, '.claude', 'hooks', 'summary-page.mjs'), '--out', out], { cwd: root, encoding: 'utf8', env: ENV });
  assert.equal(r.status, 0, r.stderr);
  return { json: JSON.parse(r.stdout), html: readFileSync(out, 'utf8') };
}

test('AC-36: the CLI reports textLength within 2000 and the truncated sections', () => {
  const short = cli(repo('Short summary.'));
  // gate-convergence-v2 AC-14: textLength measures the three first sections;
  // the Findings section reports its own findingsTextLength.
  assert.equal(short.json.textLength, len(visible(firstThree(short.html))));
  assert.deepEqual(short.json.truncated, []);
  // 1040 characters of summary were cut at 1000; at 2000 they fit whole.
  const fits = cli(repo('word '.repeat(208).trim()));
  assert.deepEqual(fits.json.truncated, []);
  assert.ok(fits.json.textLength > 1000, String(fits.json.textLength));
  const long = cli(repo('word '.repeat(640).trim()));
  assert.ok(long.json.textLength <= 2000, String(long.json.textLength));
  assert.ok(long.json.textLength > 1900, String(long.json.textLength));
  assert.ok(long.json.truncated.includes('In short'), JSON.stringify(long.json.truncated));
});
