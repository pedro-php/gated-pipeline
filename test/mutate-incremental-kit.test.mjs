// Shared helpers of the mutate-incremental-*.test.mjs files (feature
// mutate-so-o-que-mudou). It holds no test of its own; it is named *.test.mjs
// so it sits under the test lock with the files that use it.
//
// The example rows come from spec-rows/mutate-so-o-que-mudou.json (specRows);
// no row value is copied here. The prose cells of the run tables (AC-7, AC-8,
// AC-9) are read clause by clause: a clause no helper understands fails the
// test as an assertion, so a row is never silently skipped.
//
// Every child runs with HEAVY_SLOT_DIR pointing at a throwaway queue directory
// (never this machine's config.json) and without GATE_MUTATE_SAMPLE, so
// mutateSample is the default of the "Fixture de execução".
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { mutationRepo, strykerEnv, strykerCalls, walkTo, write, read, git, HOOKS, FIXTURE_WAIVER } from './test-kit.mjs';
import { scrubEnv, childEnv, tmp } from './heavy-kit.mjs';
import { riskAxes } from './risk-paths.mjs';

export { strykerCalls, write, read, git, HOOKS, FIXTURE_WAIVER, tmp, childEnv };

const require = createRequire(import.meta.url);
const { specRows } = require('../../spec-rows/load.cjs');
export { specRows };

scrubEnv();
delete process.env.GATE_MUTATE_SAMPLE;

export const SLUG = 'mutate-so-o-que-mudou';
export const REPO = join(HOOKS, '..', '..');

// Vocabulário › Marca: `<pkg>/reports/mutation/gate-carry.json`.
export const CARRY = 'reports/mutation/gate-carry.json';
export const REPORT_PATH = 'reports/mutation/mutation.json';
export const SAMPLE_PATH = 'reports/mutation/gate-sample.json';
export const KILLED = new Set(['Killed', 'Timeout', 'CompileError']);

// The modules, imported defensively: a missing export must fail the test as an
// assertion, never as a TypeError or a SyntaxError of a static import.
export const mutateLib = () => import('./gate-mutate.mjs');
export const diffLib = () => import('./gate-diff.mjs');
export const mechanicLib = () => import('./gate-mechanic.mjs');
export const factsLib = () => import('./summary-facts.mjs');
export const pageLib = () => import('./summary-page.mjs');

export async function fn(lib, name) {
  const mod = await lib();
  assert.equal(typeof mod[name], 'function', `${name} is exported as a function`);
  return mod[name];
}

// Calls `f`; an exception (other than a stub's NotImplemented) becomes an
// assertion failure that names it — the behaviour is what is under test.
export function call(name, f, ...args) {
  try {
    return f(...args);
  } catch (e) {
    if (/NotImplemented/.test(String(e?.message))) throw e;
    assert.fail(`${name} threw ${e?.name}: ${e?.message}`);
  }
}

// ------------------------------------------------------------- cell reading

// The text inside a cell that is one code span: "`x`" → "x".
export function code(cell) {
  const m = /^`([\s\S]*)`$/.exec(String(cell).trim());
  assert.ok(m, `cell is one code span: ${cell}`);
  return m[1];
}
export const json = (cell) => JSON.parse(code(cell));
// Every code span of a cell, in order.
export const spans = (cell) => [...String(cell).matchAll(/`([^`]*)`/g)].map((m) => m[1]);

// ------------------------------------------------------------------ ranges

// Every `file:line` a list of `file:a-b` ranges covers.
export function linesOf(ranges) {
  const out = [];
  for (const r of ranges ?? []) {
    const cut = r.lastIndexOf(':');
    const [a, b] = r
      .slice(cut + 1)
      .split('-')
      .map(Number);
    for (let n = a; n <= (b ?? a); n++) out.push(`${r.slice(0, cut)}:${n}`);
  }
  return out;
}
export const lineNo = (l) => Number(l.slice(l.lastIndexOf(':') + 1));

// ------------------------------------------------------------------ random

export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
export const int = (rnd, lo, hi) => lo + Math.floor(rnd() * (hi - lo + 1));
export const pick = (rnd, list) => list[Math.floor(rnd() * list.length)];

// Valid `-U0` hunk headers over an old file of `oldLen` lines: ordered, not
// overlapping, every hunk changing at least one line. Returns the headers and
// the new length.
export function genHeaders(rnd, oldLen, maxHunks = 3) {
  const headers = [];
  let next = 0; // smallest `a` the next hunk may start at
  let offset = 0;
  const count = int(rnd, 0, maxHunks);
  for (let i = 0; i < count && next <= oldLen; i++) {
    const b = int(rnd, 0, 3);
    let a = int(rnd, Math.max(next, b > 0 ? 1 : 0), Math.min(oldLen, next + 8));
    if (b > 0 && a + b - 1 > oldLen) continue;
    if (b === 0 && a > oldLen) a = oldLen;
    const d = b === 0 ? int(rnd, 1, 3) : int(rnd, 0, 3);
    const c = b === 0 ? a + offset + 1 : d === 0 ? a + offset - 1 : a + offset;
    const side = (start, len) => (len === 1 ? `${start}` : `${start},${len}`);
    headers.push(`@@ -${side(a, b)} +${side(Math.max(c, 0), d)} @@`);
    offset += d - b;
    next = a + Math.max(b, 1);
  }
  return { headers, newLen: oldLen + offset };
}

// ------------------------------------------------------------ fake Stryker

// A stand-in for Stryker: logs each call (argv, cwd, and whether the mark was
// on disk while it ran), and reports one mutant per line it was handed in
// `--mutate`, with the status FAKE_SPEC_FILE gives that line in its package:
// `{ <pkg>: { lines: { <n>: status }, default: status, mod: [k, status], exit } }`.
// With FAKE_HOLD it writes the report first and then waits for that file.
export const FAKE = [
  "import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';",
  'const args = process.argv.slice(2);',
  "const pkg = process.cwd().split('/').pop();",
  "const carry = existsSync('reports/mutation/gate-carry.json');",
  "appendFileSync(process.env.FAKE_LOG, JSON.stringify({ cwd: process.cwd(), args, tests: process.env.GATE_MUTATE_TESTS, carry }) + '\\n');",
  "const all = process.env.FAKE_SPEC_FILE ? JSON.parse(readFileSync(process.env.FAKE_SPEC_FILE, 'utf8')) : {};",
  'const mine = all[pkg];',
  'if (mine) {',
  "  const at = args.indexOf('--mutate');",
  "  const ranges = at >= 0 ? String(args[at + 1]).split(',') : [];",
  '  const files = {};',
  '  for (const r of ranges) {',
  "    const cut = r.lastIndexOf(':');",
  '    const file = r.slice(0, cut);',
  "    const [a, b] = r.slice(cut + 1).split('-').map(Number);",
  '    for (let n = a; n <= (b ?? a); n++) {',
  '      const st = mine.lines?.[n] ?? (mine.mod && n % mine.mod[0] === 0 ? mine.mod[1] : null) ?? mine.default ?? null;',
  '      if (!st) continue;',
  '      (files[file] ??= { mutants: [] }).mutants.push({',
  "        id: `${file}:${n}:${st}`, mutatorName: 'ConditionalExpression', replacement: 'true', status: st,",
  '        location: { start: { line: n, column: 1 }, end: { line: n, column: 5 } },',
  '      });',
  '    }',
  '  }',
  "  mkdirSync('reports/mutation', { recursive: true });",
  "  writeFileSync('reports/mutation/mutation.json', JSON.stringify({ files }));",
  '}',
  'if (process.env.FAKE_HOLD) {',
  "  writeFileSync(process.env.FAKE_HOLD + '.started', String(process.pid));",
  '  const nap = new Int32Array(new SharedArrayBuffer(4));',
  '  while (!existsSync(process.env.FAKE_HOLD)) Atomics.wait(nap, 0, 0, 50);',
  '}',
  'process.exit(Number(mine?.exit ?? 0));',
  '',
].join('\n');

// "Stryker devolve" cell → fake spec for one package. `Status` na N[, M e K]
// sets lines; `Status` nas outras / em todas sets the default; "o fake sai com
// N" sets the exit code; "—" is a fake that reports nothing.
export function fakeSpec(cell) {
  const text = String(cell).trim();
  const spec = { lines: {} };
  let understood = /^—$/.test(text);
  const exit = /o fake sai com (\d+)/.exec(text);
  if (exit) {
    spec.exit = Number(exit[1]);
    understood = true;
  }
  const parts = text.split(/`(\w+)`/);
  for (let i = 1; i < parts.length; i += 2) {
    const status = parts[i];
    const rest = parts[i + 1] ?? '';
    if (/^\s*(nas outras|em todas)/.test(rest)) {
      spec.default = status;
      understood = true;
      continue;
    }
    // Every number up to the next status belongs to this one: "na 40, 41 e 42".
    if (/^\s*na \d/.test(rest)) {
      for (const n of rest.match(/\d+/g)) spec.lines[n] = status;
      understood = true;
    }
  }
  assert.ok(understood, `fake Stryker cell understood: ${cell}`);
  return spec;
}

// ------------------------------------------------------------------ fixture

export const temps = [];
export const cleanup = () => {
  for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true });
};

const GUARD = "it('guard', () => {});\n";
// 100 lines of plain code, without a risk axis (Fixture de execução).
export const body = (n, tail = '') => Array.from({ length: n }, (_, i) => `export const v${i + 1} = ${i + 1};${tail}`).join('\n') + '\n';
const RISK_TAIL = ' // contaId';

export const STATE = '.claude/state/current.json';
export const state = (root) => JSON.parse(read(root, STATE) ?? 'null');
export function patchState(root, f) {
  const s = state(root);
  f(s);
  write(root, STATE, `${JSON.stringify(s, null, 2)}\n`);
}
export const sha256 = (abs) => createHash('sha256').update(readFileSync(abs)).digest('hex');

export function childRun(root, script, args, { spec = null, env = {} } = {}) {
  const queue = tmp('heavy-incr-');
  temps.push(queue);
  const specFile = join(queue, 'fake-spec.json');
  writeFileSync(specFile, JSON.stringify(spec ?? {}));
  const r = spawnSync(process.execPath, [join(root, '.claude', 'hooks', script), ...args], {
    cwd: root,
    encoding: 'utf8',
    timeout: 240000,
    env: childEnv({
      HEAVY_SLOT_DIR: queue,
      GATE_MUTATE_SAMPLE: undefined,
      CLAUDE_CODE_SESSION_ID: 's-1',
      CLAUDE_CODE_CHILD_SESSION: '',
      ...strykerEnv(root),
      FAKE_SPEC_FILE: specFile,
      ...env,
    }),
  });
  let out = null;
  try {
    out = JSON.parse(r.stdout);
  } catch {
    /* asserted by the caller */
  }
  return { json: out, status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
}
export const gateMutate = (root, args, opts) => childRun(root, 'gate-mutate.mjs', args, opts);
export const wfRun = (root, args, opts) => childRun(root, 'wf.mjs', args, opts);

// The same, without waiting: for the run killed in the middle (R-9).
export function childSpawn(root, script, args, { spec = null, env = {} } = {}) {
  const queue = tmp('heavy-incr-');
  temps.push(queue);
  const specFile = join(queue, 'fake-spec.json');
  writeFileSync(specFile, JSON.stringify(spec ?? {}));
  return spawn(process.execPath, [join(root, '.claude', 'hooks', script), ...args], {
    cwd: root,
    detached: true,
    stdio: 'ignore',
    env: childEnv({
      HEAVY_SLOT_DIR: queue,
      GATE_MUTATE_SAMPLE: undefined,
      CLAUDE_CODE_SESSION_ID: 's-1',
      CLAUDE_CODE_CHILD_SESSION: '',
      ...strykerEnv(root),
      FAKE_SPEC_FILE: specFile,
      ...env,
    }),
  });
}

export function ok(r, what) {
  assert.equal(r.status, 0, `${what}: ${r.stderr}${r.stdout}`);
  return r;
}

export const clearCalls = (root) => rmSync(join(root, 'fake.log'), { force: true });
export const mutateArg = (c) => c.args[c.args.indexOf('--mutate') + 1];

// The item of the "Fixture de execução": `development` holds the guarding test
// `server/src/<file>.spec.ts`; the branch adds `server/src/<file>.ts` with `n`
// new lines (uncommitted, like a fixer's tree). `a` has no risk axis; `r` is
// content riskAxes classifies with one. `extra` files go on `development`;
// `more` files are written on the branch beside the source.
export function newItem({ file = 'a', n = 100, extra = {}, more = {} } = {}) {
  const root = mutationRepo({ [`server/src/${file}.spec.ts`]: GUARD, 'fake-stryker.mjs': FAKE, ...extra });
  temps.push(root);
  const doc = walkTo(root, 'implementation');
  const src = `server/src/${file}.ts`;
  const text = body(n, file === 'r' ? RISK_TAIL : '');
  write(root, src, text);
  for (const [rel, t] of Object.entries(more)) write(root, rel, t);
  const axes = riskAxes([src], () => text);
  assert.ok(file === 'r' ? axes.length > 0 : axes.length === 0, `fixture: ${src} risk axes ${JSON.stringify(axes)}`);
  return { root, doc, file, src, rel: `src/${file}.ts`, n, trees: {}, flags: [], env: {}, deleted: [] };
}

export const premutate = (root) => state(root)?.gate?.premutate;

// `wf round premutate` with the fake reporting `spec` for server (and `others`
// for other packages): the record the next `--pending` reads.
export function record(ctx, spec, { env = {}, others = {} } = {}) {
  const r = wfRun(ctx.root, ['round', 'premutate'], { spec: { server: spec, ...others }, env });
  assert.ok(r.status === 0 || r.status === 1, `fixture: wf round premutate exited ${r.status}: ${r.stderr}${r.stdout}`);
  assert.ok(premutate(ctx.root), 'fixture: wf recorded gate.premutate');
  clearCalls(ctx.root);
  return r;
}

export const mark = (root, pkg = 'server') => {
  const t = read(root, `${pkg}/${CARRY}`);
  return t === null ? null : t;
};
export const markJson = (root, pkg = 'server') => {
  const t = mark(root, pkg);
  return t === null ? null : JSON.parse(t);
};
export const reportOf = (root, pkg = 'server') => {
  const t = read(root, `${pkg}/${REPORT_PATH}`);
  return t === null ? null : JSON.parse(t);
};
export const mutantsOf = (rep) => Object.entries(rep?.files ?? {}).flatMap(([f, v]) => (v?.mutants ?? []).map((m) => ({ file: f, ...m })));

// ----------------------------------------------------------- AC-7 scenarios

export const ac7 = (ex) => {
  const row = specRows('mutate-so-o-que-mudou', 'AC-7').find((r) => r.ex === ex);
  assert.ok(row, `AC-7 has a row ${ex}`);
  return row;
};
// Registro (a)/(r): what row a of AC-7 leaves — its Stryker cell is the first
// execution of the fixture. Registro (b): row b's change and Stryker after (a).
export function recordFirst(ctx, spec, env = {}) {
  const r = record(ctx, spec, { env });
  ctx.trees.a = premutate(ctx.root).tree;
  return r;
}
function recordKind(ctx, kind) {
  recordFirst(ctx, fakeSpec(ac7('a')['Stryker devolve']));
  if (kind === 'b') {
    const b = ac7('b');
    applyChange(ctx, b['mudança desde o registro']);
    record(ctx, fakeSpec(b['Stryker devolve']));
    ctx.trees.b = premutate(ctx.root).tree;
  }
}

function rewriteLines(ctx, file, from, to, how) {
  const rel = `server/src/${file}`;
  const lines = read(ctx.root, rel).split('\n');
  const tail = file.startsWith('r') ? RISK_TAIL : '';
  if (how === 'delete') {
    lines.splice(from - 1, to - from + 1);
    for (let n = from; n <= to; n++) ctx.deleted.push(n);
  } else {
    for (let n = from; n <= to; n++) lines[n - 1] = `export const w${n} = ${n} * 2;${tail}`;
    ctx.rewritten = [...(ctx.rewritten ?? []), ...Array.from({ length: to - from + 1 }, (_, i) => from + i)];
  }
  write(ctx.root, rel, lines.join('\n'));
}

function openRound(ctx) {
  const pre = premutate(ctx.root);
  const waive = pre.exit === 1 ? ['--survivors', FIXTURE_WAIVER] : [];
  ok(wfRun(ctx.root, ['model', 'preflight', 'fixture-model']), 'model preflight');
  ok(wfRun(ctx.root, ['stage', 'validation', ...waive]), 'stage validation');
  const r = ok(wfRun(ctx.root, ['round', 'start', ...waive]), 'round start');
  assert.equal(r.json?.snapshot, ctx.trees.a, 'fixture: round 1 opened on the tree of (a)');
  return r;
}

// "registro anterior" cell: the record and what is done to it.
export function applyRecord(ctx, cell) {
  const text = String(cell);
  let n = 0;
  if (/^nenhum\b/.test(text)) n++;
  const kind = /registro \(([abr])\)/.exec(text)?.[1];
  if (kind) {
    recordKind(ctx, kind === 'r' ? 'a' : kind);
    n++;
  }
  const custom = /registro de uma 1ª execução(?: com `GATE_MUTATE_SAMPLE=(\d+)` \((\d+) linhas sorteadas\),)? (?:em que o )?fake (?:devolveu )?(.+)$/.exec(text);
  if (custom) {
    const env = custom[1] ? { GATE_MUTATE_SAMPLE: custom[1] } : {};
    const r = recordFirst(ctx, fakeSpec(custom[3]), env);
    if (custom[2]) assert.equal(linesOf(r.json?.packages?.server).length, Number(custom[2]), 'fixture: lines drawn in the first execution');
    n++;
  }
  const exit = /com `exit` trocado para (\d+)/.exec(text);
  if (exit) {
    patchState(ctx.root, (s) => (s.gate.premutate.exit = Number(exit[1])));
    n++;
  }
  const round = /com `round` trocado para (\d+)/.exec(text);
  if (round) {
    patchState(ctx.root, (s) => (s.gate.premutate.round = Number(round[1])));
    n++;
  }
  const tree = /com `tree` = `([^`]+)`/.exec(text);
  if (tree) {
    patchState(ctx.root, (s) => (s.gate.premutate.tree = tree[1]));
    n++;
  }
  if (/`server\/reports\/mutation\/` apagada/.test(text)) {
    rmSync(join(ctx.root, 'server', 'reports', 'mutation'), { recursive: true, force: true });
    n++;
  }
  const open = /item com a rodada (\d+) aberta sobre a árvore de \(a\)/.exec(text);
  if (open) {
    assert.equal(Number(open[1]), 1, 'fixture opens round 1');
    openRound(ctx);
    n++;
  }
  if (/item ainda na rodada 0/.test(text)) {
    assert.ok(!state(ctx.root)?.gate?.round, 'fixture: the item is still at round 0');
    n++;
  }
  n += applyCommon(ctx, text);
  assert.ok(n > 0, `"registro anterior" understood: ${cell}`);
}

function applyCommon(ctx, text) {
  let n = 0;
  if (/repositório sem a branch `development`/.test(text)) {
    git(ctx.root, ['branch', '-m', 'development', 'old-base']);
    n++;
  }
  return n;
}

// "mudança desde o registro" cell: what changes in the tree before the run.
export function applyChange(ctx, cell) {
  const text = String(cell);
  let n = applyCommon(ctx, text);
  if (/^nenhuma$/.test(text.trim())) n++;
  if (/janela (com `server\/src\/\w+\.ts` linhas \d+-\d+ novas|da fixture)/.test(text)) n++;
  for (const m of text.matchAll(/`((?:server|socket|scripts)\/[\w./-]+)` novo/g)) {
    write(ctx.root, m[1], /\.spec\.ts$/.test(m[1]) ? "it('extra', () => {});\n" : 'export const x = 1;\n');
    n++;
  }
  for (const m of text.matchAll(/linhas? (\d+)(?:-(\d+))? de `([\w.]+)` (reescritas?|apagadas?)/g)) {
    rewriteLines(ctx, m[3], Number(m[1]), Number(m[2] ?? m[1]), m[4].startsWith('apagad') ? 'delete' : 'rewrite');
    n++;
  }
  const doc = /só o doc do item(?:, com um bullet de `([^`]+)` em código sob `## ([^`]+)`)?/.exec(text);
  if (doc) {
    const add = doc[1] ? `\n## ${doc[2]}\n- \`${doc[1]}\` — equivalente: fixture de teste\n` : '\nUma linha nova de prosa.\n';
    write(ctx.root, ctx.doc, read(ctx.root, ctx.doc) + add);
    n++;
  }
  if (/chamado com `--dry-run`/.test(text)) {
    ctx.flags.push('--dry-run');
    n++;
  }
  const sample = /`GATE_MUTATE_SAMPLE=(\d+)` de novo/.exec(text);
  if (sample) {
    ctx.env.GATE_MUTATE_SAMPLE = sample[1];
    n++;
  }
  assert.ok(n > 0, `"mudança" understood: ${cell}`);
}

export const pathLines = (list) => (list ?? []).map((s) => `${s.path}:${s.line}`);
const get = (obj, path) => path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);

// "esperado: `--mutate`" / "esperado: Stryker" cell against the fake's calls.
export function expectMutate(ctx, cell) {
  const text = String(cell).trim();
  const calls = strykerCalls(ctx.root);
  if (/(^|Stryker )não chamado$/.test(text)) {
    assert.deepEqual(calls.map(mutateArg), [], 'Stryker is not called');
    return;
  }
  const some = /(\d+) linhas, todas dentro de `([^`]+)`/.exec(text);
  if (some) {
    assert.equal(calls.length, 1, `one Stryker call: ${JSON.stringify(calls.map(mutateArg))}`);
    const got = linesOf(mutateArg(calls[0]).split(','));
    assert.equal(got.length, Number(some[1]), `lines handed to Stryker: ${got.join(',')}`);
    const inside = new Set(linesOf([some[2]]));
    assert.ok(
      got.every((l) => inside.has(l)),
      `every line inside ${some[2]}: ${got.join(',')}`
    );
    ctx.drawn = got;
    return;
  }
  const exact = /^(?:chamado com )?`([^`]+)`$/.exec(text);
  assert.ok(exact, `"--mutate" cell understood: ${cell}`);
  assert.deepEqual(calls.map(mutateArg), [exact[1]], 'the --mutate Stryker receives');
}

// "esperado: modo" / "esperado: resultado" cell against the output JSON.
export function expectResult(ctx, cell, res) {
  const text = String(cell);
  const out = res.json;
  assert.ok(out, `the run prints JSON: ${res.stderr}${res.stdout}`);
  let n = 0;
  for (const m of text.matchAll(/`(fullRun|incremental|incremental\.reset|packages)` = `([^`]+)`/g)) {
    const want = JSON.parse(m[2].replace('<tree de a>', ctx.trees.a ?? '<no tree a>'));
    assert.deepEqual(get(out, m[1]), want, `${m[1]}: ${JSON.stringify(get(out, m[1]))}`);
    n++;
  }
  for (const m of text.matchAll(/`incremental` com `remutated` (\d+)(?: e `carried` (\d+))?/g)) {
    assert.equal(out.incremental?.remutated, Number(m[1]), `incremental.remutated: ${JSON.stringify(out.incremental)} fullRun ${JSON.stringify(out.fullRun)}`);
    if (m[2] !== undefined) assert.equal(out.incremental?.carried, Number(m[2]), `incremental.carried: ${JSON.stringify(out.incremental)}`);
    n++;
  }
  for (const m of text.matchAll(/`(warnings|justified|unjustified)` com `([^`]+)`/g)) {
    assert.ok(pathLines(out[m[1]]).includes(m[2]), `${m[1]} holds ${m[2]}: ${JSON.stringify(pathLines(out[m[1]]))}`);
    n++;
  }
  for (const m of text.matchAll(/`(warnings|justified|unjustified)` = `\[\]`/g)) {
    assert.deepEqual(pathLines(out[m[1]]), [], `${m[1]} is empty`);
    n++;
  }
  for (const m of text.matchAll(/`errors` com `([^`]+)`/g)) {
    assert.ok(JSON.stringify(out.errors ?? []).includes(m[1]), `errors cite ${m[1]}: ${JSON.stringify(out.errors)}`);
    n++;
  }
  if (/`note` presente/.test(text)) {
    assert.ok(out.note, 'the output ends in a note');
    n++;
  }
  for (const m of text.matchAll(/sem `(fullRun|incremental)`/g)) {
    assert.ok(!(m[1] in out), `no ${m[1]} in the output`);
    n++;
  }
  const left = /as (\d+) linhas reescritas não sorteadas no `leftOut` da marca/.exec(text);
  if (left) {
    const drawn = new Set(ctx.drawn ?? []);
    const notDrawn = (ctx.rewritten ?? []).map((l) => `${ctx.rel}:${l}`).filter((l) => !drawn.has(l));
    assert.equal(notDrawn.length, Number(left[1]), `rewritten lines not drawn: ${notDrawn.length}`);
    const m = markJson(ctx.root);
    assert.ok(m, 'the mark is on disk');
    const leftOut = new Set(linesOf(m.leftOut));
    assert.ok(
      notDrawn.every((l) => leftOut.has(l)),
      `every rewritten line not drawn is in the mark's leftOut: ${JSON.stringify(m.leftOut)}`
    );
    n++;
  }
  assert.ok(n > 0, `result cell understood: ${cell}`);
  // AC-7: an output that reaches the plan carries exactly one of the two.
  if (/`(fullRun|incremental)(\.reset)?` (=|com)/.test(text)) {
    assert.ok(('fullRun' in out) !== ('incremental' in out), `exactly one of fullRun / incremental: ${Object.keys(out).join(',')}`);
  }
}

// Builds the scenario of an AC-7/AC-8 row: item, record, change.
export function scenario(row) {
  const prev = row['registro anterior'];
  const ctx = newItem({ file: /registro \(r\)/.test(prev) ? 'r' : 'a' });
  applyRecord(ctx, prev);
  applyChange(ctx, row['mudança desde o registro']);
  return ctx;
}

export const runPending = (ctx, spec) => gateMutate(ctx.root, ['--pending', ...ctx.flags], { spec: { server: spec }, env: ctx.env });

export { existsSync, readFileSync, writeFileSync, rmSync, join };
