// Shared helpers for the token-cut suites (feature token-cut-stage-session-slices-effort):
// the Bash output cap (token-cut-cap.test.mjs) and the runs that follow it.
// It holds no test of its own; the `.test.mjs` suffix keeps it out of the hook
// modules test-kit copies into every fixture repo.
import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeRepo } from './test-kit.mjs';
import { track, scratch } from './token-diet-kit.test.mjs';

// An inherited FULL_OUTPUT=1 would turn the cap off for the suites and for the
// filter they call in-process; a test that needs it sets and unsets it itself.
delete process.env.FULL_OUTPUT;

export const SLUG = 'token-cut-stage-session-slices-effort';
export const CAP_MARK = 'bash-output-filter:cap';

// A fixture tree root (git repo with the hook modules). `marker: true` makes
// its test-output.mjs carry the cap marker, `false` strips it.
export function capRoot({ marker = true, files = {} } = {}) {
  const root = track(makeRepo(files));
  const to = join(root, '.claude', 'hooks', 'test-output.mjs');
  if (marker) appendFileSync(to, `\n// ${CAP_MARK}\n`);
  else writeFileSync(to, '// no cap here\n');
  return root;
}

// A directory that is not a tree root (no marker).
export const plainDir = () => scratch('token-cut-plain-');

// The hook payload Claude Code sends to PreToolUse(Bash).
export function hookInput(command, { root, sessionId = 's-1', agentId, background, tool = 'Bash', extra = {} } = {}) {
  const tool_input = { command, ...extra };
  if (background !== undefined) tool_input.run_in_background = background;
  const input = { session_id: sessionId, hook_event_name: 'PreToolUse', tool_name: tool, tool_input, cwd: root };
  if (agentId) input.agent_id = agentId;
  return input;
}

// The literal wrapper of AC-12 / R-4.
export const wrapCap = (b) => `{ ( ${b}\n); printf '\\n@@bash-cap-exit:%d\\n' "$?"; } 2>&1 | node .claude/hooks/test-output.mjs cap`;

// Env of a child: no FULL_OUTPUT, a session id.
export const cleanEnv = (extra = {}) => {
  const e = { ...process.env, CLAUDE_CODE_SESSION_ID: 's-1', ...extra };
  delete e.FULL_OUTPUT;
  return e;
};

// Run a hook script of the fixture with `stdin` text.
export function runFilter(root, stdin, script = 'bash-output-filter.mjs') {
  const r = spawnSync('node', [join(root, '.claude', 'hooks', script)], { cwd: root, input: stdin, encoding: 'utf8', env: cleanEnv() });
  let json = null;
  try {
    json = JSON.parse(r.stdout);
  } catch {
    /* not JSON */
  }
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '', json };
}

// Run a command in `shell` (bash | zsh) with cwd root; stdout as a decoded string.
export function runShell(root, shell, command, env = {}) {
  const r = spawnSync(shell, ['-c', command], { cwd: root, env: cleanEnv(env), maxBuffer: 64 * 1024 * 1024 });
  return { status: r.status, stdout: Buffer.from(r.stdout ?? '').toString('utf8'), stderr: Buffer.from(r.stderr ?? '').toString('utf8') };
}

// Write a file under root and return its absolute path.
export function put(root, rel, content) {
  const abs = join(root, rel);
  mkdirSync(join(abs, '..'), { recursive: true });
  writeFileSync(abs, content);
  return abs;
}

// The cut note of a visible output: { head, note, tail } or null (no cut).
export function splitNote(visible) {
  const m = /\[output cut: [^\n]*\]/.exec(visible);
  if (!m) return null;
  return { head: visible.slice(0, m.index), note: m[0], tail: visible.slice(m.index + m[0].length) };
}
