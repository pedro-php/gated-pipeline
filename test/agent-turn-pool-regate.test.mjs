// Fix: agent-turn-pool-regate — the hooks suite passes with any MEMORY.md on
// the machine: pl-docs.test.mjs never reads homedir() nor the user's MEMORY.md.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/agent-turn-pool-regate.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { withoutTestReporter } from './red-check.mjs';

const HOOKS = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HOOKS, '..', '..');
const PL_DOCS = join(HOOKS, 'pl-docs.test.mjs');

// A synthetic MEMORY.md that breaks every rule the old PL-29 case measured:
// over 8 KB, carries `NÃO pushado`, and has no entregues.md beside it.
function syntheticMemory() {
  const lines = ['# Memory', '', '- [turn-pool](x.md) NÃO pushado · janela do premutate pós-merge'];
  while (lines.join('\n').length <= 9000) lines.push(`- [lesson ${lines.length}](lesson-${lines.length}.md) — padding line for size`);
  return lines.join('\n') + '\n';
}

test('AC-1: pl-docs.test.mjs exits 0 with an oversized MEMORY.md (NÃO pushado, no entregues.md) under HOME', () => {
  const home = mkdtempSync(join(tmpdir(), 'regate-home-'));
  try {
    const memDir = join(home, '.claude', 'projects', '-home-user-projects-acme', 'memory');
    mkdirSync(memDir, { recursive: true });
    const mem = syntheticMemory();
    writeFileSync(join(memDir, 'MEMORY.md'), mem);
    assert.ok(Buffer.byteLength(mem) > 8 * 1024, 'fixture MEMORY.md must exceed 8 KB');
    assert.equal(existsSync(join(memDir, 'entregues.md')), false);

    // The gate sets NODE_OPTIONS=--test-reporter=tap; with our argv reporter
    // the child would get two and refuse to start.
    const env = { ...withoutTestReporter(process.env), HOME: home };
    delete env.NODE_TEST_CONTEXT;
    const r = spawnSync(process.execPath, ['--test', '--test-reporter=tap', PL_DOCS], { cwd: ROOT, env, encoding: 'utf8' });
    // Only the child's counts and top-level failing titles go in the message:
    // its raw TAP would nest YAML (`name:` lines, error words) into ours.
    const out = String(r.stdout);
    const pass = Number((/^# pass (\d+)/m.exec(out) ?? [])[1]);
    const fail = Number((/^# fail (\d+)/m.exec(out) ?? [])[1]);
    const failing = [...out.matchAll(/^not ok \d+ - (.*)$/gm)].map((m) => m[1].replace(/[^\w .:()-]/g, ''));
    const summary = `child pass=${pass} fail=${fail} exit=${r.status} failing=[${failing.join(' | ')}]`;
    assert.equal(fail, 0, `pl-docs.test.mjs must report fail 0: ${summary}`);
    assert.ok(pass >= 1, `pl-docs.test.mjs must report pass >= 1: ${summary}`);
    assert.equal(r.status, 0, `pl-docs.test.mjs must exit 0: ${summary}`);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('AC-1: pl-docs.test.mjs text reads neither homedir( nor MEMORY.md', () => {
  const text = readFileSync(PL_DOCS, 'utf8');
  assert.equal(text.includes('homedir('), false, 'pl-docs.test.mjs must not call homedir(');
  assert.equal(text.includes('MEMORY.md'), false, 'pl-docs.test.mjs must not mention MEMORY.md');
});
