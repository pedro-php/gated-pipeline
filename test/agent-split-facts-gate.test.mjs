// Feature agent-split-token-cut — gate finding on the per-package diff files.
//   AC-9  a secret inside a changed file's diff is masked in its
//         `facts-round-<n>.diff-<package>.md` as in the FACTS: the
//         DATABASE_URL_TEST password, a URL credential, a `Bearer` token and
//         an api key's value
// Fixture: a test-kit repo (base on `development`, work on `feature/x`) with a
// `server` package stub; writeFactsFile is driven in-process.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/agent-split-facts-gate.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, rmSync } from 'node:fs';
import * as gm from './gate-mechanic.mjs';
import { makeRepo, write } from './test-kit.mjs';

const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

const STUB = (name) => `${JSON.stringify({ name, version: '0.0.0', private: true, scripts: { test: 'node -e 0' } }, null, 2)}\n`;

// A FACTS object writeFactsFile can print: the diff is what the test is about.
function factsOf(round, files) {
  return {
    round,
    scope: 'specific',
    tier: 'reduced',
    axes: [],
    commands: [],
    greps: { acCoverage: 'n/a', repositories: [], swagger: [], asyncApi: [], pinned: [], docsLanguage: [], sourceText: [] },
    db: { run: false },
    weakened: 'clean',
    mutants: 'none',
    lenses: [],
    files,
  };
}

test('AC-9: a secret inside a changed file’s diff is masked in its package diff file — DATABASE_URL_TEST password, URL credential, Bearer token, api key', () => {
  const root = makeRepo({ 'server/package.json': STUB('server'), 'server/src/conf.ts': 'export const base = 1;\n' });
  temps.push(root);
  const password = 'Zq9pLr7Wx2KtMv';
  const secrets = [password, 'Hunter2Secret99', 'abcDEF0123456789tokenvalue', 'sk_live_0123456789abcdef'];
  write(
    root,
    'server/src/conf.ts',
    [
      'export const base = 1;',
      `// the test database password is ${password}`,
      'export const remote = "postgresql://svc:Hunter2Secret99@db.internal:5432/x";',
      'export const auth = "Bearer abcDEF0123456789tokenvalue";',
      'process.env.API_KEY = "sk_live_0123456789abcdef";',
      '',
    ].join('\n'),
  );
  const saved = process.env.DATABASE_URL_TEST;
  process.env.DATABASE_URL_TEST = `postgresql://app:${password}@db:5432/app_test`;
  let res;
  try {
    res = gm.writeFactsFile(root, factsOf(1, ['server/src/conf.ts']));
  } finally {
    if (saved === undefined) delete process.env.DATABASE_URL_TEST;
    else process.env.DATABASE_URL_TEST = saved;
  }
  assert.ok(res && !res.error, `writeFactsFile wrote: ${res?.error}`);
  const text = readFileSync(gm.factsDiffPath(root, 1, 'server'), 'utf8');
  assert.match(text, /^diff --git a\/server\/src\/conf\.ts b\/server\/src\/conf\.ts$/m, 'the diff of the changed file is in the server diff file');
  assert.match(text, /^\+export const remote = "postgresql:\/\/\*\*\*@db\.internal:5432\/x";$/m, 'the changed lines are there, masked');
  for (const s of secrets) assert.ok(!text.includes(s), `the diff file leaks ${s.slice(0, 4)}…`);
  for (const line of ['+// the test database password is ***', '+export const auth = "Bearer ***";', '+process.env.API_KEY = "***";']) {
    assert.ok(text.split('\n').includes(line), `masked line: ${line}`);
  }
});
