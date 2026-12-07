// The Go fork comes from gated.config.json: the package with `kind:
// "submodule"` and `runner: "go"`, its `dir` (default its id) and the
// `nestedModules` under it. No such package, no path is the fork's.
// Run: node --test .claude/hooks/go-fork-config.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { goForkOf, goPackagesOf } from './packages.mjs';
import { checkConfig, revive } from './config.mjs';
import { classifyPath } from './state.mjs';

const GO = { id: 'engine-go', kind: 'submodule', runner: 'go', commands: { lint: null, build: null, typecheck: null, test: null }, testFile: { regex: '_test\\.go$' }, postMerge: [] };

function project(packages) {
  const root = mkdtempSync(join(tmpdir(), 'go-fork-'));
  writeFileSync(join(root, 'gated.config.json'), JSON.stringify({ packages }));
  return root;
}

test('goForkOf: the submodule Go package, its dir defaulting to its id, nestedModules defaulting to []', () => {
  assert.equal(goForkOf([]), null);
  assert.equal(goForkOf([{ ...GO, kind: 'app' }]), null);
  assert.deepEqual(goForkOf([GO]), { dir: 'engine-go', nested: [] });
  assert.deepEqual(goForkOf([{ ...GO, dir: 'vendor/engine', nestedModules: ['lib'] }]), { dir: 'vendor/engine', nested: ['lib'] });
});

test('classifyPath follows the configured fork dir and its nested modules', () => {
  const root = project([{ ...GO, nestedModules: ['engine-lib'] }]);
  assert.equal(classifyPath(root, 'engine-go/pkg/a/x.go'), 'src');
  assert.equal(classifyPath(root, 'engine-go/pkg/a/x_test.go'), 'test');
  assert.equal(classifyPath(root, 'engine-go/engine-lib/pkg/y_test.go'), 'other');
  assert.equal(classifyPath(root, 'engine-go'), 'other');
  // gateway-go is nothing special when the config does not name it.
  assert.notEqual(classifyPath(root, 'gateway-go/pkg/a/x_test.go'), 'test');
});

test('goPackagesOf reads the configured fork; a project with none has no Go packages', () => {
  const root = project([GO]);
  mkdirSync(join(root, 'engine-go', 'pkg', 'a'), { recursive: true });
  writeFileSync(join(root, 'engine-go', 'pkg', 'a', 'x.go'), 'package a\n');
  assert.deepEqual(goPackagesOf(['engine-go/pkg/a/x.go', 'gateway-go/pkg/a/x.go'], { root }), ['pkg/a']);
  assert.deepEqual(goPackagesOf(['engine-go/pkg/a/x.go'], { root: project([]) }), []);
});

test('config check refuses a nestedModules that is not a list of texts', () => {
  assert.deepEqual(checkConfig(revive({ packages: [{ ...GO, nestedModules: ['lib'] }] })), []);
  assert.deepEqual(checkConfig(revive({ packages: [{ ...GO, nestedModules: 'lib' }] })), ['packages[0].nestedModules: expected a list of texts']);
});
