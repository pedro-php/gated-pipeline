// Shared helpers of the okf-*.test.mjs files (feature docs-open-knowledge-format).
// It holds no test of its own; it is named *.test.mjs so it sits under the
// test lock with the files that use it. Fixtures live in os.tmpdir(): the
// bundle root is `<tmp>/docs`, so `<tmp>` plays the repository (no git unless
// a test runs `gitInit`).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';

export const HOOKS = dirname(fileURLToPath(import.meta.url));
export const REPO = join(HOOKS, '..', '..');
export const MIGRATE = join(REPO, 'scripts', 'okf-migrate.mjs');
export const CHECK = join(HOOKS, 'okf-check.mjs');
export const SLUG = 'docs-open-knowledge-format';
export const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');

// The `now` of the property preamble; the AC tests reuse it when a row does
// not give its own.
export const NOW = new Date('2026-04-01T12:00:00.000Z');
export const NOW_ISO = '2026-04-01T12:00:00Z';

// The vocabulary of `type` (Interface › OKF_TYPES; item 2 AC-2: 13 types, in
// this order).
export const TYPES = [
  'Feature',
  'Fix',
  'Hotfix',
  'Module',
  'Contract',
  'Convention',
  'Guide',
  'Index',
  'Template',
  'Report',
  'Prompt',
  'Minutes',
  'Analysis',
];

// ------------------------------------------------------------------ cells

// CommonMark code spans of a table cell, in order (a run of N backticks is
// closed by a run of exactly N; one space is stripped from both ends when both
// ends have one and the span is not only spaces).
export function spans(cell) {
  const s = String(cell ?? '');
  const out = [];
  let i = 0;
  while (i < s.length) {
    if (s[i] !== '`') {
      i++;
      continue;
    }
    let n = 0;
    while (s[i + n] === '`') n++;
    const open = i + n;
    let j = open;
    let close = -1;
    while (j < s.length) {
      if (s[j] === '`') {
        let m = 0;
        while (s[j + m] === '`') m++;
        if (m === n) {
          close = j;
          break;
        }
        j += m;
      } else j++;
    }
    if (close < 0) {
      i = open;
      continue;
    }
    let body = s.slice(open, close);
    if (body.length > 2 && body.startsWith(' ') && body.endsWith(' ') && body.trim()) body = body.slice(1, -1);
    out.push(body);
    i = close + n;
  }
  return out;
}

export const code = (cell) => spans(cell)[0];

// A cell's text with `\n` written as two characters turned into a newline.
export const unescapeNl = (s) => String(s).replaceAll('\\n', '\n');

// The rule list a cell like `["a", "b"]` or `[]` names.
export function ruleList(cell) {
  const s = spans(cell).find((x) => x.startsWith('['));
  assert.ok(s !== undefined, `cell names a rule list: ${cell}`);
  return [...s.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
}

// `rule · detail` pairs a cell lists (`[]` → none).
export function pairList(cell) {
  return spans(cell).filter((x) => x.includes(' · '));
}

// ------------------------------------------------------------------ files

export function tmpBundle() {
  const base = mkdtempSync(join(tmpdir(), 'okf-'));
  const root = join(base, 'docs');
  mkdirSync(root);
  return { base, root };
}

export function put(dir, rel, content) {
  const abs = join(dir, rel);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, content);
  return abs;
}

export function get(dir, rel) {
  const abs = join(dir, rel);
  return existsSync(abs) && lstatSync(abs).isFile() ? readFileSync(abs, 'utf8') : null;
}

export function drop(dir) {
  rmSync(dir, { recursive: true, force: true });
}

// Every path under `dir` (dot files too, symlinks not followed) → base64 bytes.
export function tree(dir) {
  const out = {};
  const walk = (rel) => {
    for (const name of readdirSync(join(dir, rel)).sort()) {
      const r = rel ? `${rel}/${name}` : name;
      const st = lstatSync(join(dir, r));
      if (st.isDirectory()) walk(r);
      else out[r] = st.isFile() ? readFileSync(join(dir, r)).toString('base64') : 'symlink';
    }
  };
  walk('');
  return out;
}

export const list = (dir, rel = '') => (existsSync(join(dir, rel)) ? readdirSync(join(dir, rel)).sort() : []);

// ------------------------------------------------------------------ frontmatter

function scalar(v) {
  if (v.startsWith('"')) {
    try {
      return JSON.parse(v);
    } catch {
      return v;
    }
  }
  if (v.startsWith("'") && v.endsWith("'") && v.length >= 2) return v.slice(1, -1).replaceAll("''", "'");
  return v;
}

function inlineList(v) {
  const inner = v.slice(1, -1).trim();
  if (!inner) return [];
  const items = [];
  let cur = '';
  let q = null;
  for (const ch of inner) {
    if (q) {
      cur += ch;
      if (ch === q) q = null;
    } else if (ch === '"' || ch === "'") {
      q = ch;
      cur += ch;
    } else if (ch === ',') {
      items.push(scalar(cur.trim()));
      cur = '';
    } else cur += ch;
  }
  items.push(scalar(cur.trim()));
  return items;
}

// The test's own small reader of a leading `---` block (independent of the
// product's parseFrontmatter): null when the text does not open with one.
export function readFm(text) {
  if (typeof text !== 'string' || !text.startsWith('---\n')) return null;
  const lines = text.split('\n');
  const end = lines.indexOf('---', 1);
  if (end < 0) return null;
  const block = lines.slice(1, end);
  const data = {};
  const keys = [];
  for (let i = 0; i < block.length; i++) {
    const m = /^([a-z][a-z0-9_-]*):(?: (.*))?$/.exec(block[i]);
    if (!m) continue;
    const k = m[1];
    const v = (m[2] ?? '').trim();
    keys.push(k);
    if (v === '') {
      const items = [];
      while (i + 1 < block.length && block[i + 1].startsWith('  - ')) items.push(scalar(block[++i].slice(4).trim()));
      data[k] = items.length ? items : '';
    } else if (v.startsWith('[') && v.endsWith(']')) data[k] = inlineList(v);
    else data[k] = scalar(v);
  }
  return { keys, data, block, end, body: lines.slice(end + 1).join('\n') };
}

// The frontmatter of `rel`, asserted present.
export function fmOf(root, rel) {
  const text = get(root, rel);
  assert.ok(text !== null, `${rel} exists`);
  const fm = readFm(text);
  assert.ok(fm, `${rel} opens with a frontmatter block:\n${text.slice(0, 300)}`);
  return fm;
}

// The lines of a markdown body that are list entries (`- …`).
export const entries = (body) => body.split('\n').filter((l) => l.startsWith('- '));

// ------------------------------------------------------------------ product

export async function okfMigrate() {
  return import('../../scripts/okf-migrate.mjs');
}
export async function okfCheck() {
  return import('./okf-check.mjs');
}

export async function migrate(root, opts = {}) {
  const { migrateBundle } = await okfMigrate();
  return migrateBundle({ root, now: NOW, ...opts });
}

export async function check(root) {
  const { checkBundle } = await okfCheck();
  return checkBundle(root);
}

export function cli(script, args, { cwd = REPO, env = process.env } = {}) {
  const r = spawnSync(process.execPath, [script, ...args], { cwd, env, encoding: 'utf8', timeout: 120000 });
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
}

// The one-line JSON report of a CLI run, asserted well formed.
export function report(r) {
  const out = r.stdout;
  assert.ok(
    out.endsWith('\n') && out.trim() !== '' && !out.trim().includes('\n'),
    `stdout is one JSON line ending in \\n; got ${JSON.stringify(out.slice(0, 200))} (exit ${r.status}; stderr ${JSON.stringify(r.stderr.slice(0, 300))})`,
  );
  try {
    return JSON.parse(out);
  } catch {
    return assert.fail(`stdout is not JSON: ${out.slice(0, 200)}`);
  }
}

// The `- **Date:**`-free UTC form `AAAA-MM-DDTHH:MM:SSZ`.
export const iso = (d) => new Date(d).toISOString().replace(/\.\d{3}Z$/, 'Z');

// ------------------------------------------------------------------ git

// No auto maintenance/gc: git ≥ 2.47 detaches `maintenance run --auto` after a
// commit, and a background process writing .git/objects races a copy of the
// fixture (okf-pipeline2-stamp R-2 copies it with cpSync).
const GIT_ENV = {
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_SYSTEM: '/dev/null',
  GIT_CONFIG_COUNT: '2',
  GIT_CONFIG_KEY_0: 'maintenance.auto',
  GIT_CONFIG_VALUE_0: 'false',
  GIT_CONFIG_KEY_1: 'gc.auto',
  GIT_CONFIG_VALUE_1: '0',
};

export function git(dir, args, env = {}) {
  const r = spawnSync('git', args, { cwd: dir, encoding: 'utf8', env: { ...process.env, ...GIT_ENV, ...env } });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

export function gitInit(dir) {
  git(dir, ['init', '-q', '-b', 'main']);
}

// Commits everything with the given committer date (and author, when given).
export function gitCommit(dir, date, { name = 'Teste', email = 'teste@example.com' } = {}) {
  git(dir, ['add', '-A']);
  git(dir, ['-c', `user.name=${name}`, '-c', `user.email=${email}`, '-c', 'commit.gpgsign=false', 'commit', '-qm', 'x', '--allow-empty'], {
    GIT_COMMITTER_DATE: date,
    GIT_AUTHOR_DATE: date,
    GIT_COMMITTER_NAME: name,
    GIT_COMMITTER_EMAIL: email,
    GIT_AUTHOR_NAME: name,
    GIT_AUTHOR_EMAIL: email,
  });
}

// ------------------------------------------------------------------ bundles

// Converted (item 2 vocabulary) = every `.md` of the bundle at any depth, out
// of names and folders that start with `.` (symlinks are left out by the
// walkers, not by the path). Not converted = every file that is not `.md`.
export function isConverted(rel) {
  if (rel.split('/').some((s) => s.startsWith('.'))) return false;
  return rel.endsWith('.md');
}

// The `type` by path (item 1 mapping kept; item 2 AC-1 adds reports/, qa/,
// reunions/, templates/ and the `.md` at the root). Every index.md is Index;
// only the root log.md is the log (Guide here); a log.md in a subfolder
// follows its folder.
export function typeFor(rel) {
  const base = posix.basename(rel);
  const top = rel.includes('/') ? rel.slice(0, rel.indexOf('/')) : '';
  if (base === 'index.md') return 'Index';
  if (top === 'features') return 'Feature';
  if (top === 'fixes') return 'Fix';
  if (top === 'hotfixes') return 'Hotfix';
  if (rel.startsWith('knowledge/modules/')) return 'Module';
  if (rel.startsWith('knowledge/contracts/')) return 'Contract';
  if (top === 'reports') return base.startsWith('prompt-') ? 'Prompt' : 'Report';
  if (top === 'qa') return 'Prompt';
  if (top === 'reunions') return 'Minutes';
  if (top === 'templates') return 'Template';
  if (top === '' && rel !== 'log.md') return 'Analysis';
  return 'Guide';
}

export function block(fields) {
  return `---\n${fields.join('\n')}\n---\n`;
}

// A converted file that passes every field rule.
export function okFile(rel, { title = posix.basename(rel, '.md'), body = null } = {}) {
  return (
    block([
      `type: ${typeFor(rel)}`,
      `title: ${JSON.stringify(title)}`,
      `description: ${JSON.stringify(`Descrição de ${title}.`)}`,
      'timestamp: 2026-01-01T00:00:00Z',
    ]) + (body ?? `# ${title}\n\nTexto.\n`)
  );
}

export const enc = (p) => p.split('/').map(encodeURIComponent).join('/');

// Folders ('' = root, else 'a/b/') that hold, directly or below, a converted file.
export function indexedFolders(rels) {
  const set = new Set(['']);
  for (const rel of rels) {
    if (!isConverted(rel)) continue;
    const parts = rel.split('/').slice(0, -1);
    for (let i = 1; i <= parts.length; i++) set.add(`${parts.slice(0, i).join('/')}/`);
  }
  return [...set].sort();
}

// The link targets a valid index of `folder` must carry.
export function indexTargets(folder, rels) {
  const folders = indexedFolders(rels);
  const out = [];
  for (const rel of rels) {
    if (!isConverted(rel) || posix.basename(rel) === 'index.md') continue;
    if (posix.dirname(rel) === (folder ? folder.slice(0, -1) : '.')) out.push(`/${enc(rel)}`);
  }
  for (const f of folders) {
    if (!f) continue;
    const parent = f.slice(0, -1).includes('/') ? `${posix.dirname(f.slice(0, -1))}/` : '';
    if (parent === folder) out.push(`/${enc(`${f}index.md`)}`);
  }
  return out.sort();
}

// A curated index linking `targets`.
export function indexFile(folder, targets, extra = '') {
  return (
    block([
      'type: Index',
      `title: ${JSON.stringify(`Índice ${folder || '/'}`)}`,
      'description: "Índice curado."',
      'timestamp: 2026-01-01T00:00:00Z',
    ]) +
    `# Índice\n\n${targets.map((t) => `- [${t}](${t})`).join('\n')}\n${extra}`
  );
}

// Writes `files` (rel → content, or `true` for a valid default) and fills in
// what a valid bundle needs: a curated index.md in every folder that needs one
// (unless given, or listed in `noIndex`), the root index.md and log.md.
// `skip`: { folder: [targets the generated index must leave out] }.
export function validBundle(root, files, { noIndex = [], skip = {} } = {}) {
  const all = { ...files };
  if (!('log.md' in all)) all['log.md'] = block(['type: Guide', 'title: "Log"', 'description: "Log."', 'timestamp: 2026-01-01T00:00:00Z']) + '# Log\n';
  const rels = Object.keys(all);
  for (const folder of indexedFolders([...rels, 'index.md'])) {
    const rel = `${folder}index.md`;
    if (rel in all || noIndex.includes(folder)) continue;
    const targets = indexTargets(folder, [...rels, 'index.md']).filter((t) => !(skip[folder] ?? []).includes(t));
    all[rel] = indexFile(folder, targets);
  }
  for (const [rel, content] of Object.entries(all)) put(root, rel, content === true ? okFile(rel) : content);
  return Object.keys(all);
}

// ------------------------------------------------------------------ generator

// mulberry32, the seeded PRNG of the property preamble.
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
export const SEED = 20261005;
export const CASES = 200;
export const int = (rng, lo, hi) => lo + Math.floor(rng() * (hi - lo + 1));
export const pick = (rng, arr) => arr[Math.floor(rng() * arr.length)];

const LETTERS = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
export const ALPHABET = [
  ...LETTERS,
  ...'0123456789',
  ' ',
  '\t',
  '"',
  "'",
  '\\',
  ':',
  '#',
  '[',
  ']',
  '(',
  ')',
  '`',
  '*',
  '_',
  '-',
  '/',
  '·',
  '—',
  '…',
  'é',
  'ç',
  'Ã',
  '😀',
];

// A random text over the preamble's alphabet: spaces at the ends possible,
// `Feature:` inserted in some cases.
export function randText(rng, { min = 1, max = 24 } = {}) {
  const n = int(rng, min, max);
  let s = '';
  for (let i = 0; i < n; i++) s += pick(rng, ALPHABET);
  if (rng() < 0.15) s = ` ${s}`;
  if (rng() < 0.15) s = `${s} `;
  if (rng() < 0.15) {
    const at = int(rng, 0, Array.from(s).length);
    const cps = Array.from(s);
    s = [...cps.slice(0, at), 'Feature:', ...cps.slice(at)].join('');
  }
  return s;
}

export const word = (rng, min = 3, max = 8) => {
  let s = '';
  const n = int(rng, min, max);
  for (let i = 0; i < n; i++) s += LETTERS[int(rng, 0, 25)];
  return s;
};

// Prose that cannot open a block, a link or a code span.
const prose = (rng) => `P ${randText(rng).replaceAll('](', '] (').replaceAll('`', "'").replaceAll('\n', ' ')}`;

const nonBlank = (s) => (s.trim() ? s : `${s}x`);

const relLink = (fromDir, target) => {
  const r = posix.relative(fromDir, target) || '.';
  return r.startsWith('.') ? r : `./${r}`;
};

// A synthetic bundle: 1–6 files in features/, knowledge/, knowledge/modules/x/,
// reports/ (a `prompt-` name at times), reports/2026/, qa/, reunions/,
// templates/, outros/, the bundle root and the hidden .rascunhos/ (out of
// scope), relative links only to existing targets (each in a paragraph of its
// own, text `L<n>`), some converted files with a valid frontmatter already,
// some folders with a legacy INDEX.md/README.md, a non-.md file or a hidden
// `.md` name at times. Returns { files: rel → content, links: [...],
// pre: rel → data, legacy: [...] }.
export function genBundle(rng, { sentinel = null } = {}) {
  const dirs = [
    'features/',
    'knowledge/',
    'knowledge/modules/x/',
    'reports/',
    'reports/2026/',
    'qa/',
    'reunions/',
    'templates/',
    'outros/',
    '',
    '.rascunhos/',
  ];
  const n = int(rng, 1, 6);
  const rels = [];
  // At least one converted file, so the root needs its index.md (AC-20).
  while (rels.length < n || !rels.some(isConverted)) {
    const dir = pick(rng, dirs);
    let name = `${word(rng)}.md`;
    if (dir === 'features/') name = `2026-01-0${int(rng, 1, 9)}-${name}`;
    else if (dir.startsWith('reports/') && rng() < 0.4) name = `prompt-${name}`;
    if (name === 'index.md' || (dir === '' && name === 'log.md')) continue;
    if (!rels.includes(dir + name)) rels.push(dir + name);
  }
  const legacy = [];
  if (rng() < 0.25) {
    const dir = pick(rng, ['knowledge/', 'knowledge/modules/x/', 'reports/', 'templates/']);
    legacy.push(`${dir}${pick(rng, ['INDEX.md', 'README.md', 'Readme.md'])}`);
  }
  const others = [];
  if (rng() < 0.3) others.push(pick(rng, ['reports/diagrama.png', 'templates/artifact-pagina.html']));
  if (rng() < 0.2) others.push('knowledge/.oculto.md');
  const all = [...rels, ...legacy, ...others];
  const folders = indexedFolders(all).filter(Boolean);
  const files = {};
  const links = [];
  const pre = {};
  let k = 0;
  for (const rel of [...rels, ...legacy]) {
    const dir = posix.dirname(rel);
    const isLegacy = legacy.includes(rel);
    let head = '';
    if (!isLegacy && isConverted(rel) && rng() < 0.4) {
      const fields = [];
      const data = {};
      if (rng() < 0.5) {
        data.type = pick(rng, TYPES.filter((t) => t !== 'Index'));
        fields.push(`type: ${data.type}`);
      }
      if (rng() < 0.5) {
        data.title = nonBlank(randText(rng));
        fields.push(`title: ${JSON.stringify(data.title)}`);
      }
      if (rng() < 0.5) {
        data.description = sentinel && rng() < 0.5 ? `d ${sentinel} d` : nonBlank(randText(rng));
        fields.push(`description: ${JSON.stringify(data.description)}`);
      }
      if (rng() < 0.4) {
        data.tags = [word(rng), word(rng)];
        fields.push(rng() < 0.5 ? `tags: ${JSON.stringify(data.tags).replaceAll('","', '", "')}` : `tags:\n  - ${data.tags[0]}\n  - ${data.tags[1]}`);
      }
      if (rng() < 0.3) {
        data.resource = 'server/src/';
        fields.push(`resource: ${JSON.stringify(data.resource)}`);
      }
      if (rng() < 0.4) {
        data.timestamp = `2026-0${int(rng, 1, 9)}-1${int(rng, 0, 9)}T0${int(rng, 0, 9)}:00:00Z`;
        fields.push(`timestamp: ${data.timestamp}`);
      }
      if (rng() < 0.3) {
        data.owner = word(rng);
        fields.push(`owner: ${data.owner}`);
      }
      if (fields.length) {
        head = `${fields.join('\n')}\n`;
        head = `---\n${head}---\n`;
        pre[rel] = data;
      }
    }
    const parts = [];
    if (rng() < 0.85) {
      const t = randText(rng).replaceAll('](', '] (');
      parts.push(`# ${rel.startsWith('features/') && rng() < 0.6 ? 'Feature: ' : ''}${t}`);
    }
    if (rel.startsWith('features/') && rng() < 0.4) parts.push(`- **Date:** 2026-02-0${int(rng, 1, 9)}`);
    if (rel.startsWith('features/') && rng() < 0.3) parts.push('Pacotes afetados: **server**, frontend · Contratos: rest-api');
    const paras = int(rng, 0, 3);
    for (let i = 0; i < paras; i++) parts.push(prose(rng));
    if (sentinel) parts.push(`P ${sentinel} fim`);
    if (isConverted(rel)) {
      const nLinks = int(rng, 0, 3);
      for (let i = 0; i < nLinks; i++) {
        // A hidden name is never read, so a link to it would be broken: only
        // visible targets (converted or not) are linked.
        const visible = (x) => !x.split('/').some((s) => s.startsWith('.'));
        const choices = [...all.filter((x) => x !== rel && visible(x)), ...folders];
        if (!choices.length) break;
        const target = pick(rng, choices);
        const isDir = target.endsWith('/');
        const anchor = rng() < 0.3 ? '#secao' : '';
        const dirHref = isDir ? relLink(dir, target.slice(0, -1)) : '';
        const href = isDir ? dirHref + (dirHref === '.' || rng() < 0.5 ? '/' : '') : relLink(dir, target);
        const text = `L${k++}`;
        const inCode = rng() < 0.15;
        const md = `${target.endsWith('.png') ? '!' : ''}[${text}](${href}${anchor})`;
        parts.push(inCode ? `Código \`${md}\` fim.` : `Ver ${md} aqui.`);
        let resolved = isDir ? `${target}index.md` : target;
        if (legacy.includes(resolved)) resolved = `${posix.dirname(resolved)}/index.md`;
        links.push({ file: rel, text, href: href + anchor, target: resolved, anchor, inCode });
      }
    }
    files[rel] = head + parts.join('\n\n') + (parts.length ? '\n' : '');
  }
  for (const o of others) files[o] = o.endsWith('.png') ? 'PNG' : `out of scope ${posix.basename(o)}\n`;
  if (sentinel) {
    // A converted file whose block never closes (reported as invalid), with
    // the sentinel inside it.
    files['knowledge/quebrado.md'] = `---\ntitle: ${JSON.stringify(sentinel)}\nlinha ${sentinel} sem dois pontos\n# corpo\n`;
  }
  return { files, links, pre, legacy };
}

// Writes a generated bundle into `root`.
export function writeBundle(root, files) {
  for (const [rel, content] of Object.entries(files)) put(root, rel, content);
}

// The folders of the tree below `root` (rel with trailing '/') that hold a
// converted file directly or below.
export function foldersNeedingIndex(root) {
  const rels = Object.keys(tree(root));
  return indexedFolders(rels);
}
