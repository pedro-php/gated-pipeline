// Fix gate-roda-go-submodulo — AC-7 (parseGoTestJson / classifyGoFailure), AC-8 (the
// red-check plan and run of the Go tests), R-1, R-5. Rows come from the approved spec;
// the `go test -json` ndjson and the `*_test.go` text of each row are BUILT from the
// row's prose. The reader handed to the parser is
// { packages: string[], testFilesOf(pkg) → [{ path, text }] }.
// Run: node --test .claude/hooks/go-submodulo-red.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, chmodSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';

import { parseGoTestJson, classifyGoFailure, evaluateRed, planRuns, runItemTests } from './red-check.mjs';
import { commandArgv, hookRegistry } from './packages.mjs';
import { HOOKS, copyModuleTree } from './test-kit.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');

const segments = (prose) => [...String(prose).matchAll(/`([^`]+)`/g)].map((m) => m[1]);
const idsIn = (text) => [...new Set([...String(text).matchAll(/\b(?:AC|R)-\d+\b/g)].map((m) => m[0]))];
const PKG = 'example.com/mod/pkg/a';
const FILE = 'gateway-go/pkg/a/x_test.go';
const DEFAULT_OUT = 'x_test.go:12: got 1, want 2';

function testFile(entries) {
  // entries: [{ name, id|null, dist }] — the `// id` comment sits `dist` lines above `func`.
  const lines = ['package a', ''];
  for (const e of entries) {
    if (e.id) {
      lines.push(`// ${e.id}`);
      for (let i = 1; i < e.dist; i++) lines.push('// filler');
    }
    lines.push(`func ${e.name}(t *testing.T) {`, '}');
    for (let i = 0; i < 8; i++) lines.push('');
  }
  return lines.join('\n');
}

function scenario(row) {
  const prose = row['result in `go test -json`'];
  const seg = segments(prose);
  const pkgOnly = /does not compile|setup failed|empty output/.test(prose);
  let tests = seg.filter((s) => /^Test\w*$/.test(s));
  if (!tests.length) tests = ['TestX'];
  const sub = seg.find((s) => s.startsWith('t.Run('))?.match(/t\.Run\("([^"]*)"\)/)?.[1] ?? null;
  const comment = seg.find((s) => /^\/\/ (AC|R)-\d+$/.test(s))?.slice(3) ?? null;
  const dist = Number(prose.match(/(\d+) lines above/)?.[1] ?? 2);
  const skip = seg.includes('t.Skip');
  const pass = /passes/.test(prose) && !/fails/.test(prose);
  const outs = seg.filter((s) => !/^Test\w*$/.test(s) && !s.startsWith('t.') && !s.startsWith('// ') && s !== 'FailedBuild');
  const failedBuild = seg.includes('FailedBuild');
  const crash = outs.some((o) => /^fatal error:|^panic: test timed out/.test(o));
  const testIds = { TestX: comment ?? (sub ? null : 'AC-1'), TestY: 'AC-2' };
  const entries = ['TestX', 'TestY'].map((name) => ({ name, id: testIds[name], dist: name === 'TestX' ? dist : 2 }));
  const text = testFile(entries);
  const files = [{ path: FILE, text }];
  const reader = { packages: [PKG], testFilesOf: (p) => (PKG.endsWith(p) || p.endsWith('pkg/a') ? files : []) };

  const ev = [];
  const out = (o, test) => ev.push({ Action: 'output', Package: PKG, ...(test ? { Test: test } : {}), Output: `${o}\n` });
  const outputLines = outs.length || skip || pass ? outs : [DEFAULT_OUT];
  let nd = '';
  if (pkgOnly) {
    for (const o of outs) out(o);
    ev.push({ Action: 'fail', Package: PKG, ...(failedBuild ? { FailedBuild: PKG } : {}) });
    nd = outs.length || failedBuild ? ev.map((e) => JSON.stringify(e)).join('\n') : '';
  } else {
    for (const t of tests) ev.push({ Action: 'run', Package: PKG, Test: t });
    if (crash) {
      for (const o of outs) out(o);
      ev.push({ Action: 'fail', Package: PKG });
    } else if (skip || pass) {
      for (const t of tests) ev.push({ Action: skip ? 'skip' : 'pass', Package: PKG, Test: t });
      ev.push({ Action: pass ? 'pass' : 'skip', Package: PKG });
    } else if (sub) {
      const subName = `TestX/${sub.replaceAll(' ', '_')}`;
      ev.push({ Action: 'run', Package: PKG, Test: subName });
      for (const o of outputLines) out(o, subName);
      ev.push(
        { Action: 'fail', Package: PKG, Test: subName },
        { Action: 'fail', Package: PKG, Test: 'TestX' },
        { Action: 'fail', Package: PKG },
      );
    } else {
      for (const t of tests) {
        for (const o of outputLines) out(o, t);
        ev.push({ Action: 'fail', Package: PKG, Test: t });
      }
      ev.push({ Action: 'fail', Package: PKG });
    }
    nd = ev.map((e) => JSON.stringify(e)).join('\n');
  }
  const ndjson = nd ? `go: downloading something\n${nd}\n` : '';

  const wanted = row['expected: ids'];
  const wseg = segments(wanted);
  let ids;
  if (/none/.test(wanted)) ids = [];
  else if (wseg.some((s) => /^(AC|R)-\d+$/.test(s))) ids = wseg.filter((s) => /^(AC|R)-\d+$/.test(s));
  else if (/_test\.go/.test(wanted)) ids = idsIn(text);
  else ids = tests.map((t) => testIds[t]).filter(Boolean);
  const rawOut = (pkgOnly ? outs : outputLines).join('\n');
  return { ndjson, reader, ids: [...new Set(ids)].sort(), rawOut };
}

for (const row of specRows('gate-roda-go-submodulo', 'AC-7')) {
  test(`AC-7.${row.ex}: ${row['result in `go test -json`']}`, () => {
    const { ndjson, reader, ids, rawOut } = scenario(row);
    const results = parseGoTestJson(ndjson, reader);
    assert.ok(Array.isArray(results));
    for (const r of results) assert.equal(r.kind, 'unit');
    const union = [...new Set(results.flatMap((r) => r.acs ?? []))].sort();
    assert.deepEqual(union, ids);
    if (!ids.length) return;
    const status = row['expected: status'].replaceAll('`', '');
    const hit = results.filter((r) => r.acs.some((a) => ids.includes(a)));
    assert.ok(hit.length > 0);
    for (const r of hit) assert.equal(r.status, status);
    const reason = row['expected: reason'];
    if (status === 'failed' && (reason === 'right' || reason === 'wrong')) {
      const red = evaluateRed(ids, results);
      if (reason === 'right') {
        assert.deepEqual([...red.okAcs].sort(), ids);
        assert.deepEqual(red.wrongReason, []);
        assert.equal(classifyGoFailure(rawOut), 'right');
      } else {
        assert.deepEqual(red.wrongReason.map((w) => w.ac).sort(), ids);
        assert.deepEqual(red.okAcs, []);
        assert.equal(classifyGoFailure(rawOut), 'wrong');
      }
    }
  });
}

// R-5: a reason is short — no absolute host path, no raw multi-line output.
test('R-5: a Go result message carries no absolute host path and no raw multi-line output', () => {
  const abs = '/home/someone/work/gateway-go/pkg/a/x_test.go';
  const raw = Array.from({ length: 40 }, (_, i) => `${abs}:${i}: got ${i}, want ${i + 1}`);
  const ev = [
    { Action: 'run', Package: PKG, Test: 'TestX' },
    ...raw.map((l) => ({ Action: 'output', Package: PKG, Test: 'TestX', Output: `${l}\n` })),
    { Action: 'fail', Package: PKG, Test: 'TestX' },
    { Action: 'fail', Package: PKG },
  ];
  const files = [{ path: FILE, text: testFile([{ name: 'TestX', id: 'AC-1', dist: 2 }]) }];
  const reader = { packages: [PKG], testFilesOf: () => files };
  const results = parseGoTestJson(ev.map((e) => JSON.stringify(e)).join('\n'), reader);
  assert.ok(results.length > 0);
  for (const r of results) {
    assert.doesNotMatch(String(r.message), /\/home\/|\/tmp\//);
    assert.doesNotMatch(String(r.message), /\n/);
    assert.ok(String(r.message).length <= 300);
  }
});

// ---------------------------------------------------------------- AC-8 / R-1 seam

const CANNED = [
  { Action: 'run', Package: PKG, Test: 'TestX' },
  { Action: 'run', Package: PKG, Test: 'TestX/AC-1_a' },
  { Action: 'output', Package: PKG, Test: 'TestX/AC-1_a', Output: `${DEFAULT_OUT}\n` },
  { Action: 'fail', Package: PKG, Test: 'TestX/AC-1_a' },
  { Action: 'fail', Package: PKG, Test: 'TestX' },
  { Action: 'fail', Package: PKG },
]
  .map((e) => JSON.stringify(e))
  .join('\n');

function seam(files) {
  const root = mkdtempSync(join(tmpdir(), 'go-red-'));
  const hooks = join(root, '.claude', 'hooks');
  const bin = join(root, 'bin');
  mkdirSync(hooks, { recursive: true });
  mkdirSync(bin);
  writeFileSync(
    join(hooks, 'go-run.mjs'),
    [
      "import { writeFileSync } from 'node:fs';",
      "import { dirname, join } from 'node:path';",
      "import { fileURLToPath } from 'node:url';",
      "writeFileSync(join(dirname(fileURLToPath(import.meta.url)), 'argv.json'), JSON.stringify(process.argv.slice(2)));",
      `process.stdout.write(${JSON.stringify(CANNED)} + '\\n');`,
      '',
    ].join('\n'),
  );
  for (const p of ['npx', 'docker']) {
    writeFileSync(join(bin, p), `#!/bin/sh\necho ${p} >> "${join(root, 'forbidden.txt')}"\nexit 1\n`);
    chmodSync(join(bin, p), 0o755);
  }
  for (const f of files) {
    mkdirSync(join(root, f, '..'), { recursive: true });
    writeFileSync(join(root, f), f.endsWith('.go') ? testFile([{ name: 'TestX', id: 'AC-1', dist: 2 }]) : '{}');
  }
  const savedPath = process.env.PATH;
  const savedCtx = process.env.NODE_TEST_CONTEXT;
  process.env.PATH = `${bin}:${savedPath}`;
  delete process.env.NODE_TEST_CONTEXT;
  let results;
  try {
    results = runItemTests(root, files, hookRegistry());
  } finally {
    process.env.PATH = savedPath;
    if (savedCtx !== undefined) process.env.NODE_TEST_CONTEXT = savedCtx;
  }
  const argvFile = join(hooks, 'argv.json');
  const out = {
    results,
    argv: existsSync(argvFile) ? JSON.parse(readFileSync(argvFile, 'utf8')) : null,
    forbidden: existsSync(join(root, 'forbidden.txt')),
  };
  rmSync(root, { recursive: true, force: true });
  return out;
}

for (const row of specRows('gate-roda-go-submodulo', 'AC-8')) {
  test(`AC-8.${row.ex}: ${row['item tests']}`, () => {
    const files = segments(row['item tests']);
    const keys = segments(row['expected: plan key']);
    const plan = planRuns(files, hookRegistry());
    if (!keys.length) assert.equal(plan['gateway-go'], undefined);
    for (const k of keys) {
      assert.deepEqual(plan[k], files.filter((f) => f.startsWith(`${k}/`)));
    }
    const goFiles = files.filter((f) => f.startsWith('gateway-go/') && f.endsWith('_test.go'));
    const cmd = segments(row['expected: command']).find((s) => s.startsWith('node '));
    const run = seam(files.filter((f) => f.startsWith('gateway-go/')));
    assert.equal(run.forbidden, false, 'Go never goes through npx or docker directly');
    if (!cmd) {
      assert.equal(run.argv, null);
      assert.deepEqual(run.results, []);
      return;
    }
    const tokens = cmd.split(' ');
    assert.equal(tokens[1], '.claude/hooks/go-run.mjs');
    assert.deepEqual(run.argv, tokens.slice(2));
    assert.ok(goFiles.length > 0);
    const failed = run.results.filter((r) => r.status === 'failed' && (r.acs ?? []).includes('AC-1'));
    assert.ok(failed.length > 0, 'the ndjson of go-run comes back parsed');
    assert.ok(run.results.every((r) => r.kind === 'unit'));
  });
}

// R-1: the command red-check plans for gateway-go passes commandArgv, program `node`.
test('R-1: the red-check command for gateway-go is a node argv; Go and docker only through go-run.mjs', () => {
  for (const row of specRows('gate-roda-go-submodulo', 'AC-8')) {
    const cmd = segments(row['expected: command']).find((s) => s.startsWith('node '));
    if (!cmd) continue;
    const argv = commandArgv(cmd);
    assert.equal(argv[0], 'node');
    assert.equal(argv[1], '.claude/hooks/go-run.mjs');
  }
  const run = seam(['gateway-go/pkg/a/x_test.go']);
  assert.equal(run.forbidden, false);
  assert.ok(run.argv, 'go-run.mjs was the program that ran the Go tests');
});

// A go-run.mjs stand-in that prints a failing `go test -json` and then ends as
// the heavy queue does: the hotfix line on stderr, exit GO_STUB_EXIT. It
// re-exports the real module (kept as go-run-real.mjs) for every importer.
const QUEUED_GO_RUN = [
  "import { resolve } from 'node:path';",
  "import { fileURLToPath } from 'node:url';",
  "export * from './go-run-real.mjs';",
  'if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {',
  `  process.stdout.write(${JSON.stringify(CANNED)} + '\\n');`,
  "  process.stderr.write('heavy: preempted by hotfix fix/hot-a, requeued\\n');",
  '  process.exit(Number(process.env.GO_STUB_EXIT));',
  '}',
  '',
].join('\n');

test('gate-roda-go-submodulo AC-3: a go-run that ends in the heavy queue (75, 76) gives no Go verdict — runItemTests throws with that exit', async () => {
  const root = mkdtempSync(join(tmpdir(), 'go-red-queue-'));
  try {
    const hooks = join(root, '.claude', 'hooks');
    mkdirSync(hooks, { recursive: true });
    copyModuleTree(join(HOOKS, 'go-run.mjs'), hooks, 'go-run-real.mjs');
    writeFileSync(join(hooks, 'go-run.mjs'), QUEUED_GO_RUN);
    mkdirSync(join(root, 'gateway-go', 'pkg', 'a'), { recursive: true });
    writeFileSync(join(root, FILE), testFile([{ name: 'TestX', id: 'AC-1', dist: 2 }]));
    const savedCtx = process.env.NODE_TEST_CONTEXT;
    delete process.env.NODE_TEST_CONTEXT;
    try {
      for (const code of [75, 76]) {
        process.env.GO_STUB_EXIT = String(code);
        let thrown = null;
        let results = null;
        try {
          results = runItemTests(root, [FILE], hookRegistry());
        } catch (e) {
          thrown = e;
        }
        assert.equal(thrown?.exit, code, `go-run exit ${code} was read as a test result: ${JSON.stringify(results)}`);
        assert.equal(thrown.name, 'QueueExit');
        assert.match(thrown.message, /^heavy: preempted by hotfix fix\/hot-a, requeued$/m);
      }
    } finally {
      delete process.env.GO_STUB_EXIT;
      if (savedCtx !== undefined) process.env.NODE_TEST_CONTEXT = savedCtx;
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('gate-roda-go-submodulo AC-3: `wf stage implementation` and `red-check.mjs` end with the queue exit of go-run — the queue line on stderr, no verdict, no lock', { timeout: 120000 }, async () => {
  const { spawnSync } = await import('node:child_process');
  const { renameSync } = await import('node:fs');
  const kit = await import('./test-kit.mjs');
  const { legacyItem } = await import('./heavy-kit.mjs');
  const { readState } = await import('./state.mjs');
  const root = kit.makeRepo();
  try {
    const started = kit.wf(root, ['start', 'x', 'fix', 'auto']);
    assert.equal(started.status, 0, started.stderr);
    legacyItem(root);
    kit.write(root, started.json.artifacts.doc, kit.featureDoc());
    const toTests = kit.wf(root, ['stage', 'tests']);
    assert.equal(toTests.status, 0, toTests.stderr);
    // The item writes a Go test in the fork (untracked there), its gitlink in the parent.
    const sub = join(root, 'gateway-go');
    mkdirSync(join(sub, 'pkg', 'a'), { recursive: true });
    kit.git(sub, ['init', '-q', '-b', 'main']);
    writeFileSync(join(sub, 'pkg', 'a', 'x.go'), 'package a\n');
    kit.git(sub, ['add', '-A']);
    kit.git(sub, ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'base']);
    kit.git(root, ['add', 'gateway-go']);
    kit.git(root, ['commit', '-qm', 'pointer']);
    writeFileSync(join(root, FILE), testFile([{ name: 'TestX', id: 'AC-1', dist: 2 }]));
    const hooks = join(root, '.claude', 'hooks');
    renameSync(join(hooks, 'go-run.mjs'), join(hooks, 'go-run-real.mjs'));
    writeFileSync(join(hooks, 'go-run.mjs'), QUEUED_GO_RUN);
    const env = { ...process.env, CLAUDE_CODE_SESSION_ID: 's-1', CLAUDE_CODE_CHILD_SESSION: '' };
    delete env.NODE_TEST_CONTEXT;
    for (const code of [75, 76]) {
      const r = spawnSync(process.execPath, [join(hooks, 'wf.mjs'), 'stage', 'implementation'], {
        cwd: root,
        encoding: 'utf8',
        env: { ...env, GO_STUB_EXIT: String(code) },
      });
      assert.equal(r.status, code, `wf stage implementation: ${r.stdout}\n${r.stderr}`);
      assert.match(r.stderr, /^heavy: preempted by hotfix fix\/hot-a, requeued$/m);
      const state = readState(root);
      assert.equal(state.stage, 'tests', 'the move did not happen');
      assert.equal(state.testLock, undefined, 'no lock was taken');
      const cli = spawnSync(process.execPath, [join(hooks, 'red-check.mjs')], { cwd: root, encoding: 'utf8', env: { ...env, GO_STUB_EXIT: String(code) } });
      assert.equal(cli.status, code, `red-check.mjs: ${cli.stdout}\n${cli.stderr}`);
      assert.match(cli.stderr, /^heavy: preempted by hotfix fix\/hot-a, requeued$/m);
      assert.equal(cli.stdout, '', 'no verdict is printed');
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// hooks-tests-vermelhos AC-1: copyModuleTree copies a module and every relative import.
const treeOf = (files) => {
  const src = mkdtempSync(join(tmpdir(), 'cmt-src-'));
  const dst = mkdtempSync(join(tmpdir(), 'cmt-dst-'));
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(join(src, rel, '..'), { recursive: true });
    writeFileSync(join(src, rel), text);
  }
  return { src, dst, done: () => { rmSync(src, { recursive: true, force: true }); rmSync(dst, { recursive: true, force: true }); } };
};
const errOf = (fn) => {
  try { fn(); } catch (e) { return e; }
  return null;
};
for (const row of specRows('hooks-tests-vermelhos', 'AC-1')) {
  test(`hooks-tests-vermelhos AC-1.${row.ex}: ${row['source module and its imports']}`, async () => {
    if (row.ex === 'a' || row.ex === 'b') {
      const code = row.ex === 'a' ? 75 : 76;
      const root = mkdtempSync(join(tmpdir(), 'go-red-tree-'));
      try {
        const hooks = join(root, '.claude', 'hooks');
        mkdirSync(hooks, { recursive: true });
        const copied = copyModuleTree(join(HOOKS, 'go-run.mjs'), hooks, 'go-run-real.mjs');
        const COPY_COL = 'expected: copied into destination';
        let listed = row[COPY_COL];
        const ref = /^same as (\w+)$/.exec(listed.trim());
        if (ref) {
          const target = specRows('hooks-tests-vermelhos', 'AC-1').find((r) => r.ex === ref[1]);
          assert.ok(target, `row ${ref[1]} referenced by row ${row.ex} exists`);
          listed = target[COPY_COL];
        }
        for (const f of ['go-run-real.mjs', 'run-as-main.mjs', 'heavy-slot.mjs']) {
          assert.ok(copied.includes(f), `${f} copied: ${copied.join(',')}`);
          assert.ok(listed.includes(f), `${f} listed by the row`);
        }
        assert.ok(row['expected: result'].includes(String(code)), 'the row names the exit code');
        for (const f of copied) assert.ok(existsSync(join(hooks, f)), `${f} exists in the destination`);
        assert.deepEqual(copied, [...copied].sort());
        writeFileSync(join(hooks, 'go-run.mjs'), QUEUED_GO_RUN);
        mkdirSync(join(root, 'gateway-go', 'pkg', 'a'), { recursive: true });
        writeFileSync(join(root, FILE), testFile([{ name: 'TestX', id: 'AC-1', dist: 2 }]));
        const savedCtx = process.env.NODE_TEST_CONTEXT;
        delete process.env.NODE_TEST_CONTEXT;
        process.env.GO_STUB_EXIT = String(code);
        try {
          const thrown = errOf(() => runItemTests(root, [FILE], hookRegistry()));
          assert.equal(thrown?.name, 'QueueExit');
          assert.equal(thrown.exit, code);
        } finally {
          delete process.env.GO_STUB_EXIT;
          if (savedCtx !== undefined) process.env.NODE_TEST_CONTEXT = savedCtx;
        }
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
      return;
    }
    const cases = {
      c: { files: { 'a.mjs': "import './b.mjs';\n", 'b.mjs': "import './sub/c.mjs';\n", 'sub/c.mjs': 'export const c = 1;\n' }, want: ['a.mjs', 'b.mjs', 'sub/c.mjs'], load: true },
      d: { files: { 'a.mjs': "import './b.mjs';\n", 'b.mjs': "import './a.mjs';\n" }, want: ['a.mjs', 'b.mjs'] },
      e: { files: { 'a.mjs': "import fs from 'node:fs';\nimport x from 'package-x';\n" }, want: ['a.mjs'] },
      f: { files: { 'a.mjs': "import './missing.mjs';\n" }, fail: ['./missing.mjs', 'a.mjs'] },
      g: { files: { 'a.mjs': 'export const a = 1;\n' }, want: ['a.mjs'] },
      h: { files: { 'a.mjs': `await import('./${'d'}.mjs');\n`, 'd.mjs': 'export const d = 1;\n' }, want: ['a.mjs', 'd.mjs'] },
      i: { files: { 'a.mjs': "export { x } from './e.mjs';\nimport './f.mjs';\n", 'e.mjs': 'export const x = 1;\n', 'f.mjs': 'export const f = 1;\n' }, want: ['a.mjs', 'e.mjs', 'f.mjs'] },
      j: { files: { 'a.mjs': "import './b';\n", 'b.mjs': 'export const b = 1;\n' }, fail: ['./b'] },
      k: { files: {}, source: 'does-not-exist.mjs', fail: ['does-not-exist.mjs'] },
      l: { files: { 'sub/a.mjs': "import '../outside.mjs';\n", 'outside.mjs': 'export const o = 1;\n' }, source: 'sub/a.mjs', fail: ['../outside.mjs'], name: 'a.mjs' },
    };
    const c = cases[row.ex];
    const t = treeOf(c.files);
    try {
      const run = () => copyModuleTree(join(t.src, c.source ?? 'a.mjs'), t.dst, c.name ?? 'a.mjs');
      if (c.fail) {
        const e = errOf(run);
        assert.ok(e, 'throws');
        for (const part of c.fail) {
          assert.ok(String(e.message).includes(part), `message "${e.message}" carries ${part}`);
          if (row.ex !== 'k') assert.ok(row['expected: result'].includes(part), `${part} named by the row`);
        }
        if (row.ex === 'l') assert.equal(existsSync(join(t.dst, '..', 'outside.mjs')), false);
        return;
      }
      const copied = run();
      assert.deepEqual(copied, c.want);
      for (const f of c.want) assert.ok(row['expected: copied into destination'].includes(f), `${f} listed by the row`);
      for (const f of c.want) assert.ok(existsSync(join(t.dst, f)), `${f} copied`);
      if (row.ex === 'e') assert.deepEqual(readdirSync(t.dst), ['a.mjs']);
      if (c.load) for (const f of c.want) await import(pathToFileURL(join(t.dst, f)).href);
    } finally {
      t.done();
    }
  });
}

// hooks-tests-vermelhos AC-1: comments, strings, template and regex literals neither hide nor invent an import.
const copiedOf = (files, name = 'a.mjs') => {
  const t = treeOf(files);
  try {
    return copyModuleTree(join(t.src, 'a.mjs'), t.dst, name);
  } finally {
    t.done();
  }
};
// A relative specifier built at runtime, so the fixture text below never reads as an
// import of this test file itself (auto-settings AC-55 scans every test file's text).
const rel = (name) => './' + name + '.mjs';
const BT = String.fromCharCode(96);

test('hooks-tests-vermelhos AC-1: a docs/** glob in a line comment does not hide a later import() before a regex holding **', () => {
  const a = "// writable under docs/**\nexport async function f() { return import('" + rel('b') + "'); }\nconst re = /\\*\\*AC-\\d+\\*\\*/;\n";
  assert.deepEqual(copiedOf({ 'a.mjs': a, 'b.mjs': 'export const b = 1;\n' }), ['a.mjs', 'b.mjs']);
});

test('hooks-tests-vermelhos AC-1: a /* inside a string, a template or a regex does not hide a later import', () => {
  const holders = { string: "const g = 'x/*.mjs';", template: 'const g = `x/*.mjs`;', regex: 'const g = /x\\/*y/;' };
  for (const [kind, holder] of Object.entries(holders)) {
    const a = `${holder}\nawait import('${rel('d')}');\nimport './e.mjs';\n/** doc */\n`;
    const files = { 'a.mjs': a, 'd.mjs': 'export const d = 1;\n', 'e.mjs': 'export const e = 1;\n' };
    assert.deepEqual(copiedOf(files), ['a.mjs', 'd.mjs', 'e.mjs'], `a /* inside a ${kind}`);
  }
});

test('hooks-tests-vermelhos AC-1: a // inside a string or a template does not hide an import on the same line', () => {
  for (const holder of ["const u = 'a //';", 'const u = `a //`;']) {
    const a = `${holder} import './b.mjs';\n`;
    assert.deepEqual(copiedOf({ 'a.mjs': a, 'b.mjs': 'export const b = 1;\n' }), ['a.mjs', 'b.mjs'], holder);
  }
});

test('hooks-tests-vermelhos AC-1: text that only looks like an import copies nothing and throws nothing', () => {
  const a = [
    "const s = \"import './ghost-1.mjs'\";",
    "const t = `await import('" + rel('ghost-2') + "')`;",
    "const r = /import '.\\/ghost-3.mjs'/;",
    "// import './ghost-4.mjs'",
    "/* export * from './ghost-5.mjs' */",
    "const loader = { import: (p) => p };",
    "loader.import('" + rel('ghost-6') + "');",
    "const name = 'x.mjs';",
    "export const later = () => import('./' + name);",
    'export const url = import.meta.url;',
    '',
  ].join('\n');
  assert.deepEqual(copiedOf({ 'a.mjs': a }), ['a.mjs']);
});

test('hooks-tests-vermelhos AC-1: an import() inside a template substitution is copied', () => {
  const a = 'export const v = `x ${(await import(\'./d.mjs\')).d} y`;\n';
  assert.deepEqual(copiedOf({ 'a.mjs': a, 'd.mjs': 'export const d = 1;\n' }), ['a.mjs', 'd.mjs']);
});

test('hooks-tests-vermelhos AC-1: the tree of the real wf.mjs carries interface-check.mjs, its await import', () => {
  const dst = mkdtempSync(join(tmpdir(), 'cmt-wf-'));
  try {
    const copied = copyModuleTree(join(HOOKS, 'wf.mjs'), dst, 'wf.mjs');
    assert.ok(copied.includes('interface-check.mjs'), `copied: ${copied.join(',')}`);
    assert.ok(existsSync(join(dst, 'interface-check.mjs')));
  } finally {
    rmSync(dst, { recursive: true, force: true });
  }
});

test('hooks-tests-vermelhos AC-1: an origin copied under another name loads when its tree imports it back by its real name', async () => {
  const t = treeOf({
    'a.mjs': "import { b } from './b.mjs';\nexport const a = 'a';\nexport const viaB = () => b;\n",
    'b.mjs': "import { a } from './a.mjs';\nexport const b = 'b';\nexport const viaA = () => a;\n",
  });
  try {
    const copied = copyModuleTree(join(t.src, 'a.mjs'), t.dst, 'z.mjs');
    assert.deepEqual(copied, ['a.mjs', 'b.mjs', 'z.mjs']);
    const z = await import(pathToFileURL(join(t.dst, 'z.mjs')).href);
    assert.equal(z.viaB(), 'b');
    const b = await import(pathToFileURL(join(t.dst, 'b.mjs')).href);
    assert.equal(b.viaA(), 'a');
  } finally {
    t.done();
  }
});

test('hooks-tests-vermelhos AC-1: two different sources for one destination path throw, naming that path', () => {
  const t = treeOf({ 'a.mjs': "import './b.mjs';\n", 'b.mjs': 'export const b = 1;\n' });
  try {
    const e = errOf(() => copyModuleTree(join(t.src, 'a.mjs'), t.dst, 'b.mjs'));
    assert.ok(e, 'throws');
    assert.ok(String(e.message).includes('b.mjs'), e.message);
  } finally {
    t.done();
  }
});

const withDep = (a) => ({ 'a.mjs': a, 'b.mjs': 'export const b = 1;\n' });

test('hooks-tests-vermelhos AC-1: an escaped backtick inside a template does not end it, so no import is invented', () => {
  const a = 'const s = ' + BT + 'a\\' + BT + " ; import '" + rel('b') + "';" + BT + ';\n';
  assert.deepEqual(copiedOf(withDep(a)), ['a.mjs']);
});

test('hooks-tests-vermelhos AC-1: an escaped backtick inside a template does not end it, so a later import is not hidden', () => {
  const a = 'const s = ' + BT + '\\' + BT + BT + "; import '" + rel('b') + "'; const t = " + BT + BT + ';\n';
  assert.deepEqual(copiedOf(withDep(a)), ['a.mjs', 'b.mjs']);
});

test('hooks-tests-vermelhos AC-1: a regex right after return does not hide a later import', () => {
  const a = "function f() { return /'/ } import '" + rel('b') + "';\n";
  assert.deepEqual(copiedOf(withDep(a)), ['a.mjs', 'b.mjs']);
});

test('hooks-tests-vermelhos AC-1: a / inside a regex character class does not end the regex nor hide a later import', () => {
  const a = "const r = /[/']/; import '" + rel('b') + "';\n";
  assert.deepEqual(copiedOf(withDep(a)), ['a.mjs', 'b.mjs']);
});

test('hooks-tests-vermelhos AC-1: a regex right after if (...) does not hide a later import', () => {
  const a = "let x, y; if (x) /'/.test(y); import '" + rel('b') + "';\n";
  assert.deepEqual(copiedOf(withDep(a)), ['a.mjs', 'b.mjs']);
});

test('hooks-tests-vermelhos AC-1: an import() with an options argument is copied', () => {
  const a = "export function load() { return import('" + rel('b') + "', { with: {} }); }\n";
  assert.deepEqual(copiedOf(withDep(a)), ['a.mjs', 'b.mjs']);
});
