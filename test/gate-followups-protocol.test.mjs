// Fix gate-followups — AC-14: the protocol describes the new behaviour and no
// longer promises the skip — gate.md documents the disposable container, the
// per-photograph base rule (`viaMerge`) and when to merge `development` in the
// middle of a run; pipeline.md (skill) loses the `test:db` skipped condition
// and stays under 20 KB; conventions-server.md says one DB per worker.
//
// Runner over the approved rows (spec-rows/gate-followups.json).
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/gate-followups-protocol.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { protocolText } from './protocol-slices.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

// token-diet AC-9: the rule text of pipeline.md and gate.md moved word for
// word into the protocol slices. A row naming either file checks its text in
// protocolText; its size ("menos de N bytes") is still the real file's.
const PROTOCOL_FILES = new Set(['.claude/skills/_pipeline/pipeline.md', '.claude/skills/_pipeline/gate.md']);
const ruleText = (file, raw) => (PROTOCOL_FILES.has(file) ? protocolText(REPO) : raw.toString('utf8'));

const spans = (cell) => [...String(cell).matchAll(/`([^`]*)`/g)].map((m) => m[1]);
const none = (cell) => /^—$/.test(String(cell).trim());

// The paragraphs of a markdown text (blank-line separated).
const paragraphs = (text) => text.split(/\n\s*\n/);

// "contém" cell → a check over the file's text.
function contains(text, bytes, cell) {
  const c = String(cell).trim();
  const size = /^menos de (\d+) bytes$/.exec(c);
  if (size) return assert.ok(bytes < Number(size[1]), `${bytes} bytes < ${size[1]}`);
  if (/^`[^`]+`$/.test(c)) return assert.ok(text.includes(spans(c)[0]), `contains ${spans(c)[0]}`);
  if (c === 'merge development before round start') {
    // One paragraph tells to merge `development` before `round start`.
    const hit = paragraphs(text).find((p) => /\bmerg/i.test(p) && p.includes('development') && p.includes('round start') && /\bbefore\b/i.test(p));
    return assert.ok(hit, 'a paragraph says to merge development before round start');
  }
  return assert.fail(`"contém" understood: ${cell}`);
}

for (const row of specRows('gate-followups', 'AC-14')) {
  const [file] = spans(row.arquivo);
  test(`AC-14.${row.ex}: ${row.arquivo} contém ${row['esperado: contém']} · não contém ${row['esperado: não contém']}`, () => {
    assert.ok(file, `file in a code span: ${row.arquivo}`);
    const raw = readFileSync(join(REPO, file));
    const text = ruleText(file, raw);
    if (!none(row['esperado: contém'])) contains(text, raw.length, row['esperado: contém']);
    const not = row['esperado: não contém'];
    if (!none(not)) {
      const c = String(not).trim();
      // "`test:db` pulado" — the code span and the word after it, as written.
      const needle = c.replace(/`/g, '');
      const plain = spans(c);
      assert.ok(plain.length >= 1, `"não contém" in code: ${not}`);
      if (/^`[^`]+`$/.test(c)) assert.ok(!text.includes(plain[0]), `does not contain ${plain[0]}`);
      else assert.ok(!text.replace(/`/g, '').includes(needle), `does not contain ${needle}`);
    }
  });
}
