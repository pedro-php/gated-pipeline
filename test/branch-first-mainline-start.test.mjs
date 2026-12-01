// Fix branch-first-mainline — `wf.mjs start` refuses on the mainline
// (`development`/`main`) or a detached HEAD unless the tree holds a valid
// mainline waiver (same slug, same branch, same non-empty session); an
// accepted start records `startBranch` and, on the mainline, `mainlineWaived`.
//   AC-1  runner over the approved rows (spec-rows/branch-first-mainline.json)
//   R-1   an accepted start consumes the waiver; a refused start never touches it
//   R-3   the waiver has no expiry and is bound to the session that recorded it
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/branch-first-mainline-start.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { makeRepo, wf, git, write, read } from './test-kit.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');

const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

const STATE = '.claude/state/current.json';
// The spec's definition: `mainlineWaiverPath(root)` = <root>/.claude/state/mainline-waiver.json.
const WAIVER = '.claude/state/mainline-waiver.json';
// The item the rows talk about ("meu-item" in every waiver cell).
const MY_SLUG = 'meu-item';
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;

const spans = (cell) => [...String(cell).matchAll(/`([^`]*)`/g)].map((m) => m[1]);

// A repo whose current branch is the row's: `development`, `main`,
// `worktree-x`, or `(HEAD destacado)` (detached at the base commit).
function repoOn(cell) {
  const detached = cell === '(HEAD destacado)';
  const root = makeRepo({ 'a.txt': 'a\n' }, { branch: detached || cell === 'development' ? null : cell });
  temps.push(root);
  if (detached) git(root, ['checkout', '-q', '--detach']);
  return root;
}

// wf with the session id the row gives; '' means no id at all.
const wfAs = (root, args, session) => wf(root, args, { CLAUDE_CODE_SESSION_ID: session, CLAUDE_SESSION_ID: '' });

// "s1" → "s1"; "(sem id)" → ''.
const sessionOf = (cell) => (cell === '(sem id)' ? '' : cell);

// "fix" → ['fix']; "hotfix small" → ['hotfix', 'small'].
const typeArgs = (cell) => String(cell).split(/\s+/);

function writeWaiver(root, w) {
  const body = { slug: w.slug, branch: w.branch, ...(w.session === undefined ? {} : { session: w.session }), at: w.at ?? new Date().toISOString() };
  write(root, WAIVER, JSON.stringify(body, null, 2) + '\n');
  return read(root, WAIVER);
}

// "{ meu-item, development, s1 }" → { slug, branch, session }; "sem campo
// session" drops the field; "com slug pedido `X`" is the slug the start asks for.
function waiverOf(cell) {
  if (cell === 'nenhum') return { waiver: null, requested: MY_SLUG };
  const m = String(cell).match(/^\{ ([^,]+), ([^,]+), ([^}]+?) \}/);
  assert.ok(m, `AC-1: unreadable waiver cell: ${cell}`);
  const session = m[3] === 'sem campo session' ? undefined : m[3];
  const asked = String(cell).match(/slug pedido `([^`]+)`/);
  return { waiver: { slug: m[1], branch: m[2], session }, requested: asked ? asked[1] : MY_SLUG };
}

const stateOf = (root) => {
  const raw = read(root, STATE);
  return raw === null ? null : JSON.parse(raw);
};

// Untracked files under docs/ — what a start leaves behind (the item doc).
const docsCreated = (root) =>
  git(root, ['status', '--porcelain', '--untracked-files=all'])
    .split('\n')
    .filter((l) => /\sdocs\//.test(l));

function assertWaived(state, branch) {
  assert.ok(state?.mainlineWaived, `mainlineWaived recorded: ${JSON.stringify(state)}`);
  assert.deepEqual(Object.keys(state.mainlineWaived).sort(), ['at', 'branch'], 'mainlineWaived = { branch, at } (no slug, no session)');
  assert.equal(state.mainlineWaived.branch, branch);
  assert.match(String(state.mainlineWaived.at), ISO);
}

// One assertion per `;`-separated piece of "esperado: estado"; an unknown
// piece is a failure, never a silent pass.
function assertState(root, cell, { before, branch }) {
  const state = stateOf(root);
  for (const piece of String(cell).split(/;\s*/)) {
    if (/^nenhum item/.test(piece)) {
      assert.equal(state, null, 'no item was created');
      if (/nenhum doc criado/.test(piece)) assert.deepEqual(docsCreated(root), [], 'no item doc was created');
    } else if (/^`startBranch` = /.test(piece)) {
      assert.equal(state?.startBranch, piece.replace(/^`startBranch` = /, '').trim());
    } else if (/^sem `mainlineWaived`/.test(piece)) {
      assert.ok(state, 'the item was created');
      assert.equal(state.mainlineWaived, undefined, 'no mainlineWaived off the mainline');
    } else if (/^`mainlineWaived` = \{ branch: /.test(piece)) {
      const b = piece.match(/branch: ([\w-]+)/)[1];
      assert.equal(b, branch, 'fixture: the row waives the branch it runs on');
      assertWaived(state, b);
    } else if (/^aviso apagado/.test(piece)) {
      assert.equal(existsSync(join(root, WAIVER)), false, 'the waiver was consumed');
    } else if (/^aviso continua lá/.test(piece)) {
      assert.equal(read(root, WAIVER), before, 'the waiver is untouched, byte for byte');
    } else {
      assert.fail(`AC-1: unknown "esperado: estado" piece: ${piece}`);
    }
  }
}

// ---------------------------------------------------------------------- AC-1

for (const row of specRows('branch-first-mainline', 'AC-1')) {
  test(`AC-1.${row.ex}: start ${row.tipo} on ${row['branch atual']} with waiver ${row['aviso de dispensa']}, session ${row['sessão atual']} → ${row.esperado}`, () => {
    const branch = row['branch atual'];
    const root = repoOn(branch);
    const { waiver, requested } = waiverOf(row['aviso de dispensa']);
    const before = waiver ? writeWaiver(root, waiver) : null;
    const session = sessionOf(row['sessão atual']);

    const r = wfAs(root, ['start', requested, ...typeArgs(row.tipo)], session);
    const out = `${r.stderr}${r.stdout}`;
    const esperado = String(row.esperado);

    if (/^recusa/.test(esperado)) {
      assert.notEqual(r.status, 0, `start must refuse: ${out}`);
      const [must, mustNot = ''] = esperado.split('não contém');
      for (const s of spans(must)) assert.ok(out.includes(s), `the refusal names \`${s}\`: ${out}`);
      for (const s of spans(mustNot)) assert.ok(!out.includes(s), `the refusal does not name \`${s}\`: ${out}`);
      if (/por slug/.test(esperado)) {
        assert.match(r.stderr, /slug/, 'refused for the slug');
        // Control: the same waiver, asked with its own slug, is accepted — so
        // the refusal above came from the slug, and the waiver is alive.
        const ok = wfAs(root, ['start', waiver.slug, ...typeArgs(row.tipo)], session);
        assert.equal(ok.status, 0, `control start ${waiver.slug}: ${ok.stderr}`);
        assertWaived(stateOf(root), branch);
        return assertState(root, 'aviso apagado', { before, branch });
      }
    } else if (esperado === 'inicia') {
      assert.equal(r.status, 0, `start must accept: ${out}`);
      // AC-1: an accepted start records the branch it started on.
      assert.equal(stateOf(root)?.startBranch, branch, 'startBranch = the branch the start ran on');
    } else {
      assert.fail(`AC-1: unknown "esperado": ${esperado}`);
    }
    assertState(root, row['esperado: estado'], { before, branch });
  });
}

// ---------------------------------------------------------------------- R-1

// A tiny deterministic generator (mulberry32): the property runs the same
// cases every time, and a failure names its seed.
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const pick = (r, xs) => xs[Math.floor(r() * xs.length)];
const word = (r) => Array.from({ length: 3 + Math.floor(r() * 6) }, () => pick(r, 'abcdefghijklmnopqrstuvwxyz0123456789'.split(''))).join('');
const kebab = (r) => `${word(r).replace(/^\d+/, 'a')}-${word(r)}`;

function spawnStart(root, slug, session) {
  return new Promise((resolve) => {
    const p = spawn('node', [join(root, '.claude', 'hooks', 'wf.mjs'), 'start', slug, 'fix'], {
      cwd: root,
      env: { ...process.env, CLAUDE_CODE_SESSION_ID: session, CLAUDE_SESSION_ID: '', CLAUDE_CODE_CHILD_SESSION: '' },
    });
    let err = '';
    p.stderr.on('data', (d) => (err += d));
    p.on('close', (status) => resolve({ status, stderr: err }));
  });
}

test('R-1: of several concurrent starts on one valid waiver exactly one is accepted, and it consumes the waiver', async () => {
  for (const seed of [11, 12, 13]) {
    const r = rng(seed);
    const slug = kebab(r);
    const session = `sess-${word(r)}`;
    const branch = pick(r, ['development', 'main']);
    const root = repoOn(branch);
    writeWaiver(root, { slug, branch, session });
    const runs = await Promise.all(Array.from({ length: 4 }, () => spawnStart(root, slug, session)));
    const accepted = runs.filter((x) => x.status === 0);
    assert.equal(accepted.length, 1, `seed ${seed}: one start wins: ${JSON.stringify(runs)}`);
    assert.equal(existsSync(join(root, WAIVER)), false, `seed ${seed}: the waiver was consumed`);
    assertWaived(stateOf(root), branch);
  }
});

test('R-1: a consumed waiver is never accepted again — the next start of the same slug on the mainline refuses', () => {
  for (const seed of [21, 22]) {
    const r = rng(seed);
    const slug = kebab(r);
    const session = `sess-${word(r)}`;
    const branch = pick(r, ['development', 'main']);
    const root = repoOn(branch);
    writeWaiver(root, { slug, branch, session });
    const first = wfAs(root, ['start', slug, 'fix'], session);
    assert.equal(first.status, 0, `seed ${seed}: first start: ${first.stderr}`);
    assertWaived(stateOf(root), branch);
    const gone = wfAs(root, ['abandon'], session);
    assert.equal(gone.status, 0, `seed ${seed}: abandon: ${gone.stderr}`);
    const again = wfAs(root, ['start', slug, 'fix'], session);
    assert.notEqual(again.status, 0, `seed ${seed}: the second start finds no waiver: ${again.stdout}`);
    assert.ok(again.stderr.includes('EnterWorktree'), `seed ${seed}: it refuses as on a bare mainline: ${again.stderr}`);
  }
});

// Every way a start with a waiver present can be refused. Each case returns
// the args/session/setup for a refusal; the waiver itself is valid for MY slug.
const REFUSALS = {
  'another slug': (r, w) => ({ slug: kebab(r), session: w.session }),
  'another session': (r, w) => ({ slug: w.slug, session: `${w.session}-${word(r)}` }),
  'no session': (r, w) => ({ slug: w.slug, session: '' }),
  'slug not kebab-case': (r, w) => ({ slug: `${w.slug.toUpperCase()}_X`, session: w.session }),
  'unknown type': (r, w) => ({ slug: w.slug, session: w.session, type: ['bogus'] }),
  'hotfix without kind': (r, w) => ({ slug: w.slug, session: w.session, type: ['hotfix'] }),
  'an item is active in the tree': (r, w) => ({
    slug: w.slug,
    session: w.session,
    setup: (root) =>
      write(root, STATE, JSON.stringify({ item: 'outro', slug: 'outro', type: 'fix', flow: 2, stage: 'tests', session: w.session, touched: new Date().toISOString() }) + '\n'),
  }),
  'the waiver names the other mainline': (r, w) => ({ slug: w.slug, session: w.session, waiverBranch: w.branch === 'development' ? 'main' : 'development' }),
};

test('R-1: a start refused for any reason leaves the waiver untouched, byte for byte', () => {
  let seed = 31;
  for (const [why, make] of Object.entries(REFUSALS)) {
    const r = rng(seed++);
    const branch = pick(r, ['development', 'main']);
    const w = { slug: kebab(r), branch, session: `sess-${word(r)}` };
    const c = make(r, w);
    const root = repoOn(branch);
    const before = writeWaiver(root, { ...w, branch: c.waiverBranch ?? branch });
    c.setup?.(root);
    const res = wfAs(root, ['start', c.slug, ...(c.type ?? ['fix'])], c.session);
    assert.notEqual(res.status, 0, `${why}: the start must refuse: ${res.stdout}`);
    assert.equal(read(root, WAIVER), before, `${why}: the waiver is untouched`);
    // Control: the refused start left the waiver usable — the start it was
    // made for (its own slug, branch and session, nothing active) is accepted.
    if (c.setup) rmSync(join(root, STATE), { force: true });
    if (!c.waiverBranch) {
      const ok = wfAs(root, ['start', w.slug, 'fix'], w.session);
      assert.equal(ok.status, 0, `${why}: control start: ${ok.stderr}`);
      assertWaived(stateOf(root), branch);
    }
  }
});

// ---------------------------------------------------------------------- R-3

test('R-3: a waiver never expires — one recorded long ago is accepted by its own session', () => {
  for (const seed of [41, 42, 43]) {
    const r = rng(seed);
    const branch = pick(r, ['development', 'main']);
    const w = { slug: kebab(r), branch, session: `sess-${word(r)}` };
    const root = repoOn(branch);
    const years = 1 + Math.floor(r() * 20);
    writeWaiver(root, { ...w, at: new Date(Date.now() - years * 365 * 24 * 3600e3).toISOString() });
    const res = wfAs(root, ['start', w.slug, 'fix'], w.session);
    assert.equal(res.status, 0, `seed ${seed}: a ${years}-year-old waiver still counts: ${res.stderr}`);
    assertWaived(stateOf(root), branch);
  }
});

test('R-3: a waiver counts only for the session that recorded it (non-empty and equal)', () => {
  for (const seed of [51, 52, 53, 54]) {
    const r = rng(seed);
    const branch = pick(r, ['development', 'main']);
    const mine = `sess-${word(r)}`;
    const other = pick(r, [`sess-${word(r)}`, `${mine}x`, mine.slice(0, -1), mine.toUpperCase(), ` ${mine}`]);
    assert.notEqual(other, mine, 'fixture: another session');
    const root = repoOn(branch);
    const before = writeWaiver(root, { slug: MY_SLUG, branch, session: mine });
    const res = wfAs(root, ['start', MY_SLUG, 'fix'], other);
    assert.notEqual(res.status, 0, `seed ${seed}: session ${JSON.stringify(other)} must not use the waiver of ${mine}`);
    assert.equal(read(root, WAIVER), before);
    const own = wfAs(root, ['start', MY_SLUG, 'fix'], mine);
    assert.equal(own.status, 0, `seed ${seed}: its own session uses it: ${own.stderr}`);
    assertWaived(stateOf(root), branch);
  }
  // An empty session on the waiver matches no one, not even an empty session.
  for (const empty of ['', undefined]) {
    const root = repoOn('development');
    const before = writeWaiver(root, { slug: MY_SLUG, branch: 'development', session: empty });
    const res = wfAs(root, ['start', MY_SLUG, 'fix'], '');
    assert.notEqual(res.status, 0, `session ${JSON.stringify(empty)} matches nothing`);
    assert.equal(read(root, WAIVER), before);
  }
});
