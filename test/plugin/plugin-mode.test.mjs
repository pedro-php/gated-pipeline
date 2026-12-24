// The engine run from a plugin install, in place: the scripts sit in a
// cache-like directory under a fake HOME, outside the project, and the project
// never holds a .claude/hooks. Pins what only that layout does: the `gated`
// dispatcher and GATED_ENGINE (how project code finds the engine), agent names
// prefixed `gated-pipeline:`, and one dry item driven through cli/gated.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { decision, hook, install, run } from './kit.mjs';

const CHECKLISTS = ['interview-scope', 'interview-edges', 'interview-tenancy'];

// A finished spec-questioner run as the SubagentStop hook receives it.
function questionerStop(t, agentType, checklist, name) {
  const tpath = join(t.project, '.claude', 'state', `${name}.jsonl`);
  const report = `MODEL: m\nCHECKLIST: ${checklist}\nNEW: 0`;
  writeFileSync(
    tpath,
    [
      { type: 'user', message: { role: 'user', content: `Item x\nCHECKLIST: ${checklist}` } },
      { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: report }] } },
    ].map((l) => JSON.stringify(l)).join('\n') + '\n',
  );
  return hook(t, 'interview-record', { hook_event_name: 'SubagentStop', agent_type: agentType, agent_id: name, agent_transcript_path: tpath, last_assistant_message: report });
}
const interviewRuns = (t) => {
  try {
    return JSON.parse(readFileSync(join(t.project, '.claude', 'state', 'interview.json'), 'utf8')).runs;
  } catch {
    return [];
  }
};

// The fix doc that passes the specs → tests checks (test-kit.mjs › featureDoc).
const DOC = [
  '# Fix: x',
  '',
  '## Specifications',
  '**Acceptance criteria**',
  '- [ ] **AC-1** — does X · **No table:** fixture without examples · **Failure:** X does not happen',
  '',
  '## Interface',
  '- _(none)_',
  '',
  '## Sample questions',
  '- _(no entries)_',
  '',
  '## Published spec',
  '- https://claude.ai/public/artifacts/fixture-spec',
  '',
].join('\n');

test('the engine runs from the plugin cache: no .claude/hooks in the project, and `gated path` names the cache copy', () => {
  const t = install();
  const engine = join(t.cache, 'scripts');
  const p = run(t, 'gated', ['path']);
  assert.equal(p.status, 0, p.stderr);
  assert.equal(p.stdout.trim(), engine);
  assert.equal(run(t, 'gated', ['path', 'stryker-gate-options']).stdout.trim(), join(engine, 'stryker-gate-options.mjs'));
  assert.equal(run(t, 'gated', ['path', 'run-as-main.mjs']).stdout.trim(), join(engine, 'run-as-main.mjs'));
  for (const bad of ['../x', '.hidden', 'a/b']) assert.equal(run(t, 'gated', ['path', bad]).status, 64, bad);
  assert.equal(run(t, 'gated', ['path', 'no-such-module']).status, 66);
  assert.equal(run(t, 'gated', ['root']).stdout.trim(), t.cache);
  hook(t, 'session-marker', { hook_event_name: 'SessionStart' });
  assert.equal(run(t, 'gated', ['wf', 'start', 'x', 'fix']).status, 0);
  assert.ok(!existsSync(join(t.project, '.claude', 'hooks')), 'the project holds no engine');
  assert.ok(!existsSync(join(t.cache, '.claude')), 'nothing is written into the plugin cache');
});

test('gated dispatches a public tool to the cache copy with GATED_ENGINE set, and refuses private tools and unknown names', () => {
  const t = install();
  // `gated config check` runs scripts/config.mjs of the cache (no project config: the defaults).
  const check = run(t, 'gated', ['config', 'check']);
  assert.equal(check.status, 0, check.stderr);
  assert.match(check.stdout, /the defaults apply/);
  for (const tool of ['session-marker', 'guard-engine', 'bash-output-filter', 'plugin-root', 'nope', '../scripts/wf']) {
    const r = run(t, 'gated', [tool]);
    assert.equal(r.status, 64, tool);
    assert.match(r.stderr, /unknown or private tool/, tool);
  }
  assert.equal(run(t, 'gated', []).status, 64);
  // guard-engine: `gated path` is public; a private tool through gated is not.
  const bash = (c) => decision(hook(t, 'guard-engine', { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: c } }));
  assert.equal(bash('gated path stryker-gate-options'), 'allow');
  assert.equal(bash('gated session-marker'), 'deny');
  // The engine's path spelled through GATED_ENGINE or `gated path|root` counts as naming it: only readers may.
  assert.equal(bash('node "$(gated path interview-record)"'), 'deny');
  assert.equal(bash('node $GATED_ENGINE/interview-record.mjs < x.json'), 'deny');
  assert.equal(bash('node "${GATED_ENGINE}/answer-gate.mjs"'), 'deny');
  assert.equal(bash('node `gated root`/scripts/unlock-record.mjs'), 'deny');
  assert.equal(bash('p=$(gated path lock-restore); node "$p"'), 'deny');
  assert.equal(bash('cat "$(gated path wf)"'), 'allow');
  assert.equal(bash('grep -n deny $GATED_ENGINE/guard-stage.mjs'), 'allow');
});

test('session-marker exports GATED_ENGINE and cli/ on PATH through CLAUDE_ENV_FILE once; project code imports engine modules through it', () => {
  const t = install();
  const envFile = join(t.home, 'session.env');
  writeFileSync(envFile, 'export OTHER=1');
  for (let i = 0; i < 2; i++) {
    const r = run(t, 'node', [join(t.cache, 'scripts', 'session-marker.mjs')], { input: JSON.stringify({ cwd: t.project, session_id: 's-1', hook_event_name: 'SessionStart' }), env: { CLAUDE_ENV_FILE: envFile } });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, '', 'the hook prints nothing');
  }
  const text = readFileSync(envFile, 'utf8');
  assert.equal(text, `export OTHER=1\nexport GATED_ENGINE='${join(t.cache, 'scripts')}'\nexport PATH='${join(t.cache, 'cli')}':"$PATH"\n`, 'appended once, after what was there');
  const found = spawnSync('sh', ['-c', `. '${envFile}' && command -v gated`], { encoding: 'utf8' });
  assert.equal(found.stdout.trim(), join(t.cache, 'cli', 'gated'), 'a shell that sources the file runs the plugin\'s gated');

  // A project's stryker.config.mjs, written the way CUTOVER.md prescribes.
  mkdirSync(join(t.project, 'server'), { recursive: true });
  writeFileSync(
    join(t.project, 'server', 'stryker.config.mjs'),
    [
      "import { join } from 'node:path';",
      "import { pathToFileURL } from 'node:url';",
      'const engine = process.env.GATED_ENGINE;',
      "if (!engine) throw new Error('GATED_ENGINE is not set: run Stryker through `gated gate-mutate`');",
      "const { gateJestOptions, gateStrykerOptions, RUNNER_HEAP } = await import(pathToFileURL(join(engine, 'stryker-gate-options.mjs')).href);",
      'const gate = gateStrykerOptions(process.env);',
      "export default { concurrency: gate.concurrency, testRunnerNodeArgs: [RUNNER_HEAP], ...gateJestOptions(process.env) };",
      '',
    ].join('\n'),
  );
  // A project script that imports a small engine module the same way.
  mkdirSync(join(t.project, 'scripts'), { recursive: true });
  writeFileSync(
    join(t.project, 'scripts', 'tool.mjs'),
    "import { join } from 'node:path';\nimport { pathToFileURL } from 'node:url';\n" +
      "const { runAsMain } = await import(pathToFileURL(join(process.env.GATED_ENGINE, 'run-as-main.mjs')).href);\n" +
      "if (runAsMain(process.argv[1], import.meta.url)) console.log('main');\n",
  );
  // The Bash tool sources the env file before each command.
  const sh = (cmd) => run(t, 'bash', ['-c', `. ${JSON.stringify(envFile)} && ${cmd}`]);
  const cfg = sh(`node --input-type=module -e "const c = (await import('./server/stryker.config.mjs')).default; console.log(JSON.stringify(c))"`);
  assert.equal(cfg.status, 0, cfg.stderr);
  const c = JSON.parse(cfg.stdout);
  assert.equal(c.testRunner, 'gate-jest');
  assert.equal(c.testRunnerNodeArgs[0], '--max-old-space-size=1536');
  assert.ok(c.appendPlugins.some((p) => p === join(t.cache, 'scripts', 'stryker-jest-per-file.mjs')), 'the runner plugin is the cache copy');
  assert.equal(sh('node scripts/tool.mjs').stdout, 'main\n');
  // Without the variable the config fails loud instead of guessing a path.
  const bare = run(t, 'node', ['--input-type=module', '-e', "await import('./server/stryker.config.mjs')"]);
  assert.notEqual(bare.status, 0);
  assert.match(bare.stderr, /GATED_ENGINE is not set/);
});

test('interview-record counts only the plugin\'s spec-questioner (`gated-pipeline:spec-questioner`), never a project agent of the same bare name', () => {
  const t = install();
  hook(t, 'session-marker', { hook_event_name: 'SessionStart' });
  assert.equal(run(t, 'gated', ['wf', 'start', 'x', 'fix']).status, 0);
  questionerStop(t, 'spec-questioner', 'interview-scope', 'bare');
  questionerStop(t, 'other-plugin:spec-questioner', 'interview-scope', 'other');
  assert.deepEqual(interviewRuns(t), [], 'a bare or foreign spec-questioner is not the plugin\'s');
  questionerStop(t, 'gated-pipeline:spec-questioner', 'interview-scope', 'mine');
  const runs = interviewRuns(t);
  assert.equal(runs.length, 1);
  assert.equal(runs[0].checklist, 'interview-scope');
  assert.equal(runs[0].newCount, 0);
});

test('a dry item through cli/gated: wf start → interview (hook) → spec approved (hook) → stage tests', () => {
  const t = install();
  hook(t, 'session-marker', { hook_event_name: 'SessionStart' });
  const started = run(t, 'gated', ['wf', 'start', 'x', 'fix']);
  assert.equal(started.status, 0, started.stderr);
  const doc = started.json.artifacts.doc;
  writeFileSync(join(t.project, doc), DOC);
  // The question is refused until the interview is recorded.
  const early = run(t, 'gated', ['wf', 'spec-question']);
  assert.equal(early.status, 1);
  assert.match(early.stderr, /interview/);
  CHECKLISTS.forEach((c, i) => questionerStop(t, 'gated-pipeline:spec-questioner', c, `q${i}`));
  assert.equal(interviewRuns(t).length, 3);
  const q = run(t, 'gated', ['wf', 'spec-question']);
  assert.equal(q.status, 0, q.stderr);
  assert.equal(typeof q.json.question, 'string');
  // `stage tests` waits for the user's approval.
  const unapproved = run(t, 'gated', ['wf', 'stage', 'tests']);
  assert.equal(unapproved.status, 1);
  // The user answers the question; the PostToolUse hook records it.
  const answer = hook(t, 'answer-gate', {
    hook_event_name: 'PostToolUse',
    tool_name: 'AskUserQuestion',
    tool_input: { questions: [{ question: q.json.question, options: [{ label: q.json.approve }, { label: q.json.reject }] }] },
    tool_response: { answers: { [q.json.question]: q.json.approve } },
  });
  assert.equal(answer.status, 0, answer.stderr);
  const staged = run(t, 'gated', ['wf', 'stage', 'tests']);
  assert.equal(staged.status, 0, staged.stderr);
  const state = run(t, 'gated', ['wf', 'get']).json;
  assert.equal(state.stage, 'tests');
  assert.equal(state.pluginVersion, '0.5.13');
  assert.ok(!existsSync(join(t.project, '.claude', 'hooks')));
  // Every write stayed in the project: the item doc and the rows of the approved spec.
  const status = spawnSync('git', ['status', '--porcelain', '-uall'], { cwd: t.project, encoding: 'utf8' }).stdout;
  assert.deepEqual(status.trim().split('\n').map((l) => l.slice(3)).sort(), [doc, 'spec-rows/x.json'].sort());
});

test('gated hook-tests runs the project\'s own .claude/hooks tests in the vendored layout, over the project\'s content', () => {
  const t = install({ tests: true });
  const hooks = join(t.project, '.claude', 'hooks');
  mkdirSync(hooks, { recursive: true });
  writeFileSync(join(t.project, 'CLAUDE.md'), '# Projeto\nUse `gated wf`.\n');
  writeFileSync(join(t.project, '.claude', 'settings.json'), JSON.stringify({ env: { X: '1' }, permissions: { allow: ['Bash(gated *)', 'Bash(npm test)'] } }));
  // A test of the project's own: engine, kit and protocol by relative path, content from the repo root.
  writeFileSync(
    join(hooks, 'own-content.test.mjs'),
    [
      "import { test } from 'node:test';",
      "import assert from 'node:assert/strict';",
      "import { readFileSync, existsSync } from 'node:fs';",
      "import { join, dirname } from 'node:path';",
      "import { fileURLToPath } from 'node:url';",
      "import { spawnSync } from 'node:child_process';",
      "import { runAsMain } from './run-as-main.mjs';",
      "import { VENDORED } from './plugin-root.mjs';",
      "import { makeRepo } from './test-kit.mjs';",
      'const HOOKS = dirname(fileURLToPath(import.meta.url));',
      "const REPO = join(HOOKS, '..', '..');",
      "test('own: reads the project CLAUDE.md', () => assert.match(readFileSync(join(REPO, 'CLAUDE.md'), 'utf8'), /gated wf/));",
      "test('own: the engine beside it runs vendored', () => { assert.equal(VENDORED, true); assert.equal(typeof runAsMain, 'function'); });",
      "test('own: the protocol in its vendored place and form', () => assert.match(readFileSync(join(HOOKS, '..', 'skills', '_pipeline', 'pipeline.md'), 'utf8'), /\\.claude\\/hooks\\/wf\\.mjs/));",
      "test('own: a fixture repo from the kit carries the engine', () => assert.ok(existsSync(join(makeRepo(), '.claude', 'hooks', 'wf.mjs'))));",
      "test('own: GATED_ENGINE names the engine beside it', () => assert.equal(process.env.GATED_ENGINE, HOOKS));",
      "test('own: settings.json as vendored — the plugin hooks and one rule per tool', () => { const s = JSON.parse(readFileSync(join(REPO, '.claude', 'settings.json'), 'utf8')); assert.equal(s.env.X, '1'); assert.ok(s.permissions.allow.includes('Bash(node .claude/hooks/night-run.mjs *)')); assert.ok(s.permissions.allow.includes('Bash(npm test)')); assert.ok(!s.permissions.allow.includes('Bash(gated *)')); assert.ok(JSON.stringify(s.hooks).includes('$CLAUDE_PROJECT_DIR/.claude/hooks/guard-stage.mjs')); });",
      "test('own: a real checkout, clean, at a commit of its own', () => { const g = (...a) => spawnSync('git', a, { cwd: REPO, encoding: 'utf8' }).stdout.trim(); assert.equal(g('status', '--porcelain'), ''); assert.equal(g('ls-files', 'CLAUDE.md'), 'CLAUDE.md'); assert.equal(g('ls-files', '.claude/hooks/wf.mjs'), '.claude/hooks/wf.mjs'); });",
      '',
    ].join('\n'),
  );
  // A project file named like a plugin test file is the project's own: it runs whole.
  writeFileSync(
    join(hooks, 'auto-protocol.test.mjs'),
    [
      "import { test } from 'node:test';",
      "import assert from 'node:assert/strict';",
      "test('AC-49: the protocol says /hotfix is exempt from the specs stage', () => assert.ok(true));",
      "test('own: a second test of the same file', () => assert.ok(true));",
      '',
    ].join('\n'),
  );
  const r = run(t, 'gated', ['hook-tests', '--', '--test-reporter=tap']);
  const ok = [...r.stdout.matchAll(/^ok \d+ - (.+)$/gm)].map((m) => m[1]);
  const notOk = [...r.stdout.matchAll(/^not ok \d+ - (.+)$/gm)].map((m) => m[1]);
  assert.deepEqual(notOk, [], r.stdout + r.stderr);
  assert.equal(r.status, 0, r.stderr);
  for (const name of ['own: reads the project CLAUDE.md', 'own: settings.json as vendored — the plugin hooks and one rule per tool', 'own: a real checkout, clean, at a commit of its own', 'own: the engine beside it runs vendored', 'own: the protocol in its vendored place and form', 'own: a fixture repo from the kit carries the engine', 'own: GATED_ENGINE names the engine beside it', 'AC-49: the protocol says /hotfix is exempt from the specs stage', 'own: a second test of the same file'])
    assert.ok(ok.includes(name), `${name} ran and passed: ${r.stdout}`);
  // Nothing of the layout is left in the project.
  assert.deepEqual(readdirSync(hooks).sort(), ['auto-protocol.test.mjs', 'own-content.test.mjs']);
  assert.ok(!existsSync(join(t.project, '.claude', 'skills')));
  const trees = spawnSync('git', ['worktree', 'list', '--porcelain'], { cwd: t.project, encoding: 'utf8' }).stdout;
  assert.equal((trees.match(/^worktree /gm) ?? []).length, 1, `the mirror's worktree is removed: ${trees}`);
  // One file by name; a name the project lacks is refused.
  const one = run(t, 'gated', ['hook-tests', 'own-content.test.mjs', '--', '--test-reporter=tap']);
  assert.equal(one.status, 0, one.stderr);
  assert.match(one.stdout, /^# tests 7$/m);
  assert.equal(run(t, 'gated', ['hook-tests', 'nope.test.mjs']).status, 2);
});

test('gated node-options gate runs the option test from a plugin install (the mechanic step of a hooks change)', () => {
  const t = install({ tests: true });
  // The gate wants node 24.18.0 under HOME: a stand-in that reports it and runs this node.
  const bin = join(t.home, '.nvm', 'versions', 'node', 'v24.18.0', 'bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'node'), `#!/bin/sh\n[ "$1" = --version ] && { echo v24.18.0; exit 0; }\nexec "${process.execPath}" "$@"\n`);
  chmodSync(join(bin, 'node'), 0o755);
  const r = run(t, 'gated', ['node-options', 'gate']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, / pass [1-9]/);
  assert.match(r.stdout, / fail 0\n/);
});
