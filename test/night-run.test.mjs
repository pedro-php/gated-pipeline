// night-run — queue/status/config/install commands of `night-run.mjs` (AC-11..AC-14, R-1, R-3, R-4).
// Run: node --test .claude/hooks/night-run.test.mjs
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
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPT = join(HERE, 'night-run.mjs');
const REPO = resolve(HERE, '..', '..');
const NOW = '2026-10-28T18:00:00.000Z'; // 2026-10-28 15:00 at UTC-03:00

const tmp = (p) => mkdtempSync(join(tmpdir(), `night-${p}-`));
const clean = (s) => s.replaceAll('`', '').trim();

function env(extra = {}) {
  const home = tmp('home');
  return {
    PATH: process.env.PATH,
    HOME: home,
    TZ: 'Etc/GMT+3', // UTC-03:00 (the POSIX sign is inverted), no DST
    NIGHT_RUN_NOW: NOW,
    NIGHT_QUEUE_DIR: join(tmp('q'), 'night'),
    ...extra,
  };
}

function cli(args, e, cwd = REPO) {
  const r = spawnSync('node', [SCRIPT, ...args], { cwd, env: e, encoding: 'utf8' });
  return { code: r.status, out: r.stdout ?? '', err: r.stderr ?? '' };
}

const parse = (out) => {
  assert.ok(out.trim().startsWith('{'), `status printed no JSON: ${out}`);
  return JSON.parse(out);
};

function writeQ(e, entries) {
  mkdirSync(e.NIGHT_QUEUE_DIR, { recursive: true });
  writeFileSync(join(e.NIGHT_QUEUE_DIR, 'queue.json'), JSON.stringify({ entries }));
}
function readQ(e) {
  return JSON.parse(readFileSync(join(e.NIGHT_QUEUE_DIR, 'queue.json'), 'utf8')).entries;
}
const local = (d, t) => new Date(`${d}T${t}:00-03:00`).toISOString();
const entry = (slug, status, root, at = local('2026-10-29', '02:30')) => ({
  slug,
  root,
  at,
  status,
  nudges: 0,
});
const mkRoot = (name) => {
  const r = join(tmp('root'), name);
  mkdirSync(r, { recursive: true });
  return r;
};

// ---------------------------------------------------------------------- AC-11

for (const row of specRows('night-run', 'AC-11')) {
  test(`night-run AC-11.${row.ex}: ${clean(row.command)} on ${clean(row.queue)}`, () => {
    const e = env();
    const cmd = clean(row.command).replace(/\s*\(.*\)$/, '').split(/\s+/);
    const queue = clean(row.queue);
    const names = [...queue.matchAll(/(\w+) (q|running)/g)].map((m) => [m[1], m[2]]);
    const roots = {};
    const entries = names.map(([slug, st], i) => {
      const root = mkRoot(slug + i);
      roots[i] = root;
      return entry(slug, st === 'q' ? 'queued' : 'running', root);
    });
    writeQ(e, entries);
    let args = ['queue', ...cmd];
    if (row.ex === 'i') args = ['queue', 'cancel', roots[1]];
    const r = cli(args, e);
    const exp = clean(row['expected']);
    const refusal = exp.match(/^refusal (.+), exit 1$/);
    if (refusal) {
      assert.equal(r.code, 1);
      assert.ok((r.out + r.err).includes(refusal[1]), r.out + r.err);
      assert.deepEqual(readQ(e).map((x) => x.root), entries.map((x) => x.root));
      return;
    }
    assert.equal(r.code, 0, r.err);
    const got = readQ(e);
    if (row.ex === 'd') {
      assert.equal(got[0].at, local('2026-10-29', '04:00'));
      assert.equal(got[0].status, 'queued');
    } else if (row.ex === 'f') {
      assert.deepEqual(got, []);
    } else if (row.ex === 'i') {
      assert.deepEqual(got.map((x) => x.root), [roots[0]]);
    } else {
      const want = exp.replace(/[[\]]/g, '').split(',').map((s) => s.trim());
      assert.deepEqual(got.map((x) => x.slug), want);
    }
  });
}

// ---------------------------------------------------------------------- AC-12

for (const row of specRows('night-run', 'AC-12')) {
  test(`night-run AC-12.${row.ex}: status page for ${clean(row.entry)}`, () => {
    const e = env();
    const [slug, status] = clean(row.entry).split(/[\s,]+/);
    let root = mkRoot(slug);
    const docDir = join(root, 'docs', 'features');
    mkdirSync(docDir, { recursive: true });
    if (row.ex === 'a') {
      writeFileSync(
        join(docDir, `2026-10-28-${slug}.md`),
        '# x\n\n## Published summary\n\nhttps://claude.ai/artifact/X1\n',
      );
    } else if (row.ex === 'b') {
      writeFileSync(
        join(docDir, `2026-10-28-${slug}.md`),
        '# x\n\n## Published summary\n\n_(filled in by the docs stage)_\n',
      );
    } else {
      root = join(tmp('gone'), 'removed');
    }
    writeQ(e, [{ ...entry(slug, status, root), nudges: 2 }]);
    const r = cli(['status'], e);
    assert.equal(r.code, 0, r.err);
    const json = parse(r.out);
    assert.equal(json.parallel, 3);
    const rows = json.entries ?? Object.values(json).find(Array.isArray);
    assert.equal(rows.length, 1);
    const line = rows[0];
    assert.equal(line.slug, slug);
    assert.equal(line.status, status);
    assert.equal(line.nudges, 2);
    assert.equal(line.attach, `claude attach gated-${slug}`);
    assert.ok('at' in line);
    const want = clean(row['expected: `page`']).split(',')[0].trim();
    assert.equal(line.page, want === 'null' ? null : want);
    if (row.ex === 'c') assert.equal(line.reason, 'worktree gone');
  });
}

// ---------------------------------------------------------------------- AC-13

for (const row of specRows('night-run', 'AC-13')) {
  test(`night-run AC-13.${row.ex}: ${clean(row.command)}`, () => {
    const e = env();
    const cmd = clean(row.command);
    const exp = clean(row['expected']);
    const refusal = exp.match(/^refusal (.+), exit 1$/);
    if (cmd.startsWith('config')) {
      const r = cli(cmd.split(/\s+/), e);
      if (refusal) {
        assert.equal(r.code, 1);
        assert.ok((r.out + r.err).includes(refusal[1]), r.out + r.err);
        assert.equal(existsSync(join(e.NIGHT_QUEUE_DIR, 'config.json')), false);
      } else {
        assert.equal(r.code, 0, r.err);
        const want = Number(exp.match(/parallel (\d+)/)[1]);
        assert.equal(
          JSON.parse(readWritten(join(e.NIGHT_QUEUE_DIR, 'config.json'))).parallel,
          want,
        );
      }
    }
    const s = cli(['status'], e);
    assert.equal(s.code, 0, s.err);
    const wantParallel = refusal ? 3 : Number(exp.match(/parallel (\d+)/)[1]);
    assert.equal(parse(s.out).parallel, wantParallel);
  });
}

// ---------------------------------------------------------------------- AC-14

// A file the command should have written: missing is an assertion failure, not ENOENT.
function readWritten(path) {
  assert.ok(existsSync(path), `${path} was not written`);
  return readFileSync(path, 'utf8');
}

function fakeSystemctl(exitCode = 0, output = '') {
  const d = tmp('ctl');
  const log = join(d, 'calls.log');
  const bin = join(d, 'systemctl');
  writeFileSync(
    bin,
    `#!/bin/sh\necho "$@" >> '${log}'\n${output ? `echo '${output}' >&2\n` : ''}exit ${exitCode}\n`,
  );
  chmodSync(bin, 0o755);
  return { bin, calls: () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : []) };
}
function mainRoot() {
  const common = spawnSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], {
    cwd: REPO,
    encoding: 'utf8',
  }).stdout.trim();
  return dirname(realpathSync(common));
}

for (const row of specRows('night-run', 'AC-14')) {
  test(`night-run AC-14.${row.ex}: ${clean(row['command'])}`, () => {
    const unitDir = tmp('units');
    const cmdCell = clean(row['command']);
    const files = clean(row['expected: files']);
    const sysCell = row['expected: systemctl'];
    const failing = /exiting\s*≠\s*0/.test(cmdCell);
    const uninstall = /^uninstall/.test(cmdCell);
    const again = /again/.test(cmdCell);
    const spanCalls = (cell) => [...cell.matchAll(/`([^`]+)`/g)].map((m) => m[1]);
    const installCalls = spanCalls(
      specRows('night-run', 'AC-14').find((x) => /^install$/.test(clean(x['command'])))['expected: systemctl'],
    );
    const wantCalls = /the same two calls/.test(sysCell)
      ? installCalls
      : /^exit/.test(clean(sysCell))
        ? installCalls
        : spanCalls(sysCell);
    const ctl = fakeSystemctl(failing ? 3 : 0, failing ? 'BOOM-from-systemctl' : '');
    const e = env({ NIGHT_RUN_SYSTEMD_DIR: unitDir, NIGHT_RUN_SYSTEMCTL: ctl.bin });
    const service = join(unitDir, 'gated-night.service');
    const timer = join(unitDir, 'gated-night.timer');
    if (uninstall) {
      writeFileSync(service, 'x');
      writeFileSync(timer, 'x');
      const r = cli(['uninstall'], e);
      assert.equal(r.code, 0, r.err);
      if (/deleted/.test(files)) {
        assert.equal(existsSync(service), false);
        assert.equal(existsSync(timer), false);
      }
      assert.deepEqual(ctl.calls(), wantCalls);
      return;
    }
    let r = cli(['install'], e);
    if (again) {
      assert.equal(r.code, 0, r.err);
      const first = [readWritten(service), readWritten(timer)];
      r = cli(['install'], e);
      assert.equal(r.code, 0, r.err);
      if (/rewritten identical/.test(files))
        assert.deepEqual([readWritten(service), readWritten(timer)], first);
      assert.equal(ctl.calls().length, 2 * wantCalls.length);
    }
    if (failing) {
      assert.equal(r.code, 1);
      assert.ok(r.err.includes('BOOM-from-systemctl'), r.err);
    } else {
      assert.equal(r.code, 0, r.err);
    }
    if (/written/.test(files)) {
      assert.equal(existsSync(service), true);
      assert.equal(existsSync(timer), true);
    }
    const svc = readWritten(service).split('\n');
    const tmr = readWritten(timer).split('\n');
    const main = mainRoot();
    for (const line of [
      '[Unit]',
      '[Service]',
      'Type=oneshot',
      `WorkingDirectory=${main}`,
      `ExecStart=${process.execPath} ${main}/.claude/hooks/night-run.mjs dispatch`,
      `Environment=PATH=${e.PATH}`,
      '[Install]',
    ])
      assert.ok(svc.includes(line), `service lacks ${line}`);
    for (const line of [
      '[Timer]',
      'OnCalendar=*:0/10',
      'Persistent=true',
      '[Install]',
      'WantedBy=timers.target',
    ])
      assert.ok(tmr.includes(line), `timer lacks ${line}`);
    if (!failing) {
      assert.deepEqual(ctl.calls().slice(-wantCalls.length), wantCalls);
    }
  });
}

// ---------------------------------------------------------------------- R-1

test('night-run R-1: concurrent writeNightQueue from many processes keeps valid JSON and loses no entry', async () => {
  const e = env();
  const child = `
    import { writeNightQueue } from ${JSON.stringify(SCRIPT)};
    const id = process.argv[1];
    for (let i = 0; i < 6; i++)
      await writeNightQueue((entries) => { entries.push({ slug: 'p' + id + '-' + i, root: '/r/' + id + '/' + i, status: 'queued', nudges: 0, at: '2026-10-29T05:30:00.000Z' }); return entries; }, { dir: process.env.NIGHT_QUEUE_DIR });
  `;
  const N = 8;
  const codes = await Promise.all(
    Array.from(
      { length: N },
      (_, i) =>
        new Promise((res) => {
          const c = spawn('node', ['--input-type=module', '-e', child, String(i)], {
            env: e,
            stdio: 'ignore',
          });
          c.on('close', res);
        }),
    ),
  );
  assert.deepEqual(codes, Array(N).fill(0));
  const entries = readQ(e);
  assert.equal(entries.length, N * 6);
  assert.equal(new Set(entries.map((x) => x.root)).size, N * 6);
});

// ---------------------------------------------------------------------- R-3

const hashTree = (dir) => {
  const h = createHash('sha1');
  const walk = (d) => {
    if (!existsSync(d)) return;
    for (const n of readdirSync(d, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name),
    )) {
      const p = join(d, n.name);
      if (n.isDirectory()) walk(p);
      else h.update(p).update(readFileSync(p));
    }
  };
  walk(dir);
  return h.digest('hex');
};

test('night-run R-3: queue/status/config/install/uninstall write nothing under the pipeline state dir and never run merge or push', () => {
  const unitDir = tmp('units');
  const ctl = fakeSystemctl(0);
  const shimDir = tmp('shim');
  const gitLog = join(shimDir, 'git.log');
  writeFileSync(
    join(shimDir, 'git'),
    `#!/bin/sh\necho "$@" >> '${gitLog}'\nexec /usr/bin/git "$@"\n`,
  );
  chmodSync(join(shimDir, 'git'), 0o755);
  const e = env({ NIGHT_RUN_SYSTEMD_DIR: unitDir, NIGHT_RUN_SYSTEMCTL: ctl.bin });
  e.PATH = `${shimDir}:${e.PATH}`;
  writeQ(e, [
    entry('alpha', 'queued', mkRoot('alpha')),
    entry('beta', 'queued', mkRoot('beta')),
  ]);
  const stateDir = join(REPO, '.claude', 'state');
  const before = hashTree(stateDir);
  const runs = [
    ['queue', 'move', 'beta', '1'],
    ['queue', 'at', 'alpha', '04:00'],
    ['status'],
    ['config', 'parallel', '2'],
    ['install'],
    ['uninstall'],
    ['queue', 'cancel', 'alpha'],
  ].map((a) => cli(a, e));
  assert.deepEqual(
    runs.map((r) => r.code),
    Array(runs.length).fill(0),
  );
  assert.equal(parse(runs[2].out).parallel, 3);
  assert.equal(readQ(e).length, 1);
  assert.equal(hashTree(stateDir), before);
  const log = existsSync(gitLog) ? readFileSync(gitLog, 'utf8') : '';
  assert.doesNotMatch(log, /\b(merge|push)\b/);
});

// ---------------------------------------------------------------------- R-4

test('night-run R-4: tool output goes to stderr only; queue reason stays a fixed text', () => {
  const unitDir = tmp('units');
  const ctl = fakeSystemctl(2, 'LEAK-MARKER-xyz');
  const e = env({ NIGHT_RUN_SYSTEMD_DIR: unitDir, NIGHT_RUN_SYSTEMCTL: ctl.bin });
  writeQ(e, [entry('alpha', 'failed', join(tmp('gone'), 'removed'))]);
  const inst = cli(['install'], e);
  assert.equal(inst.code, 1);
  assert.ok(inst.err.includes('LEAK-MARKER-xyz'), inst.err);
  assert.ok(!inst.out.includes('LEAK-MARKER-xyz'));
  const st = cli(['status'], e);
  assert.equal(st.code, 0, st.err);
  assert.ok(
    !readFileSync(join(e.NIGHT_QUEUE_DIR, 'queue.json'), 'utf8').includes('LEAK-MARKER-xyz'),
  );
  const json = parse(st.out);
  const rows = json.entries ?? Object.values(json).find(Array.isArray);
  assert.equal(rows[0].reason, 'worktree gone');
});

// ------------------------------------------------- night-run AC-14: unit keeps the launched sessions
test('night-run AC-14: the service unit does not kill what the tick launched when it exits', () => {
  const unitDir = tmp('units');
  const ctl = fakeSystemctl(0, '');
  const e = env({ NIGHT_RUN_SYSTEMD_DIR: unitDir, NIGHT_RUN_SYSTEMCTL: ctl.bin });
  const r = cli(['install'], e);
  assert.equal(r.code, 0, r.err);
  const svc = readWritten(join(unitDir, 'gated-night.service')).split('\n');
  assert.ok(svc.includes('KillMode=process'), 'service lacks KillMode=process');
});

// ------------------------------------------------- night-run AC-12: the doc of the item, exactly
const pageDoc = (dir, name, link) => {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, name), `# x\n\n## Published summary\n\nhttps://claude.ai/artifact/${link}\n`);
};

test('night-run AC-12: status takes the doc named YYYY-MM-DD-<slug>.md, not a doc whose slug ends with <slug>', () => {
  const e = env();
  const root = mkRoot('export-csv');
  pageDoc(join(root, 'docs', 'features'), '2026-07-14-bulk-export-csv.md', 'OLD-OTHER-ITEM');
  pageDoc(join(root, 'docs', 'fixes'), '2026-10-28-export-csv.md', 'MINE');
  writeQ(e, [entry('export-csv', 'done', root)]);
  const r = cli(['status'], e);
  assert.equal(r.code, 0, r.err);
  assert.equal(parse(r.out).entries[0].page, 'https://claude.ai/artifact/MINE');
});

test('night-run AC-12: status ignores the active state of another item in the same worktree', () => {
  const e = env();
  const root = mkRoot('alpha');
  pageDoc(join(root, 'docs', 'features'), '2026-10-29-zeta.md', 'ZETA');
  pageDoc(join(root, 'docs', 'fixes'), '2026-10-28-alpha.md', 'ALPHA');
  mkdirSync(join(root, '.claude', 'state'), { recursive: true });
  writeFileSync(
    join(root, '.claude', 'state', 'current.json'),
    JSON.stringify({
      item: 'zeta',
      slug: 'zeta',
      type: 'feature',
      stage: 'specs',
      flow: 2,
      artifacts: { doc: 'docs/features/2026-10-29-zeta.md', tests: [] },
    }),
  );
  writeQ(e, [entry('alpha', 'done', root)]);
  const r = cli(['status'], e);
  assert.equal(r.code, 0, r.err);
  assert.equal(parse(r.out).entries[0].page, 'https://claude.ai/artifact/ALPHA');
});

test('night-run AC-12: a slug reused by an older doc gives the page of the newest doc', () => {
  const e = env();
  const root = mkRoot('alpha');
  pageDoc(join(root, 'docs', 'features'), '2026-07-14-alpha.md', 'OLD');
  pageDoc(join(root, 'docs', 'fixes'), '2026-10-28-alpha.md', 'NEW');
  writeQ(e, [entry('alpha', 'done', root)]);
  const r = cli(['status'], e);
  assert.equal(r.code, 0, r.err);
  assert.equal(parse(r.out).entries[0].page, 'https://claude.ai/artifact/NEW');
});

test('night-run AC-12: a NEWER doc whose slug only ends with <slug> does not take the page of the item', () => {
  const e = env();
  const root = mkRoot('export-csv');
  pageDoc(join(root, 'docs', 'fixes'), '2026-10-28-export-csv.md', 'MINE');
  pageDoc(join(root, 'docs', 'features'), '2026-11-02-bulk-export-csv.md', 'OTHER');
  writeQ(e, [entry('export-csv', 'done', root)]);
  const r = cli(['status'], e);
  assert.equal(r.code, 0, r.err);
  assert.equal(parse(r.out).entries[0].page, 'https://claude.ai/artifact/MINE');
});
