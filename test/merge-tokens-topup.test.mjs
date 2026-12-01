// Item merge-tokens-topup — the item's cost is recorded by a child process `merge-approved.mjs record-tokens
// <branch> <sha>` run from the files merged into development (AC-1), after re-checking development before and
// after the cost computation (AC-2), with a fixed reason when the cost cannot be computed (AC-3), and a
// `record-tokens` CLI that validates its arguments (AC-4). R-1: closed reasons, no leak. R-2: a failure leaves HEAD.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/merge-tokens-topup.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { rmSync, mkdirSync, writeFileSync, mkdtempSync, existsSync, readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeRepo, git, write, read, commitAll } from './test-kit.mjs';
import { callLine, docText, iso, NOW, strip } from './token-ledger-kit.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');

const SLUG = 'merge-tokens-topup';
const DOC = 'docs/features/2026-11-11-alfa.md';
const CARD = 'docs/knowledge/custo-tokens.md';
const BRANCH = 'worktree-alfa';
const APPROVAL = `.claude/state/approvals/${BRANCH}.json`;
const COST_SUBJECT = 'docs(alfa): custo em tokens no merge';
const MARKER = '<!-- marcador-sintetico-da-branch -->';
const CARD0 = '# Custo\n\nsem itens\n';
const BAD_CARD = '## Fora de item\n\n| dia | x |\n|---|---|\n| linha ilegível |\n';
const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

const call = (id, usage, hhmm) => callLine({ id, ts: iso('2026-11-11', hhmm), branch: BRANCH, usage });

// development: base (+ item doc / card); worktree-alfa: server change, item doc, `branchFiles(root)` (files under
// .claude/hooks the merge brings in). Returns with development checked out and the approval written.
function world({ docOnBase = false, noDoc = false, card = null, branchFiles = null, touchServer = true } = {}) {
  const base = { 'docs/knowledge/.keep': '', 'server/src/a.ts': 'a\n', ...(docOnBase ? { [DOC]: docText() } : {}), ...(card !== null ? { [CARD]: card } : {}) };
  const root = makeRepo(base, { branch: BRANCH });
  temps.push(root);
  if (touchServer) write(root, 'server/src/a.ts', 'b\n');
  if (!docOnBase && !noDoc) write(root, DOC, docText());
  for (const [p, t] of Object.entries(branchFiles?.(root) ?? {})) write(root, p, t);
  commitAll(root, 'work alfa');
  const sha = git(root, ['rev-parse', `refs/heads/${BRANCH}`]);
  git(root, ['checkout', '-q', 'development']);
  write(root, APPROVAL, JSON.stringify({ branch: BRANCH, sha, override: null, decision: 'MERGE', at: new Date().toISOString() }));
  const tx = mkdtempSync(join(tmpdir(), 'mtt-tx-'));
  temps.push(tx);
  mkdirSync(join(tx, 'proj'), { recursive: true });
  writeFileSync(join(tx, 'proj', 's1.jsonl'), [call('a1', { input_tokens: 1000000 }, '10:00'), call('a2', { output_tokens: 500 }, '11:50')].join('\n') + '\n');
  const home = mkdtempSync(join(tmpdir(), 'mtt-home-'));
  temps.push(home);
  return { root, sha, tx, home };
}

const ledgerEnv = (w) => ({ TOKEN_LEDGER_ROOT: w.tx, TOKEN_LEDGER_NOW: NOW, GATE_STATS_DIR: join(w.tx, 'stats'), HOME: w.home });

// Runs mergeApproved from the temp repo's own copy with the ledger env (and `env`) injected; `afterMerge` runs in the
// post-commit runCheck (`phase: "post"`, the e2e entries — the branch needs an e2e spec file for one to be called).
async function drive(w, { afterMerge, env = {} } = {}) {
  const saved = { ...process.env };
  Object.assign(process.env, ledgerEnv(w), env);
  try {
    const { mergeApproved } = await import(`${join(w.root, '.claude/hooks/merge-approved.mjs')}?w=${Math.random()}`);
    return await mergeApproved({
      root: w.root,
      branch: BRANCH,
      decision: 'MERGE',
      runCheck: (_cmd, opts) => {
        if (opts?.phase === 'post') afterMerge?.();
        return { status: 0 };
      },
    });
  } finally {
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  }
}

// A self-contained stand-in for merge-approved.mjs on the branch: `body` runs for `record-tokens`.
const stubScript = (body) =>
  [
    '// stub of merge-approved.mjs (test fixture)',
    "import { execFileSync } from 'node:child_process';",
    "import { writeFileSync, readFileSync } from 'node:fs';",
    "import { fileURLToPath } from 'node:url';",
    "const root = fileURLToPath(new URL('../../', import.meta.url));",
    "const sh = (...a) => execFileSync('git', ['-C', root, ...a], { stdio: 'pipe' });",
    "if (process.argv[2] === 'record-tokens') {",
    body,
    '}',
    '',
  ].join('\n');
const HANG = 'setInterval(() => {}, 1000);';
const HOOK_STUB = '.claude/hooks/merge-approved.mjs';
const stubFiles = (body) => () => ({ [HOOK_STUB]: stubScript(body) });
// An e2e spec in the branch diff, so the post-commit e2e runCheck (where `afterMerge` fires) is called.
const E2E_FILE = { 'e2e/tests/fluxo.spec.ts': 'export {};\n' };
const withE2e = (files) => (root) => ({ ...(files?.(root) ?? {}), ...E2E_FILE });
const printJson = (obj) => `process.stdout.write(${JSON.stringify(JSON.stringify(obj))} + '\\n'); process.exit(0);`;

// token-ledger.mjs of the branch with `mergeCost` wrapped: `pre` runs before, `post` after the real computation (r).
function ledgerWrap(root, { pre = '', post = 'return r;' } = {}) {
  const src = read(root, '.claude/hooks/token-ledger.mjs');
  assert.ok(src.includes('export function mergeCost('), 'setup: token-ledger.mjs exports mergeCost');
  const wrapped = src.replace('export function mergeCost(', 'function __realMergeCost(');
  return `${wrapped}\nimport { execFileSync as __sh } from 'node:child_process';\nimport { appendFileSync as __append } from 'node:fs';\nexport function mergeCost(repo, slug) {\n${pre}\nconst r = __realMergeCost(repo, slug);\n${post}\n}\n`;
}
const ledgerFiles = (opts) => (root) => ({ '.claude/hooks/token-ledger.mjs': ledgerWrap(root, opts) });
const FOREIGN = "__sh('git', ['-C', repo, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'someone else']);";
const BROKEN_LEDGER = (root) => ({ '.claude/hooks/token-ledger.mjs': read(root, '.claude/hooks/token-ledger.mjs') + '\n}}}\n' });

const head = (root) => git(root, ['rev-parse', 'HEAD']);
const parents = (root, rev) => git(root, ['rev-list', '--parents', '-n', '1', rev]).split(' ').slice(1);
const subject = (root, rev = 'HEAD') => git(root, ['log', '-1', '--format=%s', rev]);
const names = (root, a, b) => git(root, ['diff', '--name-only', a, b]).split('\n').sort();
const costCommits = (root) => git(root, ['log', '--all', '--format=%s']).split('\n').filter((s) => s.includes('custo em tokens'));
const NOT_RAN = 'registro de tokens não rodou';
const TIMED_OUT = 'registro de tokens passou do tempo';
const CHANGED = 'development mudou depois do merge';
const NO_COST = 'falha ao calcular o custo';

function assertMergeStands(r) {
  assert.equal(r.ok, true, `precondition: the merge itself succeeded: ${r.reason}`);
  assert.ok(r.tokens && typeof r.tokens === 'object', `precondition: mergeApproved returns tokens: ${JSON.stringify(r)}`);
}
function assertHeadIsMerge(w) {
  const p = parents(w.root, 'HEAD');
  assert.equal(p.length, 2, 'HEAD is the merge commit');
  assert.equal(p[1], w.sha, 'merge commit of the approved sha');
  assert.deepEqual(costCommits(w.root), [], 'no cost commit in any branch');
}
function assertCostCommit(w, r) {
  assertMergeStands(r);
  assert.deepEqual(Object.keys(r.tokens).sort(), ['commit', 'ok']);
  assert.equal(r.tokens.ok, true, JSON.stringify(r.tokens));
  assert.match(r.tokens.commit, /^[0-9a-f]{40}$/);
  assert.equal(r.tokens.commit, head(w.root));
  assert.equal(subject(w.root), COST_SUBJECT);
  assert.equal(parents(w.root, 'HEAD').length, 1);
  assert.equal(parents(w.root, 'HEAD~1').length, 2, 'cost commit sits on the merge commit');
}
function assertFailure(r, reason) {
  assert.deepEqual(r.tokens, { ok: false, reason });
}

for (const row of specRows('merge-tokens-topup', 'AC-1')) {
  const exp = `${strip(row['esperado: commit de custo'])} / ${strip(row['esperado: `tokens`'])}`;
  test(`AC-1 ${row.ex}: ${strip(row['o que a branch traz em `.claude/hooks`'])} -> ${exp}`, async () => {
    if (row.ex === 'a') {
      const w = world({ card: CARD0, branchFiles: ledgerFiles({ post: `return r.error ? r : { ...r, card: r.card + ${JSON.stringify('\n' + MARKER + '\n')} };` }) });
      const r = await drive(w);
      assertCostCommit(w, r);
      assert.deepEqual(names(w.root, 'HEAD~1', 'HEAD'), [CARD, DOC].sort());
      assert.ok(read(w.root, CARD).includes(MARKER), 'card carries the marker of the branch code');
      return;
    }
    if (row.ex === 'b' || row.ex === 'k') {
      const w = world();
      const r = await drive(w, { env: row.ex === 'k' ? { MERGE_TOKENS_TIMEOUT_MS: 'abc' } : {} });
      assertCostCommit(w, r);
      assert.deepEqual(names(w.root, 'HEAD~1', 'HEAD'), [CARD, DOC].sort());
      assert.equal(git(w.root, ['status', '--porcelain']), '');
      return;
    }
    if (row.ex === 'j') {
      const body = [
        `const doc = ${JSON.stringify(DOC)};`,
        "writeFileSync(root + doc, readFileSync(root + doc, 'utf8') + '\\n## Custo em tokens\\n\\nfilho\\n');",
        "sh('add', '--', doc);",
        `sh('commit', '-q', '-m', ${JSON.stringify(COST_SUBJECT)}, '--', doc);`,
        HANG,
      ].join('\n');
      const w = world({ branchFiles: stubFiles(body) });
      const r = await drive(w, { env: { MERGE_TOKENS_TIMEOUT_MS: '500' } });
      assertMergeStands(r);
      assert.equal(subject(w.root), COST_SUBJECT, 'the commit of the child stays on top');
      assert.deepEqual(names(w.root, 'HEAD~1', 'HEAD'), [DOC], 'the commit on top is the one of the child');
      assert.ok(read(w.root, DOC).includes('filho'), 'the doc carries what the child wrote');
      assert.deepEqual(r.tokens, { ok: true, commit: head(w.root) });
      return;
    }
    const failing = {
      c: { files: stubFiles('process.exit(1);'), reason: NOT_RAN },
      d: { files: stubFiles("console.log('isto nao e json'); process.exit(0);"), reason: NOT_RAN },
      e: { files: stubFiles(HANG), reason: TIMED_OUT, env: { MERGE_TOKENS_TIMEOUT_MS: '500' } },
      f: { files: stubFiles(printJson({ ok: false, reason: 'falha em /home/user/segredo/x' })), reason: NOT_RAN },
      g: { files: stubFiles(printJson({ ok: true })), reason: NOT_RAN },
      h: { files: BROKEN_LEDGER, reason: NOT_RAN },
      i: {
        files: stubFiles(
          [
            `const doc = ${JSON.stringify(DOC)};`,
            "writeFileSync(root + doc, readFileSync(root + doc, 'utf8') + '\\nedicao do filho\\n');",
            "writeFileSync(root + 'docs/features/.2026-11-11-alfa.md.' + process.pid + '.tmp', 'x');",
            "sh('add', '--', doc);",
            'process.exit(1);',
          ].join('\n'),
        ),
        reason: NOT_RAN,
      },
    }[row.ex];
    assert.ok(failing, `row ${row.ex} has no scenario`);
    const w = world({ branchFiles: failing.files });
    const r = await drive(w, { env: failing.env });
    assertMergeStands(r);
    assertFailure(r, failing.reason);
    assertHeadIsMerge(w);
    assert.equal(git(w.root, ['status', '--porcelain']), '', 'working tree and index as before the registration');
    if (row.ex === 'i') {
      assert.equal(read(w.root, DOC), docText(), 'item doc as in HEAD');
      assert.equal(git(w.root, ['diff', '--cached', '--name-only']), '');
      assert.deepEqual(readdirSync(join(w.root, 'docs/features')).filter((f) => f.endsWith('.tmp')), [], 'the temp file of the child is gone');
    }
  });
}

for (const row of specRows('merge-tokens-topup', 'AC-2')) {
  const exp = `${strip(row['esperado: `tokens`'])} / ${strip(row['esperado: development'])}`;
  test(`AC-2 ${row.ex}: ${strip(row['o que acontece durante o registro'])} -> ${exp}`, async () => {
    if (row.ex === 'a') {
      const w = world({ branchFiles: ledgerFiles({ post: `${FOREIGN} return r;` }) });
      const r = await drive(w);
      assertMergeStands(r);
      assertFailure(r, CHANGED);
      assert.equal(subject(w.root), 'someone else');
      assert.deepEqual(costCommits(w.root), []);
      assert.equal(git(w.root, ['status', '--porcelain']), '');
      return;
    }
    if (row.ex === 'b') {
      const w = world({ branchFiles: withE2e() });
      let fired = 0;
      const r = await drive(w, {
        afterMerge: () => {
          fired += 1;
          git(w.root, ['commit', '-q', '--allow-empty', '-m', 'someone else']);
        },
      });
      assert.equal(fired, 1, 'setup: the foreign commit is made once, in the post-commit e2e check');
      assertMergeStands(r);
      assertFailure(r, CHANGED);
      assert.equal(subject(w.root), 'someone else');
      assert.deepEqual(costCommits(w.root), []);
      assert.equal(git(w.root, ['status', '--porcelain']), '');
      return;
    }
    if (row.ex === 'c') {
      const w = world({ branchFiles: ledgerFiles({ post: "__sh('git', ['-C', repo, 'checkout', '-q', '-b', 'outra']); return r;" }) });
      const r = await drive(w);
      assertMergeStands(r);
      assertFailure(r, CHANGED);
      assert.deepEqual(costCommits(w.root), [], 'no cost commit in development nor in the other branch');
      assert.equal(git(w.root, ['status', '--porcelain']), '');
      return;
    }
    if (row.ex === 'd') {
      const edit = 'edicao do usuario\n';
      const w = world({ card: CARD0, branchFiles: ledgerFiles({ post: `__append(repo + '/${CARD}', ${JSON.stringify('\n' + edit)}); return r;` }) });
      const r = await drive(w);
      assertMergeStands(r);
      assertFailure(r, `mudança local em ${CARD}`);
      assertHeadIsMerge(w);
      assert.equal(read(w.root, CARD), CARD0 + '\n' + edit, 'the edit of the user stays');
      assert.equal(git(w.root, ['diff', '--cached', '--name-only']), '');
      assert.equal(read(w.root, DOC), docText());
      return;
    }
    if (row.ex === 'e') {
      const w = world();
      const r = await drive(w);
      assertCostCommit(w, r);
      return;
    }
    assert.fail(`row ${row.ex} has no scenario`);
  });
}

for (const row of specRows('merge-tokens-topup', 'AC-3')) {
  const exp = `${strip(row['esperado: `tokens`'])} / ${strip(row['esperado: arquivos'])}`;
  test(`AC-3 ${row.ex}: ${strip(row['estado depois do merge'])} -> ${exp}`, async () => {
    if (row.ex === 'd') {
      const w = world({ card: CARD0 });
      const r = await drive(w);
      assertCostCommit(w, r);
      assert.deepEqual(names(w.root, 'HEAD~1', 'HEAD'), [CARD, DOC].sort());
      return;
    }
    const w = {
      a: () => world({ noDoc: true }),
      b: () => world({ card: BAD_CARD }),
      c: () => world({ branchFiles: ledgerFiles({ pre: "throw new Error('quebrou em ' + repo + ' /home/user/segredo');" }) }),
    }[row.ex]?.();
    assert.ok(w, `row ${row.ex} has no scenario`);
    const r = await drive(w);
    assertMergeStands(r);
    assertFailure(r, NO_COST);
    assertHeadIsMerge(w);
    assert.equal(git(w.root, ['status', '--porcelain']), '', 'doc, card and index as in HEAD');
    assert.equal(git(w.root, ['diff', '--cached', '--name-only']), '');
    assert.equal(read(w.root, CARD), row.ex === 'b' ? BAD_CARD : null);
    if (row.ex !== 'a') assert.equal(read(w.root, DOC), docText());
  });
}

// AC-4: the CLI, run from another repository.
function mergedWorld() {
  const w = world();
  git(w.root, ['merge', '-q', '--no-ff', '-m', 'merge alfa', BRANCH]);
  const other = makeRepo({}, { branch: null });
  temps.push(other);
  return { ...w, mergeSha: head(w.root), other };
}
const cli = (w, args) => {
  const r = spawnSync('node', [join(w.root, '.claude/hooks/merge-approved.mjs'), ...args], { cwd: w.other, encoding: 'utf8', env: { ...process.env, ...ledgerEnv(w) }, timeout: 60000 });
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
};

for (const row of specRows('merge-tokens-topup', 'AC-4')) {
  const exp = `${strip(row['esperado: saída'])} / ${strip(row['esperado: stdout'])}`;
  test(`AC-4 ${row.ex}: ${strip(row['argumentos e estado'])} -> ${exp}`, () => {
    const w = mergedWorld();
    assert.equal(parents(w.root, 'HEAD').length, 2, 'precondition: HEAD is a two-parent merge');
    const otherHead = head(w.other);
    const before = { head: head(w.root), status: git(w.root, ['status', '--porcelain']) };
    if (row.ex === 'a') {
      const r = cli(w, ['record-tokens', BRANCH, w.mergeSha]);
      assert.equal(r.status, 0, r.stderr);
      const lines = r.stdout.trim().split('\n');
      assert.equal(lines.length, 1, 'one JSON line');
      const out = JSON.parse(lines[0]);
      assert.deepEqual(Object.keys(out), ['ok', 'commit']);
      assert.equal(out.ok, true);
      assert.equal(out.commit, head(w.root), 'the commit is in the repository of the script');
      assert.equal(subject(w.root), COST_SUBJECT);
      assert.equal(head(w.other), otherHead, 'the repository of the cwd is untouched');
      return;
    }
    if (row.ex === 'g') {
      git(w.root, ['commit', '-q', '--allow-empty', '-m', 'someone else']);
      const r = cli(w, ['record-tokens', BRANCH, w.mergeSha]);
      assert.equal(r.status, 0, r.stderr);
      assert.equal(r.stdout.trim(), '{"ok":false,"reason":"development mudou depois do merge"}');
      assert.equal(subject(w.root), 'someone else');
      assert.deepEqual(costCommits(w.root), []);
      return;
    }
    const args = {
      b: ['record-tokens', 'main', w.mergeSha],
      c: ['record-tokens', 'worktree-Alfa_1', w.mergeSha],
      d: ['record-tokens', BRANCH, 'abc123'],
      e: ['record-tokens', BRANCH, w.sha],
      f: ['record-tokens'],
    }[row.ex];
    assert.ok(args, `row ${row.ex} has no scenario`);
    assert.equal(parents(w.root, w.sha).length, 1, 'precondition: the branch tip has one parent');
    const r = cli(w, args);
    assert.equal(r.status, 2, `exit code (stderr: ${r.stderr})`);
    assert.equal(r.stdout, '');
    const err = r.stderr.trim();
    assert.ok(err.length > 0 && !err.includes('\n'), `one usage line: ${JSON.stringify(r.stderr)}`);
    assert.ok(/usage|uso/i.test(err), err);
    for (const p of [w.root, w.other, tmpdir(), '/home']) assert.ok(!err.includes(p), `usage line leaks ${p}`);
    assert.equal(head(w.root), before.head);
    assert.equal(git(w.root, ['status', '--porcelain']), before.status, 'nothing written');
    assert.equal(head(w.other), otherHead);
  });
}

// Failure scenarios shared by R-1 and R-2.
const BIG = "process.stdout.write('x'.repeat(2 * 1024 * 1024)); process.exit(0);";
const FAILURES = {
  'child exits 1': { w: () => world({ branchFiles: stubFiles('process.exit(1);') }), reason: NOT_RAN },
  'child prints text': { w: () => world({ branchFiles: stubFiles("console.log('texto'); process.exit(0);") }), reason: NOT_RAN },
  'child stalls': { w: () => world({ branchFiles: stubFiles(HANG) }), reason: TIMED_OUT, env: { MERGE_TOKENS_TIMEOUT_MS: '500' } },
  'child leaks a path in the reason': { w: () => world({ branchFiles: stubFiles(printJson({ ok: false, reason: 'falha em /home/user/x' })) }), reason: NOT_RAN },
  'child prints ok without commit': { w: () => world({ branchFiles: stubFiles(printJson({ ok: true })) }), reason: NOT_RAN },
  'child prints an extra key': { w: () => world({ branchFiles: stubFiles(printJson({ ok: false, reason: 'falha no commit', extra: 1 })) }), reason: NOT_RAN },
  'child prints over 1 MiB': { w: () => world({ branchFiles: stubFiles(BIG) }), reason: NOT_RAN },
  'child prints two lines': { w: () => world({ branchFiles: stubFiles("console.log(JSON.stringify({ok:false,reason:'falha no commit'})); console.log('log');") }), reason: NOT_RAN },
  'ledger with syntax error': { w: () => world({ branchFiles: BROKEN_LEDGER }), reason: NOT_RAN },
  'foreign commit during the cost': { w: () => world({ branchFiles: ledgerFiles({ post: `${FOREIGN} return r;` }) }), reason: CHANGED },
  'checkout during the cost': { w: () => world({ branchFiles: ledgerFiles({ post: "__sh('git', ['-C', repo, 'checkout', '-q', '-b', 'outra']); return r;" }) }), reason: CHANGED },
  'mergeCost throws': { w: () => world({ branchFiles: ledgerFiles({ pre: "throw new Error('boom ' + repo);" }) }), reason: NO_COST },
  'no item doc': { w: () => world({ noDoc: true }), reason: NO_COST },
};
const CLOSED = [
  /^development mudou depois do merge$/,
  /^mudança local em \S+$/,
  /^falha ao gravar \(E[A-Z0-9]+\)$/,
  /^falha no commit$/,
  /^falha ao calcular o custo$/,
  /^registro de tokens não rodou$/,
  /^registro de tokens passou do tempo$/,
];

test('R-1: every failure of the token step has keys [ok, reason], a reason from the closed set and no path, home, id or error text', async () => {
  for (const [name, f] of Object.entries(FAILURES)) {
    const w = f.w();
    const r = await drive(w, { env: f.env });
    assertMergeStands(r);
    assert.deepEqual(Object.keys(r.tokens), ['ok', 'reason'], name);
    assert.equal(r.tokens.ok, false, name);
    assert.ok(CLOSED.some((re) => re.test(r.tokens.reason)), `${name}: reason outside the closed set: ${r.tokens.reason}`);
    assert.equal(r.tokens.reason, f.reason, name);
    for (const leak of [w.root, w.tx, w.home, tmpdir(), '/home', 'Error', 'boom', 's1']) assert.ok(!r.tokens.reason.includes(leak), `${name}: reason leaks ${leak}: ${r.tokens.reason}`);
  }
});

test('R-1: an ok registration has keys [ok, commit]', async () => {
  const w = world();
  const r = await drive(w);
  assertMergeStands(r);
  assert.deepEqual(Object.keys(r.tokens), ['ok', 'commit']);
  assert.equal(r.tokens.reason, undefined);
});

test('R-1: nothing of the stderr of the child reaches the stdout or the stderr of merge-approved.mjs run as CLI', () => {
  const secret = 'SEGREDO-DO-STDERR-DO-FILHO';
  const w = world({ touchServer: false, branchFiles: stubFiles(`process.stderr.write(${JSON.stringify(secret)} + '\\n'); process.exit(1);`) });
  const r = spawnSync('node', [join(w.root, '.claude/hooks/merge-approved.mjs'), BRANCH], { cwd: w.root, encoding: 'utf8', env: { ...process.env, ...ledgerEnv(w) }, timeout: 120000 });
  assert.ok(!(r.stdout ?? '').includes(secret), 'stdout leaks the child stderr');
  assert.ok(!(r.stderr ?? '').includes(secret), 'stderr leaks the child stderr');
  let out = null;
  try {
    out = JSON.parse(r.stdout);
  } catch {
    /* asserted below */
  }
  assert.equal(out?.ok, true, `precondition: the CLI merged: ${r.stdout}${r.stderr}`);
  assert.deepEqual(out.tokens, { ok: false, reason: NOT_RAN });
});

test('R-2: after any failure of the token step HEAD is the merge or a foreign commit, ok/checks/checksOk match an ok registration and the tree is as before', async () => {
  const ref = await drive(world());
  assertMergeStands(ref);
  assert.equal(ref.tokens.ok, true, `precondition: reference registration: ${JSON.stringify(ref.tokens)}`);
  for (const [name, f] of Object.entries(FAILURES)) {
    const w = f.w();
    const r = await drive(w, { env: f.env });
    assertMergeStands(r);
    assert.equal(r.tokens.ok, false, `${name}: ${JSON.stringify(r.tokens)}`);
    assert.equal(r.ok, ref.ok, name);
    assert.equal(r.checksOk, ref.checksOk, name);
    assert.deepEqual(r.checks.map((x) => x.cmd), ref.checks.map((x) => x.cmd), name);
    const p = parents(w.root, 'HEAD');
    assert.ok((p.length === 2 && p[1] === w.sha) || subject(w.root) === 'someone else', `${name}: HEAD is neither the merge nor a foreign commit`);
    assert.deepEqual(costCommits(w.root), [], `${name}: a cost commit exists`);
    assert.equal(git(w.root, ['status', '--porcelain']), '', `${name}: tree differs from before the registration`);
    assert.equal(existsSync(join(w.root, CARD)), false, `${name}: card written`);
  }
});

test('merge-tokens-topup AC-1 a card already edited before the child is never touched when the child fails', async () => {
  const w = world({ card: CARD0, branchFiles: withE2e(stubFiles('process.exit(1);')) });
  const edited = CARD0 + 'edicao local anterior\n';
  let porcelain = null;
  const r = await drive(w, {
    afterMerge: () => {
      write(w.root, CARD, edited);
      porcelain = git(w.root, ['status', '--porcelain']);
    },
  });
  assertMergeStands(r);
  assertFailure(r, NOT_RAN);
  assert.ok(porcelain && porcelain.includes('custo-tokens.md'), 'precondition: the card was dirty before the child');
  assert.equal(read(w.root, CARD), edited, 'the earlier edit is still there');
  assert.equal(git(w.root, ['status', '--porcelain']), porcelain);
});

test('merge-tokens-topup AC-1 a card the child created is deleted when the child fails', async () => {
  const w = world({
    branchFiles: withE2e(stubFiles([`writeFileSync(root + ${JSON.stringify(CARD)}, 'criado pelo filho\\n');`, 'process.exit(1);'].join('\n'))),
  });
  let porcelain = null;
  const r = await drive(w, { afterMerge: () => (porcelain = git(w.root, ['status', '--porcelain'])) });
  assertMergeStands(r);
  assertFailure(r, NOT_RAN);
  assert.equal(existsSync(join(w.root, CARD)), false, 'the card the child created is gone');
  assert.equal(git(w.root, ['status', '--porcelain']), porcelain);
});

test('merge-tokens-topup AC-1 a commit in the answer that is not HEAD after the child is not accepted', async () => {
  const body = "process.stdout.write(JSON.stringify({ ok: true, commit: sh('rev-parse', 'HEAD^2').toString().trim() }) + '\\n'); process.exit(0);";
  const w = world({ branchFiles: stubFiles(body) });
  const r = await drive(w);
  assertMergeStands(r);
  assertFailure(r, NOT_RAN);
  assertHeadIsMerge(w);
});

test('merge-tokens-topup AC-1 a foreign commit on top of the merge after a failed child is not taken for the cost commit', async () => {
  const body = ["sh('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'unrelated work');", 'process.exit(1);'].join('\n');
  const w = world({ branchFiles: stubFiles(body) });
  const r = await drive(w);
  assertMergeStands(r);
  assertFailure(r, NOT_RAN);
  assert.equal(subject(w.root), 'unrelated work');
  assert.equal(parents(w.root, 'HEAD').length, 1);
});

test('merge-tokens-topup AC-1 a valid answer from a child that exits non-zero is not accepted', async () => {
  const body = `process.stdout.write(${JSON.stringify(JSON.stringify({ ok: false, reason: 'falha no commit' }))} + '\\n'); process.exit(1);`;
  const w = world({ branchFiles: stubFiles(body) });
  const r = await drive(w);
  assertMergeStands(r);
  assertFailure(r, NOT_RAN);
});

test('merge-tokens-topup AC-1 an answer of null from the child gives the fixed reason instead of a throw', async () => {
  const w = world({ branchFiles: stubFiles("process.stdout.write('null\\n'); process.exit(0);") });
  const r = await drive(w);
  assertMergeStands(r);
  assertFailure(r, NOT_RAN);
});

test('merge-tokens-topup AC-1 a child that ignores SIGTERM is killed with SIGKILL at the timeout', async () => {
  const w = world({ branchFiles: stubFiles("process.on('SIGTERM', () => {}); setTimeout(() => process.exit(0), 12000);") });
  const t0 = Date.now();
  const r = await drive(w, { env: { MERGE_TOKENS_TIMEOUT_MS: '300' } });
  const elapsed = Date.now() - t0;
  assertMergeStands(r);
  assertFailure(r, TIMED_OUT);
  assert.ok(elapsed < 9000, `the child outlived its timeout: ${elapsed} ms`);
});

// The checkout reached through a symbolic link: node runs the main module from its real path while argv[1] keeps the
// link spelling, so the guard of the CLI must compare real paths or the real `record-tokens` child does nothing.
import { symlinkSync } from 'node:fs';

// A symlink to `root` inside a fresh temp folder.
function linkTo(root) {
  const holder = mkdtempSync(join(tmpdir(), 'mtt-link-'));
  temps.push(holder);
  const link = join(holder, 'repo-link');
  symlinkSync(root, link, 'dir');
  return link;
}

// mergeApproved imported from the real path of the temp repo, with `root` given as `root` (the ledger env injected).
async function driveImportedFromRealPath(w, root) {
  const saved = { ...process.env };
  Object.assign(process.env, ledgerEnv(w));
  try {
    const { mergeApproved } = await import(`${join(w.root, '.claude/hooks/merge-approved.mjs')}?w=${Math.random()}`);
    return await mergeApproved({ root, branch: BRANCH, decision: 'MERGE', runCheck: () => ({ status: 0 }) });
  } finally {
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  }
}

test('merge-tokens-topup AC-1 a root reached through a symlink still records the cost commit through the real record-tokens child', async () => {
  const w = world({ card: CARD0 });
  const r = await driveImportedFromRealPath(w, linkTo(w.root));
  assertCostCommit(w, r);
  assert.deepEqual(r.tokens, { ok: true, commit: head(w.root) }, JSON.stringify(r.tokens));
});

test('merge-tokens-topup AC-1 the module imported through a symlinked path with the root through the same symlink records the cost commit', async () => {
  const w = world({ card: CARD0 });
  const r = await drive({ ...w, root: linkTo(w.root) });
  assertCostCommit(w, r);
  assert.deepEqual(r.tokens, { ok: true, commit: head(w.root) }, JSON.stringify(r.tokens));
});

test('merge-tokens-topup AC-4 record-tokens run through a symlinked path from another folder prints one JSON line with the commit in the repository of the script', () => {
  const w = mergedWorld();
  const otherHead = head(w.other);
  const r = cli({ ...w, root: linkTo(w.root) }, ['record-tokens', BRANCH, w.mergeSha]);
  assert.equal(r.status, 0, r.stderr);
  const lines = r.stdout.trim().split('\n');
  assert.equal(lines.length, 1, 'one JSON line');
  assert.ok(lines[0].startsWith('{'), `stdout was ${JSON.stringify(r.stdout)} stderr ${JSON.stringify(r.stderr)}`);
  const out = JSON.parse(lines[0]);
  assert.deepEqual(Object.keys(out), ['ok', 'commit']);
  assert.equal(out.ok, true);
  assert.equal(out.commit, head(w.root), 'the commit is in the repository of the script');
  assert.equal(subject(w.root), COST_SUBJECT);
  assert.equal(head(w.other), otherHead, 'the repository of the cwd is untouched');
});

test('merge-tokens-topup AC-1 control of the symlink cases: the same real code through the real path records the cost commit', async () => {
  const w = world({ card: CARD0 });
  const r = await drive(w);
  assertCostCommit(w, r);
  assert.deepEqual(r.tokens, { ok: true, commit: head(w.root) }, JSON.stringify(r.tokens));
});
