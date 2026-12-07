// Feature token-diet — AC-9: the locked tests that read pipeline.md / gate.md
// as the source of rules read `protocolText(root)` instead (re-pointed by the
// test-owner, one unlock-request per file, only the source of the text
// changes); gate-conv-v2-r1 keeps the path only as a fixture file name.
//
// Checked from outside, on each test file's text (test files, not src/):
// - "reads via protocolText" = the file imports protocol-slices.mjs and names
//   protocolText;
// - "reads gate.md as a rule source" = a non-comment line names the protocol's
//   gate.md path and is neither an existence check (`has(`), nor a fixture
//   entry (`['…gate.md', '…']`), nor mapped on the same line to protocolText;
//   the line must also make a read call (`read…(`) — a bare path constant or
//   list (`const GATE = '…gate.md'`, `PROTOCOL_FILES = [...]`) only names the
//   file, and the spec lets a test map that path to protocolText elsewhere.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/token-diet-locked.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { HOOKS, unwrap, yes } from './token-diet-kit.test.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');

const readsViaProtocolText = (text) => /protocol-slices\.mjs/.test(text) && /\bprotocolText\b/.test(text);

const GATE_PATH = /_pipeline\/gate\.md|['"`]gate\.md['"`]/;
function gateAsRuleSource(text) {
  return text.split('\n').filter((l) => {
    if (/^\s*(\/\/|\*|\/\*)/.test(l)) return false;
    if (!GATE_PATH.test(l)) return false;
    if (/\bhas\(/.test(l)) return false;
    if (/^\s*\[\s*['"`][^'"`]*gate\.md['"`]\s*,\s*['"`]/.test(l)) return false;
    if (!/\bread\w*\(/.test(l)) return false; // path constants and lists only name the file
    return !/\bprotocolText\b/.test(l);
  });
}

// Rows whose "reads via protocolText" column is SUPERSEDED by a later approved
// spec; the rest of the row (file kept, gate.md never a rule source) still holds.
// - f: pipeline-essencial AC-1.g removed the directed hunt; that file's protocol
//   text test (gate.md hunt rules) is listed in its `## Replaces` as replaced
//   by AC-1, so the file no longer reads protocol text at all.
const SUPERSEDED_PROTOCOL_READ = new Set(['f']);

for (const row of specRows('token-diet', 'AC-9')) {
  const file = unwrap(row['test file']);
  test(`AC-9.${row.ex}: ${file} (reads today ${row['reads today']}) — via protocolText ${row['expected: reads via `protocolText`']} · gate.md as source ${row['expected: reads `gate.md` as a rule source']}`, () => {
    const abs = join(HOOKS, file);
    assert.ok(existsSync(abs), `${file} still exists (never deleted)`);
    const text = readFileSync(abs, 'utf8');
    if (!SUPERSEDED_PROTOCOL_READ.has(row.ex)) {
      assert.equal(readsViaProtocolText(text), yes(row['expected: reads via `protocolText`']), `${file} reads the rules through protocolText`);
    }
    const hits = gateAsRuleSource(text);
    assert.equal(hits.length > 0, yes(row['expected: reads `gate.md` as a rule source']), `${file} reads gate.md as a rule source: ${JSON.stringify(hits.slice(0, 3))}`);
  });
}

test('AC-9: pl-docs.test.mjs still measures pipeline.md and checks gate.md exists', () => {
  const text = readFileSync(join(HOOKS, 'pl-docs.test.mjs'), 'utf8');
  assert.match(text, /has\(['"`]\.claude\/skills\/_pipeline\/gate\.md['"`]\)/, 'has(gate.md) kept');
  assert.match(text, /_pipeline\/pipeline\.md/, 'pipeline.md still measured');
  assert.ok(readsViaProtocolText(text), 'and its rules come from protocolText');
});
