// Hotfix stryker-jest-per-file, findings of the depth judge: the path Stryker
// really takes (the map keyed by the parent pid, the plugin factory failing
// where the stock runner cannot be loaded) is pinned.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/stryker-jest-per-file.depth.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { mapPath } from './stryker-jest-per-file.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const MODULE = join(HERE, 'stryker-jest-per-file.mjs');

const temps = [];
after(() => temps.forEach((d) => rmSync(d, { recursive: true, force: true })));
const dir = () => {
  const d = mkdtempSync(join(tmpdir(), 'gate-jest-depth-'));
  temps.push(d);
  return d;
};

test('the default map of a runner process is the one keyed by its PARENT pid (the Stryker main process)', () => {
  assert.equal(mapPath({}), join(tmpdir(), `gate-jest-map-${process.ppid}.json`));
  assert.notEqual(mapPath({}), mapPath({}, process.pid));
});

// Runs `src` as an ES module in a child whose cwd is `cwd`, GATE_JEST_MAP = `map`.
function child(src, cwd, map) {
  const env = { ...process.env, GATE_JEST_MAP: map };
  delete env.NODE_TEST_CONTEXT;
  return spawnSync(process.execPath, ['--input-type=module', '-e', src], { cwd, encoding: 'utf8', env });
}

test('where the stock Jest runner cannot be loaded the factory fails naming the runner and the directory', () => {
  const cwd = dir();
  const src = `
const { strykerPlugins } = await import(${JSON.stringify(pathToFileURL(MODULE).href)});
try {
  strykerPlugins[0].factory({ injectFunction() { return {}; } });
  process.stdout.write('no error');
} catch (e) {
  process.stdout.write(e.message);
}
`;
  const r = child(src, cwd, join(cwd, 'map.json'));
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^gate-jest: cannot load @stryker-mutator\/jest-runner from /);
  assert.ok(r.stdout.includes(cwd));
});
