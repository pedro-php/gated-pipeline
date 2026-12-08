// rastreio-origem-defeito AC-15, AC-17, AC-18: origin-tracer agent, backfill proof, PreToolUse guard.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseOrigem, origemProblems, origemContext } from './origem.mjs';
import { bashProblem } from './origin-tracer-guard.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
const HOOKS = dirname(fileURLToPath(import.meta.url));
const REPO = join(HOOKS, '..', '..');
const GUARD = join(HOOKS, 'origin-tracer-guard.mjs');
const AGENT = join(REPO, '.claude', 'agents', 'origin-tracer.md');
const SLUG = 'rastreio-origem-defeito';

function runGuard(payload) {
  const r = spawnSync('node', [GUARD], { input: JSON.stringify(payload), encoding: 'utf8', cwd: REPO });
  let out = null;
  try { out = r.stdout.trim() ? JSON.parse(r.stdout) : null; } catch { out = null; }
  const decision = out?.hookSpecificOutput?.permissionDecision;
  const reason = out?.hookSpecificOutput?.permissionDecisionReason ?? '';
  return { status: r.status, decision, reason, stdout: r.stdout };
}

// Parses "Bash `cmd`" / "Read `path`" / "Grep com path `x`" / "Glob `x`".
function toolCall(text) {
  const m = text.match(/^(Bash|Read|Grep|Glob)\b[^`]*`([^`]+)`/);
  assert.ok(m, `unparseable tool cell: ${text}`);
  const key = { Bash: 'command', Read: 'file_path', Grep: 'path', Glob: 'pattern' }[m[1]];
  return { tool_name: m[1], tool_input: { [key]: m[2] } };
}

for (const row of specRows('rastreio-origem-defeito', 'AC-18')) {
  test(`AC-18.${row.ex}: ${row.agent_type} / ${row['ferramenta e entrada']}`, () => {
    const payload = { cwd: REPO, ...toolCall(row['ferramenta e entrada']) };
    if (!row.agent_type.startsWith('sem ')) payload.agent_type = row.agent_type;
    const res = runGuard(payload);
    if (row['esperado'].startsWith('recusado')) {
      assert.equal(res.decision, 'deny', `expected deny, stdout=${res.stdout}`);
      const phrase = row['esperado'].match(/"([^"]+)"/);
      if (phrase) assert.ok(res.reason.includes(phrase[1]), `reason "${res.reason}" lacks "${phrase[1]}"`);
    } else {
      assert.equal(res.status, 0, `exit ${res.status}`);
      assert.notEqual(res.decision, 'deny');
    }
  });
}

test('AC-18: settings.json registers origin-tracer-guard under PreToolUse for Bash, Read, Grep, Glob', () => {
  const s = JSON.parse(readFileSync(join(REPO, '.claude', 'settings.json'), 'utf8'));
  const entry = (s.hooks?.PreToolUse ?? []).find((e) =>
    (e.hooks ?? []).some((h) => String(h.command).includes('origin-tracer-guard.mjs')));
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

for (const row of specRows('rastreio-origem-defeito', 'AC-15')) {
  test(`AC-15.${row.ex}: ${row['campo do agente']}`, () => {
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
        assert.ok(body.includes('origem.mjs git'));
        assert.match(body, /\b40\b/);
        break;
      case 'e':
        for (const c of ['lacuna-de-spec', 'implementação', 'regressão', 'externa', 'desconhecida', 'não-determinada', 'não-se-aplica']) {
          assert.ok(body.includes(c), `class ${c}`);
        }
        assert.ok(/formato|format/i.test(body), 'line format');
        assert.ok(body.includes('· origem:') && body.includes('confiança:') && body.includes('evidência:') && body.includes('motivo:'), 'line format fields');
        break;
      case 'f': assert.match(body, /200\s*(caracteres|char)/i); break;
      default: assert.fail(`unknown row ${row.ex}`);
    }
  });
}

test('AC-17: at least 10 real fix/hotfix docs carry a backfill ## Origem and pass origemProblems', () => {
  const ctx = origemContext({ cwd: REPO });
  let found = 0;
  const bad = [];
  for (const dir of ['docs/fixes', 'docs/hotfixes']) {
    const abs = join(REPO, dir);
    if (!existsSync(abs)) continue;
    for (const f of readdirSync(abs).filter((n) => n.endsWith('.md'))) {
      const doc = readFileSync(join(abs, f), 'utf8');
      const o = parseOrigem(doc);
      if (!o?.entries?.some((e) => /backfill/.test(JSON.stringify(e)))) continue;
      found++;
      const selfSlug = f.replace(/^\d{4}-\d{2}-\d{2}-/, '').replace(/\.md$/, '');
      const probs = origemProblems(doc, { ...ctx, selfSlug });
      if (probs.length) bad.push(`${f}: ${probs.join('; ')}`);
    }
  }
  assert.ok(found >= 10, `only ${found} backfill docs`);
  assert.deepEqual(bad, []);
});

// ---------------------------------------------------------------- gate round 1 (folded)
const tracer = (tool_name, tool_input) => runGuard({ cwd: REPO, agent_type: 'origin-tracer', tool_name, tool_input });

test('rastreio-origem-defeito AC-18: the origin-tracer may run only the read subcommands git and resolve of origem.mjs', () => {
  for (const command of [
    'node .claude/hooks/origem.mjs backfill release',
    'node .claude/hooks/origem.mjs backfill next',
    'node .claude/hooks/origem.mjs write docs/fixes/a.md --entry "- **correção:** externa · origem: — · confiança: alta · evidência: — · motivo: x"',
    'node .claude/hooks/origem.mjs report --json',
    'node .claude/hooks/origem.mjs',
    'node .claude/hooks/origem.mjs gitx log',
  ]) {
    const r = tracer('Bash', { command });
    assert.equal(r.decision, 'deny', command);
    assert.match(r.reason, /use origem\.mjs/);
  }
  for (const command of ['node .claude/hooks/origem.mjs git log -n 3', 'node .claude/hooks/origem.mjs resolve abc1234', 'node ./.claude/hooks/origem.mjs resolve abc1234']) {
    assert.notEqual(tracer('Bash', { command }).decision, 'deny', command);
  }
});

test('rastreio-origem-defeito AC-18: Read, Grep and Glob of the origin-tracer never reach the .git directory or the deny-name list', () => {
  for (const [tool, input] of [
    ['Read', { file_path: join(REPO, '.git', 'logs', 'HEAD') }],
    ['Read', { file_path: join(REPO, '.git') }],
    ['Read', { file_path: '.git/config' }],
    ['Read', { file_path: '/srv/proj/.git/worktrees/x/logs/HEAD' }],
    ['Read', { file_path: '/srv/proj/origem-nomes-proibidos.txt' }],
    ['Grep', { pattern: 'x', path: '.git' }],
    ['Grep', { pattern: 'x', glob: '**/origem-nomes-proibidos.txt' }],
    ['Glob', { pattern: '.git/**' }],
    ['Glob', { pattern: '**/origem-nomes-proibidos.txt' }],
  ]) {
    const r = tracer(tool, input);
    assert.equal(r.decision, 'deny', `${tool} ${JSON.stringify(input)}`);
    assert.match(r.reason, /caminho excluído/);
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
const ORIGEM = 'node .claude/hooks/origem.mjs';

test('rastreio-origem-defeito AC-18: an argument the shell could expand before node starts is refused (zsh and bash syntax)', () => {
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
      const command = `${ORIGEM} ${sub} ${arg}`;
      assert.notEqual(bashProblem(command), null, command);
      assert.match(bashProblem(command), /^use origem\.mjs/, command);
    }
  }
  const r = tracer('Bash', { command: `${ORIGEM} resolve a(e:'id':)` });
  assert.equal(r.decision, 'deny');
  assert.match(r.reason, /use origem\.mjs/);
});

test('rastreio-origem-defeito AC-18: the git and resolve calls the origin-tracer needs pass the argument allowlist', () => {
  for (const rest of [
    'git log -n 3',
    'git log --oneline -- server/src/a.ts',
    'git log -p -- CLAUDE.md',
    'git show abc1234',
    'git show abc1234:server/src/a.service.ts',
    'git log -L 10,20:server/src/a.ts',
    'git log -L10,20:server/src/a.ts',
    'git blame -L 10,20 server/src/a.ts',
    "git log -S'texto procurado' -- docs",
    "git log -G'^export (async )?function [a-z]+' -- server",
    "git log --all -S 'ação' -- 'docs/fixes'",
    'git log --all --since=2026-10-01 -p -- CLAUDE.md',
    "git show 'abc1234^'",
    "git diff 'HEAD~1' -- 'frontend/src/[id]/page.tsx'",
    'git log -n 1 --follow -M -- novo-nome.txt',
    'git log -- frontend/node_modules/@types/a.d.ts frontend/src/c++.ts',
    "git log -S'a''b'",
    'git log  -n  3',
    'resolve abc1234',
    'resolve',
  ]) {
    const command = `${ORIGEM} ${rest}`;
    assert.equal(bashProblem(command), null, command);
  }
});

test('rastreio-origem-defeito AC-18: every git example of the origin-tracer prompt passes the guard, a quoted one among them', () => {
  const { body } = agentFile();
  const examples = [...body.matchAll(/`((?:node \.claude\/hooks\/origem\.mjs )?(?:git|resolve) [^`]*)`/g)]
    .map((m) => m[1].replace(/^node \.claude\/hooks\/origem\.mjs /, ''))
    .filter((x) => !/[<…]/.test(x));
  assert.ok(examples.some((x) => /'[^']+'/.test(x)), `no single-quoted example in the prompt: ${examples.join(' | ')}`);
  for (const rest of examples) {
    const command = `${ORIGEM} ${rest}`;
    assert.equal(bashProblem(command), null, command);
  }
});
