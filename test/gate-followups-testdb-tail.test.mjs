// Fix gate-followups — Defeito 1, what the FACTS carry of a failed test:db,
// written at implementation (no example row names these):
//   R-5   a failed test:db's output reaches the FACTS (text and --json) with
//         the container URL and password replaced by `***` — the excerpt is
//         there, and masked
//   AC-2  the image of the container is the `image` of the `postgres` service
//         of the repository's own docker-compose.yaml (its block form, with
//         keys before `image:`), and nothing of another service
// Fakes: gate-followups-docker-kit.test.mjs.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/gate-followups-testdb-tail.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { postgresImage } from './gate-testdb.mjs';
import { dbRepo, fakeDocker, runMechanic, dbLine, dockerCalls } from './gate-followups-docker-kit.test.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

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
      assert.match(dbLine(res.stdout), /^ran → exit 1 \(container descartável\)$/);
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

test('AC-2: the container image is the postgres service image of the repository docker-compose.yaml', () => {
  const text = readFileSync(join(REPO, 'docker-compose.yaml'), 'utf8');
  const image = postgresImage(text);
  assert.ok(image && !/\s/.test(image), `an image: ${image}`);
  // The same value a reader of the postgres block alone finds.
  const block = text.split('\n').slice(text.split('\n').indexOf('  postgres:') + 1);
  const end = block.findIndex((l) => /^ {2}\S/.test(l));
  const own = block.slice(0, end).find((l) => /^ {4}image:/.test(l));
  assert.equal(image, own.replace(/^ {4}image:\s*/, '').trim());
  assert.equal(postgresImage(['services:', '  redis:', '    image: redis:7', '  postgres:', '    logging: *x', '    image: "pg:16.4"  # pinned', '    environment:', '      image: no', ''].join('\n')), 'pg:16.4');
  assert.equal(postgresImage(['services:', '  redis:', '    image: redis:7', ''].join('\n')), null, 'no postgres service → no image');
});
