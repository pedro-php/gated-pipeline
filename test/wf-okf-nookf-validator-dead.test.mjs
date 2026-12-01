// Feature pipeline-escreve-okf, gate round 1, defect A — `finish --no-okf`
// never covers personal data (AC-18), and that holds only while the validator
// actually ran: `pii-suspect` is a finding of okf-check. When okf-check cannot
// run (exit 2: an unreadable doc, an unreadable docs/.okf-pii-allow.json),
// okfStatus reports `okf-check exit <n>` and no rule line at all; the escape
// dropped that line as "not pii-suspect" and finished with nothing checked.
// The escape must fail closed there, as the spec-question check already does.
// Fixtures: a git repository with a valid bundle, hooks and scripts copied in,
// an item in `docs` with its summary published, written straight into the state.
// Run: node --test .claude/hooks/wf-okf-nookf-validator-dead.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync } from 'node:fs';
import { join } from 'node:path';
import { archived, get, gitFixture, itemDoc, phoneOf, plainWithLines, put, readState, rm, runNode, stampFixture, wf, writeState } from './okf-pipeline2-kit.test.mjs';

const PHONE = phoneOf('(DD) assinante', '21', '98888-1234');
// chmod 000 denies nothing to root: the dead-validator fixtures need a user.
const AS_ROOT = typeof process.getuid === 'function' && process.getuid() === 0 ? 'chmod 000 does not deny root' : false;

// An item in `docs` with its summary published, over a bundle regenerated and
// stamped — the finish refusals before the OKF one all pass.
async function itemFixture() {
  const { dir, root } = await gitFixture({ hooks: true, scripts: true });
  const state = writeState(dir, { type: 'feature', stage: 'docs' });
  put(dir, state.artifacts.doc, itemDoc(state.artifacts.doc.slice('docs/'.length), { published: true }));
  stampFixture(dir);
  return { dir, root };
}

// Precondition of a dead-validator case: okf-check itself cannot run here.
function assertValidatorDead(dir) {
  const r = runNode(dir, '.claude/hooks/okf-check.mjs', ['--root', 'docs']);
  assert.equal(r.status, 2, `fixture: okf-check cannot run (exit 2), got ${r.status}: ${r.stdout.slice(0, 200)} ${r.stderr.slice(0, 200)}`);
}

// A refusal that leaves the item where it was and records no escape.
function assertRefusedValidatorDead(r, dir) {
  assert.notEqual(r.status, 0, `finish --no-okf must not conclude when the validator did not run:\n${r.stdout.slice(0, 300)}`);
  assert.equal(r.status, 1, `exit 1:\n${r.stderr}`);
  assert.match(r.stderr, /bundle OKF inválido/, `the OKF refusal:\n${r.stderr}`);
  assert.match(r.stderr, /okf-check exit 2/, `the dead validator is listed:\n${r.stderr}`);
  assert.match(r.stderr, /validator did not run/, `stderr says the validator did not run:\n${r.stderr}`);
  const state = readState(dir);
  assert.equal(state?.stage, 'docs', 'the item stays in docs');
  assert.ok(!('okfWaived' in state), 'no okfWaived recorded');
  assert.equal(archived(dir), null, 'nothing archived');
}

test('AC-18 (validator dead): a real phone in knowledge/b.md and an unreadable sibling doc — finish --no-okf refuses', { skip: AS_ROOT }, async () => {
  const { dir, root } = await itemFixture();
  const sibling = join(root, 'knowledge', 'c.md');
  try {
    put(root, 'knowledge/b.md', `${get(root, 'knowledge/b.md')}\nLigue ${PHONE} agora.\n`);
    put(root, 'knowledge/c.md', get(root, 'knowledge/a.md'));
    chmodSync(sibling, 0o000);
    assertValidatorDead(dir);
    assertRefusedValidatorDead(wf(dir, ['finish', '--no-okf', 'x']), dir);
  } finally {
    try {
      chmodSync(sibling, 0o644);
    } catch {
      /* already gone */
    }
    rm(dir);
  }
});

test('AC-18 (validator dead): a real phone in knowledge/a.md line 6 and an unreadable docs/.okf-pii-allow.json — finish --no-okf refuses', { skip: AS_ROOT }, async () => {
  const { dir, root } = await itemFixture();
  const allow = join(root, '.okf-pii-allow.json');
  try {
    put(root, 'knowledge/a.md', plainWithLines({ 6: `Ligue ${PHONE} hoje` }));
    put(root, '.okf-pii-allow.json', '[]\n');
    chmodSync(allow, 0o000);
    assertValidatorDead(dir);
    assertRefusedValidatorDead(wf(dir, ['finish', '--no-okf', 'x']), dir);
  } finally {
    try {
      chmodSync(allow, 0o644);
    } catch {
      /* already gone */
    }
    rm(dir);
  }
});

test('AC-18 (validator dead): no phone anywhere, an unreadable sibling doc — finish --no-okf still refuses (nothing was checked)', { skip: AS_ROOT }, async () => {
  const { dir, root } = await itemFixture();
  const sibling = join(root, 'knowledge', 'c.md');
  try {
    put(root, 'knowledge/c.md', get(root, 'knowledge/a.md'));
    chmodSync(sibling, 0o000);
    assertValidatorDead(dir);
    assertRefusedValidatorDead(wf(dir, ['finish', '--no-okf', 'x']), dir);
  } finally {
    try {
      chmodSync(sibling, 0o644);
    } catch {
      /* already gone */
    }
    rm(dir);
  }
});

test('AC-18 (control): the validator runs and finds only non-PII problems — finish --no-okf concludes with okfWaived', async () => {
  const { dir, root } = await itemFixture();
  try {
    put(root, 'knowledge/a.md', plainWithLines({}));
    const chk = runNode(dir, '.claude/hooks/okf-check.mjs', ['--root', 'docs']);
    assert.equal(chk.status, 1, `fixture: okf-check runs and reports a problem: ${chk.stderr.slice(0, 200)}`);
    assert.ok(!chk.stdout.includes('pii-suspect'), `fixture: no pii-suspect: ${chk.stdout.slice(0, 300)}`);
    const r = wf(dir, ['finish', '--no-okf', 'x']);
    assert.equal(r.status, 0, `finish concludes: ${r.stderr.slice(0, 500)}`);
    assert.equal(readState(dir), null, 'the item is archived');
    assert.equal(archived(dir)?.okfWaived, 'x', 'archived okfWaived');
  } finally {
    rm(dir);
  }
});

test('AC-18 (control): okf-check runs clean but okf-migrate cannot (no scripts/okf-migrate.mjs) — finish --no-okf concludes with okfWaived', async () => {
  const { dir } = await itemFixture();
  try {
    rm(join(dir, 'scripts'));
    const chk = runNode(dir, '.claude/hooks/okf-check.mjs', ['--root', 'docs']);
    assert.ok(chk.status === 0 || chk.status === 1, `fixture: okf-check runs (exit ${chk.status}): ${chk.stderr.slice(0, 200)}`);
    assert.ok(!chk.stdout.includes('pii-suspect'), `fixture: no pii-suspect: ${chk.stdout.slice(0, 300)}`);
    const plain = wf(dir, ['finish']);
    assert.equal(plain.status, 1, `fixture: without the escape finish refuses: ${plain.stdout.slice(0, 200)}`);
    assert.match(plain.stderr, /okf-migrate exit/, `fixture: the refusal names okf-migrate:\n${plain.stderr}`);
    const r = wf(dir, ['finish', '--no-okf', 'x']);
    assert.equal(r.status, 0, `finish concludes: ${r.stderr.slice(0, 500)}`);
    assert.equal(archived(dir)?.okfWaived, 'x', 'archived okfWaived');
  } finally {
    rm(dir);
  }
});
