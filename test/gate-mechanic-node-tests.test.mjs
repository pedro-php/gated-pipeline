// Fix cascata-seguimento — AC-5 (failedNodeTests), AC-6 (nodeTestsTail),
// AC-7 (nodeTestEnv) and R-1 (titles pass unmodified, error text never appears).
// Rows come from the approved spec (spec-rows/cascata-seguimento.json); the TAP
// of each row is built here from its description cells, with synthetic data only.
// Run: node --test .claude/hooks/gate-mechanic-node-tests.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { mutationRepo, wf, write } from './test-kit.mjs';
import { scrubEnv, childEnv, tmp } from './heavy-kit.mjs';
import * as gm from './gate-mechanic.mjs';
import { planCommands } from './gate-mechanic.mjs';

const require = createRequire(import.meta.url);
const { specRows } = require('../../spec-rows/load.cjs');

scrubEnv();
const made = [];
after(() => {
  for (const d of made) rmSync(d, { recursive: true, force: true });
});

const ROOT = '/tmp/synthetic-root';
const tokens = (cell) => [...String(cell).matchAll(/`([^`]+)`/g)].map((m) => m[1]);
const quoted = (cell) => [...String(cell).matchAll(/location: '([^']+)'/g)].map((m) => m[1]);
// `/R/` of the spec examples is the synthetic root.
const abs = (s) => s.replace(/(^|file:\/\/)\/R\//, `$1${ROOT}/`);
const jsonCell = (cell) => JSON.parse(tokens(cell)[0]);

function node({ ok = false, title, indent = 0, location, type, failureType, error, directive = '' }) {
  const pad = ' '.repeat(indent);
  const yaml = [`${pad}  ---`, `${pad}  duration_ms: 0.5`];
  if (location !== undefined) yaml.push(`${pad}  location: '${location}'`);
  if (failureType) yaml.push(`${pad}  failureType: '${failureType}'`);
  if (error !== undefined) yaml.push(`${pad}  error: '${error}'`);
  if (type) yaml.push(`${pad}  type: '${type}'`);
  yaml.push(`${pad}  ...`);
  return [`${pad}${ok ? 'ok' : 'not ok'} 1 - ${title}${directive}`, ...yaml].join('\n');
}
const tap = (...parts) => `TAP version 13\n${parts.join('\n')}\n1..1\n`;
const need = (name) => assert.equal(typeof gm[name], 'function', `gate-mechanic.mjs exports ${name}`);

// --------------------------------------------------------------------- AC-5

function tapFor(row) {
  const cell = row['saída TAP'];
  const t = tokens(cell);
  const loc = quoted(cell).map(abs);
  switch (row.ex) {
    case 'a':
    case 'f':
    case 'g':
      return tap(node({ title: 'soma', location: loc[0] }));
    case 'b':
      return tap(
        `# Subtest: ${t[0]}`,
        node({ title: t[3], indent: 4, location: abs(t[4]), failureType: 'testCodeFailure' }),
        node({ title: t[0], location: `${ROOT}/${t[2]}`, failureType: t[1], type: 'suite' }),
      );
    case 'c':
      return tap(
        `# Subtest: ${t[0]}`,
        node({ title: t[3], indent: 4, location: `${ROOT}/.claude/hooks/x.test.mjs:3:3`, failureType: t[4] }),
        node({ title: t[0], location: abs(t[1]), failureType: 'hookFailed', type: 'suite' }),
      );
    case 'd':
      return tap(node({ ok: true, title: 'soma' }), node({ ok: true, title: 'resto' }));
    case 'e':
      return tap(node({ title: t[0].replace(/^not ok 1 - /, ''), location: loc[0], failureType: 'testCodeFailure' }));
    case 'h':
      return tap(node({ title: 'soma' }));
    case 'i':
      return tap(node({ title: 'soma', location: loc[0], error: 'esperado 1, veio 2' }));
    case 'j': {
      // Row j gives the location as a bare backtick token, not as `location: '…'`.
      const n = node({ title: 'soma', location: abs(t.find((x) => x.startsWith('/R/'))) });
      return tap(n, n);
    }
    case 'k':
      return tap(node({ title: 'soma', directive: ' # TODO' }));
    case 'l':
      return 'Error: boom\n';
    default:
      return '';
  }
}

for (const row of specRows('cascata-seguimento', 'AC-5')) {
  test(`AC-5.${row.ex}: ${row['esperado']}`, () => {
    need('failedNodeTests');
    const out = gm.failedNodeTests(tapFor(row), ROOT);
    assert.deepEqual(out, jsonCell(row['esperado']));
  });
}

// --------------------------------------------------------------------- AC-6

function failuresFor(row) {
  const cell = row['falhas nomeadas na saída'];
  const n = Number.parseInt(cell, 10);
  const named = tokens(cell).filter((x) => x.includes('.test.mjs'));
  const items = [];
  const parts = [];
  for (let i = 0; i < n; i++) {
    let file = '.claude/hooks/t.test.mjs';
    let line = i + 1;
    let title = `caso ${i}`;
    if (named.length && i === n - 1) {
      const [loc, name] = named.at(-1).split(' › ');
      file = loc.split(':')[0];
      line = Number(loc.split(':')[1]);
      title = name;
    }
    items.push(`${file}:${line} › ${title}`);
    parts.push(node({ title, location: `${ROOT}/${file}:${line}:1`, error: /error:/.test(cell) ? 'esperado 1, veio 2' : undefined }));
  }
  return { items, output: n ? tap(...parts) : 'Error: boom\n' };
}

for (const row of specRows('cascata-seguimento', 'AC-6')) {
  test(`AC-6.${row.ex}: ${row.pkg} exit ${row.exit} → ${row['esperado: 1ª linha']}`, () => {
    need('nodeTestsTail');
    const { items, output } = failuresFor(row);
    const res = gm.nodeTestsTail({ pkg: row.pkg, exit: Number(row.exit), output, root: ROOT });
    const first = tokens(row['esperado: 1ª linha'])[0];
    if (first === 'null') {
      assert.equal(res, null);
      return;
    }
    assert.notEqual(res, null);
    const lines = String(Array.isArray(res) ? res.join('\n') : res).split('\n');
    assert.equal(lines[0], first);
    const itemLines = lines.filter((l) => l.startsWith('  - '));
    assert.equal(itemLines.length, Number(row['esperado: linhas de item']));
    const lastCell = row['esperado: última linha'];
    const last = /^o 20º item$/.test(lastCell) ? `- ${items[19]}` : tokens(lastCell)[0];
    const want = /^[-+]/.test(last) ? `  ${last}` : last;
    assert.equal(lines.at(-1), want);
    assert.deepEqual(
      itemLines,
      items.slice(0, itemLines.length).map((i) => `  - ${i}`),
    );
    assert.ok(!lines.join('\n').includes('esperado 1, veio 2'), 'error text never enters');
  });
}

// --------------------------------------------------------------------- AC-7

for (const row of specRows('cascata-seguimento', 'AC-7').filter((r) => 'abcdef'.includes(r.ex))) {
  test(`AC-7.${row.ex}: ${row['`NODE_OPTIONS` do ambiente']} → ${row['esperado: `NODE_OPTIONS`']}`, () => {
    need('nodeTestEnv');
    const cell = row['`NODE_OPTIONS` do ambiente'];
    const t = tokens(cell)[0];
    const env = /não definido/.test(cell) ? {} : { NODE_OPTIONS: t === '""' ? '' : t };
    const out = gm.nodeTestEnv(env);
    assert.equal(out.NODE_OPTIONS, tokens(row['esperado: `NODE_OPTIONS`'])[0]);
  });
}

const FIXTURES = {
  g: {
    files: {},
    changed: '.claude/hooks/probe.test.mjs',
    body: `import { writeFileSync } from 'node:fs';\nimport { test } from 'node:test';\ntest('probe', () => { writeFileSync(new URL('../../probe.json', import.meta.url), JSON.stringify(process.env.NODE_OPTIONS ?? null)); });\n`,
  },
  h: {
    files: {
      'server/package.json': JSON.stringify({ name: 'server', private: true, scripts: { 'lint:ci': 'node -e 0', build: 'node -e 0', typecheck: 'node -e 0', test: 'node probe.mjs' } }),
      'server/probe.mjs': `import { writeFileSync } from 'node:fs';\nwriteFileSync(new URL('../probe.json', import.meta.url), JSON.stringify(process.env.NODE_OPTIONS ?? null));\n`,
    },
    changed: 'server/src/a.ts',
    body: 'export const a = 1;\n',
    // In scope `specific` the server test step runs only for the item's own
    // server specs: a changed spec next to a.ts plans it.
    alsoChanged: { 'server/src/a.spec.ts': "it('a', () => {});\n" },
  },
};

for (const row of specRows('cascata-seguimento', 'AC-7').filter((r) => 'gh'.includes(r.ex))) {
  test(`AC-7.${row.ex}: ${row.entrada} → ${row['esperado: `NODE_OPTIONS`']}`, { timeout: 170000 }, () => {
    need('nodeTestEnv');
    const fx = FIXTURES[row.ex];
    const root = mutationRepo({ 'README.md': 'x\n', ...fx.files });
    made.push(root);
    const started = wf(root, ['start', 'x', 'fix', 'auto']);
    assert.equal(started.status, 0, started.stderr + started.stdout);
    write(root, fx.changed, fx.body);
    for (const [rel, body] of Object.entries(fx.alsoChanged ?? {})) write(root, rel, body);
    spawnSync(process.execPath, [join(root, '.claude', 'hooks', 'gate-mechanic.mjs'), '--scope', 'specific', '--json'], {
      cwd: root,
      encoding: 'utf8',
      timeout: 150000,
      env: childEnv({ HEAVY_SLOT_DIR: tmp('gmn-slot-'), CLAUDE_CODE_SESSION_ID: 's-1', CLAUDE_CODE_CHILD_SESSION: '', NODE_OPTIONS: undefined }),
    });
    const probe = join(root, 'probe.json');
    assert.ok(existsSync(probe), 'the step ran and recorded the NODE_OPTIONS it saw');
    const seen = JSON.parse(readFileSync(probe, 'utf8'));
    const cell = row['esperado: `NODE_OPTIONS`'];
    assert.equal(seen, tokens(cell).length ? tokens(cell)[0] : null);
  });
}

// ----------------------------------------------- interview-minors AC-15
// planCommands plans the node-24 comparison right after every `hooks` node --test command, once.

for (const row of specRows('interview-minors', 'AC-15')) {
  test(`interview-minors AC-15.${row.ex}: ${row.escopo} · ${row['testes do item']}`, () => {
    const scope = tokens(row.escopo)[0];
    const tests = tokens(row['testes do item']);
    const cell = row['esperado: comandos `hooks`, em ordem'];
    const want = /^nenhum/.test(cell) ? [] : tokens(cell);
    const hooks = planCommands({ packages: [], scope, tests, files: [] }).filter((c) => c.pkg === 'hooks');
    assert.deepEqual(
      hooks.map((c) => c.cmd),
      want,
    );
    assert.ok(hooks.every((c) => c.kind === 'test'), 'every hooks command is of kind test');
  });
}

// ---------------------------------------------------------------------- R-1

// Deterministic generator (no fast-check in the repo): pieces with ' › ', accents, emoji.
const PIECES = ['soma', 'caso › filho', 'ação ñ', 'ünïcode', '🚀 launch', 'a › b › c', 'AC-3.b: é', '日本語', 'x(y)[z]', "it's fine"];
function titles(count, seed) {
  let s = seed;
  const next = () => (s = (s * 1103515245 + 12345) % 2147483648);
  return Array.from({ length: count }, (_, i) => {
    const n = 1 + (next() % 3);
    return `${Array.from({ length: n }, () => PIECES[next() % PIECES.length]).join(' ')} n${i}`;
  });
}

test('R-1: titles pass unmodified through failedNodeTests and nodeTestsTail, error text never appears', () => {
  need('failedNodeTests');
  need('nodeTestsTail');
  for (let round = 0; round < 25; round++) {
    const ts = titles(6, round + 1);
    const secrets = ts.map((_, i) => `SEGREDO-${round}-${i}@dados.example`);
    const out = tap(...ts.map((t, i) => node({ title: t, location: `${ROOT}/scripts/r.test.mjs:${i + 1}:1`, error: secrets[i] })));
    const items = gm.failedNodeTests(out, ROOT);
    assert.deepEqual(
      items,
      ts.map((t, i) => `scripts/r.test.mjs:${i + 1} › ${t}`),
    );
    const tail = String(gm.nodeTestsTail({ pkg: 'scripts', exit: 1, output: out, root: ROOT }));
    for (const [i, t] of ts.entries()) {
      assert.ok(tail.split('\n').includes(`  - scripts/r.test.mjs:${i + 1} › ${t}`), `title kept: ${t}`);
      assert.ok(!items.join('\n').includes(secrets[i]) && !tail.includes(secrets[i]), 'error text never appears');
    }
  }
});
