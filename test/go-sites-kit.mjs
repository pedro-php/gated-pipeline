// Test kit for fix gate-mutate-go-no-mutable-sites: the real gremlins-sites
// (scripts/gremlins-sites.go, built with the host Go toolchain) run on a
// fixture's real Go module. A go-run stand-in hands its output back through
// GO_RUN_SITES_FILE, as go-run does after a real run.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SOURCE = fileURLToPath(new URL('./gremlins-sites.go', import.meta.url));

// The gremlins-sites binary, built once per source (cached under the temp dir
// by its hash) from the copy beside this kit — the mirror's .claude/hooks,
// where go-run.mjs finds it too. No Go toolchain is an error: the suite skips nothing.
export function sitesBinary() {
  const text = readFileSync(SOURCE, 'utf8');
  const bin = join(tmpdir(), `gated-sites-kit-${createHash('sha256').update(text).digest('hex').slice(0, 12)}`);
  if (existsSync(bin)) return bin;
  const dir = mkdtempSync(join(tmpdir(), 'gated-sites-build-'));
  try {
    writeFileSync(join(dir, 'go.mod'), 'module gatedsites\n\ngo 1.18\n');
    writeFileSync(join(dir, 'main.go'), text);
    mkdirSync(join(dir, 'out'));
    const r = spawnSync('go', ['build', '-o', join(dir, 'out', 'bin'), '.'], { cwd: dir, encoding: 'utf8', env: { ...process.env, GOFLAGS: '', GOWORK: 'off' } });
    if (r.error || r.status !== 0) throw new Error(`go-sites-kit: cannot build gremlins-sites (a Go toolchain on PATH is required): ${r.error?.message ?? r.stderr}`);
    renameSync(join(dir, 'out', 'bin'), bin);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  return bin;
}

// The gremlins-sites JSON of the Go module at `moduleDir`, as it stands now.
export function goSites(moduleDir) {
  const r = spawnSync(sitesBinary(), [], { cwd: moduleDir, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`gremlins-sites failed in ${moduleDir}: ${r.stderr}`);
  return r.stdout;
}

// Lines for a go-run stand-in (an ES module, cwd = the fixture root): beside
// its report, the real gremlins-sites output of `moduleDir` — or FAKE_SITES
// when the test sets it.
export function fakeSitesLines(moduleDir = 'gateway-go') {
  return [
    `const { goSites } = await import(${JSON.stringify(pathToFileURL(fileURLToPath(import.meta.url)).href)});`,
    'if (process.env.GO_RUN_SITES_FILE) (await import("node:fs")).writeFileSync(process.env.GO_RUN_SITES_FILE, ' +
      `process.env.FAKE_SITES ?? goSites(${JSON.stringify(moduleDir)}));`,
  ];
}
