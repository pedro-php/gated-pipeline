// interview-minors AC-10, AC-11, AC-12, AC-16 — node option sets, help parser, node 24 gate step.
// Run: node --test .claude/hooks/node-options.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  NODE_MODULES,
  NODE_VALUED,
  NODE_VALUED_LEGACY,
  valuedFromHelp,
  runNode24Test,
} from './node-options.mjs';

const require = createRequire(import.meta.url);
const { specRows } = require('../../spec-rows/load.cjs');
const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..', '..');
const BIN_REL = '.nvm/versions/node/v24.18.0/bin/node';

const unfence = (cell) => {
  const m = /^`([\s\S]*)`$/.exec(cell);
  return m ? m[1] : cell;
};
function helpOf(cell) {
  const tab = /^tab, depois `([\s\S]*)`$/.exec(cell);
  if (tab) return '\t' + tab[1];
  const inner = unfence(cell);
  if (inner === '""') return '';
  return inner.replaceAll('⏎', '\n').replaceAll('\\r', '\r');
}

for (const row of specRows('interview-minors', 'AC-10')) {
  test(`interview-minors AC-10.${row.ex}: valuedFromHelp`, () => {
    const expected = JSON.parse(unfence(row['esperado']));
    assert.deepEqual(valuedFromHelp(helpOf(row['texto do help'])), expected);
  });
}

// Options with a mandatory `=` in node v24.18.0 --help (AC-10 head rules), in help order.
// -p/--print/-pe are added separately (PRINT).
const HELP_VALUED = [
  '--allow-fs-read', '--allow-fs-write', '--build-snapshot-config', '-C', '--conditions',
  '--cpu-prof-dir', '--cpu-prof-interval', '--cpu-prof-name', '--diagnostic-dir',
  '--disable-proto', '--disable-warning', '--dns-result-order', '--env-file',
  '--env-file-if-exists', '-e', '--eval', '--experimental-config-file', '--loader',
  '--experimental-loader', '--experimental-sea-config', '--heap-prof-dir',
  '--heap-prof-interval', '--heap-prof-name', '--heapsnapshot-near-heap-limit',
  '--heapsnapshot-signal', '--icu-data-dir', '--import', '--input-type', '--debug-port',
  '--inspect-port', '--inspect-publish-uid', '--localstorage-file', '--max-http-header-size',
  '--max-old-space-size-percentage', '--network-family-autoselection-attempt-timeout',
  '--openssl-config', '--redirect-warnings', '--report-directory', '--report-dir',
  '--report-filename', '--report-signal', '-r', '--require', '--run', '--secure-heap',
  '--secure-heap-min', '--snapshot-blob', '--test-concurrency', '--test-coverage-branches',
  '--test-coverage-exclude', '--test-coverage-functions', '--test-coverage-include',
  '--test-coverage-lines', '--test-global-setup', '--experimental-test-isolation',
  '--test-isolation', '--test-name-pattern', '--test-random-seed', '--test-reporter',
  '--test-reporter-destination', '--test-rerun-failures', '--test-shard',
  '--test-skip-pattern', '--test-timeout', '--title', '--tls-cipher-list', '--tls-keylog',
  '--trace-event-categories', '--trace-event-file-pattern', '--trace-require-module',
  '--unhandled-rejections', '--use-largepages', '--v8-pool-size', '--watch-kill-signal',
  '--watch-path',
];
const PRINT = ['-p', '--print', '-pe'];

test('interview-minors AC-11: NODE_VALUED is the fixed list of node 24.18.0 plus -p/--print/-pe', () => {
  assert.deepEqual([...NODE_VALUED].sort(), [...HELP_VALUED, ...PRINT].sort());
});

test('interview-minors AC-11: NODE_VALUED_LEGACY is only --experimental-default-type, outside NODE_VALUED', () => {
  assert.deepEqual([...NODE_VALUED_LEGACY], ['--experimental-default-type']);
  for (const o of NODE_VALUED_LEGACY) assert.equal(NODE_VALUED.has(o), false);
});

test('interview-minors AC-11: NODE_MODULES is the seven module options', () => {
  assert.deepEqual(
    [...NODE_MODULES].sort(),
    ['-r', '--require', '--import', '--loader', '--experimental-loader', '--test-reporter', '--test-global-setup'].sort(),
  );
});

test('interview-minors AC-12: valuedFromHelp of this node equals NODE_VALUED minus -p/--print/-pe', (t) => {
  if (process.version !== 'v24.18.0') {
    t.skip(`needs node 24.18.0, running ${process.version}`);
    return;
  }
  const got = valuedFromHelp(execFileSync(process.execPath, ['--help']).toString());
  const want = [...NODE_VALUED].filter((o) => !PRINT.includes(o));
  assert.deepEqual([...got].sort(), want.sort());
  assert.equal(new Set(got).size, got.length);
});

function fakeHome(version, testExit) {
  const home = mkdtempSync(join(tmpdir(), 'nodeopt-'));
  if (version === null) return home;
  const bin = join(home, BIN_REL);
  mkdirSync(dirname(bin), { recursive: true });
  writeFileSync(
    bin,
    `#!/bin/sh\nif [ "$1" = "--version" ]; then echo ${version}; exit 0; fi\nif [ "$1" = "--test" ]; then echo FAKE-TEST-OUTPUT; exit ${testExit}; fi\nexit 9\n`,
  );
  chmodSync(bin, 0o755);
  return home;
}

for (const row of specRows('interview-minors', 'AC-16')) {
  test(`interview-minors AC-16.${row.ex}: runNode24Test`, () => {
    const binCol = row['binário em `<home>/.nvm/versions/node/v24.18.0/bin/node`'];
    const homeCol = row['`home`'];
    const code = Number(unfence(row['esperado: `code`']));
    const ver = /`--version` → `(v[\d.]+)`/.exec(binCol);
    const testExit = /`--test` sai `(\d)`/.exec(binCol);
    let home;
    if (homeCol === 'diretório temporário') home = fakeHome(ver ? ver[1] : null, testExit ? testExit[1] : 0);
    else if (unfence(homeCol) === '""') home = '';
    else home = undefined;
    const res = runNode24Test(home === undefined ? { root: ROOT } : { home, root: ROOT });
    assert.equal(res.code, code);
    const cites = row['esperado: `output` cita'];
    if (cites.startsWith('a saída')) assert.match(res.output, /FAKE-TEST-OUTPUT/);
    else assert.ok(res.output.includes(BIN_REL));
    if (cites.includes('v24.17.0')) assert.ok(res.output.includes('v24.17.0'));
  });
}

test('interview-minors AC-16: the gate CLI exits 1 and cites the path when HOME has no binary', () => {
  const home = mkdtempSync(join(tmpdir(), 'nodeopt-'));
  const r = spawnSync(process.execPath, [join(HERE, 'node-options.mjs'), 'gate'], {
    cwd: ROOT,
    env: { ...process.env, HOME: home },
    encoding: 'utf8',
  });
  assert.equal(r.status, 1);
  assert.ok((r.stdout + r.stderr).includes(BIN_REL));
});
