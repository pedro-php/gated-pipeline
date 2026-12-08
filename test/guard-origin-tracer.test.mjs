// defect-origin-trace AC-15, AC-17, AC-18: origin-tracer agent, backfill proof, PreToolUse guard.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseOrigin, originProblems, originContext } from './origin.mjs';
import { bashProblem } from './guard-origin-tracer.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
const HOOKS = dirname(fileURLToPath(import.meta.url));
const REPO = join(HOOKS, '..', '..');
const GUARD = join(HOOKS, 'guard-origin-tracer.mjs');
const AGENT = join(REPO, '.claude', 'agents', 'origin-tracer.md');
const SLUG = 'defect-origin-trace';

function runGuard(payload) {
  const r = spawnSync('node', [GUARD], { input: JSON.stringify(payload), encoding: 'utf8', cwd: REPO });
  let out = null;
  try { out = r.stdout.trim() ? JSON.parse(r.stdout) : null; } catch { out = null; }
  const decision = out?.hookSpecificOutput?.permissionDecision;
  const reason = out?.hookSpecificOutput?.permissionDecisionReason ?? '';
  return { status: r.status, decision, reason, stdout: r.stdout };
}

// Parses "Bash `cmd`" / "Read `path`" / "Grep with path `x`" / "Glob `x`".
function toolCall(text) {
  const m = text.match(/^(Bash|Read|Grep|Glob)\b[^`]*`([^`]+)`/);
  assert.ok(m, `unparseable tool cell: ${text}`);
  const key = { Bash: 'command', Read: 'file_path', Grep: 'path', Glob: 'pattern' }[m[1]];
  return { tool_name: m[1], tool_input: { [key]: m[2] } };
}

for (const row of specRows('defect-origin-trace', 'AC-18')) {
  test(`AC-18.${row.ex}: ${row.agent_type} / ${row['tool and input']}`, () => {
    const payload = { cwd: REPO, ...toolCall(row['tool and input']) };
    if (!row.agent_type.startsWith('no ')) payload.agent_type = row.agent_type;
    const res = runGuard(payload);
    if (row['expected'].startsWith('denied')) {
      assert.equal(res.decision, 'deny', `expected deny, stdout=${res.stdout}`);
      const phrase = row['expected'].match(/"([^"]+)"/);
      if (phrase) assert.ok(res.reason.includes(phrase[1]), `reason "${res.reason}" lacks "${phrase[1]}"`);
    } else {
      assert.equal(res.status, 0, `exit ${res.status}`);
      assert.notEqual(res.decision, 'deny');
    }
  });
}

test('AC-18: settings.json registers guard-origin-tracer under PreToolUse for Bash, Read, Grep, Glob', () => {
  const s = JSON.parse(readFileSync(join(REPO, '.claude', 'settings.json'), 'utf8'));
  const entry = (s.hooks?.PreToolUse ?? []).find((e) =>
    (e.hooks ?? []).some((h) => String(h.command).includes('guard-origin-tracer.mjs')));
  assert.ok(entry, 'hook not registered');
  const tools = String(entry.matcher).split('|');
  for (const t of ['Bash', 'Read', 'Grep', 'Glob']) assert.ok(tools.includes(t), `matcher lacks ${t}`);
});

function agentFile() {
  assert.ok(existsSync(AGENT), '.claude/agents/origin-tracer.md does not exist');
  const m = readFileSync(AGENT, 'utf8').match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  assert.ok(m, 'no frontmatter');
  const fm = {};
  for (const line of m[1].split('\n')) {
    const k = line.match(/^([\w-]+):\s*(.*)$/);
    if (k) fm[k[1]] = k[2].trim();
  }
  return { fm, body: m[2] };
}

for (const row of specRows('defect-origin-trace', 'AC-15')) {
  test(`AC-15.${row.ex}: ${row['agent field']}`, () => {
    const { fm, body } = agentFile();
    switch (row.ex) {
      case 'a': assert.equal(fm.model, 'sonnet'); break;
      case 'b': assert.equal(fm.effort, 'medium'); break;
      case 'c': {
        const set = String(fm.tools).replace(/^\[|\]$/g, '').split(',').map((x) => x.trim()).filter(Boolean).sort();
        assert.deepEqual(set, ['Bash', 'Glob', 'Grep', 'Read']);
        break;
      }
      case 'd':
        assert.ok(body.includes('gated origin git'));
        assert.match(body, /\b40\b/);
        break;
      case 'e':
        for (const c of ['spec-gap', 'implementation', 'regression', 'external', 'unknown', 'undetermined', 'not-applicable']) {
          assert.ok(body.includes(c), `class ${c}`);
        }
        assert.ok(/format/i.test(body), 'line format');
        assert.ok(body.includes('· origin:') && body.includes('confidence:') && body.includes('evidence:') && body.includes('reason:'), 'line format fields');
        break;
      case 'f': assert.match(body, /200\s*(characters|char)/i); break;
      default: assert.fail(`unknown row ${row.ex}`);
    }
  });
}

// AC-17 proves the backfill on the project's own fix docs: the plugin's tree has none
// (the source monorepo's backfill commit is project content, not imported), so it runs
// only where docs/fixes or docs/hotfixes exist.
const HAS_FIX_DOCS = ['docs/fixes', 'docs/hotfixes'].some((d) => existsSync(join(REPO, d)));
test('AC-17: at least 10 real fix/hotfix docs carry a backfill ## Origin and pass originProblems', { skip: !HAS_FIX_DOCS && 'no fix or hotfix docs in this tree' }, () => {
  const ctx = originContext({ cwd: REPO });
  let found = 0;
  const bad = [];
  for (const dir of ['docs/fixes', 'docs/hotfixes']) {
    const abs = join(REPO, dir);
    if (!existsSync(abs)) continue;
    for (const f of readdirSync(abs).filter((n) => n.endsWith('.md'))) {
      const doc = readFileSync(join(abs, f), 'utf8');
      const o = parseOrigin(doc);
      if (!o?.entries?.some((e) => /backfill/.test(JSON.stringify(e)))) continue;
      found++;
      const selfSlug = f.replace(/^\d{4}-\d{2}-\d{2}-/, '').replace(/\.md$/, '');
      const probs = originProblems(doc, { ...ctx, selfSlug });
      if (probs.length) bad.push(`${f}: ${probs.join('; ')}`);
    }
  }
  assert.ok(found >= 10, `only ${found} backfill docs`);
  assert.deepEqual(bad, []);
});

// ---------------------------------------------------------------- gate round 1 (folded)
const tracer = (tool_name, tool_input) => runGuard({ cwd: REPO, agent_type: 'origin-tracer', tool_name, tool_input });

test('defect-origin-trace AC-18: the origin-tracer may run only the read subcommands git and resolve of origin.mjs', () => {
  for (const command of [
    'node .claude/hooks/origin.mjs backfill release',
    'node .claude/hooks/origin.mjs backfill next',
    'node .claude/hooks/origin.mjs write docs/fixes/a.md --entry "- **correction:** external · origin: — · confidence: high · evidence: — · reason: x"',
    'node .claude/hooks/origin.mjs report --json',
    'node .claude/hooks/origin.mjs',
    'node .claude/hooks/origin.mjs gitx log',
  ]) {
    const r = tracer('Bash', { command });
    assert.equal(r.decision, 'deny', command);
    assert.match(r.reason, /use node \.claude\/hooks\/origin\.mjs/);
  }
  for (const command of ['node .claude/hooks/origin.mjs git log -n 3', 'node .claude/hooks/origin.mjs resolve abc1234', 'node ./.claude/hooks/origin.mjs resolve abc1234']) {
    assert.notEqual(tracer('Bash', { command }).decision, 'deny', command);
  }
});

test('defect-origin-trace AC-18: Read, Grep and Glob of the origin-tracer never reach the .git directory or the deny-name list', () => {
  for (const [tool, input] of [
    ['Read', { file_path: join(REPO, '.git', 'logs', 'HEAD') }],
    ['Read', { file_path: join(REPO, '.git') }],
    ['Read', { file_path: '.git/config' }],
    ['Read', { file_path: '/srv/proj/.git/worktrees/x/logs/HEAD' }],
    ['Read', { file_path: '/srv/proj/origin-denied-names.txt' }],
    ['Grep', { pattern: 'x', path: '.git' }],
    ['Grep', { pattern: 'x', glob: '**/origin-denied-names.txt' }],
    ['Glob', { pattern: '.git/**' }],
    ['Glob', { pattern: '**/origin-denied-names.txt' }],
  ]) {
    const r = tracer(tool, input);
    assert.equal(r.decision, 'deny', `${tool} ${JSON.stringify(input)}`);
    assert.match(r.reason, /excluded path/);
  }
  for (const [tool, input] of [
    ['Read', { file_path: 'docs/fixes/2026-11-02-x.md' }],
    ['Read', { file_path: '.gitignore' }],
    ['Read', { file_path: '.github/workflows/ci.yml' }],
    ['Grep', { pattern: '.git', path: 'docs' }],
  ]) {
    assert.notEqual(tracer(tool, input).decision, 'deny', `${tool} ${JSON.stringify(input)}`);
  }
});

// ---------------------------------------------------------------- gate round 2 (folded)
const ORIGIN = 'node .claude/hooks/origin.mjs';

test('defect-origin-trace AC-18: an argument the shell could expand before node starts is refused (zsh and bash syntax)', () => {
  for (const arg of [
    "a(e:'id':)", // zsh glob qualifier: runs the code while expanding
    "*(e:'id':)",
    "a(e:'touch PWNED':)",
    '=(id)', // zsh process substitution
    '=ls', // zsh =cmd expansion
    "''=ls", // an empty quote keeps =cmd at the start of the word
    '--x==ls', // magic_equal_subst: =cmd after =
    '--x=a:=ls', // magic_equal_subst: =cmd after :
    "'a'==ls",
    '~', '~root/x', "''~", 'a=~', // tilde
    '*', 'a?', '[ab]', 'a*.txt', // globs
    '{a,b}', 'HEAD@{1}', // braces
    'a^b', 'x#', 'a~b', // extended_glob operators
    '!1', '!!', '%1',
    '"a b"', // double quotes expand $ and backticks inside
    'a\tb', "'unterminated", "''", "'a\nb'",
    '(id)', 'a(b)',
    'á', // non-ASCII must be quoted
  ]) {
    for (const sub of ['git log -S', 'resolve']) {
      const command = `${ORIGIN} ${sub} ${arg}`;
      assert.notEqual(bashProblem(command), null, command);
      assert.match(bashProblem(command), /^use node \.claude\/hooks\/origin\.mjs/, command);
    }
  }
  const r = tracer('Bash', { command: `${ORIGIN} resolve a(e:'id':)` });
  assert.equal(r.decision, 'deny');
  assert.match(r.reason, /use node \.claude\/hooks\/origin\.mjs/);
});

test('defect-origin-trace AC-18: the git and resolve calls the origin-tracer needs pass the argument allowlist', () => {
  for (const rest of [
    'git log -n 3',
    'git log --oneline -- server/src/a.ts',
    'git log -p -- CLAUDE.md',
    'git show abc1234',
    'git show abc1234:server/src/a.service.ts',
    'git log -L 10,20:server/src/a.ts',
    'git log -L10,20:server/src/a.ts',
    'git blame -L 10,20 server/src/a.ts',
    "git log -S'searched text' -- docs",
    "git log -G'^export (async )?function [a-z]+' -- server",
    "git log --all -S 'café' -- 'docs/fixes'",
    'git log --all --since=2026-10-01 -p -- CLAUDE.md',
    "git show 'abc1234^'",
    "git diff 'HEAD~1' -- 'frontend/src/[id]/page.tsx'",
    'git log -n 1 --follow -M -- new-name.txt',
    'git log -- frontend/node_modules/@types/a.d.ts frontend/src/c++.ts',
    "git log -S'a''b'",
    'git log  -n  3',
    'resolve abc1234',
    'resolve',
  ]) {
    const command = `${ORIGIN} ${rest}`;
    assert.equal(bashProblem(command), null, command);
  }
});

test('defect-origin-trace AC-18: every git example of the origin-tracer prompt passes the guard, a quoted one among them', () => {
  const { body } = agentFile();
  const examples = [...body.matchAll(/`((?:node \.claude\/hooks\/origin\.mjs |gated origin )?(?:git|resolve) [^`]*)`/g)]
    .map((m) => m[1].replace(/^(?:node \.claude\/hooks\/origin\.mjs |gated origin )/, ''))
    .filter((x) => !/[<…]/.test(x));
  assert.ok(examples.some((x) => /'[^']+'/.test(x)), `no single-quoted example in the prompt: ${examples.join(' | ')}`);
  for (const rest of examples) {
    const command = `${ORIGIN} ${rest}`;
    assert.equal(bashProblem(command), null, command);
  }
});
