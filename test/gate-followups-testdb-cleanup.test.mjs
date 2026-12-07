// Fix gate-followups — Defect 1, the life of the throwaway container:
//   AC-4  before `run`, only the containers labelled with exactly this
//         worktree's `<h>` AND whose owner (pid:start) is not alive are removed
//   R-4   a run that created the container removes it (`rm -f -v`) on every
//         way out but SIGKILL: exit 0, exit 1, a failure inside the slot,
//         SIGINT, SIGTERM
//   R-5   the password and the DB URLs never reach the FACTS (text or
//         --json), argv, or a file the mechanic writes
//   R-6   every docker `run` and `rm` happens while this worktree holds the
//         `mechanic` heavy slot (`heavy-slot.mjs status`, read by the fake)
//
// AC-4 is a runner over the approved rows (spec-rows/gate-followups.json);
// R-4..R-6 are written by hand. Fakes: gate-followups-docker-kit.test.mjs.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/gate-followups-testdb-cleanup.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync, realpathSync } from 'node:fs';
import { basename, join } from 'node:path';
import { pidAlive, pidStartOf } from './heavy-slot.mjs';
import { deadPid, sleeper, killAll } from './heavy-kit.mjs';
import {
  dbRepo,
  listen,
  fakeDocker,
  runMechanic,
  dbLine,
  dockerCalls,
  dockerContainers,
  createdIds,
  removedWithFV,
  rmCalls,
  worktreeHash,
  filesUnder,
  until,
  tmp,
} from './gate-followups-docker-kit.test.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');

const servers = [];
after(async () => {
  for (const s of servers) s.close();
  await killAll();
});

const spans = (cell) => [...String(cell).matchAll(/`([^`]*)`/g)].map((m) => m[1]);
const PRE = 'f'.repeat(64);

// ------------------------------------------------------------------- AC-4

// A path of the row → a real directory of this fixture: the row's first path
// (`this worktree`) is the fixture root; a path that extends its name is a
// sibling with the same prefix; any other is another directory; a symlink
// points at the directory of the path it names.
function placeOf(path, root, here, made) {
  if (made.has(path)) return made.get(path);
  let dir;
  const hereName = basename(here);
  const name = basename(path);
  if (path === here) dir = root;
  else if (name.startsWith(hereName)) {
    dir = `${root}${name.slice(hereName.length)}`;
    mkdirSync(dir, { recursive: true });
  } else dir = tmp(`gf-${name}-`);
  made.set(path, dir);
  return dir;
}

// "container before the run" cell → the container in the fake's state.
async function seed(cell, root, here) {
  const c = String(cell).trim();
  if (c === 'none') return [];
  const [labelPart, ownerPart] = c.split(' · ');
  assert.ok(labelPart && ownerPart, `cell is "<label> · <owner>": ${cell}`);
  const made = new Map();
  const paths = spans(labelPart).filter((s) => s.startsWith('/'));
  assert.ok(paths.length >= 1, `a path in the label part: ${labelPart}`);
  let labelDir;
  const link = /recorded by `([^`]+)`, symlink to `([^`]+)`/.exec(labelPart);
  if (link) {
    const target = placeOf(link[2], root, here, made);
    const at = join(tmp('gf-link-'), basename(link[1]));
    symlinkSync(target, at);
    labelDir = at;
  } else {
    assert.match(labelPart, /^`<h>` of `[^`]+`/, `label part not understood: ${labelPart}`);
    labelDir = placeOf(paths[0], root, here, made);
  }
  let owner;
  if (/dead owner/.test(ownerPart)) {
    const pid = deadPid();
    assert.equal(pidAlive(pid, null), false, 'fixture: the dead owner is not alive');
    owner = `${pid}:${12345}`;
  } else if (/live owner/.test(ownerPart)) {
    const s = sleeper();
    owner = `${s.pid}:${pidStartOf(s.pid)}`;
  } else if (/same pid and another start/.test(ownerPart)) {
    const s = sleeper();
    owner = `${s.pid}:${Number(pidStartOf(s.pid)) + 1}`;
  } else assert.fail(`owner part not understood: ${ownerPart}`);
  return [{ id: PRE, labels: { 'gated.gate-testdb': worktreeHash(labelDir), 'gated.gate-testdb.owner': owner }, image: 'postgres:x' }];
}

const AC4 = specRows('gate-followups', 'AC-4');
const COL = 'container before the run (label · owner)';
// "this worktree" is the row that says so.
const HERE = spans(AC4.find((r) => /this worktree/.test(r[COL]))?.[COL] ?? '').find((s) => s.startsWith('/'));

for (const row of AC4) {
  test(`AC-4.${row.ex}: ${row[COL]} → ${row['expected']}`, { timeout: 300000 }, async () => {
    assert.ok(HERE, 'a row names this worktree');
    const root = dbRepo();
    const docker = fakeDocker(await seed(row[COL], root, HERE));
    const res = await runMechanic(root, { docker });
    const calls = dockerCalls(docker);
    const runAt = calls.findIndex((c) => c.args[0] === 'run');
    assert.ok(runAt !== -1, `the mechanic ran a container: ${JSON.stringify(calls.map((c) => c.args))}\n${res.stdout}`);
    const before = calls.slice(0, runAt);
    const touchedPre = calls.filter((c) => c.args[0] === 'rm' && c.args.some((a) => a.length >= 12 && PRE.startsWith(a)));
    const want = String(row['expected']).trim();
    if (want === 'removed') {
      assert.ok(
        before.some((c) => c.args[0] === 'rm' && c.args.includes('-f') && c.args.includes('-v') && c.args.some((a) => a.length >= 12 && PRE.startsWith(a))),
        'rm -f -v of the leftover before run',
      );
      assert.ok(!dockerContainers(docker).some((c) => c.id === PRE), 'the leftover is gone');
    } else if (want === 'preserved') {
      assert.deepEqual(touchedPre, [], 'no rm names the container');
      assert.ok(dockerContainers(docker).some((c) => c.id === PRE), 'the container is still there');
    } else {
      assert.equal(want, 'nothing removed', `expected not understood: ${want}`);
      assert.deepEqual(before.filter((c) => c.args[0] === 'rm'), [], 'no rm before run');
    }
    rmSync(root, { recursive: true, force: true });
  });
}

// ------------------------------------------------------------------- R-4

// The ways out of a run that created its container; each must end with
// `rm -f -v <id>` of that container.
const WAYS = [
  { name: 'exit 0', env: {} },
  { name: 'exit 1 (test:db fails)', env: { FAKE_TESTDB_EXIT: '1' }, status: 1 },
  { name: 'a failure inside the slot (`port` answers garbage)', env: { FAKE_DOCKER_PORT_OUT: 'garbage without a port' } },
  { name: 'SIGTERM while test:db runs', env: {}, signal: 'SIGTERM' },
  { name: 'SIGINT while test:db runs', env: {}, signal: 'SIGINT' },
];

for (const way of WAYS) {
  test(`R-4: ${way.name} → the container it created gets rm -f -v`, { timeout: 300000 }, async () => {
    const root = dbRepo();
    const docker = fakeDocker();
    const hold = join(tmp('gf-hold-'), 'release');
    const env = { ...way.env, ...(way.signal ? { FAKE_TESTDB_HOLD: hold } : {}) };
    const res = await runMechanic(root, {
      docker,
      env,
      onStart: way.signal
        ? (child) => {
            const gone = () => child.exitCode !== null || child.signalCode !== null;
            until(() => existsSync(`${hold}.started`) || gone(), 120000).then(() => {
              if (gone()) return;
              child.kill(existsSync(`${hold}.started`) ? way.signal : 'SIGKILL');
              setTimeout(() => writeFileSync(hold, ''), 3000).unref();
            });
          }
        : null,
    });
    if (way.signal) writeFileSync(hold, '');
    const ids = createdIds(docker);
    assert.equal(ids.length, 1, `one container created: ${JSON.stringify(dockerCalls(docker).map((c) => c.args))}\n${res.stdout}`);
    if (way.signal) assert.ok(existsSync(`${hold}.started`), 'the signal came while test:db ran');
    await until(() => removedWithFV(docker, ids[0]), 5000);
    assert.ok(removedWithFV(docker, ids[0]), `rm -f -v ${ids[0].slice(0, 12)} on the way out (${way.name})`);
    assert.deepEqual(dockerContainers(docker), [], 'no container left');
    if (way.status !== undefined) assert.equal(res.status, way.status, 'mechanic exit');
    rmSync(root, { recursive: true, force: true });
  });
}

// ------------------------------------------------------------------- R-5

test('R-5: container password and URL — never in FACTS (text, --json, test:db output), argv, or a file the mechanic writes; random per run', { timeout: 300000 }, async () => {
  const root = dbRepo();
  const passwords = [];
  for (const json of [false, true]) {
    const docker = fakeDocker();
    const res = await runMechanic(root, { docker, json, env: { FAKE_TESTDB_ECHO: '1', FAKE_TESTDB_EXIT: '1' } });
    const run = dockerCalls(docker).find((c) => c.args[0] === 'run' && c.id);
    assert.ok(run, `a container ran: ${res.stdout}`);
    const pw = run.password;
    assert.ok(pw && pw.length >= 16, 'a password in the docker process environment');
    passwords.push(pw);
    const url = `postgresql://postgres:${pw}@127.0.0.1:${docker.port}/postgres`;
    for (const out of [res.stdout, res.stderr]) {
      assert.ok(!out.includes(pw), `password absent from the mechanic output (${json ? '--json' : 'text'})`);
      assert.ok(!out.includes(url), 'container URL absent from the mechanic output');
    }
    if (!json) assert.match(dbLine(res.stdout), /^ran → exit 1/, 'the run is reported');
    for (const c of dockerCalls(docker)) {
      assert.ok(!c.args.some((a) => a.includes(pw)), `password absent from docker argv: ${c.args[0]}`);
      assert.ok(!c.args.some((a) => a.startsWith('POSTGRES_PASSWORD=')), '-e POSTGRES_PASSWORD carries no value');
    }
    for (const f of [...filesUnder(root), ...filesUnder(res.queue)]) {
      assert.ok(!readFileSync(f).includes(pw), `password absent from ${f}`);
    }
  }
  assert.notEqual(passwords[0], passwords[1], 'the password is random per run');
  rmSync(root, { recursive: true, force: true });
});

test('R-5: the environment DATABASE_URL_TEST — never in FACTS (text, --json), even when test:db echoes it', { timeout: 300000 }, async () => {
  const root = dbRepo();
  const s = await listen();
  servers.push(s);
  const secret = `secret-${Math.random().toString(36).slice(2)}`;
  const url = `postgresql://u:${secret}@127.0.0.1:${s.address().port}/t`;
  for (const json of [false, true]) {
    const res = await runMechanic(root, { docker: fakeDocker(), json, env: { DATABASE_URL_TEST: url, FAKE_TESTDB_ECHO: '1', FAKE_TESTDB_EXIT: '1' } });
    assert.ok(!res.stdout.includes(secret), `password of DATABASE_URL_TEST absent from FACTS (${json ? '--json' : 'text'})`);
    assert.ok(!res.stdout.includes(url), 'DATABASE_URL_TEST absent from FACTS');
    if (json) assert.equal(res.facts?.db?.run, true, `test:db ran against the environment DB: ${res.stdout.slice(0, 500)}`);
    else assert.match(dbLine(res.stdout), /^ran → exit 1/, 'the run is reported');
  }
  rmSync(root, { recursive: true, force: true });
});

// ------------------------------------------------------------------- R-6

test('R-6: every docker run and rm happens while this worktree holds the mechanic slot', { timeout: 300000 }, async () => {
  const root = dbRepo();
  // A leftover of this worktree with a dead owner: an rm before run too.
  const docker = fakeDocker([{ id: PRE, labels: { 'gated.gate-testdb': worktreeHash(root), 'gated.gate-testdb.owner': `${deadPid()}:1` }, image: 'x' }]);
  await runMechanic(root, { docker });
  const calls = dockerCalls(docker).filter((c) => c.args[0] === 'run' || c.args[0] === 'rm');
  assert.ok(calls.some((c) => c.args[0] === 'run'), 'docker run was called');
  assert.ok(rmCalls(docker).length >= 2, 'rm of the leftover and of the own container');
  const real = realpathSync(root);
  for (const c of calls) {
    const held = String(c.slot)
      .split('\n')
      .some((l) => /^#\d+ running /.test(l) && (l.includes(` ${root} mechanic `) || l.includes(` ${real} mechanic `)));
    assert.ok(held, `${c.args.slice(0, 2).join(' ')}: slot held by this worktree's mechanic:\n${c.slot}`);
  }
  rmSync(root, { recursive: true, force: true });
});

