// Feature gate-mutate-reuse-speedup — AC-19: the repeat rule of the carry (no
// Stryker, the record's survivors reclassified) holds when every change since
// the base is a doc that does not count as code, for a record with exit 0 or 1;
// a doc that counts as code enters as a modified test of the package that cites
// it (survivors remutated, killed carried), and with a closed failure (an
// unreadable blob) of every package of the window.
// Runner over the approved rows (spec-rows/gate-mutate-reuse-speedup.json).
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/gate-mutate-reuse-t4-docs.test.mjs
import { specRows } from './mutate-incremental-kit.test.mjs';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  rows,
  scene,
  openRound1,
  retryWith,
  roundRun,
  killedAll,
  expectOut,
  expectCalls,
  appendDocProse,
  appendDocEquivalent,
  patchState,
  premutate,
  git,
  write,
  read,
  existsSync,
  rmSync,
  writeFileSync,
  join,
  cleanup,
} from './gate-mutate-reuse-t4-kit.test.mjs';

after(cleanup);

const spansOf = (cell) => [...String(cell).matchAll(/`([^`]*)`/g)].map((m) => m[1]);
const survivor = (line) => ({ lines: { [line]: 'Survived' }, default: 'Killed' });

const SCENARIOS = {
  // only the item doc changed; record exit 0
  a(row) {
    assert.equal(row['mudança desde a base'], 'só o doc do item');
    assert.equal(row['registro'], 'exit 0');
    const ctx = scene({});
    // The reuse of the premutate is checked before the carry (AC-7.m would
    // answer this tree with `reused: "premutate"`). A record without
    // `configHash` never reuses and falls to the carry (AC-7 key, row q), so
    // the repeat rule of the carry is what this row sees.
    patchState(ctx.root, (s) => {
      assert.ok(s.gate.premutate.result.configHash, 'fixture: the record carried a configHash');
      delete s.gate.premutate.result.configHash;
    });
    openRound1(ctx);
    retryWith(ctx, appendDocProse);
    return { ctx, res: roundRun(ctx, killedAll(ctx)) };
  },
  // the item doc now lists a survivor as equivalent; record exit 1
  b(row) {
    assert.match(row['mudança desde a base'], /^só o doc do item, que agora lista `[^`]+` em `## Mutantes equivalentes`$/);
    assert.match(row['registro'], /^exit 1 com `[^`]+`$/);
    const [entry] = spansOf(row['mudança desde a base']);
    const [, line] = /^server\/src\/\w+\.ts:(\d+)$/.exec(entry) ?? [];
    assert.ok(line, `the entry is a server line: ${entry}`);
    const ctx = scene({ risk: true, prem: survivor(line) });
    assert.equal(premutate(ctx.root).exit, 1, 'fixture: the record exits 1');
    openRound1(ctx);
    retryWith(ctx, () => appendDocEquivalent(ctx, entry));
    return { ctx, res: roundRun(ctx, { server: survivor(line) }) };
  },
  // a contract doc cited by a socket test; record exit 1 with a socket survivor
  c(row) {
    assert.match(row['mudança desde a base'], /^`docs\/[^`]+\.md`, citado por `socket\/[^`]+\.spec\.ts`$/);
    assert.match(row['registro'], /^exit 1 com sobrevivente `socket\/[^`]+\.ts:\d+`$/);
    const [doc, spec] = spansOf(row['mudança desde a base']);
    const [path] = spansOf(row['registro']);
    const [, file, line] = /^socket\/src\/(\w+)\.ts:(\d+)$/.exec(path) ?? [];
    assert.ok(file, `the survivor is a socket line: ${path}`);
    const ctx = scene({ both: true, socketFile: file, dev: { [doc]: '# eventos\n', [spec]: `// ${doc}\nit('x', () => {});\n` }, premSocket: survivor(line) });
    assert.equal(premutate(ctx.root).exit, 1, 'fixture: the record exits 1');
    openRound1(ctx);
    retryWith(ctx, () => write(ctx.root, doc, `${read(ctx.root, doc)}\nUm evento novo.\n`));
    ctx.survivorMutate = `src/${file}.ts:${line}-${line}`;
    return { ctx, res: roundRun(ctx, { server: { default: 'Killed' }, socket: survivor(line) }) };
  },
  // the same doc, a record without survivors
  d(row) {
    assert.match(row['mudança desde a base'], /^`docs\/[^`]+\.md`, citado por `socket\/[^`]+\.spec\.ts`$/);
    assert.equal(row['registro'], 'exit 0 sem sobrevivente');
    const [doc, spec] = spansOf(row['mudança desde a base']);
    const ctx = scene({ both: true, dev: { [doc]: '# eventos\n', [spec]: `// ${doc}\nit('x', () => {});\n` } });
    assert.equal(premutate(ctx.root).exit, 0, 'fixture: the record exits 0');
    openRound1(ctx);
    retryWith(ctx, () => write(ctx.root, doc, `${read(ctx.root, doc)}\nUm evento novo.\n`));
    return { ctx, res: roundRun(ctx, killedAll(ctx)) };
  },
  // a doc, and the blob of a package file missing: the check fails closed
  e(row) {
    assert.match(row['mudança desde a base'], /^`docs\/[^`]+\.md` com o blob de `server\/[^`]+\.ts` faltando no repositório \(falha fechada\)$/);
    assert.equal(row['registro'], 'exit 0');
    const [doc, missing] = spansOf(row['mudança desde a base']);
    const ctx = scene({ dev: { [doc]: '# a\n', [missing]: "export const bee = 'b';\n" }, prem: survivor(40) });
    assert.equal(premutate(ctx.root).exit, 0, 'fixture: the record exits 0 (the survivor is a warning)');
    openRound1(ctx);
    retryWith(ctx, () => write(ctx.root, doc, `${read(ctx.root, doc)}\nMais uma linha.\n`));
    const sha = git(ctx.root, ['hash-object', missing]).trim();
    const loose = join(ctx.root, '.git', 'objects', sha.slice(0, 2), sha.slice(2));
    assert.ok(existsSync(loose), 'fixture: the blob is a loose object');
    // Deleting the object is not enough: the round's tree snapshot (`git add -A`)
    // writes it back from the file still on disk. A loose object git cannot
    // inflate stays in place (git only checks that the file exists) and
    // `git cat-file` fails on it: the blob is missing from what the repository
    // can read, as the row asks.
    rmSync(loose, { force: true });
    writeFileSync(loose, 'not a zlib stream');
    assert.throws(() => git(ctx.root, ['cat-file', '-p', sha]), 'fixture: git cannot read the blob');
    ctx.survivorMutate = `${ctx.rel}:40-40`;
    return { ctx, res: roundRun(ctx, { server: survivor(40) }) };
  },
  // the record died: nothing to repeat
  f(row) {
    assert.equal(row['mudança desde a base'], 'só o doc do item');
    assert.equal(row['registro'], 'exit 2');
    const ctx = scene({});
    openRound1(ctx);
    patchState(ctx.root, (s) => {
      s.gate.premutate.exit = 2;
    });
    retryWith(ctx, appendDocProse);
    return { ctx, res: roundRun(ctx, killedAll(ctx)) };
  },
};

for (const row of specRows('gate-mutate-reuse-speedup', 'AC-19')) {
  test(`AC-19.${row.ex}: ${row['mudança desde a base']} · registro ${row['registro']} → Stryker ${row['esperado: Stryker']} · ${row['esperado: saída']}`, () => {
    const scenario = SCENARIOS[row.ex];
    assert.equal(typeof scenario, 'function', `a scenario for the row ${row.ex}`);
    const { ctx, res } = scenario(row);
    expectOut(ctx, row['esperado: saída'], res);
    expectCalls(ctx, row['esperado: Stryker']);
  });
}
