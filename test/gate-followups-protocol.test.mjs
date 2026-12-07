// Fix gate-followups — AC-14: the protocol describes the new behaviour and no
// longer promises the skip — gate.md documents the disposable container, the
// per-photograph base rule (`viaMerge`) and when to merge `development` in the
// middle of a run; pipeline.md (skill) loses the `test:db` skipped condition
// and stays under 20 KB.
//
// Runner over the approved rows (spec-rows/gate-followups.json). The row about
// the source repository's own docs/knowledge/conventions-server.md (AC-14.f) is
// not run: it checked that repository's content, not the engine.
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
// protocolText; its size ("less than N bytes") is still the real file's.
const PROTOCOL_FILES = new Set(['.claude/skills/_pipeline/pipeline.md', '.claude/skills/_pipeline/gate.md']);
const ruleText = (file, raw) => (PROTOCOL_FILES.has(file) ? protocolText(REPO) : raw.toString('utf8'));

const spans = (cell) => [...String(cell).matchAll(/`([^`]*)`/g)].map((m) => m[1]);
const none = (cell) => /^—$/.test(String(cell).trim());

// The paragraphs of a markdown text (blank-line separated).
const paragraphs = (text) => text.split(/\n\s*\n/);

// "contains" cell → a check over the file's text.
function contains(text, bytes, cell) {
  const c = String(cell).trim();
  const size = /^less than (\d+) bytes$/.exec(c);
  if (size) return assert.ok(bytes < Number(size[1]), `${bytes} bytes < ${size[1]}`);
  if (/^`[^`]+`$/.test(c)) return assert.ok(text.includes(spans(c)[0]), `contains ${spans(c)[0]}`);
  if (c === 'merge development before round start') {
    // One paragraph tells to merge `development` before `round start`.
    const hit = paragraphs(text).find((p) => /\bmerg/i.test(p) && p.includes('development') && p.includes('round start') && /\bbefore\b/i.test(p));
    return assert.ok(hit, 'a paragraph says to merge development before round start');
  }
  return assert.fail(`"contains" not understood: ${cell}`);
}

for (const row of specRows('gate-followups', 'AC-14')) {
  const [file] = spans(row.file);
  if (file?.startsWith('docs/')) continue;
  test(`AC-14.${row.ex}: ${row.file} contains ${row['expected: contains']} · does not contain ${row['expected: does not contain']}`, () => {
    assert.ok(file, `file in a code span: ${row.file}`);
    const raw = readFileSync(join(REPO, file));
    const text = ruleText(file, raw);
    if (!none(row['expected: contains'])) contains(text, raw.length, row['expected: contains']);
    const not = row['expected: does not contain'];
    if (!none(not)) {
      const c = String(not).trim();
      // "`test:db` skipped" — the code span and the word after it, as written.
      const needle = c.replace(/`/g, '');
      const plain = spans(c);
      assert.ok(plain.length >= 1, `"does not contain" in code: ${not}`);
      if (/^`[^`]+`$/.test(c)) assert.ok(!text.includes(plain[0]), `does not contain ${plain[0]}`);
      else assert.ok(!text.replace(/`/g, '').includes(needle), `does not contain ${needle}`);
    }
  });
}
