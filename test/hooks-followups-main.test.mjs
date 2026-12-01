import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, realpathSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync, execFileSync } from 'node:child_process';
import { runAsMain } from './run-as-main.mjs';
import { tokenTree } from './test-weight.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const strip = (c) => String(c).replace(/`/g, '');

function fixtureD() {
  const D = mkdtempSync(join(tmpdir(), 'hfm-'));
  mkdirSync(join(D, 'real'));
  writeFileSync(join(D, 'real/h.mjs'), 'export {};\n');
  writeFileSync(join(D, 'real/outro.mjs'), 'export {};\n');
  symlinkSync(join(D, 'real'), join(D, 'link'), 'dir');
  symlinkSync(join(D, 'real/sumiu.mjs'), join(D, 'solto.mjs'));
  return D;
}

const ARGV = {
  a: (D) => join(D, 'link/h.mjs'),
  b: (D) => join(D, 'real/h.mjs'),
  c: (D) => join(D, 'real/outro.mjs'),
  d: () => undefined,
  e: (D) => join(D, 'real/nao-existe.mjs'),
  f: () => '',
  g: (D) => join(D, 'solto.mjs'),
  h: (D) => join(D, 'real'),
};

for (const row of specRows('hooks-followups', 'AC-4')) {
  test(`hooks-followups AC-4.${row.ex}: runAsMain(${row.argv1}) is ${row['esperado']}`, () => {
    const D = fixtureD();
    const url = pathToFileURL(join(D, 'real/h.mjs')).href;
    const want = strip(row['esperado']) === 'true';
    assert.equal(runAsMain(ARGV[row.ex](D), url), want);
  });
}

const DOC = `# Fix: Fixture

## Especificações

**Objetivo:** fixture.

- [ ] **AC-1** — faz algo · **Falha:** nada.

  | ex | entrada | esperado |
  |---|---|---|
  | a | \`x\` | \`y\` |

## Regras
- **R-1** — sempre.
`;

function run(path, args = []) {
  const r = spawnSync(process.execPath, [path, ...args], { cwd: ROOT, encoding: 'utf8' });
  return { stdout: r.stdout, stderr: r.stderr, status: r.status };
}

function linkToRoot() {
  const H = mkdtempSync(join(tmpdir(), 'hfm-l-'));
  const L = join(H, 'L');
  symlinkSync(realpathSync(ROOT), L, 'dir');
  return L;
}

for (const row of specRows('hooks-followups', 'AC-5')) {
  test(`hooks-followups AC-5.${row.ex}: ${row['esperado'].slice(0, 40)} / ${row.comando}`, () => {
    const L = linkToRoot();
    if (row.ex === 'a') {
      const F = join(mkdtempSync(join(tmpdir(), 'hfm-f-')), 'doc.md');
      writeFileSync(F, DOC);
      const viaLink = run(join(L, '.claude/hooks/spec-extract.mjs'), [F]);
      const viaReal = run(join(realpathSync(ROOT), '.claude/hooks/spec-extract.mjs'), [F]);
      assert.notEqual(viaReal.stdout.trim(), '', 'control: the real path prints');
      assert.notEqual(viaLink.stdout.trim(), '', 'the link run printed nothing');
      assert.equal(viaLink.stdout, viaReal.stdout);
      assert.equal(viaLink.status, viaReal.status);
    } else {
      const r = run(join(L, '.claude/hooks/run-as-main.mjs'));
      assert.equal(r.status, 0, r.stderr);
      assert.equal(r.stdout, '');
    }
  });
}

// R-2: no code statement of a hook or script uses both process.argv[1] and import.meta.url.
const isP = (x, v) => x.t === 'p' && x.v === v;
const isId = (x, v) => x.t === 'id' && x.v === v;

// Visits every code statement; a brace group is its own statements, other groups belong to the statement around.
function offendersIn(items, out) {
  let cur = [];
  const flush = () => {
    const argv = cur.some(
      (x, i) =>
        isId(x, 'process') &&
        isP(cur[i + 1] ?? {}, '.') &&
        isId(cur[i + 2] ?? {}, 'argv') &&
        cur[i + 3]?.open?.v === '[' &&
        cur[i + 3].items[0]?.v === '1',
    );
    const meta = cur.some(
      (x, i) =>
        isId(x, 'import') &&
        isP(cur[i + 1] ?? {}, '.') &&
        isId(cur[i + 2] ?? {}, 'meta') &&
        isP(cur[i + 3] ?? {}, '.') &&
        isId(cur[i + 4] ?? {}, 'url'),
    );
    if (argv && meta) out.push(true);
    cur = [];
  };
  const flat = (list) => {
    for (const x of list) {
      if (!x.open) cur.push(x);
      else if (x.open.v === '{') {
        cur.push({ t: 'blk' });
        offendersIn(x.items, out);
      } else {
        cur.push(x.open);
        // [ index groups are kept whole for the argv[1] match
        if (x.open.v === '[') cur[cur.length - 1] = x;
        flat(x.items);
      }
    }
  };
  for (const x of items) {
    if (isP(x, ';')) {
      flush();
      continue;
    }
    flat([x]);
  }
  flush();
  return out;
}

test('hooks-followups R-2 no hook or script code statement uses both process.argv[1] and import.meta.url', () => {
  const files = execFileSync('git', ['ls-files', '.claude/hooks', 'scripts'], { cwd: ROOT, encoding: 'utf8' })
    .split('\n')
    .filter((f) => f.endsWith('.mjs') && !/\.(test|spec)\.mjs$/.test(f) && f !== '.claude/hooks/run-as-main.mjs');
  assert.ok(files.length > 10, 'file list found');
  const bad = [];
  for (const f of files) {
    let text;
    try {
      text = readFileSync(join(ROOT, f), 'utf8');
    } catch {
      continue;
    }
    const tree = tokenTree(text, f);
    if (!tree) continue;
    if (offendersIn(tree.items, []).length) bad.push(f);
  }
  assert.deepEqual(bad, [], `still comparing argv[1] with import.meta.url: ${bad.join(', ')}`);
});
