// night-run — preflight defects: launch vs cancel race (AC-4.e, AC-11.e, R-2), the page of a
// /fix item (AC-12) and the start-time-aware dispatch.lock (AC-5.m/n).
// Run: node --test .claude/hooks/night-run-preflight.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, chmodSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeRepo, git } from './test-kit.mjs';
import { pidStartOf } from './heavy-slot.mjs';

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), 'night-run.mjs');
const tmp = (p) => realpathSync(mkdtempSync(join(tmpdir(), `nrp-${p}-`)));
const NOW = new Date('2026-10-29T02:30:00-03:00');

const SLOW_CLAUDE = `#!/usr/bin/env node
const argv = process.argv.slice(2);
if (argv[0] === 'agents') { console.log('[]'); process.exit(0); }
if (argv[0] === '--bg') {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2500);
  console.log('Started background session abcd0001 (acme)');
}
process.exit(0);
`;

const main = realpathSync(makeRepo());
let n = 0;
function worktree(slug, withState = true) {
  const dir = join(tmp('wt'), slug);
  git(main, ['worktree', 'add', '-q', '-b', `nrp-${++n}`, dir]);
  const root = realpathSync(dir);
  if (withState) {
    mkdirSync(join(root, '.claude', 'state'), { recursive: true });
    writeFileSync(
      join(root, '.claude', 'state', 'current.json'),
      JSON.stringify({
        item: slug,
        slug,
        type: 'fix',
        stage: 'specs',
        flow: 2,
        session: 's-1',
        testScope: null,
        created: '2026-10-28',
        artifacts: { doc: `docs/fixes/2026-10-28-${slug}.md`, tests: [] },
        startBranch: 'feature/x',
        touched: new Date().toISOString(),
      }),
    );
  }
  return root;
}
function scenario(claudeSrc) {
  const fake = tmp('fake');
  writeFileSync(join(fake, 'claude'), claudeSrc ?? SLOW_CLAUDE);
  chmodSync(join(fake, 'claude'), 0o755);
  const qdir = join(tmp('q'), 'night');
  mkdirSync(qdir, { recursive: true });
  const env = {
    PATH: process.env.PATH,
    HOME: tmp('home'),
    TZ: 'America/Argentina/Buenos_Aires',
    NIGHT_RUN_NOW: NOW.toISOString(),
    NIGHT_QUEUE_DIR: qdir,
    NIGHT_RUN_CLAUDE: join(fake, 'claude'),
    HEAVY_SLOT_DIR: tmp('heavy'),
  };
  return { qdir, env };
}
const writeQ = (sc, entries) => writeFileSync(join(sc.qdir, 'queue.json'), JSON.stringify({ entries }));
const readQ = (sc) => JSON.parse(readFileSync(join(sc.qdir, 'queue.json'), 'utf8')).entries;
const run = (sc, args) => spawnSync('node', [SCRIPT, ...args], { cwd: main, env: sc.env, encoding: 'utf8' });

test('night-run AC-11: a cancel that arrives while the launch is in flight is refused', async () => {
  const sc = scenario();
  const root = worktree('alpha');
  writeQ(sc, [{ slug: 'alpha', root, at: new Date(NOW.getTime() - 3600e3).toISOString(), status: 'queued', nudges: 0 }]);
  const child = spawn('node', [SCRIPT, 'dispatch'], { cwd: main, env: sc.env, stdio: 'ignore' });
  const closed = new Promise((res) => child.on('close', res));
  await new Promise((r) => setTimeout(r, 1000));
  const cancel = run(sc, ['queue', 'cancel', 'alpha']);
  assert.notEqual(cancel.status, 0);
  assert.match(cancel.stderr, /already started/);
  await closed;
  const [e] = readQ(sc);
  assert.equal(e.status, 'running');
  assert.equal(e.bgId, 'abcd0001');
  assert.ok(e.launchedAt);
});

test('night-run AC-5: a failed launch leaves a failed row without launch fields', () => {
  const sc = scenario('#!/usr/bin/env node\nconst a = process.argv[2];\nif (a === "agents") { console.log("[]"); process.exit(0); }\nprocess.exit(a === "--bg" ? 3 : 0);\n');
  // argv[2] is the first argument ("--bg" or "agents")
  const root = worktree('beta');
  writeQ(sc, [{ slug: 'beta', root, at: new Date(NOW.getTime() - 3600e3).toISOString(), status: 'queued', nudges: 0 }]);
  run(sc, ['dispatch']);
  const [e] = readQ(sc);
  assert.equal(e.status, 'failed');
  assert.equal(e.reason, 'launch failed');
  assert.equal(e.launchedAt, undefined);
  assert.equal(e.bgId, undefined);
});

const PAGE = 'https://claude.ai/artifact/abc123';
const docText = (slug) => `# ${slug}\n\n## Published summary\n\n[Summary](${PAGE})\n`;

test('night-run AC-12: status gives the page of a /fix item with an active state', () => {
  const sc = scenario();
  const root = worktree('gamma');
  mkdirSync(join(root, 'docs', 'fixes'), { recursive: true });
  writeFileSync(join(root, 'docs', 'fixes', '2026-10-28-gamma.md'), docText('gamma'));
  writeQ(sc, [{ slug: 'gamma', root, at: NOW.toISOString(), status: 'running', nudges: 0 }]);
  const out = JSON.parse(run(sc, ['status']).stdout);
  assert.equal(out.entries[0].page, PAGE);
});

test('night-run AC-12: status gives the page of an archived hotfix (no active state)', () => {
  const sc = scenario();
  const root = worktree('delta', false);
  mkdirSync(join(root, 'docs', 'hotfixes'), { recursive: true });
  writeFileSync(join(root, 'docs', 'hotfixes', '2026-10-28-delta.md'), docText('delta'));
  writeQ(sc, [{ slug: 'delta', root, at: NOW.toISOString(), status: 'done', nudges: 0 }]);
  const out = JSON.parse(run(sc, ['status']).stdout);
  assert.equal(out.entries[0].page, PAGE);
});

test('night-run AC-5: dispatch.lock with a live pid but another start time is reclaimed', () => {
  const sc = scenario();
  writeFileSync(join(sc.qdir, 'dispatch.lock'), `${process.pid}:1`);
  const r = run(sc, ['dispatch']);
  assert.doesNotMatch(r.stderr, /tick in progress/);
  assert.equal(r.status, 0);
  assert.equal(existsSync(join(sc.qdir, 'dispatch.lock')), false);
});

test('night-run AC-5: dispatch.lock with pid and its real start time stays busy', () => {
  const sc = scenario();
  writeFileSync(join(sc.qdir, 'dispatch.lock'), `${process.pid}:${pidStartOf(process.pid)}`);
  const r = run(sc, ['dispatch']);
  assert.match(r.stderr, /tick in progress/);
  assert.equal(existsSync(join(sc.qdir, 'dispatch.lock')), true);
});
