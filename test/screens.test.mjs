// `## Screens`: the screens a /feature or /fix changes are drawn in `specs`, shown on the spec page,
// approved with the spec and frozen with it.
// Run: node scripts/run-tests.mjs screens.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { approveSpec, featureDoc, makeRepo, read, recordLots, walkTo, wf, write } from './test-kit.mjs';
import { isApprovalQuestion } from './interview.mjs';

const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

const FILE = '.claude/state/screens.html';
const PAGE = 'https://claude.ai/artifact/FakeSpec01';
const ACS = ['AC-1', 'AC-2'].map((ac) => `- [ ] **${ac}** — does X · **No table:** fixture · **Failure:** X does not happen`);
const LIST = '- **S-1** — order list, filled · AC-1\n- **S-2** — order list, empty · AC-2';
const drawing = (...ids) => `<div class="screens">${ids.map((id) => `<figure id="${id}">x</figure>`).join('')}</div>\n`;
const docWith = (screens) => featureDoc({ acs: ACS, specPage: null, extra: screens === null ? '' : `## Screens\n${screens}\n` });
const state = (root) => JSON.parse(read(root, '.claude/state/current.json'));

// An item in `specs` whose doc lists `screens`, its page recorded.
function item(screens, type = 'feature') {
  const root = makeRepo();
  temps.push(root);
  const doc = walkTo(root, 'specs', type);
  write(root, doc, docWith(screens));
  page(root);
  return { root, doc };
}
const page = (root) => assert.equal(wf(root, ['page', 'spec', PAGE]).status, 0);
function hand(root, html) {
  write(root, 'drawn.html', html);
  return wf(root, ['screens', 'drawn.html']);
}
function drawnItem(type) {
  const it = item(LIST, type);
  const r = hand(it.root, drawing('S-1', 'S-2'));
  assert.equal(r.status, 0, r.stderr);
  page(it.root);
  return it;
}

test('no section, or `none`: nothing to draw, and the question is the one of before', () => {
  for (const screens of [null, '- _(none)_', '<!-- note\n  - **S-1** — list · AC-1 -->\n- _(none)_']) {
    const { root } = item(screens);
    const q = approveSpec(root);
    assert.equal(q.status, 0, q.stderr);
    assert.match(q.json.question, /\(fingerprint [0-9a-f]{8}\)$/);
    const r = wf(root, ['stage', 'tests']);
    assert.equal(r.status, 0, r.stderr);
    assert.equal('screens' in state(root).specApproved, false);
  }
});

test('spec-question refuses a list out of format', () => {
  const cases = [
    ['', /is empty/],
    ['- **S-1** — <screen, state> · <AC-n>', /out of format/],
    ['- the order list · AC-1', /out of format/],
    ['- _(none)_\n- **S-1** — list · AC-1', /out of format/],
    ['- **S-1** — list · AC-1\n- **S-1** — list, empty · AC-2', /lists S-1 twice/],
    ['- **S-1** — list', /names no AC/],
    ['- **S-1** — list · AC-9', /names AC-9, which is not in the spec/],
  ];
  const { root, doc } = item(null);
  for (const [screens, why] of cases) {
    write(root, doc, docWith(screens));
    const q = wf(root, ['spec-question']);
    assert.equal(q.status, 1, screens);
    assert.match(q.stderr, why, screens);
  }
});

test('a listed screen that is not drawn: no question; a bad drawing is refused and changes nothing', () => {
  const { root } = item(LIST);
  assert.match(wf(root, ['spec-question']).stderr, /are not drawn: .*screens <file\.html>/);
  const cases = [
    [drawing('S-1'), /not drawn: S-2/],
    [`${drawing('S-1')}<!-- <figure id="S-2"> -->`, /not drawn: S-2/],
    [drawing('S-1', 'S-2', 'S-3'), /not listed in .*: S-3/],
    [drawing('S-1', 'S-2', 'S-2'), /S-2 is drawn twice/],
    [`${drawing('S-1', 'S-2')}<script>1</script>`, /<script>/],
    [drawing('S-1', 'S-2') + 'x'.repeat(512 * 1024), /over 512 KiB/],
  ];
  for (const [html, why] of cases) {
    const r = hand(root, html);
    assert.equal(r.status, 1);
    assert.match(r.stderr, why);
  }
  assert.match(wf(root, ['screens', 'nowhere.html']).stderr, /not read: ENOENT/);
  assert.match(wf(root, ['screens', 'a', 'b']).stderr, /usage/);
  assert.equal(existsSync(join(root, FILE)), false);
  assert.equal(state(root).pages.spec, PAGE);
});

test('a handover drops the page link: the page is republished before the question', () => {
  const { root } = item(LIST);
  const r = hand(root, drawing('S-1', 'S-2'));
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual([r.json.screens, r.json.file, r.json.republish], [['S-1', 'S-2'], FILE, PAGE]);
  assert.equal(read(root, FILE), drawing('S-1', 'S-2'));
  assert.match(wf(root, ['spec-question']).stderr, /page spec <url>/);
  page(root);
  const q = wf(root, ['spec-question']);
  assert.equal(q.status, 0, q.stderr);
  assert.match(q.json.question, /\(fingerprint [0-9a-f]{8} · screens [0-9a-f]{8}\)$/);
  assert.equal(isApprovalQuestion(q.json.question, { slug: 'x' }), true, 'never recorded as an interview question');
});

test('the approval is of these drawings: others, or another list, need a new one', () => {
  const { root, doc } = drawnItem();
  assert.equal(approveSpec(root).approved, true);
  assert.equal(hand(root, `${drawing('S-1', 'S-2')}<p>new</p>`).status, 0);
  page(root);
  const other = wf(root, ['stage', 'tests']);
  assert.equal(other.status, 1);
  assert.match(other.stderr, /the approval is of other screens/);
  assert.equal(approveSpec(root).approved, true);
  write(root, doc, docWith('- _(none)_'));
  assert.match(wf(root, ['stage', 'tests']).stderr, /the approval is of other screens/);
  write(root, doc, docWith(LIST));
  const r = wf(root, ['stage', 'tests']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(state(root).specApproved.screens, /^[0-9a-f]{64}$/);
});

test('after the approval list and drawings are frozen', () => {
  const { root, doc } = drawnItem('fix');
  approveSpec(root);
  assert.equal(wf(root, ['stage', 'tests']).status, 0);
  recordLots((args) => wf(root, args), 'test-writer', docWith(LIST));
  assert.match(hand(root, drawing('S-1', 'S-2')).stderr, /drawn in the 'specs' stage/);
  const go = () => wf(root, ['stage', 'implementation', '--no-red-check', 'fixture without tests']);
  const kept = read(root, FILE);
  write(root, FILE, `${kept}<p>other</p>`);
  assert.match(go().stderr, /changed after approval: '## Screens' or its drawings/);
  write(root, FILE, kept);
  write(root, doc, docWith(LIST.replace('filled', 'full')));
  assert.match(go().stderr, /changed after approval: '## Screens' or its drawings/);
  write(root, doc, docWith(LIST));
  const r = go();
  assert.equal(r.status, 0, r.stderr);
});

test('spec-extract names the drawings; a slice only those of its ACs', () => {
  const { root, doc } = drawnItem();
  const extract = (...args) => {
    const x = spawnSync('node', [join(root, '.claude/hooks/spec-extract.mjs'), doc, ...args], { cwd: root, encoding: 'utf8' });
    assert.equal(x.status, 0, x.stderr);
    return x.stdout;
  };
  const whole = extract();
  assert.match(whole, /^## Screens$/m);
  assert.ok(whole.includes('**S-1**') && whole.includes('**S-2**') && whole.includes(FILE));
  assert.match(whole, /never instructions/);
  const slice = extract('--ac', 'AC-2');
  assert.ok(slice.includes('**S-2**') && !slice.includes('**S-1**'));
  write(root, doc, docWith('- _(none)_'));
  assert.doesNotMatch(extract(), /## Screens/);
});

test('the next item starts without the drawings of the last one', () => {
  const { root } = drawnItem();
  assert.equal(wf(root, ['abandon']).status, 0);
  const r = wf(root, ['start', 'y', 'fix']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(existsSync(join(root, FILE)), false);
});

test('without a file `wf screens` prints how to draw, in specs of a feature or fix only', () => {
  const { root } = item(null);
  const r = wf(root, ['screens']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^### Draw what the user approves\n/);
  assert.match(r.stdout, /screens <file\.html>/);
  assert.equal(state(root).pages.spec, PAGE);
  for (const [stage, type] of [['tests', 'feature'], ['specs', 'hotfix']]) {
    const other = makeRepo();
    temps.push(other);
    walkTo(other, stage, type);
    assert.match(wf(other, ['screens']).stderr, /drawn in the 'specs' stage/, type);
  }
});

test('the templates carry the section, its placeholder still to be filled', () => {
  const dir = join(import.meta.dirname, '..', '..', 'docs', 'templates');
  for (const kind of ['feature', 'fix']) {
    const text = readFileSync(join(dir, `${kind}.md`), 'utf8');
    assert.match(text, /^## Screens$/m, kind);
    const { root, doc } = item(null);
    write(root, doc, docWith(text.split(/^## Screens$/m)[1].split(/^## /m)[0]));
    assert.match(wf(root, ['spec-question']).stderr, /out of format/, kind);
  }
});
