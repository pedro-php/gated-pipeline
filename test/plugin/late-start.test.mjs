// A session whose SessionStart did not put `gated` on the Bash PATH: the plugin
// loaded after the session started (enabled in settings, not installed for the
// project — the hook never ran), or Claude Code gave the hook no
// CLAUDE_ENV_FILE. bash-output-filter (late-start.mjs) rewrites each `gated`
// to the plugin's own cli/gated and warns once.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { hook, install, run } from './kit.mjs';
import { pluginId, rewriteGated } from '../../scripts/late-start.mjs';

const markerOf = (t) => join(t.project, '.claude', 'state', 'plugin-sessions', 's-1.json');
const readMarker = (t) => JSON.parse(readFileSync(markerOf(t), 'utf8'));
const bash = (t, command) => hook(t, 'bash-output-filter', { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command, description: 'd' } });
const rewritten = (r) => r.json?.hookSpecificOutput?.updatedInput?.command;
// What the Bash tool would run: a shell whose PATH lacks the plugin's cli/.
const sh = (t, command) =>
  spawnSync('sh', ['-c', command], {
    cwd: t.project,
    encoding: 'utf8',
    env: { HOME: t.home, PATH: process.env.PATH.split(':').filter((p) => !p.endsWith('/cli')).join(':'), CLAUDE_CODE_SESSION_ID: 's-1' },
  });

test('late session: no marker → the first Bash call rewrites `gated`, writes the marker and warns user and model once', () => {
  const t = install();
  const gatedBin = join(t.cache, 'cli', 'gated');
  assert.equal(sh(t, 'gated wf get').status, 127, 'gated is not on this PATH');

  const first = bash(t, 'gated wf start x fix');
  assert.equal(first.status, 0, first.stderr);
  assert.ok(rewritten(first).startsWith(`${gatedBin} wf `) && rewritten(first).endsWith(' start x fix'), rewritten(first));
  assert.match(first.json.systemMessage, /started before Claude Code loaded the plugin/);
  assert.match(first.json.systemMessage, /claude plugin install gated-pipeline@pedro-php-gated --scope project/);
  assert.match(first.json.hookSpecificOutput.additionalContext, /run it as its own Bash call/);
  assert.equal(first.json.hookSpecificOutput.permissionDecision, undefined, 'never decides permission');
  const m = readMarker(t);
  assert.equal(m.late, true);
  assert.equal(m.env, false);
  assert.equal(m.warned, true);
  // `wf start` accepts the late marker: the hooks do run in this session.
  const started = sh(t, rewritten(first));
  assert.equal(started.status, 0, started.stderr);
  assert.ok(existsSync(join(t.project, '.claude', 'state', 'current.json')));

  const second = bash(t, 'gated path wf');
  assert.equal(rewritten(second), `${gatedBin} path wf`);
  assert.equal(second.json.systemMessage, undefined, 'warned once');
  assert.equal(second.json.hookSpecificOutput.additionalContext, undefined);

  // A command that runs no `gated` is left as it was.
  const plain = bash(t, 'ls');
  assert.ok(!(rewritten(plain) ?? '').includes(gatedBin));
});

test('late session: the protocol slices sent before are forgotten, as SessionStart does', () => {
  const t = install();
  const dir = join(t.project, '.claude', 'state', 'protocol-sent');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'main-s-1.json'), '{}');
  bash(t, 'gated wf get');
  assert.ok(!existsSync(join(dir, 'main-s-1.json')));
});

test('SessionStart with CLAUDE_ENV_FILE: marker env true, no rewrite, no warning', () => {
  const t = install();
  const envFile = join(t.home, 'session.env');
  const r = run(t, 'node', [join(t.cache, 'scripts', 'session-marker.mjs')], { input: JSON.stringify({ cwd: t.project, session_id: 's-1', hook_event_name: 'SessionStart' }), env: { CLAUDE_ENV_FILE: envFile } });
  assert.equal(r.stdout, '');
  assert.equal(readMarker(t).env, true);
  const b = bash(t, 'gated wf get');
  assert.ok(!(rewritten(b) ?? '').includes(join(t.cache, 'cli')));
  assert.equal(b.json?.systemMessage, undefined);
});

test('SessionStart without CLAUDE_ENV_FILE: marker env false, the first Bash call warns about it and rewrites', () => {
  const t = install();
  hook(t, 'session-marker', { hook_event_name: 'SessionStart' });
  assert.equal(readMarker(t).env, false);
  const b = bash(t, 'cd sub && gated path wf');
  assert.equal(rewritten(b), `cd sub && ${join(t.cache, 'cli', 'gated')} path wf`);
  assert.match(b.json.systemMessage, /no CLAUDE_ENV_FILE/);
  assert.equal(bash(t, 'gated wf get').json.systemMessage, undefined);
});

test('a late session stays late after a later SessionStart, and is not warned again', () => {
  const t = install();
  bash(t, 'gated wf get');
  const envFile = join(t.home, 'session.env');
  run(t, 'node', [join(t.cache, 'scripts', 'session-marker.mjs')], { input: JSON.stringify({ cwd: t.project, session_id: 's-1', hook_event_name: 'SessionStart', source: 'compact' }), env: { CLAUDE_ENV_FILE: envFile } });
  const m = readMarker(t);
  assert.equal(m.late, true);
  assert.equal(m.env, false);
  const b = bash(t, 'gated path wf');
  assert.equal(rewritten(b), `${join(t.cache, 'cli', 'gated')} path wf`);
  assert.equal(b.json.systemMessage, undefined);
});

test('rewriteGated touches only unquoted `gated` in command position', () => {
  const B = '/p/cli/gated';
  const cases = [
    ['gated wf get', `${B} wf get`],
    ['cd a && gated wf stage x', `cd a && ${B} wf stage x`],
    ['gated wf get; gated path wf', `${B} wf get; ${B} path wf`],
    ['X=1 Y=2 gated path', `X=1 Y=2 ${B} path`],
    ['env X=1 gated path', `env X=1 ${B} path`],
    ['p=$(gated path wf)', `p=$(${B} path wf)`],
    ['cat `gated path wf`', `cat \`${B} path wf\``],
    ['if gated wf get; then echo ok; fi', `if ${B} wf get; then echo ok; fi`],
    ['gated wf get | tail -3', `${B} wf get | tail -3`],
    ['(gated wf get)', `(${B} wf get)`],
    ['echo gated', 'echo gated'],
    ["echo 'gated wf' && echo \"gated\"", "echo 'gated wf' && echo \"gated\""],
    ['gatedx wf', 'gatedx wf'],
    ['"gated" wf', '"gated" wf'],
    ["echo 'unbalanced && gated wf", "echo 'unbalanced && gated wf"],
    ['ls', 'ls'],
  ];
  for (const [cmd, want] of cases) assert.equal(rewriteGated(cmd, B), want, cmd);
  assert.equal(rewriteGated('gated wf', "/a b/it's/gated"), `'/a b/it'\\''s/gated' wf`);
});

test('pluginId names the marketplace from the cache layout', () => {
  assert.equal(pluginId('/h/.claude/plugins/cache/mk/gated-pipeline/0.5.2'), 'gated-pipeline@mk');
  assert.equal(pluginId('/home/me/checkout'), 'gated-pipeline');
});

test('late session: the first prompt gets the warning (UserPromptSubmit), then Bash calls only rewrite', () => {
  const t = install();
  const p = hook(t, 'late-start', { hook_event_name: 'UserPromptSubmit', prompt: 'hi' });
  assert.equal(p.status, 0, p.stderr);
  assert.match(p.json.systemMessage, /not installed for this project/);
  assert.equal(p.json.hookSpecificOutput.hookEventName, 'UserPromptSubmit');
  assert.match(p.json.hookSpecificOutput.additionalContext, /`gated` is not on the Bash PATH/);
  assert.equal(readMarker(t).late, true);
  assert.equal(hook(t, 'late-start', { hook_event_name: 'UserPromptSubmit', prompt: 'again' }).stdout, '', 'once');
  const b = bash(t, 'gated path wf');
  assert.equal(rewritten(b), `${join(t.cache, 'cli', 'gated')} path wf`);
  assert.equal(b.json.systemMessage, undefined);
});

test('a session whose SessionStart exported `gated` gets nothing at its prompts', () => {
  const t = install();
  run(t, 'node', [join(t.cache, 'scripts', 'session-marker.mjs')], { input: JSON.stringify({ cwd: t.project, session_id: 's-1', hook_event_name: 'SessionStart' }), env: { CLAUDE_ENV_FILE: join(t.home, 'session.env') } });
  assert.equal(hook(t, 'late-start', { hook_event_name: 'UserPromptSubmit', prompt: 'hi' }).stdout, '');
});
