// Shared helpers of the okf-pipeline2-*.test.mjs and wf-okf-*.test.mjs files
// (feature pipeline-escreve-okf). It holds no test of its own; it is named
// *.test.mjs so it sits under the test lock with the files that use it.
// Fixtures live in os.tmpdir(). A git fixture is `<dir>` with the bundle at
// `<dir>/docs`: branch `development` holds the base commit (committer date
// BASE_DATE) and the item works on branch `item`.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, posix } from 'node:path';
import { pathToFileURL } from 'node:url';
import { seedDryInterview } from './test-kit.mjs';
import { HOOKS, REPO, MIGRATE, CHECK, NOW, NOW_ISO, block, get, git, gitCommit, put, readFm, spans, code, tree, cli, report } from './okf-kit.test.mjs';

export { HOOKS, REPO, MIGRATE, CHECK, NOW, NOW_ISO, block, get, git, gitCommit, put, readFm, spans, code, tree, cli, report };
export { mulberry32, int, pick, word, drop, tmpBundle, genBundle, writeBundle, specRows } from './okf-kit.test.mjs';

export const SLUG = 'pipeline-escreve-okf';

// Common conventions: the base commit's committer date.
export const BASE_DATE = '2026-03-01T10:00:00Z';
export const BASE_MS = Date.parse(BASE_DATE);
export const SEED = 20261006;
export const CASES = 100;

// ------------------------------------------------------------------ modules

// The product modules, imported defensively: a missing export must fail the
// test as an assertion, never as a TypeError.
export const okfCheck = () => import('./okf-check.mjs');
export const okfMigrate = () => import('../../scripts/okf-migrate.mjs');
export const okfSeed = () => import('./okf-seed.mjs').catch(() => ({}));
export const gateMechanic = () => import('./gate-mechanic.mjs');
export const summaryFacts = () => import('./summary-facts.mjs');
export const mergeApproved = () => import('./merge-approved.mjs');

export async function fnOf(load, name, file) {
  const m = await load();
  assert.equal(typeof m[name], 'function', `${file} exports ${name}()`);
  return m[name];
}
export async function valueOf(load, name, file) {
  const m = await load();
  assert.ok(m[name] !== undefined, `${file} exports ${name}`);
  return m[name];
}
export const provisional = () => valueOf(okfCheck, 'PROVISIONAL_DESCRIPTION', 'okf-check.mjs');

// ------------------------------------------------------------------ cells

// "file · rule · detail" triples a cell lists (`[]` → none). `""` = empty detail.
export function triples(cell) {
  return spans(cell)
    .filter((x) => x.split(' · ').length === 3)
    .map((x) => {
      const [file, rule, detail] = x.split(' · ');
      return `${file} · ${rule} · ${detail === '""' ? '' : detail}`;
    });
}
export const asTriples = (errors) => errors.map((e) => `${e.file} · ${e.rule} · ${e.detail ?? ''}`);
export const sorted = (a) => [...a].sort();

// A shell-like split of a command cell: `finish --no-okf "a b"` → ['finish', '--no-okf', 'a b'].
export function argvOf(cmd) {
  const out = [];
  const re = /"([^"]*)"|(\S+)/g;
  let m;
  while ((m = re.exec(cmd))) out.push(m[1] !== undefined ? m[1] : m[2]);
  return out;
}

// ------------------------------------------------------------------ docs

// The type a path maps to (AC-1 plus the item-1 mapping).
export function typeFor(rel) {
  const base = posix.basename(rel);
  if (base === 'index.md') return 'Index';
  if (rel === 'log.md') return 'Guide';
  const top = rel.includes('/') ? rel.split('/')[0] : '';
  if (!top) return 'Analysis';
  if (top === 'features') return 'Feature';
  if (top === 'fixes') return 'Fix';
  if (top === 'hotfixes') return 'Hotfix';
  if (rel.startsWith('knowledge/modules/')) return 'Module';
  if (rel.startsWith('knowledge/contracts/')) return 'Contract';
  if (/^knowledge\/conventions[^/]*\.md$/.test(rel)) return 'Convention';
  if (top === 'reports') return base.startsWith('prompt-') ? 'Prompt' : 'Report';
  if (top === 'qa') return 'Prompt';
  if (top === 'reunions') return 'Minutes';
  if (top === 'templates') return 'Template';
  return 'Guide';
}

// A converted file that passes every field rule.
export function okDoc(rel, { title = posix.basename(rel, '.md'), description = `Description of ${title}.`, timestamp = '2026-01-01T00:00:00Z', body = null, extra = [] } = {}) {
  const fields = [`type: ${typeFor(rel)}`, `title: ${JSON.stringify(title)}`, `description: ${JSON.stringify(description)}`];
  if (timestamp !== null) fields.push(`timestamp: ${timestamp}`);
  return block([...fields, ...extra]) + (body ?? `# ${title}\n\nText of ${title}.\n`);
}

// A valid converted file of `rel` where line n holds texts[n]. Lines 1–4 are
// `---`, type, title, description; a target that falls inside the block is an
// extra key `noteN: "<text>"`; the timestamp and the closing `---` come after
// them; body lines are `Text.` unless targeted.
export function docWithLines(rel, texts) {
  const want = new Map(Object.entries(texts).map(([n, t]) => [Number(n), t]));
  const last = Math.max(8, ...want.keys());
  const out = ['---', `type: ${typeFor(rel)}`, 'title: "T"', 'description: "Description of the doc."'];
  let ts = false;
  let closed = false;
  while (out.length < last) {
    const n = out.length + 1;
    if (!closed && want.has(n)) out.push(`note${n}: ${JSON.stringify(want.get(n))}`);
    else if (!ts) {
      out.push('timestamp: 2026-01-01T00:00:00Z');
      ts = true;
    } else if (!closed) {
      out.push('---');
      closed = true;
    } else out.push(want.has(n) ? want.get(n) : 'Text.');
  }
  if (!closed) out.push(...(ts ? [] : ['timestamp: 2026-01-01T00:00:00Z']), '---');
  return `${out.join('\n')}\n`;
}

// A file without frontmatter whose line n holds texts[n].
export function plainWithLines(texts) {
  const want = new Map(Object.entries(texts).map(([n, t]) => [Number(n), t]));
  const last = Math.max(3, ...want.keys());
  const out = [];
  for (let n = 1; n <= last; n++) out.push(want.has(n) ? want.get(n) : n === 1 ? '# Without frontmatter' : 'Text.');
  return `${out.join('\n')}\n`;
}

// A curated index of `folder` linking `targets`.
export function curatedIndex(folder, targets) {
  return (
    block(['type: Index', `title: ${JSON.stringify(`Index ${folder || '/'}`)}`, 'description: "Index curated by hand."', 'timestamp: 2026-01-01T00:00:00Z']) +
    `# Index\n\n${targets.map((t) => `- [${t}](${t})`).join('\n')}\n`
  );
}

// Replaces (or adds) the frontmatter line of `key` in `text`.
export function setField(text, key, value) {
  const fm = readFm(text);
  assert.ok(fm, `has a frontmatter block:\n${text.slice(0, 200)}`);
  const lines = text.split('\n');
  const at = lines.slice(1, fm.end).findIndex((l) => l.startsWith(`${key}:`));
  if (value === null) {
    if (at >= 0) lines.splice(at + 1, 1);
  } else if (at >= 0) lines[at + 1] = `${key}: ${value}`;
  else lines.splice(fm.end, 0, `${key}: ${value}`);
  return lines.join('\n');
}
export const stripFm = (text) => readFm(text)?.body ?? text;

// ------------------------------------------------------------------ PII parts

// A phone from the parts a row gives (form, DDD, subscriber).
export function phoneOf(form, ddd, sub) {
  const f = String(form).replaceAll('`', '');
  if (/^\(DD\)/.test(f)) return `(${ddd}) ${sub}`;
  if (/^\+55 DD/.test(f)) return `+55 ${ddd} ${sub}`;
  if (/^55/.test(f) || /no separator/.test(f)) return `55${ddd}${sub.replace(/\D/g, '')}`;
  return assert.fail(`no phone form for ${form}`);
}

// The phone a prose cell describes: "form `(DD) subscriber`, DDD `21`, subscriber `98888-1234`".
export function phoneInCell(cell) {
  const form = /form (`[^`]+`(?: \+ DD \+ digits)?)/.exec(cell)?.[1] ?? '';
  const ddd = /DDD `(\d+)`/.exec(cell)?.[1];
  const sub = /subscriber `([^`]+)`/.exec(cell)?.[1];
  assert.ok(form && ddd && sub, `cell describes a phone: ${cell}`);
  return phoneOf(code(form) + form.replace(/`[^`]+`/, ''), ddd, sub);
}

const cpfDv = (digits) => {
  const calc = (ds) => {
    let s = 0;
    for (let i = 0; i < ds.length; i++) s += Number(ds[i]) * (ds.length + 1 - i);
    const r = s % 11;
    return r < 2 ? 0 : 11 - r;
  };
  const d1 = calc(digits);
  const d2 = calc(digits + d1);
  return `${d1}${d2}`;
};
const cnpjDv = (digits) => {
  const calc = (ds) => {
    const w = ds.length === 12 ? [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2] : [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
    let s = 0;
    for (let i = 0; i < ds.length; i++) s += Number(ds[i]) * w[i];
    const r = s % 11;
    return r < 2 ? 0 : 11 - r;
  };
  const d1 = calc(digits);
  const d2 = calc(digits + d1);
  return `${d1}${d2}`;
};
const wrongDv = (dv) => `${(Number(dv[0]) + 1) % 10}${(Number(dv[1]) + 3) % 10}`;

// CPF / CNPJ digits (base + verifiers), right or wrong verifiers.
export const cpfDigits = (base, right = true) => base + (right ? cpfDv(base) : wrongDv(cpfDv(base)));
export const cnpjDigits = (base, right = true) => base + (right ? cnpjDv(base) : wrongDv(cnpjDv(base)));
export const fmtCpf = (d) => `${d.slice(0, 3)}.${d.slice(3, 6)}.${d.slice(6, 9)}-${d.slice(9)}`;
export const fmtCnpj = (d) => `${d.slice(0, 2)}.${d.slice(2, 5)}.${d.slice(5, 8)}/${d.slice(8, 12)}-${d.slice(12)}`;

// The document a row describes by form (`formatted CPF`, `unformatted CNPJ`, …) and base digits.
export function docNumber(form, base, right = true) {
  const cnpj = /CNPJ/.test(form);
  const digits = cnpj ? cnpjDigits(base, right) : cpfDigits(base, right);
  const formatted = /\bformatted\b/.test(form);
  const text = formatted ? (cnpj ? fmtCnpj(digits) : fmtCpf(digits)) : digits;
  const glued = /with `([^`]+)` glued before it/.exec(form)?.[1] ?? '';
  return glued + text;
}

// [{ line, kind }] a cell like `[{ line: 1, kind: "phone" }]` or `[]` names.
export const piiList = (cell) => [...String(cell).matchAll(/line: (\d+), kind: "(\w+)"/g)].map((m) => ({ line: Number(m[1]), kind: m[2] }));

// The description a cell describes (AC-10, AC-25).
export async function descriptionOf(cell) {
  if (/the provisional text/.test(cell)) return provisional();
  const rep = /(\d+) characters `([^`]+)`(?: followed by `([^`]+)`)?/.exec(cell);
  if (rep) return rep[2].repeat(Number(rep[1])) + (rep[3] ?? '');
  if (/followed by two spaces/.test(cell)) return `${code(cell)}  `;
  return code(cell);
}

// ------------------------------------------------------------------ git fixtures

export const tmp = (prefix) => mkdtempSync(join(tmpdir(), prefix));
export const rm = (dir) => rmSync(dir, { recursive: true, force: true });

export const HOOK_MODULES = readdirSync(HOOKS).filter((f) => f.endsWith('.mjs') && !f.endsWith('.test.mjs'));

export function copyHooks(dir) {
  mkdirSync(join(dir, '.claude', 'hooks'), { recursive: true });
  for (const f of HOOK_MODULES) copyFileSync(join(HOOKS, f), join(dir, '.claude', 'hooks', f));
}
export function copyScripts(dir) {
  mkdirSync(join(dir, 'scripts'), { recursive: true });
  copyFileSync(MIGRATE, join(dir, 'scripts', 'okf-migrate.mjs'));
}
export function copyTemplates(dir, names = ['feature.md', 'fix.md', 'hotfix.md']) {
  for (const n of names) {
    mkdirSync(join(dir, 'docs', 'templates'), { recursive: true });
    copyFileSync(join(REPO, 'docs', 'templates', n), join(dir, 'docs', 'templates', n));
  }
}

// The item-1 migration (no --stamp) of the bundle at `root`, in-process.
export async function migrateOnce(root, opts = {}) {
  const { migrateBundle } = await okfMigrate();
  return migrateBundle({ root, now: NOW, ...opts });
}

// The standard bundle of the conventions: knowledge/a.md and knowledge/b.md
// with a valid frontmatter, plus `docs` (rel → content | true), migrated once
// so indexes and log.md are in place.
export async function writeBundle2(root, docs = {}) {
  const files = { 'knowledge/a.md': true, 'knowledge/b.md': true, ...docs };
  for (const [rel, content] of Object.entries(files)) {
    if (content === null) continue;
    put(root, rel, content === true ? okDoc(rel) : content);
  }
  await migrateOnce(root);
}

// A git fixture. `docs`: bundle files of the base (null = no bundle at all);
// `extra`: other repository files of the base; `hooks`/`scripts`/`templates`:
// copy the repository's own. Returns { dir, root } (root = dir/docs).
export async function gitFixture({ docs = {}, extra = {}, hooks = false, scripts = false, templates = false, branch = 'item', baseBranch = 'development', bundle = true, beforeCommit = null } = {}) {
  const dir = tmp('okf2-');
  const root = join(dir, 'docs');
  mkdirSync(root, { recursive: true });
  if (bundle) await writeBundle2(root, docs);
  else for (const [rel, content] of Object.entries(docs)) put(root, rel, content === true ? okDoc(rel) : content);
  for (const [rel, content] of Object.entries(extra)) put(dir, rel, content);
  if (beforeCommit) beforeCommit(root, dir);
  if (hooks) copyHooks(dir);
  if (scripts) copyScripts(dir);
  if (templates) copyTemplates(dir);
  put(dir, '.gitignore', '.claude/state/\nnode_modules/\n');
  git(dir, ['init', '-q', '-b', baseBranch]);
  gitCommit(dir, BASE_DATE);
  if (branch) git(dir, ['checkout', '-qb', branch]);
  return { dir, root };
}

export const commitItem = (dir, date = '2026-03-10T10:00:00Z') => gitCommit(dir, date);

// ------------------------------------------------------------------ wf fixtures

export const TODAY = () => new Date().toISOString().slice(0, 10);

export function runNode(dir, script, args = [], env = {}) {
  const r = spawnSync(process.execPath, [join(dir, script), ...args], {
    cwd: dir,
    encoding: 'utf8',
    env: { ...process.env, CLAUDE_CODE_SESSION_ID: 's-1', CLAUDE_CODE_CHILD_SESSION: '', ...env },
    timeout: 300000,
    maxBuffer: 64 * 1024 * 1024,
  });
  let json = null;
  try {
    json = JSON.parse(r.stdout);
  } catch {
    /* failures print to stderr */
  }
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '', json };
}
export const wf = (dir, args, env) => {
  const out = runNode(dir, '.claude/hooks/wf.mjs', args, env);
  if (args[0] === 'start' && out.status === 0) seedDryInterview(dir);
  return out;
};

// The item state written straight into the fixture (flow 2, no spec approval
// to freeze: the stages under test are reached without walking them).
export function writeState(dir, over = {}) {
  const type = over.type ?? 'feature';
  const folder = { feature: 'features', fix: 'fixes', hotfix: 'hotfixes' }[type];
  const state = {
    item: 'x',
    slug: 'x',
    type,
    stage: 'docs',
    flow: 2,
    session: 's-1',
    testScope: null,
    created: '2026-03-15',
    touched: new Date().toISOString(),
    artifacts: { doc: `docs/${folder}/2026-03-15-x.md`, tests: [] },
    ...(type === 'hotfix' ? { hotfixKind: 'incident' } : {}),
    ...over,
  };
  put(dir, '.claude/state/current.json', `${JSON.stringify(state, null, 2)}\n`);
  return state;
}
export const readState = (dir) => {
  const t = get(dir, '.claude/state/current.json');
  return t === null ? null : JSON.parse(t);
};
export function archived(dir) {
  const abs = join(dir, '.claude', 'state', 'archive');
  if (!existsSync(abs)) return null;
  const files = readdirSync(abs).filter((f) => f.endsWith('.json')).sort();
  return files.length ? JSON.parse(readFileSync(join(abs, files.at(-1)), 'utf8')) : null;
}

export const LINK = 'https://claude.ai/public/artifacts/fixture-summary';

// The prose `finish` asks of the summary page.
export const PROSE = [
  '## In short',
  'The scheduled send now picks the right time.',
  '',
  '## What changed',
  '- the time of the scheduled send',
  '',
  '## Pre-mortem',
  '- wrong time → complaint',
  '',
  '## Rollback',
  '- **Signal:** sends outside the time',
  '- **Threshold:** one case',
  '',
  '## Findings and next steps',
  '- no finding',
  '',
].join('\n');

// An item doc with a valid frontmatter; `published` adds the summary link.
export function itemDoc(rel, { description = 'Makes the scheduled send pick the right time.', published = true, frontmatter = true, spec = '' } = {}) {
  const body = [
    '# Feature: x',
    '',
    '## Specifications',
    '- [ ] **AC-1** — does X · **No table:** fixture without examples · **Failure:** X does not happen',
    spec,
    '',
    '## Interface',
    '- _(none)_',
    '',
    '## Sample questions',
    '- _(no entries)_',
    '',
    '## Published spec',
    '- https://claude.ai/public/artifacts/fixture-spec',
    '',
    PROSE,
    ...(published ? ['## Published summary', `- ${LINK}`, ''] : []),
  ].join('\n');
  if (!frontmatter) return body;
  return okDoc(rel, { title: 'x', description, body });
}

// `node scripts/okf-migrate.mjs --root docs --stamp` in the fixture, asserted
// to finish: the fixture is regenerated and stamped before the case.
export function stampFixture(dir) {
  const r = runNode(dir, 'scripts/okf-migrate.mjs', ['--root', 'docs', '--stamp']);
  assert.ok(r.status === 0, `fixture: okf-migrate --root docs --stamp regenerates and stamps the bundle (exit ${r.status}): ${r.stderr.slice(0, 300)}`);
  return r;
}

export const fileUrl = (p) => pathToFileURL(p).href;
export { dirname, join, existsSync, readFileSync, writeFileSync };
