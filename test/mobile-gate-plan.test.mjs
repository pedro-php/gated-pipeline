// Item mobile-expo-fundacao, AC-5/AC-6/AC-7 — the gate planners see `mobile/`:
// planCommands (mechanic), planRuns (red-check), planMutation (gate-mutate).
// The approved example rows are the cases (specRows); cells are read by a small
// interpreter, never copied here.
// Run: node --test .claude/hooks/mobile-gate-plan.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { loadPackages } from './packages.mjs';
import { planCommands } from './gate-mechanic.mjs';
import { planRuns } from './red-check.mjs';
import { planMutation } from './gate-mutate.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SLUG = 'mobile-expo-fundacao';

const spans = (s) => [...String(s).matchAll(/`([^`]*)`/g)].map((m) => m[1]);
const code = (s) => spans(s)[0] ?? String(s).trim();
function splitTop(text, seps) {
  const out = [];
  let cur = '';
  let inCode = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '`') inCode = !inCode;
    const sep = !inCode && seps.find((s) => text.startsWith(s, i));
    if (sep) {
      out.push(cur);
      cur = '';
      i += sep.length - 1;
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out.map((s) => s.trim()).filter(Boolean);
}

const repoRegistry = () => loadPackages(REPO).entries;
const mobileEntry = (registry = repoRegistry()) => {
  const e = registry.find((x) => x.id === 'mobile');
  assert.ok(e, `the registry has a mobile entry: ${JSON.stringify(registry.map((x) => x.id))}`);
  return e;
};
const MOBILE_CMD = /--prefix mobile(\s|$)/;
const LANDING_CMD = /--prefix landing(\s|$)/;

// ------------------------------------------------------------------- AC-5

const WANT5 = 'esperado: comandos do mobile';
const filesOf = (cell) => (cell.trim() === '—' ? [] : spans(cell).map((s) => (s.endsWith('/') ? `${s}card.md` : s)));

for (const row of specRows('mobile-expo-fundacao', 'AC-5')) {
  test(`AC-5.${row.ex}: planCommands packages ${row.packages} scope ${row.scope} tests ${row.tests} files ${row.arquivos} → ${row[WANT5]}`, () => {
    const registry = repoRegistry();
    const mobile = mobileEntry(registry);
    const tests = filesOf(row.tests);
    const files = [...tests, ...filesOf(row.arquivos)];
    const plan = planCommands({ packages: spans(row.packages), scope: code(row.scope), tests, files, registry });
    const cmds = plan.map((c) => c.cmd);
    const mine = cmds.filter((c) => MOBILE_CMD.test(c));
    const want = row[WANT5].trim();
    if (want === 'nenhum') {
      assert.deepEqual(mine, [], `plan: ${JSON.stringify(cmds)}`);
      return;
    }
    if (/antes dos do mobile/.test(want)) {
      const land = cmds.map((c, i) => (LANDING_CMD.test(c) ? i : -1)).filter((i) => i >= 0);
      const mob = cmds.map((c, i) => (MOBILE_CMD.test(c) ? i : -1)).filter((i) => i >= 0);
      assert.ok(land.length && mob.length, `both packages planned: ${JSON.stringify(cmds)}`);
      assert.ok(Math.max(...land) < Math.min(...mob), `landing before mobile: ${JSON.stringify(cmds)}`);
      const only = /testa só `([^`]+)`/.exec(want)[1];
      assert.deepEqual(
        mine.filter((c) => c.startsWith(mobile.commands.test)),
        [`${mobile.commands.test} -- ${only}`],
        `mobile test command: ${JSON.stringify(mine)}`,
      );
      return;
    }
    const tokens = splitTop(want, [', ']).filter((t) => t !== 'sem test');
    if (/^um só /.test(tokens[0] ?? '')) {
      // "um só `<test cmd>`": exactly one mobile test command, carrying both files.
      const testCmds = mine.filter((c) => c.startsWith(mobile.commands.test));
      assert.deepEqual(testCmds, [code(tokens[0])], `plan: ${JSON.stringify(cmds)}`);
      return;
    }
    const expected = tokens.map((t) => (t.startsWith('`') ? code(t) : mobile.commands[t]));
    assert.deepEqual(mine, expected, `plan: ${JSON.stringify(cmds)}`);
  });
}

// ------------------------------------------------------------------- AC-6

for (const row of specRows('mobile-expo-fundacao', 'AC-6')) {
  test(`AC-6.${row.ex}: planRuns(${row.arquivos}) → ${row['esperado']}`, () => {
    const registry = repoRegistry();
    mobileEntry(registry);
    const cell = row.arquivos.trim();
    const files = cell === '`[]`' ? [] : spans(cell);
    const [file] = files;
    const plan = planRuns(files, registry);
    const at = `plan: ${JSON.stringify(plan)}`;
    for (const clause of splitTop(row['esperado'], ['; ', ', '])) {
      let m;
      if ((m = /^`plan\.(\w+) = \[(.*)\]`$/.exec(clause))) {
        assert.deepEqual(plan[m[1]], m[2].split(/,\s*/), at);
      } else if ((m = /^`plan\.(\w+)` contém o arquivo$/.exec(clause))) {
        assert.ok((plan[m[1]] ?? []).includes(file), at);
      } else if (/^em plano nenhum$/.test(clause)) {
        assert.deepEqual(Object.entries(plan).filter(([, fs]) => fs.includes(file)).map(([g]) => g), [], at);
      } else if ((m = /^em `plan\.(\w+)`$/.exec(clause))) {
        assert.ok((plan[m[1]] ?? []).includes(file), at);
      } else if ((m = /^chave `(\w+)` ausente$/.exec(clause))) {
        assert.equal(plan[m[1]], undefined, at);
      } else {
        assert.fail(`unknown esperado clause: ${clause}`);
      }
    }
  });
}

// ------------------------------------------------------------------- AC-7

const COL7 = 'arquivo (classe, faixas)';
function mutationEntry(part) {
  const path = spans(part)[0];
  const paren = /\(([^)]*)\)\s*$/.exec(part)?.[1] ?? '';
  const bits = paren.split(/,\s*/).map((b) => b.trim());
  const cls = bits.find((b) => ['src', 'test', 'other', 'docs'].includes(b)) ?? 'src';
  const range = /(\d+)\s*[–-]\s*(\d+)/.exec(paren);
  const deleted = bits.includes('apagado');
  const ranges = deleted || bits.includes('sem faixas') ? [] : range ? [[Number(range[1]), Number(range[2])]] : [[1, 1]];
  return { path, class: cls, status: deleted ? 'deleted' : 'modified', ranges };
}

for (const row of specRows('mobile-expo-fundacao', 'AC-7')) {
  test(`AC-7.${row.ex}: planMutation ${row[COL7]} → ${row['esperado']}`, () => {
    const registry = repoRegistry();
    mobileEntry(registry);
    const entries = splitTop(row[COL7], [' + ']).map(mutationEntry);
    const plan = planMutation(entries, registry);
    const at = `plan: ${JSON.stringify(plan)}`;
    const want = row['esperado'].trim();
    const [only] = entries;
    let m;
    if (want === 'ignorado') {
      const planned = Object.values(plan.packages ?? {}).flat();
      assert.ok(!planned.some((x) => x.startsWith(only.path.replace(/^mobile\//, ''))), at);
      assert.deepEqual(plan.notMutated.filter((n) => n.path === only.path), [], at);
      return;
    }
    if ((m = /^`notMutated` `([^`]+)`$/.exec(want))) {
      assert.deepEqual(plan.notMutated, [{ path: only.path, reason: m[1] }], at);
      assert.deepEqual(plan.packages.mobile ?? [], [], at);
      return;
    }
    if ((m = /^`packages\.(\w+)` contém `([^`]+)`$/.exec(want))) {
      assert.ok((plan.packages[m[1]] ?? []).includes(m[2]), at);
      return;
    }
    assert.fail(`unknown esperado: ${want}`);
  });
}
