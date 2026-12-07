// Item token-ledger — AC-3 `stageOf(ts, events)`.
// Run: node --test .claude/hooks/token-ledger-stage.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { stageOf } from './token-ledger.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
const DAY = '2026-11-10';
const iso = (hhmm) => `${DAY}T${hhmm}:00.000Z`;
const ms = (hhmm) => Date.parse(iso(hhmm));

// Parses "start 10:00 · stage tests 11:00" into the Event shape.
function parseEvents(cell) {
  if (/\(none\)/.test(cell)) return [];
  const initial = /initial stage (\w+)/.exec(cell)?.[1] ?? null;
  return cell.split(' · ').map((part) => {
    const m = /^(start|stage|round|finish|bail)(?: (\S+))? (\d\d:\d\d)/.exec(part.trim());
    assert.ok(m, `unparsable event cell: ${part}`);
    const [, event, arg, hhmm] = m;
    return {
      slug: 'alpha',
      startToken: 'tok',
      event,
      stage: event === 'stage' ? arg : event === 'start' ? (initial ?? 'specs') : null,
      round: event === 'round' ? Number(arg) : null,
      at: iso(hhmm),
    };
  });
}

for (const row of specRows('token-ledger', 'AC-3')) {
  test(`AC-3 ${row.ex}: ${row['item events (time)']} @ ${row['call at']}`, () => {
    const events = parseEvents(row['item events (time)']);
    assert.equal(stageOf(ms(row['call at']), events), row['expected: stage']);
  });
}
