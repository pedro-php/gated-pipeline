// Fix gate-mutate-go-no-mutable-sites (0.5.11): a changed Go file in which
// gremlins finds no token to mutate (struct fields, config parsing, route
// wiring) is `no-mutants` — neutral, listed — not "gremlins reported nothing
// of …" (exit 2, which stopped a validation round before any judge ran). The
// proof is gremlins-sites, run on the same tree beside gremlins; a file with a
// mutable token gremlins never reported, a crash and a package that does not
// compile still fail.
//
// These tests run the REAL gremlins v0.6.0 and the real gremlins-sites on a
// real minimal Go module: the go-run stand-in runs go-run's own mutate script
// (goArgv) on the host instead of in the container. They need a Go toolchain
// on PATH and, on a cold module cache, the network for `go install gremlins`.
// Run: node scripts/run-tests.mjs go-no-mutable-sites.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { rmSync, mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { write } from './test-kit.mjs';

const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

const GIT_ENV = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
const sh = (cwd, ...args) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', env: GIT_ENV });
  assert.equal(r.status, 0, `git ${args.join(' ')} failed: ${r.stderr}`);
  return r.stdout.trim();
};

// The host's Go build cache, read before the runs point XDG_CACHE_HOME elsewhere:
// gremlins is built once, not once per test.
const goEnv = (k) => spawnSync('go', ['env', k], { encoding: 'utf8' }).stdout.trim();
const GOCACHE = goEnv('GOCACHE');
const GOBIN = join(tmpdir(), 'gated-test-gremlins-bin');

// A go-run stand-in that runs go-run's own `mutate` script (gremlins-sites,
// then gremlins unleash --diff) on the host, with go-run's hand-back: the
// report (or, after exit 0 with none, an empty one) and the site list.
const HOST_GO_RUN = (goRunUrl) =>
  [
    "import { copyFileSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';",
    "import { spawnSync } from 'node:child_process';",
    "import { tmpdir } from 'node:os';",
    "import { join, resolve } from 'node:path';",
    `const { goArgv, writeSitesSource } = await import(${JSON.stringify(goRunUrl)});`,
    "const runDir = mkdtempSync(join(tmpdir(), 'gated-go-run-'));",
    'writeSitesSource(runDir);',
    "const mod = resolve('gateway-go');",
    "const opts = { name: 'host', uid: 1, gid: 1, image: 'golang:1.25.0-trixie', cacheDir: process.env.FAKE_GOBIN_DIR, runDir, modulePath: mod, parentGitPath: resolve('.git') };",
    "const script = goArgv('mutate', [process.argv[3]], opts).at(-1);",
    "const env = { ...process.env, GOBIN: join(process.env.FAKE_GOBIN_DIR, 'bin'), GOCACHE: process.env.FAKE_GOCACHE, GOFLAGS: '-mod=readonly', GOWORK: 'off' };",
    "const r = spawnSync('sh', ['-c', script], { cwd: mod, env, encoding: 'utf8' });",
    "if (process.env.FAKE_LOG) writeFileSync(process.env.FAKE_LOG, `${r.status}\\n${r.stdout}\\n${r.stderr}`);",
    "const report = join(runDir, 'gremlins.json');",
    'const to = process.env.GO_RUN_REPORT_FILE;',
    'if (existsSync(report)) copyFileSync(report, to);',
    "else if (r.status === 0) writeFileSync(to, JSON.stringify({ files: [] }) + '\\n');",
    "if (existsSync(to) && existsSync(join(runDir, 'sites.json'))) copyFileSync(join(runDir, 'sites.json'), process.env.GO_RUN_SITES_FILE);",
    'rmSync(runDir, { recursive: true, force: true });',
    'process.exitCode = r.status ?? 1;',
    '',
  ].join('\n');

const C0_BASE = 'package core\n\nfunc Allowed(path string) bool {\n\treturn path == "/health"\n}\n';
const C0_ITEM = 'package core\n\nfunc Allowed(path string) bool {\n\treturn path == "/health" || path == "/status"\n}\n';
const C0_TEST =
  'package core\n\nimport "testing"\n\nfunc TestAllowed(t *testing.T) {\n\tif !Allowed("/health") || !Allowed("/status") || Allowed("/x") {\n\t\tt.Fatal("allow list")\n\t}\n}\n';
// No token gremlins mutates by default: struct fields, a composite literal
// behind `&` (invert-bitwise, off by default), calls.
const ENV_BASE = 'package env\n\nimport "os"\n\ntype Config struct {\n\tPort string\n}\n\nfunc Load() *Config {\n\treturn &Config{Port: os.Getenv("PORT")}\n}\n';
const ENV_ITEM =
  'package env\n\nimport "os"\n\ntype Config struct {\n\tPort    string\n\tVersion string\n}\n\nfunc Load() *Config {\n\treturn &Config{Port: os.Getenv("PORT"), Version: os.Getenv("VERSION")}\n}\n';
const HANDLER_BASE = 'package handler\n\nimport "net/http"\n\nfunc Routes(mux *http.ServeMux, h http.HandlerFunc) {\n\tmux.HandleFunc("/health", h)\n}\n';
const HANDLER_ITEM =
  'package handler\n\nimport "net/http"\n\nfunc Routes(mux *http.ServeMux, h http.HandlerFunc) {\n\tmux.HandleFunc("/health", h)\n\tmux.HandleFunc("/version", h)\n}\n';

// A fork fix in the shape of the item that failed: inside the gateway-go
// submodule, a config package and a route-wiring package (no mutable token,
// no package of theirs in gremlins' report) beside a function gremlins kills.
// `extra` adds files to the item commit.
async function fixture(extra = {}) {
  const { snapshotTree } = await import('./gate-diff.mjs');
  const root = mkdtempSync(join(tmpdir(), 'go-no-sites-'));
  temps.push(root);
  sh(root, 'init', '-q', '-b', 'development');
  write(root, '.gitignore', '.claude/state/\n');
  write(root, '.claude/hooks/go-run.mjs', HOST_GO_RUN(new URL('./go-run.mjs', import.meta.url).href));
  const sub = join(root, 'gateway-go');
  mkdirSync(sub);
  sh(sub, 'init', '-q', '-b', 'main');
  write(sub, 'go.mod', 'module example.com/gateway\n\ngo 1.21\n');
  write(sub, 'Dockerfile', 'FROM golang:1.25.0-alpine AS build\n');
  write(sub, 'pkg/core/c0.go', C0_BASE);
  write(sub, 'pkg/config/env/env.go', ENV_BASE);
  write(sub, 'pkg/server/handler/server_handler.go', HANDLER_BASE);
  sh(sub, 'add', '-A');
  sh(sub, 'commit', '-q', '-m', 'base');
  write(root, '.gitmodules', '[submodule "gateway-go"]\n\tpath = gateway-go\n\turl = ./gateway-go\n');
  sh(root, 'add', '-A');
  sh(root, 'commit', '-q', '-m', 'sub');
  sh(root, 'checkout', '-q', '-b', 'item');
  write(sub, 'pkg/core/c0.go', C0_ITEM);
  write(sub, 'pkg/core/c0_test.go', C0_TEST);
  write(sub, 'pkg/config/env/env.go', ENV_ITEM);
  write(sub, 'pkg/server/handler/server_handler.go', HANDLER_ITEM);
  for (const [p, text] of Object.entries(extra)) write(sub, p, text);
  sh(sub, 'add', '-A');
  sh(sub, 'commit', '-q', '-m', 'fix');
  sh(root, 'add', 'gateway-go');
  sh(root, 'commit', '-q', '-m', 'gitlink');
  const ctl = mkdtempSync(join(tmpdir(), 'go-no-sites-ctl-'));
  temps.push(ctl);
  write(root, '.claude/state/current.json', JSON.stringify({ item: 'go-item', gate: { round: 1, snapshots: [snapshotTree(root)] } }));
  return { root, ctl };
}

async function runMutate(f) {
  const { childEnv, HOOKS } = await import('./heavy-kit.mjs');
  const r = spawnSync(process.execPath, [join(HOOKS, 'gate-mutate.mjs')], {
    cwd: f.root,
    encoding: 'utf8',
    timeout: 600000,
    env: childEnv({
      HEAVY_SLOT_DIR: join(f.ctl, 'slots'),
      HEAVY_SLOTS: '1',
      XDG_CACHE_HOME: join(f.ctl, 'cache'),
      FAKE_GOBIN_DIR: GOBIN,
      FAKE_GOCACHE: GOCACHE,
      FAKE_LOG: join(f.ctl, 'go.log'),
    }),
  });
  let json = null;
  try {
    json = JSON.parse(r.stdout);
  } catch {
    /* asserted by the caller */
  }
  const { readFileSync, existsSync } = await import('node:fs');
  const goLog = existsSync(join(f.ctl, 'go.log')) ? readFileSync(join(f.ctl, 'go.log'), 'utf8') : '(go-run did not run)';
  return { status: r.status, json, log: `${r.stdout}\n${r.stderr}\n--- go-run:\n${goLog}` };
}

const ENV = 'gateway-go/pkg/config/env/env.go';
const HANDLER = 'gateway-go/pkg/server/handler/server_handler.go';
const C0 = 'gateway-go/pkg/core/c0.go';

test('gate-mutate-go-no-mutable-sites: changed Go files with no mutable token, in packages real gremlins never reports, are no-mutants — the run passes and gremlins judges the rest', { timeout: 600000 }, async () => {
  const r = await runMutate(await fixture());
  assert.ok(r.json, r.log);
  assert.deepEqual(r.json.errors, [], r.log);
  assert.equal(r.status, 0, r.log);
  const noMutants = r.json.notMutated.filter((n) => n.reason === 'no-mutants').map((n) => n.path).sort();
  assert.deepEqual(noMutants, [ENV, HANDLER], r.log);
  assert.ok(r.json.mutated[C0]?.killed > 0, `gremlins judged c0.go: ${r.log}`);
  assert.equal(r.json.mutated[C0].survived, 0, r.log);
  assert.equal(r.json.gremlins['gateway-go'].noMutants, 2, r.log);
  // FACTS: listed as no-mutants, never as a failure.
  const { HOOKS } = await import('./heavy-kit.mjs');
  const { summarizeMutants } = await import(join(HOOKS, 'gate-mechanic.mjs'));
  const line = summarizeMutants({ exit: r.status, json: r.json });
  assert.match(line, new RegExp(`${ENV.replaceAll('/', '\\/').replaceAll('.', '\\.')} — no-mutants`), line);
  assert.doesNotMatch(line, /^exit|FAIL/, line);
});

test('gate-mutate-go-no-mutable-sites: a changed package that does not compile still fails, even with no mutable token', { timeout: 600000 }, async () => {
  const r = await runMutate(await fixture({ 'pkg/config/env/broken.go': 'package env\n\nvar Broken int = "not an int"\n' }));
  assert.ok(r.json, r.log);
  assert.equal(r.status, 2, r.log);
  assert.deepEqual(r.json.errors, [{ pkg: 'gateway-go', reason: 'gremlins wrote no report' }], r.log);
  assert.ok(!r.json.notMutated.some((n) => n.reason === 'no-mutants'), r.log);
});

test('gate-mutate-go-no-mutable-sites: a changed Go file that does not parse fails — gremlins-sites gives no proof of it', { timeout: 600000 }, async () => {
  const r = await runMutate(await fixture({ 'pkg/config/env/env.go': 'package env\n\nfunc Load( {\n' }));
  assert.ok(r.json, r.log);
  assert.equal(r.status, 2, r.log);
  assert.ok(r.json.errors.some((e) => e.pkg === 'gateway-go'), r.log);
  assert.ok(!r.json.notMutated.some((n) => n.path === ENV && n.reason === 'no-mutants'), r.log);
});

// The facts and the page keep the two apart: `No mutants` is neutral,
// `Mutation never reached` the failure.
function factsRoot(result) {
  const root = mkdtempSync(join(tmpdir(), 'go-no-sites-facts-'));
  temps.push(root);
  const doc = 'docs/fixes/2026-01-01-x.md';
  write(root, doc, '# Fix: x\n\n## Specifications\n- [x] **AC-1** — x · **No table:** x · **Failure:** x\n');
  write(root, '.claude/state/current.json', JSON.stringify({ item: 'x', slug: 'x', type: 'fix', stage: 'docs', created: '2026-01-01', artifacts: { doc }, gate: { premutate: { round: 1, tree: 't', exit: result.errors?.length ? 2 : 0, rewinds: 0, result } } }));
  return root;
}

test('gate-mutate-go-no-mutable-sites: summary facts and page list no-mutants and unreached files separately', async () => {
  const { collectFacts } = await import('./summary-facts.mjs');
  const { mutationReachLines, renderPage } = await import('./summary-page.mjs');
  const result = {
    notMutated: [{ path: HANDLER, reason: 'no-mutants' }, { path: ENV, reason: 'no-mutants' }, { path: 'gateway-go/README.md', reason: 'non-code' }],
    errors: [{ pkg: 'gateway-go', reason: `gremlins reported nothing of ${C0}: it never ran on its changed lines`, unreached: [C0] }],
  };
  const f = collectFacts({ cwd: factsRoot(result) });
  assert.deepEqual(f.gate.premutateReach, { noMutants: [ENV, HANDLER], unreached: [C0] });
  assert.deepEqual(mutationReachLines(f), [`No mutants (nothing to mutate): ${ENV}, ${HANDLER}`, `Mutation never reached: ${C0}`]);
  const html = renderPage(f);
  assert.ok(html.includes(`No mutants (nothing to mutate): ${ENV}`), 'the page lists the no-mutants files');
  assert.ok(html.includes(`Mutation never reached: ${C0}`), 'the page lists the unreached file apart');

  const clean = collectFacts({ cwd: factsRoot({ notMutated: [{ path: ENV, reason: 'no-mutants' }], errors: [] }) });
  assert.deepEqual(clean.gate.premutateReach, { noMutants: [ENV], unreached: [] });
  assert.deepEqual(mutationReachLines(clean), [`No mutants (nothing to mutate): ${ENV}`]);

  const none = collectFacts({ cwd: factsRoot({ notMutated: [], errors: [] }) });
  assert.equal(none.gate.premutateReach, null);
  assert.deepEqual(mutationReachLines(none), []);
  for (const bad of [null, undefined, 'x', 4, {}, { gate: null }, { gate: { premutateReach: 'x' } }, { gate: { premutateReach: { noMutants: 'x', unreached: [3] } } }]) assert.deepEqual(mutationReachLines(bad), []);
});
