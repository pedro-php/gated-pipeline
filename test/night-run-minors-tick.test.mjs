// night-run-minors-e2e-teardown — the dispatch tick: adoption of a running entry without
// bgId (AC-5) and a worktree whose active item changed (AC-8).
// Run: node --test .claude/hooks/night-run-minors-tick.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  existsSync,
  chmodSync,
  realpathSync,
  utimesSync,
  symlinkSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeRepo, git } from './test-kit.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), 'night-run.mjs');
const SLUG = 'night-run-minors-e2e-teardown';

const NOW = new Date('2026-10-29T02:30:00-03:00');
const NOW_ISO = NOW.toISOString();
const MIN = 60e3;
const ago = (ms) => new Date(NOW.getTime() - ms).toISOString();
const agoMs = (ms) => NOW.getTime() - ms;
const tmp = (p) => realpathSync(mkdtempSync(join(tmpdir(), `nrm-${p}-`)));
const clean = (s) => s.replaceAll('`', '').trim();

// Fake `claude`: `agents` prints cfg.agentsRaw verbatim (cfg.agents as JSON otherwise);
// `--bg` prints no id when cfg.noId; every call is logged.
const FAKE_CLAUDE = `#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const dir = __dirname;
const rd = (f, d) => { try { return JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); } catch { return d; } };
const argv = process.argv.slice(2);
const cfg = rd('cfg.json', {});
fs.appendFileSync(path.join(dir, 'calls.jsonl'), JSON.stringify({ argv, cwd: process.cwd() }) + '\\n');
if (argv[0] === 'agents') {
  console.log(cfg.agentsRaw !== undefined ? cfg.agentsRaw : JSON.stringify(cfg.agents || []));
  process.exit(0);
}
if (argv[0] === 'stop') process.exit(0);
if (argv[0] === '--bg') {
  console.log(cfg.noId ? 'started ok' : 'Started background session cafe0001 (acme)');
  process.exit(0);
}
process.exit(0);
`;

let _main = null;
const mainRepo = () => (_main ??= realpathSync(makeRepo()));
let _n = 0;

function setItem(root, item, stage = 'tests') {
  const d = join(root, '.claude', 'state');
  mkdirSync(d, { recursive: true });
  writeFileSync(
    join(d, 'current.json'),
    JSON.stringify({ item, slug: item, type: 'fix', stage, flow: 2, session: 's-1', testScope: null, created: '2026-10-28', artifacts: { doc: `docs/fixes/2026-10-28-${item}.md`, tests: [] }, startBranch: 'feature/x', touched: new Date().toISOString() }) + '\n',
  );
}
function makeWt(slug, item = slug) {
  const dir = join(tmp('wt'), slug);
  git(mainRepo(), ['worktree', 'add', '-q', '-b', `nrm-${++_n}`, dir]);
  const root = realpathSync(dir);
  if (item) setItem(root, item);
  return root;
}
function newScenario(cfg = {}) {
  const fake = tmp('fake');
  writeFileSync(join(fake, 'claude'), FAKE_CLAUDE);
  chmodSync(join(fake, 'claude'), 0o755);
  writeFileSync(join(fake, 'cfg.json'), JSON.stringify(cfg));
  const qdir = join(tmp('q'), 'night');
  mkdirSync(qdir, { recursive: true });
  writeFileSync(join(qdir, 'config.json'), JSON.stringify({ parallel: 3 }));
  return { fake, home: tmp('home'), qdir, heavy: tmp('heavy') };
}
const writeQ = (sc, entries) => writeFileSync(join(sc.qdir, 'queue.json'), JSON.stringify({ entries }));
const readQ = (sc) => JSON.parse(readFileSync(join(sc.qdir, 'queue.json'), 'utf8')).entries;
const calls = (sc) => {
  const f = join(sc.fake, 'calls.jsonl');
  return existsSync(f) ? readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
};
const actionCalls = (sc) => calls(sc).filter((c) => c.argv[0] === 'stop' || c.argv[0] === '--bg');
function dispatch(sc) {
  const r = spawnSync('node', [SCRIPT, 'dispatch'], {
    cwd: mainRepo(),
    encoding: 'utf8',
    env: { PATH: process.env.PATH, HOME: sc.home, TZ: 'America/Sao_Paulo', NIGHT_RUN_NOW: NOW_ISO, NIGHT_QUEUE_DIR: sc.qdir, NIGHT_RUN_CLAUDE: join(sc.fake, 'claude'), HEAVY_SLOT_DIR: sc.heavy },
  });
  return { code: r.status, err: r.stderr ?? '' };
}
const base = (status, root, over = {}) => ({ slug: 'alfa', root, at: new Date('2026-10-29T02:00:00-03:00').toISOString(), status, nudges: 0, ...over });

// ---------------------------------------------------------------------- AC-5

for (const row of specRows('night-run-minors-e2e-teardown', 'AC-5')) {
  test(`${SLUG} AC-5.${row.ex}: ${clean(row['situação'])} / ${clean(row['sessões na lista'])} -> ${clean(row['esperado'])}`, () => {
    const launch = /lançamento/.test(row['situação']);
    const cell = clean(row['sessões na lista']);
    const exp = clean(row['esperado']);
    const root = makeWt('alfa');
    const other = makeWt('omega');

    let agentsRaw;
    const mk = (id, startedAt, over = {}) => ({ id, sessionId: `sess-${id}`, name: 'gated-alfa', cwd: root, state: 'working', startedAt: agoMs(startedAt), ...over });
    let sessions = [];
    if (/^nenhuma/.test(cell)) sessions = [];
    else if (/ilegível/.test(cell)) agentsRaw = 'not json {{{';
    else if (/^duas/.test(cell)) sessions = [mk('d00d0001', 40 * MIN), mk('d00d0002', 35 * MIN)];
    else {
      const age = /há 2 dias/.test(cell) ? 2 * 24 * 60 * MIN : /há 40 min/.test(cell) ? 40 * MIN : 0;
      const over = {};
      if (/outro worktree/.test(cell)) over.cwd = other;
      if (/name. diferente/.test(cell) || /name diferente/.test(cell)) over.name = 'gated-other';
      let s = mk(/outro id/.test(cell) ? 'f00f0001' : 'd00d0001', age, over);
      if (/sem sessionId/.test(cell)) delete s.sessionId;
      sessions = [s];
    }
    const sc = newScenario({ noId: launch, agents: sessions, ...(agentsRaw !== undefined ? { agentsRaw } : {}) });

    let before;
    if (launch) {
      before = base('queued', root);
    } else if (/bgId\W+abcd0001/.test(row['situação'])) {
      before = base('running', root, { bgId: 'abcd0001', sessionId: null, launchedAt: ago(MIN) });
    } else {
      before = base('running', root, { bgId: null, sessionId: null, launchedAt: ago(40 * MIN) });
    }
    writeQ(sc, [before]);
    const r = dispatch(sc);
    assert.equal(r.code, 0, r.err);
    const e = readQ(sc)[0];
    const acts = actionCalls(sc);

    // esperado
    if (/running/.test(exp)) {
      assert.equal(e.status, 'running', 'running');
      if (/bgId. e .sessionId/.test(row['esperado']) || /bgId e sessionId/.test(exp)) {
        const s = sessions[sessions.length - 1];
        const want = /^duas/.test(cell) ? sessions[1] : s;
        assert.equal(e.bgId, want.id, 'bgId adopted');
        assert.equal(e.sessionId, want.sessionId, 'sessionId adopted');
      }
      for (const k of ['startedAt', 'name', 'state', 'cwd']) assert.ok(!(k in e), `list field ${k} must not reach the queue`);
      if (/sem cutucão/.test(exp)) assert.equal(acts.length, 0, 'no nudge');
    } else if (/failed/.test(exp)) {
      assert.equal(e.status, 'failed');
      assert.equal(e.reason, exp.match(/reason: (.+)$/)[1].trim());
    } else if (/adota a de 35 min/.test(exp)) {
      assert.equal(e.bgId, 'd00d0002');
      assert.equal(e.sessionId, 'sess-d00d0002');
    } else if (/bgId fica abcd0001/.test(exp)) {
      assert.equal(e.bgId, 'abcd0001');
      assert.equal(e.status, 'running');
    } else if (/nada muda/.test(exp)) {
      assert.deepEqual(e, before);
    } else {
      assert.fail(`unmapped esperado: ${exp}`);
    }
    if (/^adota a de 35/.test(exp) === false && !launch && /working/.test(cell) && /running/.test(exp) && /sem cutucão/.test(exp)) {
      assert.equal(calls(sc).filter((c) => c.argv[0] === 'agents').length, 1, 'one agents call per tick');
    }
    if (/^adota a de 35/.test(exp)) {
      assert.equal(calls(sc).filter((c) => c.argv[0] === 'agents').length, 1, 'one agents call per tick');
      for (const k of ['startedAt', 'name', 'state', 'cwd']) assert.ok(!(k in e), `list field ${k} must not reach the queue`);
    }
  });
}

// AC-5 prose no row covers: bounds, ties, real paths, incomplete sessions, call order.
const LAUNCHED = 40 * MIN;
const runAdopt = (sessions, { root = makeWt('alfa'), entryRoot = root } = {}) => {
  const sc = newScenario({ agents: sessions });
  writeQ(sc, [base('running', entryRoot, { bgId: null, sessionId: null, launchedAt: ago(LAUNCHED) })]);
  const r = dispatch(sc);
  assert.equal(r.code, 0, r.err);
  return { sc, e: readQ(sc)[0], root };
};
const sess = (root, id, startedAt, over = {}) => ({ id, sessionId: `sess-${id}`, name: 'gated-alfa', cwd: root, state: 'working', startedAt, ...over });

test(`${SLUG} AC-5 startedAt exactly launchedAt - 120 s is adopted (inclusive)`, () => {
  const root = makeWt('alfa');
  const { e } = runAdopt([sess(root, 'b0b00001', agoMs(LAUNCHED) - 120e3)], { root });
  assert.equal(e.status, 'running');
  assert.equal(e.bgId, 'b0b00001');
  assert.equal(e.sessionId, 'sess-b0b00001');
});

test(`${SLUG} AC-5 startedAt 1 ms before launchedAt - 120 s is not adopted`, () => {
  const root = makeWt('alfa');
  const { e } = runAdopt([sess(root, 'b0b00001', agoMs(LAUNCHED) - 120e3 - 1)], { root });
  assert.equal(e.status, 'failed');
  assert.equal(e.reason, 'sessão não encontrada');
});

test(`${SLUG} AC-5 tie on the largest startedAt adopts the first in list order`, () => {
  const root = makeWt('alfa');
  const t = agoMs(35 * MIN);
  const { e } = runAdopt([sess(root, 'c0c00001', t), sess(root, 'c0c00002', t)], { root });
  assert.equal(e.status, 'running');
  assert.equal(e.bgId, 'c0c00001');
  assert.equal(e.sessionId, 'sess-c0c00001');
});

test(`${SLUG} AC-5 entry root via symlink, session cwd the real path, is adopted`, () => {
  const root = makeWt('alfa');
  const link = join(tmp('lnk'), 'link');
  symlinkSync(root, link);
  const { e } = runAdopt([sess(root, 'd1d00001', agoMs(35 * MIN))], { root, entryRoot: link });
  assert.equal(e.status, 'running');
  assert.equal(e.bgId, 'd1d00001');
});

test(`${SLUG} AC-5 entry root real, session cwd via symlink, is adopted`, () => {
  const root = makeWt('alfa');
  const link = join(tmp('lnk'), 'link');
  symlinkSync(root, link);
  const { e } = runAdopt([sess(link, 'd2d00001', agoMs(35 * MIN))], { root });
  assert.equal(e.status, 'running');
  assert.equal(e.bgId, 'd2d00001');
});

test(`${SLUG} AC-5 a session whose cwd does not resolve is ignored and the tick continues`, () => {
  const root = makeWt('alfa');
  const { e } = runAdopt(
    [sess(join(tmp('gone'), 'missing', 'dir'), 'e0e00001', agoMs(30 * MIN)), sess(root, 'e0e00002', agoMs(35 * MIN))],
    { root },
  );
  assert.equal(e.status, 'running');
  assert.equal(e.bgId, 'e0e00002');
});

test(`${SLUG} AC-5 a session whose only match has an unresolvable cwd leaves today's rule (failed)`, () => {
  const root = makeWt('alfa');
  const { e } = runAdopt([sess(join(tmp('gone'), 'missing'), 'e0e00003', agoMs(30 * MIN))], { root });
  assert.equal(e.status, 'failed');
  assert.equal(e.reason, 'sessão não encontrada');
});

test(`${SLUG} AC-5 a session missing id is ignored`, () => {
  const root = makeWt('alfa');
  const s = sess(root, 'f0f00001', agoMs(30 * MIN));
  delete s.id;
  const { e } = runAdopt([s], { root });
  assert.equal(e.status, 'failed');
  assert.equal(e.reason, 'sessão não encontrada');
});

test(`${SLUG} AC-5 a session with non-numeric startedAt is ignored`, () => {
  const root = makeWt('alfa');
  const { e } = runAdopt([sess(root, 'f0f00002', new Date(agoMs(30 * MIN)).toISOString())], { root });
  assert.equal(e.status, 'failed');
  assert.equal(e.reason, 'sessão não encontrada');
});

test(`${SLUG} AC-5 on launch, the adopting agents call comes right after the --bg call`, () => {
  const root = makeWt('alfa');
  const sc = newScenario({ noId: true, agents: [sess(root, 'a1a00001', agoMs(0))] });
  writeQ(sc, [base('queued', root)]);
  const r = dispatch(sc);
  assert.equal(r.code, 0, r.err);
  const argvs = calls(sc).map((c) => c.argv[0]);
  const i = argvs.indexOf('--bg');
  assert.ok(i >= 0, '--bg called');
  assert.equal(argvs[i + 1], 'agents', 'agents right after --bg');
  assert.equal(readQ(sc)[0].bgId, 'a1a00001');
});

test(`${SLUG} AC-5 two running entries without bgId share a single agents call`, () => {
  const rootA = makeWt('alfa');
  const rootB = makeWt('beta');
  const sc = newScenario({
    agents: [sess(rootA, 'a2a00001', agoMs(35 * MIN)), sess(rootB, 'a2a00002', agoMs(35 * MIN), { name: 'gated-beta' })],
  });
  writeQ(sc, [
    base('running', rootA, { bgId: null, sessionId: null, launchedAt: ago(LAUNCHED) }),
    base('running', rootB, { slug: 'beta', bgId: null, sessionId: null, launchedAt: ago(LAUNCHED) }),
  ]);
  const r = dispatch(sc);
  assert.equal(r.code, 0, r.err);
  const q = readQ(sc);
  assert.equal(q[0].bgId, 'a2a00001');
  assert.equal(q[1].bgId, 'a2a00002');
  assert.equal(calls(sc).filter((c) => c.argv[0] === 'agents').length, 1, 'one agents call per tick');
});

// ---------------------------------------------------------------------- AC-8

for (const row of specRows('night-run-minors-e2e-teardown', 'AC-8')) {
  test(`${SLUG} AC-8.${row.ex}: ${clean(row['estado do worktree'])} -> ${clean(row['esperado: entrada'])} / ${clean(row['esperado: `stop`/`--resume`'])}`, () => {
    const state = row['estado do worktree'];
    const activeItem = state.match(/item ativo `(\w+)`/)?.[1] ?? null;
    const root = makeWt('alfa', activeItem);
    const stopped = /parada há 40 min/.test(state);
    const agents = stopped ? [{ id: 'aa110001', sessionId: 'sess-alfa', name: 'gated-alfa', cwd: root, state: 'blocked', startedAt: agoMs(40 * MIN) }] : [];
    const sc = newScenario({ agents });
    writeQ(sc, [base('running', root, { bgId: 'aa110001', sessionId: 'sess-alfa', launchedAt: ago(40 * MIN) })]);
    if (stopped) {
      const dir = join(sc.home, '.claude', 'projects', root.replace(/[^A-Za-z0-9]/g, '-'));
      mkdirSync(dir, { recursive: true });
      const f = join(dir, 'sess-alfa.jsonl');
      writeFileSync(f, '{"x":1}\n');
      const t = new Date(NOW.getTime() - 40 * MIN);
      utimesSync(f, t, t);
    }
    const r = dispatch(sc);
    assert.equal(r.code, 0, r.err);
    const e = readQ(sc)[0];
    const acts = actionCalls(sc);

    const expEntrada = clean(row['esperado: entrada']);
    if (/^done/.test(expEntrada)) {
      assert.equal(e.status, 'done');
      assert.equal(e.finishedAt, NOW_ISO, 'finishedAt = now');
    } else {
      assert.equal(e.status, 'running');
      assert.equal(e.nudges, 1, 'nudged');
    }
    const expAct = clean(row['esperado: `stop`/`--resume`']);
    if (expAct === 'nenhum') {
      assert.equal(acts.length, 0, 'no stop / --resume');
    } else {
      assert.ok(acts.some((c) => c.argv[0] === 'stop'), 'stop');
      assert.ok(acts.some((c) => c.argv.includes('--resume')), '--resume');
    }
  });
}

// ---------------------------------------------------------------------- AC-5 adoption, then the nudge

// The nudge stops a session listed in the entry's worktree before `--resume`; "in the worktree"
// is the same real-path match adoption uses, so a symlink on either side does not skip the stop.
for (const via of ['session cwd', 'entry root']) {
  test(`${SLUG} AC-5 an adopted blocked session reached via a symlinked ${via} is stopped before --resume`, () => {
    const root = makeWt('alfa');
    const link = join(tmp('lnk'), 'link');
    symlinkSync(root, link);
    const cwd = via === 'session cwd' ? link : root;
    const entryRoot = via === 'entry root' ? link : root;
    const { sc, e } = runAdopt([sess(cwd, 'aa110001', agoMs(LAUNCHED), { state: 'blocked' })], { root, entryRoot });
    assert.equal(e.status, 'running');
    assert.equal(e.sessionId, 'sess-aa110001', 'adopted');
    assert.equal(e.nudges, 1, 'nudged');
    const argvs = actionCalls(sc).map((c) => c.argv);
    const stop = argvs.findIndex((a) => a[0] === 'stop');
    const resume = argvs.findIndex((a) => a.includes('--resume'));
    assert.ok(stop >= 0, `stop called: ${JSON.stringify(argvs)}`);
    assert.equal(argvs[stop][1], 'aa110001', 'stop of the adopted session');
    assert.ok(resume > stop, `--resume after stop: ${JSON.stringify(argvs)}`);
  });
}
