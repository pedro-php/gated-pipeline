// Fix landing-no-registro — the pipeline sees `landing/` like `frontend/`:
// the registry entry, packageDirOf, the path class (landing/public too), the
// stage guard, the mechanic plan, red-check groups, the mutation plan, the
// Interface search, the page facts, the post-merge plan and the risk axes.
// The approved example rows are the cases (specRows); each row's cells are read
// by a small interpreter, never copied here.
// Run: node --test .claude/hooks/landing-registro.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync, symlinkSync, readdirSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, isAbsolute, posix } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { loadPackages, packageDirOf, packagesTouched, entryOf } from './packages.mjs';
import { classifyPath } from './state.mjs';
import { planCommands } from './gate-mechanic.mjs';
import { planRuns } from './red-check.mjs';
import { planMutation } from './gate-mutate.mjs';
import { repoSearch, checkInterface } from './interface-check.mjs';
import { postMergePlan } from './merge-approved.mjs';
import { riskAxes, tierFor } from './risk-paths.mjs';
import { makeRepo, hook, write, wf, git, commitAll, featureDoc, planWithNodeOptionsGate } from './test-kit.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
const HOOKS = dirname(fileURLToPath(import.meta.url));
const REPO = join(HOOKS, '..', '..');

const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});
const tempRoot = (prefix = 'landing-reg-') => {
  const root = mkdtempSync(join(tmpdir(), prefix));
  temps.push(root);
  return root;
};
function put(root, rel, text) {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
}

// ------------------------------------------------------------------ row text

const spans = (s) => [...String(s).matchAll(/`([^`]*)`/g)].map((m) => m[1]);
const code = (s) => spans(s)[0] ?? String(s).trim();
const spansNotDenied = (s) => [...String(s).matchAll(/(sem )?`([^`]*)`/g)].filter((m) => !m[1]).map((m) => m[2]);
const parse = (raw) => {
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
};
const value = (s) => parse(code(s));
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
const field = (obj, path) => path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);
const matches = (matcher, p) => (typeof matcher === 'function' ? Boolean(matcher(p)) : matcher instanceof RegExp ? matcher.test(p) : false);

const repoRegistry = () => loadPackages(REPO).entries;
const landingEntry = (registry = repoRegistry()) => {
  const e = registry.find((x) => x.id === 'landing');
  assert.ok(e, `the registry has a landing entry: ${JSON.stringify(registry.map((x) => x.id))}`);
  return e;
};
const LANDING_CMD = /--prefix landing(\s|$)/;
const FRONTEND_CMD = /--prefix frontend(\s|$)/;

// ------------------------------------------------------------------- AC-1

// A root with the three other apps (dirs only), as the registry's own fixtures do.
function appsRoot(prefix) {
  const root = tempRoot(prefix);
  for (const a of ['server', 'socket', 'frontend']) mkdirSync(join(root, a), { recursive: true });
  return root;
}
const VALID_PKG = JSON.stringify({ name: '@acme/landing', version: '0.0.1', private: true, scripts: { lint: 'eslint src', build: 'tsc', typecheck: 'tsc --noEmit', test: 'jest' } });

for (const row of specRows('landing-no-registro', 'AC-1')) {
  test(`AC-1.${row.ex}: loadPackages landing entry — ${row.caso} → ${row['esperado']}`, () => {
    const caso = row.caso;
    const want = row['esperado'];
    if (/raiz sem diretório `landing\/`/.test(caso)) {
      const root = appsRoot('landing-ac1n-');
      const reg = loadPackages(root);
      assert.deepEqual(landingEntry(reg.entries), landingEntry(), 'the declared entry is the same with or without landing/ on disk');
      assert.deepEqual(reg.problems, []);
      return;
    }
    if (/`packages\/landing\/package\.json`/.test(caso)) {
      const root = appsRoot('landing-ac1o-');
      put(root, 'packages/landing/package.json', VALID_PKG);
      const entries = loadPackages(root).entries;
      const ids = entries.map((e) => e.id);
      for (const [id, kind] of [...want.matchAll(/`([^`]+)` \((\w+)\)/g)].map((m) => [m[1], m[2]])) {
        const hits = entries.filter((e) => e.id === id);
        assert.equal(hits.length, 1, `exactly one entry ${id}: ${JSON.stringify(ids)}`);
        assert.equal(hits[0].kind, kind, `${id} is a ${kind}`);
      }
      assert.equal(new Set(ids).size, ids.length, `distinct ids: ${JSON.stringify(ids)}`);
      return;
    }
    if (/ilegível/.test(caso)) {
      const root = appsRoot('landing-ac1p-');
      put(root, `${spans(caso)[0]}`, '{');
      const reg = loadPackages(root);
      assert.ok(reg.problems.includes(spans(want)[1]), `problems: ${JSON.stringify(reg.problems)}`);
      return;
    }
    if (/ordem dos ids de app/.test(caso)) {
      const apps = repoRegistry()
        .filter((e) => e.kind === 'app')
        .map((e) => e.id);
      // The app `mobile` was declared later, right after landing (mobile-expo-fundacao, AC-1);
      // this row's order still holds for the apps it names, with mobile appended.
      assert.deepEqual(apps, [...code(want).split(/,\s*/), 'mobile']);
      return;
    }
    const entry = landingEntry();
    if (/ contra /.test(caso)) {
      const [fieldName, ...paths] = spans(caso);
      const verdicts = want.split(/\s*·\s*/).map((v) => v.trim() === 'casa');
      assert.equal(paths.length, verdicts.length, 'one verdict per path');
      paths.forEach((p, i) => assert.equal(matches(entry[fieldName], p), verdicts[i], `${fieldName} vs ${p}`));
      return;
    }
    const fields = spans(caso);
    const values = want.trim() === 'lista vazia' ? [[]] : spans(want).map(parse);
    assert.equal(fields.length, values.length, 'one expected value per field');
    fields.forEach((f, i) => assert.deepEqual(field(entry, f), values[i], `landing.${f}`));
  });
}

// ------------------------------------------------------------------- AC-2

for (const row of specRows('landing-no-registro', 'AC-2')) {
  test(`AC-2.${row.ex}: packageDirOf(${row.path}) is ${row['esperado']}`, () => {
    assert.deepEqual(packageDirOf(code(row.path)), value(row['esperado']));
  });
}

// ------------------------------------------------------------------- AC-3

for (const row of specRows('landing-no-registro', 'AC-3')) {
  test(`AC-3.${row.ex}: classifyPath(${row.path}) is ${row['esperado']}`, () => {
    const root = tempRoot('landing-ac3-');
    assert.equal(classifyPath(root, code(row.path)), value(row['esperado']));
  });
}

// ------------------------------------------------------------------- AC-4

const DECISION = { negado: 'deny', permitido: 'allow' };
const STAGE_COL = 'estágio';
const PATH_COL = 'path escrito (Write)';
const contentFor = (p) => (/\.html$/.test(p) ? '<p>x</p>\n' : /\.(test|spec)\.[jt]sx?$/.test(p) ? "it('a', () => {});\n" : /\.json$/.test(p) ? '{}\n' : 'export const a = 1;\n');

for (const row of specRows('landing-no-registro', 'AC-4')) {
  test(`AC-4.${row.ex}: guard-stage in ${row[STAGE_COL]} — Write ${row[PATH_COL]} is ${row['esperado']}`, () => {
    const root = makeRepo();
    temps.push(root);
    write(root, '.claude/state/current.json', JSON.stringify({ item: 'x', slug: 'x', type: 'fix', stage: code(row[STAGE_COL]), touched: new Date().toISOString() }, null, 2));
    const target = code(row[PATH_COL]);
    assert.equal(existsSync(join(root, target)), false, 'a Write in the rows is of a new file');
    const r = hook(root, 'guard-stage.mjs', { tool_name: 'Write', tool_input: { file_path: join(root, target), content: contentFor(target) } });
    assert.equal(r.status, 0, `the hook runs: ${r.stderr}`);
    assert.equal(r.decision, DECISION[row['esperado'].trim()], `${row['esperado']} expected: ${r.reason}`);
  });
}

// ------------------------------------------------------------------- AC-5

const AC5_WANT = 'esperado: comandos da landing';
// "—" is none; "card em `docs/knowledge/`" is a card file under that directory.
const filesOf = (cell) => (cell.trim() === '—' ? [] : spans(cell).map((s) => (s.endsWith('/') ? `${s}card.md` : s)));

for (const row of specRows('landing-no-registro', 'AC-5')) {
  test(`AC-5.${row.ex}: planCommands packages ${row.packages} scope ${row.scope} tests ${row.tests} files ${row.arquivos} → ${row[AC5_WANT]}`, () => {
    const registry = repoRegistry();
    const tests = filesOf(row.tests);
    const files = [...tests, ...filesOf(row.arquivos)];
    const plan = planCommands({ packages: spans(row.packages), scope: code(row.scope), tests, files, registry });
    const cmds = plan.map((c) => c.cmd);
    const mine = cmds.filter((c) => LANDING_CMD.test(c));
    const want = row[AC5_WANT].trim();
    if (want === 'nenhum') {
      assert.deepEqual(mine, [], `plan: ${JSON.stringify(cmds)}`);
      return;
    }
    const landing = landingEntry(registry);
    if (/antes dos da landing/.test(want)) {
      const front = cmds.map((c, i) => (FRONTEND_CMD.test(c) ? i : -1)).filter((i) => i >= 0);
      const land = cmds.map((c, i) => (LANDING_CMD.test(c) ? i : -1)).filter((i) => i >= 0);
      assert.ok(front.length && land.length, `both packages planned: ${JSON.stringify(cmds)}`);
      assert.ok(Math.max(...front) < Math.min(...land), `frontend before landing: ${JSON.stringify(cmds)}`);
      const only = /testa só `([^`]+)`/.exec(want)[1];
      assert.deepEqual(
        mine.filter((c) => c.startsWith(landing.commands.test)),
        [`${landing.commands.test} -- ${only}`],
        `landing test command: ${JSON.stringify(mine)}`,
      );
      return;
    }
    const expected = splitTop(want, [', '])
      .filter((t) => t !== 'sem test')
      .map((t) => (t.startsWith('`') ? code(t) : landing.commands[t]));
    assert.deepEqual(mine, expected, `plan: ${JSON.stringify(cmds)}`);
  });
}

// ------------------------------------------------------------------- AC-6

for (const row of specRows('landing-no-registro', 'AC-6')) {
  test(`AC-6.${row.ex}: planRuns(${row.arquivos}) → ${row['esperado']}`, () => {
    const files = spans(row.arquivos);
    const [file] = files;
    const plan = planRuns(files, repoRegistry());
    const at = `plan: ${JSON.stringify(plan)}`;
    for (const clause of splitTop(row['esperado'], ['; '])) {
      let m;
      if ((m = /^`plan\.(\w+) = \[(.*)\]`$/.exec(clause))) {
        assert.deepEqual(plan[m[1]], m[2].split(/,\s*/), at);
      } else if ((m = /^`plan\.(\w+)` contém o arquivo$/.exec(clause))) {
        assert.ok((plan[m[1]] ?? []).includes(file), at);
      } else if (/^em plano nenhum$/.test(clause)) {
        assert.deepEqual(Object.entries(plan).filter(([, fs]) => fs.includes(file)).map(([g]) => g), [], at);
      } else if ((m = /^em `plan\.(\w+)`$/.exec(clause))) {
        assert.ok((plan[m[1]] ?? []).includes(file), at);
      } else if ((m = /^`plan\.(\w+)` ausente$/.exec(clause))) {
        assert.equal(plan[m[1]], undefined, at);
      } else {
        assert.fail(`unknown esperado clause: ${clause}`);
      }
    }
  });
}

// ------------------------------------------------------------------- AC-7

const AC7_COL = 'arquivo (classe, faixas)';
// "`path` (src, 10–12)", "(src, apagado)", "(src, sem faixas)", "(other)", "(1–2)".
function mutationEntry(part) {
  const path = spans(part)[0];
  const paren = /\(([^)]*)\)\s*$/.exec(part)?.[1] ?? '';
  const bits = paren.split(/,\s*/).map((b) => b.trim());
  const cls = bits.find((b) => ['src', 'test', 'other', 'docs'].includes(b)) ?? 'src';
  const range = /(\d+)\s*[–-]\s*(\d+)/.exec(paren);
  const deleted = bits.includes('apagado');
  const ranges = deleted || bits.includes('sem faixas') ? [] : range ? [[Number(range[1]), Number(range[2])]] : [[1, 1]];
  return { path, class: cls, status: deleted ? 'deleted' : 'modified', ranges };
}

for (const row of specRows('landing-no-registro', 'AC-7')) {
  test(`AC-7.${row.ex}: planMutation ${row[AC7_COL]} → ${row['esperado']}`, () => {
    const entries = splitTop(row[AC7_COL], [' + ']).map(mutationEntry);
    const plan = planMutation(entries, repoRegistry());
    const at = `plan: ${JSON.stringify(plan)}`;
    const want = row['esperado'].trim();
    const [only] = entries;
    let m;
    if (want === 'ignorado') {
      const planned = Object.values(plan.packages ?? {}).flat();
      assert.ok(!planned.some((x) => x.startsWith(only.path.replace(/^landing\//, ''))), at);
      assert.deepEqual(plan.notMutated.filter((n) => n.path === only.path), [], at);
      return;
    }
    if ((m = /^`notMutated` `([^`]+)`$/.exec(want))) {
      assert.deepEqual(plan.notMutated, [{ path: only.path, reason: m[1] }], at);
      assert.deepEqual(plan.packages.landing ?? [], [], at);
      return;
    }
    if ((m = /^`packages\.(\w+)` contém `([^`]+)`$/.exec(want))) {
      assert.ok((plan.packages[m[1]] ?? []).includes(m[2]), at);
      return;
    }
    if ((m = /^`packages\.(\w+) = \[(.*)\]`; (.*) em `notMutated`$/.exec(want))) {
      assert.deepEqual(plan.packages[m[1]], m[2].split(/,\s*/), at);
      const ext = m[3].trim();
      const notCoded = entries.filter((e) => e.path.endsWith(`.${ext}`));
      assert.ok(notCoded.length, `a .${ext} entry in the row`);
      for (const e of notCoded) assert.ok(plan.notMutated.some((n) => n.path === e.path), `${e.path} in notMutated — ${at}`);
      return;
    }
    assert.fail(`unknown esperado: ${want}`);
  });
}

// ------------------------------------------------------------------ AC-10

const AC10_IN = 'entrada da Interface';
const AC10_WHERE = 'onde o texto existe';
const htmlOf = (token) => `<!doctype html>\n<html><head><title>${token}</title></head><body><p>${token}</p></body></html>\n`;
const tsOf = (token) => (/^[A-Za-z_$][\w$]*$/.test(token) ? `export const ${token} = 1;\n` : `export const ref = ${JSON.stringify(token)};\n`);
const fileFor = (rel, token) => (rel.endsWith('.html') ? htmlOf(token) : tsOf(token));

for (const row of specRows('landing-no-registro', 'AC-10')) {
  test(`AC-10.${row.ex}: checkInterface(${row[AC10_IN]}) with the text ${row[AC10_WHERE]} → ${row['esperado']}`, () => {
    const [kind, ...rest] = code(row[AC10_IN]).split(': ');
    const name = rest.join(': ');
    const where = row[AC10_WHERE];
    const root = makeRepo({ 'landing/package.json': JSON.stringify({ name: 'landing', private: true }) });
    temps.push(root);
    if (/symlink/.test(where)) {
      const outside = tempRoot('landing-ac10-fora-');
      put(outside, 'x.html', htmlOf(name));
      const dir = spans(where)[0].replace(/\/$/, '');
      mkdirSync(join(root, dir), { recursive: true });
      symlinkSync(outside, join(root, dir, 'link'), 'dir');
    } else if (!/em lugar nenhum/.test(where)) {
      const target = spans(where)[0].replace('…', 'links.ts');
      const token = /contém `([^`]+)`/.exec(where)?.[1] ?? name;
      put(root, target, fileFor(target, token));
    }
    commitAll(root, 'fixture');
    const res = checkInterface([{ kind, name }], repoSearch(root, loadPackages(root).entries));
    assert.equal(res.ok, /^aprovado/.test(row['esperado'].trim()), `checkInterface: ${JSON.stringify(res)}`);
  });
}

// ------------------------------------------------------------------ AC-11

const AC11_FILES = 'arquivos do diff';

function factsRepo() {
  const root = makeRepo({ '.gitignore': '.claude/state/\nnode_modules/\n' });
  temps.push(root);
  const s = wf(root, ['start', 'x', 'fix']);
  assert.equal(s.status, 0, `wf start: ${s.stderr}`);
  write(root, s.json.artifacts.doc, featureDoc());
  commitAll(root, 'item doc');
  git(root, ['branch', '-f', 'development', 'HEAD']);
  return root;
}
function facts(root) {
  const env = { ...process.env, CLAUDE_CODE_SESSION_ID: 's-1' };
  delete env.NODE_TEST_CONTEXT;
  const r = spawnSync(process.execPath, [join(root, '.claude', 'hooks', 'summary-facts.mjs')], { cwd: root, encoding: 'utf8', env });
  assert.equal(r.status, 0, `summary-facts exits 0: ${r.stderr}`);
  return JSON.parse(r.stdout);
}

for (const row of specRows('landing-no-registro', 'AC-11')) {
  test(`AC-11.${row.ex}: summary-facts for a diff of ${row[AC11_FILES]} → ${row['esperado']}`, { timeout: 120_000 }, () => {
    const root = factsRepo();
    for (const f of spansNotDenied(row[AC11_FILES])) write(root, f, contentFor(f));
    const f = facts(root);
    for (const clause of splitTop(row['esperado'], ['; '])) {
      let m;
      if ((m = /^`diff\.packages` contém `([^`]+)`$/.exec(clause))) {
        assert.ok((f.diff?.packages ?? []).includes(m[1]), `diff.packages: ${JSON.stringify(f.diff?.packages)}`);
      } else if ((m = /^`diff\.packages` sem `([^`]+)`$/.exec(clause))) {
        assert.ok(!(f.diff?.packages ?? []).includes(m[1]), `diff.packages: ${JSON.stringify(f.diff?.packages)}`);
      } else if ((m = /^`visual\.frontendTouched = (\w+)`$/.exec(clause))) {
        assert.equal(f.visual?.frontendTouched, JSON.parse(m[1]), 'visual.frontendTouched');
      } else {
        assert.fail(`unknown esperado clause: ${clause}`);
      }
    }
  });
}

// ------------------------------------------------------------------ AC-12

for (const row of specRows('landing-no-registro', 'AC-12')) {
  test(`AC-12.${row.ex}: postMergePlan(${row.arquivos}) → ${row['esperado']}`, () => {
    const root = tempRoot('landing-ac12-');
    const files = spansNotDenied(row.arquivos);
    // A row that says nothing about node_modules has it on disk; "sem `x/node_modules`" has not.
    const missing = /sem `([^`/]*)\/node_modules`/.exec(row.arquivos)?.[1];
    if (!missing) for (const d of ['landing', 'frontend', 'server', 'socket']) mkdirSync(join(root, d, 'node_modules'), { recursive: true });
    const exists = (p) => existsSync(isAbsolute(p) ? p : join(root, p));
    const plan = postMergePlan(files, { registry: repoRegistry(), exists });
    if (/^nenhum comando da landing$/.test(row['esperado'].trim())) {
      assert.deepEqual(plan.filter((c) => LANDING_CMD.test(c)), [], `plan: ${JSON.stringify(plan)}`);
    } else if (missing) {
      // Superseded by mobile-expo-fundacao AC-14: an app whose node_modules is missing now
      // gets `npm --prefix <dir> ci --ignore-scripts` before its postMerge, as packages do.
      assert.deepEqual(plan, [`npm --prefix ${missing} ci --ignore-scripts`, ...value(row['esperado'])]);
    } else {
      assert.deepEqual(plan, value(row['esperado']));
    }
  });
}

// ------------------------------------------------------------------ AC-13

const AC13_COL = 'arquivos (conteúdo)';

for (const row of specRows('landing-no-registro', 'AC-13')) {
  test(`AC-13.${row.ex}: riskAxes/tierFor ${row[AC13_COL]} → ${row['esperado']}`, () => {
    const content = {};
    for (const part of splitTop(row[AC13_COL], [' + '])) {
      const [path, text = ''] = spans(part);
      content[path] = text;
    }
    const files = Object.keys(content);
    const registry = repoRegistry();
    // The landing files are read through the landing entry, not as files of no package.
    for (const f of files.filter((x) => x.startsWith('landing/'))) assert.equal(entryOf(f, registry)?.id, 'landing', `entryOf(${f})`);
    const axes = riskAxes(files, (f) => content[f] ?? '', registry);
    const [axisPart, tierPart] = row['esperado'].split(/\s*·\s*/);
    const wantAxes = /^sem eixo/.test(axisPart.trim()) ? [] : spans(axisPart);
    assert.deepEqual(axes, wantAxes, 'risk axes');
    assert.equal(tierFor(axes), spans(tierPart)[0], 'tier');
  });
}

// ------------------------------------------------------------------ rules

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
const subset = (r, list, p) => list.filter(() => r() < p);

// R-2: paths from every package prefix × directory × name, traversals included.
const PREFIXES = ['server', 'socket', 'frontend', 'landing', 'packages/contracts', 'packages/landing', 'landingx', 'docs', 'e2e', 'docs/landing'];
const MIDDLES = ['src', 'public', 'public/sub', 'src/sub', 'test', 'nginx', 'public/fixtures', 'src/__mocks__', 'src/..', 'public/..', 'src/../public', ''];
const NAMES = ['', 'a.ts', 'x.html', 'a.test.ts', 'App.test.tsx', 'a.json', 'package.json', 'styles.css'];

function registryRoot(prefix) {
  const root = tempRoot(prefix);
  for (const a of ['server', 'socket', 'frontend']) put(root, `${a}/package.json`, JSON.stringify({ name: a, private: true }));
  put(root, 'landing/package.json', JSON.stringify({ name: 'landing', private: true }));
  for (const p of ['contracts', 'landing']) {
    put(root, `packages/${p}/package.json`, JSON.stringify({ name: `@acme/${p}`, version: '0.0.1', private: true, scripts: { lint: 'eslint src', build: 'tsc', typecheck: 'tsc --noEmit', test: 'jest' } }));
    put(root, `packages/${p}/stryker.config.mjs`, 'export default {};\n');
  }
  return root;
}

const under = (p, dir) => p === dir || p.startsWith(`${dir}/`);

test('R-2: classifyPath(p) = src only under packageDirOf(p)/src or under landing/public; no other public/ is src', () => {
  const root = registryRoot('landing-r2-');
  const pool = [];
  for (const pre of PREFIXES) for (const mid of MIDDLES) for (const name of NAMES) pool.push([pre, mid, name].filter(Boolean).join('/'));
  let landingPublicSrc = 0;
  const offenders = [];
  for (const p of new Set(pool)) {
    if (classifyPath(root, p) !== 'src') continue;
    const n = posix.normalize(p);
    const dir = packageDirOf(n);
    const ok = (dir !== null && under(n, `${dir}/src`)) || under(n, 'landing/public');
    if (!ok) offenders.push(p);
    if (under(n, 'landing/public')) landingPublicSrc++;
  }
  assert.deepEqual(offenders, [], 'src outside <package>/src and landing/public');
  assert.ok(landingPublicSrc > 0, 'the pool exercises landing/public: some path there is src');
});

// R-1: the hooks as they were before this fix (the merge base with development)
// and as they are now, each copied into an identical fixture root.
function baseRef() {
  const r = spawnSync('git', ['merge-base', 'HEAD', 'development'], { cwd: REPO, encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : 'HEAD';
}
function rootWithHooks(prefix, fill) {
  const root = registryRoot(prefix);
  const hooks = join(root, '.claude', 'hooks');
  mkdirSync(hooks, { recursive: true });
  fill(hooks);
  return root;
}
async function hookSet(root) {
  const mod = (f) => import(pathToFileURL(join(root, '.claude', 'hooks', f)).href);
  const [pk, st, gm, rc, mu, ic, ma, rp] = await Promise.all(
    ['packages.mjs', 'state.mjs', 'gate-mechanic.mjs', 'red-check.mjs', 'gate-mutate.mjs', 'interface-check.mjs', 'merge-approved.mjs', 'risk-paths.mjs'].map(mod),
  );
  return { ...pk, ...st, ...gm, ...rc, ...mu, ...ic, ...ma, ...rp };
}

const R1_POOL = [
  'server/src/a.ts',
  'server/src/a.spec.ts',
  'server/prisma/schema.prisma',
  'server/src/x.repository.ts',
  'socket/src/a.ts',
  'socket/src/a.spec.ts',
  'frontend/src/a.tsx',
  'frontend/src/a.test.tsx',
  'frontend/public/manifest.json',
  'frontend/public/x.html',
  'frontend/index.html',
  'packages/contracts/src/a.ts',
  'packages/contracts/src/a.spec.ts',
  'packages/landing/src/a.ts',
  'packages/landing/public/x.html',
  'landingx/src/a.ts',
  'docs/landing/a.md',
  'docs/knowledge/x.md',
  'e2e/tests/a.spec.ts',
  'e2e/playwright-report/index.html',
  '.claude/hooks/a.mjs',
  'shared/perms.json',
];
const R1_CONTENTS = ['export const a = 1;', 'const x = contaId;', "@RequirePerm('x')", 'setInterval(() => {}, 1);', '<p>x</p>'];
const R1_NAMES = ['ServerThing', 'FrontPublicToken', 'tokenSoNoRelatorio', 'DocToken', 'ContractsThing', 'nomeQueNaoExiste123'];
const isTestPath = (p) => /\.(spec|test|db-spec)\.[cm]?[jt]sx?$|^e2e\//.test(p);

// Both roots get the same file set: the hook modules, no test file. `.claude`
// is an Interface search dir, so a test file in one root only (this one names
// every R1_NAMES token) would make that root find names the other cannot.
const copyHookModules = (from, to) => {
  for (const f of readdirSync(from)) if (f.endsWith('.mjs') && !f.endsWith('.test.mjs')) copyFileSync(join(from, f), join(to, f));
};

test('R-1: for a diff with no path under landing/, every planner gives what it gave before this fix', { timeout: 300_000 }, async () => {
  const base = baseRef();
  const oldRoot = rootWithHooks('landing-r1-old-', (hooks) => {
    const extracted = tempRoot('landing-r1-base-');
    const ar = spawnSync('sh', ['-c', `git archive ${base} .claude/hooks | tar -x -C ${JSON.stringify(extracted)}`], { cwd: REPO, encoding: 'utf8' });
    assert.equal(ar.status, 0, `git archive ${base}: ${ar.stderr}`);
    copyHookModules(join(extracted, '.claude', 'hooks'), hooks);
  });
  const newRoot = rootWithHooks('landing-r1-new-', (hooks) => copyHookModules(HOOKS, hooks));
  // The same searchable text in both roots, outside landing/.
  for (const root of [oldRoot, newRoot]) {
    put(root, 'server/src/thing.ts', 'export const ServerThing = 1;\n');
    put(root, 'frontend/public/x.html', htmlOf('FrontPublicToken'));
    put(root, 'e2e/playwright-report/index.html', htmlOf('tokenSoNoRelatorio'));
    put(root, 'docs/landing/a.md', 'DocToken\n');
    put(root, 'packages/contracts/src/c.ts', 'export const ContractsThing = 1;\n');
    // Every app has its node_modules: an app missing it gets an `npm ci` now
    // (mobile-expo-fundacao AC-14), a change this rule does not cover.
    for (const a of ['server', 'socket', 'frontend']) mkdirSync(join(root, a, 'node_modules'), { recursive: true });
  }
  const O = await hookSet(oldRoot);
  const N = await hookSet(newRoot);
  const EO = O.loadPackages(oldRoot).entries;
  const EN = N.loadPackages(newRoot).entries;
  const searchO = O.repoSearch(oldRoot, EO);
  const searchN = N.repoSearch(newRoot, EN);
  for (const name of R1_NAMES) {
    for (const kind of ['existente', 'novo']) {
      assert.deepEqual(N.checkInterface([{ kind, name }], searchN).ok, O.checkInterface([{ kind, name }], searchO).ok, `checkInterface ${kind}: ${name}`);
    }
  }
  for (const p of R1_POOL) {
    assert.equal(N.classifyPath(newRoot, p), O.classifyPath(oldRoot, p), `classifyPath ${p}`);
    assert.equal(N.packageDirOf(p), O.packageDirOf(p), `packageDirOf ${p}`);
  }
  for (let seed = 1; seed <= 30; seed++) {
    const r = rng(seed * 7727);
    const F = subset(r, R1_POOL, 0.3);
    const content = Object.fromEntries(F.map((f) => [f, pick(r, R1_CONTENTS)]));
    const read = (f) => content[f] ?? '';
    const scope = pick(r, ['specific', 'all']);
    const tests = F.filter(isTestPath);
    const at = `seed ${seed}, scope ${scope}, F=${JSON.stringify(F)}`;
    // The e2e entry gained a `timeout` on purpose (e2e-stack-heavy-queue: queue wait + run);
    // only that key of the e2e entry is set aside, on both sides (the base carries it too once
    // this fix is merged), every other field still compared.
    const dropE2eTimeout = (plan) => plan.map((c) => (c.kind === 'e2e' ? (({ timeout, ...rest }) => rest)(c) : c));
    // The planner puts `node .claude/hooks/node-options.mjs gate` once, after the last hooks
    // `node --test` step, unless the plan has it already (hooks-tests-vermelhos AC-2).
    const withNodeOptionsGate = planWithNodeOptionsGate;
    assert.deepEqual(
      dropE2eTimeout(N.planCommands({ packages: N.packagesTouched(F, EN), scope, tests, files: F, registry: EN, root: newRoot })),
      withNodeOptionsGate(dropE2eTimeout(O.planCommands({ packages: O.packagesTouched(F, EO), scope, tests, files: F, registry: EO, root: oldRoot }))),
      `planCommands — ${at}`,
    );
    assert.deepEqual(N.planRuns(F, EN), O.planRuns(F, EO), `planRuns — ${at}`);
    const entries = F.map((path) => ({ path, class: O.classifyPath(oldRoot, path), status: 'modified', ranges: [[1, 2]] }));
    assert.deepEqual(N.planMutation(entries, EN), O.planMutation(entries, EO), `planMutation — ${at}`);
    assert.deepEqual(N.riskAxes(F, read, EN), O.riskAxes(F, read, EO), `riskAxes — ${at}`);
    const existsIn = (root) => (p) => existsSync(isAbsolute(p) ? p : join(root, p));
    assert.deepEqual(
      N.postMergePlan(F, { registry: EN, exists: existsIn(newRoot) }),
      O.postMergePlan(F, { registry: EO, exists: existsIn(oldRoot) }),
      `postMergePlan — ${at}`,
    );
  }
  // Sanity of the comparison itself: the registry-taking planners got the same package set.
  assert.deepEqual(packagesTouched(['frontend/src/a.tsx'], EN), ['frontend']);
});

// hooks-tests-vermelhos AC-2: planWithNodeOptionsGate(plano).
{
  const GATE = { pkg: 'hooks', kind: 'test', cmd: 'node .claude/hooks/node-options.mjs gate' };
  const H = (cmd) => ({ pkg: 'hooks', kind: 'test', cmd });
  const ALL = H('node --test .claude/hooks/*.test.mjs');
  const PLANS = {
    a: { old: [ALL], want: [ALL, GATE] },
    b: { old: [ALL, GATE], want: [ALL, GATE] },
    c: { old: [], want: [] },
    d: { old: [H('node --test .claude/hooks/a.test.mjs'), H('node --test .claude/hooks/b.test.mjs')], want: [H('node --test .claude/hooks/a.test.mjs'), H('node --test .claude/hooks/b.test.mjs'), GATE] },
    e: { old: [GATE], want: [GATE] },
    f: { old: [GATE, ALL], want: [GATE, ALL] },
    g: { old: [{ pkg: 'scripts', kind: 'test', cmd: 'node --test scripts/*.test.mjs' }], want: [{ pkg: 'scripts', kind: 'test', cmd: 'node --test scripts/*.test.mjs' }] },
    h: { old: [ALL, { ...GATE, pkg: 'scripts' }], want: [ALL, GATE, { ...GATE, pkg: 'scripts' }] },
  };
  for (const row of specRows('hooks-tests-vermelhos', 'AC-2')) {
    test(`hooks-tests-vermelhos AC-2.${row.ex}: ${row['plano antigo (passos, em ordem)']} → ${row['esperado: passos devolvidos']}`, () => {
      const { old, want } = PLANS[row.ex];
      const input = structuredClone(old);
      const got = planWithNodeOptionsGate(input);
      assert.deepEqual(got, want);
      assert.deepEqual(input, old, 'the plan received is not changed');
      assert.notEqual(got, input, 'a new array');
    });
  }
}
