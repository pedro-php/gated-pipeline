// Fix gate-followups — gate round 1 findings, pinned here (the suites of the
// tests stage are locked):
//   R-5   the credentials of ANY postgres URL in the FACTS are masked, also
//         when DATABASE_URL_TEST's password is a word of the text
//         (`postgres`); masking that bare password never rewrites a file
//         path, an image name or a URL scheme; a password with a stray `%`
//         is still masked as it is written
//   AC-1  a renamed trigger file (a `*.repository.ts`, a `server/**/*.db-spec.ts`,
//         a `server/test/db/**` or `server/prisma/**` file) still counts: its old
//         path is a deletion of the item's diff (changedFiles lists both paths)
//   R-4   an exception thrown inside the slot (the `use` callback throws)
//         still sends `rm -f -v <id>` and leaves no container
// Fakes: gate-followups-docker-kit.test.mjs.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/gate-followups-round1.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { redact, urlSecrets, withThrowawayPostgres } from './gate-testdb.mjs';
import { changedFiles, tierOf } from './risk-paths.mjs';
import { dbTestDecision } from './gate-mechanic.mjs';
import {
  dbRepo,
  listen,
  fakeDocker,
  runMechanic,
  createdIds,
  removedWithFV,
  dockerContainers,
  write,
  tmp,
} from './gate-followups-docker-kit.test.mjs';
import { ROOMY_MEMINFO } from './heavy-kit.mjs';

const servers = [];
const roots = [];
after(() => {
  for (const s of servers) s.close();
  for (const r of roots) rmSync(r, { recursive: true, force: true });
});

// ------------------------------------------------------------------- R-5

// A DATABASE_URL_TEST whose password is the 8-character word `postgres`
// (the default of a local Postgres) — the case that masked every `postgres`.
const WORDY = 'postgresql://postgres:postgres@localhost:5432/postgres';

test('R-5: the credentials of every other postgres URL are masked when the DATABASE_URL_TEST password is "postgres"', () => {
  const secrets = urlSecrets(WORDY);
  for (const [text, secret, masked] of [
    ['prisma: postgresql://acme:s3cr3t-dev@db:5432/acme', 's3cr3t-dev', 'prisma: postgresql://***@db:5432/acme'],
    ['pg: postgres://app:hunter2@10.0.0.5/app?sslmode=disable', 'hunter2', 'pg: postgres://***@10.0.0.5/app?sslmode=disable'],
    ['two: postgresql://a:one1@h/x and POSTGRESQL://b:two2@h/y', 'one1', 'two: postgresql://***@h/x and POSTGRESQL://***@h/y'],
  ]) {
    const out = redact(text, secrets);
    assert.ok(!out.includes(secret), `credentials masked: ${out}`);
    assert.equal(out, masked);
  }
  // The environment URL itself, wherever it shows, is gone whole.
  assert.equal(redact(`connecting to ${WORDY}\n`, secrets), 'connecting to ***\n');
});

test('R-5: masking the bare password "postgres" leaves file paths, image names and URL schemes as they are', () => {
  const secrets = urlSecrets(WORDY);
  for (const text of [
    'server/prisma/migrations/20261007_postgres_vector/migration.sql',
    'infra/postgres/init.sql',
    'docker/postgres.conf',
    'scripts/postgres-backup.sh',
    'image postgres:16.4-alpine',
    'docker.io/library/postgres:16.4-alpine',
    'postgresql://***@db:5432/acme',
    'postgres://***@db/acme',
    'schemes postgresql:// and postgres://',
  ])
    assert.equal(redact(text, secrets), text, `left as it is: ${text}`);
});

test('R-5: the bare password "postgres" is still masked where it stands alone', () => {
  const secrets = urlSecrets(WORDY);
  for (const [text, masked] of [
    ['PGPASSWORD=postgres', 'PGPASSWORD=***'],
    ['password: "postgres"', 'password: "***"'],
    ["password 'postgres' rejected.", "password '***' rejected."],
    ['the password is postgres.', 'the password is ***.'],
    ['postgres', '***'],
  ])
    assert.equal(redact(text, secrets), masked, text);
});

test('R-5: a password with a stray % is masked as it is written, and so is its URL', () => {
  const url = 'postgresql://u:abc%zzsecretlong@localhost:5432/db';
  const secrets = urlSecrets(url);
  assert.ok(secrets.includes(url), 'the URL is a secret');
  assert.ok(secrets.includes('abc%zzsecretlong'), `the raw password is a secret: ${JSON.stringify(secrets)}`);
  const out = redact(`password=abc%zzsecretlong\nurl ${url}\n`, secrets);
  assert.ok(!out.includes('secretlong'), `masked: ${out}`);
  assert.equal(out, 'password=***\nurl ***\n');
  // A password that decodes is masked both ways.
  const enc = urlSecrets('postgresql://u:p%40ssw0rd-long@h/db');
  assert.equal(redact('raw p%40ssw0rd-long · decoded p@ssw0rd-long', enc), 'raw *** · decoded ***');
});

test('R-5: a long random password (the container\'s) is masked wherever it shows, glued or not', () => {
  const pw = 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4';
  const url = `postgresql://postgres:${pw}@127.0.0.1:5555/postgres`;
  const out = redact(`x${pw}y · /tmp/${pw}/z · ${url} · pw=${pw}`, [url, pw]);
  assert.ok(!out.includes(pw), `masked everywhere: ${out}`);
  assert.equal(out, 'x***y · /tmp/***/z · *** · pw=***');
});

test('R-5: the mechanic FACTS keep a changed path that holds the DATABASE_URL_TEST password, and mask the URL (text and --json)', { timeout: 300000 }, async () => {
  const migration = 'server/prisma/migrations/20261007000000_postgres_vector/migration.sql';
  const root = dbRepo((r) => write(r, migration, 'CREATE EXTENSION IF NOT EXISTS vector;\n'));
  roots.push(root);
  const s = await listen();
  servers.push(s);
  const url = `postgresql://postgres:postgres@127.0.0.1:${s.address().port}/postgres`;
  for (const json of [false, true]) {
    const res = await runMechanic(root, { docker: fakeDocker(), json, env: { DATABASE_URL_TEST: url, FAKE_TESTDB_ECHO: '1', FAKE_TESTDB_EXIT: '1' } });
    assert.ok(!res.stdout.includes(url), `DATABASE_URL_TEST absent from the FACTS (${json ? '--json' : 'text'})`);
    assert.ok(!res.stdout.includes('***ql://'), `no mangled URL scheme: ${res.stdout.slice(0, 600)}`);
    if (json) {
      assert.ok(res.facts, `--json FACTS: ${res.stdout.slice(0, 400)}${res.stderr.slice(0, 400)}`);
      assert.ok(res.facts.files.includes(migration), `the changed path as it is: ${JSON.stringify(res.facts.files)}`);
      assert.equal(res.facts.db?.run, true, 'test:db ran');
      assert.match(String(res.facts.db?.tail), /connecting to \*\*\*/, `the URL echoed by test:db is masked: ${res.facts.db?.tail}`);
    } else {
      assert.ok(res.stdout.split('\n').includes(`- ${migration}`), `Changed files lists the path as it is:\n${res.stdout}`);
    }
  }
});

// ------------------------------------------------------------------- AC-1 (renames)

const BODY = Array.from({ length: 40 }, (_, i) => `export const line${i} = ${i}; // body`).join('\n') + '\n';

function renameRepo(seed) {
  const root = mkdtempSync(join(tmpdir(), 'gf-rename-'));
  roots.push(root);
  const git = (...args) => {
    const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: root, encoding: 'utf8' });
    assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
    return r.stdout;
  };
  git('init', '-q', '-b', 'development');
  for (const [p, t] of Object.entries(seed)) {
    mkdirSync(dirname(join(root, p)), { recursive: true });
    writeFileSync(join(root, p), t);
  }
  git('add', '-A');
  git('commit', '-qm', 'base');
  git('checkout', '-qb', 'fix/x');
  return { root, git };
}

for (const [name, from, to, how] of [
  ['a repository renamed to a non-repository name, committed', 'server/src/o/pedido.repository.ts', 'server/src/o/pedido.store.ts', 'commit'],
  ['a repository renamed, staged only (git mv)', 'server/src/o/pedido.repository.ts', 'server/src/o/pedido.store.ts', 'stage'],
  ['a db-spec renamed to a plain spec, committed', 'server/src/o/pedido.has-pending.db-spec.ts', 'server/src/o/pedido.has-pending.spec.ts', 'commit'],
  ['a server/test/db file moved out, committed', 'server/test/db/global-setup.ts', 'server/test/global-setup.ts', 'commit'],
  ['a server/prisma file moved out, committed', 'server/prisma/seed.ts', 'server/scripts/seed.ts', 'commit'],
]) {
  test(`AC-1 (deleted files count): ${name} — the old path is in the diff and test:db runs`, () => {
    const { root, git } = renameRepo({ [from]: BODY, 'server/src/o/pedido.service.ts': 'export {};\n' });
    mkdirSync(dirname(join(root, to)), { recursive: true });
    git('mv', from, to);
    if (how === 'commit') git('commit', '-qm', 'rename');
    const files = changedFiles(root);
    assert.ok(files.includes(from), `old path listed: ${JSON.stringify(files)}`);
    assert.ok(files.includes(to), `new path listed: ${JSON.stringify(files)}`);
    assert.deepEqual(dbTestDecision({ files }), { run: true, reason: null }, `files=${JSON.stringify(files)}`);
  });
}

// Without a `development` to fork from, only the uncommitted diff (against
// HEAD) lists the item's changes: a staged rename there counts the same.
test('AC-1 (deleted files count): with no development branch, a staged rename of a repository still lists the old path and runs test:db', () => {
  const { root, git } = renameRepo({ 'server/src/o/pedido.repository.ts': BODY });
  git('branch', '-D', 'development');
  git('mv', 'server/src/o/pedido.repository.ts', 'server/src/o/pedido.store.ts');
  const files = changedFiles(root);
  assert.deepEqual(files, ['server/src/o/pedido.repository.ts', 'server/src/o/pedido.store.ts']);
  assert.deepEqual(dbTestDecision({ files }), { run: true, reason: null });
});

test('AC-1: a rename the item made of a non-trigger file lists both paths and still reads no repository change; the tier reads a deleted path without failing', () => {
  const { root, git } = renameRepo({ 'server/src/o/a.service.ts': BODY, 'server/src/o/guards/x.guard.ts': BODY });
  git('mv', 'server/src/o/a.service.ts', 'server/src/o/b.service.ts');
  git('mv', 'server/src/o/guards/x.guard.ts', 'server/src/o/y.ts');
  git('commit', '-qm', 'rename');
  const files = changedFiles(root);
  assert.deepEqual(files, ['server/src/o/a.service.ts', 'server/src/o/b.service.ts', 'server/src/o/guards/x.guard.ts', 'server/src/o/y.ts']);
  assert.deepEqual(dbTestDecision({ files }), { run: false, reason: 'no repository changed' });
  // The guard moved out of guards/: its old path still makes the change a perms change.
  const tier = tierOf(root);
  assert.ok(tier.axes.includes('perms'), `the old guard path counts: ${JSON.stringify(tier)}`);
});

// ------------------------------------------------------------------- R-4

test('R-4: an exception thrown inside the slot still removes the container (rm -f -v <id>), and none is left', { timeout: 120000 }, async () => {
  const root = dbRepo();
  roots.push(root);
  const fake = fakeDocker();
  const saved = { ...process.env };
  Object.assign(process.env, {
    GATE_DOCKER_CMD: fake.cmd,
    FAKE_DOCKER_LOG: fake.log,
    FAKE_DOCKER_STATE: fake.state,
    FAKE_DOCKER_PORT: String(fake.port),
    FAKE_HEAVY_CLI: join(root, '.claude', 'hooks', 'heavy-slot.mjs'),
    GATE_TESTDB_READY_MS: '2000',
    HEAVY_SLOT_DIR: tmp('gf-r4-queue-'),
    // Roomy fake meminfo: the slot's memory admission (AC-7) must not hang on host free RAM.
    HEAVY_MEMINFO: ROOMY_MEMINFO,
  });
  const handlers = () => process.listenerCount('SIGTERM') + process.listenerCount('SIGINT');
  const before = handlers();
  try {
    let seen = null;
    await assert.rejects(
      withThrowawayPostgres(root, async (url) => {
        seen = url;
        throw new Error('boom inside the slot');
      }),
      /boom inside the slot/,
    );
    assert.match(String(seen), /^postgresql:\/\/postgres:[^@]+@127\.0\.0\.1:\d+\/postgres$/, 'use ran against the container');
    const ids = createdIds(fake);
    assert.equal(ids.length, 1, 'one container created');
    assert.ok(removedWithFV(fake, ids[0]), `rm -f -v ${ids[0].slice(0, 12)} after the exception`);
    assert.deepEqual(dockerContainers(fake), [], 'no container left');
    assert.equal(handlers(), before, 'no signal handler left behind');
  } finally {
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  }
});
