// Feature docs-open-knowledge-format — the files the script owns (generated
// index.md and the root log.md) are rewritten whole on every run, frontmatter
// included ("Arquivos do script"), so a merge conflict in one of them is
// resolved by re-running the script (the procedure of AC-29) instead of being
// reported as `invalid` and left broken.
// Run: node --test .claude/hooks/okf-generated.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { check, drop, fmOf, get, migrate, put, tmpBundle } from './okf-kit.test.mjs';

const ITEM = 'features/2026-01-01-a.md';

async function withBundle(fn) {
  const { base, root } = tmpBundle();
  try {
    return await fn(root);
  } finally {
    drop(base);
  }
}

// A merge conflict inside the frontmatter of a migrated file.
function conflicted(text) {
  return text.replace(
    /^timestamp: (.*)$/m,
    '<<<<<<< HEAD\ntimestamp: $1\n=======\ntimestamp: 2027-01-01T00:00:00Z\n>>>>>>> outro',
  );
}

test('AC-10: a generated index.md whose frontmatter holds a merge conflict is regenerated, not reported invalid', () =>
  withBundle(async (root) => {
    put(root, ITEM, '# Feature: A\n\n- **Date:** 2026-01-01\n\nTexto.\n');
    await migrate(root);
    const clean = get(root, 'features/index.md');
    put(root, 'features/index.md', conflicted(clean));
    const res = await migrate(root);
    assert.deepEqual(res.invalid, []);
    assert.equal(get(root, 'features/index.md'), clean);
    assert.deepEqual((await check(root)).errors, []);
  }));

test('AC-12: a root log.md whose block never closes is regenerated, not reported invalid', () =>
  withBundle(async (root) => {
    put(root, ITEM, '# Feature: A\n\n- **Date:** 2026-01-01\n\nTexto.\n');
    await migrate(root);
    const clean = get(root, 'log.md');
    put(root, 'log.md', `---\ntitle: "Log"\n# escrito à mão\n`);
    const res = await migrate(root);
    assert.deepEqual(res.invalid, []);
    assert.equal(get(root, 'log.md'), clean);
    assert.equal(fmOf(root, 'log.md').data.type, 'Guide');
  }));

test('AC-10: a curated index.md (no marker) with a broken block stays untouched and is reported invalid', () =>
  withBundle(async (root) => {
    put(root, ITEM, '# Feature: A\n\nTexto.\n');
    // Its block never closes: the `# Curado` line sits where `---` should be.
    const curated = '---\ntype: Index\ntitle: "Curado"\n# Curado\n';
    put(root, 'features/index.md', curated);
    const res = await migrate(root);
    assert.deepEqual(res.invalid.map((e) => e.file), ['features/index.md']);
    assert.equal(get(root, 'features/index.md'), curated);
  }));
