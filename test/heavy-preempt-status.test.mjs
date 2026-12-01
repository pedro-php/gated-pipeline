// Fix heavy-queue-hotfix-priority-preempt — `heavy-slot.mjs status` shows the
// lane, the pending request and the tickets (AC-13), and every name it prints
// (and the stderr line of a preempted owner) goes through heavySafeName (R-8).
// Run: node --test .claude/hooks/heavy-preempt-status.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { scrubEnv, heavyLib, tmp, heldEntry, writeQueue, runCli, writeConfig, killAll } from './heavy-kit.mjs';
import { specRows, durationMs, writeTicketsRaw, ticket, rng } from './heavy-preempt-kit.mjs';

scrubEnv();
after(killAll);

const iso = (msAgo) => new Date(Date.now() - msAgo).toISOString();
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// "1m30s" → a regex alternation of every m:ss within ±2 s.
function durationAlt(text) {
  const m = /^(\d+)m(\d\d)s$/.exec(text);
  const total = Number(m[1]) * 60 + Number(m[2]);
  const alts = [];
  for (let d = -2; d <= 2; d++) {
    const s = total + d;
    if (s < 0) continue;
    alts.push(`${Math.floor(s / 60)}m${String(s % 60).padStart(2, '0')}s`);
  }
  return `(?:${alts.join('|')})`;
}

// A status line template ("#1 running /x/wt-run mechanic pid <pid> 1m30s")
// → an anchored regex; `<pid>` and `<id de V>` come from `vars`.
function lineRe(template, vars = {}) {
  let re = esc(template);
  for (const [k, v] of Object.entries(vars)) re = re.split(esc(k)).join(esc(String(v)));
  re = re.replace(/\d+m\d\ds/g, (d) => durationAlt(d));
  return new RegExp(`^${re}$`);
}

// The queue a row describes → { entries, tickets, config, byName }.
function arrange(cell) {
  const entries = [];
  const tickets = [];
  let config = null;
  const byName = {};
  let pendingBranch = null;
  let tabBranch = false;
  let seq = 0;
  const add = (name, over) => {
    seq += 1;
    const h = heldEntry({ seq: over.seq ?? seq, ...over });
    entries.push(h.e);
    if (name) byName[name] = h.e;
    return h.e;
  };
  let prefix = '';
  for (const raw of cell.split(' · ').map((p) => p.trim())) {
    // "esperando: normal … · hotfix …": a part without its own state shares the previous one.
    const own = /^(rodando|esperando): /.exec(raw);
    if (own) prefix = own[0];
    const part = own || !/^(normal|hotfix) /.test(raw) ? raw : prefix + raw;
    let m;
    if (/^nenhuma entrada( e nenhum ticket)?$/.test(part)) continue;
    if ((m = /^(rodando|esperando): (normal|hotfix) `(\w+)` em `([^`]+)` há (\d+ s)$/.exec(part))) {
      const running = m[1] === 'rodando';
      add('only', {
        state: running ? 'running' : 'waiting',
        lane: m[2],
        hotfixKind: m[2] === 'hotfix' ? 'incident' : null,
        kind: m[3],
        worktree: m[4],
        enqueuedAt: running ? iso(durationMs(m[5]) + 60_000) : iso(durationMs(m[5])),
        startedAt: running ? iso(durationMs(m[5])) : null,
      });
    } else if ((m = /^esperando: (normal|hotfix) `seq` (\d+) em `([^`]+)`$/.exec(part))) {
      add(m[3], { state: 'waiting', lane: m[1], hotfixKind: m[1] === 'hotfix' ? 'incident' : null, kind: 'run', seq: Number(m[2]), worktree: m[3], startedAt: null, enqueuedAt: iso(20_000) });
    } else if ((m = /^rodando: V normal com `preemptBy` de H \(`branch` `([^`]+)`\)$/.exec(part))) {
      pendingBranch = m[1];
      add('V', { state: 'running', lane: 'normal', hotfixKind: null, kind: 'mutate', worktree: '/x/wt-v', startedAt: iso(120_000) });
    } else if (/^rodando: V normal com `preemptBy` cujo `branch` tem um caractere de tabulação no meio de `fix\/hot`$/.test(part)) {
      pendingBranch = 'fix/\thot';
      tabBranch = true;
      add('V', { state: 'running', lane: 'normal', hotfixKind: null, kind: 'mutate', worktree: '/x/wt-v', startedAt: iso(120_000) });
    } else if (/^esperando: H hotfix$/.test(part)) {
      add('H', { state: 'waiting', lane: 'hotfix', hotfixKind: 'incident', kind: 'run', worktree: '/x/wt-hot', branch: pendingBranch, startedAt: null, enqueuedAt: iso(400_000) });
    } else if ((m = /^rodando: hotfix há (\d+ min), `warnMinutes` (\d+)$/.exec(part))) {
      config = { warnMinutes: Number(m[2]) };
      add('only', { state: 'running', lane: 'hotfix', hotfixKind: 'incident', kind: 'run', worktree: '/x/wt-hot', startedAt: iso(durationMs(m[1])) });
    } else if ((m = /^ticket `([^`]+)`, `(\w+)`, (\d+), expira em (\d+) min (\d+) s$/.exec(part))) {
      const t = ticket({ worktree: m[1], kind: m[2], seq: Number(m[3]), expiresInMs: (Number(m[4]) * 60 + Number(m[5])) * 1000 });
      tickets.push(t);
    } else if ((m = /^rodando: entrada sem `lane` \(formato antigo\) em `([^`]+)` há (\d+ s)$/.exec(part))) {
      const e = add('only', { state: 'running', kind: 'mechanic', worktree: m[1], startedAt: iso(durationMs(m[2])) });
      delete e.lane;
      delete e.hotfixKind;
    } else throw new Error(`AC-13: no setup for "${part}"`);
  }
  // A request is valid only while its requester waits: the row's V carries one.
  if (pendingBranch !== null) {
    if (!byName.H) add('H', { state: 'waiting', lane: 'hotfix', hotfixKind: 'incident', kind: 'run', worktree: '/x/wt-hot', branch: pendingBranch, startedAt: null, enqueuedAt: iso(400_000) });
    const at = iso(5_000);
    byName.V.preemptBy = { id: byName.H.id, branch: pendingBranch, at };
    byName.H.preemptRequestedAt = at;
  }
  return { entries, tickets, config, byName, tabBranch };
}

for (const row of specRows('heavy-queue-hotfix-priority-preempt', 'AC-13')) {
  test(`AC-13.${row.ex}: status with ${row['fila e tickets']} → ${row['esperado: linha(s)']}`, async () => {
    const q = arrange(row['fila e tickets']);
    const dir = tmp('heavy-st13-');
    writeQueue(dir, q.entries, q.entries.reduce((m, e) => Math.max(m, e.seq), 0));
    if (q.tickets.length) writeTicketsRaw(dir, { tickets: q.tickets });
    if (q.config) writeConfig(dir, q.config);
    const r = runCli(['status'], { env: { HEAVY_SLOT_DIR: dir } });
    assert.equal(r.status, 0, r.stderr);
    const lines = r.stdout.replace(/\n$/, '').split('\n');
    const want = row['esperado: linha(s)'].trim();
    const ctx = `status:\n${r.stdout}`;
    let m;
    const lineOf = (e) => lines.find((l) => new RegExp(`^#\\d+ \\w+ .* pid ${e.pid} `).test(l));
    if ((m = /^só `([^`]+)`$/.exec(want))) {
      assert.equal(r.stdout.trim(), m[1], ctx);
    } else if ((m = /^`(ticket [^`]+)`, depois do cabeçalho$/.exec(want))) {
      const i = lines.findIndex((l) => lineRe(m[1]).test(l));
      assert.ok(i > 0, `the ticket line after the header — ${ctx}`);
      const hs = await heavyLib();
      const st = hs.heavyQueueStatus({ dir });
      assert.deepEqual(st.tickets, q.tickets, 'heavyQueueStatus returns the tickets too');
    } else if ((m = /^`(#1 [^`]+)`$/.exec(want))) {
      const e = q.byName.only;
      const body = lines.filter((l) => l.startsWith('#'));
      assert.equal(body.length, 1, ctx);
      assert.match(body[0], lineRe(m[1], { '<pid>': e.pid }), ctx);
    } else if ((m = /^`(#1 [^`…]+) …` antes de `(#2 [^`…]+) …`$/.exec(want))) {
      const body = lines.filter((l) => l.startsWith('#'));
      assert.equal(body.length, 2, ctx);
      assert.ok(body[0].startsWith(`${m[1]} `), `first: ${m[1]} — ${ctx}`);
      assert.ok(body[1].startsWith(`${m[2]} `), `second: ${m[2]} — ${ctx}`);
    } else if (/^linha de V termina em /.test(want) || /^a linha termina em /.test(want)) {
      for (const clause of want.split('; ')) {
        const c = /^(?:linha de (\w+)|a linha) termina em `([^`]+)`$/.exec(clause.trim());
        if (!c) throw new Error(`AC-13.${row.ex}: no check for "${clause}"`);
        const e = c[1] ? q.byName[c[1]] : q.byName.only;
        const line = lineOf(e);
        assert.ok(line, `a line for ${c[1] ?? 'the entry'} — ${ctx}`);
        const tail = c[2].replace('<id de V>', q.byName.V?.id ?? '<id de V>');
        assert.ok(line.endsWith(tail), `${JSON.stringify(line)} ends with ${JSON.stringify(tail)}`);
      }
      // The whole name of a request is on its one line (no raw control character).
      if (q.tabBranch) assert.ok(!r.stdout.includes('\t'), 'no tab printed');
    } else throw new Error(`AC-13.${row.ex}: no check for "${want}"`);
    assert.ok(lines[0].startsWith('heavy slots: '), `the header is unchanged — ${ctx}`);
  });
}

// ----------------------------------------------------------------------- R-8

// The model of R-8: every U+0000–U+001F and U+007F becomes `?`; above 80 code
// points, the first 79 and `…`.
function model(s) {
  const cps = [...s].map((c) => (/[\u0000-\u001f\u007f]/.test(c) ? '?' : c));
  return cps.length > 80 ? cps.slice(0, 79).join('') + '…' : cps.join('');
}

test('R-8: heavySafeName(s) has no U+0000–U+001F or U+007F (each becomes ?), at most 80 code points (the first 79 and …), and is s itself when s already complies — 2000 seeded strings', async () => {
  const hs = await heavyLib();
  assert.equal(typeof hs.heavySafeName, 'function', 'heavy-slot.mjs exports heavySafeName');
  const r = rng(8008);
  const pool = ['a', 'Z', '/', '-', '.', ' ', 'é', 'ç', '…', '😀', '\u0000', '\n', '\t', '\r', '\u001b', '\u001f', '\u007f', '\u0080', '?'];
  for (let k = 0; k < 2000; k++) {
    const len = [0, 1, 79, 80, 81, 120, r(200)][r(7)];
    const s = Array.from({ length: len }, () => (r(3) === 0 ? pool[r(pool.length)] : String.fromCharCode(97 + r(26)))).join('');
    const out = hs.heavySafeName(s);
    assert.equal(typeof out, 'string');
    assert.doesNotMatch(out, /[\u0000-\u001f\u007f]/, JSON.stringify(s));
    assert.ok([...out].length <= 80, `${[...out].length} code points for ${JSON.stringify(s)}`);
    assert.equal(out, model(s), JSON.stringify(s));
    if (!/[\u0000-\u001f\u007f]/.test(s) && [...s].length <= 80) assert.equal(out, s);
  }
});
