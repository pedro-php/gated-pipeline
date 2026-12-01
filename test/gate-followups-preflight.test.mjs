// Fix gate-followups — two holes the preflight found, written at
// implementation (no example row names these cases):
//   AC-8  the idiom's alias is watched with the same method set as
//         `describe` (skip | only | todo | skipIf | runIf): `suite.skipIf(true)(…)`
//         and `suite.runIf(false)(…)` switch a db suite off, and reading
//         `suite.skip` as a value hands the skip on. Calling the alias, `.each`
//         and the same method on another identifier stay unflagged.
//   AC-2  a test:db that exits 0 after server/test/db/global-setup.ts said the
//   AC-3  `*.db-spec.ts suites are skipped` proved nothing: the `DB tests:` line
//         is `fail — …` and mechanicFailed is true — against the environment's
//         DATABASE_URL_TEST and against the disposable container alike. Never
//         `ran → exit 0` for a run that ran no db-spec.
//   R-5   that output still reaches the FACTS (text and --json) masked.
//
// The skip messages are read from the repository's own global-setup.ts, so
// rewording them there breaks this suite instead of the gate going blind.
// Fakes: gate-followups-docker-kit.test.mjs.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/gate-followups-preflight.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeRepo, write } from './test-kit.mjs';
import { snapshotTree, weakenedHits } from './gate-diff.mjs';
import {
  dbRepo,
  listen,
  fakeDocker,
  runMechanic,
  dbLine,
  dockerContainers,
  createdIds,
  removedWithFV,
  testdbCalls,
} from './gate-followups-docker-kit.test.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

const temps = [];
const servers = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
  for (const s of servers) s.close();
});

// ------------------------------------------------------------ AC-8 (aliases)

const IDIOM = (name) => `const ${name} = dbTestsEnabled() ? describe : describe.skip;`;
const HEAD = ["import { dbTestsEnabled } from '../../test/db/test-prisma';", ''];
const BODY = ["describe('pedido', () => {", "  it('lê', () => {", '    expect(1).toBe(1);', '  });', '});', ''];
const DB_SPEC = 'server/src/o/pedido.db-spec.ts';

// The hits of one added line in a db-spec that already holds `aliases`.
function aliasHits(aliases, line) {
  const root = makeRepo({ 'server/src/o/outro.ts': 'export const o = 1;\n' });
  temps.push(root);
  const before = [...HEAD, ...aliases.map(IDIOM), '', ...BODY];
  write(root, DB_SPEC, before.join('\n'));
  const from = snapshotTree(root);
  const after = [...before.slice(0, -1), line, ''];
  write(root, DB_SPEC, after.join('\n'));
  const hits = weakenedHits(root, from, snapshotTree(root)).filter((h) => h.path === DB_SPEC);
  return { hits, lineNo: after.length - 1 };
}

const flagged = ({ hits, lineNo }) => hits.some((h) => h.kind === 'skip-added' && h.line === lineNo);

for (const [aliases, line] of [
  [['suite'], "suite.skipIf(true)('x', () => {});"],
  [['suite'], "suite.runIf(false)('x', () => {});"],
  [['suite'], "suite.runIf(temBanco)('x', () => {});"],
  [['suite', 'dbSuite'], "dbSuite.skipIf(true)('x', () => {});"],
  [['suite'], 'suite . skipIf ( true )(\'x\', () => {});'],
  [['suite'], 'const desligada = suite.skip;'],
  [['suite'], "desligar(suite.only, 'x');"],
]) {
  test(`AC-8: alias ${aliases.join(', ')} + ${line} → skip-added`, () => {
    const r = aliasHits(aliases, line);
    assert.ok(flagged(r), `skip-added on line ${r.lineNo}: ${JSON.stringify(r.hits)}`);
  });
}

for (const [aliases, line] of [
  [['suite'], "suite('x', () => {});"],
  [['suite'], "suite.each([[1]])('x %s', () => {});"],
  [['suite'], 'fila.skipIf(true);'],
  [['suite'], 'fila.runIf(false);'],
  [['suite'], 'cfg.suite.skipIf(true);'],
  [['suite'], 'const suiteSkip = 1;'],
  [[], "suite.skipIf(true)('x', () => {});"],
]) {
  test(`AC-8: alias ${aliases.join(', ') || 'nenhum'} + ${line} → nenhuma`, () => {
    const { hits } = aliasHits(aliases, line);
    assert.deepEqual(hits, [], 'no hit of any kind');
  });
}

// The alias stands for `describe`: every method `describe.<m>` is flagged for
// is flagged on the alias too — one set, not two lists that drift apart.
for (const m of ['skip', 'only', 'todo', 'skipIf', 'runIf']) {
  test(`AC-8: describe.${m} and the alias's .${m} are both skip-added`, () => {
    for (const subject of ['describe', 'suite']) {
      const r = aliasHits(['suite'], `${subject}.${m}('x', () => {});`);
      assert.ok(flagged(r), `${subject}.${m}( on line ${r.lineNo}: ${JSON.stringify(r.hits)}`);
    }
  });
}

// ------------------------------------- AC-2 / AC-3 (test:db that skipped all)

// The stderr messages global-setup.ts prints when it skips every db suite,
// with each `${…}` filled by a reason that carries `url`.
function skipMessages() {
  const text = readFileSync(join(REPO, 'server', 'test', 'db', 'global-setup.ts'), 'utf8');
  const found = [...text.matchAll(/process\.stderr\.write\(\s*(['"`])([\s\S]*?)\1\s*,?\s*\)/g)]
    .map((m) => m[2])
    .filter((t) => /skipped/.test(t));
  assert.ok(found.length >= 1, 'global-setup.ts prints a skip message on stderr');
  return found.map((t) => (url) => t.replace(/\$\{[^}]*\}/g, `connect ECONNREFUSED ${url}`).replace(/\\n/g, '\n'));
}

// A test:db that logs the URL it got, prints `message` on stderr and then
// enough of a Jest report that the message is out of the last 25 lines, and
// exits 0 — what the real one does when global-setup found no database.
const skippingTestdb = (message) =>
  [
    "import { appendFileSync } from 'node:fs';",
    'const url = process.env.DATABASE_URL_TEST ?? null;',
    "appendFileSync(process.env.FAKE_TESTDB_LOG, JSON.stringify({ url }) + '\\n');",
    `process.stderr.write(${JSON.stringify(message('<URL>'))}.split('<URL>').join(String(url)));`,
    "for (let i = 1; i <= 40; i++) process.stderr.write('skipped  pedido ' + i + '\\n');",
    "process.stderr.write('Test Suites: 3 skipped, 0 of 3 total\\nTests:       40 skipped, 40 total\\n');",
    'process.exit(0);',
    '',
  ].join('\n');

// The excerpt the text FACTS print under the `- DB tests:` line.
function excerptUnderDbLine(stdout) {
  const rows = stdout.split('\n');
  const at = rows.findIndex((l) => l.startsWith('- DB tests:'));
  const out = [];
  for (const l of rows.slice(at + 1)) {
    if (!l.startsWith('  ')) break;
    out.push(l);
  }
  return out.join('\n');
}

const messages = skipMessages();
for (const [i, message] of messages.entries()) {
  for (const via of ['container', 'env']) {
    const json = (i + (via === 'env' ? 1 : 0)) % 2 === 1;
    test(`AC-2/AC-3: test:db exits 0 after global-setup message ${i + 1} (${via}${json ? ', --json' : ''}) → fail — …, mechanicFailed, output masked`, { timeout: 300000 }, async () => {
      const root = dbRepo(undefined, { 'testdb.mjs': skippingTestdb(message) });
      temps.push(root);
      let url;
      const docker = fakeDocker();
      if (via === 'env') {
        const s = await listen();
        servers.push(s);
        url = `postgresql://u:pw-${Math.random().toString(36).slice(2)}x9@127.0.0.1:${s.address().port}/t`;
      }
      const res = await runMechanic(root, { docker, json, env: { DATABASE_URL_TEST: url } });
      const ran = testdbCalls(res.testdbLog);
      assert.equal(ran.length, 1, `test:db ran once: ${JSON.stringify(ran)}\n${res.stderr.slice(-1500)}`);
      const gotUrl = String(ran[0].url);
      const secret = new URL(gotUrl).password;
      assert.ok(secret.length >= 8, 'the URL test:db got has a password');

      assert.equal(res.status, 1, `mechanicFailed: a run that skipped every db-spec fails\n${res.stdout}`);
      if (json) {
        const db = res.facts?.db ?? {};
        assert.ok(String(db.failure ?? '').length > 0, `db.failure is set: ${JSON.stringify(db)}`);
        const tail = String(db.tail ?? '');
        assert.match(tail, /suites are skipped/, `db.tail carries the skip message: ${tail}`);
        assert.ok(!res.stdout.includes(secret), 'no password in --json');
        assert.ok(!res.stdout.includes(gotUrl), 'no URL in --json');
      } else {
        const line = dbLine(res.stdout);
        assert.ok(line.startsWith('fail — '), `DB tests line starts with "fail — ": "${line}"`);
        assert.doesNotMatch(line, /^ran → /, 'never ran → for a run that ran no db-spec');
        assert.match(line, /db-spec/, `the line says the db-specs were skipped: "${line}"`);
        if (via === 'container') assert.match(line, /\(container descartável\)$/, `which DB: "${line}"`);
        else assert.doesNotMatch(line, /container/, `which DB: "${line}"`);
        assert.doesNotMatch(line, /postgres(ql)?:\/\//, 'no URL on the DB tests line');
        assert.ok(!line.includes(new URL(gotUrl).port), 'no port on the DB tests line');
        const excerpt = excerptUnderDbLine(res.stdout);
        assert.match(excerpt, /suites are skipped/, `the excerpt under the DB tests line shows why: ${excerpt}`);
        if (message('<URL>').includes('<URL>')) assert.match(excerpt, /\*\*\*/, 'the URL in the excerpt is masked');
        assert.ok(!res.stdout.includes(secret), 'no password in the FACTS');
        assert.ok(!res.stdout.includes(gotUrl), 'no URL in the FACTS');
      }
      assert.doesNotMatch(res.stdout, /skipped: no DB/, 'never skipped: no DB');

      if (via === 'container') {
        const ids = createdIds(docker);
        assert.equal(ids.length, 1, 'one container created');
        assert.ok(removedWithFV(docker, ids[0]), 'rm -f -v <id> at the end');
        assert.deepEqual(dockerContainers(docker), [], 'no container left');
      } else {
        assert.equal(gotUrl, url, 'test:db got the environment DATABASE_URL_TEST');
        assert.deepEqual(createdIds(docker), [], 'no container for a reachable DATABASE_URL_TEST');
      }
    });
  }
}

// A Jest report that counts some skipped tests is not global-setup's message.
test('AC-2: a passing test:db whose report counts skipped tests is still ran → exit 0', { timeout: 300000 }, async () => {
  const report = () => 'Test Suites: 3 passed, 3 total\nTests:       2 skipped, 8 passed, 10 total\n';
  const root = dbRepo(undefined, { 'testdb.mjs': skippingTestdb(report) });
  temps.push(root);
  const docker = fakeDocker();
  const res = await runMechanic(root, { docker });
  assert.equal(dbLine(res.stdout), 'ran → exit 0 (container descartável)', res.stdout);
  assert.equal(res.status, 0, `mechanic passes:\n${res.stdout}`);
});
