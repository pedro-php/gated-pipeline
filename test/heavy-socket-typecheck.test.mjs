// Fix heavy-step-queue, part D — with @swc/jest only transpiling, types are
// the typecheck step's job: the socket gains `npm --prefix socket run
// typecheck` over tsconfig.typecheck.json (specs, test-support, test-utils),
// the mechanic plans it like the server's (kind "typecheck", outside the heavy
// slot, every scope), and it exits 0 on the item's tree. AC-64 (both suites
// green under swc) is proven by the gate with scope all; its anchor here pins
// that planCommands plans both whole suites for that scope.
// Run: node --test .claude/hooks/heavy-socket-typecheck.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, dirname, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { planCommands } from './gate-mechanic.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SOCKET = join(REPO, 'socket');
const TSC = join(SOCKET, 'node_modules', 'typescript', 'bin', 'tsc');
const SOCKET_TC = { pkg: 'socket', kind: 'typecheck', cmd: 'npm --prefix socket run typecheck' };

const cleanEnv = () => {
  const env = { ...process.env };
  for (const k of ['NODE_TEST_CONTEXT', 'HEAVY_SLOT_ID']) delete env[k];
  return env;
};

function tsc(args) {
  const r = spawnSync(process.execPath, [TSC, ...args], { cwd: SOCKET, encoding: 'utf8', env: cleanEnv(), maxBuffer: 64 * 1024 * 1024 });
  return r;
}

function walk(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...walk(p));
    else out.push(p);
  }
  return out;
}

// --------------------------------------------------------------------- AC-64

test('AC-64: scope all with server and socket changed plans both whole suites (npm --prefix server test, npm --prefix socket test)', () => {
  const cmds = planCommands({ packages: ['server', 'socket'], scope: 'all', tests: [] });
  const tests = cmds.filter((c) => c.kind === 'test').map((c) => c.cmd);
  assert.ok(tests.includes('npm --prefix server test'), `server whole suite planned: ${JSON.stringify(tests)}`);
  assert.ok(tests.includes('npm --prefix socket test'), `socket whole suite planned: ${JSON.stringify(tests)}`);
});

test('AC-64: the whole suites npm test runs resolve their transform to @swc/jest (jest --showConfig, no test run)', () => {
  for (const pkg of ['server', 'socket']) {
    const dir = join(REPO, pkg);
    const r = spawnSync(process.execPath, [join(dir, 'node_modules', 'jest', 'bin', 'jest.js'), '--showConfig'], {
      cwd: dir,
      encoding: 'utf8',
      env: cleanEnv(),
      timeout: 120000,
      maxBuffer: 64 * 1024 * 1024,
    });
    assert.equal(r.status, 0, `${pkg}: jest --showConfig — ${`${r.stdout}\n${r.stderr}`.trim().split('\n').slice(-10).join('\n')}`);
    const shown = JSON.parse(r.stdout);
    const transforms = shown.configs.flatMap((c) => c.transform ?? []);
    assert.ok(transforms.length >= 1, `${pkg}: a transform is configured`);
    for (const [pattern, path] of transforms) {
      assert.match(path, /[\\/]@swc[\\/]jest[\\/]/, `${pkg}: ${pattern} is transformed by @swc/jest, got ${path}`);
    }
  }
});

// --------------------------------------------------------------------- AC-65

test('AC-65: socket typecheck script over tsconfig.typecheck.json — extends ./tsconfig.json, noEmit, lists every spec and test helper, nothing from dist', () => {
  const manifestPath = join(SOCKET, 'package.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(manifest.scripts?.typecheck, 'tsc --noEmit -p tsconfig.typecheck.json');

  const ts = createRequire(manifestPath)('typescript');
  const tcPath = join(SOCKET, 'tsconfig.typecheck.json');
  const raw = ts.readConfigFile(tcPath, ts.sys.readFile);
  assert.equal(raw.error, undefined, 'tsconfig.typecheck.json is readable');
  assert.equal(raw.config.extends, './tsconfig.json');

  const shown = tsc(['-p', 'tsconfig.typecheck.json', '--showConfig']);
  assert.equal(shown.status, 0, shown.stderr || shown.stdout);
  assert.equal(JSON.parse(shown.stdout).compilerOptions?.noEmit, true, 'effective noEmit: true');

  const listed = tsc(['-p', 'tsconfig.typecheck.json', '--listFilesOnly']);
  assert.equal(listed.status, 0, listed.stderr || listed.stdout);
  const files = new Set(listed.stdout.split('\n').map((l) => l.trim()).filter(Boolean).map((f) => resolve(SOCKET, f)));

  const src = join(SOCKET, 'src');
  const all = walk(src);
  const specs = all.filter((f) => f.endsWith('.spec.ts'));
  assert.ok(specs.length >= 64, `the socket has its specs (${specs.length})`);
  const helpers = all.filter(
    (f) => f.endsWith('.ts') && (f.startsWith(join(src, 'test-support') + sep) || f.startsWith(join(src, 'test-utils') + sep)),
  );
  assert.ok(helpers.length >= 1, 'test-support/test-utils have .ts files');
  const missing = [...specs, ...helpers].filter((f) => !files.has(f)).map((f) => relative(SOCKET, f));
  assert.deepEqual(missing, [], 'every spec and test helper is type-checked');
  const dist = join(SOCKET, 'dist') + sep;
  assert.deepEqual([...files].filter((f) => f.startsWith(dist)), [], 'nothing from socket/dist');

  // The build config is untouched: it still compiles no spec and no test helper.
  const build = tsc(['-p', 'tsconfig.json', '--listFilesOnly']);
  assert.equal(build.status, 0, build.stderr || build.stdout);
  const built = build.stdout.split('\n').map((l) => l.trim()).filter(Boolean).map((f) => resolve(SOCKET, f));
  assert.deepEqual(
    built.filter((f) => f.endsWith('.spec.ts') || f.includes(`${sep}test-support${sep}`) || f.includes(`${sep}test-utils${sep}`)),
    [],
    'socket/tsconfig.json (build) still excludes specs and test helpers',
  );
});

// --------------------------------------------------------------------- AC-66

// Scope `none` is gone (pipeline-exemplos-autonomia AC-33): only the scopes that remain are planned here.
test('AC-66: planCommands plans npm --prefix socket run typecheck (kind typecheck) when socket changed, in specific and all — after its build, before its test — and not without socket', () => {
  for (const scope of ['specific', 'all']) {
    const cmds = planCommands({ packages: ['socket'], scope, tests: ['socket/src/a.spec.ts'] });
    const at = cmds.findIndex((c) => c.cmd === SOCKET_TC.cmd);
    assert.ok(at !== -1, `${scope}: socket typecheck planned — ${JSON.stringify(cmds)}`);
    assert.deepEqual(
      { pkg: cmds[at].pkg, kind: cmds[at].kind, cmd: cmds[at].cmd },
      SOCKET_TC,
      `${scope}: socket typecheck is kind "typecheck"`,
    );
    assert.equal(cmds.filter((c) => c.cmd === SOCKET_TC.cmd).length, 1, `${scope}: planned once`);
    const build = cmds.findIndex((c) => c.pkg === 'socket' && c.kind === 'build');
    assert.ok(build !== -1 && build < at, `${scope}: after the socket build`);
    const testAt = cmds.findIndex((c) => c.pkg === 'socket' && c.kind === 'test');
    assert.ok(testAt > at, `${scope}: before the socket test`);
  }
  // Without socket among the changed packages it is not planned.
  for (const scope of ['specific', 'all']) {
    const cmds = planCommands({ packages: ['server', 'frontend'], scope, tests: ['server/src/a.spec.ts'] });
    assert.equal(cmds.some((c) => c.cmd === SOCKET_TC.cmd), false, `${scope}: no socket, no socket typecheck`);
    assert.ok(cmds.some((c) => c.cmd === 'npm --prefix server run typecheck'), `${scope}: the server typecheck stays`);
  }
});

// --------------------------------------------------------------------- AC-67

test('AC-67: npm --prefix socket run typecheck exits 0 on the item tree', () => {
  const r = spawnSync('npm', ['--prefix', 'socket', 'run', 'typecheck'], {
    cwd: REPO,
    encoding: 'utf8',
    env: cleanEnv(),
    timeout: 300000,
    maxBuffer: 64 * 1024 * 1024,
  });
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`.trim().split('\n').slice(-30).join('\n'));
});
