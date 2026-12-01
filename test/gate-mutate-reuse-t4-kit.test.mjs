// Shared helpers of the gate-mutate-reuse-t4-*.test.mjs files (feature
// gate-mutate-reuse-speedup, run t4: AC-10, AC-11, AC-12, AC-19). It holds no
// test of its own; it is named *.test.mjs so it sits under the test lock with
// the files that use it.
//
// The rows come from spec-rows/gate-mutate-reuse-speedup.json (specRows): no
// row value is copied here. Each prose cell is read clause by clause; a clause
// no helper understands fails the test as an assertion, never skips it.
//
// Scenes: an item in `implementation` whose `wf round premutate` recorded the
// tree `T1`; `openRound1` opens round 1 on it; `retryWith` is a `round retry`
// that photographs `T2` after a config or doc change; `moveSnapshot` is the
// hand-assembled state of a round photographed over a later tree.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import {
  specRows,
  FAKE,
  newItem,
  record,
  premutate,
  wfRun,
  gateMutate,
  state,
  patchState,
  write,
  read,
  git,
  strykerCalls,
  clearCalls,
  mutateArg,
  linesOf,
  pathLines,
  body,
  ok,
  FIXTURE_WAIVER,
  temps,
  cleanup as baseCleanup,
  tmp,
  childEnv,
  existsSync,
  readFileSync,
  writeFileSync,
  rmSync,
  join,
} from './mutate-incremental-kit.test.mjs';
import { strykerEnv } from './test-kit.mjs';
import { snapshotTree } from './gate-diff.mjs';
import { requestPreempt, waitingRequester, readQueueFile, until } from './heavy-preempt-kit.mjs';

export { specRows, newItem, record, premutate, wfRun, gateMutate, state, patchState, write, read, git, strykerCalls, clearCalls, mutateArg, linesOf, pathLines, body, ok, join, existsSync, rmSync, writeFileSync, readFileSync };

export const SLUG = 'gate-mutate-reuse-speedup';
export const rows = (ac) => specRows(SLUG, ac);

// ------------------------------------------------------------- fake Stryker
// The kit's fake, plus: FAKE_INSTRUMENT appends `// stryMutAct_0` to the first
// file of `--mutate` (a run killed then leaves an instrumented source), and
// FAKE_SIGKILL kills the fake itself after it wrote its report (a Stryker killed
// by memory: gate-mutate reads a SIGKILL as exit 76).
export const FAKE2 = FAKE.replace(
  'if (process.env.FAKE_HOLD) {',
  [
    'if (process.env.FAKE_INSTRUMENT) {',
    "  const at2 = args.indexOf('--mutate');",
    "  const first = String(args[at2 + 1]).split(',')[0];",
    "  appendFileSync(first.slice(0, first.lastIndexOf(':')), '// stryMutAct_0\\n');",
    '}',
    'if (process.env.FAKE_HOLD) {',
  ].join('\n')
).replace('process.exit(Number(mine?.exit ?? 0));', "if (process.env.FAKE_SIGKILL) process.kill(process.pid, 'SIGKILL');\nprocess.exit(Number(mine?.exit ?? 0));");
assert.notEqual(FAKE2, FAKE, 'fixture: the fake Stryker was extended');
assert.ok(FAKE2.includes('FAKE_SIGKILL') && FAKE2.includes('FAKE_INSTRUMENT'), 'fixture: both hooks of the fake are in place');

export const cleanup = () => {
  for (const c of running.splice(0)) {
    for (const target of [-c.pid, c.pid]) {
      try {
        process.kill(target, 'SIGKILL');
      } catch {
        /* gone */
      }
    }
  }
  baseCleanup();
};
const running = [];

// ------------------------------------------------------------------- spawns

// The run in the background: its own throwaway queue, output captured, its own
// process group (so a test can kill it whole).
export function spawnRun(root, args, { spec = {}, env = {}, script = 'gate-mutate.mjs' } = {}) {
  const queue = tmp('heavy-t4-');
  temps.push(queue);
  const specFile = join(queue, 'fake-spec.json');
  writeFileSync(specFile, JSON.stringify(spec));
  const child = spawn(process.execPath, [join(root, '.claude', 'hooks', script), ...args], {
    cwd: root,
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: childEnv({
      HEAVY_SLOT_DIR: queue,
      HEAVY_SLOT_KILL_GRACE_MS: '300',
      GATE_MUTATE_SAMPLE: undefined,
      CLAUDE_CODE_SESSION_ID: 's-1',
      CLAUDE_CODE_CHILD_SESSION: '',
      ...strykerEnv(root),
      FAKE_SPEC_FILE: specFile,
      ...env,
    }),
  });
  let out = '';
  let err = '';
  child.stdout.on('data', (d) => (out += d));
  child.stderr.on('data', (d) => (err += d));
  const exited = new Promise((r) => child.once('exit', (code, signal) => r({ code, signal })));
  running.push(child);
  const run = {
    child,
    queue,
    exited,
    err: () => err,
    outText: () => out,
    json: () => {
      try {
        return JSON.parse(out);
      } catch {
        return null;
      }
    },
  };
  return run;
}

export async function waitFile(path, ms = 120000) {
  const end = Date.now() + ms;
  while (!existsSync(path)) {
    assert.ok(Date.now() < end, `waited for ${path}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

// A run parked inside the fake Stryker: `hold` is the release file.
export async function parked(root, args, opts = {}) {
  const hold = join(tmp('hold-'), 'release');
  const run = spawnRun(root, args, { ...opts, env: { ...(opts.env ?? {}), FAKE_HOLD: hold } });
  try {
    await waitFile(`${hold}.started`);
  } catch (e) {
    throw new Error(`${e.message}: ${run.err()}${run.outText()}`);
  }
  const release = () => writeFileSync(hold, '');
  return { run, hold, release, fakePid: Number(readFileSync(`${hold}.started`, 'utf8')) };
}

export function killRun(run, fakePid) {
  for (const target of [-run.child.pid, run.child.pid, fakePid]) {
    try {
      process.kill(target, 'SIGKILL');
    } catch {
      /* gone */
    }
  }
}

// A hotfix asks for the slot while the run is parked: it ends with exit 75.
export async function preempt(run) {
  const e = await until(() => (readQueueFile(run.queue)?.entries ?? []).find((x) => x.state === 'running'), { owners: [], what: 'the run holds a slot' });
  const req = waitingRequester();
  await requestPreempt(run.queue, e.id, req.e);
  return req;
}

// ------------------------------------------------------------------- scenes

const SOCKET_GUARD = "it('guard', () => {});\n";

// An item with `server/src/<file>.ts` (n lines) and, with `both`, a socket
// package with `socket/src/<socketFile>` (20 lines). `risk` puts a risk axis
// in the server file. `dev` files go on `development`. The premutate of the
// fixture is recorded with `prem` (and `premSocket`).
export function scene({ file = 'a', n = 100, both = false, socketFile = 's', risk = false, dev = {}, prem = { default: 'Killed' }, premSocket = null } = {}) {
  const extra = { 'fake-stryker.mjs': FAKE2, 'server/package.json': '{}\n', ...dev };
  const more = {};
  if (both) {
    extra['socket/package.json'] = '{}\n';
    extra[`socket/src/${socketFile}.spec.ts`] = SOCKET_GUARD;
    more[`socket/src/${socketFile}.ts`] = body(20);
  }
  const ctx = newItem({ file, n, extra, more });
  ctx.socketRel = both ? `src/${socketFile}.ts` : null;
  ctx.tail = '';
  if (risk && file !== 'r') {
    ctx.tail = ' // contaId';
    write(ctx.root, ctx.src, body(n, ctx.tail));
  }
  if (file === 'r') ctx.tail = ' // contaId';
  record(ctx, prem, { others: both ? { socket: premSocket ?? prem } : {} });
  ctx.T = { T1: premutate(ctx.root).tree };
  ctx.windows = { server: `${ctx.rel}:1-${n}`, ...(both ? { socket: `${ctx.socketRel}:1-20` } : {}) };
  return ctx;
}

// `wf stage validation` + `round start`: round 1 photographs T1.
export function openRound1(ctx) {
  const pre = premutate(ctx.root);
  const waive = pre.exit === 1 ? ['--survivors', FIXTURE_WAIVER] : [];
  ok(wfRun(ctx.root, ['model', 'preflight', 'fixture-model']), 'model preflight');
  ok(wfRun(ctx.root, ['stage', 'validation', ...waive]), 'stage validation');
  const r = ok(wfRun(ctx.root, ['round', 'start', ...waive]), 'round start');
  assert.equal(r.json?.snapshot, pre.tree, 'fixture: round 1 opened on the tree of the premutate');
  ctx.T.T1 = pre.tree;
  clearCalls(ctx.root);
}

let seq = 0;
// A config change in `pkg` (what `round retry` accepts).
export function configChange(ctx, pkg) {
  write(ctx.root, `${pkg}/package.json`, `{ "name": "${pkg}", "revision": ${++seq} }\n`);
}

// `edit` then `round retry`: the round is re-photographed as `label`.
export function retryWith(ctx, edit, label = 'T2') {
  edit(ctx);
  const r = ok(wfRun(ctx.root, ['round', 'retry', 'fixture: config or doc']), 'round retry');
  assert.ok(r.json?.snapshot, 'fixture: round retry photographed the tree');
  assert.notEqual(r.json.snapshot, ctx.T.T1, 'fixture: the new photograph is another tree');
  ctx.T[label] = r.json.snapshot;
  clearCalls(ctx.root);
}

// The hand-assembled state: `edit` changes the tree, and the open round's
// photograph becomes the tree of now (what a `round retry` would not allow).
export function moveSnapshot(ctx, edit, label) {
  edit(ctx);
  const tree = snapshotTree(ctx.root);
  patchState(ctx.root, (s) => {
    s.gate.snapshots[s.gate.round - 1] = tree;
  });
  ctx.T[label] = tree;
  clearCalls(ctx.root);
}

export const appendDocProse = (ctx) => write(ctx.root, ctx.doc, `${read(ctx.root, ctx.doc)}\nUma linha nova de prosa.\n`);
export const appendDocEquivalent = (ctx, entry) => write(ctx.root, ctx.doc, `${read(ctx.root, ctx.doc)}\n## Mutantes equivalentes\n- \`${entry}\` — equivalente: fixture de teste\n`);

// One line of a file rewritten (a real source change), keeping the risk tail.
export function rewriteLine(ctx, rel, lineNo, tail = ctx.tail ?? '') {
  const lines = read(ctx.root, rel).split('\n');
  lines[lineNo - 1] = `export const w${lineNo} = ${lineNo} * 2;${tail}`;
  write(ctx.root, rel, lines.join('\n'));
}

// The round run: `gate-mutate.mjs` with no `--pending`.
export const roundRun = (ctx, spec, { args = [], env = {} } = {}) => gateMutate(ctx.root, args, { spec, env });
export const killedAll = (ctx) => ({ server: { default: 'Killed' }, ...(ctx.socketRel ? { socket: { default: 'Killed' } } : {}) });

export const roundMutateOf = (root) => state(root)?.gate?.roundMutate;
export const pkgOfCall = (c) => c.cwd.split('/').pop();
export const callsOf = (root) => strykerCalls(root).map((c) => ({ pkg: pkgOfCall(c), mutate: mutateArg(c) }));

// ------------------------------------------------------------ cell readers

const get = (obj, path) => path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);

// An "esperado: saída" style cell against the JSON a run printed and its exit.
export function expectOut(ctx, cell, res) {
  const text = String(cell);
  const out = res.json;
  assert.ok(out, `the run prints JSON: ${res.stderr}${res.stdout}`);
  let n = 0;
  for (const m of text.matchAll(/`((?:incremental|fullRun)[\w.]*)` = `([^`]*)`/g)) {
    assert.deepEqual(get(out, m[1]), JSON.parse(m[2]), `${m[1]}: ${JSON.stringify(get(out, m[1]))} (incremental ${JSON.stringify(out.incremental)} fullRun ${JSON.stringify(out.fullRun)})`);
    n++;
  }
  for (const m of text.matchAll(/`incremental\.remutated` `(\d+)`/g)) {
    assert.equal(out.incremental?.remutated, Number(m[1]), `incremental.remutated: ${JSON.stringify(out.incremental)} fullRun ${JSON.stringify(out.fullRun)}`);
    n++;
  }
  for (const m of text.matchAll(/`justified` = `([^`]+)`/g)) {
    assert.ok(pathLines(out.justified).includes(m[1]), `justified holds ${m[1]}: ${JSON.stringify(pathLines(out.justified))}`);
    n++;
  }
  if (/nem `incremental` nem `fullRun`/.test(text)) {
    assert.ok(!('incremental' in out) && !('fullRun' in out), `neither incremental nor fullRun: ${Object.keys(out).join(',')}`);
    n++;
  }
  const bare = text.replace(/`(?:incremental|fullRun)[\w.]*` = `[^`]*`/g, '').replace(/nem `incremental` nem `fullRun`/g, '');
  const noReset = /sem reset `([\w-]+)`/.exec(bare);
  if (/`incremental`/.test(bare)) {
    assert.ok(out.incremental, `incremental: ${JSON.stringify(out.fullRun)}`);
    n++;
  }
  if (/sem reset$/.test(bare.trim())) {
    assert.ok(out.incremental, `incremental: ${JSON.stringify(out.fullRun)}`);
    assert.deepEqual(Object.keys(out.incremental.reset ?? {}), [], `no package was reset: ${JSON.stringify(out.incremental.reset)}`);
    n++;
  }
  if (noReset) {
    assert.ok(out.incremental, `incremental: ${JSON.stringify(out.fullRun)}`);
    for (const reason of Object.values(out.incremental.reset ?? {})) assert.notEqual(reason, noReset[1], `no ${noReset[1]} reset: ${JSON.stringify(out.incremental.reset)}`);
    n++;
  }
  if (/sobreviventes reclassificados/.test(text)) {
    assert.deepEqual(pathLines(out.unjustified), ctx.firstUnjustified, 'the survivors of the record are reclassified');
    n++;
  }
  const exit = /exit (\d+)/.exec(text);
  if (exit) {
    assert.equal(res.status, Number(exit[1]), `exit: ${res.stderr}`);
    n++;
  }
  assert.ok(n > 0, `output cell understood: ${cell}`);
}

// An "esperado: Stryker" cell against the fake's calls.
export function expectCalls(ctx, cell) {
  const text = String(cell).trim();
  const calls = callsOf(ctx.root);
  const whole = (pkg) => ctx.windows[pkg];
  const only = (pkg, mutate) => {
    assert.deepEqual(
      calls.map((c) => c.pkg),
      [pkg],
      `Stryker ran only in ${pkg}: ${JSON.stringify(calls)}`
    );
    assert.deepEqual(linesOf(calls[0].mutate.split(',')), linesOf(mutate.split(',')), `the --mutate of ${pkg}`);
  };
  let m;
  if (/^nenhuma chamada$/.test(text)) {
    assert.deepEqual(calls, [], 'Stryker is not called');
  } else if ((m = /^janela inteira de `(\w+)`$/.exec(text))) {
    only(m[1], whole(m[1]));
  } else if ((m = /^só `(\w+)`$/.exec(text))) {
    only(m[1], whole(m[1]));
  } else if (/^janela inteira$/.test(text)) {
    only('server', whole('server'));
  } else if (/^só o alvo$/.test(text)) {
    only('server', ctx.targetMutate);
  } else if (/^só os mutantes da linha (\d+) e os sobreviventes$/.test(text)) {
    only('server', `${ctx.rel}:${/linha (\d+)/.exec(text)[1]}-${/linha (\d+)/.exec(text)[1]}`);
  } else if ((m = /^`(\w+)`, só o sobrevivente$/.exec(text)) || (m = /^`(\w+)`, conforme teste modificado$/.exec(text))) {
    only(m[1], ctx.survivorMutate);
  } else {
    assert.fail(`"esperado: Stryker" cell understood: ${cell}`);
  }
}
