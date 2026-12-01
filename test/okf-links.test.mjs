// Feature docs-open-knowledge-format — a relative link to the bundle root
// folder is a link to a folder of the bundle (AC-7: it becomes the folder's
// index.md), not a broken link: `posix.normalize` spells the root `.`/`./`.
// Run: node --test .claude/hooks/okf-links.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { check, drop, fmOf, migrate, put, tmpBundle } from './okf-kit.test.mjs';

test('AC-7: `../` and `..` from knowledge/ point at the root folder and become /index.md', async () => {
  const { base, root } = tmpBundle();
  try {
    put(root, 'knowledge/a.md', '# A\n\nVer [raiz](../) e [topo](..#inicio) aqui.\n');
    const res = await migrate(root);
    assert.deepEqual(res.broken, []);
    assert.ok(fmOf(root, 'knowledge/a.md').body.includes('Ver [raiz](/index.md) e [topo](/index.md#inicio) aqui.'));
    assert.deepEqual((await check(root)).errors, []);
  } finally {
    drop(base);
  }
});
