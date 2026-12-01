// Feature token-diet — the FACTS file every judge reads:
// `gate-mechanic.mjs` (every mode) writes `factsFilePath(root, round)` =
// `<root>/.claude/state/out/facts-round-<n>.md` atomically, with a header,
// the whole FACTS, `## Diff` and `<!-- end of facts -->` last; the spec, the
// item docs, `.env*`, big/binary untracked files and secrets stay out
// (AC-24, R-8). Since agent-split-token-cut AC-9 that `## Diff` is an index
// and each package's diff is in `factsDiffPath(root, round, pkg)`; the diff
// assertions read the concatenation of those files (R-4), the omission and
// end-marker ones every file of the round. It is not a change of the item (AC-25) and `wf.mjs finish` /
// `abandon` delete it (AC-26).
//
// Fixtures: git repos in os.tmpdir() with hooks, the real protocol slices, a
// passing server package and the fake Stryker; item `item-a`.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/token-diet-facts-file.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { appendFileSync, existsSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import * as mechanic from './gate-mechanic.mjs';
import { featureDoc, write } from './test-kit.mjs';
import {
  cleanup,
  factsFile,
  fixtureEnv,
  fixtureRepo,
  list,
  mechanicRun,
  ok,
  openRoundChecked,
  readIf,
  runHook,
  spans,
  state,
  unwrap,
  walkItem,
  wfx,
  writeAbs,
} from './token-diet-kit.test.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
after(cleanup);

const END = '<!-- end of facts -->';
const SPEC_MARK = 'Frase da spec que nenhum juiz pode ler 7731.';
const ENV_MARK = 'fixture-env-secret-5521';
const URL_PW = 'pw-fixture-9137';
const BIG_MARK = 'BIG-UNTRACKED-CONTENT-4410\n';

const BASE = {
  'server/src/x/x.service.ts': 'export class XService {\n  run() {\n    return 1;\n  }\n}\n',
  'server/src/b.ts': 'export const b = 1;\nexport const c = 2;\n',
  '.env.local': 'ENV_MARK=old\n',
};

const diffOf = (text) => {
  const at = text.indexOf('\n## Diff');
  return at < 0 ? null : text.slice(at);
};

const outDir = (root) => join(root, '.claude', 'state', 'out');
const lastLine = (t) => t.replace(/\n+$/, '').split('\n').at(-1);
const INDEX_LINE = /^- (\S+): (\S+) \((\d+) linhas\)$/;

// agent-split-token-cut AC-9: the FACTS `## Diff` is an index — `(empty)` or
// one `- <pacote>: <arquivo> (<n> linhas)` line per package, alphabetical —
// and each package's diff sits in factsDiffPath(root, round, pacote). Returns
// the index body, the diff files and their concatenation (R-4).
function diffParts(root, round, text) {
  const section = diffOf(text);
  assert.ok(section !== null, 'the FACTS file has ## Diff');
  const body = section.replace(/^\n## Diff[^\n]*\n/, '').split(/\n## |<!-- end of facts -->/)[0].trim();
  assert.ok(!body.includes('diff --git'), 'the FACTS file holds no diff, only the index (AC-9)');
  assert.equal(typeof mechanic.factsDiffPath, 'function', 'gate-mechanic.mjs exports factsDiffPath(root, round, pkg)');
  const strays = readdirSync(outDir(root)).filter((f) => f.startsWith(`facts-round-${round}.diff-`));
  if (body === '(empty)') {
    assert.deepEqual(strays, [], 'empty diff → no package diff file');
    return { index: body, pkgs: [], files: [], texts: [], joined: '' };
  }
  const pkgs = [];
  const files = [];
  const texts = [];
  for (const l of body.split('\n').filter((x) => x.trim())) {
    const m = INDEX_LINE.exec(l.trim());
    assert.ok(m, `index line is - <pacote>: <arquivo> (<n> linhas): ${l}`);
    const path = mechanic.factsDiffPath(root, round, m[1]);
    assert.ok([join(outDir(root), m[2]), join(root, m[2])].includes(path), `index names factsDiffPath for ${m[1]}: ${m[2]}`);
    const t = readIf(path);
    assert.ok(t !== null, `${path} written`);
    pkgs.push(m[1]);
    files.push(path);
    texts.push(t);
  }
  assert.ok(pkgs.length > 0, `## Diff is (empty) or an index: ${body.slice(0, 200)}`);
  assert.deepEqual(pkgs, [...pkgs].sort(), 'index in alphabetical package order');
  return { index: body, pkgs, files, texts, joined: texts.join('\n') };
}

function item({ type = 'feature' } = {}) {
  const root = fixtureRepo(BASE);
  const env = fixtureEnv(root);
  const docRel = walkItem(root, { slug: 'item-a', type, stage: 'validation', env, doc: featureDoc({ extra: `\n${SPEC_MARK}\n` }) });
  return { root, env, docRel };
}

// "situação" → the change, made before the round the row names opens.
function situate(root, docRel, cell) {
  const c = String(cell).trim();
  if (/^mudança em `([^`]+)` \+ arquivo novo não rastreado `([^`]+)`$/.test(c)) {
    const [changed, fresh] = spans(c);
    write(root, changed, 'export class XService {\n  run() {\n    return 2;\n  }\n}\n');
    write(root, fresh, 'export const y = 1;\n');
    return { paths: [changed, fresh] };
  }
  if (c === '`.env.local` alterado') {
    write(root, '.env.local', `ENV_MARK=${ENV_MARK}\n`);
    return { forbidden: ENV_MARK };
  }
  const assigned = /^linha `([^`]+)` num arquivo alterado$/.exec(c);
  if (assigned) {
    write(root, 'server/src/a.ts', `export const a = 1;\n// ${assigned[1]}\n`);
    return {};
  }
  const bearer = /^linha com `([^`]+)`$/.exec(c);
  if (bearer) {
    write(root, 'server/src/a.ts', `export const auth = 'Authorization: ${bearer[1]}';\n`);
    return {};
  }
  if (c === 'URL com usuário e senha antes do host') {
    write(root, 'server/src/a.ts', `export const url = 'postgres://fixture-user:${URL_PW}@db.example:5432/app';\n`);
    return { forbidden: URL_PW };
  }
  const big = /^arquivo não rastreado de (\d+) bytes$/.exec(c);
  if (big) {
    const n = Number(big[1]);
    const body = BIG_MARK.repeat(Math.ceil(n / BIG_MARK.length)).slice(0, n);
    writeAbs(join(root, 'notes', 'big.txt'), body);
    return { forbidden: BIG_MARK.trim() };
  }
  if (/^doc do item e `spec-rows\/item-a\.json` alterados$/.test(c)) {
    appendFileSync(join(root, docRel), `\n${SPEC_MARK}\n`);
    assert.ok(existsSync(join(root, 'spec-rows', 'item-a.json')), 'fixture: spec-rows/item-a.json is part of the change');
    return { forbidden: SPEC_MARK };
  }
  // Rows where only the moment matters: a plain code change.
  write(root, 'server/src/a.ts', 'export const a = 2;\nexport const whole = true;\n');
  return { paths: ['server/src/a.ts'] };
}

for (const row of specRows('token-diet', 'AC-24')) {
  test(`AC-24.${row.ex}: round ${row.rodada} · ${row['situação']} → ${row['esperado: arquivo']} · Diff ${row['esperado: `## Diff` traz']} · never ${row['esperado: proibido no arquivo']}`, () => {
    const round = Number(row.rodada);
    const { root, env, docRel } = item();
    const sit = String(row['situação']).trim();
    const linesRows = /^`gate-diff\.mjs lines` (com (\d+) linhas|sem linhas)$/.exec(sit);
    let ctx = {};
    if (round >= 2) {
      ok(openRoundChecked(root, env), 'round start 1');
      assert.ok(linesRows, `situação understood: ${sit}`);
      // Three added lines; or a deletion only — a change with no line to show.
      if (linesRows[2]) write(root, 'server/src/b.ts', `export const b = 1;\nexport const c = 2;\n${Array.from({ length: Number(linesRows[2]) }, (_, i) => `export const n${i} = ${i};`).join('\n')}\n`);
      else write(root, 'server/src/b.ts', 'export const b = 1;\n');
      ok(openRoundChecked(root, env), `round start ${round}`);
    } else {
      ctx = situate(root, docRel, sit === '`--json`' || sit === 'qualquer' || sit === 'segunda execução na mesma rodada' ? '' : sit);
      if (round === 1) ok(openRoundChecked(root, env), 'round start 1');
    }
    assert.equal(state(root)?.gate?.round ?? 0, round, `fixture: at round ${round}`);

    const args = sit === '`--json`' ? ['--json'] : [];
    const out = join(root, '.claude', 'state', 'out');
    if (sit === 'segunda execução na mesma rodada') {
      mechanicRun(root, args, env);
      if (existsSync(factsFile(root, round))) writeFileSync(factsFile(root, round), 'STALE FIRST RUN\n');
    }
    const r = mechanicRun(root, args, env);
    assert.ok(r.stdout.length > 0, `gate-mechanic printed (${r.status}): ${r.stderr.slice(-300)}`);

    const wantFile = unwrap(spans(row['esperado: arquivo'])[0] ?? row['esperado: arquivo']);
    assert.equal(typeof mechanic.factsFilePath, 'function', 'gate-mechanic.mjs exports factsFilePath(root, round)');
    assert.equal(mechanic.factsFilePath(root, round), join(root, wantFile), 'factsFilePath');
    const text = readIf(join(root, wantFile));
    assert.ok(text !== null, `${wantFile} written`);
    const parts = diffParts(root, round, text);
    if (sit === 'segunda execução na mesma rodada') {
      assert.ok(!text.includes('STALE FIRST RUN'), 'the second run replaced the file');
      assert.deepEqual(
        readdirSync(out).sort(),
        [`facts-round-${round}.md`, ...parts.files.map((f) => f.slice(out.length + 1))].sort(),
        'the FACTS file and exactly the indexed diff files, no temporary left behind',
      );
    }
    // The diff now lives in the package diff files (AC-9); R-4: their
    // concatenation carries what the FACTS `## Diff` carried before.
    const diff = parts.joined;
    const all = [text, ...parts.texts];

    const want = String(row['esperado: `## Diff` traz']).trim();
    if (want === 'os dois arquivos') for (const p of ctx.paths) assert.ok(diff.includes(p), `Diff names ${p}`);
    else if (want === 'a mudança inteira') {
      assert.ok(diff.includes('server/src/a.ts'), 'Diff names the changed file');
      assert.ok(diff.includes('export const whole = true;'), 'Diff carries the changed line');
    } else if (/^as \d+ linhas$/.test(want)) {
      const lines = runHook(root, 'gate-diff.mjs', ['lines'], env);
      const ranges = (lines.json?.files ?? []).flatMap((f) => f.ranges ?? []);
      assert.equal(ranges.reduce((n, [a, b]) => n + b - a + 1, 0), Number(/\d+/.exec(want)[0]), 'fixture: gate-diff lines shows the lines');
      assert.ok(diff.includes(lines.stdout.trim()), 'Diff = the output of gate-diff.mjs lines');
    } else if (unwrap(want) === '(empty)') assert.equal(parts.index, '(empty)', 'the index under ## Diff is (empty)');
    else if (want !== '—') assert.ok(diff.includes(unwrap(want)), `Diff has ${unwrap(want)}`);

    const not = String(row['esperado: proibido no arquivo']).trim();
    for (const [i, t] of all.entries()) {
      const where = i === 0 ? wantFile : parts.files[i - 1];
      if (not === 'caminho do doc do item') assert.ok(!t.includes(docRel), `${where}: no ${docRel}`);
      else if (/^última linha diferente de/.test(not)) assert.equal(lastLine(t), spans(not)[0], where);
      else if (/^`[^`]+`$/.test(not)) assert.ok(!t.includes(unwrap(not)), `${where}: no ${unwrap(not)}`);
      else if (not !== '—') {
        assert.ok(ctx.forbidden, `forbidden understood: ${not}`);
        assert.ok(!t.includes(ctx.forbidden), `${where}: no ${not}`);
      }
      assert.equal(lastLine(t), END, `${where}: last line is the end marker`);
    }
  });
}

// ------------------------------------------------------------------ AC-25

for (const row of specRows('token-diet', 'AC-25')) {
  test(`AC-25.${row.ex}: written ${row['momento da gravação']} → exists ${row['esperado: arquivo existe']}, gate-diff weakened ${row['esperado: exit de `gate-diff.mjs weakened`']}, porcelain ${row['esperado: em `git status --porcelain`']}`, () => {
    const { root, env } = item();
    write(root, 'server/src/a.ts', 'export const a = 2;\n');
    const before = /^antes de `round start`/.test(row['momento da gravação']);
    if (!before) ok(openRoundChecked(root, env), 'round start');
    const round = before ? 0 : 1;
    mechanicRun(root, [], env);
    const file = factsFile(root, round);
    assert.equal(existsSync(file), row['esperado: arquivo existe'] === 'sim', `${file} exists`);
    if (before) ok(openRoundChecked(root, env), 'round start after the round-0 file');
    const weak = runHook(root, 'gate-diff.mjs', ['weakened'], env);
    assert.equal(weak.status, Number(row['esperado: exit de `gate-diff.mjs weakened`']), weak.stderr);
    const porcelain = spawnSync('git', ['status', '--porcelain', '--untracked-files=all'], { cwd: root, encoding: 'utf8' }).stdout;
    assert.equal(porcelain.includes('facts-round-'), row['esperado: em `git status --porcelain`'] !== 'ausente', porcelain);
  });
}

// ------------------------------------------------------------------ AC-26

const PAGE = `
## Em resumo
O run foi encerrado antes de terminar; nada deve ser mergeado.

## O que mudou
- nada chegou a mudar para o usuário

## Pré-mortem
- nenhum código novo entra → nenhum risco novo

## Reversão
- **Sinal:** não se aplica, nada foi mergeado
- **Limiar:** não se aplica

## Achados e próximos passos
- refazer a spec antes de tentar de novo

## Avisos do teto
- _(nenhum)_

## Testes enfraquecidos
- _(nenhum)_

## Resumo publicado
- https://claude.ai/public/artifacts/fixture-summary
`;

for (const row of specRows('token-diet', 'AC-26')) {
  test(`AC-26.${row.ex}: wf ${row.comando} with ${row['arquivos antes']} → ${row['esperado: arquivos depois']}`, () => {
    const root = fixtureRepo({}, { mutation: false });
    const env = fixtureEnv(root);
    const docRel = walkItem(root, { stage: 'implementation', env });
    const cmd = String(row.comando).trim();
    const files = list(row['arquivos antes']);
    let args;
    if (/^`finish`/.test(cmd)) {
      ok(wfx(root, ['bail', 'fixture: encerrado'], env), 'wf bail');
      if (/aceito/.test(cmd)) appendFileSync(join(root, docRel), PAGE);
      else assert.match(cmd, /sem página publicada/, `comando understood: ${cmd}`);
      args = ['finish'];
    } else {
      assert.equal(cmd, '`abandon`', `comando understood: ${cmd}`);
      args = ['abandon'];
    }
    for (const f of files) writeAbs(join(root, '.claude', 'state', 'out', f), `# FACTS\n${END}\n`);
    const r = wfx(root, args, env);
    assert.equal(r.status, /recusado/.test(cmd) ? 1 : 0, r.stderr);
    const after = String(row['esperado: arquivos depois']).trim();
    const left = files.filter((f) => existsSync(join(root, '.claude', 'state', 'out', f)));
    assert.deepEqual(left, after === 'nenhum' ? [] : list(after));
  });
}

// ------------------------------------------------------------------- R-8

test('R-8: every facts-round file written leaves out the item doc (path and name), spec-rows/ and docs/features|fixes|hotfixes/, and ends with the end marker', () => {
  for (const type of ['feature', 'fix', 'hotfix']) {
    const { root, env, docRel } = item({ type });
    write(root, 'server/src/a.ts', 'export const a = 3;\n');
    write(root, 'docs/features/2026-01-01-outro.md', `# outro\n${SPEC_MARK}\n`);
    for (const round of [0, 1]) {
      if (round === 1) ok(openRoundChecked(root, env), `${type}: round start`);
      mechanicRun(root, round === 0 ? ['--json'] : [], env);
      assert.ok(readIf(factsFile(root, round)) !== null, `${type}: facts-round-${round}.md written`);
      // AC-9: the FACTS file and its package diff files alike.
      const written = readdirSync(outDir(root)).filter((f) => f.startsWith(`facts-round-${round}.`));
      assert.ok(written.some((f) => f.includes('.diff-')), `${type} round ${round}: a package diff file written`);
      const name = docRel.split('/').at(-1);
      for (const f of written) {
        const text = readIf(join(outDir(root), f));
        for (const bad of [docRel, name, 'spec-rows/', 'docs/features/', 'docs/fixes/', 'docs/hotfixes/']) assert.ok(!text.includes(bad), `${type} round ${round} ${f}: no ${bad}`);
        assert.equal(lastLine(text), END, `${type} round ${round} ${f}: end marker last`);
      }
    }
  }
});
