import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { runAsMain } from './run-as-main.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const strip = (c) => String(c).replace(/`/g, '');

function fixtureD() {
  const D = mkdtempSync(join(tmpdir(), 'hfm-'));
  mkdirSync(join(D, 'real'));
  writeFileSync(join(D, 'real/h.mjs'), 'export {};\n');
  writeFileSync(join(D, 'real/other.mjs'), 'export {};\n');
  symlinkSync(join(D, 'real'), join(D, 'link'), 'dir');
  symlinkSync(join(D, 'real/gone.mjs'), join(D, 'loose.mjs'));
  return D;
}

const ARGV = {
  a: (D) => join(D, 'link/h.mjs'),
  b: (D) => join(D, 'real/h.mjs'),
  c: (D) => join(D, 'real/other.mjs'),
  d: () => undefined,
  e: (D) => join(D, 'real/does-not-exist.mjs'),
  f: () => '',
  g: (D) => join(D, 'loose.mjs'),
  h: (D) => join(D, 'real'),
};

for (const row of specRows('hooks-followups', 'AC-4')) {
  test(`hooks-followups AC-4.${row.ex}: runAsMain(${row.argv1}) is ${row['expected']}`, () => {
    const D = fixtureD();
    const url = pathToFileURL(join(D, 'real/h.mjs')).href;
    const want = strip(row['expected']) === 'true';
    assert.equal(runAsMain(ARGV[row.ex](D), url), want);
  });
}

const DOC = `# Fix: Fixture

## Specifications

**Goal:** fixture.

- [ ] **AC-1** — does something · **Failure:** nothing.

  | ex | input | expected |
  |---|---|---|
  | a | \`x\` | \`y\` |

## Rules
- **R-1** — always.
`;

function run(path, args = []) {
  const r = spawnSync(process.execPath, [path, ...args], { cwd: ROOT, encoding: 'utf8' });
  return { stdout: r.stdout, stderr: r.stderr, status: r.status };
}

function linkToRoot() {
  const H = mkdtempSync(join(tmpdir(), 'hfm-l-'));
  const L = join(H, 'L');
  symlinkSync(realpathSync(ROOT), L, 'dir');
  return L;
}

for (const row of specRows('hooks-followups', 'AC-5')) {
  test(`hooks-followups AC-5.${row.ex}: ${row['expected'].slice(0, 40)} / ${row.command}`, () => {
    const L = linkToRoot();
    if (row.ex === 'a') {
      const F = join(mkdtempSync(join(tmpdir(), 'hfm-f-')), 'doc.md');
      writeFileSync(F, DOC);
      const viaLink = run(join(L, '.claude/hooks/spec-extract.mjs'), [F]);
      const viaReal = run(join(realpathSync(ROOT), '.claude/hooks/spec-extract.mjs'), [F]);
      assert.notEqual(viaReal.stdout.trim(), '', 'control: the real path prints');
      assert.notEqual(viaLink.stdout.trim(), '', 'the link run printed nothing');
      assert.equal(viaLink.stdout, viaReal.stdout);
      assert.equal(viaLink.status, viaReal.status);
    } else {
      const r = run(join(L, '.claude/hooks/run-as-main.mjs'));
      assert.equal(r.status, 0, r.stderr);
      assert.equal(r.stdout, '');
    }
  });
}
