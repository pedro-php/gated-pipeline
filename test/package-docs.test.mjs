// Fix hooks-package-contracts — the protocol, agents, skills and docs describe
// packages/<name>/ (AC-23), settings.json allows the package's lint /
// typecheck / build (AC-24), and the hook modules keep the package knowledge
// out of a shell (R-6).
// Run: node --test .claude/hooks/package-docs.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { protocolText } from './protocol-slices.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
const HOOKS = dirname(fileURLToPath(import.meta.url));
const REPO = join(HOOKS, '..', '..');

const spans = (s) => [...String(s).matchAll(/`([^`]*)`/g)].map((m) => m[1]);
const code = (s) => spans(s)[0] ?? String(s).trim();

function readRepo(rel) {
  assert.equal(existsSync(join(REPO, rel)), true, `${rel} exists`);
  return readFileSync(join(REPO, rel), 'utf8');
}

// The part of a file a row's `excerpt` names.
function excerpt(text, spot) {
  const lines = text.split('\n');
  const until = (start, stop) => {
    if (start < 0) return '';
    const end = lines.findIndex((l, i) => i > start && stop(l));
    return lines.slice(start, end < 0 ? undefined : end).join('\n');
  };
  const quoted = /"([^"]+)"/.exec(spot)?.[1]?.replaceAll('`', '');
  if (quoted && quoted.startsWith('## ')) return lines.filter((l) => l.replaceAll('`', '').includes(quoted) && /existing/.test(l)).join('\n');
  if (quoted) return until(lines.findIndex((l) => l.replaceAll('`', '').includes(quoted)), (l) => /^#{1,6} /.test(l));
  const step = /step (\d+)/.exec(spot);
  if (step) return until(lines.findIndex((l) => l.startsWith(`${step[1]}. `)), (l) => /^\d+\. /.test(l) || /^#{1,6} /.test(l));
  return text;
}

// ------------------------------------------------------------------- AC-23

// Feature token-diet (AC-9) moved the text of pipeline.md and gate.md word
// for word into the protocol slices: a row naming either file reads the whole
// protocol (`protocolText`); the excerpt and its assertions are unchanged.
const PROTOCOL_FILES = ['.claude/skills/_pipeline/pipeline.md', '.claude/skills/_pipeline/gate.md'];
const readSource = (rel) => (PROTOCOL_FILES.includes(rel) ? protocolText(REPO) : readRepo(rel));

// Item pipeline-essentials AC-7 cut the protocol slices. Three rows of this
// older table pinned wording the cut removed while the rule itself stayed.
// Each is read where the rule lives now:
// - d: the gate's per-package commands, now in stages/mechanic-checklist.md as
//   the scripts each package runs (`npm` by argv), not one literal npm line.
// - e: the socket typecheck command, now in stages/validation-judges.md
//   › "Validation scopes" (same expected text as the row).
// - l: the package name rule, now in stages/mechanic-checklist.md
//   › "Commands, by scope" (same expected text).
// Rows a, i, j and k read the source repository's own docs and are not run.
const MECHANIC = '.claude/skills/_pipeline/stages/mechanic-checklist.md';
const MOVED = {
  d: { file: MECHANIC, spot: '"Commands, by scope"', names: ['packages/<name>', '`lint`', '`build`', '`test`', '`typecheck`', '`npm`'] },
  e: { file: '.claude/skills/_pipeline/stages/validation-judges.md', spot: '"Validation scopes"' },
  l: { file: MECHANIC, spot: '"Commands, by scope"' },
};
const NOT_RUN = new Set(['a', 'i', 'j', 'k']);

const AC23 = specRows('hooks-package-contracts', 'AC-23').filter((r) => !NOT_RUN.has(r.ex));
for (const row of AC23) {
  test(`AC-23.${row.ex}: ${row.file} › ${row.excerpt} contains ${row['expected: contains']}`, () => {
    const moved = MOVED[row.ex];
    const file = moved?.file ?? code(row.file);
    const spot = moved?.spot ?? row.excerpt;
    const part = excerpt(readSource(file), spot);
    assert.ok(part.trim().length > 0, `${spot} found in ${file}`);
    for (const name of moved?.names ?? [code(row['expected: contains'])]) {
      assert.ok(part.includes(name), `${spot} in ${file} names ${name}`);
    }
  });
}

// ------------------------------------------------------------------- AC-24

const AC24 = specRows('hooks-package-contracts', 'AC-24');
for (const row of AC24) {
  test(`AC-24.${row.ex}: ${row.input} appears ${row['expected: occurrences in `permissions.allow`']} time(s) in permissions.allow`, () => {
    const allow = JSON.parse(readRepo('.claude/settings.json')).permissions?.allow ?? [];
    const entry = code(row.input);
    assert.equal(allow.filter((a) => a === entry).length, Number(code(row['expected: occurrences in `permissions.allow`'])));
  });
}

// ----------------------------------------------------------------------- R-6

// The hook modules: every .claude/hooks/*.mjs but the tests, the
// registry itself and backwards-proof.mjs (its strings are copies of code).
const R1_MODULES = readdirSync(HOOKS).filter(
  (f) => f.endsWith('.mjs') && !f.endsWith('.test.mjs') && !['packages.mjs', 'backwards-proof.mjs'].includes(f),
);
// C(h): the module without its comment lines.
const uncommented = (f) =>
  readFileSync(join(HOOKS, f), 'utf8')
    .split('\n')
    .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l))
    .join('\n');

// agent-split-token-cut AC-2: `test-output.mjs run` runs the test command with
// `bash -c`, after the AC-3 predicate has accepted it. That is the one other
// bash spawn allowed; every other module keeps the rule.
test('R-6: no hook module runs a shell; the only `bash` spawns are the fixed npm probe in packages.mjs and the predicate-checked `bash -c` of test-output.mjs (AC-2)', () => {
  const modules = [...R1_MODULES, 'packages.mjs'];
  const offenders = [];
  const bashSpawns = [];
  for (const f of modules) {
    const c = uncommented(f);
    if (c.includes('shell: true')) offenders.push(`${f}: shell: true`);
    if (c.includes('execSync(')) offenders.push(`${f}: execSync(`);
    // A bare exec( call (child_process), not a RegExp's .exec(.
    if (/(?<![\w.$])exec\(/.test(c)) offenders.push(`${f}: exec(`);
    for (const m of c.matchAll(/\b(?:spawnSync|spawn|slot\.run)\(\s*(["'])bash\1[^\n]*/g)) bashSpawns.push({ f, text: m[0] });
  }
  assert.deepEqual(offenders, []);
  assert.deepEqual(
    bashSpawns.map((b) => b.f).sort(),
    ['packages.mjs', 'test-output.mjs'],
    `one bash spawn in packages.mjs and one in test-output.mjs: ${JSON.stringify(bashSpawns.map((b) => b.f))}`,
  );
  const probe = bashSpawns.find((b) => b.f === 'packages.mjs');
  const runner = bashSpawns.find((b) => b.f === 'test-output.mjs');
  assert.match(runner.text, /^(?:spawnSync|spawn)\(\s*(["'])bash\1\s*,\s*\[\s*(["'])-c\2\s*,/, 'test-output.mjs spawns `bash -c <command>`, flag literal');
  assert.match(probe.text,/^spawnSync\(\s*(["'])bash\1\s*,\s*\[\s*(["'])-lc\2\s*,\s*(["'])command -v npm\3\s*\]/, 'the fixed probe, both arguments literal');
});
