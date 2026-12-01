// suite-mirror.mjs › checkoutProject: how a project's ignored entries reach the mirror
// `gated hook-tests` runs its tests in.
import { spawnSync } from 'node:child_process';
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildMirror, removeMirror } from '../../scripts/suite-mirror.mjs';

test('an ignored tree is real directories down to linked files, so git answers for any path in it; node_modules stays linked whole', () => {
  const project = mkdtempSync(join(tmpdir(), 'gp-mirror-'));
  const git = (cwd, ...a) => spawnSync('git', a, { cwd, encoding: 'utf8' });
  git(project, 'init', '-q');
  git(project, 'config', 'user.email', 't@t');
  git(project, 'config', 'user.name', 't');
  writeFileSync(join(project, '.gitignore'), 'node_modules\n**/reports/mutation/\n');
  mkdirSync(join(project, 'server', 'src'), { recursive: true });
  writeFileSync(join(project, 'server', 'src', 'a.ts'), 'export {};\n');
  git(project, 'add', '-A');
  git(project, 'commit', '-qm', 'base');
  // What a Stryker run leaves behind (the gate's report and a dedupe run's), and installed packages.
  mkdirSync(join(project, 'server', 'reports', 'mutation', 'dedupe', 'demo'), { recursive: true });
  writeFileSync(join(project, 'server', 'reports', 'mutation', 'mutation.json'), '{}');
  writeFileSync(join(project, 'server', 'reports', 'mutation', 'dedupe', 'demo', 'mutation.json'), '{}');
  mkdirSync(join(project, 'server', 'node_modules', 'pkg'), { recursive: true });
  writeFileSync(join(project, 'server', 'node_modules', 'pkg', 'index.js'), 'module.exports = 1;\n');

  const mirror = buildMirror({ project });
  try {
    for (const rel of ['server/reports/mutation/mutation.json', 'server/reports/mutation/dedupe/demo/mutation.json']) {
      const r = git(mirror, 'check-ignore', '-q', rel);
      assert.equal(r.status, 0, `${rel}: ${r.stderr}`);
      assert.equal(readFileSync(join(mirror, rel), 'utf8'), '{}');
    }
    assert.ok(lstatSync(join(mirror, 'server', 'reports', 'mutation', 'dedupe')).isDirectory(), 'a real directory, not a link');
    assert.ok(lstatSync(join(mirror, 'server', 'reports', 'mutation', 'mutation.json')).isSymbolicLink());
    assert.ok(lstatSync(join(mirror, 'server', 'node_modules', 'pkg')).isSymbolicLink(), 'a package is one link');
    assert.equal(git(mirror, 'status', '--porcelain').stdout, '');
  } finally {
    removeMirror(mirror, project);
  }
});
