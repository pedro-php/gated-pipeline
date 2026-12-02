// Fix gate-followups — Defect 1, what the FACTS carry of a failed test:db,
// written at implementation (no example row names these):
//   R-5   a failed test:db's output reaches the FACTS (text and --json) with
//         the container URL and password replaced by `***` — the excerpt is
//         there, and masked
// Fakes: gate-followups-docker-kit.test.mjs.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/gate-followups-testdb-tail.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { dbRepo, fakeDocker, runMechanic, dbLine, dockerCalls } from './gate-followups-docker-kit.test.mjs';

test('R-5: a failed test:db leaves its output in the FACTS (text and --json), URL and password masked', { timeout: 300000 }, async () => {
  const root = dbRepo();
  for (const json of [false, true]) {
    const docker = fakeDocker();
    const res = await runMechanic(root, { docker, json, env: { FAKE_TESTDB_ECHO: '1', FAKE_TESTDB_EXIT: '1' } });
    const run = dockerCalls(docker).find((c) => c.args[0] === 'run' && c.id);
    assert.ok(run?.password, `a container ran: ${res.stdout.slice(0, 400)}`);
    if (json) {
      const tail = String(res.facts?.db?.tail ?? '');
      assert.match(tail, /connecting to \*\*\*/, `db.tail carries the masked output: ${tail}`);
      assert.ok(!tail.includes(run.password), 'no password in db.tail');
    } else {
      assert.match(dbLine(res.stdout), /^ran → exit 1 \(throwaway container\)$/);
      const after = res.stdout.split('\n');
      const at = after.findIndex((l) => l.startsWith('- DB tests:'));
      const excerpt = after.slice(at + 1).filter((l) => l.startsWith('  ')).join('\n');
      assert.match(excerpt, /connecting to \*\*\*/, `the excerpt under the DB tests line: ${excerpt}`);
      assert.match(excerpt, /password authentication failed: \*\*\*/, 'stderr of test:db too');
      assert.ok(!res.stdout.includes(run.password), 'no password in the FACTS');
    }
  }
  rmSync(root, { recursive: true, force: true });
});
