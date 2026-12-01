// Item token-ledger — AC-9 (merge-approved.mjs records the item's cost in its own commit after an ok merge).
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/token-ledger-merge.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { rmSync, chmodSync, mkdirSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeRepo, git, write, read, commitAll } from './test-kit.mjs';
import { callLine, docText, iso, NOW, strip } from './token-ledger-kit.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');

const DOC = 'docs/features/2026-11-11-alfa.md';
const CARD = 'docs/knowledge/custo-tokens.md';
const BRANCH = 'worktree-alfa';
const APPROVAL = `.claude/state/approvals/${BRANCH}.json`;
const temps = [];
const roots = [];
after(() => {
  for (const d of roots) {
    try {
      chmodSync(join(d, 'docs', 'knowledge'), 0o755);
    } catch {
      /* not there */
    }
  }
  for (const d of [...temps, ...roots]) rmSync(d, { recursive: true, force: true });
});

const call = (id, usage, hhmm) => callLine({ id, ts: iso('2026-11-11', hhmm), branch: BRANCH, usage });

// development: base (+ item doc when `docOnBase`); worktree-alfa: server change (+ item doc unless docOnBase).
// Returns with development checked out, approval written, transcripts in place unless `transcripts: false`.
// `e2e`: the branch also adds an e2e spec, so a post-commit e2e runCheck (where `afterMerge` fires) is made.
function world({ docOnBase = false, transcripts = true, preCommitFails = false, readOnlyKnowledge = false, e2e = false } = {}) {
  const base = { 'docs/knowledge/.keep': '', 'server/src/a.ts': 'a\n', ...(docOnBase ? { [DOC]: docText() } : {}) };
  const root = makeRepo(base, { branch: BRANCH });
  roots.push(root);
  write(root, 'server/src/a.ts', 'b\n');
  if (e2e) write(root, 'e2e/tests/fluxo.spec.ts', 'export {};\n');
  if (!docOnBase) write(root, DOC, docText());
  commitAll(root, 'work alfa');
  const sha = git(root, ['rev-parse', `refs/heads/${BRANCH}`]);
  git(root, ['checkout', '-q', 'development']);
  write(root, APPROVAL, JSON.stringify({ branch: BRANCH, sha, override: null, decision: 'MERGE', at: new Date().toISOString() }));
  const tx = mkdtempSync(join(tmpdir(), 'ledger-merge-tx-'));
  temps.push(tx);
  if (transcripts) {
    mkdirSync(join(tx, 'proj'), { recursive: true });
    writeFileSync(join(tx, 'proj', 's1.jsonl'), [call('a1', { input_tokens: 1000000 }, '10:00'), call('a2', { output_tokens: 500 }, '11:50')].join('\n') + '\n');
  }
  const home = mkdtempSync(join(tmpdir(), 'ledger-merge-home-'));
  temps.push(home);
  if (preCommitFails) {
    write(root, '.git/hooks/pre-commit', '#!/bin/sh\nexit 1\n');
    chmodSync(join(root, '.git/hooks/pre-commit'), 0o755);
  }
  if (readOnlyKnowledge) chmodSync(join(root, 'docs', 'knowledge'), 0o555);
  return { root, sha, tx, home };
}

// Runs mergeApproved from the temp repo's own copy with the ledger env injected; `afterMerge` runs in the
// post-commit (phase "post") runCheck only — pre-merge checks run before the commit, in a temporary tree.
async function drive(w, { afterMerge } = {}) {
  const saved = { ...process.env };
  Object.assign(process.env, { TOKEN_LEDGER_ROOT: w.tx, TOKEN_LEDGER_NOW: NOW, GATE_STATS_DIR: join(w.tx, 'stats'), HOME: w.home });
  try {
    const { mergeApproved } = await import(`${join(w.root, '.claude/hooks/merge-approved.mjs')}?w=${Math.random()}`);
    return mergeApproved({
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

const head = (root) => git(root, ['rev-parse', 'HEAD']);
const parents = (root, rev) => git(root, ['rev-list', '--parents', '-n', '1', rev]).split(' ').slice(1);
const totalLine = (md) => md.split('\n').find((l) => l.startsWith('- **Total:**'));
const CLOSED = [/^development mudou depois do merge$/, /^mudança local em \S+$/, /^falha ao gravar \(E[A-Z0-9]+\)$/, /^falha no commit$/];
function assertClosedReason(w, tokens) {
  assert.equal(tokens?.ok, false, JSON.stringify(tokens));
  assert.ok(CLOSED.some((re) => re.test(tokens.reason)), `reason outside the closed set: ${tokens.reason}`);
  for (const leak of [w.root, w.tx, w.home, '/home', 'Error', 's1']) assert.ok(!tokens.reason.includes(leak), `reason leaks ${leak}: ${tokens.reason}`);
  assert.deepEqual(Object.keys(tokens).sort(), ['ok', 'reason']);
}
function assertCleanAsHead(root) {
  assert.equal(git(root, ['status', '--porcelain']), '', 'working tree and index are as HEAD');
  assert.equal(git(root, ['diff', '--cached', '--name-only']), '');
}

for (const row of specRows('token-ledger', 'AC-9')) {
  const exp = `${strip(row['esperado: development'])} / ${strip(row['esperado: `tokens`'])}`;
  const title = `AC-9 ${row.ex}: ${row['situação']} -> ${exp}`;

  test(title, async () => {
    if (row.ex === 'a') {
      const w = world();
      const r = await drive(w);
      assert.equal(r.ok, true, r.reason);
      assert.equal(r.tokens?.ok, true, JSON.stringify(r.tokens));
      const merge = parents(w.root, 'HEAD~1');
      assert.equal(merge.length, 2, 'HEAD~1 is the merge commit');
      assert.equal(merge[1], w.sha);
      assert.equal(git(w.root, ['log', '-1', '--format=%s']), 'docs(alfa): custo em tokens no merge');
      assert.deepEqual(git(w.root, ['diff', '--name-only', 'HEAD~1', 'HEAD']).split('\n').sort(), [CARD, DOC].sort());
      assert.ok(head(w.root).startsWith(r.tokens.commit) && r.tokens.commit.length >= 7);
      assert.deepEqual(Object.keys(r.tokens).sort(), ['commit', 'ok']);
      const doc = read(w.root, DOC);
      assert.match(totalLine(doc), /^- \*\*Total:\*\* 1\.000\.500 tokens · US\$ \d+,\d{2} · corte 2026-11-11T12:00:00(?:\.000)?Z \(merge\)$/);
      assert.ok(read(w.root, CARD).includes('alfa'), 'card regenerated with the item');
      assertCleanAsHead(w.root);
      assert.equal(r.checksOk, true);
      return;
    }
    if (row.ex === 'b') {
      const w = world();
      rmSync(join(w.root, APPROVAL));
      const before = head(w.root);
      const r = await drive(w);
      assert.equal(r.ok, false);
      assert.ok(!('tokens' in r), 'tokens absent');
      assert.equal(head(w.root), before);
      assert.equal(git(w.root, ['rev-list', '--count', 'HEAD']), '1');
      assertCleanAsHead(w.root);
      return;
    }
    if (row.ex === 'c') {
      const w = world({ e2e: true });
      let fired = 0;
      const r = await drive(w, {
        afterMerge: () => {
          fired += 1;
          git(w.root, ['commit', '-q', '--allow-empty', '-m', 'someone else']);
        },
      });
      assert.equal(fired, 1, 'setup: the foreign commit is made once, in the post-commit e2e check');
      assert.equal(r.ok, true, r.reason);
      assert.deepEqual(r.tokens, { ok: false, reason: 'development mudou depois do merge' });
      assert.equal(git(w.root, ['log', '-1', '--format=%s']), 'someone else');
      assert.equal(git(w.root, ['log', '--format=%s']).includes('custo em tokens'), false);
      assertCleanAsHead(w.root);
      assert.equal(r.checksOk, true);
      return;
    }
    if (row.ex === 'd') {
      const w = world({ docOnBase: true });
      const dirty = docText() + '\nmudança local do usuário\n';
      write(w.root, DOC, dirty);
      const r = await drive(w);
      assert.equal(r.ok, true, r.reason);
      assert.deepEqual(r.tokens, { ok: false, reason: `mudança local em ${DOC}` });
      assert.equal(parents(w.root, 'HEAD').length, 2, 'HEAD is still the merge commit');
      assert.equal(read(w.root, DOC), dirty, 'the local change is untouched');
      assert.equal(read(w.root, CARD), null, 'no card written');
      assert.equal(git(w.root, ['diff', '--cached', '--name-only']), '');
      assert.equal(r.checksOk, true);
      return;
    }
    if (row.ex === 'e') {
      const w = world({ transcripts: false });
      const r = await drive(w);
      assert.equal(r.ok, true, r.reason);
      assert.equal(r.tokens?.ok, true, JSON.stringify(r.tokens));
      assert.equal(git(w.root, ['log', '-1', '--format=%s']), 'docs(alfa): custo em tokens no merge');
      assert.deepEqual(git(w.root, ['diff', '--name-only', 'HEAD~1', 'HEAD']).split('\n').sort(), [CARD, DOC].sort());
      assert.match(totalLine(read(w.root, DOC)), /^- \*\*Total:\*\* sem dados/);
      assert.ok(head(w.root).startsWith(r.tokens.commit));
      return;
    }
    if (row.ex === 'f') {
      const w = world({ preCommitFails: true });
      const r = await drive(w);
      assert.equal(r.ok, true, r.reason);
      assert.deepEqual(r.tokens, { ok: false, reason: 'falha no commit' });
      assert.equal(parents(w.root, 'HEAD').length, 2, 'HEAD is the merge commit');
      assertCleanAsHead(w.root);
      assert.equal(read(w.root, DOC), docText(), 'item doc as in HEAD');
      assert.equal(read(w.root, CARD), null, 'card as in HEAD (absent)');
      assert.equal(r.checksOk, true);
      return;
    }
    assert.fail(`row ${row.ex} has no scenario`);
  });
}

test('AC-9 reasons: every failure reason is from the closed set, with no path, home, session id or err.message', async () => {
  const c = world({ e2e: true });
  const rc = await drive(c, { afterMerge: () => git(c.root, ['commit', '-q', '--allow-empty', '-m', 'x']) });
  assertClosedReason(c, rc.tokens);
  const d = world({ docOnBase: true });
  write(d.root, DOC, docText() + '\nlocal\n');
  assertClosedReason(d, (await drive(d)).tokens);
  const f = world({ preCommitFails: true });
  assertClosedReason(f, (await drive(f)).tokens);
});

test('AC-9 a token failure never undoes the merge nor changes checksOk', async () => {
  const ok = await drive(world());
  const failed = await drive(world({ preCommitFails: true }));
  assert.equal(failed.ok, true);
  assert.equal(failed.tokens?.ok, false, JSON.stringify(failed.tokens));
  assert.equal(failed.checksOk, ok.checksOk);
  assert.deepEqual(failed.checks.map((x) => x.cmd), ok.checks.map((x) => x.cmd));
});

test('AC-9 falha ao gravar (<errno>): an unwritable docs/knowledge leaves the item doc and the index as HEAD', { skip: process.getuid?.() === 0 ? 'root ignores file modes' : false }, async () => {
  const w = world({ readOnlyKnowledge: true });
  const r = await drive(w);
  assert.equal(r.ok, true, r.reason);
  assertClosedReason(w, r.tokens);
  assert.match(r.tokens.reason, /^falha ao gravar \(E[A-Z]+\)$/);
  assert.equal(parents(w.root, 'HEAD').length, 2, 'HEAD is the merge commit');
  assert.equal(read(w.root, DOC), docText());
  assert.equal(git(w.root, ['diff', '--cached', '--name-only']), '');
  chmodSync(join(w.root, 'docs', 'knowledge'), 0o755);
  assertCleanAsHead(w.root);
});
