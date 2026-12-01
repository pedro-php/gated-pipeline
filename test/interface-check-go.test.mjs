// Fix gate-go-spec-rows — repoSearch reads .go from the disk (AC-10).
// Rows come from the approved spec. Run: node --test .claude/hooks/interface-check-go.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { checkInterface, parseInterface, repoSearch } from './interface-check.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');

// Shaped like loadPackages(root).entries for these two packages.
const REGISTRY = [
  { dir: 'server', kind: 'app', searchDirs: ['src', 'test', 'prisma'], searchHtml: false },
  { dir: 'gateway-go', kind: 'submodule', searchDirs: ['cmd', 'pkg'], searchHtml: false },
];

const ticks = (cell) => [...cell.matchAll(/`([^`]*)`/g)].map((m) => m[1]);

for (const row of specRows('gate-go-spec-rows', 'AC-10')) {
  test(`AC-10.${row.ex}: ${row['linha da Interface']} · ${row['onde o nome aparece']}`, () => {
    const root = mkdtempSync(join(tmpdir(), 'iface-go-'));
    try {
      const kind = row['linha da Interface'].split(' ')[0];
      const name = ticks(row['linha da Interface'])[0];
      const where = row['onde o nome aparece'];
      if (where !== 'em lugar nenhum') {
        const t = ticks(where);
        const file = t[t.length - 1];
        const word = t.length > 1 ? t[0] : name;
        const text = where.includes('comentário') ? `// ${word}\npackage main\n` : file.endsWith('.go') ? `package a\n\nfunc ${word}() {}\n` : `export const ${word} = 1;\n`;
        mkdirSync(dirname(join(root, file)), { recursive: true });
        writeFileSync(join(root, file), text);
      }
      mkdirSync(join(root, 'server', 'src'), { recursive: true });
      writeFileSync(join(root, 'server', 'src', 'other.ts'), 'export const Other = 1;\n');
      const entries = parseInterface(`## Interface\n- ${kind}: \`${name}\`\n`);
      const res = checkInterface(entries, repoSearch(root, REGISTRY));
      if (row['esperado'] === 'aceita') {
        assert.deepEqual(res.problems, []);
        assert.equal(res.ok, true);
      } else {
        assert.equal(res.ok, false);
        assert.deepEqual(
          res.problems.map((p) => p.reason),
          [ticks(row['esperado'])[0]],
        );
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
}
