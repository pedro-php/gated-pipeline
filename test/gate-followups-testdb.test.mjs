// Fix gate-followups — Defect 1: the mechanic proves the db-specs.
//   AC-2  without a reachable DATABASE_URL_TEST the mechanic brings up a
//         throwaway container (contract of Defect 1), runs test:db against
//         it and removes it; the `DB tests:` line says the result and which
//         DB, never the URL, port or password; mechanicFailed follows the exit
//   AC-3  the container does not come up → mechanical failure with the reason,
//         test:db not run, never `skipped: no DB`
//   AC-1  (through the mechanic) the diff is against `merge-base HEAD
//         development`, deleted files included: a deleted repository runs
//         test:db, a repository only `development` changed does not
//
// Runners over the approved rows (spec-rows/gate-followups.json). The fakes
// (docker, test:db) live in gate-followups-docker-kit.test.mjs.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/gate-followups-testdb.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { rmSync } from 'node:fs';
import { git, commitAll } from './test-kit.mjs';
import {
  IMAGE,
  dbRepo,
  listen,
  closedPort,
  fakeDocker,
  runMechanic,
  dbLine,
  dockerCalls,
  dockerContainers,
  testdbCalls,
  createdIds,
  removedWithFV,
  worktreeHash,
  write,
} from './gate-followups-docker-kit.test.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');

const servers = [];
after(() => {
  for (const s of servers) s.close();
});

const spans = (cell) => [...String(cell).matchAll(/`([^`]*)`/g)].map((m) => m[1]);
const yes = (cell) => {
  assert.ok(/^(yes|no)$/.test(String(cell).trim()), `yes/no cell: ${cell}`);
  return String(cell).trim() === 'yes';
};

// The DATABASE_URL_TEST cell → the value the mechanic gets (undefined = unset).
async function dbUrl(cell) {
  const c = String(cell).trim();
  if (c === 'absent') return undefined;
  if (/^malformed/.test(c)) {
    const [raw] = spans(c);
    assert.ok(raw, `malformed URL in a code span: ${cell}`);
    return raw;
  }
  if (/port closed/.test(c)) return `postgresql://u:pw-closed@127.0.0.1:${await closedPort()}/t`;
  if (/reachable|accepts TCP/.test(c)) {
    const s = await listen();
    servers.push(s);
    return `postgresql://u:pw-${Math.random().toString(36).slice(2)}@127.0.0.1:${s.address().port}/t`;
  }
  return assert.fail(`DATABASE_URL_TEST cell not understood: ${cell}`);
}

// The "docker" cell → fakeDocker() or 'absent', plus the env that sets its behaviour.
function dockerOf(cell) {
  const c = String(cell).trim();
  if (c === 'available') return { docker: fakeDocker(), env: {} };
  if (c === 'absent' || /ENOENT/.test(c)) return { docker: 'absent', env: {} };
  if (/`run` exits with (\d+)/.test(c)) return { docker: fakeDocker(), env: { FAKE_DOCKER_RUN_EXIT: /`run` exits with (\d+)/.exec(c)[1] } };
  if (/pg_isready.*never exits 0/.test(c)) return { docker: fakeDocker(), env: { FAKE_DOCKER_READY: 'never', GATE_TESTDB_READY_MS: '1500' } };
  return assert.fail(`docker cell not understood: ${cell}`);
}

// "expected: DB tests": `ran …` is the whole line; `fail — <reason>` starts it.
function expectDbLine(stdout, cell) {
  const [want] = spans(cell);
  assert.ok(want, `DB tests cell in a code span: ${cell}`);
  const got = dbLine(stdout);
  if (want.startsWith('fail — ')) assert.ok(got.startsWith(want), `DB tests line starts with "${want}": "${got}"`);
  else assert.equal(got, want, 'DB tests line');
  assert.doesNotMatch(stdout, /skipped: no DB/, 'never skipped: no DB');
}

// The contract argv of a container run, in the order of the contract.
function expectContract(fake, root, mechPid) {
  const calls = dockerCalls(fake);
  const run = calls.find((c) => c.args[0] === 'run' && c.id);
  assert.ok(run, `docker run was called: ${JSON.stringify(calls.map((c) => c.args))}`);
  const h = worktreeHash(root);
  const owner = String(run.args[6]);
  assert.deepEqual(
    run.args,
    ['run', '-d', '--rm', '--label', `gated.gate-testdb=${h}`, '--label', owner, '-e', 'POSTGRES_PASSWORD', '-p', '127.0.0.1::5432', IMAGE],
    'run argv of the contract',
  );
  assert.match(owner, /^gated\.gate-testdb\.owner=\d+:\d+$/, 'owner label = <pid>:<start>');
  const [pid, start] = owner.slice('gated.gate-testdb.owner='.length).split(':');
  assert.equal(Number(pid), mechPid, 'owner pid = the mechanic');
  assert.equal(start, String(run.ownerStartNow), 'owner start = the start of that pid');
  assert.ok(run.password && run.password.length >= 16, `a password by the process environment: ${run.password ? 'set' : 'unset'}`);
  const id = run.id;
  assert.ok(calls.some((c) => c.args.join(' ') === `port ${id} 5432/tcp`), 'port <id> 5432/tcp');
  assert.ok(calls.some((c) => c.args.join(' ') === `exec ${id} pg_isready -h 127.0.0.1 -U postgres`), 'exec <id> pg_isready -h 127.0.0.1 -U postgres');
  return run;
}

for (const row of specRows('gate-followups', 'AC-2')) {
  const urlCell = row['`DATABASE_URL_TEST`'];
  test(`AC-2.${row.ex}: DATABASE_URL_TEST ${urlCell}, docker ${row.docker}, test:db exit ${row['`test:db` exits with']} → ${row['expected: DB tests']}, ${row['expected: test:db database']}, container ${row['expected: container at the end']}, fails ${row['expected: mechanic fails']}`, { timeout: 300000 }, async () => {
    const root = dbRepo();
    const url = await dbUrl(urlCell);
    const { docker, env } = dockerOf(row.docker);
    const res = await runMechanic(root, {
      docker,
      env: { ...env, DATABASE_URL_TEST: url, FAKE_TESTDB_EXIT: String(Number(row['`test:db` exits with'])) },
    });
    expectDbLine(res.stdout, row['expected: DB tests']);

    // Which DB test:db got.
    const ran = testdbCalls(res.testdbLog);
    assert.equal(ran.length, 1, `test:db ran once: ${JSON.stringify(ran)}`);
    const database = row['expected: test:db database'];
    if (/`DATABASE_URL_TEST` itself/.test(database)) {
      assert.equal(ran[0].url, url, 'test:db got the environment DATABASE_URL_TEST');
    } else {
      assert.match(database, /`127\.0\.0\.1` on the port returned by `port`/, `database cell not understood: ${database}`);
      const run = expectContract(docker, root, res.pid);
      assert.equal(ran[0].url, `postgresql://postgres:${run.password}@127.0.0.1:${docker.port}/postgres`, 'test:db got the container URL');
    }

    // The container at the end.
    const end = String(row['expected: container at the end']).trim();
    if (end === 'removed') {
      const ids = createdIds(docker);
      assert.equal(ids.length, 1, 'one container created');
      assert.ok(removedWithFV(docker, ids[0]), 'rm -f -v <id> at the end');
      assert.deepEqual(dockerContainers(docker), [], 'no container left');
    } else {
      assert.equal(end, 'none created', `container cell not understood: ${end}`);
      if (docker !== 'absent') assert.deepEqual(dockerCalls(docker).filter((c) => c.args[0] === 'run'), [], 'docker run was never called');
    }

    // The DB tests line never shows URL, port or password.
    const line = dbLine(res.stdout);
    assert.doesNotMatch(line, /postgres(ql)?:\/\//, 'no URL on the DB tests line');
    if (docker !== 'absent') assert.ok(!line.includes(String(docker.port)), 'no port on the DB tests line');
    assert.equal(res.status, yes(row['expected: mechanic fails']) ? 1 : 0, `mechanic exit (mechanicFailed):\n${res.stdout}\n${res.stderr.slice(-2000)}`);
    rmSync(root, { recursive: true, force: true });
  });
}

for (const row of specRows('gate-followups', 'AC-3')) {
  const file = row['changed file'];
  test(`AC-3.${row.ex}: ${file}, docker ${row.docker} → ${row['expected: DB tests']}, fails ${row['expected: mechanic fails']}, container ${row['expected: container at the end']}`, { timeout: 300000 }, async () => {
    const [path] = spans(file);
    assert.ok(path, `changed file in a code span: ${file}`);
    const root = dbRepo((r) => write(r, path, 'export const changed = 2;\n'));
    const { docker, env } = dockerOf(row.docker);
    const res = await runMechanic(root, { docker, env });
    expectDbLine(res.stdout, row['expected: DB tests']);
    assert.deepEqual(testdbCalls(res.testdbLog), [], 'test:db did not run');
    const end = String(row['expected: container at the end']).trim();
    if (end === 'removed') {
      const ids = createdIds(docker);
      assert.equal(ids.length, 1, 'one container created');
      assert.ok(removedWithFV(docker, ids[0]), 'rm -f -v <id> after the wait ran out');
      assert.deepEqual(dockerContainers(docker), [], 'no container left');
    } else {
      assert.equal(end, 'none created', `container cell not understood: ${end}`);
      if (docker !== 'absent') assert.deepEqual(dockerContainers(docker), [], 'no container exists');
    }
    assert.equal(res.status, yes(row['expected: mechanic fails']) ? 1 : 0, `mechanic exit (mechanicFailed):\n${res.stdout}\n${res.stderr.slice(-2000)}`);
    rmSync(root, { recursive: true, force: true });
  });
}

// ---------------------------------------------------- AC-1 through the mechanic

test('AC-1: a repository the item deleted is in the diff — test:db runs (container)', { timeout: 300000 }, async () => {
  const root = dbRepo((r) => rmSync(`${r}/server/src/o/order.repository.ts`));
  const docker = fakeDocker();
  const res = await runMechanic(root, { docker });
  assert.match(dbLine(res.stdout), /^ran → exit 0\b/, res.stdout);
  assert.equal(createdIds(docker).length, 1, 'no DB in the environment: a container ran');
  assert.equal(testdbCalls(res.testdbLog).length, 1, 'test:db ran');
  rmSync(root, { recursive: true, force: true });
});

test('AC-1: a repository only `development` changed (merged into the item) is not in the diff — no test:db, no container', { timeout: 300000 }, async () => {
  const root = dbRepo((r) => write(r, 'server/src/o/order.service.ts', 'export const service = 2;\n'));
  commitAll(root, 'item');
  git(root, ['checkout', '-q', 'development']);
  write(root, 'server/src/o/order.repository.ts', 'export const order = 3;\n');
  commitAll(root, 'development moves');
  git(root, ['checkout', '-q', 'feature/x']);
  git(root, ['merge', '-q', '--no-edit', 'development']);
  const docker = fakeDocker();
  const res = await runMechanic(root, { docker });
  assert.equal(dbLine(res.stdout), 'no repository changed', res.stdout);
  assert.deepEqual(dockerCalls(docker).filter((c) => c.args[0] === 'run'), [], 'no container');
  assert.deepEqual(testdbCalls(res.testdbLog), [], 'test:db did not run');
  rmSync(root, { recursive: true, force: true });
});
