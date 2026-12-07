// Fix gate-mutate-stdout-truncated — the hooks that end from deep inside a guard
// or a CLI command. With process.exit the call never returned; with
// exitAfterFlush it returns while the output is still on its way, so these
// callers must stop by themselves: once the decision or the refusal is made,
// nothing after it runs (AC-4), and the exit codes and messages stay those of
// today (AC-8). Each case makes the output bigger than a pipe takes at once,
// so the wait — not the immediate exit — is what runs.
// Run: node --test .claude/hooks/exit-after-flush-callers.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { HOOKS, makeRepo, wf, write, featureDoc } from './test-kit.mjs';

const STACK = /Unhandled 'error'|EPIPE|^\s+at /m;
const tail = (s) => (s.length > 600 ? `…${s.slice(-600)}` : s);

function childEnv(extra = {}) {
  const env = { ...process.env, CLAUDE_CODE_SESSION_ID: 's-1', CLAUDE_CODE_CHILD_SESSION: '', ...extra };
  delete env.NODE_TEST_CONTEXT;
  delete env.HOOK_FLUSH_TIMEOUT_MS;
  return env;
}

// Runs node with both pipes read concurrently (a little slower than the
// writer, like a real consumer); killed after `limitMs`.
function runNode(args, { cwd, env, limitMs = 120000 } = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
    const got = { out: [], err: [] };
    for (const [stream, key] of [
      [child.stdout, 'out'],
      [child.stderr, 'err'],
    ]) {
      stream.on('data', (d) => {
        got[key].push(d);
        stream.pause();
        setTimeout(() => stream.resume(), 1);
      });
    }
    let killed = false;
    const timer = setTimeout(() => {
      killed = true;
      child.kill('SIGKILL');
    }, limitMs);
    child.once('close', (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal, killed, out: Buffer.concat(got.out).toString('utf8'), err: Buffer.concat(got.err).toString('utf8') });
    });
  });
}

// ---------------------------------------------------------------- state.mjs

test('AC-4: a guard whose deny() is still on its way stops there — no later check runs, one decision is printed, exit 0, no stack', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'eaf-deny-'));
  const PAD = 2_000_000;
  const files = { guard: join(dir, 'guard.mjs'), mark: join(dir, 'ran-after-deny'), pending: join(dir, 'pending') };
  writeFileSync(
    files.guard,
    [
      "import { writeFileSync } from 'node:fs';",
      'const { deny } = await import(process.env.STATE_URL);',
      "process.stdout.write('p'.repeat(Number(process.env.PAD)));",
      'writeFileSync(process.env.PENDING, String(process.stdout.writableLength));',
      "deny('first');",
      "writeFileSync(process.env.MARK, 'ran');",
      "deny('second');",
      '',
    ].join('\n')
  );
  const r = await runNode([files.guard], {
    cwd: dir,
    env: childEnv({ STATE_URL: pathToFileURL(join(HOOKS, 'state.mjs')).href, PAD, MARK: files.mark, PENDING: files.pending }),
  });
  assert.ok(Number(readFileSync(files.pending, 'utf8')) > 0, 'fixture: the decision is written behind output still on its way');
  assert.equal(r.killed, false, `the guard ended on its own: ${tail(r.err)}`);
  assert.equal(r.code, 0, `exit code; stderr: ${tail(r.err)}`);
  assert.equal(existsSync(files.mark), false, 'nothing after the decision ran');
  assert.equal(r.out.slice(0, PAD), 'p'.repeat(PAD), 'the output before the decision arrived whole');
  let decision = null;
  assert.doesNotThrow(() => (decision = JSON.parse(r.out.slice(PAD))), `one decision after it: ${tail(r.out.slice(PAD))}`);
  assert.equal(decision.hookSpecificOutput.permissionDecision, 'deny');
  assert.equal(decision.hookSpecificOutput.permissionDecisionReason, 'first', 'the first decision is the one printed');
  assert.doesNotMatch(r.err, STACK, 'no error stack');
  rmSync(dir, { recursive: true, force: true });
});

// ---------------------------------------------------------------------- wf

test('AC-4: a wf refusal still on its way stops wf — one refusal, exit 1, the item does not move', async () => {
  const root = makeRepo();
  const started = wf(root, ['start', 'x', 'fix']);
  assert.equal(started.status, 0, `fixture: wf start: ${started.stderr}`);
  // Every AC lacks its **Failure:** — the refusal lists them all: ~2 MB on stderr.
  const N = 200_000;
  write(root, started.json.artifacts.doc, featureDoc({ acs: Array.from({ length: N }, (_, i) => `- [ ] **AC-${i + 1}** — x`) }));
  const r = await runNode([join(root, '.claude', 'hooks', 'wf.mjs'), 'stage', 'tests'], { cwd: root, env: childEnv() });
  assert.equal(r.killed, false, 'wf ended on its own');
  assert.equal(r.code, 1, `exit code; stderr: ${tail(r.err)}`);
  assert.ok(r.err.length > 1_000_000, `fixture: the refusal is bigger than a pipe takes at once (${r.err.length} bytes)`);
  assert.match(r.err, /^wf: every AC names its failure mode/, 'the refusal of the first failing check');
  assert.equal((r.err.match(/^wf: /gm) ?? []).length, 1, `one refusal, nothing after it: ${tail(r.err)}`);
  assert.ok(r.err.endsWith(`AC-${N}\n`), 'the whole refusal arrived');
  assert.doesNotMatch(r.err, STACK, 'no error stack');
  assert.equal(wf(root, ['get']).json?.stage, 'specs', 'the item did not move');
  rmSync(root, { recursive: true, force: true });
});

// --------------------------------------------------------------- spec-rows

const TABLE_DOC = (contested = []) =>
  [
    '# Fix: x',
    '',
    '## Specifications',
    '**Acceptance criteria**',
    '',
    '- [ ] **AC-1** — does the thing · **Failure:** the thing does not happen',
    '',
    '  | ex | input | expected |',
    '  |---|---|---|',
    '  | a | 1 | 2 |',
    '',
    '## Interface',
    '- _(none)_',
    '',
    '## Sample questions',
    '- _(no entries)_',
    '',
    ...(contested.length ? ['## Contested rows', ...contested, ''] : []),
  ].join('\n');

test('AC-4 AC-8: spec-rows gen stops at its refusal, even one still on its way — exit 1, the reason on stderr, nothing on stdout, no rows file', async () => {
  const root = makeRepo();
  const rows = () => runNode([join(root, '.claude', 'hooks', 'spec-rows.mjs'), 'gen'], { cwd: root, env: childEnv() });

  const none = await rows();
  assert.equal(none.code, 1, `no active item: ${none.err}`);
  assert.equal(none.err, 'spec-rows: no active item with a doc in this tree\n');
  assert.equal(none.out, '', 'a refusal prints nothing on stdout');

  const started = wf(root, ['start', 'x', 'fix']);
  assert.equal(started.status, 0, `fixture: wf start: ${started.stderr}`);
  // Every contested row is unknown: the refusal names them all, ~2 MB on stderr.
  const UNKNOWN = 30_000;
  write(root, started.json.artifacts.doc, TABLE_DOC(Array.from({ length: UNKNOWN }, (_, i) => `- \`AC-1.z${i}\` — a row that does not exist`)));
  const contested = await rows();
  assert.equal(contested.code, 1, `contested rows that do not exist: ${tail(contested.err)}`);
  assert.ok(contested.err.length > 1_000_000, `fixture: the refusal is bigger than a pipe takes at once (${contested.err.length} bytes)`);
  assert.match(contested.err, /^spec-rows: ## Contested rows cites AC-1\.z0, /);
  assert.ok(contested.err.endsWith(`cites AC-1.z${UNKNOWN - 1}, a row that is not in the doc\n`), 'the whole refusal arrived');
  assert.equal(contested.out, '', 'a refusal prints nothing on stdout');
  assert.equal(existsSync(join(root, 'spec-rows', 'x.json')), false, 'a refusal writes nothing');

  write(root, started.json.artifacts.doc, TABLE_DOC());
  const written = await rows();
  assert.equal(written.code, 0, `control: gen writes the rows: ${written.err}`);
  assert.deepEqual(JSON.parse(written.out), { file: 'spec-rows/x.json', acs: 1, rows: 1, contested: 0 });
  rmSync(root, { recursive: true, force: true });
});
