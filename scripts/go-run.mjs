// Runs the Go of the project's Go fork submodule (packages.mjs › goFork) in a
// pinned, isolated container.
//
// Library (pure): goArgv(subcommand, args, options) → full docker argv;
//   goImage(dockerfileText) → 'golang:<x.y.z>-trixie'; GREMLINS_VERSION.
//   options: { name, uid, gid, image, cacheDir, runDir, modulePath, parentGitPath,
//              specRowsPath?, sharedPath?, mounts? } — specRowsPath/sharedPath are
//   optional read-only data mounts, at mounts.specRows / mounts.shared in the
//   container (default /gated/spec-rows, /gated/shared; the Go fork's `mounts` in
//   gated.config.json); GOFLAGS always carries -tags=specrows.
//   dataMounts(root) → { specRowsPath?, sharedPath? } for the real directories of the root.
//   mutate: GO_RUN_REPORT_FILE receives the gremlins report, GO_RUN_SITES_FILE
//   the gremlins-sites output of the same run (gremlins-sites.go).
// CLI: node .claude/hooks/go-run.mjs <vet|build|test|test-json|mutate> [-- <pkgs>|<base>]
//   runs goArgv as the command of a heavy-queue slot, names the container and
//   `docker kill`s it on a signal, a timeout or a hotfix preemption (exit 75).

import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { goFork } from './packages.mjs';

export const GREMLINS_VERSION = 'v0.6.0';

const SUBCOMMANDS = new Set(['vet', 'build', 'test', 'test-json', 'mutate']);
const OUT_OF_MODULE = 'package outside the module';
const BAD_ARG = 'argument refused';

function normalizePackage(raw) {
  if (typeof raw !== 'string' || raw === '' || raw.startsWith('-') || !/^[A-Za-z0-9._/-]+$/.test(raw)) {
    throw new Error(`${BAD_ARG}: ${JSON.stringify(raw)}`);
  }
  if (isAbsolute(raw) || raw.split('/').includes('..')) throw new Error(`${OUT_OF_MODULE}: ${raw}`);
  const parts = raw.split('/').filter((p) => p !== '' && p !== '.');
  return parts.length === 0 ? '.' : `./${parts.join('/')}`;
}

function packagesOf(args) {
  const out = [];
  for (const a of args) {
    const p = normalizePackage(a);
    if (!out.includes(p)) out.push(p);
  }
  return out.length ? out : ['./...'];
}

function commandOf(subcommand, args, options) {
  if (subcommand === 'mutate') {
    const base = args[0];
    if (args.length !== 1 || typeof base !== 'string' || !/^[0-9a-f]{7,40}$/i.test(base)) {
      throw new Error(`base refused: ${JSON.stringify(base)}`);
    }
    // gremlins v0.6.0 takes each hunk of its `git diff` as one block of
    // changed lines (start + leading context, as long as the lines added): a
    // hunk that merges two changes loses the later one's lines, SKIPPED. With
    // no context every hunk is one block, and the ranges are exact.
    // Before gremlins, gremlins-sites (written to <runDir>/sites by runGo) lists
    // the tokens gremlins could mutate in every source of the same tree: the
    // proof gate-mutate needs to call a changed file gremlins never reported
    // `no-mutants` (fix gate-mutate-go-no-mutable-sites). A source that does
    // not parse, or a scan that fails, stops the run before gremlins.
    const sites = `${options.runDir}/sites`;
    const script =
      `go install github.com/go-gremlins/gremlins/cmd/gremlins@${GREMLINS_VERSION} && ` +
      `(cd ${sites} && go build -o ${sites}/gremlins-sites .) && ` +
      `${sites}/gremlins-sites > ${options.runDir}/sites.json && ` +
      `PATH="$GOBIN:$PATH" GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=diff.context GIT_CONFIG_VALUE_0=0 ` +
      `gremlins unleash --diff ${base} --output ${options.runDir}/gremlins.json .`;
    return ['sh', '-c', script];
  }
  const pkgs = packagesOf(args);
  if (subcommand === 'vet') return ['go', 'vet', ...pkgs];
  if (subcommand === 'build') return ['go', 'build', ...pkgs];
  if (subcommand === 'test') return ['go', 'test', '-race', ...pkgs];
  return ['go', 'test', '-race', '-json', ...pkgs];
}

export const DEFAULT_MOUNTS = Object.freeze({ specRows: '/gated/spec-rows', shared: '/gated/shared' });

// Paths of the golang image the container needs (GOPATH, GOROOT, the system):
// a data mount on, under or above one of them is refused.
const CONTAINER_PATHS = ['/go', '/src', '/usr', '/bin', '/sbin', '/lib', '/lib64', '/etc', '/dev', '/proc', '/sys', '/root', '/tmp', '/var'];

// eslint-disable-next-line no-control-regex
const cleanPath = (v) => typeof v === 'string' && isAbsolute(v) && resolve(v) === v && !/[:,\u0000-\u001f\u007f]/.test(v);
const overlaps = (a, b) => a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`) || a === '/' || b === '/';

function dataMountOf(option, value, target) {
  if (value === undefined) return [];
  if (!cleanPath(value)) throw new Error(`mount path refused: ${option}`);
  return ['-v', `${value}:${target}:ro`];
}

// The container targets of the data mounts: the defaults, or the Go fork's
// `mounts`, checked like a source and kept off every path the container needs
// (the image's, the workdir and the other mounts) and off each other.
function mountTargets(options) {
  const mounts = options.mounts ?? {};
  const out = { ...DEFAULT_MOUNTS };
  for (const key of Object.keys(mounts)) {
    if (!(key in DEFAULT_MOUNTS)) throw new Error(`mount path refused: mounts.${key}`);
    if (mounts[key] !== undefined) out[key] = mounts[key];
  }
  const taken = [...CONTAINER_PATHS, options.modulePath, options.parentGitPath, options.cacheDir, options.runDir].filter((p) => typeof p === 'string');
  for (const key of Object.keys(DEFAULT_MOUNTS)) {
    const t = out[key];
    if (!cleanPath(t) || taken.some((p) => overlaps(t, p))) throw new Error(`mount path refused: mounts.${key}`);
  }
  if (overlaps(out.specRows, out.shared)) throw new Error('mount path refused: mounts.shared');
  return out;
}

export function goArgv(subcommand, args, options) {
  if (!SUBCOMMANDS.has(subcommand)) throw new Error(`unknown subcommand: ${subcommand}`);
  const { name, uid, gid, image, cacheDir, runDir, modulePath, parentGitPath, specRowsPath, sharedPath } = options;
  const targets = mountTargets(options);
  const dataVolumes = [
    ...dataMountOf('specRowsPath', specRowsPath, targets.specRows),
    ...dataMountOf('sharedPath', sharedPath, targets.shared),
  ];
  const command = commandOf(subcommand, args ?? [], options);
  const env = [
    'CGO_ENABLED=1',
    'GOPROXY=https://proxy.golang.org,direct',
    'GOFLAGS=-mod=readonly -tags=specrows',
    `GOCACHE=${cacheDir}/go-build`,
    `GOMODCACHE=${cacheDir}/mod`,
    `GOBIN=${cacheDir}/bin`,
    `HOME=${runDir}`,
  ];
  return [
    'docker', 'run', '--rm', '--init',
    '--name', name,
    '--user', `${uid}:${gid}`,
    '--cap-drop', 'ALL',
    '--security-opt', 'no-new-privileges',
    ...env.flatMap((e) => ['-e', e]),
    '-v', `${modulePath}:${modulePath}`,
    '-v', `${parentGitPath}:${parentGitPath}:ro`,
    '-v', `${cacheDir}:${cacheDir}`,
    '-v', `${runDir}:${runDir}`,
    ...dataVolumes,
    '-w', modulePath,
    image,
    ...command,
  ];
}

export function goImage(dockerfileText) {
  for (const raw of String(dockerfileText ?? '').split(/\r?\n/)) {
    const line = raw.trim();
    if (line === '' || line.startsWith('#')) continue;
    const m = /^FROM\s+(?:--platform=\S+\s+)?(\S+)/i.exec(line);
    if (!m) continue;
    const ref = m[1];
    if (!/^golang(?::|@|$)/.test(ref)) continue;
    if (ref.includes('@')) throw new Error('Go image by digest not supported');
    const tag = /^golang:(\d+\.\d+\.\d+)(?:-[A-Za-z][A-Za-z0-9._-]*)?$/.exec(ref);
    if (!tag) throw new Error('Go version without a patch in the Dockerfile');
    return `golang:${tag[1]}-trixie`;
  }
  throw new Error('Dockerfile without FROM golang');
}

// ---- CLI -------------------------------------------------------------------

const TIMEOUT_MS = 30 * 60 * 1000;

function git(root, args) {
  const r = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : '';
}

export async function runGo(subcommand, args, { root, timeoutMs = TIMEOUT_MS } = {}) {
  const fork = goFork(root);
  if (!fork) throw new Error('go-run: gated.config.json declares no Go submodule package (kind "submodule", runner "go")');
  const modulePath = resolve(root, fork.dir);
  const image = goImage(readFileSync(join(modulePath, 'Dockerfile'), 'utf8'));
  const cacheDir = join(process.env.XDG_CACHE_HOME || join(homedir(), '.cache'), 'gated-go');
  mkdirSync(join(cacheDir, 'go-build'), { recursive: true });
  mkdirSync(join(cacheDir, 'mod'), { recursive: true });
  mkdirSync(join(cacheDir, 'bin'), { recursive: true });
  const runDir = mkdtempSync(join(tmpdir(), 'gated-go-run-'));
  try {
    if (subcommand === 'mutate') writeSitesSource(runDir);
  } catch (e) {
    rmSync(runDir, { recursive: true, force: true });
    throw e;
  }
  const common = git(root, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
  const parentGitPath = common || join(root, '.git');
  const name = `gate-go-${process.pid}-${Date.now().toString(36)}`;
  const argv = goArgv(subcommand, args, {
    name, uid: process.getuid(), gid: process.getgid(), image, cacheDir, runDir, modulePath, parentGitPath,
    ...dataMounts(root),
    ...(fork.mounts ? { mounts: fork.mounts } : {}),
  });
  const kill = () => spawnSync('docker', ['kill', name], { stdio: 'ignore' });
  const dropRunDir = () => rmSync(runDir, { recursive: true, force: true });
  const { withHeavySlot, HEAVY_PREEMPTED_EXIT, HEAVY_MEM_KILLED_EXIT } = await import('./heavy-slot.mjs');
  // 75/76 out of go-run mean the queue (a hotfix preemption, a memory kill) and
  // nothing else: its callers stop on them (fix gate-runs-go-submodule round 2,
  // AC-6). A container that exits 75/76 by itself failed — that is a 1.
  const QUEUE = new Set([HEAVY_PREEMPTED_EXIT, HEAVY_MEM_KILLED_EXIT]);
  // Under an ancestor's slot (the mechanic's) a signal reaches this process.
  const onSignal = () => { kill(); };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);
  let status = 1;
  try {
    // The container runs as the slot's command: a hotfix preemption, a memory
    // kill or a signal ends it there, and the teardown kills the container
    // (docker kill) before the process exits 75/76.
    status = await withHeavySlot('run', async (slot) => {
      const timer = setTimeout(kill, timeoutMs);
      try {
        const res = await slot.run(argv[0], argv.slice(1), { cwd: root, passthrough: true });
        const code = res.status ?? 1;
        return QUEUE.has(code) ? 1 : code;
      } finally {
        clearTimeout(timer);
      }
    }, { root, onTeardown: () => { kill(); dropRunDir(); } });
    return status;
  } finally {
    // gate-mutate asks for the gremlins report by a path of its own; the run dir is removed below.
    const copyTo = process.env.GO_RUN_REPORT_FILE;
    const report = join(runDir, 'gremlins.json');
    if (subcommand === 'mutate' && copyTo) {
      if (existsSync(report)) copyFileSync(report, copyTo);
      // gremlins v0.6.0 writes no report when it finds no mutant, and exits 0:
      // that run is an empty report. Without one after a failure, no file.
      else if (status === 0) writeFileSync(copyTo, NO_MUTANT_REPORT);
    }
    // The sites of the same run, only beside a report: a failed run hands back neither.
    const sitesTo = process.env.GO_RUN_SITES_FILE;
    const sites = join(runDir, 'sites.json');
    if (subcommand === 'mutate' && sitesTo && copyTo && existsSync(copyTo) && existsSync(sites)) copyFileSync(sites, sitesTo);
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
    dropRunDir();
  }
}

const NO_MUTANT_REPORT = `${JSON.stringify({ files: [] })}\n`;

// gremlins-sites as a module of its own in <runDir>/sites: built there, it is
// no package of the fork (standard library only, no go.sum).
export function writeSitesSource(runDir) {
  const dir = join(runDir, 'sites');
  mkdirSync(dir);
  writeFileSync(join(dir, 'go.mod'), 'module gatedsites\n\ngo 1.18\n');
  writeFileSync(join(dir, 'main.go'), readFileSync(fileURLToPath(new URL('./gremlins-sites.go', import.meta.url)), 'utf8'));
}

import { runAsMain } from './run-as-main.mjs';
const mainArgv1 = process.argv[1];
const mainUrl = import.meta.url;
if (runAsMain(mainArgv1, mainUrl)) {
  const [sub, ...rest] = process.argv.slice(2);
  const args = rest[0] === '--' ? rest.slice(1) : rest;
  const root = git(process.cwd(), ['rev-parse', '--show-toplevel']) || process.cwd();
  try {
    process.exitCode = await runGo(sub, args, { root });
  } catch (e) {
    process.stderr.write(`go-run: ${e.message}\n`);
    process.exitCode = 2;
  }
}

// Read-only data directories of the repository root that exist as real directories
// (never a symlink, never created: `docker run -v` would create a missing one as root).
export function dataMounts(root) {
  const out = {};
  let real;
  try {
    real = realpathSync(root);
  } catch {
    return out;
  }
  for (const [option, dir] of [['specRowsPath', 'spec-rows'], ['sharedPath', 'shared']]) {
    const path = join(real, dir);
    try {
      if (lstatSync(path).isDirectory()) out[option] = path;
    } catch {
      // unreadable or absent: option absent
    }
  }
  return out;
}
