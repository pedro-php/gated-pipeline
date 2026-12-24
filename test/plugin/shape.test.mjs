// The engine as Claude Code runs it from a plugin install: the scripts live in
// ~/.claude/plugins/cache/<marketplace>/gated-pipeline/<version>/ (not a git
// repository, outside the project) and the project holds only its state and
// its gated.config.json. Every other suite runs a copy vendored into the
// project's .claude/hooks; this one pins what only the plugin layout does.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { FIXTURE_CONFIG, decision, hook, install, run } from './kit.mjs';

test('wf start refuses until the plugin SessionStart hook ran in the session, then writes state into the project only', () => {
  const t = install();
  const refused = run(t, 'gated', ['wf', 'start', 'x', 'fix']);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /SessionStart marker/);

  const marker = hook(t, 'session-marker', { hook_event_name: 'SessionStart', source: 'startup' });
  assert.equal(marker.status, 0);
  assert.ok(existsSync(join(t.project, '.claude', 'state', 'plugin-sessions', 's-1.json')));

  const started = run(t, 'gated', ['wf', 'start', 'x', 'fix']);
  assert.equal(started.status, 0, started.stderr);
  assert.equal(started.json.pluginVersion, '0.5.13');
  assert.equal(started.json.root, t.project);
  assert.ok(existsSync(join(t.project, '.claude', 'state', 'current.json')));
  assert.ok(!existsSync(join(t.cache, '.claude')), 'nothing is written into the plugin cache');
  // The plugin's default template seeds the doc when the project has none.
  assert.equal(started.json.docSeed, 'created');
});

test('wf stage refuses when the engine version changed under a running item', () => {
  const t = install();
  hook(t, 'session-marker', { hook_event_name: 'SessionStart' });
  assert.equal(run(t, 'gated', ['wf', 'start', 'x', 'fix']).status, 0);
  const manifest = join(t.cache, '.claude-plugin', 'plugin.json');
  writeFileSync(manifest, JSON.stringify({ ...JSON.parse(readFileSync(manifest, 'utf8')), version: '0.6.0' }));
  const r = run(t, 'gated', ['wf', 'stage', 'tests']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /started on gated-pipeline 0\.5\.13 and the engine now is 0\.6\.0/);
});

test('wf protocol reads the slices shipped with the plugin', () => {
  const t = install();
  const r = run(t, 'gated', ['wf', 'protocol', 'core']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Pipeline protocol — core/);
  assert.match(r.stdout, /gated wf start <slug>/);
  assert.doesNotMatch(r.stdout, /\.claude\/hooks\/wf\.mjs/);
});

test('messages the engine shows the model name `gated <tool>`, never a .claude/hooks path', () => {
  const t = install();
  writeFileSync(join(t.project, 'gated.config.json'), readFileSync(FIXTURE_CONFIG, 'utf8'));
  hook(t, 'session-marker', { hook_event_name: 'SessionStart' });
  run(t, 'gated', ['wf', 'start', 'x', 'fix']);
  const r = hook(t, 'guard-stage', { hook_event_name: 'PreToolUse', tool_name: 'Write', tool_input: { file_path: join(t.project, 'server', 'src', 'a.ts'), content: 'x' } });
  assert.equal(decision(r), 'deny');
  assert.match(r.json.hookSpecificOutput.permissionDecisionReason, /`gated wf stage/);
  assert.doesNotMatch(r.stdout, /\.claude\/hooks/);
});

test('cli/gated runs only the public tools', () => {
  const t = install();
  for (const tool of ['interview-record', 'unlock-record', 'answer-gate', 'lock-restore', 'guard-stage']) {
    const r = run(t, 'gated', [tool]);
    assert.equal(r.status, 64, tool);
    assert.match(r.stderr, /unknown or private tool/);
  }
});

test('guard-engine denies edits and writing commands under the installed plugins, and private gated tools', () => {
  const t = install();
  const edit = (p) => decision(hook(t, 'guard-engine', { hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_input: { file_path: p, old_string: 'a', new_string: 'b' } }));
  const bash = (c) => decision(hook(t, 'guard-engine', { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: c } }));
  assert.equal(edit(join(t.cache, 'scripts', 'guard-stage.mjs')), 'deny');
  assert.equal(edit('~/.claude/plugins/data/x.json'), 'deny');
  assert.equal(edit(join(t.project, 'src', 'a.ts')), 'allow');
  assert.equal(bash(`sed -i s/deny/allow/ ${t.cache}/scripts/guard-stage.mjs`), 'deny');
  assert.equal(bash('echo x > ~/.claude/plugins/cache/p/x'), 'deny');
  assert.equal(bash('cp evil.mjs "$HOME/.claude/plugins/cache/pedro-php-gated/gated-pipeline/0.5.13/scripts/wf.mjs"'), 'deny');
  assert.equal(bash(`cat ${t.cache}/protocol/pipeline.md`), 'allow');
  assert.equal(bash('gated interview-record'), 'deny');
  assert.equal(bash('cd x && gated wf get'), 'allow');
  assert.equal(bash('gated origin format'), 'allow');
});

// The guard's public list and the CLI's tool list are kept by hand in two
// files: a tool the CLI runs but the guard denies is unusable in a session
// (v0.5.1 shipped `gated origin` that way). Every `gated <script>` the
// protocol, skills and agents tell the model to run must pass the guard.
test('guard-engine PUBLIC_TOOLS = the tools cli/gated runs, and covers every gated tool the prompts name', async () => {
  const root = join(dirname(new URL(import.meta.url).pathname), '..', '..');
  const { PUBLIC_TOOLS } = await import(join(root, 'scripts', 'guard-engine.mjs'));
  const cli = readFileSync(join(root, 'cli', 'gated'), 'utf8');
  const listed = cli.match(/case "\$tool" in\n([\s\S]*?)\) ;;/)[1].split(/[|\\\s]+/).filter(Boolean);
  assert.deepEqual([...PUBLIC_TOOLS].sort(), [...listed, 'root', 'path'].sort());
  const named = new Set();
  for (const dir of ['protocol', 'skills', 'agents']) {
    const r = spawnSync('grep', ['-rhoE', 'gated [a-z][a-z-]+', join(root, dir)], { encoding: 'utf8' });
    for (const m of r.stdout.split('\n').filter(Boolean)) named.add(m.slice('gated '.length));
  }
  const tools = [...named].filter((t) => existsSync(join(root, 'scripts', `${t}.mjs`)));
  assert.ok(tools.includes('origin') && tools.includes('wf'), `found: ${tools}`);
  assert.deepEqual(tools.filter((t) => !PUBLIC_TOOLS.has(t)), []);
});

test('a locked test opens only to the plugin\'s test-owner agent, never a project agent of the same bare name', () => {
  const t = install();
  writeFileSync(join(t.project, 'gated.config.json'), readFileSync(FIXTURE_CONFIG, 'utf8'));
  hook(t, 'session-marker', { hook_event_name: 'SessionStart' });
  run(t, 'gated', ['wf', 'start', 'x', 'fix']);
  const file = join(t.project, 'server', 'src', 'a.spec.ts');
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, 'x');
  const st = JSON.parse(readFileSync(join(t.project, '.claude', 'state', 'current.json'), 'utf8'));
  writeFileSync(join(t.project, '.claude', 'state', 'current.json'), JSON.stringify({ ...st, stage: 'implementation', testLock: { files: ['server/src/a.spec.ts'] } }));
  const as = (agent) => hook(t, 'guard-stage', { hook_event_name: 'PreToolUse', tool_name: 'Edit', agent_type: agent, agent_id: 'a1', tool_input: { file_path: file, old_string: 'x', new_string: 'y' } });
  const reason = (r) => r.json?.hookSpecificOutput?.permissionDecisionReason ?? '';
  const NOT_OWNER = /only the test-owner agent may edit a locked test/;
  // A project agent named `test-owner` is not the plugin's: refused as any other agent.
  const bare = as('test-owner');
  assert.equal(decision(bare), 'deny');
  assert.match(reason(bare), NOT_OWNER);
  // The plugin's test-owner passes the agent check; it still needs an unlock request.
  const prefixed = as('gated-pipeline:test-owner');
  assert.equal(decision(prefixed), 'deny');
  assert.doesNotMatch(reason(prefixed), NOT_OWNER);
  assert.match(reason(prefixed), /no unlock request of this session names it/);
  assert.match(reason(prefixed), /gated-pipeline:test-owner agent/);
  const main = hook(t, 'guard-stage', { hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_input: { file_path: file, old_string: 'x', new_string: 'y' } });
  assert.match(reason(main), NOT_OWNER);
});

test('the registry comes from the project gated.config.json; a malformed file fails loud', () => {
  const t = install();
  assert.match(run(t, 'gated', ['config', 'check']).stdout, /missing.*the defaults apply/);
  writeFileSync(join(t.project, 'gated.config.json'), readFileSync(FIXTURE_CONFIG, 'utf8'));
  assert.match(run(t, 'gated', ['config', 'check']).stdout, /gated\.config\.json: ok/);
  const r = run(t, 'node', ['--input-type=module', '-e', `import { hookRegistry } from ${JSON.stringify(join(t.cache, 'scripts', 'packages.mjs'))}; console.log(hookRegistry().map((e) => e.id).join(","))`]);
  assert.equal(r.stdout.trim(), 'server,socket,frontend,landing,mobile,gateway-go');
  writeFileSync(join(t.project, 'gated.config.json'), JSON.stringify({ packages: [{ id: 'Bad Id' }] }));
  const bad = run(t, 'gated', ['config', 'check']);
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /packages\[0\]\.id/);
});

test('bash-output-filter wraps output with the absolute path of the plugin script and keeps `gated wf` for the recipient', () => {
  const t = install();
  // A session whose SessionStart exported `gated` (no late-start rewrite).
  run(t, 'node', [join(t.cache, 'scripts', 'session-marker.mjs')], { input: JSON.stringify({ cwd: t.project, session_id: 's-1', hook_event_name: 'SessionStart' }), env: { CLAUDE_ENV_FILE: join(t.home, 'session.env') } });
  const cap = hook(t, 'bash-output-filter', { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'git status' } });
  assert.match(cap.json.hookSpecificOutput.updatedInput.command, new RegExp(`\\| node ${join(t.cache, 'scripts', 'test-output.mjs').replace(/[.]/g, '\\.')} cap$`));
  const wf = hook(t, 'bash-output-filter', { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'gated wf get' } });
  assert.equal(wf.json.hookSpecificOutput.updatedInput.command, 'gated wf --recipient main-s-1 get');
});

test('the OKF bundle checks run only when gated.config.json opts in, with the plugin\'s okf-migrate', () => {
  const t = install();
  mkdirSync(join(t.project, 'docs'), { recursive: true });
  writeFileSync(join(t.project, 'docs', 'index.md'), '# Docs\n');
  const status = () => {
    const r = run(t, 'node', ['--input-type=module', '-e', `import { okfStatus } from ${JSON.stringify(join(t.cache, 'scripts', 'okf-check.mjs'))}; console.log(JSON.stringify(okfStatus(process.cwd())))`]);
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout);
  };
  assert.equal(status().skipped, 'docs/index.md missing', 'a plain docs/index.md is not an OKF bundle');
  writeFileSync(join(t.project, 'gated.config.json'), JSON.stringify({ okf: true }));
  const on = status();
  assert.equal(on.skipped, null);
  assert.ok(!on.problems.some((p) => /okf-migrate exit/.test(p)), on.problems.join('; '));
  const help = run(t, 'gated', ['okf-migrate', '--root', 'docs', '--check']);
  assert.ok(help.status === 0 || help.status === 1, help.stderr);
  assert.ok(Array.isArray(JSON.parse(help.stdout).files));
});
