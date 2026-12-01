// Fix heavy-queue-hotfix-priority-preempt — the requester's side (AC-8): the
// owner of a waiting hotfix entry writes `preemptBy` on the victim and
// `preemptRequestedAt` on itself, with the grace of opts.preemptGraceMs or of
// the config. Victims and requesters are real owners (the kit's withHeavySlot
// or `heavy-slot.mjs run --`); the proof of the choice is the ticket whose
// `by` is the requester's id.
//
// The victim's `sleep 300` ignores SIGTERM and its owner waits 1.5 s before
// SIGKILL: that keeps the request on disk long enough for the test to read the
// requester's `preemptRequestedAt` (the victim still dies, by SIGKILL).
// Run: node --test .claude/hooks/heavy-preempt-request.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { scrubEnv, tmp, join, entriesOf, sleep, killAll, heldEntry, writeConfig } from './heavy-kit.mjs';
import {
  specRows,
  ticks,
  durationMs,
  editQueue,
  stateRepo,
  setState,
  spawnPreemptOwner,
  spawnCli,
  until,
  observe,
  watchQueue,
  killAllPreempt,
  ticketList,
  readQueueFile,
  sleepCmd,
  readPid,
  alivePid,
  trackPid,
  FIX_STATE,
  HOTFIX_INCIDENT,
  HOTFIX_SMALL,
} from './heavy-preempt-kit.mjs';

scrubEnv();
after(async () => {
  await killAllPreempt();
  await killAll();
});

// The requester column → [{ name, how: 'kit'|'cli', state, branch, sameWorktree }].
function requestersOf(cell) {
  const t = cell.trim();
  if (/^S hotfix `small` e N normal esperando, kit; S chegou depois de N$/.test(t)) {
    return [
      { name: 'N', how: 'kit', state: FIX_STATE },
      { name: 'S', how: 'kit', state: HOTFIX_SMALL },
    ];
  }
  const m = /^([A-Z]) (hotfix `small`|hotfix|normal)(?: \(`([^`]+)`\))?(?:,? via `heavy-slot\.mjs run --`|, kit)(, worktree W)?(?: \(par da linha \w\))?$/.exec(t);
  if (!m) throw new Error(`AC-8: no setup for requester "${cell}"`);
  const state = m[2] === 'normal' ? FIX_STATE : m[2] === 'hotfix' ? HOTFIX_INCIDENT : HOTFIX_SMALL;
  return [{ name: m[1], how: /via `heavy-slot\.mjs run --`/.test(t) ? 'cli' : 'kit', state, branch: m[3] ?? 'fix/hot-a', sameWorktree: Boolean(m[4]) }];
}

// The grace column → { opts } (kit opts.preemptGraceMs) or { config } (file) or {}.
function graceOf(cell) {
  const t = cell.trim();
  let m;
  if ((m = /^`preemptGraceMs` (\d+)$/.exec(t))) return { opts: Number(m[1]) };
  if (/^sem config/.test(t)) return {};
  const tk = ticks(t);
  if (tk.length === 1) return { config: JSON.parse(tk[0]) };
  throw new Error(`AC-8: no setup for grace "${cell}"`);
}

// The running column → { victims: [{ name, state }], fixture, slots, sameWorktree }.
function runningOf(cell) {
  const t = cell.trim();
  if (/^X fixture sem `lane`, dono vivo$/.test(t)) return { victims: [], fixture: true, slots: 1 };
  if (/^V1 normal iniciado antes · V2 normal iniciado depois \(slots 2\)$/.test(t)) {
    return { victims: [{ name: 'V1', state: FIX_STATE }, { name: 'V2', state: FIX_STATE }], slots: 2 };
  }
  const m = /^(V|H0) (normal|hotfix), kit(, `sleep 300`)?(, mesma worktree W)?(; slots (\d+))?$/.exec(t);
  if (!m) throw new Error(`AC-8: no setup for running "${cell}"`);
  return {
    victims: [{ name: m[1], state: m[2] === 'normal' ? FIX_STATE : HOTFIX_INCIDENT }],
    slots: m[6] ? Number(m[6]) : 1,
    sameWorktree: Boolean(m[4]),
  };
}

// The action column → { rewriteMs, observe, endVictim }.
function actionOf(cell) {
  const t = cell.trim();
  const out = { observe: /observa 2 s/.test(t), endVictim: /o teste encerra V/.test(t), rewriteMs: null };
  const m = /`enqueuedAt`(?: de H)? reescrito para (\d+ (?:s|min|h)) atrás/.exec(t);
  if (m) out.rewriteMs = durationMs(m[1]);
  if (!out.observe && !out.endVictim && out.rewriteMs === null && t !== '—') throw new Error(`AC-8: no setup for action "${cell}"`);
  return out;
}

for (const row of specRows('heavy-queue-hotfix-priority-preempt', 'AC-8')) {
  test(`AC-8.${row.ex}: requester ${row.requerente}, grace ${row['graça']}, running ${row.rodando}, action ${row['ação do teste']} → victim ${row['esperado: vítima']}, preemptRequestedAt ${row['esperado: `preemptRequestedAt` do requerente']}`, async () => {
    const reqs = requestersOf(row.requerente);
    const grace = graceOf(row['graça']);
    const run = runningOf(row.rodando);
    const action = actionOf(row['ação do teste']);
    const dir = tmp('heavy-rq8-');
    const ctl = tmp('heavy-rq8-ctl-');
    if (grace.config) writeConfig(dir, grace.config);
    const env = { HEAVY_SLOT_DIR: dir, HEAVY_SLOTS: String(run.slots) };

    // The running side.
    const victims = [];
    let fixture = null;
    let sharedRoot = null;
    if (run.fixture) {
      fixture = heldEntry({ seq: 1, worktree: '/x/wt-legacy' });
      delete fixture.e.lane;
      delete fixture.e.hotfixKind;
      await editQueue(dir, (q) => {
        q.entries.push(fixture.e);
        q.seq = 1;
      });
    }
    for (const v of run.victims) {
      const root = stateRepo(`wt-${v.name}`, v.state);
      if (run.sameWorktree) sharedRoot = root;
      const pidFile = join(ctl, `${v.name}.pid`);
      const o = spawnPreemptOwner(v.name, {
        cwd: root,
        env: {
          ...env,
          HEAVY_SLOT_KILL_GRACE_MS: '1500',
          OWNER_OPTS: JSON.stringify({ slots: run.slots }),
          OWNER_RUNS: JSON.stringify([sleepCmd(pidFile, { ignoreTerm: true })]),
        },
      });
      const start = await until(() => o.ev('start'), { owners: [o], what: `${v.name} runs` });
      const pid = await until(() => readPid(pidFile), { owners: [o], what: `${v.name}'s command` });
      trackPid(pid);
      victims.push({ ...v, o, root, id: start.id, pid });
      await sleep(60); // distinct startedAt for V1/V2
    }
    if (run.sameWorktree) setState(sharedRoot, HOTFIX_INCIDENT); // V entered as normal; H enters W as hotfix

    // The waiting side, in arrival order.
    const requesters = [];
    for (const r of reqs) {
      const root = r.sameWorktree ? sharedRoot : stateRepo(`wt-${r.name}`, r.state, { branch: r.branch ?? 'main' });
      let o;
      if (r.how === 'kit') {
        o = spawnPreemptOwner(r.name, {
          cwd: root,
          env: {
            ...env,
            OWNER_OPTS: JSON.stringify({ slots: run.slots, ...(grace.opts !== undefined ? { preemptGraceMs: grace.opts } : {}) }),
            OWNER_HOLD: join(ctl, `release-${r.name}`),
          },
        });
      } else {
        o = spawnCli(r.name, ['run', '--', 'true'], { cwd: root, env });
      }
      const mine = await until(() => entriesOf(dir).find((e) => e.pid === o.pid && e.state === 'waiting'), { owners: [o], what: `${r.name} waits` });
      requesters.push({ ...r, o, root, id: mine.id });
    }
    const main = requesters[requesters.length - 1];
    if (action.rewriteMs !== null) {
      await editQueue(dir, (q) => {
        q.entries.find((e) => e.id === main.id).enqueuedAt = new Date(Date.now() - action.rewriteMs).toISOString();
      });
    }

    const reqIds = new Set(requesters.map((r) => r.id));
    const watch = watchQueue(dir, (q) => (q.entries ?? []).find((e) => reqIds.has(e.id) && e.preemptRequestedAt) || null);
    const anyRequest = () => {
      const q = readQueueFile(dir);
      const marked = (q?.entries ?? []).find((e) => e.preemptBy || (reqIds.has(e.id) && e.preemptRequestedAt));
      return marked || ticketList(dir).length || watch.seen.length ? { marked, tickets: ticketList(dir) } : null;
    };

    const expected = row['esperado: vítima'].trim();
    const want = /^(V2|V)\b/.exec(expected);
    try {
      if (want) {
        const victim = victims.find((v) => v.name === want[1]);
        const t = await until(() => ticketList(dir).find((x) => x.by === main.id), {
          timeout: 10000,
          what: `a ticket by ${main.name} (${main.id})`,
        });
        assert.equal(t.worktree, victim.root, `the ticket is ${victim.name}'s: ${JSON.stringify(ticketList(dir))}`);
        await until(() => victim.o.done, { timeout: 5000, what: `${victim.name} leaves` });
        assert.equal(victim.o.code, 75, `${victim.name} exits 75: ${victim.o.stderr()}`);
        if (/V1 rodando/.test(expected)) {
          const v1 = victims.find((v) => v.name === 'V1');
          assert.equal(v1.o.done, false, 'V1 keeps its slot');
          assert.ok(alivePid(v1.pid), 'V1 still running');
        }
      } else {
        assert.match(expected, /^nenhuma/, `AC-8.${row.ex}: no check for "${expected}"`);
        const hit = await observe(anyRequest);
        assert.equal(hit, null, `no request during 50+ polls: ${JSON.stringify(hit)}`);
        for (const v of victims) {
          assert.equal(v.o.done, false, `${v.name} still holds its slot`);
          assert.ok(alivePid(v.pid), `${v.name} still running`);
        }
        if (/nenhum `preemptBy` em V/.test(expected)) {
          assert.ok(!(readQueueFile(dir)?.entries ?? []).some((e) => e.preemptBy), 'no preemptBy on V');
        }
        if (action.endVictim) {
          const v = victims[0];
          v.o.child.kill('SIGTERM');
          const first = await until(() => requesters.find((r) => r.o.ev('start')), { timeout: 8000, what: 'a waiter starts once V ends' });
          const order = /^nenhuma; (\w) começa antes de (\w)$/.exec(expected);
          assert.ok(order, `AC-8.${row.ex}: no check for "${expected}"`);
          assert.equal(first.name, order[1], `${order[1]} starts before ${order[2]}`);
          await sleep(300);
          const other = requesters.find((r) => r.name === order[2]);
          assert.equal(other.o.ev('start'), undefined, `${order[2]} still waits (slots 1)`);
        }
      }
      const pra = row['esperado: `preemptRequestedAt` do requerente'].trim();
      if (pra === 'gravado') {
        assert.ok(watch.seen.length, 'the requester recorded preemptRequestedAt');
        assert.ok(!Number.isNaN(Date.parse(watch.seen[0].preemptRequestedAt)), `an ISO time: ${watch.seen[0].preemptRequestedAt}`);
        assert.equal(watch.seen[0].id, main.id);
      } else {
        assert.equal(pra, 'ausente', `AC-8.${row.ex}: no check for "${pra}"`);
        assert.deepEqual(watch.seen, [], 'no requester recorded preemptRequestedAt');
      }
    } finally {
      watch.stop();
    }
  });
}
