// Fix heavy-queue-hotfix-priority-preempt — what the owner of a victim does
// when it sees a preemption request (AC-9) and the exit-75 rule (R-5).
// The request is written by the test (editQueue, under the queue's mutex) on
// behalf of a live waiting requester fixture, so these rows pin the victim's
// side alone; the requester's side is heavy-preempt-request.test.mjs.
// Run: node --test .claude/hooks/heavy-preempt-owner-exit.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { statSync } from 'node:fs';
import { scrubEnv, tmp, join, existsSync, writeFileSync, entriesOf, gitRepo, sleep, killAll, heldEntry, writeConfig } from './heavy-kit.mjs';
import {
  specRows,
  ticks,
  editQueue,
  requestPreempt,
  waitingRequester,
  spawnPreemptOwner,
  spawnCli,
  until,
  killAllPreempt,
  ticketList,
  readQueueFile,
  sleepCmd,
  readPid,
  alivePid,
  trackPid,
  within,
} from './heavy-preempt-kit.mjs';

scrubEnv();
after(async () => {
  await killAllPreempt();
  await killAll();
});

const PREEMPTED = /heavy: preempted/;
const lines = (s) => s.split('\n').filter(Boolean);

// The requester column → the fixture that asks (or a plain id / null).
function requesterOf(cell) {
  const t = cell.trim();
  if (/^nenhum$/.test(t)) return { none: true };
  if (/^id que não está na fila$/.test(t)) return { ghost: true };
  if (/^id de uma entrada `running`$/.test(t)) return { running: true };
  const m = /^H vivo esperando, (.*)$/.exec(t);
  if (!m) throw new Error(`AC-9: no setup for requester "${cell}"`);
  const what = m[1];
  let x;
  if ((x = /^`branch` `([^`]+)`$/.exec(what))) return { over: { branch: x[1] } };
  if ((x = /^`branch` `([^`]+)` seguido de (\d+) letras `(\w)`$/.exec(what))) return { over: { branch: x[1] + x[3].repeat(Number(x[2])) } };
  if ((x = /^HEAD destacado, worktree `([^`]+)`$/.exec(what))) return { over: { branch: null, worktree: `/x/${x[1]}` } };
  if ((x = /^HEAD destacado, pasta com quebra de linha entre `(\w+)` e `(\w+)`$/.exec(what))) return { over: { branch: null, worktree: `/x/${x[1]}\n${x[2]}` } };
  throw new Error(`AC-9: no setup for requester "${cell}"`);
}

// The expected stderr cell → { line } (exact line) or { none } (no preemption line).
function stderrOf(cell) {
  const t = cell.trim();
  if (/^sem `heavy: preempted`$/.test(t)) return { none: true };
  const m = /^`([^`]+)` \+ (\d+) letras `(\w)` \+ `([^`]+)`$/.exec(t);
  if (m) return { line: m[1] + m[3].repeat(Number(m[2])) + m[4] };
  const t2 = ticks(t);
  if (t2.length === 1) return { line: t2[0] };
  throw new Error(`AC-9: no setup for stderr "${cell}"`);
}

// Writes the row's request on `victimId`. Returns the time it was written.
async function ask(dir, victimId, who) {
  if (who.none) return null;
  if (who.ghost) {
    await editQueue(dir, (q) => {
      q.entries.find((e) => e.id === victimId).preemptBy = { id: 'ghost-requester', branch: 'fix/ghost', at: new Date().toISOString() };
    });
    return Date.now();
  }
  if (who.running) {
    const r = heldEntry({ id: 'running-requester', state: 'running', lane: 'hotfix', hotfixKind: 'incident', branch: 'fix/run', worktree: '/x/wt-run' });
    await editQueue(dir, (q) => {
      q.entries.push(r.e);
      q.entries.find((e) => e.id === victimId).preemptBy = { id: r.e.id, branch: 'fix/run', at: new Date().toISOString() };
    });
    return Date.now();
  }
  const h = waitingRequester(who.over);
  await requestPreempt(dir, victimId, h.e);
  return Date.now();
}

// ---------------------------------------------------------------------- AC-9

for (const row of specRows('heavy-queue-hotfix-priority-preempt', 'AC-9')) {
  test(`AC-9.${row.ex}: ${row['dono da vítima']}, request seen ${row['quando o pedido é visto']}, requester ${row.requerente} → exit ${row['esperado: exit']}, stderr ${row['esperado: stderr']}, then ${row['esperado: depois']}`, async () => {
    const owner = row['dono da vítima'];
    const when = row['quando o pedido é visto'];
    const who = requesterOf(row.requerente);
    const wantErr = stderrOf(row['esperado: stderr']);
    const dir = tmp('heavy-ox9-');
    const ctl = tmp('heavy-ox9-ctl-');
    const root = gitRepo('wt-victim9');
    const pidFile = join(ctl, 'cmd.pid');
    const second = join(ctl, 'second-ran');
    const marker = join(ctl, 'finally-marker');
    const hold = join(ctl, 'hold');
    const base = { HEAVY_SLOT_DIR: dir, HEAVY_SLOTS: '1' };
    let o;
    let cmdPid = null;
    let victimId = null;

    const cli = /^`heavy-slot\.mjs run -- (.+)`$/.exec(owner.trim());
    if (cli) {
      const args = cli[1] === 'sleep 300' ? ['sleep', '300'] : cli[1] === 'sh -c "exit 75"' ? ['sh', '-c', 'exit 75'] : null;
      if (!args) throw new Error(`AC-9.${row.ex}: no setup for "${owner}"`);
      o = spawnCli('victim', ['run', '--', ...args], { cwd: root, env: base });
      if (args[0] === 'sleep') {
        const mine = await until(() => entriesOf(dir).find((e) => e.pid === o.pid && e.pgid), { owners: [o], what: 'the command started' });
        victimId = mine.id;
        cmdPid = mine.pgid;
        trackPid(cmdPid);
      }
    } else {
      const kit = /^`withHeavySlot\('(run|mechanic|mutate)'\)` do kit/.exec(owner.trim());
      if (!kit) throw new Error(`AC-9.${row.ex}: no setup for "${owner}"`);
      const env = { ...base, OWNER_KIND: kit[1], OWNER_OPTS: JSON.stringify({ slots: 1 }) };
      const touchSecond = { cmd: 'sh', args: ['-c', `touch '${second}'`] };
      let runs;
      if (/com 2 comandos/.test(owner)) runs = [sleepCmd(pidFile), touchSecond];
      else if (/fn em JS por 2 s e depois um 2º comando/.test(owner)) runs = [{ cmd: 'true' }, { waitMs: 2000 }, touchSecond];
      else if (/`HEAVY_SLOT_KILL_GRACE_MS` 300/.test(owner)) {
        env.HEAVY_SLOT_KILL_GRACE_MS = '300';
        runs = [sleepCmd(pidFile, { ignoreTerm: true })];
      } else if (/comando `sleep 2`/.test(owner)) runs = [sleepCmd(pidFile, { seconds: 2 })];
      else if (/1 comando, fn segura em `OWNER_HOLD` depois dele/.test(owner)) {
        runs = [{ cmd: 'true' }];
        env.OWNER_HOLD = hold;
      } else runs = [sleepCmd(pidFile)];
      if (/`finally` que grava um arquivo marcador/.test(owner)) env.OWNER_FINALLY = marker;
      env.OWNER_RUNS = JSON.stringify(runs);
      o = spawnPreemptOwner('victim', { cwd: root, env });
      const start = await until(() => o.ev('start'), { owners: [o], what: 'the victim holds the slot' });
      victimId = start.id;
      if (/entre os comandos/.test(when) || /depois do último `slot\.run`/.test(when)) {
        await until(() => o.ev('ran'), { owners: [o], what: 'the first command ran' });
      } else {
        cmdPid = await until(() => readPid(pidFile), { owners: [o], what: 'the command is running' });
        trackPid(cmdPid);
      }
    }

    const askedAt = await ask(dir, victimId, who);
    if (/`\{"preemptGraceMinutes":0\}` gravado depois do pedido/.test(when)) writeConfig(dir, { preemptGraceMinutes: 0 });

    const after = row['esperado: depois'];
    if (/`preemptBy` removido em até 1 s/.test(after)) {
      await until(() => !(readQueueFile(dir)?.entries ?? []).some((e) => e.id === victimId && e.preemptBy), {
        timeout: 1000,
        every: 10,
        what: 'the invalid request removed within 1 s',
      });
    }
    let deadAt = null;
    if (cmdPid) {
      (async () => {
        while (alivePid(cmdPid)) await sleep(10);
        deadAt = Date.now();
      })();
    }
    if (/depois do último `slot\.run`/.test(when)) {
      await sleep(400); // 10 polls of the owner with the request on disk
      writeFileSync(hold, '');
    }
    const exited = await within(o.exited, 8000);
    assert.ok(exited, `the owner exits (stderr: ${o.stderr()})`);
    assert.equal(o.code, Number(row['esperado: exit']), `exit code; stderr: ${o.stderr()}`);
    if (wantErr.none) assert.doesNotMatch(o.stderr(), PREEMPTED);
    else {
      assert.ok(lines(o.stderr()).includes(wantErr.line), `stderr has the line ${JSON.stringify(wantErr.line)}: ${JSON.stringify(o.stderr())}`);
    }

    for (const clause of after.split('; ')) {
      const c = clause.trim();
      if (/^`sleep` morto$/.test(c)) {
        await until(() => !alivePid(cmdPid), { timeout: 4000, what: 'the command killed' });
      } else if (/^2º comando não começa$|^o 2º comando não começa$/.test(c)) {
        assert.ok(!existsSync(second), 'the 2nd command never started');
      } else if (/^log do dono sem `done` nem `error`$/.test(c)) {
        assert.equal(o.ev('done'), undefined, `withHeavySlot never returned: ${JSON.stringify(o.log())}`);
        assert.equal(o.ev('error'), undefined, `withHeavySlot never threw: ${JSON.stringify(o.log())}`);
      } else if (/^comando morto entre 300 ms e 3,3 s depois do pedido$/.test(c)) {
        await until(() => deadAt, { timeout: 5000, what: 'the command dies' });
        const ms = deadAt - askedAt;
        assert.ok(ms >= 300 && ms <= 3300, `the command died ${ms} ms after the request`);
      } else if (/^marcador gravado antes do exit$/.test(c)) {
        assert.ok(existsSync(marker), 'the closure finally ran');
        assert.ok(statSync(marker).mtimeMs <= o.exitAt + 5, 'written before the exit');
      } else if (/^`preemptBy` removido em até 1 s$/.test(c)) {
        /* waited above */
      } else if (/^nenhum ticket$/.test(c)) {
        assert.deepEqual(ticketList(dir), [], 'no ticket');
      } else if (/^entrada removida na liberação$/.test(c)) {
        assert.ok(!entriesOf(dir).some((e) => e.id === victimId), 'the entry is gone');
      } else if (/^uma só linha$/.test(c)) {
        const hit = lines(o.stderr()).filter((l) => l.startsWith('heavy: preempted by hotfix'));
        assert.equal(hit.length, 1, `one preemption line: ${JSON.stringify(o.stderr())}`);
        assert.equal(hit[0], wantErr.line, 'the whole name on that one line');
      } else throw new Error(`AC-9.${row.ex}: no check for "${c}"`);
    }
  });
}

// ----------------------------------------------------------------------- R-5

test('R-5: after a valid request seen with no command running, every later slot.run is refused (`heavy: preempted`) and starts nothing; the owner exits 75 and withHeavySlot neither returns nor throws', async () => {
  const dir = tmp('heavy-ox-r5-');
  const ctl = tmp('heavy-ox-r5-ctl-');
  const root = gitRepo('wt-r5');
  const go = join(ctl, 'go');
  const markers = [join(ctl, 'one'), join(ctl, 'two')];
  const o = spawnPreemptOwner('r5', {
    cwd: root,
    env: {
      HEAVY_SLOT_DIR: dir,
      HEAVY_SLOTS: '1',
      OWNER_OPTS: JSON.stringify({ slots: 1 }),
      OWNER_RUNS: JSON.stringify([
        { waitFile: go },
        { cmd: 'sh', args: ['-c', `touch '${markers[0]}'`], catch: true },
        { cmd: 'sh', args: ['-c', `touch '${markers[1]}'`], catch: true },
      ]),
    },
  });
  const start = await until(() => o.ev('start'), { owners: [o], what: 'the owner holds the slot' });
  const h = waitingRequester();
  await requestPreempt(dir, start.id, h.e);
  await sleep(400); // the owner polls the request while fn waits in JS
  writeFileSync(go, '');
  const exited = await within(o.exited, 10000);
  assert.ok(exited, `the owner exits: ${o.stderr()}`);
  assert.equal(o.code, 75, `exit 75 (a slot.run was refused because of the request): ${o.stderr()}`);
  const refused = o.evs('refused');
  assert.equal(refused.length, 2, `both slot.run refused: ${JSON.stringify(o.log())}`);
  for (const r of refused) assert.match(r.message, PREEMPTED);
  for (const m of markers) assert.ok(!existsSync(m), 'no command started after the request');
  assert.equal(o.ev('done'), undefined, 'withHeavySlot did not return');
  assert.equal(o.ev('error'), undefined, 'withHeavySlot did not throw');
});

test('R-5: a command that exits 75 by itself, with no request, is just a result — the kit owner returns normally and exits 0', async () => {
  const dir = tmp('heavy-ox-r5b-');
  const root = gitRepo('wt-r5b');
  const o = spawnPreemptOwner('r5b', {
    cwd: root,
    env: { HEAVY_SLOT_DIR: dir, HEAVY_SLOTS: '1', OWNER_RUNS: JSON.stringify([{ cmd: 'sh', args: ['-c', 'exit 75'] }]) },
  });
  await o.exited;
  assert.equal(o.ev('ran')?.res?.status, 75, `the command's own code: ${JSON.stringify(o.log())}`);
  assert.ok(o.ev('done'), `withHeavySlot returned: ${o.stderr()}`);
  assert.equal(o.code, 0);
  assert.doesNotMatch(o.stderr(), PREEMPTED);
  assert.deepEqual(ticketList(dir), []);
  // Control for the pair above: a request seen after the last slot.run never turns into 75.
  const dir2 = tmp('heavy-ox-r5c-');
  const ctl = tmp('heavy-ox-r5c-ctl-');
  const hold = join(ctl, 'hold');
  const p = spawnPreemptOwner('r5c', {
    cwd: gitRepo('wt-r5c'),
    env: { HEAVY_SLOT_DIR: dir2, HEAVY_SLOTS: '1', OWNER_HOLD: hold, OWNER_RUNS: JSON.stringify([{ cmd: 'true' }]) },
  });
  const start = await until(() => p.ev('ran') && p.ev('start'), { owners: [p], what: 'the last slot.run done' });
  await requestPreempt(dir2, start.id, waitingRequester().e);
  await sleep(400);
  writeFileSync(hold, '');
  await p.exited;
  assert.equal(p.code, 0, `finished work wins: ${p.stderr()}`);
  assert.ok(p.ev('done'));
  assert.deepEqual(ticketList(dir2), []);
});
