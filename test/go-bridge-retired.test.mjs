// Fix gate-go-spec-rows — the SPEC_ROWS_JSON bridge is retired (AC-9).
// Rows come from the approved spec. Run: node --test .claude/hooks/go-bridge-retired.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { runnerProblemsOf } from './spec-rows.mjs';

const require = createRequire(import.meta.url);
const { specRows } = require('../../spec-rows/load.cjs');
const ROOT = fileURLToPath(new URL('../../', import.meta.url));

// Backtick-quoted tokens of a cell, in order.
const ticks = (cell) => [...cell.matchAll(/`([^`]+)`/g)].map((m) => m[1]);

function walk(dir) {
  const out = [];
  if (!existsSync(dir)) return out;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(p));
    else out.push(p);
  }
  return out;
}
const rel = (p) => relative(ROOT, p).split(sep).join('/');
const read = (p) => readFileSync(p, 'utf8');
const goFiles = (dir) => walk(join(ROOT, dir)).filter((p) => p.endsWith('.go'));
const testFiles = (dir) => goFiles(dir).filter((p) => p.endsWith('_test.go'));

// The files rows i and j name: the 8 tagged test files of gateway-go/pkg when
// gate-go-spec-rows was approved ("hoje" in row i = the fork tree at bd3e33c) —
// the 7 table runners plus fixture_r2_test.go. Pinned by name, so a tagged file
// added by a later item does not change the set these rows were written for.
const ROW_I_FILES = [
  'gateway-go/pkg/config/logpool_specrows_test.go',
  'gateway-go/pkg/events/rabbitmq/callwebhook_specrows_test.go',
  'gateway-go/pkg/events/routing/fixture_r2_test.go',
  'gateway-go/pkg/events/routing/routing_specrows_test.go',
  'gateway-go/pkg/httpfetch/httpfetch_specrows_test.go',
  'gateway-go/pkg/logger/logger_specrows_test.go',
  'gateway-go/pkg/mediaqueue/mediaqueue_specrows_test.go',
  'gateway-go/pkg/gatewaylib/service/web_version_specrows_test.go',
];

// The pinned files of rows i and j; each must still exist and still be tagged.
function rowIFiles() {
  const tagged = new Set(taggedTests('gateway-go/pkg').map(rel));
  for (const f of ROW_I_FILES) {
    assert.ok(existsSync(join(ROOT, f)), `${f} is missing`);
    assert.ok(tagged.has(f), `${f} has no //go:build specrows line before package`);
  }
  return ROW_I_FILES.map((f) => join(ROOT, f));
}

// Test files of pkg with a `//go:build specrows` line before `package`, outside
// the helper package's own tests (every tagged runner; row d searches them all).
function taggedTests(dir) {
  return testFiles(dir).filter((p) => {
    if (rel(p).includes('/internal/specrows/')) return false;
    const head = read(p).split('\n');
    const pkgAt = head.findIndex((l) => l.startsWith('package '));
    return head.slice(0, pkgAt < 0 ? head.length : pkgAt).some((l) => l.trim() === '//go:build specrows');
  });
}

const count = (text, needle) => text.split(needle).length - 1;
const rows = specRows('gate-go-spec-rows', 'AC-9');
const byEx = (ex) => rows.find((r) => r.ex === ex);
const cellOf = (ex) => byEx(ex)['o que se confere'];

// The AC numbers listed in row d's "(números 1, 2, ... e 31 do slug `…`)".
function acNumbers() {
  const list = cellOf('d').match(/números ([^`]*?) do slug/)[1];
  return [...list.matchAll(/\d+/g)].map((m) => Number(m[0]));
}
const slugOfD = () => ticks(cellOf('d'))[0];

for (const row of rows) {
  const cell = row['o que se confere'];
  const want = row['esperado'];
  test(`AC-9.${row.ex}: ${cell}`, () => {
    const t = ticks(cell);
    switch (row.ex) {
      case 'a':
        assert.equal(want, 'ausente');
        assert.equal(existsSync(join(ROOT, t[0])), false, `${t[0]} still exists`);
        break;
      case 'b':
      case 'c': {
        let total = 0;
        for (const d of [t[1], t[2]]) for (const f of goFiles(d)) total += count(read(f), t[0]);
        assert.equal(total, Number(want), `${t[0]} occurrences in ${t[1]} and ${t[2]}`);
        break;
      }
      case 'd': {
        const acs = acNumbers();
        assert.equal(acs.length, Number(cell.match(/(\d+) ACs/)[1]));
        const texts = taggedTests('gateway-go/pkg').map(read);
        const shape = ticks(want)[2];
        for (const n of acs) {
          const call = shape.replace('<o AC>', `"AC-${n}"`);
          assert.ok(texts.some((x) => x.includes(call)), `no tagged *_test.go calls ${call}`);
        }
        break;
      }
      case 'e': {
        assert.equal(want, 'nenhum problema');
        const slug = slugOfD();
        const json = JSON.parse(read(join(ROOT, 'spec-rows', `${slug}.json`)));
        const tables = acNumbers().map((n) => {
          const entry = json.acs[`AC-${n}`];
          return { ac: `AC-${n}`, columns: entry.columns ?? Object.keys(entry.rows[0]) };
        });
        const files = testFiles('gateway-go/pkg').map((p) => ({ file: rel(p), text: read(p) }));
        const res = runnerProblemsOf(files, tables, slug);
        assert.deepEqual(res.problems, []);
        assert.equal(res.ok, true);
        break;
      }
      case 'f': {
        const text = read(join(ROOT, t[0]));
        const [has, no] = ticks(want);
        assert.ok(text.includes(has), `missing ${has}`);
        assert.equal(text.includes(no), false, `${no} still present`);
        break;
      }
      case 'g': {
        const all = goFiles('gateway-go/pkg').map(read).join('\n');
        for (const name of t) assert.match(all, new RegExp(`func ${name}\\(`), `${name} not declared`);
        break;
      }
      case 'h': {
        const text = read(join(ROOT, t[t.length - 1]));
        for (const name of t.slice(0, -1)) {
          const [recv, method] = name.includes('.') ? name.split('.') : [null, name];
          const re = recv
            ? new RegExp(`func\\s*\\([^)]*\\b${recv}\\)\\s*${method}\\b`)
            : new RegExp(`func\\s+${method}\\b`);
          assert.match(text, re, `${name} not declared`);
        }
        break;
      }
      case 'i': {
        const files = rowIFiles();
        assert.equal(files.length, Number(cell.match(/(\d+) arquivos/)[1]), 'tagged test files');
        for (const f of files) assert.equal(read(f).split('\n')[0], ticks(want)[0], rel(f));
        break;
      }
      case 'j': {
        const files = rowIFiles();
        assert.equal(files.length, Number(cellOf('i').match(/(\d+) arquivos/)[1]));
        let total = 0;
        for (const f of files) total += count(read(f), t[0]);
        assert.equal(total, Number(want));
        break;
      }
      default:
        assert.fail(`row ${row.ex} has no interpretation`);
    }
  });
}
