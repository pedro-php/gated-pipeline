// night-run — the `dispatch` tick of `night-run.mjs` (AC-5..AC-10, R-2, R-3, R-4).
// Run: node --test .claude/hooks/night-run-dispatch.test.mjs
//
// Assumptions the implementation must match (the spec leaves them open):
//  - the "repository of the queue" for `git worktree list` is the git repo of the
//    process cwd (the tests run `dispatch` with cwd = a temp main repo);
//  - `dispatch.lock` is a file in NIGHT_QUEUE_DIR holding the pid as plain text;
//  - `claude agents --json --all` prints a JSON array of { id, sessionId, state, cwd };
//  - the parallel limit is `config.json` { parallel } in NIGHT_QUEUE_DIR.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  existsSync,
  readdirSync,
  chmodSync,
  realpathSync,
  utimesSync,
  rmSync,
  statSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeRepo, git } from './test-kit.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPT = join(HERE, 'night-run.mjs');
const nightRun = await import('./night-run.mjs');

const NOW = new Date('2026-10-29T02:30:00-03:00');
const NOW_ISO = NOW.toISOString();
const MIN = 60e3;
const ago = (ms) => new Date(NOW.getTime() - ms).toISOString();
const tmp = (p) => realpathSync(mkdtempSync(join(tmpdir(), `nrd-${p}-`)));
const clean = (s) => s.replaceAll('`', '').trim();
const local = (hhmm) => new Date(`2026-10-29T${hhmm}:00-03:00`).toISOString();

// ------------------------------------------------------------------ fixtures

const FAKE_CLAUDE = `#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const dir = __dirname;
const rd = (f, d) => { try { return JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); } catch { return d; } };
const argv = process.argv.slice(2);
const cfg = rd('cfg.json', {});
fs.appendFileSync(path.join(dir, 'calls.jsonl'), JSON.stringify({ argv, cwd: process.cwd() }) + '\\n');
if (argv[0] === 'agents') {
  const launched = cfg.hideLaunched ? [] : rd('launched.json', []);
  const list = launched.map((l) => ({ id: l.id, sessionId: 'sess-' + l.id, state: 'working', cwd: l.cwd }));
  console.log(JSON.stringify([...list, ...(cfg.agents || [])]));
  process.exit(0);
}
if (argv[0] === 'stop') process.exit(cfg.stopExit || 0);
if (argv[0] === '--bg') {
  const resume = argv.includes('--resume');
  const n = rd('n.json', 0) + 1;
  fs.writeFileSync(path.join(dir, 'n.json'), JSON.stringify(n));
  const code = resume ? cfg.resumeExit || 0 : cfg.bgExit || 0;
  if (code) {
    console.log('SECRET-OUT-xyz');
    console.error('SECRET-ERR-xyz');
    process.exit(code);
  }
  const id = (resume ? 'cafe' : 'abcd') + n.toString(16).padStart(4, '0');
  const launched = rd('launched.json', []);
  launched.push({ id, cwd: process.cwd() });
  fs.writeFileSync(path.join(dir, 'launched.json'), JSON.stringify(launched));
  console.log(cfg.noId ? 'started ok' : 'Started background session ' + id + ' (acme)');
  process.exit(0);
}
process.exit(0);
`;

let _main = null;
function mainRepo() {
  if (!_main) _main = realpathSync(makeRepo());
  return _main;
}
let _n = 0;

// A linked worktree of the shared main repo with an active item (or none).
function makeWt(slug, { item = slug, stage = 'specs', noState = false } = {}) {
  const main = mainRepo();
  const dir = join(tmp('wt'), slug);
  git(main, ['worktree', 'add', '-q', '-b', `nrd-${++_n}`, dir]);
  const root = realpathSync(dir);
  if (!noState) setItem(root, { item, stage });
  return root;
}
function setItem(root, { item, stage }) {
  const d = join(root, '.claude', 'state');
  mkdirSync(d, { recursive: true });
  writeFileSync(
    join(d, 'current.json'),
    JSON.stringify(
      {
        item,
        slug: item,
        type: 'fix',
        stage,
        flow: 2,
        session: 's-1',
        testScope: null,
        created: '2026-10-28',
        artifacts: { doc: `docs/fixes/2026-10-28-${item}.md`, tests: [] },
        startBranch: 'feature/x',
        touched: new Date().toISOString(),
      },
      null,
      2,
    ) + '\n',
  );
}

function newScenario({ parallel = 3, cfg = {} } = {}) {
  const fake = tmp('fake');
  writeFileSync(join(fake, 'claude'), FAKE_CLAUDE);
  chmodSync(join(fake, 'claude'), 0o755);
  writeFileSync(join(fake, 'cfg.json'), JSON.stringify(cfg));
  const home = tmp('home');
  const qdir = join(tmp('q'), 'night');
  mkdirSync(qdir, { recursive: true });
  if (parallel !== undefined) writeFileSync(join(qdir, 'config.json'), JSON.stringify({ parallel }));
  return { fake, home, qdir, heavy: tmp('heavy'), parallel };
}
const setCfg = (sc, cfg) => writeFileSync(join(sc.fake, 'cfg.json'), JSON.stringify(cfg));
const writeQ = (sc, entries) => writeFileSync(join(sc.qdir, 'queue.json'), JSON.stringify({ entries }));
const readQ = (sc) => JSON.parse(readFileSync(join(sc.qdir, 'queue.json'), 'utf8')).entries;
const byslug = (entries, slug) => entries.find((e) => e.slug === slug);
const calls = (sc) => {
  const f = join(sc.fake, 'calls.jsonl');
  return existsSync(f)
    ? readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l))
    : [];
};
const actionCalls = (sc) => calls(sc).filter((c) => c.argv[0] === 'stop' || c.argv[0] === '--bg');

function envOf(sc, extra = {}) {
  return {
    PATH: process.env.PATH,
    HOME: sc.home,
    TZ: 'America/Argentina/Buenos_Aires',
    NIGHT_RUN_NOW: NOW_ISO,
    NIGHT_QUEUE_DIR: sc.qdir,
    NIGHT_RUN_CLAUDE: join(sc.fake, 'claude'),
    HEAVY_SLOT_DIR: sc.heavy,
    ...extra,
  };
}
function dispatch(sc, extra = {}) {
  const r = spawnSync('node', [SCRIPT, 'dispatch'], { cwd: mainRepo(), env: envOf(sc, extra), encoding: 'utf8' });
  return { code: r.status, out: r.stdout ?? '', err: r.stderr ?? '' };
}

const baseEntry = (slug, status, root, over = {}) => ({
  slug,
  root,
  at: local('02:00'),
  status,
  nudges: 0,
  ...over,
});
// A running entry that is healthy: launched a minute ago, listed as working.
function runningEntry(sc, slug, root, over = {}) {
  const e = baseEntry(slug, 'running', root, {
    bgId: `bb${String(++_n).padStart(6, '0')}`,
    sessionId: `sess-${slug}`,
    launchedAt: ago(MIN),
    ...over,
  });
  return e;
}
const workingAgent = (e) => ({ id: e.bgId, sessionId: e.sessionId, state: 'working', cwd: e.root });

const encodeCwd = (cwd) => cwd.replace(/[^A-Za-z0-9]/g, '-');
function transcriptFile(sc, root, sessionId, mtimeDate) {
  const dir = join(sc.home, '.claude', 'projects', encodeCwd(root));
  mkdirSync(dir, { recursive: true });
  const f = join(dir, `${sessionId}.jsonl`);
  writeFileSync(f, '{"x":1}\n');
  utimesSync(f, mtimeDate, mtimeDate);
  return f;
}

// "alpha q 02:00, beta running" -> [{ slug, status, at }]
function parseQueueCell(cell) {
  const out = [];
  for (const piece of clean(cell).split(', ')) {
    const m = piece.match(/^([a-z][\w-]*) (queued|q|running|done|failed)(?: (\d\d:\d\d))?$/);
    if (m) out.push({ slug: m[1], status: m[2] === 'q' ? 'queued' : m[2], at: m[3] });
  }
  return out;
}
const slugsOf = (cell) => (/^none$/.test(cell.trim()) ? [] : clean(cell).replace(/\(.*\)/, '').split(',').map((s) => s.trim()).filter(Boolean));

const snapshotState = (roots) => {
  const out = {};
  for (const root of roots) {
    const d = join(root, '.claude', 'state');
    if (!existsSync(d)) continue;
    const walk = (p) => {
      for (const f of readdirSync(p)) {
        const fp = join(p, f);
        if (statSync(fp).isDirectory()) walk(fp);
        else out[fp] = createHash('sha1').update(readFileSync(fp)).digest('hex');
      }
    };
    walk(d);
  }
  return out;
};

// =============================================================== AC-5 (tick)

const col = (row, prefix) => row[Object.keys(row).find((k) => k.startsWith(prefix))];

for (const row of specRows('night-run', 'AC-5')) {
  test(`night-run AC-5.${row.ex}: ${clean(col(row, 'queue'))} -> ${clean(row['expected: after'])}`, () => {
    const queueCell = col(row, 'queue');
    const parallel = Number(clean(col(row, '`parallel`') ?? row.parallel ?? Object.values(row)[1]));
    const cfg = {};
    if (/exits ≠ 0/.test(queueCell)) cfg.bgExit = 1;
    if (/with no id in the output/.test(queueCell)) cfg.noId = true;
    if (/without the id/.test(queueCell)) cfg.hideLaunched = true;
    const sc = newScenario({ parallel, cfg });
    const items = parseQueueCell(queueCell);
    const entries = [];
    const agents = [];
    const roots = [];
    const itemOverride = queueCell.match(/the active item of `root` is `(\w+)`/)?.[1];
    for (const it of items) {
      const root = makeWt(it.slug, { item: itemOverride ?? it.slug });
      roots.push(root);
      if (it.status === 'running') {
        const e = runningEntry(sc, it.slug, root);
        entries.push(e);
        agents.push(workingAgent(e));
      } else if (it.status === 'queued') {
        entries.push(baseEntry(it.slug, 'queued', root, { at: local(it.at) }));
      } else {
        entries.push(baseEntry(it.slug, it.status, root));
      }
    }
    setCfg(sc, { ...cfg, agents });
    let lockFile = null;
    let deadPid = null;
    if (/worktree removed/.test(queueCell)) rmSync(entries[0].root, { recursive: true, force: true });
    if (/not in `git worktree list`/.test(queueCell)) {
      const sub = join(mainRepo(), `sub-${++_n}`);
      mkdirSync(sub, { recursive: true });
      entries[0].root = sub;
    }
    if (/of a live process/.test(queueCell)) {
      lockFile = join(sc.qdir, 'dispatch.lock');
      writeFileSync(lockFile, String(process.pid));
    }
    if (/of a dead pid/.test(queueCell)) {
      const p = spawnSync('node', ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8' });
      deadPid = p.stdout.trim();
      lockFile = join(sc.qdir, 'dispatch.lock');
      writeFileSync(lockFile, deadPid);
    }
    const corrupt = /is not JSON/.test(queueCell);
    const queueFile = join(sc.qdir, 'queue.json');
    if (corrupt) writeFileSync(queueFile, 'not json {{{');
    else if (entries.length) writeQ(sc, entries);

    const r = dispatch(sc);
    const after = corrupt || !existsSync(queueFile) ? null : readQ(sc);
    const expAfter = row['expected: after'];
    const launchedExp = slugsOf(row['expected: launched']);

    // "launched" = entries that became running. A row whose `after` is `launch failed`
    // still requires the `--bg` attempt (that is how the failure is learnt), so the attempts
    // the fake saw = the launched slugs plus the slugs that failed to launch, in queue order.
    const launchCalls = actionCalls(sc).filter((c) => c.argv[0] === '--bg');
    // The reason ("reason: launch failed") is not a slug and its status: drop it first.
    const statusText = clean(expAfter).replace(/reason: [^;,]+/g, '');
    const failedToLaunch = /launch failed/.test(expAfter)
      ? [...statusText.matchAll(/\b([a-z][\w-]*) failed\b/g)].map((m) => m[1])
      : [];
    const attemptsExp = [...launchedExp, ...failedToLaunch];
    if (!/dead pid|live process|is not JSON/.test(queueCell) || launchedExp.length || corrupt || /live process/.test(queueCell)) {
      assert.deepEqual(
        launchCalls.map((c) => c.argv[c.argv.indexOf('-n') + 1]),
        attemptsExp.map((s) => `gated-${s}`),
        `--bg attempts (in queue order). stderr: ${r.err}`,
      );
    }
    for (const s of failedToLaunch) {
      const attempt = launchCalls.find((c) => c.argv[c.argv.indexOf('-n') + 1] === `gated-${s}`);
      assert.deepEqual(attempt.argv, nightRun.launchArgs(s, nightRun.runPrompt(s)), `${s} attempt argv`);
      assert.equal(attempt.cwd, byslug(entries, s).root, `${s} attempt cwd = root`);
      const e = byslug(after, s);
      assert.notEqual(e.status, 'running', `${s} was not launched`);
    }
    if (corrupt) {
      assert.equal(r.code, 1);
      assert.ok(r.err.includes('unreadable queue:') && r.err.includes(queueFile), r.err);
      assert.equal(readFileSync(queueFile, 'utf8'), 'not json {{{');
      return;
    }
    if (!items.length) {
      assert.equal(r.code, 0, r.err);
      assert.equal(existsSync(queueFile), false, 'no queue file is created');
      return;
    }
    if (/exit 0/.test(expAfter)) {
      assert.equal(r.code, 0, r.err);
      assert.ok(r.err.includes('tick in progress'), r.err);
    } else {
      assert.equal(r.code, 0, r.err);
    }
    for (const s of launchedExp) {
      const e = byslug(after, s);
      assert.equal(e.status, 'running', `${s} running`);
      assert.match(e.bgId, /^[0-9a-f]{8}$/);
      assert.ok(e.launchedAt, 'launchedAt');
      if (/sessionId: null/.test(expAfter)) assert.equal(e.sessionId, null);
      else assert.equal(typeof e.sessionId, 'string');
    }
    for (const m of statusText.matchAll(/\b([a-z][\w-]*) (queued|running|done|failed)\b/g)) {
      assert.equal(byslug(after, m[1]).status, m[2], `${m[1]} ${m[2]}`);
    }
    const reason = clean(expAfter).match(/reason: ([^;]+?)(?:;|$)/)?.[1];
    if (reason) assert.equal(byslug(after, 'alpha').reason, reason);
    if (/done`\/`failed/.test(expAfter)) {
      assert.equal(byslug(after, 'alpha').status, 'done');
      assert.equal(byslug(after, 'beta').status, 'failed');
    }
    if (/lock taken back/.test(expAfter)) {
      assert.ok(!existsSync(lockFile) || readFileSync(lockFile, 'utf8').trim() !== deadPid, 'stale lock reclaimed');
    }
    if (/of a live process/.test(queueCell)) assert.equal(readFileSync(lockFile, 'utf8').trim(), String(process.pid));
  });
}

// ============================================================ AC-6 (argv, cwd)

for (const row of specRows('night-run', 'AC-6')) {
  test(`night-run AC-6.${row.ex}: ${clean(row.slug)} launches with the right argv and cwd`, () => {
    const slug = clean(row.slug);
    const want = clean(row['expected: argv']).split(/\s+/);
    const argv = nightRun.launchArgs(slug, 'THE-PROMPT');
    assert.deepEqual(argv, want.map((t) => (t === '<prompt>' ? 'THE-PROMPT' : t)));

    const sc = newScenario({ parallel: 3 });
    const root = makeWt(slug);
    writeQ(sc, [baseEntry(slug, 'queued', root)]);
    const r = dispatch(sc);
    assert.equal(r.code, 0, r.err);
    const launch = calls(sc).find((c) => c.argv[0] === '--bg');
    assert.ok(launch, 'claude --bg was run');
    assert.equal(clean(row['expected: cwd']), clean(row.root), 'expected cwd is the row root');
    assert.equal(basename(clean(row['expected: cwd'])), basename(root), 'fixture worktree stands for the row root');
    assert.equal(launch.cwd, root, 'cwd = entry root');
    assert.deepEqual(launch.argv, want.map((t) => (t === '<prompt>' ? nightRun.runPrompt(slug) : t)));
    const e = byslug(readQ(sc), slug);
    assert.equal(e.bgId, 'abcd0001');
    assert.equal(e.sessionId, 'sess-abcd0001', 'sessionId comes from `agents --json --all` by the same id');
  });
}

// ===================================================================== AC-7

test('night-run AC-7: runPrompt(slug) carries every instruction of the run', () => {
  const p = nightRun.runPrompt('alpha');
  assert.ok(p.includes('node .claude/hooks/wf.mjs resume'), 'resume command');
  assert.ok(/finish/.test(p), 'follow the pipeline until finish');
  assert.ok(p.includes('merge-approved.mjs'), 'names merge-approved.mjs (to forbid it)');
  assert.ok(/merge/i.test(p) && /(never|do not|don't)/i.test(p), 'forbids the merge question');
  assert.ok(p.includes('wf.mjs bail'), 'bail when stuck');
  assert.ok(p.includes('PushNotification'), 'push after finish');
  for (const d of ['MERGE', 'MERGE WITH CONDITIONS', 'DO NOT MERGE']) assert.ok(p.includes(d), d);
  assert.ok(p.includes('alpha'), 'slug in the push');
  assert.notEqual(nightRun.runPrompt('beta-2'), p, 'prompt is per slug');
  assert.ok(nightRun.runPrompt('beta-2').includes('beta-2'));
});

// ============================================================== AC-8 (tick)

for (const row of specRows('night-run', 'AC-8')) {
  test(`night-run AC-8.${row.ex}: ${row.worktree} / ${row['item state']} -> ${clean(row.expected)}`, () => {
    const sc = newScenario({ parallel: 3 });
    const state = row['item state'];
    let root;
    if (row.worktree === 'exists') {
      root = makeWt('alpha', {
        noState: /no active item/.test(state),
        stage: /stage `(\w+)`/.exec(state)?.[1] ?? 'specs',
      });
    } else {
      root = makeWt('alpha');
      rmSync(root, { recursive: true, force: true });
    }
    const e = runningEntry(sc, 'alpha', root);
    setCfg(sc, { agents: [workingAgent(e)] });
    writeQ(sc, [e]);
    const before = snapshotState([root]);
    const r = dispatch(sc);
    assert.equal(r.code, 0, r.err);
    const got = readQ(sc)[0];
    const want = clean(row.expected);
    const status = want.match(/^(done|failed)|^stays (running)/);
    if (/stays running/.test(want)) assert.equal(got.status, 'running');
    else assert.equal(got.status, status[1]);
    if (/finishedAt/.test(want)) assert.ok(!Number.isNaN(Date.parse(got.finishedAt)), 'finishedAt');
    const reason = want.match(/reason: (.+)$/)?.[1];
    if (reason) assert.equal(got.reason, reason);
    assert.deepEqual(snapshotState([root]), before, 'item state untouched');
    assert.equal(actionCalls(sc).length, 0, 'no launch/stop');
  });
}

// ================================================================ AC-9

const toMs = (txt, fallback) => {
  if (/future/.test(txt)) return 0;
  const m = txt.match(/(\d+) min(?: (\d+) s)?/);
  return m ? Number(m[1]) * MIN + Number(m[2] ?? 0) * 1000 : fallback;
};
const parseRow9 = (row) => {
  const sessCell = clean(row.session);
  const since = toMs(row['last nudge/launch ago'], 0);
  const sessionState = /^absent/.test(sessCell) ? null : sessCell.match(/^(\w+)/)[1];
  return {
    sessionState,
    nullSession: /sessionId null/.test(sessCell),
    heavyAlive: row['live heavy step'] === 'yes',
    silentMs: toMs(row['transcript unwritten for'], since),
    noTranscript: /transcript missing/.test(row['transcript unwritten for']),
    unreadable: /unreadable/.test(row['transcript unwritten for']),
    future: /future/.test(row['transcript unwritten for']),
    sinceNudgeMs: since,
    nudges: Number(row.nudges),
    want: clean(row.expected),
  };
};

for (const row of specRows('night-run', 'AC-9')) {
  const p = parseRow9(row);
  const expectedKind = /^nudge/.test(p.want) ? 'nudge' : /^`?failed|^failed/.test(p.want) ? 'fail' : 'none';

  if (!p.nullSession) {
    test(`night-run AC-9.${row.ex}: nudgeDecision ${p.sessionState ?? 'absent'} heavy=${row['live heavy step']} nudges=${p.nudges} -> ${expectedKind}`, () => {
      const got = nightRun.nudgeDecision({
        sessionState: p.sessionState,
        heavyAlive: p.heavyAlive,
        silentMs: p.silentMs,
        sinceNudgeMs: p.sinceNudgeMs,
        nudges: p.nudges,
      });
      assert.equal(got, expectedKind);
    });
  }

  test(`night-run AC-9.${row.ex}: tick — ${p.want}`, async () => {
    const sc = newScenario({ parallel: 3 });
    const root = makeWt('alpha');
    const e = runningEntry(sc, 'alpha', root, {
      bgId: 'aa11',
      sessionId: p.nullSession ? null : 'sess-alpha',
      nudges: p.nudges,
      launchedAt: p.nudges ? ago(600 * MIN) : ago(p.sinceNudgeMs),
      ...(p.nudges ? { lastNudgeAt: ago(p.sinceNudgeMs) } : {}),
    });
    const agents = [];
    if (p.sessionState && !p.nullSession) agents.push({ id: 'aa11', sessionId: 'sess-alpha', state: p.sessionState, cwd: root });
    setCfg(sc, { agents });
    writeQ(sc, [e]);
    if (!p.noTranscript) {
      const mt = p.future ? new Date(NOW.getTime() + 10 * MIN) : new Date(NOW.getTime() - p.silentMs);
      const f = transcriptFile(sc, root, 'sess-alpha', mt);
      if (p.unreadable) chmodSync(f, 0o000);
    }
    let step = null;
    if (p.heavyAlive) {
      const sleeper = join(root, '.claude', 'hooks', 'gate-mechanic.mjs');
      writeFileSync(sleeper, 'setTimeout(() => {}, 60000);\n');
      step = spawn(process.execPath, [sleeper], { cwd: root, stdio: 'ignore' });
      await new Promise((r) => setTimeout(r, 200));
    }
    let r;
    try {
      r = dispatch(sc);
    } finally {
      step?.kill('SIGKILL');
    }
    assert.equal(r.code, 0, r.err);
    const got = readQ(sc)[0];
    const acts = actionCalls(sc);
    if (expectedKind === 'nudge') {
      assert.ok(acts.some((c) => c.argv.includes('--resume')), 'resume launched');
      const n = Number(p.want.match(/nudges: (\d+)/)?.[1] ?? p.nudges + 1);
      assert.equal(got.nudges, n);
      assert.equal(got.status, 'running');
    } else if (expectedKind === 'fail') {
      assert.equal(got.status, 'failed');
      // p.want is backtick-free (clean); the reason ends at the next "," or the end of the cell
      assert.equal(got.reason, p.want.match(/reason: ([^,]+)/)[1].trim());
      assert.ok(!acts.some((c) => c.argv[0] === 'stop'), 'no claude stop');
      assert.ok(!acts.some((c) => c.argv.includes('--resume')), 'no resume');
    } else {
      assert.equal(acts.length, 0, 'no stop/launch');
      assert.equal(got.status, 'running');
      assert.equal(got.nudges, p.nudges);
    }
  });
}

test('night-run AC-9: transcriptDir encodes every non-alphanumeric of cwd with "-"', () => {
  assert.equal(nightRun.transcriptDir('/home/u/my_proj.x', '/h'), join('/h', '.claude', 'projects', '-home-u-my-proj-x'));
});

test('night-run AC-9: a newer file under <sessionId>/ keeps the transcript fresh (nudge held back)', () => {
  const sc = newScenario({ parallel: 3 });
  const root = makeWt('alpha');
  const e = runningEntry(sc, 'alpha', root, { bgId: 'aa11', launchedAt: ago(120 * MIN) });
  setCfg(sc, { agents: [{ id: 'aa11', sessionId: 'sess-alpha', state: 'blocked', cwd: root }] });
  writeQ(sc, [e]);
  transcriptFile(sc, root, 'sess-alpha', new Date(NOW.getTime() - 120 * MIN));
  const sub = join(sc.home, '.claude', 'projects', encodeCwd(root), 'sess-alpha', 'subagents');
  mkdirSync(sub, { recursive: true });
  const f = join(sub, 'agent.jsonl');
  writeFileSync(f, '{}\n');
  const t = new Date(NOW.getTime() - 5 * MIN);
  utimesSync(f, t, t);
  const r = dispatch(sc);
  assert.equal(r.code, 0, r.err);
  assert.equal(actionCalls(sc).length, 0);
  assert.equal(readQ(sc)[0].nudges, 0);
});

// ================================================================ AC-10

test('night-run AC-10: resumeArgs and nudgePrompt', () => {
  assert.deepEqual(nightRun.resumeArgs('alpha', 'sess-1', 'P'), [
    '--bg',
    '--resume',
    'sess-1',
    '--remote-control',
    'gated-alpha',
    '--permission-mode',
    'auto',
    'P',
  ]);
  const p = nightRun.nudgePrompt('alpha');
  assert.ok(p.includes('wf.mjs resume'));
  assert.ok(p.includes('wf.mjs bail'));
  assert.ok(p.includes('merge-approved.mjs'));
  assert.ok(/(never|do not|don't)/i.test(p));
  assert.ok(p.includes('PushNotification'));
});

for (const row of specRows('night-run', 'AC-10')) {
  test(`night-run AC-10.${row.ex}: ${row['session in the list']} -> ${clean(row['expected: entry'])}`, () => {
    const cell = row['session in the list'];
    const listed = /^yes/.test(cell);
    const bgId = clean(cell).match(/bgId (\w+)/)?.[1] ?? 'aa11';
    const sc = newScenario({ parallel: 3 });
    const root = makeWt('alpha');
    const e = runningEntry(sc, 'alpha', root, { bgId, launchedAt: ago(31 * MIN) });
    const cfg = {};
    if (/exits ≠ 0/.test(cell)) cfg.resumeExit = 1;
    if (listed) {
      cfg.agents = [
        { id: bgId, sessionId: 'sess-alpha', state: 'blocked', cwd: /another directory/.test(cell) ? tmp('other') : root },
      ];
    } else {
      cfg.agents = [];
    }
    setCfg(sc, cfg);
    writeQ(sc, [e]);
    const r = dispatch(sc);
    assert.equal(r.code, 0, r.err);
    // The cell is literal only in row a; b–d are prose ("only the --bg --resume …", "stop, --bg --resume",
    // "(no stop)"). Meaning: a `stop <bgId>` when the cell names one (and not "no stop"),
    // then always the full resume argv of the AC-10 statement.
    const cmdCell = clean(row['expected: commands, in order']);
    const wantStop = /\bstop\b/.test(cmdCell) && !/no stop/.test(cmdCell);
    const resumeArgv = [
      '--bg',
      '--resume',
      'sess-alpha',
      '--remote-control',
      'gated-alpha',
      '--permission-mode',
      'auto',
      nightRun.nudgePrompt('alpha'),
    ];
    const norm = [...(wantStop ? [['stop', bgId]] : []), resumeArgv];
    const acts = actionCalls(sc);
    assert.deepEqual(acts.map((c) => c.argv), norm);
    for (const c of acts) assert.equal(c.cwd, c.argv[0] === 'stop' ? c.cwd : root, 'resume runs in root');
    const got = readQ(sc)[0];
    assert.equal(got.nudges, 1);
    assert.equal(got.lastNudgeAt, NOW_ISO);
    if (/old `bgId` kept/.test(row['expected: entry'])) assert.equal(got.bgId, bgId);
    else assert.match(got.bgId, /^cafe[0-9a-f]{4}$/);
    assert.equal(got.status, 'running');
  });
}

// ================================================================ R-2

test('night-run R-2: a tick never leaves more running than max(parallel, running before)', () => {
  let seed = 20261029;
  const rnd = (n) => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed % n;
  };
  let launches = 0;
  for (let it = 0; it < 12; it++) {
    const parallel = 1 + rnd(4);
    const sc = newScenario({ parallel, cfg: rnd(3) === 0 ? { bgExit: 1 } : {} });
    const entries = [];
    const agents = [];
    const n = 2 + rnd(5);
    for (let i = 0; i < n; i++) {
      const slug = `s${i}`;
      const root = makeWt(slug);
      const k = rnd(5);
      if (k === 0) {
        const e = runningEntry(sc, slug, root);
        entries.push(e);
        agents.push(workingAgent(e));
      } else if (k === 1) entries.push(baseEntry(slug, 'queued', root, { at: local('04:00') }));
      else if (k === 2) entries.push(baseEntry(slug, rnd(2) ? 'done' : 'failed', root));
      else entries.push(baseEntry(slug, 'queued', root, { at: local(`0${rnd(3)}:${rnd(2) ? '00' : '30'}`) }));
    }
    setCfg(sc, { ...JSON.parse(readFileSync(join(sc.fake, 'cfg.json'), 'utf8')), agents });
    writeQ(sc, entries);
    const before = entries.filter((e) => e.status === 'running').length;
    const r = dispatch(sc);
    assert.equal(r.code, 0, r.err);
    const after = readQ(sc).filter((e) => e.status === 'running').length;
    assert.ok(after <= Math.max(parallel, before), `iteration ${it}: ${after} running > max(${parallel}, ${before})`);
    launches += actionCalls(sc).filter((c) => c.argv[0] === '--bg').length;
  }
  assert.ok(launches > 0, 'the generated ticks launched something (the bound is not vacuous)');
});

// ================================================================ R-3

test('night-run R-3: dispatch writes nothing under <root>/.claude/state/ and never merges or pushes', () => {
  const sc = newScenario({ parallel: 3 });
  // a git shim logging every subcommand, delegating to the real git
  const realGit = ['/usr/bin/git', '/usr/local/bin/git', '/bin/git'].find((p) => existsSync(p));
  const shim = tmp('shim');
  const gitLog = join(shim, 'git.log');
  writeFileSync(join(shim, 'git'), `#!/bin/sh\necho "$@" >> "${gitLog}"\nexec ${realGit} "$@"\n`);
  chmodSync(join(shim, 'git'), 0o755);

  const launchRoot = makeWt('alpha');
  const nudgeRoot = makeWt('beta');
  const doneRoot = makeWt('gamma', { noState: true });
  const roots = [launchRoot, nudgeRoot, doneRoot];
  const marker = join(tmp('marker'), 'merge-approved-ran');
  for (const r of roots) writeFileSync(join(r, '.claude', 'hooks', 'merge-approved.mjs'), `require('fs').writeFileSync(${JSON.stringify(marker)}, 'x');\n`);
  const nudgeE = runningEntry(sc, 'beta', nudgeRoot, { bgId: 'aa11', launchedAt: ago(90 * MIN) });
  const doneE = runningEntry(sc, 'gamma', doneRoot);
  setCfg(sc, { agents: [{ id: 'aa11', sessionId: 'sess-beta', state: 'blocked', cwd: nudgeRoot }, workingAgent(doneE)] });
  writeQ(sc, [baseEntry('alpha', 'queued', launchRoot), nudgeE, doneE]);
  const before = snapshotState(roots);
  const r = dispatch(sc, { PATH: `${shim}:${process.env.PATH}` });
  assert.equal(r.code, 0, r.err);
  assert.ok(actionCalls(sc).some((c) => c.argv.includes('--resume')), 'the nudge ran');
  assert.deepEqual(snapshotState(roots), before, 'state files untouched');
  const log = existsSync(gitLog) ? readFileSync(gitLog, 'utf8') : '';
  assert.ok(!/\b(merge|push)\b/.test(log), `git calls: ${log}`);
  assert.equal(existsSync(marker), false, 'merge-approved.mjs never ran');
  for (const c of calls(sc)) {
    assert.ok(!c.argv.some((t) => /^(merge|push)$/.test(t)), 'no merge/push through claude');
  }
});

// ================================================================ R-4

test('night-run R-4: every reason is a fixed text; tool output never reaches the queue', () => {
  const FIXED = [
    'launch failed',
    'worktree gone',
    'worktree does not match',
    'stopped after 6 nudges',
    'session not found',
  ];
  const sc = newScenario({ parallel: 9, cfg: { bgExit: 1, resumeExit: 1 } });
  const launchFail = makeWt('l1');
  const gone = makeWt('l2');
  rmSync(gone, { recursive: true, force: true });
  const mismatch = makeWt('l3', { item: 'other' });
  const stuck = makeWt('l4');
  const noSess = makeWt('l5');
  const nudgeFails = makeWt('l6');
  const stuckE = runningEntry(sc, 'l4', stuck, { bgId: 'aa11', nudges: 6, launchedAt: ago(600 * MIN), lastNudgeAt: ago(40 * MIN) });
  const noSessE = runningEntry(sc, 'l5', noSess, { bgId: 'aa12', sessionId: null, launchedAt: ago(40 * MIN) });
  const nudgeE = runningEntry(sc, 'l6', nudgeFails, { bgId: 'aa13', launchedAt: ago(40 * MIN) });
  setCfg(sc, {
    bgExit: 1,
    resumeExit: 1,
    agents: [
      { id: 'aa11', sessionId: 'sess-l4', state: 'blocked', cwd: stuck },
      { id: 'aa13', sessionId: 'sess-l6', state: 'blocked', cwd: nudgeFails },
    ],
  });
  writeQ(sc, [
    baseEntry('l1', 'queued', launchFail),
    baseEntry('l2', 'queued', gone),
    baseEntry('l3', 'queued', mismatch),
    stuckE,
    noSessE,
    nudgeE,
  ]);
  const r = dispatch(sc);
  assert.equal(r.code, 0, r.err);
  const raw = readFileSync(join(sc.qdir, 'queue.json'), 'utf8');
  assert.ok(!raw.includes('SECRET'), 'no tool output in the queue');
  const entries = readQ(sc);
  assert.ok(entries.filter((e) => e.status === 'failed').length >= 4, 'scenario produced failures');
  for (const e of entries) {
    if (e.reason !== undefined) assert.ok(FIXED.includes(e.reason), `reason "${e.reason}" is not a fixed text`);
  }
});

// ------------------------------------------------- night-run AC-5: hung claude call
test('night-run AC-5: a claude call that hangs is cut by a timeout and the tick still ends', () => {
  const sc = newScenario({ parallel: 3 });
  writeFileSync(
    join(sc.fake, 'claude'),
    `#!/usr/bin/env node
const a = process.argv.slice(2);
if (a[0] === 'agents') { console.log('[]'); process.exit(0); }
setTimeout(() => {}, 3600e3);
`,
  );
  chmodSync(join(sc.fake, 'claude'), 0o755);
  const root = makeWt('hang-alpha');
  writeQ(sc, [baseEntry('hang-alpha', 'queued', root, { at: local('02:00') })]);
  const r = spawnSync('node', [SCRIPT, 'dispatch'], {
    cwd: mainRepo(),
    env: envOf(sc, { NIGHT_RUN_CLAUDE_TIMEOUT_MS: '1000' }),
    encoding: 'utf8',
    timeout: 30e3,
  });
  assert.equal(r.signal, null, 'dispatch was killed by the test timeout: the tick hung on claude');
  assert.equal(r.status, 0, r.stderr);
  const e = byslug(readQ(sc), 'hang-alpha');
  assert.equal(e.status, 'failed');
  assert.equal(e.reason, 'launch failed');
  assert.equal(existsSync(join(sc.qdir, 'dispatch.lock')), false, 'dispatch.lock left behind');
});

test('night-run AC-5: every claude call is bounded — 120 s for --bg, 60 s for agents and stop, NIGHT_RUN_CLAUDE_TIMEOUT_MS overrides', () => {
  assert.equal(nightRun.claudeTimeoutMs(nightRun.launchArgs('alpha', 'P'), {}), 120e3);
  assert.equal(nightRun.claudeTimeoutMs(nightRun.resumeArgs('alpha', 'sess-1', 'P'), {}), 120e3);
  assert.equal(nightRun.claudeTimeoutMs(['agents', '--json', '--all'], {}), 60e3);
  assert.equal(nightRun.claudeTimeoutMs(['stop', 'aa11'], {}), 60e3);
  assert.equal(nightRun.claudeTimeoutMs(['--bg'], { NIGHT_RUN_CLAUDE_TIMEOUT_MS: '1500' }), 1500);
  assert.equal(nightRun.claudeTimeoutMs(['stop', 'aa11'], { NIGHT_RUN_CLAUDE_TIMEOUT_MS: '1500' }), 1500);
  for (const bad of ['', '0', '-5', 'abc'])
    assert.equal(
      nightRun.claudeTimeoutMs(['stop', 'aa11'], { NIGHT_RUN_CLAUDE_TIMEOUT_MS: bad }),
      60e3,
      `override ${JSON.stringify(bad)} is ignored`,
    );
});

// ------------------------------------------------- night-run AC-5: launch guards
test('night-run AC-5: a root in another repo whose active item has the slug is refused (not in git worktree list)', () => {
  const sc = newScenario({ parallel: 3 });
  const other = realpathSync(makeRepo());
  setItem(other, { item: 'guard-alpha', stage: 'specs' });
  writeQ(sc, [baseEntry('guard-alpha', 'queued', other)]);
  const r = dispatch(sc);
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(actionCalls(sc), [], 'claude ran in a directory that is not a worktree of the queue repo');
  const e = byslug(readQ(sc), 'guard-alpha');
  assert.equal(e.status, 'failed');
  assert.equal(e.reason, 'worktree does not match');
});

test('night-run AC-5: a slug outside [a-z0-9][a-z0-9-]* is refused even when the active item carries it', () => {
  const sc = newScenario({ parallel: 3 });
  const root = makeWt('Bad_Slug');
  writeQ(sc, [baseEntry('Bad_Slug', 'queued', root)]);
  const r = dispatch(sc);
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(actionCalls(sc), [], 'launched with an invalid slug');
  const e = byslug(readQ(sc), 'Bad_Slug');
  assert.equal(e.status, 'failed');
  assert.equal(e.reason, 'worktree does not match');
});

// ------------------------------------------------- night-run AC-10: stop that fails
test('night-run AC-10: a nudge whose claude stop fails does not resume the live session and keeps bgId and sessionId', () => {
  const sc = newScenario({ parallel: 3 });
  const root = makeWt('stopfail-alpha');
  const e = runningEntry(sc, 'stopfail-alpha', root, {
    bgId: 'aa11aa11',
    sessionId: 'sess-stopfail',
    launchedAt: ago(40 * MIN),
  });
  setCfg(sc, {
    stopExit: 1,
    agents: [{ id: 'aa11aa11', sessionId: 'sess-stopfail', state: 'blocked', cwd: root }],
  });
  writeQ(sc, [e]);
  const r = dispatch(sc);
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(
    actionCalls(sc).map((c) => c.argv),
    [['stop', 'aa11aa11']],
    'stop was tried and no --resume followed (a resume of a live session starts a copy)',
  );
  const got = readQ(sc)[0];
  assert.equal(got.status, 'running');
  assert.equal(got.bgId, 'aa11aa11', 'bgId untouched');
  assert.equal(got.sessionId, 'sess-stopfail', 'sessionId untouched');
  // the failed attempt counts like a failed resume (AC-10 c): spaced 30 min and capped at 6
  assert.equal(got.nudges, 1);
  assert.equal(got.lastNudgeAt, NOW_ISO);
});

// ------------------------------------------------- night-run AC-10: stop of an exited session
test('night-run AC-10: a session listed as done (exited) is resumed even when its claude stop fails', () => {
  const sc = newScenario({ parallel: 3 });
  const root = makeWt('stopdone-alpha');
  const e = runningEntry(sc, 'stopdone-alpha', root, {
    bgId: 'aa22aa22',
    sessionId: 'sess-stopdone',
    launchedAt: ago(40 * MIN),
  });
  // the real CLI exits 1 on `stop` of a session that already exited
  setCfg(sc, {
    stopExit: 1,
    agents: [{ id: 'aa22aa22', sessionId: 'sess-stopdone', state: 'done', cwd: root }],
  });
  writeQ(sc, [e]);
  transcriptFile(sc, root, 'sess-stopdone', new Date(NOW.getTime() - 40 * MIN));
  const r = dispatch(sc);
  assert.equal(r.code, 0, r.err);
  const acts = actionCalls(sc).map((c) => c.argv);
  assert.ok(
    acts.some((a) => a.includes('--resume')),
    `never resumed: an exited session has no live copy to fear (calls: ${JSON.stringify(acts)})`,
  );
  assert.deepEqual(acts.at(-1), nightRun.resumeArgs('stopdone-alpha', 'sess-stopdone', nightRun.nudgePrompt('stopdone-alpha')));
  const resume = actionCalls(sc).find((c) => c.argv.includes('--resume'));
  assert.equal(resume.cwd, root, 'resume runs in root');
  const got = readQ(sc)[0];
  assert.equal(got.status, 'running');
  assert.equal(got.nudges, 1);
  assert.equal(got.lastNudgeAt, NOW_ISO);
  assert.match(got.bgId, /^cafe[0-9a-f]{4}$/, 'bgId of the new --bg');
  assert.equal(got.sessionId, 'sess-stopdone');
});
