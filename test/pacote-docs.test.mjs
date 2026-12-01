// Fix hooks-pacote-contracts — the protocol, agents, skills and docs describe
// packages/<nome>/ (AC-23), settings.json allows the package's lint /
// typecheck / build (AC-24), and the hook modules keep the package knowledge
// in the one registry (R-1) and run no shell (R-6).
// Run: node --test .claude/hooks/pacote-docs.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadPackages } from './packages.mjs';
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

// The part of a file a row's `trecho` names.
function excerpt(text, trecho) {
  const lines = text.split('\n');
  const until = (start, stop) => {
    if (start < 0) return '';
    const end = lines.findIndex((l, i) => i > start && stop(l));
    return lines.slice(start, end < 0 ? undefined : end).join('\n');
  };
  if (/lista de pacotes do topo/.test(trecho)) return until(0, (l) => /^## /.test(l));
  const quoted = /"([^"]+)"/.exec(trecho)?.[1]?.replaceAll('`', '');
  if (quoted && quoted.startsWith('## ')) return lines.filter((l) => l.replaceAll('`', '').includes(quoted) && /existente/.test(l)).join('\n');
  if (quoted) return until(lines.findIndex((l) => l.replaceAll('`', '').includes(quoted)), (l) => /^#{1,6} /.test(l));
  const step = /passo (\d+)/.exec(trecho);
  if (step) return until(lines.findIndex((l) => l.startsWith(`${step[1]}. `)), (l) => /^\d+\. /.test(l) || /^#{1,6} /.test(l));
  const row = /linha `([^`]+)`/.exec(trecho);
  if (row) return lines.filter((l) => /^\|/.test(l) && l.split('|')[1]?.trim() === row[1]).join('\n');
  return text;
}

// ------------------------------------------------------------------- AC-23

// Files renamed after hooks-pacote-contracts' rows were approved (the rows are
// frozen): the OKF bundle rooted at docs/ (item docs-open-knowledge-format)
// renamed docs/knowledge/INDEX.md to docs/knowledge/index.md. Same file, same
// content — only the path read changes; the excerpt assertion is unchanged.
const RENAMED = { 'docs/knowledge/INDEX.md': 'docs/knowledge/index.md' };
const current = (rel) => RENAMED[rel] ?? rel;

// Feature token-diet (AC-9) moved the text of pipeline.md and gate.md word
// for word into the protocol slices: a row naming either file reads the whole
// protocol (`protocolText`); the excerpt and its assertions are unchanged.
const PROTOCOL_FILES = ['.claude/skills/_pipeline/pipeline.md', '.claude/skills/_pipeline/gate.md'];
const readSource = (rel) => (PROTOCOL_FILES.includes(rel) ? protocolText(REPO) : readRepo(rel));

// Item pipeline-essencial AC-7 cut the protocol slices and turned the card
// docs/knowledge/pipeline.md into a summary (<= 2,000 words). Four rows of this
// older table pinned wording the cut removed while the rule itself stayed
// (`## Inventário de regras` of docs/features/2026-11-16-pipeline-essencial.md
// marks the rules `presente`). Each is read where the rule lives now:
// - d: the gate's per-package commands, now in stages/mechanic-checklist.md as
//   the scripts each package runs (`npm` by argv), not one literal npm line.
// - e: the socket typecheck command, now in stages/validation-judges.md
//   › "Validation scopes" (same expected text as the row).
// - i: the socket risk axis of a package's live-events folder, gone from the
//   card's axis table; it lives in conventions-packages.md › "Código (src/)",
//   anchored at the package's `src/`.
// - l: the package name rule, gone from the card; it lives in
//   stages/mechanic-checklist.md › "Commands, by scope" (same expected text).
const MECHANIC = '.claude/skills/_pipeline/stages/mechanic-checklist.md';
const MOVED = {
  d: { file: MECHANIC, trecho: '"Commands, by scope"', names: ['packages/<nome>', '`lint`', '`build`', '`test`', '`typecheck`', '`npm`'] },
  e: { file: '.claude/skills/_pipeline/stages/validation-judges.md', trecho: '"Validation scopes"' },
  i: { file: 'docs/knowledge/conventions-packages.md', trecho: '"Código (`src/`)"', names: ['`src/live-events/**` → `socket`', 'ancorado na raiz do `src/`'] },
  l: { file: MECHANIC, trecho: '"Commands, by scope"' },
};

const AC23 = specRows('hooks-pacote-contracts', 'AC-23');
for (const row of AC23) {
  test(`AC-23.${row.ex}: ${row.arquivo} › ${row.trecho} contains ${row['esperado: contém']}`, () => {
    const moved = MOVED[row.ex];
    const file = moved?.file ?? current(code(row.arquivo));
    const trecho = moved?.trecho ?? row.trecho;
    const part = excerpt(readSource(file), trecho);
    assert.ok(part.trim().length > 0, `${trecho} found in ${file}`);
    for (const name of moved?.names ?? [code(row['esperado: contém'])]) {
      assert.ok(part.includes(name), `${trecho} in ${file} names ${name}`);
    }
  });
}

// ------------------------------------------------------------------- AC-24

const AC24 = specRows('hooks-pacote-contracts', 'AC-24');
for (const row of AC24) {
  test(`AC-24.${row.ex}: ${row.entrada} appears ${row['esperado: ocorrências em `permissions.allow`']} time(s) in permissions.allow`, () => {
    const allow = JSON.parse(readRepo('.claude/settings.json')).permissions?.allow ?? [];
    const entry = code(row.entrada);
    assert.equal(allow.filter((a) => a === entry).length, Number(code(row['esperado: ocorrências em `permissions.allow`'])));
  });
}

// ------------------------------------------------------------------ R-1, R-6

// The hook modules of R-1: every .claude/hooks/*.mjs but the tests, the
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

// Item gate-roda-go-submodulo AC-1 adds the static registry entry
// `gateway-go` (its row a names the package): it is an app like the four
// others, so the offender scan below counts it too. Item mobile-expo-fundacao
// AC-1 adds the app `mobile` (row p), policed by the same scan.
const GO_APP = code(specRows('gate-roda-go-submodulo', 'AC-1').find((r) => r.ex === 'a')['esperado: pacote']);

test('R-1: no hook module but packages.mjs names more than one app as a path, a regex alternative or a whole string, nor a packages/<name> path', () => {
  const apps = loadPackages(REPO)
    .entries.map((e) => e.id)
    .filter((id) => !id.startsWith('packages/'));
  assert.deepEqual([...apps].sort(), [GO_APP, 'frontend', 'landing', 'mobile', 'server', 'socket'].sort(), 'the registry declares the five apps and the gateway-go entry');
  const offenders = [];
  for (const f of R1_MODULES) {
    const c = uncommented(f);
    const forms = (a) => [`${a}/`, `${a}\\/`, `${a}|`, `|${a}`, `"${a}"`, `'${a}'`, `\`${a}\``];
    const named = apps.filter((a) => forms(a).some((t) => c.includes(t)));
    if (named.length > 1) offenders.push(`${f}: names ${named.join(', ')}`);
    const pkgPath = /packages\/[A-Za-z]/.exec(c);
    if (pkgPath) offenders.push(`${f}: names a packages/<name> path`);
  }
  assert.deepEqual(offenders, []);
});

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
