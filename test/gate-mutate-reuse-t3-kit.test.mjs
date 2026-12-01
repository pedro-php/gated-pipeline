// Shared helpers of the gate-mutate-reuse-t3-*.test.mjs files (feature
// gate-mutate-reuse-speedup, ACs 7, 8, 9 and 22). It holds no test of its own;
// it is named *.test.mjs so it sits under the test lock with the files that use it.
//
// The example rows come from spec-rows/gate-mutate-reuse-speedup.json
// (specRows, called with string literals in the test files). The prose cells
// of the AC-7 / AC-8 tables are read clause by clause: a clause no helper
// understands fails the test as an assertion, so a row is never skipped.
//
// The premutate record of a scenario is a real one: `wf.mjs round premutate`
// with the fake Stryker of mutate-incremental-kit. Only what a row says was
// done "afterwards" (a version upgrade, a rewritten report, a deleted mark, a
// record of another window) is patched on top of it.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { mutationRepo, walkTo, write, read, featureDoc, FIXTURE_WAIVER, strykerCalls } from './test-kit.mjs';
import { riskAxes } from './risk-paths.mjs';
import { snapshotTree } from './gate-diff.mjs';
import { FAKE, wfRun, gateMutate, ok, state, patchState, premutate, clearCalls, temps, cleanup, spans, code } from './mutate-incremental-kit.test.mjs';

export { strykerCalls, state, patchState, premutate, cleanup, spans, code, write, read, wfRun, gateMutate, ok, clearCalls, snapshotTree };

export const VERSION = '10.1.1';
export const tree = (name) => createHash('sha1').update(`tree:${name}`).digest('hex');
export const pathLines = (list) => (list ?? []).map((s) => `${s.path}:${s.line}`);

// The installed Stryker core of a package: what `strykerVersion(root, pkg)` reads.
export function setInstalled(root, pkg, version) {
  write(root, `${pkg}/node_modules/@stryker-mutator/core/package.json`, `${JSON.stringify({ name: '@stryker-mutator/core', version })}\n`);
}

const bodyLine = (i, risk) => `export const v${i} = ${i};${risk ? ' // contaId' : ''}`;
// A source file of `lines` lines; `arid` turns lines 8-10 into one logger call.
function sourceText({ lines, risk, arid }) {
  const out = Array.from({ length: lines }, (_, i) => bodyLine(i + 1, risk));
  if (arid) {
    out[7] = 'this.logger.log(';
    out[8] = '  `n=${1 + 1}`,';
    out[9] = ');';
  }
  return `${out.join('\n')}\n`;
}

// An item in `implementation` with its source files written on the branch.
// files: [{ name, lines, risk, guarded, arid }] under server/src; `socket`
// adds a guarded socket/src/s.ts; `cited` puts a socket spec that names the
// contract doc on `development`; `bullets` are the `## Mutantes equivalentes`
// lines the doc has when the premutate is recorded.
export function makeItem({ files, socket = false, cited = false, bullets = [] }) {
  const dev = { 'fake-stryker.mjs': FAKE };
  for (const f of files) if (f.guarded !== false) dev[`server/src/${f.name}.spec.ts`] = "it('guard', () => {});\n";
  if (socket) dev['socket/src/s.spec.ts'] = "it('guard', () => {});\n";
  if (cited) {
    dev['socket/src/x.spec.ts'] = "// see docs/knowledge/contracts/socket-events.md\nit('x', () => {});\n";
    dev['docs/knowledge/contracts/socket-events.md'] = '# Eventos\n';
  }
  const root = mutationRepo(dev);
  temps.push(root);
  const doc = walkTo(root, 'implementation');
  for (const f of files) {
    const text = sourceText({ lines: f.lines, risk: f.risk, arid: f.arid });
    write(root, `server/src/${f.name}.ts`, text);
    const axes = riskAxes([`server/src/${f.name}.ts`], () => text);
    assert.equal(axes.length > 0, Boolean(f.risk), `fixture: server/src/${f.name}.ts risk axes ${JSON.stringify(axes)}`);
  }
  if (socket) write(root, 'socket/src/s.ts', 'export const s = 1;\n');
  setInstalled(root, 'server', VERSION);
  if (socket) setInstalled(root, 'socket', VERSION);
  const baseDoc = read(root, doc);
  const section = (b) => `${baseDoc}\n## Mutantes equivalentes\n${b}\n`;
  if (bullets.length) write(root, doc, section(bullets.join('\n')));
  return { root, doc, baseDoc, section, flags: [], env: {}, spec: null, socket };
}

// `wf round premutate` with the fake reporting `server` (and `socket`).
export function recordPremutate(ctx, { server, socket = null, env = {} }) {
  ctx.spec = { server, ...(socket ? { socket } : {}) };
  const r = wfRun(ctx.root, ['round', 'premutate'], { spec: ctx.spec, env });
  assert.ok(r.status === 0 || r.status === 1, `fixture: wf round premutate exited ${r.status}: ${r.stderr}${r.stdout}`);
  assert.ok(premutate(ctx.root), 'fixture: wf recorded gate.premutate');
  clearCalls(ctx.root);
  ctx.t1 = premutate(ctx.root).tree;
  return r;
}

// preflight, stage validation and round start (a premutate with survivors is waived).
export function openRound(ctx) {
  const waive = premutate(ctx.root).exit === 1 ? ['--survivors', FIXTURE_WAIVER] : [];
  ok(wfRun(ctx.root, ['model', 'preflight', 'fixture-model']), 'model preflight');
  ok(wfRun(ctx.root, ['stage', 'validation', ...waive]), 'stage validation');
  const r = ok(wfRun(ctx.root, ['round', 'start', ...waive]), 'round start');
  assert.equal(r.json?.snapshot, ctx.t1, 'fixture: round 1 opened on the tree of the premutate');
  clearCalls(ctx.root);
  return r;
}

// The round's own run (no --pending).
export const runRound = (ctx) => gateMutate(ctx.root, ctx.flags, { spec: ctx.spec, env: ctx.env });

// A photograph that differs from the premutate's tree only by a doc: the
// round was opened on it (its snapshot is `to` of the run).
export function photographWithDoc(ctx, rel, content) {
  write(ctx.root, rel, content);
  const t2 = snapshotTree(ctx.root);
  assert.notEqual(t2, ctx.t1, 'fixture: T2 differs from T1');
  patchState(ctx.root, (s) => {
    s.gate.snapshots[s.gate.round - 1] = t2;
  });
  ctx.t2 = t2;
  return t2;
}

export const dropDoc = (ctx) => rmSync(join(ctx.root, ctx.doc), { force: true });
export { featureDoc };
