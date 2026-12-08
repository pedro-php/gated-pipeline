// defect-origin-trace — AC-11 (origin.mjs git wrapper), AC-12 (resolveOriginItem), R-1 (no author leak).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { resolveOriginItem } from './origin.mjs';
import { existsSync, readFileSync } from 'node:fs';
import { isExcludedPath, safeGitArgs, originContext } from './origin.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
const ORIGIN = join(dirname(fileURLToPath(import.meta.url)), 'origin.mjs');
const SLUG = 'defect-origin-trace';
const NAME = 'Jane Tester';
const MAIL = 'jane@example.test';
const BASE_ENV = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };

function sh(cwd, args, who = {}) {
  const name = who.name ?? NAME;
  const email = who.email ?? MAIL;
  const date = who.date ?? '2026-11-02T12:00:00-03:00';
  const env = {
    ...BASE_ENV,
    GIT_AUTHOR_NAME: name,
    GIT_AUTHOR_EMAIL: email,
    GIT_COMMITTER_NAME: who.cname ?? name,
    GIT_COMMITTER_EMAIL: who.cemail ?? email,
    GIT_AUTHOR_DATE: date,
    GIT_COMMITTER_DATE: date,
  };
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', env });
  if (r.status !== 0) throw new Error(`fixture step ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}
function put(cwd, rel, content) {
  const abs = join(cwd, rel);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, content);
}
function save(cwd, msg, files = {}, who = {}) {
  for (const [rel, c] of Object.entries(files)) put(cwd, rel, c);
  sh(cwd, ['add', '-A'], who);
  sh(cwd, ['commit', '-q', '--allow-empty', '-m', msg], who);
  return sh(cwd, ['rev-parse', 'HEAD']);
}
function newRepo() {
  const cwd = mkdtempSync(join(tmpdir(), 'origin-git-'));
  sh(cwd, ['init', '-q', '-b', 'development']);
  return cwd;
}
function cli(cwd, argv) {
  const r = spawnSync('node', [ORIGIN, 'git', ...argv], { cwd, encoding: 'utf8', env: BASE_ENV });
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '', out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
}
const quoted = (expected) => (expected.match(/"([^"]+)"/) ?? [])[1];
const noLeak = (out) => {
  assert.ok(!out.includes('Jane'), 'output leaks the author name');
  assert.ok(!out.includes('example.test'), 'output leaks the author e-mail');
};

// ---------- AC-11 ----------
function repoA() {
  const cwd = newRepo();
  const s1 = save(cwd, 'feat: one', { 'file.txt': 'line1\nline2\nline3\n', '.env': 'SECRET=abc123\n' });
  const s2 = save(cwd, 'fix: two', { 'file.txt': 'line1\nline2 b\nline3\n' });
  const s3 = save(cwd, 'fix: three', { 'file.txt': 'line1\nline2 b\nline3 c\n' });
  return { cwd, s1, s2, s3 };
}
const refuse = (argv) => () => ({ cwd: repoA().cwd, argv });

const ac11 = {
  a() {
    const r = repoA();
    return { cwd: r.cwd, argv: ['log', '-n', '2', '--', 'file.txt'], check(res) {
      assert.equal(res.status, 0, res.out);
      noLeak(res.out);
      assert.ok(res.out.includes(r.s3.slice(0, 7)) && res.out.includes(r.s2.slice(0, 7)), 'two shas');
      assert.ok(res.out.includes('fix: three') && res.out.includes('fix: two'));
      assert.ok(!res.out.includes('feat: one'));
    } };
  },
  b() {
    const r = repoA();
    return { cwd: r.cwd, argv: ['show', r.s3], check(res) {
      assert.equal(res.status, 0, res.out);
      noLeak(res.out);
      assert.ok(res.out.includes('+line3 c') && res.out.includes('fix: three'));
    } };
  },
  c() {
    const r = repoA();
    return { cwd: r.cwd, argv: ['blame', '-L', '1,3', 'file.txt'], check(res) {
      assert.equal(res.status, 0, res.out);
      noLeak(res.out);
      assert.ok(res.out.includes(r.s1) && res.out.includes(r.s2) && res.out.includes(r.s3), 'sha per line');
      assert.ok(!/^(author|committer)/m.test(res.out), 'no author*/committer* lines');
    } };
  },
  d: refuse(['log', '--format=%an']),
  e: refuse(['push', 'origin']),
  f: refuse(['show', 'HEAD:.env']),
  g: refuse(['grep', 'password', '--', '.claude/state/']),
  h() {
    const r = repoA();
    sh(r.cwd, ['checkout', '-q', '-b', 'tmp']);
    const sa = save(r.cwd, 'feat: archived', { 'x.txt': 'holds term here\n' });
    sh(r.cwd, ['update-ref', 'refs/archive/old', sa]);
    sh(r.cwd, ['checkout', '-q', 'development']);
    sh(r.cwd, ['branch', '-D', 'tmp']);
    return { cwd: r.cwd, argv: ['log', '--all', '-S', 'term'], check(res) {
      assert.equal(res.status, 0, res.out);
      noLeak(res.out);
      assert.ok(res.out.includes(sa.slice(0, 7)) && res.out.includes('feat: archived'));
    } };
  },
  i() {
    const r = repoA();
    sh(r.cwd, ['mv', 'file.txt', 'new-name.txt']);
    const sr = save(r.cwd, 'refactor: rename');
    return { cwd: r.cwd, argv: ['log', '-n', '1', '--follow', '-M', '--', 'new-name.txt'], check(res) {
      assert.equal(res.status, 0, res.out);
      noLeak(res.out);
      assert.ok(res.out.includes(sr.slice(0, 7)) && res.out.includes('refactor: rename'));
    } };
  },
  j() {
    const r = repoA();
    const sj = save(r.cwd, `feat: with trailer\n\nfree body\n\nCo-Authored-By: ${NAME} <${MAIL}>\nSigned-off-by: ${NAME} <${MAIL}>`, { 'y.txt': 'y\n' });
    return { cwd: r.cwd, argv: ['show', sj], check(res) {
      assert.equal(res.status, 0, res.out);
      noLeak(res.out);
      assert.ok(!/co-authored-by/i.test(res.out) && !/signed-off-by/i.test(res.out), 'trailer lines gone');
      assert.ok(res.out.includes('feat: with trailer') && res.out.includes('free body'));
    } };
  },
  k() {
    const r = repoA();
    const sk = save(r.cwd, 'docs: note', { 'note.txt': `Written by ${NAME} yesterday\n` });
    return { cwd: r.cwd, argv: ['show', sk], check(res) {
      assert.equal(res.status, 0, res.out);
      noLeak(res.out);
      assert.ok(res.out.includes('Written by [author] yesterday'), 'name replaced by [author]');
    } };
  },
  l() {
    const r = repoA();
    const sl = save(r.cwd, 'chore: env and a', { '.env': 'SECRET=new999\n', 'a.txt': 'content-a\n' });
    return { cwd: r.cwd, argv: ['show', sl], check(res) {
      assert.equal(res.status, 0, res.out);
      noLeak(res.out);
      assert.ok(res.out.includes('+content-a'));
      assert.ok(!res.out.includes('new999') && !res.out.includes('SECRET') && !/\.env/.test(res.out), '.env diff excluded');
    } };
  },
  m: refuse(['show', 'HEAD:.ENV']),
  n: refuse(['log', '--output=/tmp/x']),
  o: refuse(['-c', 'core.pager=x', 'log']),
  p: refuse(['diff', '--ext-diff', 'HEAD~1']),
  q: refuse(['blame', '-e', 'file.txt']),
  r() {
    const r = repoA();
    const big = Array.from({ length: 3000 }, (_, i) => `big-line-${i}`).join('\n') + '\n';
    save(r.cwd, 'feat: big', { 'big.txt': big });
    return { cwd: r.cwd, argv: ['log', '-p'], check(res) {
      assert.equal(res.status, 0, res.out);
      assert.ok(res.out.includes('output cut at 2000 lines'), 'truncation warning');
      const body = res.stdout.split('\n').filter((l) => l !== '' && !l.includes('output cut'));
      assert.equal(body.length, 2000);
    } };
  },
};

for (const row of specRows('defect-origin-trace', 'AC-11')) {
  test(`AC-11.${row.ex}: ${row.call}`, () => {
    const build = ac11[row.ex];
    assert.ok(build, `no fixture builder for AC-11.${row.ex}`);
    const f = build();
    const res = cli(f.cwd, f.argv);
    if (f.check) return f.check(res);
    assert.equal(res.status, 1, res.out);
    const msg = quoted(row['expected']);
    assert.ok(msg, 'row expected carries a message');
    assert.ok(res.out.includes(msg), `expected "${msg}" in: ${res.out}`);
  });
}

// ---------- AC-12 ----------
const docOf = (dir, slug, day = '2026-11-01') => [`docs/${dir}/${day}-${slug}.md`, `# ${slug}\n`];
const BASE_DATE = '2026-09-01T10:00:00-03:00';
function repo12(docs = []) {
  const cwd = newRepo();
  const files = { 'README.md': 'base\n' };
  for (const [rel, c] of docs) files[rel] = c;
  save(cwd, 'chore: base', files, { date: BASE_DATE });
  return cwd;
}
function viaMerge(cwd, slug, msg, files = {}) {
  sh(cwd, ['checkout', '-q', '-b', `worktree-${slug}`]);
  const sha = save(cwd, msg, files);
  sh(cwd, ['checkout', '-q', 'development']);
  sh(cwd, ['merge', '--no-ff', '-q', '-m', `Merge branch 'worktree-${slug}' into development`, `worktree-${slug}`]);
  return sha;
}
const A = docOf('features', 'item-a');
const B = docOf('fixes', 'item-b', '2026-11-03');
const C = docOf('features', 'item-c', '2026-11-04');
const E = docOf('hotfixes', 'item-e', '2026-11-05');

const ac12 = {
  a() { const cwd = repo12([A]); return { cwd, sha: save(cwd, 'fix(item-a): x', { 'f.txt': '1\n' }) }; },
  b() { const cwd = repo12([A]); return { cwd, sha: save(cwd, 'fix(frontend): x', { [docOf('fixes', 'item-b')[0]]: '# item-b\n' }) }; },
  c() { const cwd = repo12([C]); return { cwd, sha: viaMerge(cwd, 'item-c', 'fix(frontend): x', { 'f.txt': '1\n' }) }; },
  d() { const cwd = repo12(); return { cwd, sha: save(cwd, 'chore: x', { 'f.txt': '1\n' }, { date: '2026-09-20T12:00:00-03:00' }) }; },
  e() { const cwd = repo12(); return { cwd, sha: save(cwd, 'chore: x', { 'f.txt': '1\n' }, { date: '2026-11-02T12:00:00-03:00' }) }; },
  f() { const cwd = repo12([C]); return { cwd, sha: viaMerge(cwd, 'item-c', 'fix(item-z): x', { 'f.txt': '1\n' }) }; },
  g() { const cwd = repo12([A]); return { cwd, sha: '0'.repeat(40) }; },
  h() {
    const cwd = repo12([A]);
    const sha = save(cwd, 'fix(frontend): x', { [docOf('fixes', 'item-d')[0]]: '# item-d\n', [A[0]]: '# item-a\nchanged\n' });
    return { cwd, sha };
  },
  i() {
    const cwd = repo12([B, E]);
    const sha = save(cwd, 'fix(frontend): x', { [E[0]]: '# item-e\nchanged\n', [B[0]]: '# item-b\nchanged\n' });
    return { cwd, sha };
  },
  j() {
    const cwd = repo12([C]);
    viaMerge(cwd, 'item-c', 'fix(frontend): x', { 'f.txt': '1\n' });
    return { cwd, sha: sh(cwd, ['rev-parse', 'HEAD']) };
  },
  k() {
    const cwd = repo12([C]);
    sh(cwd, ['branch', 'worktree-item-c']);
    const sha = save(cwd, 'chore: x', { 'f.txt': '1\n' });
    sh(cwd, ['checkout', '-q', 'worktree-item-c']);
    sh(cwd, ['merge', '--no-ff', '-q', '-m', "Merge branch 'development' into worktree-item-c", 'development']);
    sh(cwd, ['checkout', '-q', 'development']);
    return { cwd, sha };
  },
  l() { const cwd = repo12(); return { cwd, sha: save(cwd, 'chore: x', { 'f.txt': '1\n' }, { date: '2026-10-01T01:00:00-03:00' }) }; },
  m() { const cwd = repo12(); return { cwd, sha: save(cwd, 'chore: x', { 'f.txt': '1\n' }, { date: '2026-09-30T23:30:00-03:00' }) }; },
};
const expected = (want) => {
  const m = want.match(/^`([^`]+)`/);
  if (m) return m[1];
  assert.ok(/^null/.test(want), `unparsable expected: ${want}`);
  return null;
};

for (const row of specRows('defect-origin-trace', 'AC-12')) {
  test(`AC-12.${row.ex}: ${row['commit in the test repo']}`, () => {
    const build = ac12[row.ex];
    assert.ok(build, `no fixture builder for AC-12.${row.ex}`);
    const { cwd, sha } = build();
    assert.equal(resolveOriginItem(sha, { cwd }), expected(row['expected']));
  });
}

// ---------- R-1 ----------
test('R-1: no accepted call of origin.mjs git outputs an author or committer name or e-mail (30+ generated repos)', () => {
  let seed = 7;
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  const firsts = ['Jane', 'John', 'Alice', 'Robert', 'Eustace'];
  const lasts = ['Tester', 'Example', 'Smith Demo', 'Fictional'];
  const subs = [
    () => ['log'],
    () => ['log', '-n', String(1 + rnd(3))],
    () => ['log', '-p'],
    () => ['log', '--all', '-S', 'content'],
    () => ['log', '--follow', '--', 'file.txt'],
    (c) => ['show', c.shas[rnd(c.shas.length)]],
    () => ['blame', 'file.txt'],
    () => ['blame', '-L', '1,2', 'file.txt'],
    () => ['diff', 'HEAD~1'],
    () => ['grep', 'content'],
  ];
  for (let i = 0; i < 32; i++) {
    const cwd = newRepo();
    const people = [0, 1, 2].map((k) => {
      const name = `${firsts[rnd(firsts.length)]} ${lasts[rnd(lasts.length)]}${k}`;
      return { name, email: `${name.split(' ')[0].toLowerCase()}${i}${k}@example.test` };
    });
    const shas = [];
    for (let k = 0; k < 3; k++) {
      const p = people[k];
      const cm = people[(k + 1) % 3];
      const mention = rnd(2) ? `by ${p.name} <${p.email}>\n` : '';
      shas.push(save(cwd, `feat: step ${k}\n\nCo-Authored-By: ${cm.name} <${cm.email}>`, {
        'file.txt': `content ${k}\nsecond ${k}\n${mention}`,
      }, { name: p.name, email: p.email, cname: cm.name, cemail: cm.email, date: `2026-11-0${k + 1}T12:00:00-03:00` }));
    }
    const ctx = { shas };
    for (let n = 0; n < 3; n++) {
      const argv = subs[rnd(subs.length)](ctx);
      const res = cli(cwd, argv);
      assert.equal(res.status, 0, `case ${i} ${argv.join(' ')}: ${res.out}`);
      assert.ok(res.out.trim().length > 0, `case ${i} ${argv.join(' ')}: an accepted call prints something`);
      for (const p of people) {
        assert.ok(!res.out.includes(p.name), `case ${i} ${argv.join(' ')} leaks name ${p.name}`);
        assert.ok(!res.out.includes(p.email), `case ${i} ${argv.join(' ')} leaks e-mail ${p.email}`);
      }
    }
  }
});

// ---------- gate round 1 (folded) ----------
for (const sub of ['show', 'diff']) {
  test(`defect-origin-trace AC-11: git ${sub} -U never hands the next token to git (-U --output writes no file)`, () => {
    const { cwd } = repoA();
    const target = join(cwd, 'written-by-the-tracer.txt');
    const res = cli(cwd, [sub, '-U', `--output=${target}`, sub === 'show' ? 'HEAD' : 'HEAD~1']);
    assert.equal(existsSync(target), false, `the read-only wrapper wrote ${target}`);
    assert.equal(res.status, 1, res.out);
  });
}

test('defect-origin-trace AC-11: git show -U <rev>:.env never prints the excluded blob; -U<n> and --unified=<n> still pass', () => {
  const { cwd, s3 } = repoA();
  const bare = cli(cwd, ['show', '-U', 'HEAD:.env']);
  assert.ok(!bare.out.includes('SECRET'), `leak: ${bare.out}`);
  assert.equal(bare.status, 1, bare.out);
  for (const flag of ['-U1', '--unified=0']) {
    const res = cli(cwd, ['show', flag, s3]);
    assert.equal(res.status, 0, res.out);
    assert.ok(res.out.includes('+line3 c'), res.out);
  }
});

test('defect-origin-trace AC-11: a flag value taken from the next token never starts with "-" (git would read it as an option)', () => {
  for (const argv of [['log', '-S', '--output=/tmp/x'], ['log', '--grep', '--format=%an'], ['blame', '-L', '--porcelain', 'a.txt'],
    ['show', '--diff-filter', '--output=/tmp/x', 'HEAD'], ['grep', '-e', '--open-files-in-pager']]) {
    assert.equal(safeGitArgs(argv).ok, false, argv.join(' '));
  }
  for (const argv of [['log', '-S-x'], ['log', '--grep=-x'], ['log', '-n', '3'], ['blame', '-L', '1,3', 'a.txt']]) {
    assert.equal(safeGitArgs(argv).ok, true, argv.join(' '));
  }
});

test('defect-origin-trace AC-11: log --follow never prints an excluded file through a glob, pathspec magic or a directory', () => {
  const cwd = newRepo();
  save(cwd, 'feat: one', { 'a.txt': 'one\n', '.env': 'SECRET=abc123\n', '.env.example': 'SECRET=ex1\n', 'deploy/registry/.env': 'SECRET=dir1\n', 'deploy/registry/a.txt': 'a\n' });
  save(cwd, 'fix: two', { 'a.txt': 'two\n', '.env': 'SECRET=new999\n', '.env.example': 'SECRET=ex2\n', 'deploy/registry/.env': 'SECRET=dir2\n' });
  for (const p of ['[.]env', '.e?v', '*env', ':(top).env.example', ':(icase).ENV', 'deploy/registry']) {
    const res = cli(cwd, ['log', '--follow', '-p', '--', p]);
    assert.ok(!res.out.includes('SECRET'), `pathspec ${p} leaks an excluded file:\n${res.out}`);
  }
  const plain = cli(cwd, ['log', '--follow', '-p', '--', 'a.txt']);
  assert.equal(plain.status, 0, plain.out);
  assert.ok(plain.out.includes('+two') && !plain.out.includes('SECRET'), plain.out);
});

test('defect-origin-trace AC-11: isExcludedPath sees through pathspec magic', () => {
  for (const p of [':(top).env', ':(icase).ENV', ':(top,icase)server/.env.local', ':/.env', ':!.env', ':^.env', ':/:.env', ':(glob).claude/state/x.json']) {
    assert.equal(isExcludedPath(p), true, p);
  }
  for (const p of [':(top)README.md', ':/docs/fixes/x.md']) assert.equal(isExcludedPath(p), false, p);
});

test('defect-origin-trace AC-12: a commit touching an index.md resolves to the dated item doc, never to index', () => {
  const cwd = repo12([B, ['docs/fixes/index.md', '# Fixes\n']]);
  const both = save(cwd, 'fix(frontend): x', { 'docs/fixes/index.md': '# Fixes\n- item-b\n', [B[0]]: '# item-b\nchanged\n' });
  assert.equal(resolveOriginItem(both, { cwd }), 'item-b');
  const onlyIndex = save(cwd, 'docs(index): x', { 'docs/fixes/index.md': '# Fixes\n- item-b\n- other\n' });
  assert.equal(resolveOriginItem(onlyIndex, { cwd }), null);
});

test('defect-origin-trace AC-12: origin.mjs resolve <sha> prints the origin item, pre-pipeline or null', () => {
  const cwd = repo12([A]);
  const run = (...argv) => spawnSync('node', [ORIGIN, 'resolve', ...argv], { cwd, encoding: 'utf8', env: BASE_ENV });
  const sa = save(cwd, 'fix(item-a): x', { 'f.txt': '1\n' });
  for (const sha of [sa, sa.slice(0, 7)]) {
    const r = run(sha);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, 'item-a\n');
  }
  const old = save(cwd, 'chore: x', { 'g.txt': '1\n' }, { date: '2026-09-20T12:00:00-03:00' });
  assert.equal(run(old).stdout.normalize('NFC'), 'pre-pipeline\n'.normalize('NFC'));
  const ghost = run('0'.repeat(40));
  assert.equal(ghost.status, 0, ghost.stderr);
  assert.equal(ghost.stdout, 'null\n');
  const none = run();
  assert.equal(none.status, 1);
  assert.match(none.stderr, /usage: origin\.mjs resolve <sha>/);
});

test('defect-origin-trace AC-12: the origin-tracer is told to map candidate commits through gated origin resolve', () => {
  const agent = readFileSync(join(dirname(ORIGIN), '..', 'agents', 'origin-tracer.md'), 'utf8');
  assert.match(agent, /gated origin resolve <sha>/);
});

test('defect-origin-trace AC-4: a human author whose first name is Claude is an author, redacted from the wrapper log', () => {
  const cwd = newRepo();
  const who = { name: 'Claude Dupont', email: 'claude.dupont@example.test' };
  save(cwd, 'fix: Claude Dupont touched this (claude.dupont@example.test)', { 'a.txt': 'x\n' }, who);
  save(cwd, 'feat: robot\n\nCo-Authored-By: Claude <noreply@anthropic.com>', { 'b.txt': 'y\n' });
  const out = cli(cwd, ['log', '-n', '2']).out;
  assert.ok(!out.includes('Dupont'), `leaks name: ${out}`);
  assert.ok(!out.includes('example.test'), `leaks e-mail: ${out}`);
  const { authors } = originContext({ cwd });
  assert.ok(authors.includes('Claude Dupont'), 'a person named Claude is an author');
  assert.ok(!authors.some((a) => /noreply/.test(a)), 'the Claude co-author robot is not');
});
