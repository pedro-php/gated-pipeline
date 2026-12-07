// Fix token-cut-stage-session-slices-effort — the `pipeline-stage` agent file
// (AC-1, AC-2), the main agent's slice that launches it (AC-3), the heavy-step
// rail and the test lock applied to it (AC-7, AC-18) and the no-nesting rule
// for every other agent (R-1). The file under test is the artifact itself.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/token-cut-agents.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { effortOf } from './agent-effort.mjs';
import { hook, makeRepo, write } from './test-kit.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
const SLUG = 'token-cut-stage-session-slices-effort';
const HOOKS = dirname(fileURLToPath(import.meta.url));
const REPO = join(HOOKS, '..', '..');
const AGENT = join(REPO, '.claude', 'agents', 'pipeline-stage.md');
const STATE = ['.claude', 'state'];

const cleanups = [];
after(() => cleanups.forEach((d) => rmSync(d, { recursive: true, force: true })));

// A table cell written as `code` (or ``code with `ticks` ``) -> the bare text.
const bare = (cell) => String(cell).trim().replace(/^`+\s*/, '').replace(/\s*`+$/, '');
const text = (p) => (existsSync(p) ? readFileSync(p, 'utf8') : null);

function frontmatter(md) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(md ?? '');
  const out = {};
  if (!m) return out;
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^([\w-]+):[ \t]*(.*?)[ \t]*$/.exec(line);
    if (kv) out[kv[1]] = kv[2];
  }
  return out;
}
const bodyOf = (md) => (md ?? '').replace(/^---\r?\n[\s\S]*?\r?\n---/, '');

// ------------------------------------------------------------------- AC-1
for (const row of specRows('token-cut-stage-session-slices-effort', 'AC-1')) {
  test(`AC-1.${row.ex}: ${row.key} -> ${row.expected}`, () => {
    const key = bare(row.key);
    const want = bare(row.expected);
    const effort = /^effortOf\(REPO, "([^"]+)"\)$/.exec(key);
    if (effort) {
      const got = effortOf(REPO, effort[1]);
      assert.equal(got, want === 'null' ? null : want, `effortOf(REPO, ${effort[1]})`);
      return;
    }
    const md = text(AGENT);
    assert.notEqual(md, null, '.claude/agents/pipeline-stage.md exists');
    const fm = frontmatter(md);
    if (want === 'absent') assert.ok(!(key in fm), `${key} must be absent`);
    else assert.equal(fm[key], want);
  });
}

// ------------------------------------------------------------------- AC-2
for (const row of specRows('token-cut-stage-session-slices-effort', 'AC-2')) {
  test(`AC-2.${row.ex}: the body contains ${row['the body contains']}`, () => {
    const md = text(AGENT);
    assert.notEqual(md, null, '.claude/agents/pipeline-stage.md exists');
    assert.equal(row.expected, 'present');
    assert.ok(bodyOf(md).includes(bare(row['the body contains'])), `body has ${bare(row['the body contains'])}`);
  });
}

// ------------------------------------------------------------------- AC-3
for (const row of specRows('token-cut-stage-session-slices-effort', 'AC-3')) {
  test(`AC-3.${row.ex}: ${bare(row.file)} ${row['expected: contains']}`, () => {
    const md = text(join(REPO, bare(row.file)));
    assert.notEqual(md, null, `${bare(row.file)} exists`);
    const cell = String(row['expected: contains']).trim();
    const neg = /^not /.test(cell);
    const needle = bare(neg ? cell.slice(4) : cell);
    if (neg) assert.ok(!md.includes(needle), `${bare(row.file)} must not mention ${needle}`);
    else assert.ok(md.includes(needle), `${bare(row.file)} mentions ${needle}`);
  });
}

// ------------------------------------------------------------------- AC-7
const project = realpathSync(mkdtempSync(join(tmpdir(), 'cut-heavy-')));
cleanups.push(project);
const worktree = join(project, '.claude', 'worktrees', 'some-item');
mkdirSync(join(worktree, 'server'), { recursive: true });

function heavy(command, { cwd, agentType }) {
  const payload = {
    session_id: 's-1',
    hook_event_name: 'PreToolUse',
    cwd,
    tool_name: 'Bash',
    tool_input: { command, description: 'x' },
    ...(agentType ? { agent_id: 'a1', agent_type: agentType } : {}),
  };
  const env = { ...process.env, CLAUDE_PROJECT_DIR: project };
  delete env.HEAVY_SLOT_ID;
  const r = spawnSync(process.execPath, [join(HOOKS, 'guard-heavy.mjs')], { cwd, input: JSON.stringify(payload), encoding: 'utf8', env });
  let decision = 'allow';
  let reason = '';
  try {
    const out = JSON.parse(r.stdout);
    decision = out.hookSpecificOutput?.permissionDecision || 'allow';
    reason = out.hookSpecificOutput?.permissionDecisionReason || '';
  } catch {
    /* no JSON = no decision */
  }
  return { decision, reason, status: r.status };
}

for (const row of specRows('token-cut-stage-session-slices-effort', 'AC-7')) {
  test(`AC-7.${row.ex}: ${row.who} in ${row.tree} runs ${row.command} -> ${row.expected}`, () => {
    const who = bare(row.who);
    const agentType = who.startsWith('main') ? null : who;
    const cwd = row.tree === 'worktree' ? worktree : project;
    const r = heavy(bare(row.command), { cwd, agentType });
    assert.equal(r.status, 0);
    assert.equal(r.decision, row.expected === 'denied' ? 'deny' : 'allow', r.reason);
  });
}

test('AC-7: the pipeline-stage denial carries the same message as the main agent gets', () => {
  const main = heavy('npm test', { cwd: worktree, agentType: null });
  const stage = heavy('npm test', { cwd: worktree, agentType: 'pipeline-stage' });
  assert.equal(main.decision, 'deny');
  assert.equal(stage.decision, 'deny');
  assert.equal(stage.reason, main.reason);
});

// ------------------------------------------------------------------ AC-18
const LOCKED = 'server/src/a.spec.ts';
function lockedRepo() {
  const root = makeRepo({ [LOCKED]: 'old\n' });
  cleanups.push(root);
  write(
    root,
    join(...STATE, 'current.json'),
    JSON.stringify({ item: 'x', slug: 'x', type: 'fix', mode: 'auto', touched: new Date().toISOString(), stage: 'implementation', testLock: { files: [LOCKED], snapshot: 'd' } }),
  );
  return root;
}

for (const row of specRows('token-cut-stage-session-slices-effort', 'AC-18')) {
  test(`AC-18.${row.ex}: ${row.who} edits ${row.file} -> ${row.expected}`, () => {
    const root = lockedRepo();
    const owner = bare(row.who).startsWith('test-owner');
    if (owner) write(root, join(...STATE, 'unlock-requests.json'), JSON.stringify([{ file: LOCKED, reason: 'why', session: 's-1', at: 't0' }]));
    const r = hook(root, 'guard-stage.mjs', {
      session_id: 's-1',
      permission_mode: 'default',
      agent_id: 'a1',
      agent_type: owner ? 'test-owner' : 'pipeline-stage',
      tool_name: 'Edit',
      tool_input: { file_path: join(root, LOCKED), old_string: 'old', new_string: 'new' },
    });
    assert.equal(r.decision, row.expected === 'denied' ? 'deny' : 'allow', r.reason);
  });
}

// -------------------------------------------------------------------- R-1
test('R-1: every agent but pipeline-stage declares a comma-separated tools list without Agent, Task or ToolSearch', () => {
  assert.ok(existsSync(AGENT), 'pipeline-stage.md exists, so the exclusion below is meaningful');
  const dir = join(REPO, '.claude', 'agents');
  const files = readdirSync(dir).filter((f) => f.endsWith('.md') && f !== 'pipeline-stage.md');
  assert.ok(files.length > 0);
  for (const f of files) {
    const tools = frontmatter(readFileSync(join(dir, f), 'utf8')).tools;
    assert.ok(typeof tools === 'string' && tools.length > 0, `${f} declares tools`);
    assert.ok(!tools.startsWith('['), `${f} tools is a comma list, not YAML`);
    const names = tools.split(',').map((s) => s.trim());
    for (const banned of ['Agent', 'Task', 'ToolSearch']) assert.ok(!names.includes(banned), `${f} must not list ${banned}`);
  }
});
