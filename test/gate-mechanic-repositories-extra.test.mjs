// Fix a1-a2-follow-ups — AC-2, the cases the example table leaves implicit:
// only a real specifier is dropped. A `from` inside a string is text, not the
// keyword; a template whose interpolation reads `prisma.` keeps its code; and
// access after a dynamic import on the same line is still flagged.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/gate-mechanic-repositories-extra.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { conventionGreps } from './gate-mechanic.mjs';

const FILE = 'server/src/x/x.module.ts';
const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

function flagged(line) {
  const root = mkdtempSync(join(tmpdir(), 'cg-repos-x-'));
  temps.push(root);
  mkdirSync(dirname(join(root, FILE)), { recursive: true });
  writeFileSync(join(root, FILE), `${line}\n`);
  return conventionGreps({ root, files: [FILE], doc: '', tests: [], added: [] }).repositories.includes(`${FILE}:1`);
}

test("AC-2: a 'from' inside a string is not the keyword — the access after it is flagged", () => {
  assert.equal(flagged("log('from', this.prisma.user.count(), 'x');"), true);
});

test('AC-2: a template specifier with an interpolation keeps its code — prisma. in it is flagged', () => {
  assert.equal(flagged('const m = require(`${this.prisma.user.name}`);'), true);
});

test('AC-2: access after a dynamic import on the same line is flagged', () => {
  assert.equal(flagged("await import('../prisma/prisma.module').then(() => this.prisma.user.count());"), true);
});

test('AC-2: double-quoted and template specifiers are dropped too', () => {
  assert.equal(flagged('export * from "../prisma/prisma.module";'), false);
  assert.equal(flagged('const m = await import(`../prisma/prisma.module`);'), false);
});
