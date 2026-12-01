// Fix depth-diff-cap-batch-refute — cut the cost of `validator-depth`:
//   AC-1  rounds 0/1: `facts-round-<n>.diff-<pacote>.md` carries the change with 20 lines of context
//   AC-2  `diffHunks(root, from, to, { context = 20 })` and the `gate-diff.mjs hunks` subcommand
//   AC-3  rounds >= 2: gate-mechanic calls `hunks` once and splits the blocks by package
//   AC-4  text pin: the depth agents read code only by range; the judges slice says 20 lines of context
//   AC-5  text pin: `maxTurns: 80` on the two depth agents only, `Status:` line, no autoCompactWindow
//   AC-6  text pin: refutations in one batched run of at most 6, `Refute <id>:` lines
//
// Runners over the approved rows (spec-rows/depth-diff-cap-batch-refute.json).
// AC-2.g / AC-3.g seam: the fixture's own copy of gate-diff.mjs gets a guard line at
// the top that makes `hunks` (and only `hunks`, only as a CLI) print a stderr marker and exit 1.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/depth-diff-cap-batch-refute.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { appendFileSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as gd from './gate-diff.mjs';
import { commitAll, read, write } from './test-kit.mjs';
import { advanceDev, mergeDev, mergeBase } from './gate-followups-kit.test.mjs';
import {
  REPO,
  cleanup,
  fixtureEnv,
  fixtureRepo,
  frontmatter,
  mechanicRun,
  ok,
  openRoundChecked,
  patchState,
  readIf,
  runHook,
  scratch,
  state,
  walkItem,
  factsFile,
} from './token-diet-kit.test.mjs';
import * as mechanic from './gate-mechanic.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
const SLUG = 'depth-diff-cap-batch-refute';
after(cleanup);

// ------------------------------------------------------------------ helpers

// Every code span of a cell: ``double`` spans (edge space dropped) and `single`
// ones (with `\`` and `\|` unescaped).
const phrases = (cell) =>
  [...String(cell).matchAll(/``\s?([\s\S]*?)\s?``|`((?:\\`|[^`])*)`/g)].map((m) => (m[1] ?? m[2]).replace(/\\`/g, '`').replace(/\\\|/g, '|'));

const hundred = (n = 100, overrides = {}) => Array.from({ length: n }, (_, i) => overrides[i + 1] ?? `export const l${i + 1} = ${i + 1};`).join('\n') + '\n';
const changedLine = (n) => `export const l${n} = ${n} + 1000;`;
const origLine = (n) => `export const l${n} = ${n};`;

// Rewrites the given 1-based lines of a tracked fixture file.
function replaceLines(root, rel, nums) {
  const lines = read(root, rel).split('\n');
  for (const n of nums) lines[n - 1] = changedLine(n);
  write(root, rel, lines.join('\n'));
}
function deleteLines(root, rel, from, to) {
  const lines = read(root, rel).split('\n');
  lines.splice(from - 1, to - from + 1);
  write(root, rel, lines.join('\n'));
}

// "30 a 49 e 51 a 70" / "1–2 e 4–23" → the expanded numbers; the ranges too.
function rangesOf(cell) {
  const out = [];
  for (const m of String(cell).matchAll(/(\d+)\s*(?:a|–)\s*(\d+)/g)) out.push([Number(m[1]), Number(m[2])]);
  return out;
}
const expand = (ranges) => ranges.flatMap(([a, b]) => Array.from({ length: b - a + 1 }, (_, i) => a + i));
const nums = (cell) => [...String(cell).replace(/\([^)]*\)/g, '').matchAll(/\d+/g)].map((m) => Number(m[0]));

// The `diff --git` block of `path` in `text` (null when absent).
function blockOf(text, path) {
  const head = `diff --git a/${path} b/${path}`;
  const at = text.indexOf(head);
  if (at < 0) return null;
  const rest = text.slice(at + head.length);
  const next = rest.search(/\ndiff --git |\n<!-- end of facts -->/);
  return head + (next < 0 ? rest : rest.slice(0, next));
}

const diffFilesOf = (root, round) => {
  const dir = join(root, '.claude', 'state', 'out');
  const prefix = `facts-round-${round}.diff-`;
  const out = {};
  for (const f of readdirSync(dir).filter((x) => x.startsWith(prefix) && x.endsWith('.md'))) out[f.slice(prefix.length, -3)] = readFileSync(join(dir, f), 'utf8');
  return out;
};

function newItem(files) {
  const root = fixtureRepo(files);
  const env = fixtureEnv(root);
  const docRel = walkItem(root, { slug: 'item-a', stage: 'validation', env });
  return { root, env, docRel };
}

// Round 1 opens on the tree as it is; `fix` runs; round 2 opens.
function toRound2(root, env, fix) {
  ok(openRoundChecked(root, env), 'round start 1');
  fix();
  ok(openRoundChecked(root, env), 'round start 2');
  assert.equal(state(root)?.gate?.round, 2, 'fixture: round 2 is open');
}

// The seam: `hunks` as a CLI fails with a marker on stderr.
const STDERR_LEAK = 'STDERR-LEAK-7731';
function breakHunks(root) {
  const rel = '.claude/hooks/gate-diff.mjs';
  const text = read(root, rel);
  const guard = `if (process.argv[2] === 'hunks' && /gate-diff\\.mjs$/.test(process.argv[1] ?? '')) { process.stderr.write('${STDERR_LEAK}\\n'); process.exit(1); }\n`;
  const nl = text.startsWith('#!') ? text.indexOf('\n') + 1 : 0;
  writeFileSync(join(root, rel), text.slice(0, nl) + guard + text.slice(nl));
}

// ------------------------------------------------------------------ AC-1

for (const row of specRows('depth-diff-cap-batch-refute', 'AC-1')) {
  test(`AC-1.${row.ex}: ${row['arquivo em `development`']} · ${row['mudança no item']} → in ${row['esperado: no arquivo de diff']} · out ${row['esperado: fora do arquivo de diff']}`, () => {
    const fileCell = row['arquivo em `development`'];
    const wantIn = row['esperado: no arquivo de diff'];
    const wantOut = row['esperado: fora do arquivo de diff'];
    let path;
    let env;
    let root;
    if (/não rastreado/.test(fileCell)) {
      path = phrases(fileCell)[0];
      ({ root, env } = newItem({}));
      const n = Number(/(\d+) linhas/.exec(fileCell)[1]);
      write(root, path, Array.from({ length: n }, (_, i) => `export const n${i} = ${i};`).join('\n') + '\n');
      mechanicRun(root, [], env);
      const diff = readIf(mechanic.factsDiffPath(root, 0, 'server'));
      assert.ok(diff !== null, 'diff-server written');
      const block = blockOf(diff, path);
      assert.ok(block, `block of ${path}`);
      for (let i = 0; i < n; i++) assert.ok(block.includes(`\n+export const n${i} = ${i};`), `line ${i} as +`);
      assert.ok(wantIn.includes('+'), 'row speaks of + lines');
      return;
    }
    if (/\.env/.test(fileCell)) {
      path = phrases(fileCell)[0];
      const VALUE = 'fixture-env-value-8841';
      ({ root, env } = newItem({ [path]: 'SECRET=old-value\n' }));
      write(root, path, `SECRET=${VALUE}\n`);
      mechanicRun(root, [], env);
      const diff = readIf(mechanic.factsDiffPath(root, 0, 'server'));
      assert.ok(diff !== null, 'diff-server written');
      assert.ok(diff.includes(phrases(wantIn)[0]), `the file says ${wantIn}`);
      assert.ok(!diff.includes(VALUE), `${wantOut}: the value stays out`);
      return;
    }
    path = phrases(fileCell)[0];
    ({ root, env } = newItem({ [path]: hundred() }));
    const changed = nums(row['mudança no item']);
    replaceLines(root, path, changed);
    mechanicRun(root, [], env);
    const diff = readIf(mechanic.factsDiffPath(root, 0, 'server'));
    assert.ok(diff !== null, 'diff-server written');
    const block = blockOf(diff, path);
    assert.ok(block, `block of ${path}`);
    const ranges = rangesOf(wantIn);
    assert.ok(ranges.length > 0, `a range in: ${wantIn}`);
    for (const n of expand(ranges)) {
      if (changed.includes(n)) continue;
      assert.ok(block.includes(`\n ${origLine(n)}`), `line ${n} as context`);
    }
    for (const n of changed) {
      assert.ok(block.includes(`\n+${changedLine(n)}`), `line ${n} as +`);
      assert.ok(block.includes(`\n-${origLine(n)}`), `line ${n} as -`);
    }
    if (/um só hunk/.test(wantIn)) {
      assert.equal((block.match(/^@@/gm) ?? []).length, 1, 'a single hunk');
      const [a, b] = ranges[0];
      assert.ok(block.includes(`@@ -${a},${b - a + 1} +${a},${b - a + 1} @@`), `the hunk spans ${a}..${b}`);
    }
    for (const n of nums(wantOut)) assert.ok(!block.includes(`export const l${n} = `), `line ${n} is outside`);
  });
}

test('AC-1: round 1 carries the same 20 lines of context as round 0', () => {
  const rows = specRows('depth-diff-cap-batch-refute', 'AC-1');
  const a = rows.find((r) => r.ex === 'a');
  const path = phrases(a['arquivo em `development`'])[0];
  const { root, env } = newItem({ [path]: hundred() });
  replaceLines(root, path, nums(a['mudança no item']));
  ok(openRoundChecked(root, env), 'round start 1');
  mechanicRun(root, [], env);
  const block = blockOf(readIf(mechanic.factsDiffPath(root, 1, 'server')) ?? '', path);
  assert.ok(block, 'round 1 block');
  for (const n of expand(rangesOf(a['esperado: no arquivo de diff']))) {
    if (!nums(a['mudança no item']).includes(n)) assert.ok(block.includes(`\n ${origLine(n)}`), `line ${n} as context`);
  }
  for (const n of nums(a['esperado: fora do arquivo de diff'])) assert.ok(!block.includes(`export const l${n} = `), `line ${n} outside`);
});

// ------------------------------------------------------------------ AC-2

const B_FILES = () => ({ 'server/src/b.ts': hundred(), 'server/src/dev.ts': hundred(20) });

for (const row of specRows('depth-diff-cap-batch-refute', 'AC-2')) {
  test(`AC-2.${row.ex}: ${row['situação']} → stdout ${row['esperado: stdout']}, exit ${row['esperado: exit']}`, () => {
    const sit = String(row['situação']);
    const wantOut = String(row['esperado: stdout']);
    const wantExit = String(row['esperado: exit']);

    if (/diffHunks\(/.test(sit)) {
      assert.equal(typeof gd.diffHunks, 'function', 'gate-diff.mjs exports diffHunks');
      const bad = [...sit.matchAll(/\{ context: ([^}]+?) \}/g)].map((m) => JSON.parse(m[1]));
      assert.equal(bad.length, 2, `two invalid contexts in the row: ${sit}`);
      const nowhere = scratch('depth-diff-nogit-');
      for (const context of bad) assert.throws(() => gd.diffHunks(nowhere, 'a', 'b', { context }), TypeError, `context ${JSON.stringify(context)}`);
      return;
    }

    if (/^sem item ativo$/.test(sit)) {
      const root = fixtureRepo(B_FILES());
      const r = runHook(root, 'gate-diff.mjs', ['hunks'], fixtureEnv(root));
      assert.equal(r.stdout.trim(), '', 'stdout empty');
      assert.ok(r.stderr.includes(phrases(wantOut)[0] ?? 'gate-diff: no active item'), `stderr: ${r.stderr}`);
      assert.equal(r.status, Number(wantExit));
      return;
    }

    if (/^rodada 1$/.test(sit)) {
      const { root, env } = newItem(B_FILES());
      ok(openRoundChecked(root, env), 'round start 1');
      write(root, 'server/src/b.ts', hundred(100, { 50: changedLine(50) }));
      const r = runHook(root, 'gate-diff.mjs', ['hunks'], env);
      assert.equal(r.stdout.trim(), '', `stdout empty: ${r.stdout.slice(0, 200)}`);
      assert.equal(r.status, Number(wantExit), r.stderr);
      return;
    }

    const edited = /de `([^`]+)`/.exec(sit)?.[1] ?? 'server/src/b.ts';

    if (/o `development` avançou/.test(sit)) {
      const devPath = /mudou `([^`]+)`/.exec(sit)[1];
      const { root, env } = newItem(B_FILES());
      ok(openRoundChecked(root, env), 'round start 1');
      const bf = mergeBase(root);
      advanceDev(root, (r) => {
        write(r, devPath, hundred(20, { 5: 'export const l5 = 555;' }));
        write(r, 'docs/nota-de-development.md', '# nota\n');
      });
      mergeDev(root);
      replaceLines(root, 'server/src/b.ts', [50]);
      ok(openRoundChecked(root, env), 'round start 2');
      const bt = mergeBase(root);
      assert.notEqual(bt, bf, 'fixture: the merge moved the fork point');
      patchState(root, (s) => {
        s.gate.bases = [bf, bt];
      });
      const r = runHook(root, 'gate-diff.mjs', ['hunks'], env);
      assert.equal(r.status, Number(wantExit), r.stderr);
      assert.ok(r.stdout.includes('diff --git a/server/src/b.ts'), 'the item change is shown');
      assert.equal(r.stdout.includes(`diff --git a/${devPath}`), false, `no block of ${devPath}`);
      assert.ok(wantOut.includes('sem bloco'), 'row says no block');
      return;
    }

    const { root, env } = newItem(B_FILES());
    if (/a árvore mudou fora de `docs\/`/.test(sit)) {
      toRound2(root, env, () => replaceLines(root, 'server/src/b.ts', [50]));
      write(root, 'server/src/b.ts', hundred(100, { 51: 'export const drift = true;' }));
      const r = runHook(root, 'gate-diff.mjs', ['hunks'], env);
      assert.equal(r.stdout.trim(), '', 'stdout empty');
      assert.ok(r.stderr.includes(phrases(wantOut)[0]), `stderr: ${r.stderr}`);
      assert.equal(r.status, Number(wantExit));
      return;
    }

    if (/trocou a linha (\d+)/.test(sit)) {
      const line = Number(/trocou a linha (\d+)/.exec(sit)[1]);
      toRound2(root, env, () => replaceLines(root, edited, [line]));
      const r = runHook(root, 'gate-diff.mjs', ['hunks'], env);
      assert.equal(r.status, Number(wantExit), r.stderr);
      assert.ok(r.stdout.includes(`diff --git a/${edited} b/${edited}`), 'block of the file');
      const [a, b] = rangesOf(wantOut)[0];
      assert.ok(r.stdout.includes(`@@ -${a},${b - a + 1} +${a},${b - a + 1} @@`), `hunk ${a}..${b}`);
      assert.ok(r.stdout.includes(`\n+${changedLine(line)}`), 'new line as +');
      assert.ok(!r.stdout.includes(`export const l${a - 1} = `) && !r.stdout.includes(`export const l${b + 1} = `), 'nothing outside the 20 lines');
      return;
    }

    if (/só apagou linhas/.test(sit)) {
      toRound2(root, env, () => deleteLines(root, edited, 10, 12));
      const r = runHook(root, 'gate-diff.mjs', ['hunks'], env);
      assert.equal(r.status, Number(wantExit), r.stderr);
      const block = blockOf(r.stdout, edited);
      assert.ok(block, 'block of the file');
      for (const n of [10, 11, 12]) assert.ok(block.includes(`\n-${origLine(n)}`), `line ${n} as -`);
      return;
    }

    if (/criou o arquivo não rastreado/.test(sit)) {
      const fresh = /não rastreado `([^`]+)`/.exec(sit)[1];
      toRound2(root, env, () => write(root, fresh, 'export const n0 = 0;\nexport const n1 = 1;\nexport const n2 = 2;\n'));
      const r = runHook(root, 'gate-diff.mjs', ['hunks'], env);
      assert.equal(r.status, Number(wantExit), r.stderr);
      const block = blockOf(r.stdout, fresh);
      assert.ok(block, 'block of the new file');
      for (let i = 0; i < 3; i++) assert.ok(block.includes(`\n+export const n${i} = ${i};`), `line ${i} as +`);
      return;
    }
    assert.fail(`situação understood: ${sit}`);
  });
}

test('AC-2: diffHunks returns the diff text with 20 lines of context by default, "" when nothing changed, and throws when git errors', () => {
  assert.equal(typeof gd.diffHunks, 'function', 'gate-diff.mjs exports diffHunks');
  const root = fixtureRepo({ 'server/src/b.ts': hundred() });
  replaceLines(root, 'server/src/b.ts', [50]);
  commitAll(root, 'change');
  const wide = gd.diffHunks(root, 'HEAD~1', 'HEAD');
  assert.ok(wide.includes('@@ -30,41 +30,41 @@'), `default context is 20: ${wide.slice(0, 300)}`);
  const narrow = gd.diffHunks(root, 'HEAD~1', 'HEAD', { context: 3 });
  assert.ok(narrow.includes('@@ -47,7 +47,7 @@'), `context 3: ${narrow.slice(0, 300)}`);
  assert.equal(gd.diffHunks(root, 'HEAD', 'HEAD'), '', 'nothing changed');
  assert.throws(() => gd.diffHunks(root, 'no-such-ref', 'HEAD'), Error, 'git failure throws');
});

// ------------------------------------------------------------------ AC-3

const URL_LINE = 40;
function ac3Base(extra = {}) {
  return {
    'server/src/b.ts': hundred(),
    'server/src/c.ts': hundred(30),
    '.claude/hooks/x.mjs': hundred(10),
    'server/.env.test': 'SECRET=old-value\n',
    ...extra,
  };
}
const ENV_VALUE = 'fixture-env-value-5521';
const DOC_MARK = 'Frase do doc do item que nenhum juiz pode ler 9134.';
const SPEC_MARK = '<omitido: spec>';

for (const row of specRows('depth-diff-cap-batch-refute', 'AC-3')) {
  test(`AC-3.${row.ex}: ${row['correção da rodada 2']} → file ${row['esperado: arquivo de diff']} · index ${row['esperado: índice `## Diff`']}`, () => {
    const fix = String(row['correção da rodada 2']);
    const wantFile = String(row['esperado: arquivo de diff']);
    const wantIndex = String(row['esperado: índice `## Diff`']);
    const urlCell = /tem `([^`]+)`/.exec(fix)?.[1];
    const files = urlCell ? ac3Base({ 'server/src/b.ts': hundred(100, { [URL_LINE]: `export const url = '${urlCell}';` }) }) : ac3Base();
    const { root, env, docRel } = newItem(files);
    if (/hunks` sai com exit/.test(fix)) breakHunks(root);

    const touched = [];
    const doFix = () => {
      if (/^só apaga linhas/.test(fix)) return deleteLines(root, 'server/src/b.ts', 10, 12);
      if (/apaga linhas de `([^`]+)`/.test(fix)) deleteLines(root, /apaga linhas de `([^`]+)`/.exec(fix)[1], 10, 12);
      if (/troca o doc do item/.test(fix)) {
        appendFileSync(join(root, docRel), `\n${DOC_MARK}\n`);
        const rowsFile = `spec-rows/${state(root).slug ?? 'item-a'}.json`;
        appendFileSync(join(root, rowsFile), `\n${DOC_MARK}\n`);
        touched.push(docRel, rowsFile);
      }
      if (/\.env\.test/.test(fix)) write(root, 'server/.env.test', `SECRET=${ENV_VALUE}\n`);
      if (/\.claude\/hooks\/x\.mjs/.test(fix)) replaceLines(root, '.claude/hooks/x.mjs', [3]);
      if (/b\.ts/.test(fix) && !/apaga linhas de `server\/src\/b\.ts`/.test(fix)) replaceLines(root, 'server/src/b.ts', [Number(/linha (\d+) de `server\/src\/b\.ts`/.exec(fix)?.[1] ?? 50)]);
    };
    toRound2(root, env, doFix);
    const r = mechanicRun(root, [], env);
    assert.ok(r.stdout.length > 0, `gate-mechanic printed (${r.status}): ${r.stderr.slice(-300)}`);

    const facts = readIf(factsFile(root, 2));
    assert.ok(facts !== null, 'FACTS file of round 2 written');
    const diffs = diffFilesOf(root, 2);
    const pkgs = Object.keys(diffs).sort();
    const section = facts.slice(facts.indexOf('\n## Diff'));
    const body = section.replace(/^\n## Diff[^\n]*\n/, '').split(/\n## |<!-- end of facts -->/)[0].trim();
    const idxPhrase = phrases(wantIndex)[0] ?? '';
    const linesJson = runHook(root, 'gate-diff.mjs', ['lines'], env).json;
    const jsonOf = (prefix) => JSON.stringify({ ...linesJson, files: (linesJson?.files ?? []).filter((f) => f.path.startsWith(prefix)) }, null, 2);

    if (idxPhrase === '(empty)') {
      assert.equal(body, '(empty)', 'the index is (empty)');
      assert.deepEqual(pkgs, [], 'no diff file');
      assert.ok(wantFile.includes('nenhum'), 'row says no file');
      return;
    }
    if (/^- \S+:/.test(idxPhrase)) assert.ok(body.split('\n').some((l) => l.startsWith(idxPhrase.replace(/ …$/, ''))), `index has ${idxPhrase}: ${body}`);
    else {
      const indexPkgs = body.split('\n').map((l) => /^- (\S+):/.exec(l)?.[1]);
      assert.deepEqual(indexPkgs, [...indexPkgs].sort(), 'alphabetical');
      assert.deepEqual(indexPkgs, ['.claude', 'server'], 'one line per package');
    }

    const server = diffs.server ?? '';
    const joined = Object.values(diffs).join('\n');
    switch (row.ex) {
      case 'a': {
        assert.ok(server.includes(`${jsonOf('server/')}\n\ndiff --git a/server/src/b.ts b/server/src/b.ts`), 'JSON of lines, a blank line, then the block');
        const block = blockOf(server, 'server/src/b.ts');
        for (let n = 30; n <= 70; n++) if (n !== 50) assert.ok(block.includes(`\n ${origLine(n)}`), `line ${n} as context`);
        assert.ok(!block.includes('export const l29 = ') && !block.includes('export const l71 = '), 'only 20 lines of context');
        break;
      }
      case 'b': {
        assert.deepEqual(pkgs, ['.claude', 'server']);
        assert.ok(blockOf(server, 'server/src/b.ts') && !server.includes('.claude/hooks/x.mjs b/'), 'diff-server has only the server block');
        assert.ok(blockOf(diffs['.claude'], '.claude/hooks/x.mjs') && !diffs['.claude'].includes('server/src/b.ts b/'), 'diff-.claude has only its block');
        break;
      }
      case 'd': {
        assert.ok(!joined.includes(DOC_MARK), 'no text of the doc or spec-rows');
        assert.ok(!joined.includes(docRel) && !joined.includes('spec-rows/'), 'no spec path');
        assert.ok(joined.includes(SPEC_MARK), 'the spec marker stands in');
        assert.ok(blockOf(server, 'server/src/b.ts'), 'the server block is there');
        break;
      }
      case 'e': {
        assert.ok(!joined.includes(ENV_VALUE), 'the .env value never shows');
        assert.ok(joined.includes(phrases(wantFile).find((p) => p.startsWith('(omitido')) ?? '(omitido: .env)'), 'the omission marker');
        assert.ok(blockOf(server, 'server/src/b.ts'), 'the b.ts block is there');
        break;
      }
      case 'f': {
        const pw = /:\/\/[^:]+:([^@]+)@/.exec(urlCell)[1];
        assert.ok(!joined.includes(pw), 'the password never shows');
        assert.ok(server.includes(`\n export const url = '`) && /\n export const url = '[^\n]*\*\*\*/.test(server), 'the context line carries ***');
        break;
      }
      case 'g': {
        const note = phrases(wantFile).find((p) => p.startsWith('(gate-diff.mjs hunks exit'));
        assert.ok(note, 'the row names the note');
        assert.ok(server.includes(`${jsonOf('server/')}\n`) || server.includes(jsonOf('server/')), 'the JSON of lines');
        assert.ok(server.includes(note), `the note ${note}`);
        assert.ok(!joined.includes(STDERR_LEAK), 'no stderr text');
        assert.ok(!server.includes('diff --git a/server/src/b.ts'), 'no block when hunks failed');
        break;
      }
      case 'h': {
        assert.ok(blockOf(server, 'server/src/b.ts'), 'block of b.ts');
        const c = blockOf(server, 'server/src/c.ts');
        assert.ok(c, 'block of c.ts, removal-only');
        for (const n of [10, 11, 12]) assert.ok(c.includes(`\n-${origLine(n)}`), `line ${n} as -`);
        break;
      }
      default:
        assert.fail(`ex understood: ${row.ex}`);
    }
  });
}

// ------------------------------------------------------------------ AC-4..6

const text = (rel) => readFileSync(join(REPO, rel), 'utf8');
const AGENTS_DIR = join(REPO, '.claude', 'agents');
const agentFiles = () => readdirSync(AGENTS_DIR).filter((f) => f.endsWith('.md'));
// The round-2 recheck is no longer its own agent file: pipeline-essencial AC-1.e / AC-3 launch it
// as `validator-depth` at effort high (role `depth-recheck`), so only one depth agent file remains.
const DEPTH = ['validator-depth.md'];
const flat = (s) => String(s).replace(/\s+/g, ' ');

// Rows of this older item's tables superseded by the approved pipeline-essencial spec. Each is
// replaced by a test below that pins where the rule lives now.
const SUPERSEDED = new Set([
  'AC-4.a', // pipeline-essencial AC-7 (inventory): "code only by range" moved to validator-judge.md, which validator-depth.md defers to
  'AC-4.b', // pipeline-essencial AC-1.e / AC-3: the recheck agent file is deleted, the recheck is validator-depth
  'AC-5.a', // pipeline-essencial AC-7: the output shape now writes `Status: complete | partial (turn cap)` on one line
  'AC-5.b', // pipeline-essencial AC-1.e / AC-3: file deleted
  'AC-6.a', // pipeline-essencial AC-7: the missing-line rule is reworded ("a finding with none → stands")
  'AC-6.b', // pipeline-essencial AC-7: the validation.md gate diagram was cut; the batch rule lives in validation-vote.md
  'AC-6.e', // pipeline-essencial AC-1.e / AC-3: file deleted
  'AC-6.f', // pipeline-essencial AC-7: the survivor row says "new or earlier" instead of the FACTS field name
]);
const live = (ac) => specRows('depth-diff-cap-batch-refute', ac).filter((row) => !SUPERSEDED.has(`${ac}.${row.ex}`));

for (const row of live('AC-4')) {
  test(`AC-4.${row.ex}: ${row.arquivo} contains ${row['esperado: o corpo contém']}`, () => {
    const file = phrases(row.arquivo)[0];
    const { body } = frontmatter(text(file));
    for (const p of phrases(row['esperado: o corpo contém'])) assert.ok(body.includes(p), `${file} has ${JSON.stringify(p)}`);
  });
}

test('AC-4: validator-depth.md takes its reading rules from validator-judge.md, which reads code only by range and never `cat`s a code file', () => {
  const depth = flat(frontmatter(text('.claude/agents/validator-depth.md')).body);
  assert.ok(depth.includes('exactly the rules of `.claude/agents/validator-judge.md`'), 'validator-depth.md defers its reading rules to validator-judge.md');
  const judge = flat(frontmatter(text('.claude/agents/validator-judge.md')).body);
  for (const p of ['only by range', 'never `cat`']) assert.ok(judge.includes(p), `.claude/agents/validator-judge.md has ${JSON.stringify(p)}`);
});

for (const row of live('AC-5')) {
  test(`AC-5.${row.ex}: ${row.arquivo} · maxTurns ${row['esperado: `maxTurns` no frontmatter']} · body ${row['esperado: o corpo contém']}`, () => {
    const fmCell = String(row['esperado: `maxTurns` no frontmatter']);
    const bodyCell = String(row['esperado: o corpo contém']);
    if (row.ex === 'c') {
      const others = agentFiles().filter((f) => !DEPTH.includes(f));
      assert.ok(others.length > 0, 'other agents exist');
      assert.equal(fmCell.trim(), 'ausente');
      for (const f of others) assert.ok(!('maxTurns' in frontmatter(text(`.claude/agents/${f}`)).fm), `${f} has no maxTurns`);
      return;
    }
    if (row.ex === 'd') {
      const key = phrases(fmCell)[0];
      assert.equal(key, 'autoCompactWindow');
      assert.ok(agentFiles().length > 0, 'agents exist');
      for (const f of agentFiles()) assert.ok(!(key in frontmatter(text(`.claude/agents/${f}`)).fm), `${f} has no ${key}`);
      return;
    }
    const file = phrases(row.arquivo)[0];
    const { fm, body } = frontmatter(text(file));
    if (row.ex !== 'e') {
      assert.equal(fm.maxTurns, phrases(fmCell)[0], `${file} frontmatter maxTurns`);
      assert.ok(!('autoCompactWindow' in fm), 'no autoCompactWindow');
    }
    // Line wraps are not meaning: the phrase is matched with whitespace folded.
    for (const p of phrases(bodyCell)) assert.ok(flat(body).includes(p), `${file} has ${JSON.stringify(p)}`);
  });
}

test('AC-5: validator-depth.md has maxTurns 80, no autoCompactWindow, and the output line `Status: complete | partial (turn cap)`', () => {
  const { fm, body } = frontmatter(text('.claude/agents/validator-depth.md'));
  assert.equal(fm.maxTurns, '80', 'frontmatter maxTurns');
  assert.ok(!('autoCompactWindow' in fm), 'no autoCompactWindow');
  assert.ok(/^Status: complete \| partial \(turn cap\)$/m.test(body), 'the Status line names complete and partial (turn cap)');
});

for (const row of live('AC-6')) {
  test(`AC-6.${row.ex}: ${row.arquivo} contains ${row['esperado: contém']}`, () => {
    const file = phrases(row.arquivo)[0];
    const t = text(file);
    for (const p of phrases(String(row['esperado: contém']))) assert.ok(t.includes(p), `${file} has ${JSON.stringify(p)}`);
  });
}

// ------------------------------------------------------------------ gate round 1 fixes (AC-5, AC-6)

// The paragraph or list item of `t` that holds `needle`, whitespace folded ('' when none).
const chunkOf = (t, needle) => t.split(/\n\s*\n|\n(?=- )/).map(flat).find((p) => p.includes(needle)) ?? '';
const VOTE = '.claude/skills/_pipeline/stages/validation-vote.md';
const JUDGES = '.claude/skills/_pipeline/stages/validation-judges.md';
const VALIDATION = '.claude/skills/_pipeline/stages/validation.md';
const depthBody = (f) => frontmatter(text(`.claude/agents/${f}`)).body;

test('AC-6: a mutant with no `Refute <id>:` line is not justified — it goes into the next batched run and, still without a line, counts as an unjustified survivor; only a finding with no line stands', () => {
  const batch = chunkOf(text(VOTE), 'one batched refute run');
  assert.ok(batch, 'validation-vote has the refute batch paragraph');
  assert.ok(batch.includes('A missing line never passes a claim nobody tried to break'), `a missing line never passes a claim: ${batch}`);
  assert.ok(batch.includes('a finding with none → stands'), `only a finding stands without its line: ${batch}`);
  assert.ok(batch.includes('a mutant with none is not justified'), 'a mutant without its line is not justified');
  assert.ok(batch.includes('the next batched run'), 'the mutant goes into the next batched run');
  assert.ok(/with still none counts as an unjustified survivor/.test(batch), 'still without a line → unjustified survivor');
  const survivorRow = text(VOTE).split('\n').find((l) => l.includes('Any `justified` survivor'));
  assert.ok(/no `Refute <id>:` line[^|]*not justified/i.test(survivorRow ?? ''), `the justified-survivor row says a missing line is not justified: ${survivorRow}`);
  for (const f of DEPTH) {
    const body = depthBody(f);
    const refute = flat(body.slice(body.indexOf('### Refute pass'), body.indexOf('## Output')));
    assert.ok(refute.includes('with its own `Refute <id>:` line'), `${f}: refute pass — every item gets its own line`);
    assert.ok(refute.includes('A finding with no such line → stands'), `${f}: refute pass — a finding without its line stands`);
    assert.ok(refute.includes('a mutant with none is not justified'), `${f}: refute pass — a mutant without its line is not justified`);
  }
});

test('AC-6: validation-vote.md collects the round\'s refute items into one batched refute run of at most 6 items, and a finding with no line stands', () => {
  const batch = chunkOf(text(VOTE), 'one batched refute run');
  for (const p of ['one batched refute run', 'at most 6', 'Refute <id>:', 'a finding with none → stands']) assert.ok(batch.includes(p), `${VOTE}: the batch paragraph has ${JSON.stringify(p)}: ${batch}`);
});

test('AC-6: validation-vote.md keeps, each on one line with refute, the mandatory refute and every justified survivor, new or earlier', () => {
  const lines = text(VOTE).split('\n').filter((l) => /refute/i.test(l));
  assert.ok(lines.some((l) => l.includes('mandatory')), 'one-lens finding: refute mandatory');
  assert.ok(lines.some((l) => l.includes('Any `justified` survivor') && l.includes('new or earlier')), 'every justified survivor, new or earlier, goes to the refute batch');
});

test('AC-5: a depth or spec-blind pass that ends `Status: partial (turn cap)` or has no `Status:` line is incomplete — re-run on what its `Not reached:` line names, or the unreviewed part goes to `## Riscos não provados`', () => {
  // The rule lives in the vote; the judges slice points to it (pipeline-essencial inventory).
  const p = chunkOf(text(VOTE), 'Status: partial (turn cap)');
  assert.ok(p, `${VOTE} speaks of a partial pass`);
  for (const needle of ['`depth` or `spec-blind` pass', 'no `Status:` line', 'is incomplete', 'never counts the unreviewed part as reviewed', '`Not reached:`', '`## Riscos não provados`']) {
    assert.ok(p.includes(needle), `${VOTE}: the partial-pass rule has ${JSON.stringify(needle)}: ${p}`);
  }
  assert.ok(/\bre-run /i.test(p), `${VOTE}: the pass is re-run on what it did not reach`);
  const j = chunkOf(text(JUDGES), 'Status: partial (turn cap)');
  for (const needle of ['is incomplete', 'no `Status:` line', 'the rules are in the vote']) assert.ok(j.includes(needle), `${JUDGES}: points to the vote with ${JSON.stringify(needle)}: ${j}`);
  for (const f of DEPTH) {
    const body = depthBody(f);
    const shape = /```\n([\s\S]*?)```/.exec(body.slice(body.indexOf('## Output')))?.[1] ?? '';
    assert.ok(/^Status: complete \| partial \(turn cap\)$/m.test(shape), `${f}: the output shape keeps the Status line`);
    assert.ok(/^Not reached: /m.test(shape), `${f}: the output shape has a Not reached: line`);
    assert.ok(chunkOf(body, '**Turn cap.**').includes('`Not reached:`'), `${f}: near the cap, name what was not reached`);
  }
});

test('AC-6: refutes run in batched runs of at most 6 items, split in order above 6 (validation-vote.md), named by validation-judges.md — never one run per round', () => {
  // pipeline-essencial AC-7 cut the copy in validation.md; the rule lives in the vote, the judges slice cites it.
  assert.ok(flat(text(VOTE)).includes('at most 6 items per run, split in order above 6'), `${VOTE}: at most 6 items per run, split in order above 6`);
  assert.ok(flat(text(JUDGES)).includes('batched runs of at most 6 items'), `${JUDGES}: batched runs of at most 6 items`);
  for (const file of [VALIDATION, JUDGES]) {
    const t = flat(text(file));
    for (const stale of ['one batched refute run per round', 'as one batched run', 'one `validator-depth` for all the items']) assert.ok(!t.includes(stale), `${file}: no ${JSON.stringify(stale)}`);
  }
});
