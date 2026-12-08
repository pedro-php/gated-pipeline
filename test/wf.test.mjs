// Fix: stop-hook-loop — wf must offer every escape the Stop gate advertises,
// and must never advance state silently into a file the gate does not read.
// Run: node --test .claude/hooks/wf.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, existsSync, copyFileSync, readFileSync, writeFileSync, rmSync, readdirSync } from 'node:fs';
import { featureDoc, makeRepo, hook } from './test-kit.mjs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HOOKS = dirname(fileURLToPath(import.meta.url));

function makeTree() {
  const root = mkdtempSync(join(tmpdir(), 'wt-wf-'));
  mkdirSync(join(root, '.claude', 'hooks'), { recursive: true });
  // pipeline-pl-1-33: wf imports its sibling check modules, so copy them all.
  for (const f of readdirSync(HOOKS).filter((f) => f.endsWith('.mjs') && !f.endsWith('.test.mjs'))) {
    copyFileSync(join(HOOKS, f), join(root, '.claude', 'hooks', f));
  }
  return root;
}

// Default cwd IS the tree. A mismatch between the script's tree and the cwd's
// tree is an error condition, pinned separately below.
function wf(root, args, cwd = root, env = {}) {
  const r = spawnSync('node', [join(root, '.claude', 'hooks', 'wf.mjs'), ...args], {
    cwd,
    encoding: 'utf8',
    // CLAUDE_CODE_SESSION_ID is the variable the harness actually sets.
    // Injecting the old misspelling made the session assertion green against
    // a variable that never exists at runtime.
    env: {
      ...process.env,
      CLAUDE_CODE_SESSION_ID: 's-1',
      CLAUDE_CODE_CHILD_SESSION: '',
      ...env,
    },
  });
  let json = null;
  try {
    json = JSON.parse(r.stdout);
  } catch {
    /* fail paths print to stderr */
  }
  return { json, status: r.status, stderr: r.stderr };
}

// pipeline-pl-1-33: leaving specs needs a complete spec doc (Interface, Falha
// per AC, answered sample questions), so the item gets one at start.
const start = (root) => {
  const r = wf(root, ['start', 'x', 'feature', 'auto']);
  if (r.json?.artifacts?.doc) {
    const abs = join(root, r.json.artifacts.doc);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, featureDoc());
  }
  return r;
};

// pipeline-examples-autonomy: leaving specs needs the spec page published and
// approved by the user's answer (AC-10). This is an item in a real repo whose
// spec carries an example table, the published link and that approval — so
// the tests below keep pinning what `stage tests` does to the state.
const APPROVED_DOC = [
  '# Feature: x',
  '',
  '## Specifications',
  '**Acceptance criteria**',
  '- [ ] **AC-1** — adds two numbers · **Failure:** the sum comes out wrong',
  '',
  '  | ex | a | b | expected |',
  '  |---|---|---|---|',
  '  | a | 1 | 2 | 3 |',
  '',
  '## Interface',
  '- _(none)_',
  '',
  '## Sample questions',
  '- _(none)_',
  '',
  '## Published spec',
  '- https://claude.ai/public/artifacts/spec-123',
  '',
].join('\n');

function startApproved() {
  const root = makeRepo();
  const s = wf(root, ['start', 'x', 'feature']);
  assert.equal(s.status, 0, `wf start x feature: ${s.stderr}`);
  const abs = join(root, s.json.artifacts.doc);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, APPROVED_DOC);
  const q = wf(root, ['spec-question', '--no-interview', 'fixture']);
  assert.equal(q.status, 0, `wf spec-question: ${q.stderr}`);
  hook(root, 'answer-gate.mjs', {
    hook_event_name: 'PostToolUse',
    tool_name: 'AskUserQuestion',
    session_id: 's-1',
    tool_input: { questions: [{ question: q.json.question }] },
    tool_response: { answers: { [q.json.question]: q.json.approve } },
  });
  return root;
}

// --- pipeline-examples-autonomy AC-12: the pause/auto modes are gone ---------

for (const type of ['feature', 'fix']) {
  test(`AC-12: start <slug> ${type} works without a fourth argument, and the new state has no mode`, () => {
    const root = makeTree();
    const res = wf(root, ['start', 'x', type]);
    assert.equal(res.status, 0, res.stderr);
    assert.equal(res.json.stage, 'specs');
    assert.equal(res.json.type, type);
    assert.ok(!('mode' in res.json), `the printed state has no mode: ${JSON.stringify(res.json)}`);
    const onDisk = JSON.parse(readFileSync(join(root, '.claude', 'state', 'current.json'), 'utf8'));
    assert.ok(!('mode' in onDisk), 'the state on disk has no mode');
    assert.equal(onDisk.flow, 2, 'a new item is stamped with the new flow');
    rmSync(root, { recursive: true, force: true });
  });
}

for (const fourth of ['pause', 'auto']) {
  test(`AC-12: \`${fourth}\` as the fourth start argument is accepted and ignored`, () => {
    const root = makeTree();
    const res = wf(root, ['start', 'x', 'feature', fourth]);
    assert.equal(res.status, 0, res.stderr);
    assert.equal(res.json.stage, 'specs');
    assert.ok(!('mode' in res.json), `no mode is recorded: ${JSON.stringify(res.json)}`);
    const onDisk = JSON.parse(readFileSync(join(root, '.claude', 'state', 'current.json'), 'utf8'));
    assert.ok(!('mode' in onDisk));
    assert.equal(onDisk.flow, 2);
    // Ignored means ignored: the state is the one a bare start writes.
    const bare = makeTree();
    const plain = wf(bare, ['start', 'x', 'feature']);
    assert.equal(plain.status, 0, plain.stderr);
    assert.deepEqual(Object.keys(res.json).sort(), Object.keys(plain.json).sort());
    for (const r of [root, bare]) rmSync(r, { recursive: true, force: true });
  });
}

for (const arg of ['pause', 'auto']) {
  test(`AC-12: wf mode ${arg} fails, saying the modes were removed, and changes nothing`, () => {
    const root = makeTree();
    start(root);
    const file = join(root, '.claude', 'state', 'current.json');
    const before = readFileSync(file, 'utf8');
    const res = wf(root, ['mode', arg]);
    assert.equal(res.status, 1);
    assert.match(res.stderr, /mod[eo]s?\b.*\b(removid|removed)/i);
    assert.equal(readFileSync(file, 'utf8'), before);
    rmSync(root, { recursive: true, force: true });
  });
}

test('AC-12: a hotfix state has no mode either', () => {
  const root = makeTree();
  const res = wf(root, ['start', 'x', 'hotfix', 'incident']);
  assert.equal(res.status, 0, res.stderr);
  assert.ok(!('mode' in res.json), JSON.stringify(res.json));
  rmSync(root, { recursive: true, force: true });
});

test('AC-4: state is written in the tree the caller is in, and echoes its root', () => {
  const root = makeTree();
  const res = start(root);
  assert.equal(res.status, 0);
  assert.equal(res.json.root, root);
  assert.ok(existsSync(join(root, '.claude', 'state', 'current.json')));
  rmSync(root, { recursive: true, force: true });
});

test('AC-4: a script/cwd root split is refused loudly, never resolved silently', () => {
  const a = makeTree();
  const b = makeTree();
  // Running tree A's wf from inside tree B: writing either root would leave
  // the Stop gate reading the other one. That silent split froze the pipeline.
  const res = wf(a, ['start', 'x', 'feature', 'auto'], b);
  assert.equal(res.status, 1);
  assert.match(res.stderr, /root mismatch/);
  assert.match(res.stderr, new RegExp(a.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.match(res.stderr, new RegExp(b.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.ok(!existsSync(join(a, '.claude', 'state', 'current.json')));
  assert.ok(!existsSync(join(b, '.claude', 'state', 'current.json')));
  for (const r of [a, b]) rmSync(r, { recursive: true, force: true });
});

test('AC-5: start stamps the session from the variable the harness really sets', () => {
  const root = makeTree();
  const { json } = start(root);
  assert.equal(json.session, 's-1');
  assert.ok(Date.parse(json.touched) > 0);
  rmSync(root, { recursive: true, force: true });
});

test('AC-5: the misspelt variable alone stamps nothing', () => {
  const root = makeTree();
  // Guards the exact defect: reading CLAUDE_SESSION_ID (which the harness does
  // not set) stamped `session: null` forever, making the check dead code.
  const res = wf(root, ['start', 'x', 'feature', 'auto'], root, {
    CLAUDE_CODE_SESSION_ID: '',
    CLAUDE_SESSION_ID: 's-legacy',
  });
  assert.equal(res.json.session, 's-legacy', 'the old name stays a fallback only');
  rmSync(root, { recursive: true, force: true });
});

test('AC-5: resuming an item in a new conversation re-stamps the session', () => {
  const root = startApproved();
  // `start` refuses while an item is active, so if only `start` stamped the
  // session, a resumed item would mismatch every later Stop payload and the
  // gate would exit open for the rest of its life.
  const awaited = wf(root, ['await', 'which inbox?'], root, { CLAUDE_CODE_SESSION_ID: 's-3' });
  assert.equal(awaited.json?.session, 's-3');
  const res = wf(root, ['stage', 'tests'], root, { CLAUDE_CODE_SESSION_ID: 's-2' });
  assert.equal(res.json?.session, 's-2', res.stderr);
  rmSync(root, { recursive: true, force: true });
});

test('AC-5: CLAUDE_CODE_CHILD_SESSION must not suppress the stamp', () => {
  const root = makeTree();
  const res = wf(root, ['start', 'x', 'feature', 'auto'], root, {
    CLAUDE_CODE_CHILD_SESSION: '1',
    CLAUDE_CODE_SESSION_ID: 's-1',
  });
  // That flag is set in the MAIN agent's Bash as well, so treating it as a
  // subagent test made every item stamp `session: null` — silently restoring
  // the dead-code bug this AC exists to kill. The id is inherited, not
  // replaced, so it is the right value to record either way.
  assert.equal(res.json.session, 's-1');
  rmSync(root, { recursive: true, force: true });
});

test('AC-3: await records the question, the next stage clears it', () => {
  const root = startApproved();
  assert.equal(wf(root, ['await', 'which inbox?']).json.awaitingUser, 'which inbox?');
  assert.equal(wf(root, ['await']).status, 1);
  const next = wf(root, ['stage', 'tests']);
  assert.equal(next.status, 0, next.stderr);
  assert.equal(next.json.stage, 'tests');
  assert.equal(next.json.awaitingUser, undefined);
  rmSync(root, { recursive: true, force: true });
});

test('AC-6: stage done is refused, only finish may reach done', () => {
  const root = makeTree();
  start(root);
  const res = wf(root, ['stage', 'done']);
  assert.equal(res.status, 1);
  assert.match(res.stderr, /finish/);
  assert.equal(wf(root, ['get']).json.stage, 'specs');
  rmSync(root, { recursive: true, force: true });
});

test('AC-2: advancing a stage clears the stop-round counter', () => {
  const root = startApproved();
  // Seed a counter the way the Stop gate would, so the assertion has something
  // real to clear — asserting `undefined === undefined` pins nothing.
  const file = join(root, '.claude', 'state', 'current.json');
  const seeded = { ...JSON.parse(readFileSync(file, 'utf8')), stopRounds: { specs: 3 } };
  writeFileSync(file, JSON.stringify(seeded, null, 2) + '\n');
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')).stopRounds, { specs: 3 });

  const res = wf(root, ['stage', 'tests']);
  assert.equal(res.json?.stage, 'tests', res.stderr);
  assert.equal(res.json.stopRounds, undefined, 'real progress must reset the counter');
  rmSync(root, { recursive: true, force: true });
});

test('AC-10: pref-set rejects typos instead of mirroring garbage onto the item', () => {
  const root = makeTree();
  start(root);
  assert.equal(wf(root, ['pref-set', 'testScope', 'speciffic']).status, 1);
  assert.equal(wf(root, ['pref-set', 'testScoop', 'all']).status, 1);
  assert.equal(wf(root, ['pref-set', 'testScope', 'specific']).status, 0);
  assert.equal(wf(root, ['get']).json.testScope, 'specific');
  rmSync(root, { recursive: true, force: true });
});

test('hotfix-fast: a hotfix starts at tests, other types still at specs', () => {
  const root = makeTree();
  // The incident lane skips the separate specs hop: its one-line problem note
  // lives in docs/**, which every stage may write. Regression-test-first stays.
  const res = wf(root, ['start', 'x', 'hotfix', 'incident']);
  assert.equal(res.status, 0);
  assert.equal(res.json.stage, 'tests');
  // The summary page is not what this test is about: waive it explicitly
  // rather than teaching the fixture to fake a published link.
  // Nor is the origin check (defect-origin-trace AC-5, pinned below): drop
  // the `origin` mark so finish treats it as an item without one (AC-5.e).
  const statePath = join(root, '.claude', 'state', 'current.json');
  const s = JSON.parse(readFileSync(statePath, 'utf8'));
  delete s.origin;
  writeFileSync(statePath, `${JSON.stringify(s, null, 2)}\n`);
  wf(root, ['finish', '--no-summary', 'fixture']);
  assert.equal(wf(root, ['start', 'y', 'fix', 'auto']).json.stage, 'specs');
  rmSync(root, { recursive: true, force: true });
});

test('AC-6: finish archives with stage done and clears current.json', () => {
  const root = makeTree();
  start(root);
  const res = wf(root, ['finish', '--no-summary', 'fixture']);
  assert.equal(res.status, 0);
  assert.equal(res.json.archived, true);
  assert.ok(!existsSync(join(root, '.claude', 'state', 'current.json')));
  assert.equal(wf(root, ['get']).status, 1);
  rmSync(root, { recursive: true, force: true });
});

// ---- defect-origin-trace AC-5 / AC-6: the `origin: 1` mark and the finish check ----
import { createRequire as originCreateRequire } from 'node:module';
import * as originKit from './test-kit.mjs';

const { specRows } = originCreateRequire(import.meta.url)('../../spec-rows/load.cjs');
const ORIGIN_STATE = (root) => join(root, '.claude', 'state', 'current.json');
const ORIGIN_AUTHOR = 'Jane Tester';

function originDocWith(section, { sha, reason = 'the code ignored the edge criterion the spec covered' }) {
  const head = ['# Fix: x', '', '## Specifications', '- _(fix)_', ''];
  const docLine = (origin, evid, why) =>
    `- **docs:** implementation · origin: ${origin} · confidence: high · evidence: ${evid} · reason: ${why}`;
  const body = {
    valid: ['## Origin', docLine('`old-item`', sha, reason)],
    'undetermined with a valid reason': [
      '## Origin',
      '- **docs:** undetermined · origin: — · confidence: low · evidence: — · reason: the tracer hit the read cap before it reached the origin',
    ],
    'line with a slug without a doc': ['## Origin', docLine('`ghost-without-doc`', sha, reason)],
    '5 problems': ['## Origin', 'loose prose one', 'loose prose two', 'loose prose three', 'loose prose four', 'loose prose five'],
    'reason with the name of a git author': ['## Origin', docLine('`old-item`', sha, `the code by ${ORIGIN_AUTHOR} ignored the edge criterion`)],
  }[section];
  return [...head, ...(body ?? []), ''].join('\n');
}

for (const row of specRows('defect-origin-trace', 'AC-5')) {
  test(`defect-origin-trace AC-5.${row.ex}: ${row.type}, mark ${row['origin mark']}, section ${row.section}, flag ${row.flag} → ${row.expected}`, () => {
    const root = originKit.makeRepo({ 'docs/features/2026-10-05-old-item.md': '# Feature: old-item\n' });
    try {
      originKit.git(root, ['config', 'user.name', ORIGIN_AUTHOR]);
      originKit.git(root, ['config', 'user.email', 'jane@example.test']);
      originKit.write(root, 'a.txt', 'a\n');
      originKit.commitAll(root, 'feat: old item');
      const sha = originKit.git(root, ['rev-parse', '--short=10', 'HEAD']);
      const started = originKit.wf(root, row.type === 'hotfix' ? ['start', 'x', 'hotfix', 'small'] : ['start', 'x', row.type]);
      assert.equal(started.status, 0, started.stderr);
      const docRel = started.json.artifacts.doc;
      const state = JSON.parse(readFileSync(ORIGIN_STATE(root), 'utf8'));
      if (row['origin mark'] === '1') state.origin = 1;
      else delete state.origin;
      writeFileSync(ORIGIN_STATE(root), JSON.stringify(state, null, 2) + '\n');

      const sec = row.section;
      const absent = sec === 'absent' || sec === "the state's doc deleted";
      const docText = originDocWith(absent ? 'absent' : sec.startsWith('valid') ? 'valid' : sec, { sha });
      if (sec === "the state's doc deleted") rmSync(join(root, docRel), { force: true });
      else originKit.write(root, docRel, docText);
      if (!/without `origin-denied-names\.txt`/.test(sec)) {
        const common = originKit.git(root, ['rev-parse', '--git-common-dir']);
        writeFileSync(join(root, common, 'origin-denied-names.txt'), 'Synthetic Person\n');
      }

      const args = ['finish', '--no-summary', 'fixture'];
      const m = /--no-okf\s+"([^"]*)"/.exec(row.flag);
      if (m) args.push('--no-okf', m[1]);
      const r = originKit.wf(root, args);
      const text = `${r.stdout}${r.stderr}`;
      if (/^finish goes on/.test(row.expected)) {
        assert.equal(r.status, 0, text);
        assert.equal(r.json?.archived, true, text);
        const warn = /warning "([^"]+)"/.exec(row.expected)?.[1];
        if (warn) assert.ok(text.includes(warn), text);
        return;
      }
      assert.notEqual(r.status, 0, `finish must refuse: ${text}`);
      assert.ok(existsSync(ORIGIN_STATE(root)), 'the item stays active');
      const quoted = /naming "([^"]+)"/.exec(row.expected)?.[1];
      if (quoted) assert.ok(text.includes(quoted), text);
      if (sec === "the state's doc deleted") assert.ok(text.includes('doc not found'), text);
      if (sec === 'line with a slug without a doc') assert.ok(text.includes('ghost-without-doc'), text);
      if (sec === 'reason with the name of a git author') assert.ok(text.includes('git author name'), text);
      if (sec === '5 problems') {
        assert.ok(text.includes('(+2)'), text);
        const list = /^.*\(\+2\)/m.exec(text)?.[0] ?? '';
        assert.equal(list.replace(/\s*\(\+2\)$/, '').split('; ').length, 3, `3 listed: ${text}`);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
}

for (const row of specRows('defect-origin-trace', 'AC-6')) {
  test(`defect-origin-trace AC-6.${row.ex}: start of a ${row.type} → origin in state ${row['expected: origin in state']}`, () => {
    const root = originKit.makeRepo({ 'server/src/a/a.spec.ts': "it('a', () => {});\n" });
    try {
      const args = row.type === 'hotfix' ? ['start', 'x', 'hotfix', 'small'] : row.type === 'retire' ? ['start', 'x', 'retire', 'server/src/**'] : ['start', 'x', row.type];
      const started = originKit.wf(root, args);
      assert.equal(started.status, 0, started.stderr);
      const state = JSON.parse(readFileSync(ORIGIN_STATE(root), 'utf8'));
      const want = row['expected: origin in state'];
      if (want === 'absent') assert.ok(!('origin' in state), `origin not in state: ${state.origin}`);
      else assert.equal(String(state.origin), want);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
}
