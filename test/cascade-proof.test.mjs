// Item cascata-modelo-barato-primeiro — AC-6 preflight fixes, pinned: the proof
// of a missing title and the cascade record re-reading state before it saves.
// The mutant-only proof (`--with-test` file as the guarding test of an exact run) is superseded
// by pipeline-essencial AC-1.g: a `--mutant` refute now always goes to opus with no Stryker run.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/cascade-proof.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { scrubEnv } from './heavy-kit.mjs';
import { mutationRepo, strykerEnv, strykerCalls, wf, write, read, walkTo, openRound, mutantAt } from './test-kit.mjs';

scrubEnv();
const STATE = '.claude/state/current.json';
const SRC = 'server/src/plain.ts';
const TITLE = 'proof title';
const FAILING = `import { test } from 'node:test';\nimport assert from 'node:assert/strict';\ntest('${TITLE}', () => {\n  assert.equal(1, 2);\n});\n`;
const PASSING = `import { test } from 'node:test';\nimport assert from 'node:assert/strict';\ntest('${TITLE}', () => {\n  assert.equal(1, 1);\n});\n`;

const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});
const stateOf = (root) => JSON.parse(read(root, STATE));
const body = (n) => Array.from({ length: n }, (_, i) => `export const v${i + 1} = ${i + 1};`).join('\n') + '\n';
const reportOf = (line, status) => ({ FAKE_REPORTS: JSON.stringify({ server: { files: { 'src/plain.ts': { mutants: [mutantAt(line, status)] } } } }) });

function item() {
  const root = mutationRepo({ [SRC]: 'export {};\n', 'server/package.json': '{}\n', 'server/src/plain.spec.ts': "it('p', () => {});\n" });
  temps.push(root);
  walkTo(root, 'validation', 'feature');
  write(root, SRC, body(20));
  const r = openRound((args) => wf(root, args, strykerEnv(root, reportOf(1, 'Killed'))));
  assert.equal(r.status, 0, `fixture round start: ${r.stderr}${r.stdout}`);
  return root;
}

test('AC-6: a --name that matches no test of the file is proof none, routed to opus', () => {
  const root = item();
  write(root, 'proof.test.mjs', FAILING);
  const r = wf(root, ['cascade', 'refute', 'R1', 'stands', '--test', 'proof.test.mjs', '--name', 'a title nobody wrote'], strykerEnv(root));
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.deepEqual(r.json, { route: 'opus', proof: 'none' });
  assert.equal(stateOf(root).cascade.refute['1/R1'], 'opus');
});

// pipeline-essencial AC-1.g: the directed hunt (`gate-mutate --target … --exact --with-test`) is
// gone, so `--mutant` has no mutant-only proof: a passing named test is proof none, routed to opus,
// and no Stryker run starts.
test('pipeline-essencial AC-1.g: --mutant with a passing named test is proof none, routed to opus, with no Stryker run', () => {
  const root = item();
  write(root, 'server/proof.test.mjs', PASSING);
  const env = strykerEnv(root, reportOf(9, 'Killed'));
  const before = strykerCalls(root).length;
  const r = wf(root, ['cascade', 'refute', 'R1', 'refuted', '--test', 'server/proof.test.mjs', '--name', TITLE, '--mutant', `${SRC}:9`], env);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.deepEqual(r.json, { route: 'opus', proof: 'none' });
  assert.equal(stateOf(root).cascade.refute['1/R1'], 'opus');
  assert.equal(strykerCalls(root).length, before, 'no directed mutant hunt runs');
});

test('AC-6: the cascade record re-reads state, so a field written during the measuring survives', () => {
  const root = item();
  // The test under measurement writes a field into the state while it runs.
  const writer =
    `import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { readFileSync, writeFileSync } from 'node:fs';\n` +
    `import { fileURLToPath } from 'node:url';\nimport { join, dirname } from 'node:path';\n` +
    `test('${TITLE}', () => {\n  const f = join(dirname(fileURLToPath(import.meta.url)), '${STATE}');\n` +
    `  const s = JSON.parse(readFileSync(f, 'utf8'));\n  s.otherProcessField = 'kept';\n  writeFileSync(f, JSON.stringify(s, null, 2) + '\\n');\n  assert.equal(1, 2);\n});\n`;
  write(root, 'proof.test.mjs', writer);
  const r = wf(root, ['cascade', 'refute', 'R1', 'stands', '--test', 'proof.test.mjs', '--name', TITLE], strykerEnv(root));
  assert.equal(r.status, 0, r.stderr + r.stdout);
  const s = stateOf(root);
  assert.equal(s.otherProcessField, 'kept');
  assert.equal(s.cascade.refute['1/R1'], 'sonnet');
});

import { readFileSync, existsSync } from 'node:fs';

const NON_ASSERTION =`import { test } from 'node:test';\ntest('${TITLE}', () => {\n  const o = null;\n  o.x();\n});\n`;
const reportLines = (specs) => ({ FAKE_REPORTS: JSON.stringify({ server: { files: { 'src/plain.ts': { mutants: specs.map(([l, s]) => mutantAt(l, s)) } } } }) });

test('cascata-modelo-barato-primeiro AC-6 a named test failing by a non-assertion error is proof wrong-reason, routed to opus', () => {
  const root = item();
  write(root, 'proof.test.mjs', NON_ASSERTION);
  const r = wf(root, ['cascade', 'refute', 'R1', 'stands', '--test', 'proof.test.mjs', '--name', TITLE], strykerEnv(root));
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.deepEqual(r.json, { route: 'opus', proof: 'wrong-reason' });
  assert.equal(stateOf(root).cascade.refute['1/R1'], 'opus');
});

test('cascata-modelo-barato-primeiro AC-6 --mutant on a line the report has no mutant for is proof none, routed to opus', () => {
  const root = item();
  write(root, 'server/proof.test.mjs', PASSING);
  const r = wf(root, ['cascade', 'refute', 'R1', 'refuted', '--test', 'server/proof.test.mjs', '--name', TITLE, '--mutant', `${SRC}:9`], strykerEnv(root, reportLines([[10, 'Killed']])));
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.deepEqual(r.json, { route: 'opus', proof: 'none' });
  assert.equal(stateOf(root).cascade.refute['1/R1'], 'opus');
});

test('cascata-modelo-barato-primeiro AC-6 --mutant with a test that fails on the current code is never mutant-only', () => {
  const root = item();
  write(root, 'proof.test.mjs', FAILING);
  const r = wf(root, ['cascade', 'refute', 'R1', 'refuted', '--test', 'proof.test.mjs', '--name', TITLE, '--mutant', `${SRC}:9`], strykerEnv(root, reportLines([[9, 'Killed']])));
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.notEqual(r.json.proof, 'mutant-only');
  assert.equal(r.json.route, 'opus');
});

// The `--exact` tests of gate-mutate (separate exact report, per-line tally, unknown-file
// rejection, exit 2 on Stryker failure / unreadable prediction file) were dropped: pipeline-essencial
// AC-1.g removes `--target` and `--exact` from gate-mutate. What still holds through the CLI is
// pinned below.
test('pipeline-essencial AC-1.g: cascade refute --mutant leaves the main mutation report byte-identical and goes to opus with no proof', () => {
  const root = item();
  const main = join(root, 'server/reports/mutation/mutation.json');
  const beforeBytes = readFileSync(main);
  write(root, 'proof.test.mjs', PASSING);
  const c = wf(root, ['cascade', 'refute', 'R1', 'refuted', '--test', 'proof.test.mjs', '--name', TITLE, '--mutant', `${SRC}:9`], strykerEnv(root, reportLines([[9, 'Killed'], [9, 'Survived']])));
  assert.equal(c.status, 0, c.stderr + c.stdout);
  assert.deepEqual(c.json, { route: 'opus', proof: 'none' });
  assert.deepEqual(readFileSync(main), beforeBytes, 'main report untouched by cascade refute --mutant');
  assert.ok(!existsSync(join(root, 'server/reports/mutation/mutation-exact.json')), 'no exact report is written');
});

import { spawn } from 'node:child_process';

// A test under measurement that holds the measuring open (flag `measuring.flag`) until the outer
// test lets it go (`go.flag`), then fails by assertion: proof red, route sonnet.
const HELD =
  `import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { existsSync, writeFileSync } from 'node:fs';\n` +
  `import { fileURLToPath } from 'node:url';\nimport { join, dirname } from 'node:path';\nconst here = dirname(fileURLToPath(import.meta.url));\n` +
  `test('${TITLE}', async () => {\n  writeFileSync(join(here, 'measuring.flag'), '1');\n  const until = Date.now() + 30000;\n` +
  `  while (!existsSync(join(here, 'go.flag')) && Date.now() < until) await new Promise((r) => setTimeout(r, 50));\n  assert.equal(1, 2);\n});\n`;

// `cascade refute` on HELD, with `during(root)` run while it measures.
async function refuteWhile(root, during) {
  write(root, 'proof.test.mjs', HELD);
  const child = spawn('node', [join(root, '.claude', 'hooks', 'wf.mjs'), 'cascade', 'refute', 'R1', 'stands', '--test', 'proof.test.mjs', '--name', TITLE], {
    cwd: root,
    env: { ...process.env, CLAUDE_CODE_SESSION_ID: 's-1', CLAUDE_CODE_CHILD_SESSION: '', ...strykerEnv(root) },
  });
  let stdout = '';
  let stderr = '';
  let code = null;
  child.stdout.on('data', (d) => (stdout += d));
  child.stderr.on('data', (d) => (stderr += d));
  const closed = new Promise((res) => child.on('close', (c) => res((code = c))));
  const until = Date.now() + 60000;
  while (!existsSync(join(root, 'measuring.flag')) && code === null && Date.now() < until) await new Promise((r) => setTimeout(r, 50));
  assert.ok(existsSync(join(root, 'measuring.flag')), `the measuring started: ${stderr}${stdout}`);
  during(root);
  write(root, 'go.flag', '1');
  const status = await closed;
  return { status, stdout, stderr };
}

test('cascata-modelo-barato-primeiro AC-6 cascade refute saves no record when the item is abandoned while it measures — the item does not come back, the route is still printed', async () => {
  const root = item();
  const r = await refuteWhile(root, () => {
    const ab = wf(root, ['abandon'], strykerEnv(root));
    assert.equal(ab.status, 0, ab.stderr + ab.stdout);
    assert.ok(!existsSync(join(root, STATE)), 'abandoned: no active item');
  });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.deepEqual(JSON.parse(r.stdout), { route: 'sonnet', proof: 'red' });
  assert.ok(!existsSync(join(root, STATE)), 'the abandoned item stays abandoned');
  assert.match(r.stderr, /no longer active/);
});

test('cascata-modelo-barato-primeiro AC-6 cascade refute saves no record into another item that replaced its own while it measured', async () => {
  const root = item();
  const r = await refuteWhile(root, () => {
    const s = stateOf(root);
    delete s.cascade;
    write(root, STATE, `${JSON.stringify({ ...s, item: 'another-item', slug: 'another-item' }, null, 2)}\n`);
  });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.deepEqual(JSON.parse(r.stdout), { route: 'sonnet', proof: 'red' });
  const s = stateOf(root);
  assert.equal(s.item, 'another-item');
  assert.equal(s.cascade ?? null, null, 'the other item gets no cascade record');
});

// A passing test, a failing one whose title contains the first's, and two failing tests that
// share a title under different describes.
const NAMED =
  `import { test, describe } from 'node:test';\nimport assert from 'node:assert/strict';\n` +
  `test('R1 null input', () => {\n  assert.equal(1, 1);\n});\n` +
  `test('R1 null input on the second account', () => {\n  assert.equal(1, 2);\n});\n` +
  `describe('suite A', () => {\n  test('dup', () => {\n    assert.equal(1, 2);\n  });\n});\n` +
  `describe('suite B', () => {\n  test('dup', () => {\n    assert.equal(1, 2);\n  });\n});\n`;

test('cascata-modelo-barato-primeiro AC-6 --name measures the named test only: a longer title that contains it, or a title two tests share, is never its proof', () => {
  const root = item();
  write(root, 'proof.test.mjs', NAMED);
  const refute = (name) => wf(root, ['cascade', 'refute', 'R1', 'stands', '--test', 'proof.test.mjs', '--name', name], strykerEnv(root));
  assert.deepEqual(refute('R1 null input').json, { route: 'opus', proof: 'none' }, 'the named test passes');
  assert.deepEqual(refute('R1 null input on the second account').json, { route: 'sonnet', proof: 'red' }, 'the exact title is measured');
  assert.deepEqual(refute('dup').json, { route: 'opus', proof: 'none' }, 'two tests answer to dup: nothing measured');
  assert.deepEqual(refute('suite A › dup').json, { route: 'sonnet', proof: 'red' }, 'the full name picks one');
});

test('cascata-modelo-barato-primeiro AC-6 cascade refute saves no record into a new item with the same name but another creation date', async () => {
  const root = item();
  const r = await refuteWhile(root, () => {
    const s = stateOf(root);
    delete s.cascade;
    write(root, STATE, `${JSON.stringify({ ...s, created: '2000-01-01' }, null, 2)}\n`);
  });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.deepEqual(JSON.parse(r.stdout), { route: 'sonnet', proof: 'red' });
  const s = stateOf(root);
  assert.equal(s.created, '2000-01-01');
  assert.equal(s.cascade ?? null, null, 'the replacing item gets no cascade record');
});

test('cascata-modelo-barato-primeiro AC-6 --name measures a failing test nested in a describe by its own title', () => {
  const root = item();
  write(
    root,
    'proof.test.mjs',
    `import { test, describe } from 'node:test';\nimport assert from 'node:assert/strict';\ndescribe('outer suite', () => {\n  test('${TITLE}', () => {\n    assert.equal(1, 2);\n  });\n});\n`,
  );
  const r = wf(root, ['cascade', 'refute', 'R1', 'stands', '--test', 'proof.test.mjs', '--name', TITLE], strykerEnv(root));
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.deepEqual(r.json, { route: 'sonnet', proof: 'red' });
});

import { chmodSync } from 'node:fs';

// A fake Jest bin (the server's `npx jest --json --outputFile=<o> <file>`): the report Jest writes
// for describe('PlainService') › 'rejects the second account', describe('PlainService') › describe('twice')
// › 'dup' and describe('Other') › 'dup', all three failing by an expect() assertion. Jest names each
// result by fullName = describe titles and title joined by a plain space.
const FAKE_JEST =
  '#!/usr/bin/env node\n' +
  "const fs = require('node:fs');\n" +
  "const out = process.argv.find((a) => a.startsWith('--outputFile=')).slice('--outputFile='.length);\n" +
  "const file = process.cwd() + '/' + process.argv[process.argv.length - 1];\n" +
  "const failure = ['Error: expect(received).toBe(expected) // Object.is equality\\n\\nExpected: 1\\nReceived: 2'];\n" +
  "const one = (ancestorTitles, title) => ({ ancestorTitles, title, fullName: [...ancestorTitles, title].join(' '), status: 'failed', failureMessages: failure });\n" +
  "const asserts = [one(['PlainService'], 'rejects the second account'), one(['PlainService', 'twice'], 'dup'), one(['Other'], 'dup')];\n" +
  "fs.writeFileSync(out, JSON.stringify({ testResults: [{ name: file, status: 'failed', assertionResults: asserts }] }));\n" +
  'process.exit(1);\n';

test('cascata-modelo-barato-primeiro AC-6 --name finds a Jest test nested in a describe by its own title, its full name or its describe path — never by the tail of a title, nor a title two tests share', () => {
  const root = item();
  write(root, 'server/node_modules/.bin/jest', FAKE_JEST);
  chmodSync(join(root, 'server/node_modules/.bin/jest'), 0o755);
  const SPEC = 'server/src/plain.refute.spec.ts';
  write(root, SPEC, "describe('PlainService', () => { it('rejects the second account', () => { expect(2).toBe(1); }); });\n");
  const refute = (name) => wf(root, ['cascade', 'refute', 'R1', 'stands', '--test', SPEC, '--name', name], strykerEnv(root)).json;
  const RED = { route: 'sonnet', proof: 'red' };
  const NONE = { route: 'opus', proof: 'none' };
  assert.deepEqual(refute('rejects the second account'), RED, 'its own title');
  assert.deepEqual(refute('PlainService rejects the second account'), RED, 'its full name, as Jest reports it');
  assert.deepEqual(refute('PlainService › rejects the second account'), RED, 'its describe path, as Jest prints a failure');
  assert.deepEqual(refute('the second account'), NONE, 'the tail of a longer title names nothing');
  assert.deepEqual(refute('account'), NONE, 'the last word of a title names nothing');
  assert.deepEqual(refute('dup'), NONE, 'two tests answer to dup: nothing measured');
  assert.deepEqual(refute('twice › dup'), RED, 'part of the describe path picks one');
  assert.deepEqual(refute('Other dup'), RED, 'a full name picks one');
});
