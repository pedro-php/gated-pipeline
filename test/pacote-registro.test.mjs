// Fix hooks-pacote-contracts — the one registry of packages (`packages.mjs`)
// and every pure planner that reads it: path class, packages touched, the
// mechanic plan, lenses, risk axes, red-check groups, the mutation plan and
// the post-merge plan. The approved example rows are the cases (specRows);
// each fixture is built from the row's own prose (see `applyFixture`).
// Run: node --test .claude/hooks/pacote-registro.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  existsSync,
  rmSync,
  symlinkSync,
  chmodSync,
  readdirSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, relative, isAbsolute, basename } from 'node:path';
import { fileURLToPath } from 'node:url';

import { loadPackages, packagesTouched, registryFact, commandArgv } from './packages.mjs';
import { classifyPath } from './state.mjs';
import { planCommands, lensesFor } from './gate-mechanic.mjs';
import { riskAxes } from './risk-paths.mjs';
import { planRuns } from './red-check.mjs';
import { planMutation } from './gate-mutate.mjs';
import { postMergePlan } from './merge-approved.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
const HOOKS = dirname(fileURLToPath(import.meta.url));

const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});
const tempRoot = (prefix = 'pkg-reg-') => {
  const root = mkdtempSync(join(tmpdir(), prefix));
  temps.push(root);
  return root;
};

// ------------------------------------------------------------------ row text

// `x` → x; a cell whose whole content is one code span.
const code = (s) => {
  const m = /^`([^`]*)`/.exec(String(s).trim());
  return m ? m[1] : String(s).trim();
};
// Every code span of a cell, in order.
const spans = (s) => [...String(s).matchAll(/`([^`]*)`/g)].map((m) => m[1]);
// A code span read as JSON when it is JSON, else as text (`null` → null, `npm …` → 'npm …').
const value = (s) => {
  const raw = code(s);
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
};
// The code spans of a cell that are not denied by a "sem " right before them.
const spansNotDenied = (s) => [...String(s).matchAll(/(sem )?`([^`]*)`/g)].filter((m) => !m[1]).map((m) => m[2]);
// Every path a cell names: a span holding a JSON array counts as its elements.
const paths = (s) =>
  spans(s).flatMap((x) => {
    try {
      const v = JSON.parse(x);
      return Array.isArray(v) ? v.map(String) : [x];
    } catch {
      return [x];
    }
  });
// Split at top level (never inside a code span) on any of `seps`.
function splitTop(text, seps) {
  const out = [];
  let cur = '';
  let inCode = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '`') inCode = !inCode;
    const sep = !inCode && seps.find((s) => text.startsWith(s, i));
    if (sep) {
      out.push(cur);
      cur = '';
      i += sep.length - 1;
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out.map((s) => s.trim()).filter(Boolean);
}

// ------------------------------------------------------------------ fixtures

const APPS = ['server', 'socket', 'frontend'];

// A package of packages/<name>/ as the rows describe it: every script the
// registry derives a command from, a Stryker config; the rows' own names say
// when one is missing (`semtipo`: no typecheck script; `semstryker`: no config).
function defaultModel(dir) {
  const name = basename(dir);
  const scripts = { lint: 'eslint src', build: 'tsc', typecheck: 'tsc --noEmit', test: 'jest' };
  if (name.includes('semtipo')) delete scripts.typecheck;
  return {
    name: `@acme/${name}`,
    scripts,
    deps: { dependencies: {}, devDependencies: {}, peerDependencies: {} },
    stryker: !name.includes('semstryker'),
    raw: null,
    nodeModules: false,
  };
}
const appModel = (dir) => ({
  name: dir,
  scripts: {},
  deps: { dependencies: {}, devDependencies: {}, peerDependencies: {} },
  stryker: false,
  raw: null,
  nodeModules: false,
});

function newFixture(prefix) {
  return { root: tempRoot(prefix), models: new Map() };
}
function model(fx, dir) {
  if (!fx.models.has(dir)) fx.models.set(dir, dir.startsWith('packages/') ? defaultModel(dir) : appModel(dir));
  return fx.models.get(dir);
}
function put(root, rel, text) {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
}
const pkgDirOfPath = (p) => {
  const m = /^(packages\/[^/]+)/.exec(p) ?? /^(server|socket|frontend|landing)(?:\/|$)/.exec(p);
  return m ? m[1] : null;
};
const depName = (providerDir) => `@acme/${basename(providerDir)}`;

// Modifiers written in parentheses after a path: `(sem script `typecheck`)`,
// `(sem `stryker.config.mjs`)`, `(scripts `lint` e `lint:ci`)`, `(sem `package.json`)`.
function applyModifiers(fx, dir, text) {
  if (!dir || !dir.startsWith('packages/')) return;
  if (/sem `package\.json`/.test(text)) return;
  const m = model(fx, dir);
  const noScript = /sem script `([^`]+)`/.exec(text);
  if (noScript) delete m.scripts[noScript[1]];
  if (/sem `stryker\.config\.mjs`/.test(text)) m.stryker = false;
  const scripts = /\(scripts ([^)]*)\)/.exec(text);
  if (scripts) for (const s of spans(scripts[1])) m.scripts[s] = `echo ${s}`;
}

// One clause of a fixture cell, in the vocabulary the rows use.
function applyClause(fx, clause) {
  const { root } = fx;
  const text = clause.replaceAll('<raiz do repo>', root);
  if (/os três apps/.test(text)) {
    for (const a of APPS) mkdirSync(join(root, a), { recursive: true });
    return;
  }
  const consume = /^((?:`[^`]+`(?:\s+e\s+)?)+)\s+consom(?:e|em)\s*((?:`[^`]+`(?:\s+e\s+)?)*)$/.exec(text);
  if (consume) {
    const consumers = spans(consume[1]);
    const providers = spans(consume[2]);
    // "`server` consome" with no provider named: the changed package of the row.
    const targets = providers.length ? providers : [fx.defaultProvider ?? 'packages/contracts'];
    for (const p of targets) {
      model(fx, p);
      for (const c of consumers) {
        model(fx, c).deps.dependencies[depName(p)] = `file:${relative(join(root, c), join(root, p))}`;
      }
    }
    return;
  }
  if (/não depende de/.test(text)) return;
  const link = /^symlink `([^`]+)` → `([^`]+)`/.exec(text);
  if (link) {
    mkdirSync(dirname(join(root, link[1])), { recursive: true });
    symlinkSync(join(root, link[2]), join(root, link[1]), 'dir');
    return;
  }
  const plain = /arquivo comum `([^`]+)`/.exec(text);
  if (plain) {
    put(root, plain[1], 'x\n');
    return;
  }
  if (/node_modules/.test(text)) {
    if (/^sem\b/.test(text)) return;
    const named = spans(text).find((s) => s.endsWith('/node_modules'));
    fx.nodeModules = named ? [dirname(named)] : 'all';
    return;
  }
  const raw = /^`([^`]+)` com conteúdo `([^`]*)`/.exec(text);
  if (raw) {
    const dir = pkgDirOfPath(raw[1]);
    if (raw[1].endsWith('package.json') && dir && dirname(raw[1]) === dir) model(fx, dir).raw = raw[2];
    else put(root, raw[1], raw[2]);
    return;
  }
  // `server` `dependencies`: `"@acme/contracts": "file:../packages/contracts"`
  // `packages/alfa/package.json` com `dependencies` `"@acme/contracts": "file:../contracts"`
  const dep = /^`([^`]+)`(?: com)? `(dependencies|devDependencies|peerDependencies)`:? `"([^"]+)": "([^"]*)"`/.exec(text);
  if (dep) {
    const dir = dep[1].endsWith('package.json') ? dirname(dep[1]) : dep[1];
    model(fx, dir).deps[dep[2]][dep[3]] = dep[4];
    return;
  }
  // `packages/alfa` com `file:../contracts`
  const fileDep = /^`([^`]+)` com `(file:[^`]+)`/.exec(text);
  if (fileDep) {
    model(fx, fileDep[1]).deps.dependencies[depName(fileDep[2].replace(/^file:/, ''))] = fileDep[2];
    return;
  }
  if (/^(sem|nenhum|nenhuma|registro sem problema)\b/.test(text) || /não existe|apagado/.test(text)) return;
  for (const s of spansNotDenied(text)) {
    if (s.endsWith('/')) mkdirSync(join(root, s), { recursive: true });
    else if (s.endsWith('package.json')) model(fx, dirname(s));
    else if (/^packages\/[^/]+$/.test(s) || APPS.includes(s)) model(fx, s);
    else if (/\.[a-z]+$|\/[^/.]+$/i.test(s)) put(root, s, 'export const a = 1;\n');
  }
  if (/\(/.test(text)) applyModifiers(fx, pkgDirOfPath(spans(text)[0] ?? ''), text);
}

function applyFixture(fx, cell) {
  for (const part of splitTop(String(cell), ['; ', ', '])) {
    // "`a` com `file:x` e `b` com `file:y`" is two clauses; a "consome" clause is one.
    const pieces = !/consom/.test(part) && /com `file:/.test(part) ? splitTop(part, [' e ']) : [part];
    for (const p of pieces) applyClause(fx, p);
  }
  return fx;
}

function flush(fx) {
  for (const [dir, m] of fx.models) {
    mkdirSync(join(fx.root, dir), { recursive: true });
    if (m.raw !== null) {
      writeFileSync(join(fx.root, dir, 'package.json'), m.raw);
      continue;
    }
    const pkg = { name: m.name, version: '0.0.1', private: true, scripts: m.scripts };
    for (const [kind, deps] of Object.entries(m.deps)) if (Object.keys(deps).length) pkg[kind] = deps;
    writeFileSync(join(fx.root, dir, 'package.json'), JSON.stringify(pkg, null, 2) + '\n');
    if (m.stryker) writeFileSync(join(fx.root, dir, 'stryker.config.mjs'), 'export default {};\n');
  }
  const nm = fx.nodeModules === 'all' ? [...fx.models.keys()] : fx.nodeModules ?? [];
  for (const dir of nm) mkdirSync(join(fx.root, dir, 'node_modules'), { recursive: true });
  return fx.root;
}

// A fixture with every packages/<x> the cells name registered (defaults) — a
// cell that says "(sem `package.json`)" registers nothing — plus `register`.
function fixtureFrom(cells, { prefix, register = [] } = {}) {
  const fx = newFixture(prefix);
  for (const cell of cells) {
    if (/sem `package\.json`/.test(cell)) continue;
    for (const p of paths(cell)) {
      const dir = pkgDirOfPath(p);
      if (dir && dir.startsWith('packages/')) {
        model(fx, dir);
        applyModifiers(fx, dir, cell);
      }
    }
  }
  for (const dir of register) model(fx, dir);
  return fx;
}
const registryOf = (root) => loadPackages(root).entries;

// ------------------------------------------------------------------- AC-1

// These rows predate the landing: each expected list ends in the old closed app
// set (APPS). Fix landing-no-registro AC-1.m declares the app order (landing
// after frontend) and AC-1.n declares it even with no `landing/` on disk, so the
// app tail every row expects is the declared order read from that row.
const DECLARED_APPS = code(specRows('landing-no-registro', 'AC-1').find((r) => r.ex === 'm')['esperado']).split(/,\s*/);
// Fix gate-roda-go-submodulo AC-1 then adds the static `gateway-go` entry
// (present whether or not `gateway-go/` exists on disk), declared after the
// apps; its id is the package every row of that AC expects for a submodule path.
const STATIC_GO = code(specRows('gate-roda-go-submodulo', 'AC-1').find((r) => r.ex === 'a')['esperado: pacote']);
// Feature mobile-expo-fundacao AC-1.p then declares the full app order with
// `mobile` right after `landing` and the static Go entry last; the tail every
// row expects is that order, which must extend the two earlier declarations.
const APP_ORDER = code(specRows('mobile-expo-fundacao', 'AC-1').find((r) => r.ex === 'p')['esperado']).split(/,\s*/);
const declaredIds = (ids) => {
  assert.deepEqual(ids.slice(-APPS.length), APPS, 'the row ends in the old closed app set');
  assert.deepEqual(DECLARED_APPS.slice(0, APPS.length), APPS, 'the declared order keeps the old apps first');
  assert.deepEqual(APP_ORDER.slice(0, DECLARED_APPS.length), DECLARED_APPS, 'the app order keeps landing-no-registro first');
  assert.equal(APP_ORDER.at(-1), STATIC_GO, 'the static Go entry stays last');
  return [...ids, ...APP_ORDER.slice(APPS.length)];
};

const AC1 = specRows('hooks-pacote-contracts', 'AC-1');
for (const row of AC1) {
  test(`AC-1.${row.ex}: loadPackages lists the entries in registry order and every problem — ${row['fixture: o que existe no disco']}`, () => {
    const fx = applyFixture(newFixture('pkg-ac1-'), row['fixture: o que existe no disco']);
    const root = flush(fx);
    const reg = loadPackages(root);
    assert.deepEqual(reg.entries.map((e) => e.id), declaredIds(value(row['esperado: ids'])));
    assert.deepEqual(reg.problems, value(row['esperado: problemas']));
  });
}

// ------------------------------------------------------------------- AC-2

function field(entry, path) {
  return path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), entry);
}

const AC2 = specRows('hooks-pacote-contracts', 'AC-2');
for (const row of AC2) {
  test(`AC-2.${row.ex}: ${row.entrada} ${row.campo} is ${row['esperado']}`, () => {
    const id = code(row.entrada);
    const fx = newFixture('pkg-ac2-');
    if (id.startsWith('packages/')) {
      model(fx, id);
      applyModifiers(fx, id, row.entrada);
    }
    const root = flush(fx);
    const entry = registryOf(root).find((e) => e.id === id);
    assert.ok(entry, `no entry ${id}`);
    assert.deepEqual(field(entry, code(row.campo)), value(row['esperado']));
  });
}

// ------------------------------------------------------------------- AC-3

const AC3 = specRows('hooks-pacote-contracts', 'AC-3');
const AC3_COL = 'fixture: dependências declaradas';
for (const row of AC3) {
  test(`AC-3.${row.ex}: consumers of ${row['pacote consultado']} — ${row[AC3_COL]}`, () => {
    // "a + …": the fixture of row a, plus the rest.
    const cell = row[AC3_COL].replace(/^([a-z]+) \+ /, (_, ex) => `${AC3.find((r) => r.ex === ex)[AC3_COL]}; `);
    const asked = code(row['pacote consultado']);
    const fx = newFixture('pkg-ac3-');
    model(fx, 'packages/contracts');
    model(fx, asked);
    applyFixture(fx, cell);
    const root = flush(fx);
    const entry = registryOf(root).find((e) => e.id === asked);
    assert.ok(entry, `no entry ${asked}`);
    assert.deepEqual(entry.consumers, value(row['esperado']));
  });
}

// ------------------------------------------------------------------- AC-4

const AC4 = specRows('hooks-pacote-contracts', 'AC-4');
for (const row of AC4) {
  test(`AC-4.${row.ex}: classifyPath(${row.caminho}) is ${row['esperado']}`, () => {
    const root = tempRoot('pkg-ac4-');
    const path = code(row.caminho).replaceAll('<raiz do repo>', root);
    assert.equal(classifyPath(root, path), value(row['esperado']));
  });
}

// ------------------------------------------------------------------- AC-7

const AC7 = specRows('hooks-pacote-contracts', 'AC-7');
for (const row of AC7) {
  test(`AC-7.${row.ex}: packagesTouched(${row.arquivos}) ${row.registro}`, () => {
    const fx = newFixture('pkg-ac7-');
    // "com `x`" / "só `x`": x is registered; "sem `x`": it is not.
    if (!/^sem\b/.test(row.registro.trim())) for (const s of spans(row.registro)) model(fx, s);
    const root = flush(fx);
    assert.deepEqual(packagesTouched(value(row.arquivos), registryOf(root)), value(row['esperado']));
  });
}

// ------------------------------------------------------------------- AC-8

// Fix interview-minors AC-15 then plans, right after every `hooks` `node --test`
// command, the node-24 comparison command (once). These rows predate it, so the
// expected list is the row's list with that command (read from AC-15.a, which
// pairs it with the `all` hooks command) inserted after each `node --test` hooks one.
const NODE24_ROW = spans(specRows('interview-minors', 'AC-15').find((r) => r.ex === 'a')['esperado: comandos `hooks`, em ordem']);
const HOOKS_TEST = /^node --test \.claude\/hooks\//;
const NODE24_GATE = NODE24_ROW[1];
const withNode24Gate = (cmds) => {
  assert.equal(NODE24_ROW.length, 2, 'AC-15.a plans the hooks test then the gate command');
  assert.match(NODE24_ROW[0], HOOKS_TEST, 'AC-15.a starts with the hooks node --test command');
  return cmds.flatMap((c) => (HOOKS_TEST.test(c) ? [c, NODE24_GATE] : [c]));
};

const AC8 = specRows('hooks-pacote-contracts', 'AC-8');
for (const row of AC8) {
  test(`AC-8.${row.ex}: planCommands ${row.escopo} ${row['arquivos alterados']} — consumo: ${row['consumo (fixture)']}`, () => {
    const fx = fixtureFrom([row['arquivos alterados'], row['consumo (fixture)']], { prefix: 'pkg-ac8-' });
    applyFixture(fx, row['consumo (fixture)']);
    const root = flush(fx);
    const registry = registryOf(root);
    const files = value(row['arquivos alterados'].replace(/\s*\(.*\)\s*$/, ''));
    const packages = packagesTouched(files, registry);
    const plan = planCommands({ packages, scope: code(row.escopo), tests: value(row['testes do item']), files, registry, root });
    assert.deepEqual(plan.map((c) => c.cmd), withNode24Gate(value(row['esperado: comandos'])));
  });
}

// ------------------------------------------------------------------- AC-9

const AC9 = specRows('hooks-pacote-contracts', 'AC-9');
for (const row of AC9) {
  test(`AC-9.${row.ex}: lensesFor ${row.arquivos} ${row.eixos} ${row.tier}`, () => {
    const root = flush(fixtureFrom([row.arquivos], { prefix: 'pkg-ac9-' }));
    const lenses = lensesFor({ axes: value(row.eixos), files: value(row.arquivos), tier: code(row.tier), registry: registryOf(root) });
    assert.deepEqual(lenses, value(row['esperado']));
  });
}

// ------------------------------------------------------------------ AC-10

const AC10 = specRows('hooks-pacote-contracts', 'AC-10');
for (const row of AC10) {
  test(`AC-10.${row.ex}: riskAxes ${row.arquivo} with ${row['conteúdo']}`, () => {
    const root = flush(fixtureFrom([row.arquivo], { prefix: 'pkg-ac10-', register: ['packages/contracts'] }));
    const file = code(row.arquivo);
    const content = code(row['conteúdo']);
    const axes = riskAxes([file], (f) => (f === file ? content : ''), registryOf(root));
    assert.deepEqual(axes, value(row['esperado']));
  });
}

// ------------------------------------------------------------------ AC-11

// A stand-in `npx`: logs where and how it ran, writes an empty JSON result
// where the runner was told to, exits 0.
function fakeNpx(dir, log) {
  const file = join(dir, 'npx');
  writeFileSync(
    file,
    [
      `#!${process.execPath}`,
      "const { appendFileSync, writeFileSync } = require('node:fs');",
      'const args = process.argv.slice(2);',
      `appendFileSync(${JSON.stringify(log)}, JSON.stringify({ cwd: process.cwd(), args, nodeOptions: process.env.NODE_OPTIONS ?? '', execArgv: process.execArgv }) + '\\n');`,
      "const out = args.find((a) => a.startsWith('--outputFile='));",
      "if (out) writeFileSync(out.slice('--outputFile='.length), JSON.stringify({ numFailedTests: 0, numTotalTests: 0, testResults: [] }));",
      '',
    ].join('\n'),
  );
  chmodSync(file, 0o755);
}

function runItemTestsLogged(root, files) {
  const bin = tempRoot('pkg-ac11-bin-');
  const log = join(bin, 'npx.log');
  fakeNpx(bin, log);
  put(
    root,
    'run-item-tests.mjs',
    [
      "import { runItemTests } from './.claude/hooks/red-check.mjs';",
      'await runItemTests(process.cwd(), JSON.parse(process.argv[2]));',
      '',
    ].join('\n'),
  );
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}` };
  delete env.NODE_TEST_CONTEXT;
  delete env.NODE_OPTIONS;
  const r = spawnSync(process.execPath, ['run-item-tests.mjs', JSON.stringify(files)], { cwd: root, env, encoding: 'utf8', timeout: 120_000 });
  const calls = existsSync(log)
    ? readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
    : [];
  return { status: r.status, calls };
}

// Every sibling module red-check may import, copied whole (the fixture is its own repo).
function copyHooks(root) {
  mkdirSync(join(root, '.claude', 'hooks'), { recursive: true });
  for (const f of readdirSync(HOOKS)) {
    if (f.endsWith('.mjs') && !f.endsWith('.test.mjs')) writeFileSync(join(root, '.claude', 'hooks', f), readFileSync(join(HOOKS, f)));
  }
}

const AC11 = specRows('hooks-pacote-contracts', 'AC-11');
const VM = '--experimental-vm-modules';
for (const row of AC11) {
  test(`AC-11.${row.ex}: ${row['arquivo de teste']} → group ${row['esperado: grupo']}, command ${row['esperado: comando no diretório do grupo']}`, () => {
    const fx = fixtureFrom([row['arquivo de teste']], { prefix: 'pkg-ac11-', register: ['packages/contracts'] });
    for (const a of APPS) model(fx, a);
    const root = flush(fx);
    copyHooks(root);
    const file = code(row['arquivo de teste']);
    put(root, file, "it('a', () => {});\n");
    const registry = registryOf(root);

    const groups = planRuns([file], registry);
    const holding = Object.entries(groups).filter(([, fs]) => fs.includes(file)).map(([g]) => g);
    const group = row['esperado: grupo'] === 'nenhum' ? [] : [code(row['esperado: grupo'])];
    assert.deepEqual(holding, group, `planRuns groups: ${JSON.stringify(groups)}`);

    const { calls } = runItemTestsLogged(root, [file]);
    const expected = row['esperado: comando no diretório do grupo'];
    if (expected === 'nenhum') {
      assert.deepEqual(calls.map((c) => c.args.join(' ')), [], 'no npx run for this file');
    } else {
      const want = code(expected).split(' ');
      assert.equal(calls.length, 1, `one npx run: ${JSON.stringify(calls.map((c) => c.args))}`);
      const [call] = calls;
      assert.equal(call.cwd, join(root, group[0]), 'runs in the directory of its group');
      assert.equal(want[0], 'npx');
      assert.equal(call.args.length, want.length - 1, `argv: ${JSON.stringify(call.args)}`);
      want.slice(1).forEach((tok, i) => {
        if (tok.includes('<saída>')) assert.match(call.args[i], new RegExp(`^${tok.replace('<saída>', '.+').replace(/[?]/g, '\\?')}$`));
        else assert.equal(call.args[i], tok);
      });
    }
    const vm = calls.some((c) => c.nodeOptions.includes(VM) || c.execArgv.includes(VM) || c.args.includes(VM));
    assert.equal(vm, row['esperado: `--experimental-vm-modules`'] === 'sim');
  });
}

// ------------------------------------------------------------------ AC-12

const AC12 = specRows('hooks-pacote-contracts', 'AC-12');
for (const row of AC12) {
  test(`AC-12.${row.ex}: planMutation ${row.arquivo} (${row.classe}, ${row.faixas})`, () => {
    const root = flush(fixtureFrom([row.arquivo], { prefix: 'pkg-ac12-', register: ['packages/contracts'] }));
    const path = code(row.arquivo);
    const plan = planMutation([{ path, class: code(row.classe), status: 'modified', ranges: value(row.faixas) }], registryOf(root));
    assert.deepEqual(plan.packages, value(row['esperado: plano']));
    assert.deepEqual(plan.notMutated, value(row['esperado: `notMutated`']));
  });
}

// ------------------------------------------------------------------ AC-17

const AC17 = specRows('hooks-pacote-contracts', 'AC-17');
for (const row of AC17) {
  test(`AC-17.${row.ex}: postMergePlan ${row['arquivos mergeados']} — ${row.fixture}`, () => {
    const files = value(row['arquivos mergeados']);
    const fx = fixtureFrom([row['arquivos mergeados']], { prefix: 'pkg-ac17-' });
    fx.defaultProvider = files.map(pkgDirOfPath).find((d) => d?.startsWith('packages/')) ?? 'packages/contracts';
    applyFixture(fx, row.fixture);
    const root = flush(fx);
    // These rows predate mobile-expo-fundacao AC-14 (an app with no
    // `node_modules` gets `ci` first) and pin the plan of a checkout that has
    // every merged app installed (AC-14.b/d); a row naming `node_modules`
    // states it itself.
    if (!/node_modules/.test(row.fixture)) {
      for (const dir of new Set(files.map(pkgDirOfPath))) {
        if (dir && !dir.startsWith('packages/')) mkdirSync(join(root, dir, 'node_modules'), { recursive: true });
      }
    }
    const exists = (p) => existsSync(isAbsolute(p) ? p : join(root, p));
    const plan = postMergePlan(files, { registry: registryOf(root), exists });
    assert.deepEqual(plan, value(row['esperado']));
  });
}

// ------------------------------------------------------------------ AC-25

const AC25 = specRows('hooks-pacote-contracts', 'AC-25');
for (const row of AC25) {
  test(`AC-25.${row.ex}: registryFact ${row['arquivos do diff']} — ${row.fixture}`, () => {
    const files = value(row['arquivos do diff']);
    const fx = newFixture('pkg-ac25-');
    applyFixture(fx, row.fixture);
    // The diff's files are on disk unless the row says they were deleted.
    if (!/apagado|não existe/.test(row.fixture)) for (const f of files) put(fx.root, f, 'export const a = 1;\n');
    const root = flush(fx);
    assert.equal(registryFact(root, files), code(row['esperado']));
  });
}

// ------------------------------------------------------------------ AC-27

const AC27 = specRows('hooks-pacote-contracts', 'AC-27');
for (const row of AC27) {
  test(`AC-27.${row.ex}: commandArgv(${row.comando}) → ${row['esperado']}`, () => {
    const cmd = value(row.comando);
    if (/^erro /.test(row['esperado'])) {
      let err = null;
      try {
        commandArgv(cmd);
      } catch (e) {
        err = e;
      }
      assert.ok(err, 'commandArgv must refuse the command');
      assert.match(String(err.message), new RegExp(code(row['esperado'].replace(/^erro /, ''))));
    } else {
      assert.deepEqual(commandArgv(cmd), value(row['esperado']));
    }
  });
}

// ------------------------------------------------------------------ rules

// A small seeded generator (the hook suite has no fast-check): every run
// explores the same cases, so a failure names a reproducible seed.
function rng(seed) {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 0x100000000;
  };
}
const pick = (r, list) => list[Math.floor(r() * list.length)];
const subset = (r, list, p = 0.5) => list.filter(() => r() < p);

// Writes a registry fixture: `pkgs` = names under packages/, `edges` = [from, to, kind, spec?].
function registryFixture({ pkgs, edges, apps = APPS }) {
  const fx = newFixture('pkg-rule-');
  for (const a of apps) model(fx, a);
  for (const p of pkgs) model(fx, `packages/${p}`);
  for (const [from, to, kind, scheme = 'file:'] of edges) {
    const target = scheme === 'file:' || scheme === 'link:' ? `${scheme}${relative(join(fx.root, from), join(fx.root, to))}` : scheme;
    model(fx, from).deps[kind][`${depName(to)}-${kind}`] = target;
  }
  return flush(fx);
}

test('R-3: consumers(p) is the transitive closure of counting file: edges, ends on cycles, never holds p, in registry order', { timeout: 120_000 }, () => {
  const names = ['alfa', 'beta', 'gama', 'delta'];
  for (let seed = 1; seed <= 40; seed++) {
    const r = rng(seed);
    const pkgs = subset(r, names, 0.7);
    if (!pkgs.length) pkgs.push('alfa');
    const nodes = [...pkgs.map((p) => `packages/${p}`), ...APPS];
    const edges = [];
    for (const from of nodes) {
      for (const to of nodes) {
        if (from === to || r() > 0.3) continue;
        const kind = pick(r, ['dependencies', 'devDependencies', 'peerDependencies']);
        const scheme = pick(r, ['file:', 'file:', 'file:', 'link:', 'workspace:*']);
        edges.push([from, to, kind, scheme]);
      }
    }
    const counting = edges.filter(([, , kind, scheme]) => kind !== 'peerDependencies' && scheme === 'file:');
    const root = registryFixture({ pkgs, edges });
    const entries = loadPackages(root).entries;
    for (const p of entries) {
      const reach = new Set();
      const stack = [p.id];
      while (stack.length) {
        const cur = stack.pop();
        for (const [from, to] of counting) if (to === cur && !reach.has(from)) (reach.add(from), stack.push(from));
      }
      reach.delete(p.id);
      const expected = entries.map((e) => e.id).filter((id) => reach.has(id));
      assert.deepEqual(p.consumers, expected, `seed ${seed}: consumers(${p.id}) with edges ${JSON.stringify(edges)}`);
      assert.ok(!p.consumers.includes(p.id), `seed ${seed}: ${p.id} ∉ consumers(${p.id})`);
    }
  }
});

test('R-7: packages/<n> with a valid package.json is an entry iff n matches ^[a-z0-9-]+$, else a `nome de pacote inválido` problem', () => {
  const alphabet = ['a', 'z', '0', '9', '-', 'A', 'Z', '_', '.', ' ', ';', 'ç', 'é', 'm'];
  for (let seed = 1; seed <= 60; seed++) {
    const r = rng(seed * 7919);
    const len = 1 + Math.floor(r() * 6);
    let n = Array.from({ length: len }, () => pick(r, alphabet)).join('');
    if (n === '.' || n === '..' || n.trim() !== n) n = `x${n.trim()}x`;
    const fx = newFixture('pkg-r7-');
    for (const a of APPS) mkdirSync(join(fx.root, a), { recursive: true });
    put(fx.root, `packages/${n}/package.json`, JSON.stringify({ name: 'x', version: '0.0.1', scripts: { test: 'jest' } }));
    const reg = loadPackages(fx.root);
    const id = `packages/${n}`;
    const valid = /^[a-z0-9-]+$/.test(n);
    assert.equal(reg.entries.some((e) => e.id === id), valid, `seed ${seed}: ${JSON.stringify(n)} is an entry iff valid`);
    if (!valid) assert.ok(reg.problems.includes(`nome de pacote inválido: ${id}`), `seed ${seed}: ${JSON.stringify(reg.problems)}`);
  }
});

const POOL = [
  'server/src/a.ts',
  'server/src/a.spec.ts',
  'server/src/chat/ingestion.service.ts',
  'server/prisma/schema.prisma',
  'server/src/realtime/g.ts',
  'server/src/x.repository.ts',
  'server/src/x.repository.db-spec.ts',
  'server/src/custos/c.ts',
  'server/package.json',
  'socket/src/a.ts',
  'socket/src/a.spec.ts',
  'frontend/src/a.tsx',
  'frontend/src/a.test.tsx',
  'frontend/src/test-utils/r.tsx',
  'docs/knowledge/x.md',
  'docs/x.md',
  'e2e/tests/a.spec.ts',
  '.claude/hooks/a.mjs',
  '.claude/hooks/a.test.mjs',
  'shared/perms.json',
  'scripts/x.mjs',
  'landing/src/a.ts',
];
const CONTENTS = ['export const a = 1;', 'const x = contaId;', "@RequirePerm('x')", 'setInterval(() => {}, 1);'];
const isTestPath = (p) => /\.(spec|test|db-spec)\.[cm]?[jt]sx?$|^e2e\//.test(p);

test('R-2: extra packages under packages/ change nothing for a diff with no path under packages/', { timeout: 300_000 }, () => {
  const base = registryFixture({ pkgs: [], edges: [] });
  const E = loadPackages(base).entries;
  for (let seed = 1; seed <= 25; seed++) {
    const r = rng(seed * 104729);
    const extras = subset(r, ['alfa', 'beta', 'contracts', 'zeta'], 0.6);
    if (!extras.length) extras.push('contracts');
    const nodes = [...extras.map((p) => `packages/${p}`), ...APPS];
    const edges = [];
    for (const from of nodes) for (const to of extras.map((p) => `packages/${p}`)) if (from !== to && r() < 0.4) edges.push([from, to, 'dependencies']);
    const rootX = registryFixture({ pkgs: extras, edges });
    const EX = loadPackages(rootX).entries;
    const F = subset(r, POOL, 0.3);
    const content = Object.fromEntries(F.map((f) => [f, pick(r, CONTENTS)]));
    const read = (f) => content[f] ?? '';
    const scope = pick(r, ['specific', 'all']);
    const tests = F.filter(isTestPath);
    const at = `seed ${seed}, F=${JSON.stringify(F)}, extras=${JSON.stringify(extras)}`;
    for (const f of F) assert.equal(classifyPath(rootX, f), classifyPath(base, f), `classifyPath ${f} — ${at}`);
    const touched = packagesTouched(F, E);
    assert.deepEqual(packagesTouched(F, EX), touched, `packagesTouched — ${at}`);
    assert.deepEqual(
      planCommands({ packages: packagesTouched(F, EX), scope, tests, files: F, registry: EX }),
      planCommands({ packages: touched, scope, tests, files: F, registry: E }),
      `planCommands — ${at}`,
    );
    const axes = riskAxes(F, read, E);
    assert.deepEqual(riskAxes(F, read, EX), axes, `riskAxes — ${at}`);
    const tier = axes.length ? 'full' : 'reduced';
    assert.deepEqual(lensesFor({ axes, files: F, tier, registry: EX }), lensesFor({ axes, files: F, tier, registry: E }), `lensesFor — ${at}`);
    assert.deepEqual(planRuns(F, EX), planRuns(F, E), `planRuns — ${at}`);
    const entries = F.map((path) => ({ path, class: classifyPath(base, path), status: 'modified', ranges: [[1, 2]] }));
    assert.deepEqual(planMutation(entries, EX), planMutation(entries, E), `planMutation — ${at}`);
    const exists = () => true;
    assert.deepEqual(postMergePlan(F, { registry: EX, exists }), postMergePlan(F, { registry: E, exists }), `postMergePlan — ${at}`);
  }
});

test('R-4: a changed package and each of its consumers run their whole suite exactly once, the package before the consumer', { timeout: 300_000 }, () => {
  const names = ['alfa', 'beta', 'contracts', 'zeta'];
  for (let seed = 1; seed <= 25; seed++) {
    const r = rng(seed * 15485863);
    const pkgs = subset(r, names, 0.7);
    if (!pkgs.length) pkgs.push('contracts');
    // A random DAG: a node may only consume a package that comes earlier in `order`.
    const order = [...pkgs.map((p) => `packages/${p}`)].sort(() => r() - 0.5);
    const edges = [];
    order.forEach((to, i) => {
      for (const from of [...order.slice(i + 1), ...APPS]) if (r() < 0.4) edges.push([from, to, pick(r, ['dependencies', 'devDependencies'])]);
    });
    const root = registryFixture({ pkgs, edges });
    const registry = loadPackages(root).entries;
    const byId = Object.fromEntries(registry.map((e) => [e.id, e]));
    const p = byId[pick(r, order)];
    const extra = subset(r, ['server/src/a.ts', 'socket/src/a.ts', 'frontend/src/a.tsx', 'docs/knowledge/x.md'], 0.3);
    const files = [`${p.id}/src/a.ts`, ...extra];
    const scope = pick(r, ['specific', 'all']);
    const tests = [`${p.id}/src/a.spec.ts`, ...extra.filter(isTestPath)];
    const cmds = planCommands({ packages: packagesTouched(files, registry), scope, tests, files, registry }).map((c) => c.cmd);
    const at = `seed ${seed}: p=${p.id}, consumers=${JSON.stringify(p.consumers)}, scope=${scope}, plan=${JSON.stringify(cmds)}`;
    assert.equal(cmds.filter((c) => c === p.commands.test).length, 1, `${p.id} test once — ${at}`);
    const own = Object.values(p.commands).filter(Boolean);
    const lastOwn = Math.max(...own.map((c) => cmds.lastIndexOf(c)));
    for (const cid of p.consumers) {
      const c = byId[cid];
      assert.equal(cmds.filter((x) => x === c.commands.test).length, 1, `${cid} whole suite once — ${at}`);
      const firstOfC = Math.min(...Object.values(c.commands).filter(Boolean).map((x) => cmds.indexOf(x)).filter((i) => i >= 0));
      assert.ok(lastOwn < firstOfC, `every command of ${p.id} before the first of ${cid} — ${at}`);
    }
  }
});
