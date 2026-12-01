// Fix: gate-convergencia-v2 — preflight finding on AC-17. Real text guards
// build the path with join(...) or keep it in a variable; a detector that only
// sees a bare string literal lets them reach Stryker's in-place dry run.
// Run: node --test .claude/hooks/gate-conv-v2-textguard.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readsSourceAsText } from './gate-mutate.mjs';

// Fixture sources spell the read call as READ, swapped in at call time, so the
// mechanic's source-text grep does not take these strings for a test that
// reads source (gate round 1).
const RF = ['readFile', 'Sync'].join('');
const detect = (text) => readsSourceAsText(text.replaceAll('READ', RF));

test('gate-conv-v2 AC-17: a read whose path is built with join(...) is a text guard', () => {
  // server/src/chat/send.service.bot-origin.spec.ts AC-4 (item server-runtime-r1-r12)
  const real = "const src = READ(\n  join(process.cwd(), 'src/chat/send.service.ts'),\n  'utf8',\n);\n";
  assert.equal(detect(real), true);
  assert.equal(detect("READ(path.join(__dirname, 'agent.service.ts'), 'utf8')"), true);
});

test('gate-conv-v2 AC-17: a read of a path kept in a variable is a text guard', () => {
  const viaConst = "const FILE = join(ROOT, 'src', 'verticais', 'vertical.service.ts');\nconst text = READ(FILE, 'utf8');\n";
  assert.equal(detect(viaConst), true);
});

test('gate-conv-v2 AC-17: a helper that reads by parameter, called with a source path, is a text guard', () => {
  // server/src/chat/humanize-callers.spec.ts, agent-session.opened-at.spec.ts
  const helper =
    "const read = (rel: string) =>\n  READ(join(__dirname, rel), 'utf8');\n" +
    "it('x', () => { expect(read('send.service.ts')).toContain('humanize'); });\n";
  assert.equal(detect(helper), true);
  const segments = "const read = (rel: string) => READ(join(process.cwd(), 'src', rel), 'utf8');\n";
  assert.equal(detect(segments), true);
});

test('gate-conv-v2 AC-17: a directory walk that keeps .ts files and reads them is a text guard', () => {
  // server/src/raw-query-id.guard.spec.ts
  const walk =
    "for (const entry of readdirSync(dir)) { const full = join(dir, entry);\n" +
    "  if (full.endsWith('.ts')) files.push(full); }\n" +
    "for (const file of files) { const source = READ(file, 'utf8'); }\n";
  assert.equal(detect(walk), true);
});

test('gate-conv-v2 AC-17: import, require and mock specifiers are not paths the test reads', () => {
  const esm =
    "import { READ } from 'node:fs';\nimport { perms } from './perm-bits.js';\n" +
    "jest.mock('./auth.js');\nconst json = READ(join(ROOT, 'shared/perms.json'), 'utf8');\n";
  assert.equal(detect(esm), false);
});

test('gate-conv-v2 AC-17: reads of JSON, migrations SQL or a non-source variable stay guarding tests', () => {
  assert.equal(detect("READ(join(ROOT, '../shared/verticais.json'), 'utf8')"), false);
  assert.equal(detect("READ(join(__dirname, '../prisma/migrations/2026/migration.sql'), 'utf8')"), false);
  const fixture = "const F = join(__dirname, 'fixtures', 'payload.json');\nconst body = READ(F, 'utf8');\n// see src/app.ts\n";
  assert.equal(detect(fixture), false);
});
