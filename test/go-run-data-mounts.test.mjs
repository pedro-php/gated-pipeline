// Fix gate-go-spec-rows — data mounts of the Go container run (AC-1, AC-2, R-1).
// Rows come from the approved spec. Run: node --test .claude/hooks/go-run-data-mounts.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { goArgv, dataMounts } from './go-run.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');

const OPTS = {
  name: 'gate-go-test-1',
  uid: 1234,
  gid: 4321,
  image: 'golang:1.27.0-trixie',
  cacheDir: '/home/u/.cache/gated-go',
  runDir: '/tmp/run-abc',
  modulePath: '/work/tree/gateway-go',
  parentGitPath: '/work/main/.git',
};

const ticks = (cell) => [...cell.matchAll(/`([^`]*)`/g)].map((m) => m[1]);
const argsOf = (cell) => {
  if (cell === 'nenhum') return [];
  if (cell === 'texto vazio') return [''];
  const t = ticks(cell);
  return t.length ? t[0].split(' ') : [];
};
const refusal = (cell) => (cell.startsWith('recusa:') ? ticks(cell)[0] : null);
const after = (argv, flag) => argv.flatMap((a, k) => (argv[k - 1] === flag ? [a] : []));
const pathOpt = (cell) => {
  if (cell === 'ausente') return undefined;
  if (cell === 'texto vazio') return '';
  const t = ticks(cell);
  return cell.includes('quebra de linha') ? t.join('\n') : t[0];
};
const DATA_SUFFIXES = [':/gated/spec-rows:ro', ':/gated/shared:ro'];
const isDataMount = (v) => DATA_SUFFIXES.some((s) => v.endsWith(s));
const dataVols = (argv) => after(argv, '-v').filter(isDataMount);

for (const row of specRows('gate-go-spec-rows', 'AC-1')) {
  test(`AC-1.${row.ex}: ${row.subcomando} ${row.argumentos}`, () => {
    const sub = ticks(row.subcomando)[0];
    const args = argsOf(row.argumentos);
    const options = { ...OPTS };
    const sr = pathOpt(row["`specRowsPath`"]);
    const sh = pathOpt(row["`sharedPath`"]);
    if (sr !== undefined) options.specRowsPath = sr;
    if (sh !== undefined) options.sharedPath = sh;
    const expected = row['esperado: GOFLAGS'];
    const msg = refusal(expected);
    if (msg) {
      assert.equal(row['esperado: montagens de dados'], 'nenhum argv');
      assert.throws(
        () => goArgv(sub, args, options),
        (e) => e instanceof Error && e.message.includes(msg),
      );
      return;
    }
    const argv = goArgv(sub, args, options);
    const flags = after(argv, '-e').filter((e) => e.startsWith('GOFLAGS='));
    assert.deepEqual(flags, [`GOFLAGS=${ticks(expected)[0]}`]);
    const cell = row['esperado: montagens de dados'];
    const wanted = cell === 'nenhuma' ? [] : ticks(cell);
    assert.deepEqual(dataVols(argv).sort(), [...wanted].sort());
    // the Go command at the tail does not change
    const bare = goArgv(sub, args, OPTS);
    assert.equal(argv.at(-1), bare.at(-1));
    assert.deepEqual(argv.slice(-3), bare.slice(-3));
    assert.equal(argv.length, bare.length + 2 * wanted.length);
  });
}

// --- AC-2 ---------------------------------------------------------------
const made = [];
const mkTop = () => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'dm-')));
  made.push(base);
  return base;
};
const names = (d) => (existsSync(d) ? readdirSync(d).sort() : null);

function lay(cell, where, outside) {
  if (cell.startsWith('ausente')) return;
  if (cell.startsWith('link simbólico')) {
    symlinkSync(outside, where);
  } else if (cell.startsWith('arquivo comum')) {
    writeFileSync(where, 'x');
  } else if (cell.startsWith('diretório')) {
    mkdirSync(where);
    if (cell.includes('sem permissão')) chmodSync(where, 0o000);
  }
}

for (const row of specRows('gate-go-spec-rows', 'AC-2')) {
  test(`AC-2.${row.ex}: spec-rows ${row["`spec-rows/` na raiz"]} / shared ${row["`shared/` na raiz"]}`, (t) => {
    const top = mkTop();
    const root = join(top, 'root');
    t.after(() => {
      try {
        chmodSync(join(root, 'spec-rows'), 0o755);
      } catch {
        /* not there */
      }
      rmSync(top, { recursive: true, force: true });
    });
    const outside = join(top, 'outside');
    mkdirSync(outside);
    const srCell = row["`spec-rows/` na raiz"];
    const shCell = row["`shared/` na raiz"];
    const missing = srCell.startsWith('raiz inexistente');
    if (!missing) {
      mkdirSync(root);
      lay(srCell, join(root, 'spec-rows'), outside);
      lay(shCell, join(root, 'shared'), outside);
    }
    let arg = root;
    if (srCell.includes('barra final')) arg = `${root}/`;
    if (srCell.includes('por um link simbólico')) {
      arg = join(top, 'linkroot');
      symlinkSync(root, arg);
    }
    const beforeTop = names(top);
    const beforeRoot = names(root);
    const beforeOutside = names(outside);
    const got = dataMounts(arg);
    const real = missing ? root : realpathSync(root);
    const want = (cell) => (cell === "ausente" ? undefined : ticks(cell)[0].replace("<raiz>", real));
    assert.equal(got.specRowsPath, want(row['esperado: specRowsPath']));
    assert.equal(got.sharedPath, want(row['esperado: sharedPath']));
    assert.equal(row['esperado: criado no disco'], 'nada');
    assert.deepEqual(names(top), beforeTop);
    assert.deepEqual(names(root), beforeRoot);
    assert.deepEqual(names(outside), beforeOutside);
  });
}

// --- R-1 ----------------------------------------------------------------
test('R-1: for any root state, subcommand and host GOFLAGS the data mounts are a read-only subset and the rest of argv is unchanged', (t) => {
  let seed = 20261029;
  const rnd = (n) => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return Math.floor(seed / 65536) % n;
  };
  const savedFlags = process.env.GOFLAGS;
  const tops = [];
  t.after(() => {
    if (savedFlags === undefined) delete process.env.GOFLAGS;
    else process.env.GOFLAGS = savedFlags;
    for (const d of tops) rmSync(d, { recursive: true, force: true });
  });
  const cells = ['diretório', 'ausente', 'arquivo comum', 'link simbólico'];
  const subs = [
    ['vet', []],
    ['build', ['pkg/a']],
    ['test', ['pkg/a', 'pkg/b/c']],
    ['test-json', ['.']],
    ['mutate', ['0a1b2c3']],
  ];
  const hostFlags = [undefined, '', '-mod=mod', '-tags=evil -mod=vendor', '-e GOFLAGS=x'];
  for (let i = 0; i < 30; i++) {
    const top = mkTop();
    tops.push(top);
    const outside = join(top, 'outside');
    mkdirSync(outside);
    const r = join(top, 'r');
    mkdirSync(r);
    lay(cells[rnd(cells.length)], join(r, 'spec-rows'), outside);
    lay(cells[rnd(cells.length)], join(r, 'shared'), outside);
    const hf = hostFlags[rnd(hostFlags.length)];
    if (hf === undefined) delete process.env.GOFLAGS;
    else process.env.GOFLAGS = hf;
    const [sub, args] = subs[rnd(subs.length)];
    const real = realpathSync(r);
    const argv = goArgv(sub, args, { ...OPTS, ...dataMounts(r) });
    assert.deepEqual(after(argv, '-e').filter((e) => e.startsWith('GOFLAGS=')), ['GOFLAGS=-mod=readonly -tags=specrows']);
    const allowed = [`${real}/spec-rows:/gated/spec-rows:ro`, `${real}/shared:/gated/shared:ro`];
    const mounts = dataVols(argv);
    for (const m of mounts) assert.ok(allowed.includes(m), m);
    assert.equal(new Set(mounts).size, mounts.length);
    const stripped = argv.filter((a, k) => !(isDataMount(a) && argv[k - 1] === '-v') && !(a === '-v' && isDataMount(argv[k + 1] ?? '')));
    assert.deepEqual(stripped, goArgv(sub, args, OPTS));
  }
});
