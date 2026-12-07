// Item token-ledger — AC-12 (CLI contract) and AC-5.d (event log wins over events inferred from transcripts).
// Run: node --test .claude/hooks/token-ledger-cli.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { withWorld, callLine as kitCallLine, docText, strip, iso, put } from './token-ledger-kit.mjs';
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, appendFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { HOOK } from './token-ledger-kit.mjs';
import { existsSync, rmSync } from 'node:fs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');

// The item's calls run on its worktree branch unless a test names another one.
const callLine = (o) => kitCallLine({ branch: 'worktree-alpha', ...o });
const DOC = 'docs/features/2026-11-11-alpha.md';
const ACTIVE = { slug: 'alpha', doc: DOC };
const calls = (w) => w.transcripts([callLine({ id: 'a1', ts: iso('2026-11-11', '10:00'), usage: { input_tokens: 1000 } })]);
const args = (cell) => (cell === '(none)' ? [] : strip(cell).split(' '));

for (const row of specRows('token-ledger', 'AC-12')) {
  test(`AC-12 ${row.ex}: ${row['arguments']} -> exit ${row['expected: exit']}, ${row['expected: files']}`, () => {
    const opts = { docs: { [DOC]: docText() }, ...(row.ex === 'f' || row.ex === 'g' ? {} : { active: ACTIVE }) };
    withWorld(opts, (w) => {
      calls(w);
      if (row.ex === 'g') put(join(w.base, 'outside.md'), 'outside\n');
      const before = w.snap();
      const r = w.run(args(row['arguments']));
      assert.equal(r.status, Number(row['expected: exit']), `${r.stdout}\n${r.stderr}`);
      if (row.ex === 'a') {
        assert.deepEqual(w.snap(), before, 'no file touched');
        assert.ok(r.stdout.includes('- **Total:**'), 'the section is in the output');
      } else if (row.ex === 'b') {
        assert.notEqual(w.read(DOC), before[DOC], 'item doc changed');
        const after = w.snap();
        for (const k of Object.keys(before)) if (k !== DOC) assert.equal(after[k], before[k], `${k} unchanged`);
      } else {
        assert.deepEqual(w.snap(), before, 'no file touched');
        assert.match(r.stderr, /usage/i, 'usage on stderr');
        assert.ok(r.stderr.length > 0);
      }
    });
  });
}

test('AC-12 --doc that does not exist, or lies outside docs/, exits 2 and touches nothing', () => {
  withWorld({ docs: { [DOC]: docText() }, active: ACTIVE }, (w) => {
    calls(w);
    const before = w.snap();
    for (const bad of ['docs/features/2026-01-01-missing.md', 'README.md', '/etc/hostname']) {
      const r = w.run(['item', '--write', '--doc', bad]);
      assert.equal(r.status, 2, `${bad}: ${r.stderr}`);
    }
    assert.deepEqual(w.snap(), before);
  });
});

test('AC-12 --doc wins over the active item', () => {
  const beta = 'docs/features/2026-11-10-beta.md';
  withWorld({ docs: { [DOC]: docText(), [beta]: docText() }, active: ACTIVE }, (w) => {
    w.transcripts([
      callLine({ id: 'a1', ts: iso('2026-11-11', '10:00'), usage: { input_tokens: 1000 } }),
      callLine({ id: 'b1', ts: iso('2026-11-11', '10:05'), branch: 'worktree-beta', usage: { input_tokens: 2000 } }),
    ]);
    const before = w.snap();
    const r = w.run(['item', '--write', '--doc', beta]);
    assert.equal(r.status, 0, r.stderr);
    assert.notEqual(w.read(beta), before[beta]);
    assert.ok(w.read(beta).includes('2.000 tokens'));
    assert.equal(w.read(DOC), before[DOC], 'the active item doc stays untouched');
  });
});

test('AC-12 --root reads transcripts from the given directory (its subdirectories are project dirs)', () => {
  withWorld({ docs: { [DOC]: docText() }, active: ACTIVE }, (w) => {
    const other = join(w.base, 'other-root');
    put(join(other, 'p', 's.jsonl'), callLine({ id: 'z1', ts: iso('2026-11-11', '10:00'), usage: { input_tokens: 3000 } }) + '\n');
    const r = w.run(['item', '--write', '--root', other], { TOKEN_LEDGER_ROOT: join(w.base, 'empty') });
    assert.equal(r.status, 0, r.stderr);
    assert.ok(w.read(DOC).includes('3.000 tokens'));
  });
});

const rowD = specRows('token-ledger', 'AC-5').find((r) => r.ex === 'd');
test(`AC-5 d: ${strip(rowD['command in the transcript'])} / ${rowD['events in the log']} -> ${rowD['expected']}`, () => {
  const ev = (event, hhmm, extra = {}) => ({ slug: 'alpha', startToken: 'tok1', event, stage: event === 'start' ? 'specs' : null, round: null, at: iso('2026-11-11', hhmm), ...extra });
  const events = [ev('start', '07:00'), ev('stage', '09:00', { stage: 'tests' }), ev('stage', '09:20', { stage: 'implementation' })];
  withWorld({ docs: { [DOC]: docText() }, active: ACTIVE, events }, (w) => {
    const bash = {
      type: 'assistant',
      timestamp: iso('2026-11-11', '09:40'),
      gitBranch: 'worktree-alpha',
      message: { id: 'bash1', content: [{ type: 'tool_use', id: 'tu1', name: 'Bash', input: { command: strip(rowD['command in the transcript']) } }] },
    };
    const res = { type: 'user', timestamp: iso('2026-11-11', '09:40'), gitBranch: 'worktree-alpha', message: { content: [{ type: 'tool_result', tool_use_id: 'tu1', content: 'ok' }] } };
    w.transcripts([
      callLine({ id: 'c1', ts: iso('2026-11-11', '08:00'), usage: { input_tokens: 1000 } }),
      JSON.stringify(bash),
      JSON.stringify(res),
      callLine({ id: 'c2', ts: iso('2026-11-11', '09:50'), usage: { input_tokens: 2000 } }),
    ]);
    const r = w.run(['item']);
    assert.equal(r.status, 0, r.stderr);
    const rows = r.stdout.split('\n').filter((l) => l.startsWith('|')).map((l) => l.split('|')[1].trim());
    assert.ok(rows.includes('specs'));
    assert.ok(rows.includes('implementation'), 'the call at 09:50 is in the log window (implementation)');
    assert.ok(!rows.includes('tests'), 'the stage tests inferred from the transcript command is ignored');
  });
});

test('token-ledger AC-7 item --write keeps the rest of the doc: an edit made during the transcript scan is not lost', async () => {
  const base = mkdtempSync(join(tmpdir(), 'ledger-race-'));
  const repo = join(base, 'repo');
  const tr = join(base, 'tr');
  mkdirSync(join(repo, 'docs', 'features'), { recursive: true });
  mkdirSync(join(tr, 'proj', 'sess', 'subagents'), { recursive: true });
  const doc = join(repo, 'docs', 'features', '2026-11-01-x.md');
  writeFileSync(doc, '# x\n\n## Published spec\n\nlink\n');
  execFileSync('git', ['init', '-q', repo]);
  writeFileSync(join(tr, 'proj', 'sess', 'subagents', 'agent-a.jsonl'), '');
  // The scan blocks on this FIFO (the subagent's .meta.json) until the test writes it, after editing the doc.
  execFileSync('mkfifo', [join(tr, 'proj', 'sess', 'subagents', 'agent-a.meta.json')]);
  const child = spawn('node', [HOOK, 'item', '--write', '--doc', 'docs/features/2026-11-01-x.md', '--root', tr], { cwd: repo, env: { ...process.env, GATE_STATS_DIR: join(base, 'gs'), HOME: join(base, 'home') }, stdio: 'ignore' });
  const done = new Promise((res) => child.on('exit', res));
  await new Promise((r) => setTimeout(r, 1500));
  appendFileSync(doc, '\nEDIT DURING RUN\n');
  writeFileSync(join(tr, 'proj', 'sess', 'subagents', 'agent-a.meta.json'), '{}\n');
  await done;
  assert.match(readFileSync(doc, 'utf8'), /EDIT DURING RUN/);
});

test('token-ledger AC-12 item --write on a doc removed during the transcript scan exits 2, leaks no path and does not recreate it', async () => {
  const base = mkdtempSync(join(tmpdir(), 'ledger-gone-'));
  const repo = join(base, 'repo');
  const tr = join(base, 'tr');
  mkdirSync(join(repo, 'docs', 'features'), { recursive: true });
  mkdirSync(join(tr, 'proj', 'sess', 'subagents'), { recursive: true });
  const doc = join(repo, 'docs', 'features', '2026-11-01-x.md');
  writeFileSync(doc, '# x\n\n## Published spec\n\nlink\n');
  execFileSync('git', ['init', '-q', repo]);
  writeFileSync(join(tr, 'proj', 'sess', 'subagents', 'agent-a.jsonl'), '');
  // The scan blocks on this FIFO (the subagent's .meta.json) until the test writes it, after removing the doc.
  execFileSync('mkfifo', [join(tr, 'proj', 'sess', 'subagents', 'agent-a.meta.json')]);
  const child = spawn('node', [HOOK, 'item', '--write', '--doc', 'docs/features/2026-11-01-x.md', '--root', tr], { cwd: repo, env: { ...process.env, GATE_STATS_DIR: join(base, 'gs'), HOME: join(base, 'home') }, stdio: ['ignore', 'ignore', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', (b) => (stderr += b));
  const done = new Promise((res) => child.on('close', res));
  await new Promise((r) => setTimeout(r, 1500));
  rmSync(doc);
  writeFileSync(join(tr, 'proj', 'sess', 'subagents', 'agent-a.meta.json'), '{}\n');
  assert.equal(await done, 2, stderr);
  assert.ok(!existsSync(doc), 'the removed doc stays removed');
  assert.ok(!stderr.includes(base), 'no absolute path on stderr');
  rmSync(base, { recursive: true, force: true });
});

const stageAgentWf = (id, ts, command, branch = 'worktree-alpha') => [
  JSON.stringify({ type: 'assistant', timestamp: ts, gitBranch: branch, message: { id: `m-${id}`, model: 'claude-opus-5-5', usage: { input_tokens: 0, output_tokens: 0 }, content: [{ type: 'tool_use', id: `tu-${id}`, name: 'Bash', input: { command } }] } }),
  JSON.stringify({ type: 'user', timestamp: ts, gitBranch: branch, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `tu-${id}`, content: 'ok' }] } }),
];
const stageAgentRows = (out) => out.split('\n').filter((l) => l.split('|').length === 9 && !/stage|---|total/.test(l)).map((l) => l.split('|')[1].trim());

test("token-ledger AC-5 the pipeline-stage subagent's stage and round commands open windows; another subagent type's wf.mjs opens none", () => {
  withWorld({ docs: { [DOC]: docText() }, active: ACTIVE }, (w) => {
    const d = (h) => iso('2026-11-11', h);
    w.transcripts([
      ...stageAgentWf('sa0', d('08:00'), 'node .claude/hooks/wf.mjs start alpha feature'),
      callLine({ id: 'sa-c1', ts: d('08:30'), usage: { input_tokens: 1000 } }),
      callLine({ id: 'sa-c2', ts: d('09:30'), usage: { input_tokens: 2000 } }),
      callLine({ id: 'sa-c3', ts: d('10:30'), usage: { input_tokens: 3000 } }),
    ], { session: 'sess1' });
    const sub = join(w.root, 'proj', 'sess1', 'subagents');
    put(join(sub, 'agent-st.jsonl'), [
      ...stageAgentWf('sa1', d('09:00'), 'node .claude/hooks/wf.mjs stage tests'),
      ...stageAgentWf('sa2', d('10:00'), 'cd /r/.claude/worktrees/alpha && node .claude/hooks/wf.mjs round start'),
    ].join('\n') + '\n');
    put(join(sub, 'agent-st.meta.json'), JSON.stringify({ agentType: 'pipeline-stage', description: 'Stage tests' }));
    // A test-writer probing wf.mjs (scratch repo or fixture text) is not the item's stage move.
    put(join(sub, 'agent-tw.jsonl'), [
      ...stageAgentWf('tw1', d('09:15'), 'node .claude/hooks/wf.mjs finish'),
      ...stageAgentWf('tw2', d('10:15'), 'node .claude/hooks/wf.mjs stage docs'),
    ].join('\n') + '\n');
    put(join(sub, 'agent-tw.meta.json'), JSON.stringify({ agentType: 'test-writer', description: 'Tests for alpha' }));
    const r = w.run(['item']);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /Total:\*\* 6\.000 tokens/, r.stdout);
    assert.deepEqual(stageAgentRows(r.stdout), ['specs', 'tests', 'validation r1'], r.stdout);
  });
});
