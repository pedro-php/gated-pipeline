// Fix gate-roda-go-submodulo — the test lock and the stage guard over the Go
// submodule (AC-9) and the git hardening of the lock listing (R-4). Each
// fixture is a real temp parent repo (walked to the row's stage with wf) with an
// embedded `gateway-go` repo whose HEAD tracks the Go tests and testdata.
// Run: node --test .claude/hooks/go-submodulo-trava.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { readFileSync, existsSync, rmSync, chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { makeRepo, write, hook, walkTo } from './test-kit.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');

const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

const spans = (s) => [...String(s).matchAll(/`([^`]*)`/g)].map((m) => m[1]);
const colOf = (row, prefix) => row[Object.keys(row).find((k) => k.startsWith(prefix))];

const ENV = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
const git = (cwd, ...args) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], {
    cwd,
    encoding: 'utf8',
    env: ENV,
  });
  assert.equal(r.status, 0, `git ${args.join(' ')} failed: ${r.stderr}`);
  return r.stdout.trim();
};

const TRACKED = ['pkg/a/x_test.go', 'pkg/a/testdata/carga.json', 'gateway-lib/client_test.go', 'pkg/a/x.go'];

// A parent pipeline repo with an embedded `gateway-go` repo (HEAD tracks
// TRACKED), walked to `stage`. `prep(sub)` runs before the walk.
function fixture(stage, prep) {
  const root = makeRepo({ 'server/src/a.ts': 'export const a = 1;\n' });
  temps.push(root);
  const sub = join(root, 'gateway-go');
  mkdirSync(sub);
  git(sub, 'init', '-q', '-b', 'main');
  for (const f of TRACKED) write(sub, f, f.endsWith('.go') ? 'package a\n' : '{}\n');
  git(sub, 'add', '-A');
  git(sub, 'commit', '-q', '-m', 'base');
  write(root, '.gitmodules', '[submodule "gateway-go"]\n\tpath = gateway-go\n\turl = ./gateway-go\n');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'add submodule');
  if (prep) prep(sub);
  walkTo(root, stage, 'fix');
  return { root, sub };
}

const ask = (root, rel, content = 'package a\n') =>
  hook(root, 'guard-stage.mjs', {
    hook_event_name: 'PreToolUse',
    session_id: 's-1',
    tool_name: 'Write',
    tool_input: { file_path: join(root, rel), content },
    cwd: root,
  });

// The content a row's prose describes for a new stub.go.
function stubContent(prose) {
  const sp = spans(prose);
  const lines = ['package a', ''];
  // The marker is named either by the word `marcador` or by the literal span.
  const namesMarker = /marcador/.test(prose) || sp.includes('// @pipeline-stub');
  if (namesMarker && !/sem o marcador/.test(prose)) lines.push('// @pipeline-stub');
  const ret = sp.find((x) => x.startsWith('return'));
  const pan = sp.find((x) => x.startsWith('panic'));
  lines.push('func F() error {', `\t${ret ?? pan}`, '}', '');
  return lines.join('\n');
}

for (const row of specRows('gate-roda-go-submodulo', 'AC-9')) {
  test(`AC-9.${row.ex}: ${colOf(row, 'estágio')} ${colOf(row, 'caminho')} -> ${row['esperado']}`, () => {
    const stage = spans(colOf(row, 'estágio'))[0];
    const caminho = colOf(row, 'caminho');
    const rel = spans(caminho)[0];
    const { root } = fixture(stage);
    const isStubRow = /novo com/.test(caminho);
    const res = ask(root, rel, isStubRow ? stubContent(caminho) : 'package a\n');
    if (/^recusa/.test(row['esperado'])) {
      assert.equal(res.decision, 'deny', `must be refused: ${res.stdout}`);
    } else if (/^permite/.test(row['esperado'])) {
      assert.equal(res.decision, 'allow', `must be allowed: ${res.stdout}`);
    } else {
      const twin = ask(root, 'server/src/novo.spec.ts');
      assert.equal(res.decision, twin.decision, 'same answer as a new server spec');
    }
  });
}

test('R-4: taking the lock runs git in the submodule without executing its fsmonitor or hooks', () => {
  const markers = {};
  fixture('implementation', (s) => {
    markers.fs = join(s, 'MARK-fsmonitor');
    markers.hk = join(s, 'MARK-hook');
    const fsm = join(s, 'fsm.sh');
    writeFileSync(fsm, `#!/bin/sh\necho "$(ps -o args= -p $PPID)" >> '${markers.fs}'\n`);
    chmodSync(fsm, 0o755);
    const hooks = join(s, 'evil-hooks');
    mkdirSync(hooks);
    for (const h of ['post-checkout', 'post-commit', 'post-merge', 'pre-commit', 'reference-transaction', 'post-index-change']) {
      const p = join(hooks, h);
      writeFileSync(p, `#!/bin/sh\necho "$0: $(ps -o args= -p $PPID)" >> '${markers.hk}'\n`);
      chmodSync(p, 0o755);
    }
    git(s, 'config', 'core.fsmonitor', fsm);
    git(s, 'config', 'core.hooksPath', hooks);
    // Fixture sanity: the fork's config does fire on a plain git command.
    git(s, 'status');
    assert.ok(existsSync(markers.fs), 'fixture: the fsmonitor script fires on a plain git status');
    rmSync(markers.fs, { force: true });
    rmSync(markers.hk, { force: true });
  });
  // The parent's own `git status --porcelain=2 -uno` walks into the gitlink
  // and is not a command run inside the submodule: it is not R-4's.
  const runsOf = (file) =>
    (existsSync(file) ? readFileSync(file, 'utf8') : '')
      .split('\n')
      .filter((l) => l.trim() && !l.includes('status --porcelain=2 -uno'));
  assert.deepEqual(runsOf(markers.fs), [], 'core.fsmonitor of the fork must not run');
  assert.deepEqual(runsOf(markers.hk), [], 'core.hooksPath hooks of the fork must not run');
});

test('gate-roda-go-submodulo AC-9 a locked Go test and testdata file changed by a shell command are put back, like a locked JS test', async () => {
  const { readState } = await import('./state.mjs');
  const JS_TEST = 'server/src/a.spec.ts';
  const JS_RED = "it('AC-1', () => { expect(a).toBe(2); });\n";
  const { root, sub } = fixture('implementation', (s) => {
    const top = join(s, '..');
    write(top, JS_TEST, JS_RED);
    git(top, 'add', '-A');
    git(top, 'commit', '-q', '-m', 'js test');
  });
  const locked = readState(root).testLock.files;
  for (const f of ['gateway-go/pkg/a/x_test.go', 'gateway-go/pkg/a/testdata/carga.json', JS_TEST]) {
    assert.ok(locked.includes(f), `fixture: ${f} is locked`);
  }
  write(sub, 'pkg/a/x_test.go', 'package a\n\n// loosened\n');
  rmSync(join(sub, 'pkg/a/testdata/carga.json'));
  write(root, JS_TEST, "it('AC-1', () => { expect(a).toBeDefined(); });\n");
  const res = hook(root, 'lock-restore.mjs', {
    hook_event_name: 'PostToolUse',
    session_id: 's-1',
    tool_name: 'Bash',
    tool_input: { command: 'node loosen.mjs' },
    cwd: root,
  });
  assert.equal(res.status, 0, res.stderr);
  const read = (abs) => (existsSync(abs) ? readFileSync(abs, 'utf8') : null);
  assert.equal(read(join(root, JS_TEST)), JS_RED, 'control: the locked JS test is put back');
  assert.equal(read(join(sub, 'pkg/a/x_test.go')), 'package a\n', 'the locked Go test is put back');
  assert.equal(read(join(sub, 'pkg/a/testdata/carga.json')), '{}\n', 'the locked testdata file is put back');
});
