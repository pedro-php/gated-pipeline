// Item mobile-expo-fundacao — Stryker must really run on the mobile app (cheap
// guards for the defects that broke the dry run). Run:
// node --test .claude/hooks/mobile-stryker-real.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const MOBILE = join(REPO, 'mobile');
const mobileRequire = createRequire(join(MOBILE, 'package.json'));

test('mobile jest config uses testRegex, not testMatch (Stryker injects testRegex)', () => {
  const config = mobileRequire('./jest.config.js');
  assert.equal(config.testMatch, undefined);
  assert.equal(typeof config.testRegex, 'string');
});

test('mobile jest config names the jest-expo environment so Stryker wraps it, not plain node', () => {
  const config = mobileRequire('./jest.config.js');
  assert.equal(config.testEnvironment, mobileRequire.resolve('jest-expo/src/preset/nativeEnvironment.js'));
});

test('hoisted jest-environment-node has the same major as jest', () => {
  const major = (v) => v.split('.')[0];
  const env = JSON.parse(readFileSync(mobileRequire.resolve('jest-environment-node/package.json'), 'utf8'));
  const jest = JSON.parse(readFileSync(mobileRequire.resolve('jest/package.json'), 'utf8'));
  assert.equal(major(env.version), major(jest.version));
});
