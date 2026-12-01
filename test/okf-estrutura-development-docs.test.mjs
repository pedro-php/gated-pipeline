// Fix okf-estrutura-development — the docs/ bundle of `development` passes the
// OKF structure check again (AC-1..AC-8, R-1).
//
// Every test compares two fixed trees, never the live docs/:
// - the base: commit 49618eed (`git show` / `git archive`);
// - the "árvore do conserto": the first commit of
//   `git rev-list --reverse --ancestry-path 49618eed..HEAD` whose
//   features/2026-09-30-midia-armazenamento-m1-m5.md carries the description of
//   AC-6 row a (read by parseFrontmatter); without one, the working tree.
// Both are extracted into os.tmpdir() and removed after the run; no test writes
// to the real docs/.
// Run: node --test .claude/hooks/okf-estrutura-development-docs.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spans, code } from './okf-kit.test.mjs';
import {
  checkBundle,
  comparableText,
  descriptionProblems,
  findLinks,
  findPii,
  hrefKind,
  parseFrontmatter,
  timestampInstant,
} from './okf-check.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');

const HOOKS = dirname(fileURLToPath(import.meta.url));
const REPO = join(HOOKS, '..', '..');
const MIGRATE = join(REPO, 'scripts', 'okf-migrate.mjs');
const BASE = '49618eed06b2c7bd0a805098a8d26c65428c0bf3';
const MEDIA_FEATURE = 'features/2026-09-30-midia-armazenamento-m1-m5.md';

// ------------------------------------------------------------------ temp dirs

const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});
function tmp(prefix) {
  const d = mkdtempSync(join(tmpdir(), prefix));
  temps.push(d);
  return d;
}

// ------------------------------------------------------------------ git

function gitRaw(args, opts = {}) {
  return spawnSync('git', args, { cwd: REPO, maxBuffer: 512 * 1024 * 1024, ...opts });
}
function gitOut(args) {
  const r = gitRaw(args, { encoding: 'utf8' });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout;
}
// The text of `rev:path`, or null when the path is not in that commit.
function show(rev, path) {
  const r = gitRaw(['show', `${rev}:${path}`], { encoding: 'utf8' });
  return r.status === 0 ? r.stdout : null;
}
// `docs/` of `rev` extracted into a fresh temp dir → `<dir>/docs`.
function archiveDocs(rev, prefix) {
  const dir = tmp(prefix);
  const tar = gitRaw(['archive', '--format=tar', rev, 'docs']);
  assert.equal(tar.status, 0, `git archive ${rev} docs: ${tar.stderr}`);
  const x = spawnSync('tar', ['-x', '-C', dir], { input: tar.stdout, maxBuffer: 512 * 1024 * 1024 });
  assert.equal(x.status, 0, `tar -x: ${x.stderr}`);
  return join(dir, 'docs');
}

// ------------------------------------------------------------------ the two trees

const once = (fn) => {
  let done = false;
  let v;
  return () => {
    if (!done) {
      v = fn();
      done = true;
    }
    return v;
  };
};

// The description that marks the fix commit: AC-6 row a, read from the rows.
const fixMarker = () => code(specRows('okf-estrutura-development', 'AC-6').find((r) => r.ex === 'a')['esperado']);

// The fix commit, or null (= the working tree).
const fixCommit = once(() => {
  const want = fixMarker();
  const revs = gitOut(['rev-list', '--reverse', '--ancestry-path', `${BASE}..HEAD`]).split('\n').filter(Boolean);
  for (const rev of revs) {
    const text = show(rev, `docs/${MEDIA_FEATURE}`);
    if (text !== null && parseFrontmatter(text).data?.description === want) return rev;
  }
  return null;
});

// The árvore do conserto, as `<tmp>/docs`.
const fixDir = once(() => {
  const rev = fixCommit();
  if (rev) return archiveDocs(rev, 'okf-fix-');
  const dir = tmp('okf-fix-wt-');
  cpSync(join(REPO, 'docs'), join(dir, 'docs'), { recursive: true });
  return join(dir, 'docs');
});

const baseText = (rel) => {
  const t = show(BASE, `docs/${rel}`);
  assert.ok(t !== null, `docs/${rel} exists at the base ${BASE.slice(0, 8)}`);
  return t;
};
const fixText = (rel) => {
  const abs = join(fixDir(), rel);
  assert.ok(existsSync(abs), `docs/${rel} exists in the árvore do conserto`);
  return readFileSync(abs, 'utf8');
};

// A repo-relative file (outside docs/ too) in the árvore do conserto.
function fixRepoFile(path) {
  const rev = fixCommit();
  if (rev) return show(rev, path);
  const abs = join(REPO, path);
  return existsSync(abs) ? readFileSync(abs, 'utf8') : null;
}

// Every path that differs between the base and the árvore do conserto.
const changedPaths = once(() => {
  const rev = fixCommit();
  const diff = gitOut(rev ? ['diff', '--name-only', '--no-renames', BASE, rev] : ['diff', '--name-only', '--no-renames', BASE]);
  const out = new Set(diff.split('\n').filter(Boolean));
  if (!rev) for (const p of gitOut(['ls-files', '--others', '--exclude-standard']).split('\n').filter(Boolean)) out.add(p);
  return [...out].sort();
});

// A temp copy of the árvore do conserto with `rel` replaced by the whole base
// file (no text substitution). Removed by the caller's finally.
function copyWithBaseFile(rel) {
  const dir = mkdtempSync(join(tmpdir(), 'okf-fix-bad-'));
  cpSync(fixDir(), join(dir, 'docs'), { recursive: true });
  writeFileSync(join(dir, 'docs', rel), baseText(rel));
  return dir;
}

// The files of the problem: what `okf-migrate --check --stamp` would change on
// the base bundle (a throwaway git repo whose `development` is the base docs/
// and whose HEAD is an item branch with no change of its own).
const problemFiles = once(() => {
  const dir = tmp('okf-problem-');
  const docs = archiveDocs(BASE, 'okf-base-');
  cpSync(docs, join(dir, 'docs'), { recursive: true });
  const date = gitOut(['show', '-s', '--format=%cI', BASE]).trim();
  const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', GIT_COMMITTER_DATE: date, GIT_AUTHOR_DATE: date };
  const g = (args) => {
    const r = spawnSync('git', args, { cwd: dir, env, encoding: 'utf8' });
    assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  };
  g(['init', '-q', '-b', 'development']);
  g(['add', '-A']);
  g(['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'base']);
  g(['checkout', '-qb', 'item']);
  const r = migrateCli(join(dir, 'docs'), ['--check', '--stamp'], dir);
  return [...r.json.files].sort();
});

// ------------------------------------------------------------------ product runs

function migrateCli(root, flags, cwd) {
  const r = spawnSync(process.execPath, [MIGRATE, '--root', root, ...flags], { cwd, encoding: 'utf8', timeout: 300000 });
  let json = null;
  try {
    json = JSON.parse(r.stdout);
  } catch {
    /* asserted below */
  }
  assert.ok(json, `okf-migrate ${flags.join(' ')} prints one JSON report (exit ${r.status}): ${r.stdout.slice(0, 300)} ${r.stderr.slice(0, 300)}`);
  return { status: r.status, json };
}

const fixStructure = once(() => checkBundle(fixDir(), { mode: 'structure' }));
const fixFull = once(() => checkBundle(fixDir()));
const fixMigrateCheck = once(() => migrateCli(fixDir(), ['--check'], dirname(fixDir())));

// ------------------------------------------------------------------ text helpers

// Raw split of a doc into its leading `---` block (with both fences) and the
// body after it; no block → fm ''.
function split(text) {
  if (!text.startsWith('---\n')) return { fm: '', body: text };
  const lines = text.split('\n');
  const end = lines.indexOf('---', 1);
  if (end < 0) return { fm: '', body: text };
  return { fm: `${lines.slice(0, end + 1).join('\n')}\n`, body: lines.slice(end + 1).join('\n') };
}

const resolveTarget = (file, href) => {
  const at = href.search(/[?#]/);
  const path = at < 0 ? href : href.slice(0, at);
  const suffix = at < 0 ? '' : href.slice(at);
  return `/${posix.normalize(posix.join(posix.dirname(file), path))}${suffix}`;
};

// ------------------------------------------------------------------- AC-1

for (const row of specRows('okf-estrutura-development', 'AC-1')) {
  const cell = row.arquivo;
  const want = Number(row['esperado: erros de estrutura']);
  test(`AC-1.${row.ex}: okf-check --structure on the árvore do conserto, ${cell} → ${want} structure error(s)`, () => {
    if (/inteiro/.test(cell)) {
      const swap = /cópia temporária com/.test(cell) ? spans(cell)[1] : null;
      if (!swap) {
        const rep = fixStructure();
        assert.equal(rep.errors.length, want, `structure errors of the whole bundle: ${JSON.stringify(rep.errors.slice(0, 30))}`);
        assert.equal(rep.ok, want === 0);
        return;
      }
      const dir = copyWithBaseFile(swap);
      try {
        const rep = checkBundle(join(dir, 'docs'), { mode: 'structure' });
        assert.equal(rep.errors.length, want, `errors: ${JSON.stringify(rep.errors.slice(0, 30))}`);
        assert.ok(rep.errors.every((e) => e.file === swap), `the returned errors are all in ${swap}: ${JSON.stringify(rep.errors.slice(0, 30))}`);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
      return;
    }
    const file = code(cell);
    const errs = fixStructure().errors.filter((e) => e.file === file);
    assert.equal(errs.length, want, `structure errors of ${file}: ${JSON.stringify(errs.slice(0, 30))}`);
  });
}

// ------------------------------------------------------------------- AC-2

for (const row of specRows('okf-estrutura-development', 'AC-2')) {
  const tree = row['árvore'];
  test(`AC-2.${row.ex}: ${row.comando} on ${tree} → changed ${row['esperado: changed']}, exit ${row['esperado: exit']}`, () => {
    assert.match(code(row.comando), /^okf-migrate --check$/, 'the row runs okf-migrate --check');
    const swap = /com `[^`]+` da base/.test(tree) ? code(tree) : null;
    const dir = swap ? copyWithBaseFile(swap) : null;
    try {
      const r = swap ? migrateCli(join(dir, 'docs'), ['--check'], dir) : fixMigrateCheck();
      assert.equal(r.json.changed, Number(row['esperado: changed']), `files that would change: ${JSON.stringify(r.json.files)}`);
      const none = JSON.parse(code(row['esperado: broken, outside, invalid']));
      assert.deepEqual(r.json.broken, none, 'broken');
      assert.deepEqual(r.json.outside, none, 'outside');
      assert.deepEqual(r.json.invalid, none, 'invalid');
      assert.equal(r.status, Number(row['esperado: exit']));
    } finally {
      if (dir) rmSync(dir, { recursive: true, force: true });
    }
  });
}

// ------------------------------------------------------------------- AC-3

for (const row of specRows('okf-estrutura-development', 'AC-3')) {
  const file = code(row.arquivo);
  const from = code(row['alvo na base']);
  const to = code(row['esperado: alvo no item']);
  test(`AC-3.${row.ex}: in ${file} the link ${from} → ${to} in the árvore do conserto`, () => {
    const base = findLinks(baseText(file));
    const fix = findLinks(fixText(file));
    assert.equal(fix.length, base.length, `${file} keeps its ${base.length} links`);
    const at = base.map((l, i) => (l.href === from ? i : -1)).filter((i) => i >= 0);
    assert.ok(at.length > 0, `${file} links ${from} at the base`);
    for (const i of at) assert.equal(fix[i].href, to, `link #${i + 1} of ${file}`);
  });
}

// ------------------------------------------------------------------- AC-4

for (const row of specRows('okf-estrutura-development', 'AC-4')) {
  const file = code(row.arquivo);
  const bodyWant = row['esperado: corpo fora os alvos de link'];
  const fmWant = row['esperado: frontmatter'];
  test(`AC-4.${row.ex}: ${file} → body ${bodyWant}, frontmatter ${fmWant}`, () => {
    const baseRaw = baseText(file);
    const fixRaw = fixText(file);
    const b = split(baseRaw);
    const f = split(fixRaw);
    assert.match(bodyWant, /^igual à base$/);
    assert.equal(comparableText(f.body), comparableText(b.body), `${file}: body equal to the base but for the link targets`);
    const fixFm = parseFrontmatter(fixRaw);
    assert.ok(fixFm.data, `${file} opens with a readable frontmatter (${fixFm.error ?? 'none'})`);
    if (/^novo/.test(fmWant)) {
      assert.equal(parseFrontmatter(baseRaw).data, null, `${file} had no frontmatter at the base`);
      for (const k of spans(fmWant).filter((s) => s !== 'timestamp')) {
        assert.ok(typeof fixFm.data[k] === 'string' && fixFm.data[k].trim() !== '', `${file}: ${k} is a non-empty text`);
      }
    } else if (/^igual à base fora `timestamp`$/.test(fmWant)) {
      assert.ok(parseFrontmatter(baseRaw).data, `${file} had a frontmatter at the base`);
      assert.equal(comparableText(f.fm), comparableText(b.fm), `${file}: frontmatter equal to the base but for timestamp`);
    } else assert.fail(`AC-4.${row.ex}: no assertion for ${fmWant}`);
    assert.notEqual(timestampInstant(fixFm.data.timestamp), null, `${file}: timestamp ${JSON.stringify(fixFm.data.timestamp)} is a valid instant`);
  });
}

// ------------------------------------------------------------------- AC-5

const itemLine = /^- \d{4}-\d{2}-\d{2} · /;
for (const row of specRows('okf-estrutura-development', 'AC-5')) {
  const file = code(row.arquivo);
  const look = row.procura;
  const want = row['esperado'];
  test(`AC-5.${row.ex}: ${file}, ${look} → ${want}`, () => {
    const text = fixText(file);
    const lines = text.split('\n');
    if (/^arquivo inteiro$/.test(look)) {
      assert.match(want, /^igual à base$/);
      assert.equal(text, baseText(file), `${file} is byte-equal to the base`);
      return;
    }
    if (/^número de linhas de item$/.test(look)) {
      assert.equal(lines.filter((l) => itemLine.test(l)).length, Number(want));
      return;
    }
    const parts = spans(look);
    assert.ok(parts.length > 0, `AC-5.${row.ex}: the search names what to find`);
    const hit = lines.some((l) => parts.every((p) => l.includes(p)));
    if (want === 'presente') assert.ok(hit, `${file} has a line with ${parts.join(' and ')}`);
    else if (want === 'ausente') assert.ok(!hit, `${file} has no line with ${parts.join(' and ')}`);
    else assert.fail(`AC-5.${row.ex}: no assertion for ${want}`);
  });
}

// ------------------------------------------------------------------- AC-6

for (const row of specRows('okf-estrutura-development', 'AC-6')) {
  const file = code(row.arquivo);
  const field = spans(row.campo);
  test(`AC-6.${row.ex}: ${file} ${row.campo} → ${row['esperado']}`, () => {
    const fm = parseFrontmatter(fixText(file));
    assert.ok(fm.data, `${file} opens with a readable frontmatter`);
    if (field[0] === 'descriptionProblems') {
      const d = fm.data[field[1]];
      assert.ok(typeof d === 'string' && d.trim() !== '', `${file} has a ${field[1]}`);
      assert.deepEqual(descriptionProblems(d), JSON.parse(code(row['esperado'])));
    } else {
      assert.equal(field.length, 1, `AC-6.${row.ex}: one field`);
      assert.equal(fm.data[field[0]], code(row['esperado']));
    }
  });
}

// ------------------------------------------------------------------- AC-7

for (const row of specRows('okf-estrutura-development', 'AC-7')) {
  const target = row.alvo;
  const want = row['esperado'];
  test(`AC-7.${row.ex}: ${target} → ${want}`, () => {
    if (/pii-suspect/.test(target)) {
      const n = Number(/(\d+) arquivos do problema/.exec(target)[1]);
      const files = problemFiles();
      assert.equal(files.length, n, `the problem has ${n} files: ${JSON.stringify(files)}`);
      const hits = fixFull().errors.filter((e) => e.rule === 'pii-suspect' && files.includes(e.file));
      assert.equal(hits.length, Number(want), JSON.stringify(hits));
      return;
    }
    if (/findPii/.test(target)) {
      const n = Number(/(\d+) campos/.exec(target)[1]);
      const fields = specRows('okf-estrutura-development', 'AC-6')
        .map((r) => ({ file: code(r.arquivo), key: spans(r.campo) }))
        .filter((r) => r.key.length === 1);
      assert.equal(fields.length, n, `${n} hand-written fields`);
      let count = 0;
      for (const { file, key } of fields) {
        const v = parseFrontmatter(fixText(file)).data?.[key[0]];
        assert.ok(typeof v === 'string' && v.trim() !== '', `${file}: ${key[0]} exists`);
        count += findPii(v).length;
      }
      assert.equal(count, Number(want));
      return;
    }
    if (/campo `(anonymized|anonymizeSkipped)`/.test(target)) {
      const key = /campo `(anonymized|anonymizeSkipped)`/.exec(target)[1];
      assert.deepEqual(fixMigrateCheck().json[key], JSON.parse(code(want)));
      return;
    }
    if (/^`docs\/[^`]+`$/.test(target.trim())) {
      assert.match(want, /^igual à base$/);
      const rel = code(target).replace(/^docs\//, '');
      assert.equal(fixText(rel), baseText(rel));
      return;
    }
    assert.fail(`AC-7.${row.ex}: no assertion for ${target}`);
  });
}

// ------------------------------------------------------------------- AC-8

for (const row of specRows('okf-estrutura-development', 'AC-8')) {
  const path = row.caminho;
  const want = row['esperado'];
  test(`AC-8.${row.ex}: ${path} → ${want}`, () => {
    if (/^igual à base$/.test(want)) {
      const p = code(path);
      const base = show(BASE, p);
      assert.ok(base !== null, `${p} exists at the base`);
      assert.equal(fixRepoFile(p), base, `${p} is unchanged between the base and the árvore do conserto`);
      return;
    }
    if (/fora de `docs\/` que mudam/.test(path)) {
      assert.match(want, /^nenhum$/);
      const allowed = spans(path).slice(1);
      const isNewTest = (p) => p.endsWith('.test.mjs') && show(BASE, p) === null;
      const extra = changedPaths().filter(
        (p) => !p.startsWith('docs/') && !allowed.filter((a) => !a.includes('*')).includes(p) && !(allowed.includes('*.test.mjs') && isNewTest(p)),
      );
      assert.deepEqual(extra, []);
      return;
    }
    if (/de `docs\/` que mudam/.test(path)) {
      const n = Number(/os (\d+) arquivos do problema/.exec(want)[1]);
      const files = problemFiles();
      assert.equal(files.length, n, `the problem has ${n} files: ${JSON.stringify(files)}`);
      const expected = [...new Set([...files, ...spans(want)])].sort();
      const got = changedPaths()
        .filter((p) => p.startsWith('docs/'))
        .map((p) => p.slice('docs/'.length))
        .sort();
      assert.deepEqual(got, expected);
      return;
    }
    assert.fail(`AC-8.${row.ex}: no assertion for ${path}`);
  });
}

// ------------------------------------------------------------------- R-1

test('R-1: every relative link of the 11 files at the base becomes, in the árvore do conserto, the root-absolute resolve(dir(file), L) with its ?query and #anchor byte for byte', () => {
  const files = specRows('okf-estrutura-development', 'AC-4').map((r) => code(r.arquivo));
  assert.equal(new Set(files).size, 11, 'the 11 files of the problem');
  const wrong = [];
  let seen = 0;
  for (const file of files) {
    const base = findLinks(baseText(file));
    const fix = findLinks(fixText(file));
    assert.equal(fix.length, base.length, `${file} keeps its ${base.length} links`);
    base.forEach((l, i) => {
      if (hrefKind(l.href) !== 'relative') return;
      seen++;
      const want = resolveTarget(file, l.href);
      assert.ok(!want.startsWith('/../'), `${file}: ${l.href} resolves inside docs/`);
      if (fix[i].href !== want || hrefKind(fix[i].href) !== 'absolute') wrong.push({ file, link: i + 1, base: l.href, want, got: fix[i].href });
    });
  }
  assert.ok(seen > 0, 'the base has relative links in the 11 files');
  assert.deepEqual(wrong, []);
});
