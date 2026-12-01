// Fix branch-first-guard-hardening — the denial of a hooks-only file
// (`USER_ONLY`: Write, Edit, and a Bash that writes or removes it) and the
// denial of a command naming the answers hook cite `wf.mjs mainline-question`
// next to `wf.mjs spec-question` and `wf.mjs merge-question`.
//   AC-4  runner over the approved rows (spec-rows/branch-first-guard-hardening.json)
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/branch-first-guard-hardening-user-only.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { makeRepo, hook } from './test-kit.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');

const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

const SESSION = 's1';
const spans = (cell) => [...String(cell).matchAll(/`([^`]*)`/g)].map((m) => m[1]);

// The tool call of the row: Write/Edit aim at a file of the tree, Bash runs
// the target as its command.
function payload(root, tool, target) {
  if (tool === 'Write') return { tool_name: 'Write', tool_input: { file_path: join(root, target), content: '{}\n' } };
  if (tool === 'Edit') return { tool_name: 'Edit', tool_input: { file_path: join(root, target), old_string: '{}', new_string: '{"x":1}' } };
  assert.equal(tool, 'Bash', `AC-4: unknown tool: ${tool}`);
  return { tool_name: 'Bash', tool_input: { command: target } };
}

for (const row of specRows('branch-first-guard-hardening', 'AC-4')) {
  test(`AC-4.${row.ex}: ${row.ferramenta} ${row.alvo} → ${row.esperado}`, () => {
    // A tree without an active item.
    const root = makeRepo({ 'a.txt': 'a\n' }, { branch: 'feature-a' });
    temps.push(root);
    const [target] = spans(row.alvo);
    assert.ok(target, `AC-4.${row.ex}: no target in: ${row.alvo}`);
    const res = hook(root, 'guard-stage.mjs', { ...payload(root, String(row.ferramenta), target), cwd: root, session_id: SESSION });
    const e = String(row.esperado);
    if (/^nega/.test(e)) {
      assert.equal(res.decision, 'deny', `must deny: ${row.ferramenta} ${target} — ${res.reason}`);
      assert.match(e, /^nega; mensagem contém /, `AC-4.${row.ex}: unreadable "esperado": ${e}`);
      for (const s of spans(e)) assert.ok(res.reason.includes(s), `the denial contains \`${s}\`: ${res.reason}`);
    } else {
      assert.match(e, /^permite$/, `AC-4.${row.ex}: unreadable "esperado": ${e}`);
      assert.equal(res.decision, 'allow', `must allow: ${row.ferramenta} ${target} — ${res.reason}`);
    }
  });
}
