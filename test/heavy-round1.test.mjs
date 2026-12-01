// Regressions from gate round 1 of fix heavy-step-queue: defects the judges
// reproduced after the ACs' own tests were green.
//   R1-1 (AC-42) a heavy step of a worktree nested under the main checkout
//        (<main>/.claude/worktrees/<w>) counted as the main checkout's own.
//   R1-2 (AC-13) SIGTERM during the first of two slot.run calls started the
//        second command as an orphan outside the queue.
//   R1-3 (AC-52) `heavy-slot.mjs run -- cmd | head -1` crashed the owner on
//        EPIPE: lost exit code, command left running untracked.
//   R1-4 (AC-16/AC-27) `wf.mjs round premutate` held gate-mutate's stderr
//        until exit, so the queue wait line never reached the caller.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync, readFileSync, existsSync, openSync, closeSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { mutationRepo, wf, write, featureDoc } from './test-kit.mjs';
import {
  HEAVY_LIB,
  scrubEnv,
  childEnv,
  tmp,
  sleep,
  alive,
  killAll,
  heavyLib,
  heldEntry,
  writeQueue,
  entriesOf,
  legacyItem,
} from './heavy-kit.mjs';

scrubEnv();
const kids = new Set();
const kid = (c) => (kids.add(c), c);
after(async () => {
  for (const c of kids) {
    try {
      c.kill('SIGKILL');
    } catch {
      /* gone */
    }
  }
  await killAll();
});

const gitEnv = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
const gitIn = (cwd, ...args) => execFileSync('git', args, { cwd, stdio: 'pipe', env: gitEnv });

test('heavy-step-queue R1-1 AC-42: a heavy step in a worktree nested under the main checkout is not the main checkout\'s', async () => {
  const { heavyStepRunning } = await heavyLib();
  const main = join(tmp('heavy-r1-nested-'), 'main');
  mkdirSync(join(main, '.claude', 'hooks'), { recursive: true });
  writeFileSync(join(main, '.claude', 'hooks', 'gate-mechanic.mjs'), 'setTimeout(() => {}, 120000);\n');
  writeFileSync(join(main, '.gitignore'), '.claude/worktrees/\n');
  gitIn(main, 'init', '-q');
  gitIn(main, 'add', '-A');
  gitIn(main, 'commit', '-qm', 'init');
  const nested = join(main, '.claude', 'worktrees', 'w');
  gitIn(main, 'worktree', 'add', '-q', nested, '-b', 'w');

  const step = kid(spawn(process.execPath, [join(nested, '.claude', 'hooks', 'gate-mechanic.mjs')], { cwd: nested, stdio: 'ignore' }));
  try {
    await sleep(300);
    assert.equal(heavyStepRunning(nested), true, 'the nested worktree sees its own step');
    assert.equal(heavyStepRunning(main), false, 'the main checkout must not see a step of a nested worktree');
  } finally {
    step.kill('SIGKILL');
  }
  // A step of the main checkout itself still counts for it.
  const own = kid(spawn(process.execPath, [join(main, '.claude', 'hooks', 'gate-mechanic.mjs')], { cwd: join(main, '.claude'), stdio: 'ignore' }));
  try {
    await sleep(300);
    assert.equal(heavyStepRunning(main), true, 'a step with cwd in a subdirectory of main counts for main');
    assert.equal(heavyStepRunning(nested), false, 'and not for the nested worktree');
  } finally {
    own.kill('SIGKILL');
  }
});

test('heavy-step-queue R1-2 AC-13: SIGTERM during the first of two slot.run calls never starts the second command', async () => {
  const d = tmp('heavy-r1-orphan-');
  const owner = join(d, 'owner.mjs');
  writeFileSync(
    owner,
    `import { withHeavySlot } from ${JSON.stringify(pathToFileURL(HEAVY_LIB).href)};
const d = ${JSON.stringify(d)};
await withHeavySlot('mechanic', async (slot) => {
  await slot.run('sh', ['-c', 'echo $$ > ' + d + '/cmd1; exec sleep 30']);
  await slot.run('sh', ['-c', 'echo $$ > ' + d + '/cmd2; exec sleep 30']);
}, { dir: d + '/q', root: d, pollMs: 20, killGraceMs: 300 });
`,
  );
  for (let i = 0; i < 3; i++) {
    for (const f of ['cmd1', 'cmd2']) if (existsSync(join(d, f))) writeFileSync(join(d, f), '');
    const p = kid(spawn(process.execPath, [owner], { env: childEnv(), stdio: 'ignore' }));
    const exited = new Promise((r) => p.once('exit', (c) => r(c)));
    for (let t = 0; t < 200 && !readIf(join(d, 'cmd1')); t++) await sleep(25);
    const pid1 = Number(readIf(join(d, 'cmd1')));
    assert.ok(pid1 > 0, 'cmd1 started');
    await sleep(100);
    p.kill('SIGTERM');
    assert.equal(await exited, 143);
    await sleep(1200);
    const pid2 = Number(readIf(join(d, 'cmd2')) || 0);
    if (pid2 && alive(pid2)) process.kill(pid2, 'SIGKILL');
    assert.equal(pid2, 0, `run #${i}: cmd2 started after SIGTERM (pid ${pid2})`);
    assert.equal(alive(pid1), false, 'cmd1 is ended');
    assert.deepEqual(entriesOf(join(d, 'q')), [], 'the entry is gone');
  }
});

function readIf(path) {
  try {
    return readFileSync(path, 'utf8').trim();
  } catch {
    return '';
  }
}

test('heavy-step-queue R1-3 AC-52: `heavy-slot.mjs run -- cmd | head -1` keeps the command\'s exit code, releases the entry and ends the command', async () => {
  const d = tmp('heavy-r1-epipe-');
  const cmd = join(d, 'quiet.sh');
  writeFileSync(cmd, `#!/bin/sh\necho "$$" > "${d}/cmd.pid"\necho "line 1"; sleep 0.3; echo "line 2"\nsleep 2\nexit 7\n`, { mode: 0o755 });
  const script = `( node ${JSON.stringify(HEAVY_LIB)} run -- ${JSON.stringify(cmd)} 2>${JSON.stringify(join(d, 'owner.err'))}; echo "$?" > ${JSON.stringify(join(d, 'owner.exit'))} ) | head -1`;
  const sh = kid(spawn('sh', ['-c', script], { env: childEnv({ HEAVY_SLOT_DIR: join(d, 'q') }), stdio: ['ignore', 'pipe', 'ignore'] }));
  let first = '';
  sh.stdout.on('data', (b) => (first += b));
  for (let t = 0; t < 400 && !readIf(join(d, 'owner.exit')); t++) await sleep(25);
  const pid = Number(readIf(join(d, 'cmd.pid')));
  const code = readIf(join(d, 'owner.exit'));
  if (pid && alive(pid)) process.kill(pid, 'SIGKILL');
  assert.equal(first.trim(), 'line 1');
  assert.equal(code, '7', `owner exit ${code}; stderr: ${readIf(join(d, 'owner.err'))}`);
  assert.equal(alive(pid), false, 'the command is not left running');
  assert.deepEqual(entriesOf(join(d, 'q')), [], 'the entry is released');
});

test('heavy-step-queue R1-4 AC-16 AC-27: `wf.mjs round premutate` streams the queue wait line while it waits', async () => {
  const FAKE =
    "import { mkdirSync, writeFileSync } from 'node:fs'; mkdirSync('reports/mutation', { recursive: true }); writeFileSync('reports/mutation/mutation.json', JSON.stringify({ files: {} }));\n";
  const root = mutationRepo({ 'fake-stryker.mjs': FAKE, 'server/src/a.ts': 'export const a = 1;\n', 'server/src/a.spec.ts': "it('a', () => {});\n" });
  const env = { GATE_STRYKER_CMD: join(root, 'fake-stryker.mjs') };
  const s = wf(root, ['start', 'x', 'fix', 'auto'], env);
  legacyItem(root);
  write(root, s.json.artifacts.doc, featureDoc({ extra: '**Mutantes de spec:** não\n' }));
  wf(root, ['stage', 'tests'], env);
  const impl = wf(root, ['stage', 'implementation', '--no-red-check', 'fixture'], env);
  assert.equal(impl.status, 0, `fixture reaches implementation: ${impl.stderr}`);
  write(root, 'server/src/a.ts', 'export const a = 1;\nexport const z = 2;\n');
  const dir = tmp('heavy-r1-premutate-q-');
  writeQueue(dir, [heldEntry({ seq: 1, worktree: '/x/other-wt', kind: 'mechanic' }).e, heldEntry({ seq: 2, worktree: '/x/other-wt', kind: 'mutate' }).e], 2);
  const out = join(tmp('heavy-r1-premutate-out-'), 'out');
  const fd = openSync(out, 'w');
  const child = kid(
    spawn(process.execPath, [join(root, '.claude/hooks/wf.mjs'), 'round', 'premutate'], {
      cwd: root,
      stdio: ['ignore', fd, fd],
      detached: true,
      env: childEnv({ CLAUDE_CODE_SESSION_ID: 's-1', GATE_STRYKER_CMD: join(root, 'fake-stryker.mjs'), HEAVY_SLOT_DIR: dir }),
    }),
  );
  closeSync(fd);
  try {
    let content = '';
    for (let t = 0; t < 40 && !/heavy: #1 in queue/.test(content); t++) {
      await sleep(250);
      content = readFileSync(out, 'utf8');
    }
    assert.equal(child.exitCode, null, 'premutate is still waiting');
    assert.match(content, /heavy: #1 in queue, behind other-wt/, `output after waiting: ${JSON.stringify(content)}`);
  } finally {
    try {
      process.kill(-child.pid, 'SIGTERM');
    } catch {
      /* gone */
    }
  }
});
