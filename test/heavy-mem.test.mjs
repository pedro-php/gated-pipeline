// Fix heavy-step-oom-auto-resume — memory facts and the wait (AC-1, AC-2, AC-3, R-1).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { heavyMemLimit, heavyReadMemInfo, heavyWaitForMemory } from './heavy-slot.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
const SLUG = 'heavy-step-oom-auto-resume';
const GIB = 2 ** 30;
const HOUR = 3_600_000;

// "30G" -> bytes, "3 bytes" -> 3, "null" -> null.
const bytes = (t) => {
  const s = t.trim();
  if (s === 'null') return null;
  const g = /^([\d.]+)G$/.exec(s);
  if (g) return Math.round(Number(g[1]) * GIB);
  const b = /^(\d+) bytes?$/.exec(s);
  if (b) return Number(b[1]);
  throw new Error(`unparsed amount ${t}`);
};
const ticks = (t) => [...t.matchAll(/`([^`]*)`/g)].map((m) => m[1]);

for (const row of specRows('heavy-step-oom-auto-resume', 'AC-1')) {
  test(`AC-1.${row.ex}: ${row.entrada}`, () => {
    const ent = row.entrada;
    const exp = row['esperado'];
    if (ent.startsWith('limite:')) {
      const m = /memTotal (null|[\d.]+G|\d+ bytes?|\d+), memMax (\S+)$/.exec(ent);
      const memTotal = /^\d+$/.test(m[1]) ? Number(m[1]) : bytes(m[1]);
      const got = heavyMemLimit({ memTotal, memMax: bytes(m[2]) });
      assert.equal(got, bytes(exp));
      return;
    }
    const text = ent.startsWith('texto vazio') ? '' : `${ticks(ent).join('\n')}\n`;
    const got = heavyReadMemInfo(text);
    const t = /total (\S+)/.exec(exp);
    const a = /available (\S+)/.exec(exp);
    assert.equal(got.total, t ? bytes(t[1]) : null);
    assert.equal(got.available, a ? bytes(a[1]) : null);
  });
}

function harness({ seq, pollMs, ceilingMs, ceilingHours, limit, stopAtSleep }) {
  let clock = 5_000_000;
  const start = clock;
  const lines = [];
  let reads = 0;
  let sleeps = 0;
  const opts = {
    read: () => {
      const v = seq[Math.min(reads, seq.length - 1)];
      reads += 1;
      return { total: 64 * GIB, available: v };
    },
    now: () => clock,
    sleep: async (ms) => {
      sleeps += 1;
      if (stopAtSleep && sleeps >= stopAtSleep) throw new Error('STOP');
      clock += ms;
    },
    limit,
    ceilingMs,
    ceilingHours,
    pollMs,
    write: (l) => lines.push(String(l).replace(/\n$/, '')),
  };
  return { opts, lines, elapsed: () => clock - start, sleeps: () => sleeps };
}

for (const row of specRows('heavy-step-oom-auto-resume', 'AC-2')) {
  test(`AC-2.${row.ex}: ${row['available lido em sequência']}`, async () => {
    const limit = bytes(row.limite);
    const seq = row['available lido em sequência'].split(',').map(bytes);
    const h = harness({ seq, pollMs: 1000, ceilingMs: 100 * HOUR, ceilingHours: 100, limit });
    const code = await heavyWaitForMemory(h.opts);
    assert.equal(code, Number(row['esperado: resultado']));
    const col = row['esperado: linhas escritas'];
    const want = col === 'nenhuma' ? [] : ticks(col).map((l) => {
      const x = l.replace('…', 'need 9.0G');
      return x.startsWith('(') ? `heavy: waiting for memory ${x}` : x;
    });
    assert.deepEqual(h.lines, want);
  });
}

for (const row of specRows('heavy-step-oom-auto-resume', 'AC-3')) {
  test(`AC-3.${row.ex}: ${row.waitCeilingHours}h teto, ${row['tempo decorrido na leitura']}`, async () => {
    const hours = Number(row.waitCeilingHours);
    const ceilingMs = hours * HOUR;
    const t = row['tempo decorrido na leitura'];
    const m = /^(\d+)h(?:(\d+))?/.exec(t);
    const elapsedMs = Number(m[1]) * HOUR + (m[2] ? Number(m[2]) * 60_000 : 0) + (/\+ 1 s/.test(t) ? 1000 : 0);
    const recovers = /depois 10G/.test(row['available o tempo todo (limite 9G)']);
    const seq = recovers ? [2 * GIB, 10 * GIB] : [2 * GIB];
    const stays = /segue esperando/.test(row['esperado']);
    const h = harness({ seq, pollMs: elapsedMs, ceilingMs, ceilingHours: hours, limit: 9 * GIB, stopAtSleep: stays ? 2 : 0 });
    let code = null;
    try {
      code = await heavyWaitForMemory(h.opts);
    } catch (e) {
      assert.equal(e.message, 'STOP');
    }
    const timeout = `heavy: memory did not come back in ${hours}h — end the run with wf.mjs bail`;
    if (stays) {
      assert.equal(code, null);
      assert.equal(h.elapsed(), ceilingMs);
      assert.equal(h.sleeps(), 2);
      assert.ok(!h.lines.includes(timeout));
    } else if (recovers) {
      assert.equal(code, 0);
      assert.ok(!h.lines.includes(timeout));
    } else {
      assert.equal(code, 3);
      assert.ok(h.lines.includes(timeout), h.lines.join('|'));
    }
  });
}

test('R-1: heavyMemLimit = min(memMax, floor(memTotal/2)) and 0 <= limit <= memMax', () => {
  let s = 123456789;
  const rnd = () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32;
  const int = (max) => 1 + Math.floor(rnd() * max);
  const caps = [10, 1000, 2 ** 20, 2 ** 40, Number.MAX_SAFE_INTEGER];
  for (let i = 0; i < 2000; i += 1) {
    const memTotal = int(caps[i % 5]);
    const memMax = int(caps[(i >> 2) % 5]);
    const got = heavyMemLimit({ memTotal, memMax });
    assert.equal(got, Math.min(memMax, Math.floor(memTotal / 2)), `${memTotal}/${memMax}`);
    assert.ok(got >= 0 && got <= memMax);
  }
});
