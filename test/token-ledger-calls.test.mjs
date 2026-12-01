// Item token-ledger — `readCalls(dirs)` (AC-2 session branch, AC-6 role, R-4 dedupe).
// Run: node --test .claude/hooks/token-ledger-calls.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { readCalls } from './token-ledger.mjs';

const T0 = Date.parse('2026-11-10T10:00:00.000Z');
const at = (s) => new Date(T0 + s * 1000).toISOString();
const msOf = (t) => (typeof t === 'number' ? t : Date.parse(t));

function line({ id, s = 0, branch = 'worktree-alfa', usage, model = 'claude-sonnet-5-5', ts }) {
  const j = { type: 'assistant', timestamp: ts ?? at(s), message: { id, model, usage } };
  if (branch) j.gitBranch = branch;
  return JSON.stringify(j);
}
const usage = (o = {}) => ({ input_tokens: 1, output_tokens: 1, ...o });

function withTmp(fn) {
  const root = mkdtempSync(join(tmpdir(), 'ledger-calls-'));
  try {
    return fn(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
function put(path, lines) {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, lines.join('\n') + '\n');
}

test('AC-2 readCalls gives a Call with the Interface shape', () => {
  withTmp((root) => {
    const dir = join(root, 'proj');
    put(join(dir, 'sess1.jsonl'), [
      line({ id: 'm1', usage: usage({ input_tokens: 3, cache_creation: { ephemeral_5m_input_tokens: 4, ephemeral_1h_input_tokens: 5 }, cache_read_input_tokens: 6, output_tokens: 7, speed: 'fast' }) }),
    ]);
    const [c] = readCalls([dir]);
    assert.equal(c.id, 'm1');
    assert.equal(c.session, 'sess1');
    assert.equal(c.role, 'principal');
    assert.equal(c.model, 'claude-sonnet-5-5');
    assert.equal(c.branch, 'worktree-alfa');
    assert.equal(msOf(c.ts), T0);
    assert.deepEqual([c.input, c.cacheWrite5m, c.cacheWrite1h, c.cacheRead, c.output], [3, 4, 5, 6, 7]);
    assert.ok('speed' in c && 'file' in c);
  });
});

test('AC-2 a subagent without gitBranch inherits the branch of the session that launched it', () => {
  withTmp((root) => {
    const dir = join(root, 'proj');
    put(join(dir, 'sess1.jsonl'), [line({ id: 'main1', usage: usage() })]);
    put(join(dir, 'sess1', 'subagents', 'agent-a.jsonl'), [line({ id: 'sub1', branch: null, s: 5, usage: usage() })]);
    writeFileSync(join(dir, 'sess1', 'subagents', 'agent-a.meta.json'), JSON.stringify({ agentType: 'test-writer', description: 'Tests for alfa' }));
    const sub = readCalls([dir]).find((c) => c.id === 'sub1');
    assert.equal(sub.branch, 'worktree-alfa');
    assert.equal(sub.session, 'sess1');
    assert.equal(sub.role, 'test-writer');
  });
});

test('AC-6 readCalls: a subagent without .meta.json has role unknown', () => {
  withTmp((root) => {
    const dir = join(root, 'proj');
    put(join(dir, 'sess1', 'subagents', 'agent-a.jsonl'), [line({ id: 'sub1', usage: usage() })]);
    assert.equal(readCalls([dir])[0].role, 'unknown');
  });
});

test('AC-6 readCalls: role of a judge carries the lens from the .meta.json description', () => {
  withTmp((root) => {
    const dir = join(root, 'proj');
    put(join(dir, 'sess1', 'subagents', 'agent-a.jsonl'), [line({ id: 'sub1', usage: usage() })]);
    writeFileSync(join(dir, 'sess1', 'subagents', 'agent-a.meta.json'), JSON.stringify({ agentType: 'validator-judge', description: 'Gate round 1 concurrency lens' }));
    assert.equal(readCalls([dir])[0].role, 'validator-judge · concurrency');
  });
});

test('R-4 readCalls: same message.id in two files, the last read wins (files in path order)', () => {
  withTmp((root) => {
    const dir = join(root, 'proj');
    put(join(dir, 'a.jsonl'), [line({ id: 'dup', usage: usage({ output_tokens: 10 }) })]);
    put(join(dir, 'b.jsonl'), [line({ id: 'dup', usage: usage({ output_tokens: 20 }) })]);
    const calls = readCalls([dir]).filter((c) => c.id === 'dup');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].output, 20);
    assert.equal(calls[0].session, 'b');
  });
});

test('AC-2 readCalls drops all-zero usage and invalid timestamps', () => {
  withTmp((root) => {
    const dir = join(root, 'proj');
    put(join(dir, 's.jsonl'), [
      line({ id: 'zero', usage: { input_tokens: 0, output_tokens: 0 } }),
      line({ id: 'badts', ts: 'not-a-date', usage: usage() }),
      line({ id: 'ok', usage: usage() }),
    ]);
    assert.deepEqual(readCalls([dir]).map((c) => c.id), ['ok']);
  });
});

test('AC-2 readCalls treats missing, negative and non-numeric counters as 0', () => {
  withTmp((root) => {
    const dir = join(root, 'proj');
    put(join(dir, 's.jsonl'), [line({ id: 'm', usage: { input_tokens: -5, output_tokens: '9', cache_read_input_tokens: 2 } })]);
    const [c] = readCalls([dir]);
    assert.deepEqual([c.input, c.cacheWrite5m, c.cacheWrite1h, c.cacheRead, c.output], [0, 0, 0, 2, 0]);
  });
});

test('AC-2 readCalls: cache_creation_input_tokens alone counts as cacheWrite5m', () => {
  withTmp((root) => {
    const dir = join(root, 'proj');
    put(join(dir, 's.jsonl'), [line({ id: 'm', usage: { cache_creation_input_tokens: 11 } })]);
    const [c] = readCalls([dir]);
    assert.deepEqual([c.cacheWrite5m, c.cacheWrite1h], [11, 0]);
  });
});

test('AC-2 j: readCalls without dirs reads only this repository project directories, never another project', () => {
  withTmp((root) => {
    const prefix = new URL('../..', import.meta.url).pathname.replace(/\/$/, '').replace(/\/\.claude\/worktrees\/[^/]+$/, '').replace(/[/.]/g, '-');
    const projects = join(root, '.claude', 'projects');
    put(join(projects, prefix, 's.jsonl'), [line({ id: 'mine', usage: usage() })]);
    put(join(projects, '-somewhere-else-project', 's.jsonl'), [line({ id: 'other', usage: usage() })]);
    const hooks = new URL('.', import.meta.url).pathname;
    const code = `import { readCalls } from ${JSON.stringify(hooks + 'token-ledger.mjs')}; console.log(JSON.stringify(readCalls().map((c) => c.id)));`;
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { env: { ...process.env, HOME: root }, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(JSON.parse(r.stdout), ['mine']);
  });
});
