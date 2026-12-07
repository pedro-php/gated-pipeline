// night-run — `wf.mjs defer` and the `deferred` lock of `wf.mjs stage tests` (AC-1..AC-4, AC-11.f second half).
// Child processes against a temporary git repo that is its own pipeline root.
// Run: node --test .claude/hooks/wf-defer.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, statSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeRepo, write, wf, featureDoc, approveSpec } from './test-kit.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
const HERE = dirname(fileURLToPath(import.meta.url));
const NOW = '2026-10-28T18:00:00.000Z'; // 2026-10-28 15:00 at UTC-03:00
const STATE = join('.claude', 'state', 'current.json');

const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});
const tmp = (p) => {
  const d = mkdtempSync(join(tmpdir(), `defer-${p}-`));
  temps.push(d);
  return d;
};
const clean = (s) => s.replaceAll('`', '').trim();
const spans = (s) => [...s.matchAll(/`([^`]+)`/g)].map((m) => m[1]);
const local = (d, t) => new Date(`${d}T${t}:00-03:00`).toISOString();

function env(extra = {}) {
  return { TZ: 'Etc/GMT+3', NIGHT_RUN_NOW: NOW, NIGHT_QUEUE_DIR: join(tmp('q'), 'night'), ...extra };
}
const qfile = (e) => join(e.NIGHT_QUEUE_DIR, 'queue.json');
function writeQ(e, entries) {
  mkdirSync(e.NIGHT_QUEUE_DIR, { recursive: true });
  writeFileSync(qfile(e), JSON.stringify({ entries }));
}
const readQ = (e) => JSON.parse(readFileSync(qfile(e), 'utf8')).entries;
const rawQ = (e) => (existsSync(qfile(e)) ? readFileSync(qfile(e), 'utf8') : null);
const entry = (slug, status, root, at = local('2026-10-29', '02:30')) => ({ slug, root, at, status, nudges: 0 });

const state = (root) => JSON.parse(readFileSync(join(root, STATE), 'utf8'));
const patchState = (root, over) => writeFileSync(join(root, STATE), JSON.stringify({ ...state(root), ...over }, null, 2) + '\n');
const badQ = (e, text) => {
  mkdirSync(e.NIGHT_QUEUE_DIR, { recursive: true });
  writeFileSync(qfile(e), text);
};

// An item `slug` in specs; `approved` records the spec approval like the user does.
function item(slug = 'alpha', type = 'feature', { approved = true } = {}) {
  const root = makeRepo();
  temps.push(root);
  const s = wf(root, ['start', slug, type]);
  assert.equal(s.status, 0, `fixture: start ${slug} ${type}: ${s.stderr}`);
  write(root, s.json.artifacts.doc, featureDoc());
  if (approved) assert.ok(approveSpec(root).approved, 'fixture: spec approved');
  return { root, doc: s.json.artifacts.doc };
}
const said = (r) => r.stdout + r.stderr;
const rootsOf = (root) => [root, realpathSync(root)];

// ---------------------------------------------------------------------- AC-1

const atKey = (row) => Object.keys(row).find((k) => k.includes('--at'));
for (const row of specRows('night-run', 'AC-1')) {
  test(`night-run AC-1.${row.ex}: --at ${clean(row[atKey(row)])} at ${clean(row.now)}`, () => {
    const e = env({ NIGHT_RUN_NOW: local(...clean(row.now).split(' ')) });
    const { root } = item();
    const atCell = row[atKey(row)];
    const args = ['defer'];
    if (!/^\(no/.test(atCell)) args.push('--at', clean(atCell));
    const r = wf(root, args, e);
    const exp = row['expected'];
    if (/^refusal/.test(exp)) {
      assert.equal(r.status, 1, said(r));
      const want = spans(exp)[0].replaceAll('\\|', '|');
      assert.ok(said(r).includes(want), `${want} in ${said(r)}`);
      assert.equal(rawQ(e), null, 'queue untouched');
      assert.equal(state(root).deferred, undefined, 'state untouched');
      return;
    }
    assert.equal(r.status, 0, said(r));
    const [d, t] = spans(exp)[0].split(' ');
    const at = local(d, t);
    assert.equal(r.json.at, at);
    assert.equal(readQ(e)[0].at, at);
    assert.deepEqual(state(root).deferred, { at });
  });
}

// ---------------------------------------------------------------------- AC-2

for (const row of specRows('night-run', 'AC-2')) {
  test(`night-run AC-2.${row.ex}: ${row.kind} in ${row.stage}, approval ${row.approval}`, () => {
    const e = env();
    const kind = row.kind;
    let root;
    if (/no active item/.test(kind)) {
      root = makeRepo();
      temps.push(root);
    } else if (/hotfix/.test(kind)) {
      root = makeRepo();
      temps.push(root);
      const s = wf(root, ['start', 'alpha', 'hotfix', 'small']);
      assert.equal(s.status, 0, s.stderr);
      patchState(root, { stage: 'implementation' });
    } else {
      const ok = /recorded and valid/.test(row.approval) || /another fingerprint/.test(row.approval);
      const made = item('alpha', /^fix/.test(kind) ? 'fix' : 'feature', { approved: ok });
      root = made.root;
      if (/another fingerprint/.test(row.approval)) {
        write(root, made.doc, featureDoc({ acs: ['- [ ] **AC-1** — does Y · **No table:** other · **Failure:** Y does not happen'] }));
      }
      if (/old flow/.test(kind)) {
        const st = state(root);
        delete st.flow;
        writeFileSync(join(root, STATE), JSON.stringify(st, null, 2));
      }
      if (row.stage !== 'specs') patchState(root, { stage: row.stage });
    }
    const r = wf(root, ['defer', '--at', '02:30'], e);
    if (/^accepted/.test(row['expected'])) {
      assert.equal(r.status, 0, said(r));
      assert.deepEqual(readQ(e).map((x) => x.slug), ['alpha']);
      assert.equal(readQ(e)[0].status, 'queued');
      return;
    }
    assert.equal(r.status, 1, said(r));
    assert.ok(said(r).includes(spans(row['expected'])[0]), said(r));
    assert.equal(rawQ(e), null);
  });
}

// ---------------------------------------------------------------------- AC-3

const parseQ = (cell, rootOf) =>
  [...clean(cell).matchAll(/(\w+) (queued|running|failed|done)(?: (\d{4}-\d{2}-\d{2}) (\d{2}:\d{2})| (\d{2}:\d{2}))?/g)].map((m) =>
    entry(m[1], m[2], rootOf(m[1]), m[3] ? local(m[3], m[4]) : m[5] ? local('2026-10-29', m[5]) : undefined),
  );

for (const row of specRows('night-run', 'AC-3')) {
  test(`night-run AC-3.${row.ex}: ${clean(row['queue before'])} → ${clean(row.command)}`, () => {
    const e = env();
    const { root } = item();
    const rootOf = (slug) => (slug === 'alpha' ? realpathSync(root) : join(tmp('other'), slug));
    const before = clean(row['queue before']);
    if (/^empty|^no file/.test(before)) {
      /* no file */
    } else if (/not JSON/.test(before)) badQ(e, '{not json');
    else if (/^file \[\]/.test(before)) badQ(e, '[]');
    else writeQ(e, parseQ(row['queue before'], rootOf));
    const raw = rawQ(e);
    const at = /--at (\S+)/.exec(clean(row.command))[1];
    const r = wf(root, ['defer', '--at', at], e);
    const after = row['expected: queue after'];
    const resp = row['expected: response'];
    if (/^refusal/.test(resp)) {
      assert.equal(r.status, 1, said(r));
      const want = spans(resp)[0].replace('<path>', qfile(e));
      assert.ok(said(r).includes(want), `${want} in ${said(r)}`);
      assert.equal(rawQ(e), raw, 'queue unchanged');
      assert.equal(state(root).deferred, undefined);
      return;
    }
    assert.equal(r.status, 0, said(r));
    assert.equal(r.json.position, Number(/position: (\d+)/.exec(resp)[1]));
    assert.ok('deferred' in r.json);
    const got = readQ(e);
    const slugs = clean(after).replace(/\(.*\)/, '').match(/\b(alpha|beta|gamma)\b/g);
    assert.deepEqual(got.map((x) => x.slug), slugs);
    const mine = got.find((x) => x.slug === 'alpha');
    assert.equal(mine.status, 'queued');
    assert.equal(mine.nudges, 0);
    assert.equal(mine.at, r.json.at);
    assert.ok(rootsOf(root).includes(mine.root), `root ${mine.root}`);
    assert.deepEqual(state(root).deferred, { at: mine.at });
    const withDate = /alpha queued (\d{4}-\d{2}-\d{2}) (\d{2}:\d{2})/.exec(after);
    if (withDate) assert.equal(mine.at, local(withDate[1], withDate[2]));
    if (row.ex === 'h') {
      assert.equal(statSync(e.NIGHT_QUEUE_DIR).mode & 0o777, 0o700);
      assert.equal(statSync(qfile(e)).mode & 0o777, 0o600);
    }
  });
}

// ---------------------------------------------------------------------- AC-4

for (const row of specRows('night-run', 'AC-4')) {
  const dk = Object.keys(row).find((k) => k.includes('deferred'));
  test(`night-run AC-4.${row.ex}: deferred ${row[dk]}, queue ${clean(row['queue entry'])}, ${clean(row.command)}`, () => {
    const e = env();
    const { root } = item();
    const at = local('2026-10-29', '02:30');
    const queued = row['queue entry'];
    const hasDeferred = row[dk] === 'yes';
    if (hasDeferred) patchState(root, { deferred: { at } });
    if (/^`?queued/.test(queued)) writeQ(e, [entry('alpha', 'queued', realpathSync(root), at)]);
    else if (/^`?running/.test(queued)) writeQ(e, [entry('alpha', 'running', realpathSync(root), at)]);
    else if (/not JSON/.test(queued)) badQ(e, '{not json');
    else if (/taken out by/.test(queued)) writeQ(e, []);
    const cmd = clean(row.command);
    const exp = row['expected'];
    const refusal = /^refusal/.test(exp) ? spans(exp)[0].replace('<path>', qfile(e)) : null;
    const stage = () => wf(root, ['get']).json.stage;
    if (/^defer --cancel and then/.test(cmd)) {
      const c = wf(root, ['defer', '--cancel'], e);
      assert.equal(c.status, 0, said(c));
      assert.deepEqual(readQ(e), []);
      assert.equal(state(root).deferred, undefined);
      const t = wf(root, ['stage', 'tests'], e);
      assert.equal(t.status, 0, said(t));
      assert.equal(stage(), 'tests');
      return;
    }
    const args = cmd === 'defer --cancel' ? ['defer', '--cancel'] : ['stage', 'tests'];
    const r = wf(root, args, e);
    if (refusal) {
      assert.equal(r.status, 1, said(r));
      assert.ok(said(r).includes(refusal), `${refusal} in ${said(r)}`);
      if (args[0] === 'stage') assert.equal(stage(), 'specs');
      else assert.equal(state(root).deferred !== undefined, hasDeferred);
      return;
    }
    assert.equal(r.status, 0, said(r));
    if (args[0] === 'stage') assert.equal(stage(), 'tests');
    else assert.equal(state(root).deferred, undefined);
  });
}

// ------------------------------------------------- AC-11.f, second half

test('night-run AC-11.f: after `queue cancel alpha` empties the queue, stage tests in alpha advances although the state still has deferred', () => {
  const e = env({ HOME: tmp('home') });
  const { root } = item();
  const at = local('2026-10-29', '02:30');
  patchState(root, { deferred: { at } });
  writeQ(e, [entry('alpha', 'queued', realpathSync(root), at)]);
  const blocked = wf(root, ['stage', 'tests'], e);
  assert.equal(blocked.status, 1, `control: a queued entry blocks: ${said(blocked)}`);
  const c = spawnSync('node', [join(HERE, 'night-run.mjs'), 'queue', 'cancel', 'alpha'], {
    cwd: root,
    env: { PATH: process.env.PATH, ...e },
    encoding: 'utf8',
  });
  assert.equal(c.status, 0, c.stderr);
  assert.deepEqual(readQ(e), []);
  assert.ok(state(root).deferred, 'the state still has deferred');
  const t = wf(root, ['stage', 'tests'], e);
  assert.equal(t.status, 0, said(t));
  assert.equal(wf(root, ['get']).json.stage, 'tests');
});
