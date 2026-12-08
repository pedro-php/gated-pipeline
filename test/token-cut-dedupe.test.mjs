// Fix token-cut-stage-session-slices-effort — the protocol dedupe: AC-13 (the
// hook adds `--recipient <key>` to a plain `wf.mjs` command), AC-14 (the
// `protocol` key of start/stage/bail skips what the recipient already holds),
// AC-15 (`wf.mjs protocol <id>` + `--again`), AC-16 (the per-recipient
// registry and the PreCompact/SessionStart hook), AC-17 (settings.json),
// R-3 (unchanged only after exactly that text) and R-5 (no `--recipient` =
// today's `wf.mjs`). Black box: the CLI, the hook stdin and settings.json.
//
// The hook suite has no fast-check: properties run on a seeded generator, so a
// failure names a reproducible seed. Fixtures: git repos in os.tmpdir().
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/token-cut-dedupe.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, utimesSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import * as bof from './bash-output-filter.mjs';
import { SLICE_IDS, sliceText, stageProtocol } from './protocol-slices.mjs';
import { approveSpec, featureDoc, recordLots, write } from './test-kit.mjs';
import { REPO, argv, absent, cleanup, fixtureRepo, ok, patchState, pick, rng, spans, state, unwrap, wfx } from './token-diet-kit.test.mjs';
import { SLUG, capRoot, hookInput, plainDir, runFilter } from './token-cut-kit.test.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
after(cleanup);

const REG = join('.claude', 'state', 'protocol-sent');
const regDir = (root) => join(root, REG);
const regFile = (root, r) => join(root, REG, `${r}.json`);
const sha = (t) => createHash('sha256').update(t).digest('hex');
const sliceFile = (root, id) => join(root, '.claude', 'skills', '_pipeline', 'stages', `${id}.md`);
const AGAIN = /^node \.claude\/hooks\/wf\.mjs protocol \S+ --again$/;

// wf.mjs with an optional `--recipient`.
const run = (root, args, recipient) => wfx(root, recipient ? ['--recipient', recipient, ...args] : args);
const plain = (root) => (args) => wfx(root, args);
const fresh = () => fixtureRepo({}, { mutation: false });

// Start `item-x` (as `recipient`, if any) and give it a doc that passes specs → tests.
function begin(root, type = 'fix', recipient) {
  const r = run(root, ['start', 'item-x', type], recipient);
  ok(r, `wf start item-x ${type}`);
  write(root, state(root).artifacts.doc, featureDoc());
  return r;
}
// specs → tests, as the user's approval allows.
function toTests(root, recipient) {
  approveSpec(root, plain(root));
  return run(root, ['stage', 'tests'], recipient);
}
function toImplementation(root) {
  recordLots(plain(root), 'test-writer', featureDoc());
  ok(wfx(root, ['stage', 'implementation', '--no-red-check', 'fixture without tests']), 'wf stage implementation');
}
const readReg = (root, r) => JSON.parse(readFileSync(regFile(root, r), 'utf8'));
const seed = (root, name, body = '{}') => {
  mkdirSync(regDir(root), { recursive: true });
  writeFileSync(join(regDir(root), `${name}.json`), body);
};

// ------------------------------------------------------------------ AC-13

// A tree root whose wf.mjs (and test-output.mjs, for `step`) carry the markers.
// `recipient: false` strips the marker from the copied wf.mjs (the real one carries it).
function markedRoot({ recipient = true } = {}) {
  const root = capRoot();
  const wf = join(root, '.claude', 'hooks', 'wf.mjs');
  if (recipient) appendFileSync(wf, '\n// bash-output-filter:recipient\n');
  else writeFileSync(wf, readFileSync(wf, 'utf8').replaceAll('bash-output-filter:recipient', ''));
  appendFileSync(join(root, '.claude', 'hooks', 'test-output.mjs'), '\n// bash-output-filter:step\n');
  return root;
}

for (const row of specRows('token-cut-stage-session-slices-effort', 'AC-13')) {
  test(`${SLUG} AC-13.${row.ex}: ${row.command} (${row.who}) → ${row['expected: new command']}`, () => {
    assert.equal(typeof bof.bashOutputRewrite, 'function', 'bashOutputRewrite is exported');
    const root = markedRoot();
    const cell = String(row.command);
    const cmd = spans(cell)[0].replaceAll('/w/t', root);
    let cwd = root;
    if (/without the marker/.test(cell)) cwd = markedRoot({ recipient: false });
    else if (/^cd /.test(cmd)) cwd = plainDir();
    const who = spans(row.who);
    const agentId = /subagent/.test(row.who) ? who[1] : undefined;
    const input = hookInput(cmd, { root: cwd, sessionId: /session_id/.test(row.who) ? who[1] : 's-1', agentId });
    if (/no `session_id`/.test(row.who)) delete input.session_id;
    const v = bof.bashOutputRewrite(cmd, input);
    const want = String(row['expected: new command']).trim();
    if (want === 'no rewrite') {
      assert.equal(v.rewrite, false, `not rewritten: ${cmd}`);
      return;
    }
    assert.equal(v.rewrite, true, `rewritten: ${cmd}`);
    if (/`kind`/.test(want)) {
      assert.equal(v.kind, spans(want)[1]);
      return;
    }
    assert.equal(v.kind, 'recipient');
    assert.equal(v.command, spans(want)[0].replaceAll('/w/t', root));
  });
}

test(`${SLUG} AC-13: recipientKey is agent-<agent_id> or main-<session_id>; ids outside ^[A-Za-z0-9_-]{1,128}$ give no key`, () => {
  assert.equal(typeof bof.recipientKey, 'function', 'recipientKey is exported');
  const r = rng(13);
  const alpha = [...'abcXYZ019_-'];
  const id = (n) => Array.from({ length: n }, () => pick(r, alpha)).join('');
  for (let i = 0; i < 40; i++) {
    const a = id(1 + Math.floor(r() * 20));
    assert.equal(bof.recipientKey({ session_id: 's', agent_id: a }), `agent-${a}`, 'agent wins');
    assert.equal(bof.recipientKey({ session_id: a }), `main-${a}`);
  }
  assert.ok(bof.recipientKey({ session_id: 'x'.repeat(128) }));
  for (const bad of ['x'.repeat(129), '', 'a/b', 's/1;rm', 'a b', '../x', 'a.b', 'é']) {
    assert.ok(!bof.recipientKey({ session_id: bad }), `no key for session ${JSON.stringify(bad)}`);
    assert.ok(!bof.recipientKey({ session_id: 's-1', agent_id: bad }), `no key for agent ${JSON.stringify(bad)}`);
  }
  assert.ok(!bof.recipientKey({}), 'no id at all');
});

// ------------------------------------------------------------------ AC-14

for (const row of specRows('token-cut-stage-session-slices-effort', 'AC-14')) {
  const cmdCell = row['command (with `--recipient main-s1`)'];
  test(`${SLUG} AC-14.${row.ex}: ${row['already received by `main-s1`']} / ${cmdCell}`, () => {
    const root = fresh();
    const had = String(row['already received by `main-s1`']);
    const startAs = /by `agent-a1`/.test(had) ? 'agent-a1' : /^nothing/.test(had) ? 'main-s1' : 'main-s1';
    const cmd = String(cmdCell);
    const withRecipient = !/without `--recipient`/.test(cmd);
    let r;
    if (/^`start /.test(cmd)) {
      r = run(root, ['start', 'item-x', 'fix'], 'main-s1');
    } else {
      begin(root, 'fix', startAs);
      if (/agents.md. changed/.test(had)) appendFileSync(sliceFile(root, 'agents'), '\nchanged after the start\n');
      if (/`bail/.test(cmd)) {
        toTests(root);
        toImplementation(root);
        r = run(root, ['bail', 'x'], withRecipient ? 'main-s1' : undefined);
      } else {
        approveSpec(root, plain(root));
        r = run(root, ['stage', 'tests'], withRecipient ? 'main-s1' : undefined);
      }
    }
    assert.equal(r.status, 0, r.stderr);
    const p = r.json?.protocol;
    assert.ok(p, `the reply carries protocol: ${r.stdout.slice(0, 200)}`);
    const mdIds = spans(row['expected: `protocol.markdown`']).filter((s) => SLICE_IDS.includes(s));
    assert.equal(p.markdown, mdIds.map((id) => sliceText(root, id)).join('\n\n'), 'protocol.markdown = the slices not yet received, a blank line apart');
    const skipped = absent(row['expected: `protocol.unchanged`']) ? [] : JSON.parse(unwrap(row['expected: `protocol.unchanged`']));
    if (skipped.length) {
      assert.deepEqual(p.unchanged, skipped, 'protocol.unchanged');
      assert.match(p.again, AGAIN, 'protocol.again');
    } else {
      assert.equal(p.unchanged, undefined, 'no unchanged without a skipped slice');
      assert.equal(p.again, undefined, 'no again without a skipped slice');
    }
    assert.deepEqual(
      p.slices.filter((s) => mdIds.includes(s) || skipped.includes(s)),
      p.slices,
      'protocol.slices still lists every slice of the stage (sent or skipped)'
    );
    assert.deepEqual(p.slices.filter((s) => skipped.includes(s)).sort(), [...skipped].sort());
    assert.ok(Array.isArray(p.more), 'protocol.more unchanged in shape');
  });
}

// ------------------------------------------------------------------ AC-15

const AC15 = specRows('token-cut-stage-session-slices-effort', 'AC-15');
const LINE = (id) => unwrap(AC15.find((r) => r.ex === 'b')['expected: stdout']).replaceAll('tests', id);

for (const row of AC15) {
  test(`${SLUG} AC-15.${row.ex}: ${row.before} / ${row.command} → exit ${row['expected: exit']}`, () => {
    const root = fresh();
    const before = String(row.before);
    if (/resume --slices/.test(before)) {
      ok(wfx(root, ['start', 'item-x', 'fix']), 'start');
      write(root, state(root).artifacts.doc, featureDoc());
      toTests(root);
      ok(wfx(root, ['--recipient', 'agent-a1', 'resume', '--slices']), 'resume --slices');
    } else if (/resume/.test(before)) {
      begin(root, 'fix');
    }
    if (/^`tests` sent|^b's/.test(before)) ok(wfx(root, ['--recipient', 'main-s1', 'protocol', 'tests']), 'first protocol tests');
    if (/tests.md. changed/.test(before)) appendFileSync(sliceFile(root, 'tests'), '\nchanged since it was sent\n');
    if (/then `--recipient main-s1 resume`/.test(before)) ok(wfx(root, ['--recipient', 'main-s1', 'resume']), 'resume');

    const args = /without a value/.test(row.command) ? ['--recipient'] : argv(row.command);
    const r = wfx(root, args);
    assert.equal(r.status, Number(row['expected: exit']), r.stderr);
    const out = String(row['expected: stdout']);
    if (/^stderr contains/.test(out)) {
      assert.ok(r.stderr.includes(spans(out)[0]), `stderr has ${spans(out)[0]}: ${r.stderr}`);
      assert.equal(r.stdout, '');
      return;
    }
    if (/^the line/.test(out) || /^`protocol tests: unchanged/.test(out)) {
      assert.equal(r.stdout.trim(), LINE('tests'));
      return;
    }
    if (/^the list/.test(out)) {
      assert.equal(r.stdout, wfx(root, ['protocol']).stdout, 'the listing of today');
      assert.equal(r.stdout.split('\n').filter(Boolean).length, SLICE_IDS.length, 'one line per slice');
      return;
    }
    assert.equal(r.stdout, sliceText(root, 'tests'), 'the whole text of tests');
  });
}

test(`${SLUG} AC-15: the unchanged line names the slice asked for, and --again re-arms it for that recipient only`, () => {
  const root = fresh();
  ok(wfx(root, ['--recipient', 'main-s1', 'protocol', 'agents']));
  const r = wfx(root, ['--recipient', 'main-s1', 'protocol', 'agents']);
  assert.equal(r.status, 0);
  assert.equal(r.stdout.trim(), LINE('agents'));
  assert.equal(wfx(root, ['--recipient', 'main-s1', 'protocol', 'agents', '--again']).stdout, sliceText(root, 'agents'));
  assert.equal(wfx(root, ['--recipient', 'main-s1', 'protocol', 'agents']).stdout.trim(), LINE('agents'), '--again leaves it marked as sent');
});

// ------------------------------------------------------------------ AC-16

const out = (row) => String(row.expected);

for (const row of specRows('token-cut-stage-session-slices-effort', 'AC-16')) {
  test(`${SLUG} AC-16.${row.ex}: ${row.situation}`, () => {
    const root = fresh();
    const sit = String(row.situation);
    switch (row.ex) {
      case 'a': {
        seed(root, 'main-s0');
        ok(run(root, ['start', 'item-x', 'fix'], 'main-s1'));
        assert.deepEqual(readdirSync(regDir(root)), ['main-s1.json'], out(row));
        break;
      }
      case 'b':
      case 'c': {
        begin(root, 'fix', 'main-s1');
        assert.ok(existsSync(regFile(root, 'main-s1')), 'fixture: the start recorded its recipient');
        if (row.ex === 'b') {
          patchState(root, (s) => {
            s.stage = 'docs';
            // defect-origin-trace AC-5.e: no `origin` mark → finish skips the
            // `## Origin` check (pinned in wf.test.mjs; this row pins the registry).
            delete s.origin;
          });
        }
        const r = row.ex === 'b' ? wfx(root, ['finish', '--no-summary', 'fixture', '--no-okf', 'fixture']) : wfx(root, ['abandon']);
        assert.equal(r.status, 0, `${sit}: ${r.stderr}`);
        assert.equal(existsSync(regDir(root)), false, out(row));
        break;
      }
      case 'd': {
        begin(root, 'fix');
        mkdirSync(regDir(root), { recursive: true });
        const now = Date.now() / 1000;
        for (let i = 0; i < 50; i++) {
          const f = regFile(root, `main-old${String(i).padStart(2, '0')}`);
          writeFileSync(f, '{}');
          utimesSync(f, now - 10000 + i, now - 10000 + i);
        }
        ok(run(root, ['protocol', 'tests'], 'main-new'));
        const files = readdirSync(regDir(root)).sort();
        assert.equal(files.length, 50, out(row));
        assert.ok(files.includes('main-new.json'), 'the newest stays');
        assert.ok(!files.includes('main-old00.json'), 'the oldest goes');
        assert.ok(files.includes('main-old01.json'));
        break;
      }
      case 'e': {
        seed(root, 'main-s1', '{x');
        const r = wfx(root, ['--recipient', 'main-s1', 'protocol', 'tests']);
        assert.equal(r.status, 0, r.stderr);
        assert.equal(r.stdout, sliceText(root, 'tests'), 'the whole text');
        assert.doesNotThrow(() => readReg(root, 'main-s1'), 'the file is valid JSON again');
        assert.equal(readReg(root, 'main-s1').tests.sha, sha(sliceText(root, 'tests')));
        break;
      }
      case 'f': {
        seed(root, 'main-keep');
        chmodSync(regDir(root), 0o555);
        try {
          const r = wfx(root, ['--recipient', 'main-s1', 'protocol', 'tests']);
          assert.equal(r.status, 0, r.stderr);
          assert.equal(r.stdout, sliceText(root, 'tests'), 'the whole text');
          const again = wfx(root, ['--recipient', 'main-s1', 'protocol', 'tests']);
          assert.equal(again.stdout, sliceText(root, 'tests'), 'nothing was recorded, so it is whole again');
        } finally {
          chmodSync(regDir(root), 0o755);
        }
        break;
      }
      case 'g':
      case 'h':
      case 'i':
      case 'j': {
        begin(root, 'fix');
        seed(root, 'main-s1');
        seed(root, 'agent-a1');
        const event = row.ex === 'i' ? 'SessionStart' : 'PreCompact';
        const payload = { hook_event_name: event, cwd: root };
        if (row.ex !== 'j') payload.session_id = 's1';
        if (row.ex === 'h') payload.agent_id = 'a1';
        const r = runFilter(root, JSON.stringify(payload));
        assert.equal(r.status, 0, r.stderr);
        const left = readdirSync(regDir(root)).sort();
        const want = { g: ['agent-a1.json'], h: ['main-s1.json'], i: ['agent-a1.json'], j: ['agent-a1.json', 'main-s1.json'] }[row.ex];
        assert.deepEqual(left, want, out(row));
        break;
      }
      case 'k': {
        const r = runFilter(root, JSON.stringify({ hook_event_name: 'PreCompact', session_id: 's1', cwd: root }));
        assert.equal(r.status, 0, r.stderr);
        assert.equal(existsSync(regDir(root)), false, 'nothing written');
        assert.equal(state(root), null, 'no item appeared');
        break;
      }
      default:
        assert.fail(`AC-16.${row.ex} not understood`);
    }
  });
}

test(`${SLUG} AC-16: the registry file is { <slice>: { sha, at } } for exactly what the recipient got, and every answer rewrites it`, () => {
  const root = fresh();
  ok(wfx(root, ['--recipient', 'main-s1', 'protocol', 'tests']));
  const first = readReg(root, 'main-s1');
  assert.deepEqual(Object.keys(first), ['tests']);
  assert.equal(first.tests.sha, sha(sliceText(root, 'tests')));
  assert.ok(first.tests.at !== undefined, 'at is recorded');
  ok(wfx(root, ['--recipient', 'main-s1', 'protocol', 'agents']));
  assert.deepEqual(Object.keys(readReg(root, 'main-s1')).sort(), ['agents', 'tests']);
  assert.equal(existsSync(regFile(root, 'agent-a1')), false, 'written only by the calls of its own recipient');
  assert.deepEqual(readdirSync(regDir(root)).filter((n) => n.endsWith('.tmp')), [], 'no temp file left behind');
});

// ------------------------------------------------------------------ AC-17

const settings = JSON.parse(readFileSync(join(REPO, '.claude', 'settings.json'), 'utf8'));
const BOF = 'node "$CLAUDE_PROJECT_DIR/.claude/hooks/bash-output-filter.mjs"';
const commandsOf = (event, matcher) =>
  (settings.hooks?.[event] ?? []).filter((e) => matcher === undefined || e.matcher === matcher).flatMap((e) => (e.hooks ?? []).map((h) => h.command));

// Rows superseded by pipeline-essentials AC-5 (the test filter hook was merged into
// bash-output-filter.mjs; settings.json registers no separate test filter on PreToolUse):
// a — "after the test filter" no longer has a predecessor to order against;
// d — the separate test filter is no longer registered.
const SUPERSEDED17 = new Set(['a', 'd']);
for (const row of specRows('token-cut-stage-session-slices-effort', 'AC-17').filter((r) => !SUPERSEDED17.has(r.ex))) {
  test(`${SLUG} AC-17.${row.ex}: ${row.event} ${row.matcher} → ${row['expected: registered command']}`, () => {
    const event = spans(row.event)[0];
    const cmds = spans(row['expected: registered command'])[0];
    const matcher = /`Bash`/.test(row.matcher) ? 'Bash' : undefined;
    const listed = commandsOf(event, matcher);
    assert.ok(listed.includes(cmds), `${event} registers ${cmds}: ${JSON.stringify(listed)}`);
  });
}

test(`${SLUG} AC-17 (pipeline-essentials AC-5): PreToolUse Bash registers bash-output-filter.mjs as the only output filter`, () => {
  const listed = commandsOf('PreToolUse', 'Bash');
  assert.ok(listed.includes(BOF), `PreToolUse Bash registers ${BOF}: ${JSON.stringify(listed)}`);
  const filters = commandsOf('PreToolUse').filter((c) => /output-filter/.test(c));
  assert.deepEqual(filters, [BOF], 'no other output-filter hook on PreToolUse');
});

test(`${SLUG} AC-17: permissions.allow gains no entry`, () => {
  const dev = spawnSync('git', ['show', 'development:.claude/settings.json'], { cwd: REPO, encoding: 'utf8' });
  assert.equal(dev.status, 0, dev.stderr);
  // The approved night-run spec (AC-15) adds exactly this allow entry; any other new entry still fails.
  const NIGHT_RUN = 'Bash(node .claude/hooks/night-run.mjs *)';
  // The approved stage-runner-no-long-wait spec (AC-4.b) adds exactly this allow entry.
  const TOKEN_REPORT = 'Bash(node .claude/hooks/token-report.mjs *)';
  // The approved mobile-expo-foundation spec (AC-16.a) adds exactly these three allow entries.
  const MOBILE = ['lint', 'typecheck', 'build'].map((s) => `Bash(npm --prefix mobile run ${s} *)`);
  const without = (list) => list.filter((p) => p !== NIGHT_RUN && p !== TOKEN_REPORT && !MOBILE.includes(p));
  assert.deepEqual(without(settings.permissions.allow), without(JSON.parse(dev.stdout).permissions.allow));
  assert.ok(settings.permissions.allow.every((p) => !/bash-output-filter/.test(p)));
  assert.ok(commandsOf('PreToolUse', 'Bash').includes(BOF), 'and the hook is registered');
});

// ------------------------------------------------------------------ R-3

test(`${SLUG} R-3: for every recipient and slice, the first answer carries the whole text; unchanged only after exactly that text, with no resume of the recipient between`, () => {
  for (const seedNo of [3, 11, 29, 47]) {
    const r = rng(seedNo);
    const root = fresh();
    begin(root, 'fix');
    const sent = { 'main-s1': {}, 'agent-a1': {} };
    let edits = 0;
    for (let step = 0; step < 9; step++) {
      const who = pick(r, ['main-s1', 'agent-a1']);
      const id = pick(r, ['tests', 'agents']);
      const op = pick(r, ['proto', 'proto', 'proto', 'again', 'edit', 'resume']);
      const tag = `seed ${seedNo} step ${step} ${op} ${who} ${id}`;
      if (op === 'edit') {
        appendFileSync(sliceFile(root, id), `\nedit ${++edits}\n`);
      } else if (op === 'resume') {
        ok(wfx(root, ['--recipient', who, 'resume']), tag);
        sent[who] = {};
      } else {
        const res = wfx(root, ['--recipient', who, 'protocol', id, ...(op === 'again' ? ['--again'] : [])]);
        assert.equal(res.status, 0, `${tag}: ${res.stderr}`);
        const text = sliceText(root, id);
        if (op === 'proto' && sent[who][id] === text) assert.equal(res.stdout.trim(), LINE(id), `${tag}: unchanged`);
        else assert.equal(res.stdout, text, `${tag}: whole text`);
        sent[who][id] = text;
      }
    }
  }
});

// ------------------------------------------------------------------ R-5

test(`${SLUG} R-5: without --recipient every answer is today's: whole slices, no unchanged/again, no registry, state untouched`, () => {
  const root = fresh();
  const started = ok(wfx(root, ['start', 'item-x', 'fix']));
  write(root, state(root).artifacts.doc, featureDoc());
  const keys = (j) => Object.keys(j.protocol).sort();
  assert.deepEqual(keys(started.json), ['markdown', 'more', 'slices']);
  assert.equal(started.json.protocol.markdown, started.json.protocol.slices.map((id) => sliceText(root, id)).join('\n\n'));
  approveSpec(root, plain(root));
  const moved = ok(wfx(root, ['stage', 'tests']));
  assert.deepEqual(keys(moved.json), ['markdown', 'more', 'slices']);
  assert.equal(moved.json.protocol.markdown, moved.json.protocol.slices.map((id) => sliceText(root, id)).join('\n\n'));
  assert.deepEqual(moved.json.protocol.slices, stageProtocol(root, 'fix', 'tests').slices);
  const again = ok(wfx(root, ['get']));
  const snapshot = JSON.stringify(state(root));
  const r = rng(5);
  for (let i = 0; i < 12; i++) {
    const id = pick(r, SLICE_IDS);
    const a = wfx(root, ['protocol', id]);
    assert.equal(a.status, 0, a.stderr);
    assert.equal(a.stdout, sliceText(root, id), `protocol ${id} twice in a row is whole both times`);
  }
  assert.equal(JSON.stringify(state(root)), snapshot, 'recorded state untouched by protocol');
  const extra = wfx(root, ['protocol', 'tests', 'extra']);
  assert.equal(extra.status, 1);
  assert.equal(extra.stderr, 'wf: usage: protocol [<id>]\n');
  assert.equal(wfx(root, ['protocol', 'tests', '--again']).status, 1, '--again is only a recipient flag');
  assert.match(wfx(root, ['protocol', 'nope']).stderr, /^wf: unknown slice nope \(known: core, agents,/);
  assert.equal(wfx(root, ['protocol']).stdout.split('\n').filter(Boolean).length, SLICE_IDS.length);
  assert.equal(existsSync(regDir(root)), false, 'no registry without a recipient');
  assert.ok(again.json.item, 'get still answers');
});

test(`${SLUG} AC-13: round start --survivors "<reason>" with the hook's --recipient is read as without it; one more argument is still refused`, () => {
  const root = fresh();
  begin(root, 'fix');
  const ONLY = /takes only --survivors/;
  for (const recipient of [undefined, 'main-abc', 'agent-1f2e']) {
    const accepted = run(root, ['round', 'start', '--survivors', 'equivalent mutants'], recipient);
    assert.equal(accepted.status, 1, accepted.stderr);
    assert.doesNotMatch(accepted.stderr, ONLY, `--recipient ${recipient} is no extra argument of round start`);
    assert.match(accepted.stderr, /round start only runs at stage 'validation' \(item is at 'specs'\)/);
    const extra = run(root, ['round', 'start', '--survivors', 'equivalent mutants', 'more'], recipient);
    assert.equal(extra.status, 1);
    assert.match(extra.stderr, ONLY, `an argument after the reason is refused (--recipient ${recipient})`);
  }
  assert.equal(state(root).gate?.round ?? 0, 0, 'no round opened');
});
