// Fix agent-effort-reduce — the edges of `effortOf` (agent-effort.mjs) and of
// the `efforts` record `wf.mjs model` keeps, beyond the rows of
// agent-effort-reduce.test.mjs.
//   AC-3  effortOf(root, role) is launchFor(root, role)?.effort ?? "unknown":
//         a role resolves to the agent it is launched as (a routed `lens:`
//         to validator-judge, depth/spec-blind/refute to validator-depth),
//         whose frontmatter in `<root>/.claude/agents/` is read at call time;
//         an unknown role, a missing `effort:` or a value outside the valid
//         efforts (low|medium|high|xhigh|max) is `unknown`.
//   AC-4  `wf.mjs model` records efforts[<role>] next to models[<role>].
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/agent-effort.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeRepo, wf, write, read } from './test-kit.mjs';
import { effortOf } from './agent-effort.mjs';

const STATE = '.claude/state/current.json';

const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

// A bare root holding only the given files.
function rootWith(files = {}) {
  const root = mkdtempSync(join(tmpdir(), 'agent-effort-'));
  temps.push(root);
  for (const [rel, content] of Object.entries(files)) write(root, rel, content);
  return root;
}

// A git root with the hooks copied in (makeRepo), for `wf.mjs`.
function repoWith(files = {}) {
  const root = makeRepo(files);
  temps.push(root);
  return root;
}

const agentMd = (name, effort, { body = 'Fixture body.' } = {}) =>
  ['---', `name: ${name}`, 'model: opus', ...(effort === null ? [] : [`effort: ${effort}`]), '---', body, ''].join('\n');

const AGENTS = '.claude/agents';

// validator-judge declares its routed lenses as `### LENS: <name>` sections,
// as the real agent file does.
const LENSES = ['tenancy-perms', 'concurrency', 'input-validation', 'contract', 'mobile-platform', 'preflight'];
const judgeMd = (effort) =>
  agentMd('validator-judge', effort, { body: LENSES.map((l) => `### LENS: ${l}\n\nFixture lens.\n`).join('\n') });

test('AC-3: a role that is not a file name never reads a file outside .claude/agents', () => {
  const root = rootWith({
    '.claude/outside.md': agentMd('outside', 'high'),
    '.claude/agents/sub/inner.md': agentMd('inner', 'high'),
  });
  assert.equal(effortOf(root, '../outside'), 'unknown');
  assert.equal(effortOf(root, 'lens:../outside'), 'unknown');
  assert.equal(effortOf(root, 'sub/inner'), 'unknown');
  assert.equal(effortOf(root, '/etc/passwd'), 'unknown');
});

test('AC-3: a routed `lens:` reads validator-judge; the prefix is exact and names a role only once', () => {
  const root = rootWith({
    [`${AGENTS}/implementer.md`]: agentMd('implementer', 'high'),
    [`${AGENTS}/validator-judge.md`]: judgeMd('medium'),
  });
  assert.equal(effortOf(root, 'lens:contract'), 'medium', 'a routed lens reads validator-judge');
  assert.equal(effortOf(root, 'lens:'), 'unknown', 'the prefix alone names no role');
  assert.equal(effortOf(root, 'lens:lens:contract'), 'unknown', 'only one prefix is dropped');
  assert.equal(effortOf(root, 'LENS:contract'), 'unknown', 'the prefix is exact');
});

test('AC-3: a role resolves to the agent it is launched as — a same-named agent file does not take over', () => {
  const root = rootWith({
    [`${AGENTS}/validator-depth.md`]: agentMd('validator-depth', 'xhigh'),
    [`${AGENTS}/validator-judge.md`]: judgeMd('high'),
    [`${AGENTS}/depth.md`]: agentMd('depth', 'low'),
    [`${AGENTS}/spec-blind.md`]: agentMd('spec-blind', null),
    [`${AGENTS}/preflight.md`]: agentMd('preflight', null),
  });
  assert.equal(effortOf(root, 'depth'), 'xhigh', 'depth is launched as validator-depth');
  assert.equal(effortOf(root, 'spec-blind'), 'xhigh', 'spec-blind is launched as validator-depth');
  assert.equal(effortOf(root, 'lens:preflight'), 'high', 'the preflight lens is launched as validator-judge');
  assert.equal(effortOf(root, 'preflight'), 'high', 'the preflight is launched as validator-judge');
  assert.equal(effortOf(root, 'contract'), 'high');
});

test('AC-3: every role that starts with `refute` reads validator-depth; a role that only contains it does not', () => {
  const root = rootWith({ [`${AGENTS}/validator-depth.md`]: agentMd('validator-depth', 'xhigh') });
  for (const role of ['refute', 'refute-ac3', 'refuter', 'refute:finding-2', 'lens:refute']) {
    assert.equal(effortOf(root, role), 'xhigh', role);
  }
  for (const role of ['not-refute', 'xrefute', 'Refute']) assert.equal(effortOf(root, role), 'unknown', role);
});

test('AC-3: the routed lenses and the preflight read validator-judge; nothing else does', () => {
  const root = rootWith({ [`${AGENTS}/validator-judge.md`]: judgeMd('high') });
  for (const lens of LENSES) {
    for (const role of [lens, `lens:${lens}`]) assert.equal(effortOf(root, role), 'high', role);
  }
  for (const role of ['lens:tenancy', 'lens:perms', 'lens:contracts', 'lens:validation', 'lens:judge', 'tenancy', 'perms', 'contracts', 'validation', 'judge']) {
    assert.equal(effortOf(root, role), 'unknown', role);
  }
});

test('AC-3: the agent that runs a role is missing → unknown', () => {
  const root = rootWith({ [`${AGENTS}/implementer.md`]: agentMd('implementer', 'high') });
  for (const role of ['depth', 'spec-blind', 'refute', 'contract', 'preflight', 'lens:contract', 'lens:preflight']) assert.equal(effortOf(root, role), 'unknown', role);
});

test('AC-3: the effort comes from the frontmatter only, and must be one of low|medium|high|xhigh|max exactly', () => {
  const root = rootWith({
    [`${AGENTS}/body-only.md`]: agentMd('body-only', null, { body: 'effort: high' }),
    [`${AGENTS}/no-frontmatter.md`]: 'name: no-frontmatter\nmodel: opus\neffort: high\n',
    [`${AGENTS}/late-frontmatter.md`]: `intro\n${agentMd('late-frontmatter', 'high')}`,
    [`${AGENTS}/unclosed.md`]: '---\nname: unclosed\nmodel: opus\neffort: high\n',
    [`${AGENTS}/upper.md`]: agentMd('upper', 'High'),
    [`${AGENTS}/quoted.md`]: agentMd('quoted', '"high"'),
    [`${AGENTS}/turbo.md`]: agentMd('turbo', 'turbo'),
    [`${AGENTS}/empty.md`]: agentMd('empty', ''),
    [`${AGENTS}/indented.md`]: '---\nname: indented\nmodel: opus\n  effort: high\n---\n',
  });
  for (const role of ['body-only', 'no-frontmatter', 'late-frontmatter', 'unclosed', 'upper', 'quoted', 'turbo', 'empty', 'indented']) {
    assert.equal(effortOf(root, role), 'unknown', role);
  }
});

test('AC-3: each of the five efforts reads back, with spaces around the value, CRLF lines and a frontmatter that ends the file', () => {
  const files = {};
  for (const e of ['low', 'medium', 'high', 'xhigh', 'max']) files[`${AGENTS}/a-${e}.md`] = agentMd(`a-${e}`, e);
  files[`${AGENTS}/spaced.md`] = '---\nname: spaced\nmodel: sonnet\neffort:   medium \t\n---\n';
  files[`${AGENTS}/crlf.md`] = ['---', 'name: crlf', 'effort: xhigh', 'model: opus', '---', 'Fixture body.', ''].join('\r\n');
  files[`${AGENTS}/at-eof.md`] = '---\nname: at-eof\nmodel: sonnet\neffort: low\n---';
  const root = rootWith(files);
  for (const e of ['low', 'medium', 'high', 'xhigh', 'max']) assert.equal(effortOf(root, `a-${e}`), e);
  assert.equal(effortOf(root, 'spaced'), 'medium');
  assert.equal(effortOf(root, 'crlf'), 'xhigh');
  assert.equal(effortOf(root, 'at-eof'), 'low');
});

test('AC-3: effortOf reads the file at call time — an edit shows on the next call', () => {
  const root = rootWith({ [`${AGENTS}/implementer.md`]: agentMd('implementer', 'xhigh') });
  assert.equal(effortOf(root, 'implementer'), 'xhigh');
  write(root, `${AGENTS}/implementer.md`, agentMd('implementer', 'high'));
  assert.equal(effortOf(root, 'implementer'), 'high');
});

test('AC-3: effortOf never throws — bad arguments and an unreadable agent file are unknown', () => {
  const root = rootWith({ [`${AGENTS}/implementer.md`]: agentMd('implementer', 'high') });
  mkdirSync(join(root, AGENTS, 'folder.md'), { recursive: true });
  assert.equal(effortOf(root, 'folder'), 'unknown', 'a directory named like an agent file');
  for (const [r, role] of [[null, 'implementer'], ['', 'implementer'], [42, 'implementer'], [root, null], [root, undefined], [root, 7], [root, ''], [join(root, 'missing'), 'implementer']]) {
    assert.doesNotThrow(() => effortOf(r, role));
    assert.equal(effortOf(r, role), 'unknown', `${String(r)} · ${String(role)}`);
  }
});

test('AC-4: wf.mjs model keeps the efforts of the other roles and replaces an efforts that is not an object', () => {
  const root = repoWith({
    [`${AGENTS}/implementer.md`]: agentMd('implementer', 'high'),
    [`${AGENTS}/test-owner.md`]: agentMd('test-owner', 'medium'),
  });
  assert.equal(wf(root, ['start', 'x', 'fix']).status, 0);
  const state = JSON.parse(read(root, STATE));
  state.efforts = ['high', 'xhigh'];
  write(root, STATE, JSON.stringify(state, null, 2) + '\n');

  const one = wf(root, ['model', 'implementer', 'fixture-model-1']);
  assert.equal(one.status, 0, one.stderr);
  assert.deepEqual(JSON.parse(read(root, STATE)).efforts, { implementer: 'high' }, 'a list is dropped, not spread');
  const two = wf(root, ['model', 'test-owner', 'fixture-model-2']);
  assert.equal(two.status, 0, two.stderr);
  const after2 = JSON.parse(read(root, STATE));
  assert.deepEqual(after2.efforts, { implementer: 'high', 'test-owner': 'medium' });
  assert.deepEqual(after2.models, { implementer: 'fixture-model-1', 'test-owner': 'fixture-model-2' });
});

test('AC-4: wf.mjs model without agent-effort.mjs still records the model, the effort unknown, exit 0', () => {
  const root = repoWith({ [`${AGENTS}/implementer.md`]: agentMd('implementer', 'high') });
  rmSync(join(root, '.claude', 'hooks', 'agent-effort.mjs'));
  assert.equal(wf(root, ['start', 'x', 'fix']).status, 0);
  const r = wf(root, ['model', 'implementer', 'fixture-model-1']);
  assert.equal(r.status, 0, r.stderr);
  const state = JSON.parse(read(root, STATE));
  assert.equal(state.models?.implementer, 'fixture-model-1');
  assert.equal(state.efforts?.implementer, 'unknown');
  assert.match(r.stderr, /effort not read/);
});
