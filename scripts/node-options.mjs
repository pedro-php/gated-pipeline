import { engineProject, VENDORED } from './plugin-root.mjs';
// Node's option sets (what the guard reads of a `node` line), the parser that
// regenerates the valued list from `node --help`, and the gate step that
// compares it against node 24.18.0 (interview-minors AC-10, AC-11, AC-12, AC-16).
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { exitAfterFlush } from './exit-after-flush.mjs';

// Values of NODE_MODULES are modules node loads and runs; those of NODE_CODE are
// code. NODE_VALUED is node 24.18.0's options with a mandatory `=` in `--help`
// plus -p/--print/-pe. NODE_VALUED_LEGACY: valued in an older node only.
export const NODE_MODULES = new Set(["-r", "--require", "--import", "--loader", "--experimental-loader", "--test-reporter", "--test-global-setup"]);
export const NODE_CODE = new Set(["-e", "--eval", "-p", "--print", "-pe"]);
export const NODE_VALUED = new Set([
  ...NODE_MODULES,
  ...NODE_CODE,
  ...["-C", "--conditions", "--input-type", "--env-file", "--env-file-if-exists", "--title", "--run", "--watch-path", "--watch-kill-signal"],
  ...["--test-reporter-destination", "--test-name-pattern", "--test-skip-pattern", "--test-concurrency", "--test-timeout", "--test-shard"],
  ...["--test-coverage-include", "--test-coverage-exclude", "--test-coverage-branches", "--test-coverage-functions", "--test-coverage-lines"],
  ...["--test-isolation", "--experimental-test-isolation", "--test-random-seed", "--test-rerun-failures"],
  ...["--allow-fs-read", "--allow-fs-write", "--disable-warning", "--disable-proto"],
  ...["--dns-result-order", "--unhandled-rejections", "--diagnostic-dir", "--report-dir", "--report-directory", "--report-filename"],
  ...["--report-signal", "--redirect-warnings", "--cpu-prof-dir", "--cpu-prof-name", "--cpu-prof-interval", "--heap-prof-dir"],
  ...["--heap-prof-name", "--heap-prof-interval", "--heapsnapshot-near-heap-limit", "--heapsnapshot-signal", "--icu-data-dir"],
  ...["--openssl-config", "--localstorage-file", "--experimental-config-file", "--experimental-sea-config"],
  ...["--build-snapshot-config", "--snapshot-blob", "--inspect-port", "--debug-port", "--inspect-publish-uid", "--max-http-header-size"],
  ...["--max-old-space-size-percentage", "--network-family-autoselection-attempt-timeout", "--secure-heap", "--secure-heap-min"],
  ...["--tls-cipher-list", "--tls-keylog", "--trace-event-categories", "--trace-event-file-pattern", "--trace-require-module"],
  ...["--use-largepages", "--v8-pool-size"],
]);
export const NODE_VALUED_LEGACY = new Set(["--experimental-default-type"]);

const GATE_BIN = '.nvm/versions/node/v24.18.0/bin/node';

// Names of the options whose `--help` head has a mandatory `=`, in help order.
// Head: a line of exactly two spaces then `-`, up to two spaces in a row or the end.
export function valuedFromHelp(text) {
  const seen = new Set();
  for (const raw of String(text).split('\n')) {
    const line = raw.replace(/\r$/, '');
    if (!/^ {2}-/.test(line)) continue;
    const sep = line.indexOf('  ', 2);
    const head = sep === -1 ? line : line.slice(0, sep);
    if (head.startsWith('  --[no-]')) continue;
    if (!/(^|[^[])=/.test(head)) continue;
    for (const part of head.trim().split(', ')) {
      const name = part.split('=')[0].trim();
      if (name.startsWith('-')) seen.add(name);
    }
  }
  return [...seen];
}

// Runs the option test under the node 24.18.0 binary of `home`, or fails citing
// the path it expected: the comparison must never be skipped silently. `mirror`:
// a suite mirror (suite-mirror.mjs) to run it in; the test is written for the
// vendored layout, so a plugin install cannot run it from its own test/.
export function runNode24Test({ home, root, mirror = null } = {}) {
  const missing = (extra = '') => ({
    code: 1,
    output: `node 24.18.0 not usable: expected ${GATE_BIN} under HOME${extra}\n`,
  });
  if (!home) return missing();
  const bin = join(home, GATE_BIN);
  if (!existsSync(bin)) return missing(` (${bin} not found)`);
  const ver = spawnSync(bin, ['--version'], { encoding: 'utf8' });
  const got = String(ver.stdout || '').trim();
  if (got !== 'v24.18.0') return missing(` (${bin} reports ${got || 'nothing'})`);
  const r = spawnSync(bin, ['--test', '.claude/hooks/node-options.test.mjs'], { cwd: mirror ?? root, encoding: 'utf8' });
  return { code: r.status ?? 1, output: `${r.stdout || ''}${r.stderr || ''}` };
}

import { runAsMain } from './run-as-main.mjs';
const mainArgv1 = process.argv[1];
const mainUrl = import.meta.url;
if (process.argv[2] === 'gate' && runAsMain(mainArgv1, mainUrl)) {
  const root = engineProject();
  // Plugin install: the test runs in a mirror of the plugin's own suite.
  const kit = VENDORED ? null : await import('./suite-mirror.mjs');
  const mirror = kit ? kit.buildMirror() : null;
  let res;
  try {
    res = runNode24Test({ home: process.env.HOME, root, mirror });
  } finally {
    if (mirror) kit.removeMirror(mirror);
  }
  process.stdout.write(res.output);
  exitAfterFlush(res.code);
}
