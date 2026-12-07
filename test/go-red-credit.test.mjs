// Fix gate-go-spec-rows — AC-5 (parseGoTestJson credits an id only for a
// `func TestX(` declared in a test file of the item in that package; in an
// `existing` file only `<slug> AC-n` credits) and AC-8 (the three readers —
// redCheck, collectFacts, conventionGreps — agree on the credit of an old Go
// test, taking the existing set from existingTestFiles). Rows come from the
// approved spec (specRows); the `go test -json` ndjson, the `*_test.go` text and
// the temp repos are BUILT from each row's prose.
// The reader handed to the parser: { packages, slug, testFilesOf(pkg) → [{ path, text, existing? }] }.
// redCheck runs the Go tests through `.claude/hooks/go-run.mjs`: the fixture repo
// carries a stand-in go-run.mjs that prints the row's ndjson (no docker, no Go).
// Run: node --test .claude/hooks/go-red-credit.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, copyFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';

import { parseGoTestJson, evaluateRed, redCheck } from './red-check.mjs';
import { collectFacts } from './summary-facts.mjs';
import { conventionGreps } from './gate-mechanic.mjs';
import { wf, write, HOOKS } from './test-kit.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');

const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

const spans = (s) => [...String(s).matchAll(/`([^`]*)`/g)].map((m) => m[1]);
const MOD = 'example.com/mod';
const PKG_A = `${MOD}/pkg/a`;
const PKG_B = `${MOD}/pkg/b`;
const OUT_LINE = 'x_test.go:12: got 1, want 2';
const nd = (events) => events.map((e) => JSON.stringify(e)).join('\n') + '\n';

// ---------------------------------------------------------------- AC-5

// The ndjson of a failing (or passing) test `name` (a `/`-path) in `pkg`.
function testEvents(pkg, name, pass) {
  const parts = name.split('/');
  const paths = parts.map((_, i) => parts.slice(0, i + 1).join('/'));
  const ev = paths.map((t) => ({ Action: 'run', Package: pkg, Test: t }));
  if (pass) {
    for (const t of [...paths].reverse()) ev.push({ Action: 'pass', Package: pkg, Test: t });
    ev.push({ Action: 'pass', Package: pkg });
    return ev;
  }
  ev.push({ Action: 'output', Package: pkg, Test: name, Output: `${OUT_LINE}\n` });
  for (const t of [...paths].reverse()) ev.push({ Action: 'fail', Package: pkg, Test: t });
  ev.push({ Action: 'fail', Package: pkg });
  return ev;
}

function scenario5(row) {
  const res = row['result in `go test -json`'];
  const filesCell = row['item test files in the package'];
  const seg = spans(res);
  const pkg = seg.includes('pkg/b') ? PKG_B : PKG_A;
  const named = seg.find((s) => /^Test\w*\//.test(s));
  const test = named ?? seg.find((s) => /^Test\w*$/.test(s)) ?? 'TestX';
  const sub = seg.find((s) => s.startsWith('t.Run('))?.match(/t\.Run\("([^"]*)"\)/)?.[1] ?? null;
  const comment = seg.find((s) => /^\/\/ (s1 )?AC-\d+$/.test(s)) ?? null;
  const name = named ?? (sub ? `${test}/${sub.replaceAll(' ', '_')}` : test);
  const noCompile = /does not compile/.test(res);
  const empty = /empty output/.test(res);
  const pass = /passes/.test(res) && !/fails/.test(res);

  let ndjson = '';
  if (noCompile) {
    ndjson = nd([
      { Action: 'output', Package: PKG_A, Output: 'pkg/a/x_test.go:3:1: undefined: foo\n' },
      { Action: 'fail', Package: PKG_A, FailedBuild: PKG_A },
    ]);
  } else if (!empty) ndjson = nd(testEvents(pkg, name, pass));

  // Files: each `<x>_test.go` span opens a clause that runs to the next one; the word right
  // before the span ("new" / "existing") says whether the file is `existing`.
  const hits = [...filesCell.matchAll(/`(\w+_test\.go)`/g)];
  const files = hits.map((m, i) => {
    const clause = filesCell.slice(m.index, hits[i + 1]?.index ?? filesCell.length);
    const cs = spans(clause);
    const declared = cs.filter((s) => /^func Test\w+\($/.test(s)).map((s) => s.slice(5, -1));
    const mentions = cs.filter((s) => /^(s1 )?AC-\d+$/.test(s));
    const funcs = declared.length || mentions.length ? declared : [test];
    const blocks = ['package a', ''];
    for (const f of funcs) {
      if (comment && f === test) blocks.push(comment, '// filler');
      blocks.push(`func ${f}(t *testing.T) {`, '}', '');
    }
    mentions.forEach((mention, k) => blocks.push(`// ${mention}`, `func TestMention${k}(t *testing.T) {`, '}', ''));
    const dir = cs.find((s) => /^pkg\/\w+$/.test(s)) ?? 'pkg/a';
    const entry = { path: `gateway-go/${dir}/${m[1]}`, text: blocks.join('\n') };
    if (/\bexisting\s*$/.test(filesCell.slice(0, m.index))) entry.existing = true;
    return { dir, entry };
  });
  const reader = {
    packages: [PKG_A],
    slug: 's1',
    testFilesOf: (p) => files.filter((f) => p === `${MOD}/${f.dir}` || p.endsWith(`/${f.dir}`)).map((f) => f.entry),
  };
  const wanted = row['expected: ids'];
  const ids = /none/.test(wanted) ? [] : spans(wanted).filter((s) => /^AC-\d+$/.test(s));
  return { ndjson, reader, ids: [...ids].sort(), noCompile };
}

for (const row of specRows('gate-go-spec-rows', 'AC-5')) {
  test(`AC-5.${row.ex}: ${row['result in `go test -json`']} · ${row['item test files in the package']} → ${row['expected: ids']}`, () => {
    const { ndjson, reader, ids, noCompile } = scenario5(row);
    const results = parseGoTestJson(ndjson, reader);
    assert.ok(Array.isArray(results));
    const union = [...new Set(results.flatMap((r) => r.acs ?? []))].sort();
    assert.deepEqual(union, ids);
    if (noCompile) {
      // A content credit only attributes the failure: a build failure never counts as RED.
      const red = evaluateRed(ids, results);
      assert.deepEqual(red.okAcs, []);
    }
  });
}

// ---------------------------------------------------------------- AC-8

const ENV = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
const git = (cwd, ...args) => {
  const r = spawnSync(
    'git',
    [
      '-c', 'core.hooksPath=/dev/null',
      '-c', 'protocol.file.allow=always',
      '-c', 'user.name=t',
      '-c', 'user.email=t@t',
      '-c', 'commit.gpgsign=false',
      ...args,
    ],
    { cwd, encoding: 'utf8', env: ENV },
  );
  assert.equal(r.status, 0, `git ${args.join(' ')} failed: ${r.stderr}`);
  return r.stdout.trim();
};
const put = (dir, rel, text) => {
  mkdirSync(dirname(join(dir, rel)), { recursive: true });
  writeFileSync(join(dir, rel), text);
};

const TEST_REL = 'gateway-go/pkg/a/a_test.go';
const DOC_AC2 = '# Fix: s1\n\n## Specifications\n- [ ] **AC-2** — two\n\n## Validation\n- Scope: all · Result: PASS\n';
const BASE_TEXT = 'package a\n\nfunc TestOld(t *testing.T) {\n}\n';

// The Go source the row's `content` describes, appended to the file the item changes.
function goSource(content) {
  const cs = spans(content);
  const fn = cs.find((s) => /^func Test\w+\($/.test(s))?.slice(5, -1) ?? 'TestX';
  const run = content.match(/t\.Run\("([^"]*)"/)?.[1] ?? null;
  const comment = cs.find((s) => /^\/\/ (s1 )?AC-\d+$/.test(s)) ?? null;
  const lines = [];
  if (comment) lines.push(comment);
  lines.push(`func ${fn}(t *testing.T) {`);
  if (run) lines.push(`\tt.Run("${run}", func(t *testing.T) {\n\t\tt.Fatalf("got 1, want 2")\n\t})`);
  lines.push('}', '');
  return { fn, run, text: lines.join('\n') };
}

// A stand-in go-run.mjs that prints the failing `go test -json` of one test.
function goRunStub(fn, run) {
  const name = run ? `${fn}/${run.replaceAll(' ', '_')}` : fn;
  return [
    `process.stdout.write(${JSON.stringify(nd(testEvents(PKG_A, name, false)))});`,
    '',
  ].join('\n');
}

// A parent repo on `feature/x` whose development holds a gitlink `gateway-go`
// (module with pkg/a; `a_test.go` in the base commit of the submodule when
// `present`); the item (slug s1) writes `a_test.go` with the row's content.
function itemRepo(row) {
  const baseCell = Object.entries(row).find(([k]) => k.includes("at the submodule's base"))[1];
  const present = /^present/.test(baseCell);
  const src = goSource(row['content']);
  const root = mkdtempSync(join(tmpdir(), 'go-red-credit-'));
  temps.push(root);
  mkdirSync(join(root, '.claude', 'hooks'), { recursive: true });
  for (const f of readdirSync(HOOKS).filter((f) => f.endsWith('.mjs') && !f.endsWith('.test.mjs'))) {
    copyFileSync(join(HOOKS, f), join(root, '.claude', 'hooks', f));
  }
  writeFileSync(join(root, '.claude', 'hooks', 'go-run.mjs'), goRunStub(src.fn, src.run));
  put(root, '.gitignore', '.claude/state/\n');
  put(root, 'README.md', 'x\n');
  git(root, 'init', '-q', '-b', 'development');
  const sub = join(root, 'gateway-go');
  mkdirSync(sub);
  git(sub, 'init', '-q', '-b', 'main');
  put(sub, 'go.mod', `module ${MOD}\n`);
  put(sub, 'pkg/a/x.go', 'package a\n');
  if (present) put(sub, 'pkg/a/a_test.go', BASE_TEXT);
  git(sub, 'add', '-A');
  git(sub, 'commit', '-q', '-m', 'c1');
  const c1 = git(sub, 'rev-parse', 'HEAD');
  git(root, 'update-index', '--add', '--cacheinfo', `160000,${c1},gateway-go`);
  git(root, 'add', '.gitignore', 'README.md', '.claude');
  git(root, 'commit', '-q', '-m', 'base');
  git(root, 'checkout', '-q', '-b', 'feature/x');
  const started = wf(root, ['start', 's1', 'fix', 'auto']);
  assert.equal(started.status, 0, started.stderr);
  assert.equal(started.json.slug, 's1');
  const docRel = started.json.artifacts.doc;
  write(root, docRel, DOC_AC2);
  put(sub, 'pkg/a/a_test.go', present ? BASE_TEXT + '\n' + src.text : `package a\n\n${src.text}`);
  git(sub, 'add', '-A');
  git(sub, 'commit', '-q', '-m', 'item');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'item');
  return { root, doc: DOC_AC2 };
}

for (const row of specRows('gate-go-spec-rows', 'AC-8')) {
  test(`AC-8.${row.ex}: ${row['reader']} · ${Object.entries(row).find(([k]) => k.includes("at the submodule's base"))[1]} · ${row['content']} → credited ${row['expected: AC credited']}`, () => {
    const credits = row['expected: AC credited'] === 'yes';
    const readerName = row['reader'].replaceAll('`', '');
    const { root, doc } = itemRepo(row);
    if (readerName === 'redCheck') {
      const res = redCheck(root, doc);
      if (credits) assert.ok(res.okAcs.includes('AC-2'), `AC-2 credited by red-check: ${JSON.stringify(res)}`);
      else {
        assert.ok(!res.okAcs.includes('AC-2'), `AC-2 not credited by red-check: ${JSON.stringify(res)}`);
        assert.ok(res.missing.includes('AC-2'), JSON.stringify(res));
        assert.equal(res.ok, false);
      }
    } else if (readerName === 'collectFacts') {
      const saved = process.env.NODE_TEST_CONTEXT;
      delete process.env.NODE_TEST_CONTEXT;
      let facts;
      try {
        facts = collectFacts({ cwd: root });
      } finally {
        if (saved !== undefined) process.env.NODE_TEST_CONTEXT = saved;
      }
      const ev = facts.acEvidence.find((a) => a.id === 'AC-2');
      assert.equal(ev?.verified, credits, JSON.stringify(ev));
    } else {
      assert.equal(readerName, 'conventionGreps');
      const g = conventionGreps({ root, files: [TEST_REL], doc, tests: [TEST_REL], added: [] });
      assert.ok(typeof g.acCoverage === 'object', JSON.stringify(g.acCoverage));
      if (credits) assert.ok(g.acCoverage.covered.includes('AC-2'), JSON.stringify(g.acCoverage));
      else assert.ok(g.acCoverage.uncovered.includes('AC-2'), JSON.stringify(g.acCoverage));
    }
  });
}
