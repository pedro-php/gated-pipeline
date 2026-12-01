// Feature pipeline-exemplos-autonomia — what `.claude/settings.json` lets the
// run do without a permission prompt (AC-35), and the rule that no hook module
// is left behind unused (AC-55).
// Run: node --test .claude/hooks/auto-settings.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HOOKS = dirname(fileURLToPath(import.meta.url));
const REPO = join(HOOKS, '..', '..');
const read = (rel) => readFileSync(join(REPO, rel), 'utf8');
const settings = () => JSON.parse(read('.claude/settings.json'));

// ---------------------------------------------------------------------- AC-35

// The command list of the spec's `## Interface`, verbatim.
const ALLOWED = [
  'node .claude/hooks/wf.mjs',
  'node .claude/hooks/gate-mechanic.mjs',
  'node .claude/hooks/gate-mutate.mjs',
  'node .claude/hooks/gate-diff.mjs',
  'node .claude/hooks/gate-stats.mjs',
  'node .claude/hooks/spec-extract.mjs',
  'node .claude/hooks/spec-rows.mjs',
  'node .claude/hooks/interface-check.mjs',
  'node .claude/hooks/red-check.mjs',
  'node .claude/hooks/summary-facts.mjs',
  'node .claude/hooks/summary-page.mjs',
  'node .claude/hooks/heavy-slot.mjs',
  'node .claude/hooks/backwards-proof.mjs',
  'node .claude/hooks/merge-approved.mjs',
  // Feature agent-split-token-cut AC-4: the test-output wrapper the Bash
  // rewrite hook routes test commands through.
  'node .claude/hooks/test-output.mjs',
  // Feature night-run AC-15: the session agent runs `status` without a
  // permission prompt.
  'node .claude/hooks/night-run.mjs',
  // Fix stage-runner-sem-espera-longa AC-4.b: the token report runs without a
  // permission prompt.
  'node .claude/hooks/token-report.mjs',
  'node --test .claude/hooks',
  'node scripts/e2e/run.mjs',
  'npm --prefix server run lint:ci',
  'npm --prefix server run typecheck',
  'npm --prefix server run build',
  'npm --prefix socket run lint',
  'npm --prefix socket run typecheck',
  'npm --prefix socket run build',
  'npm --prefix frontend run lint',
  'npm --prefix frontend run build',
  // Fix hooks-pacote-contracts AC-24 (user decision): the package's lint,
  // typecheck and build, in the apps' format (no `test` entry, like the apps).
  'npm --prefix packages/contracts run lint',
  'npm --prefix packages/contracts run typecheck',
  'npm --prefix packages/contracts run build',
  // Feature mobile-expo-fundacao AC-16.a: the mobile app's lint, typecheck and
  // build, at the frontend's level (no `test` entry).
  'npm --prefix mobile run lint',
  'npm --prefix mobile run typecheck',
  'npm --prefix mobile run build',
];
const FORBIDDEN = ['git', 'answer-gate', 'lock-restore', 'unlock-record', 'db:deploy', 'backfill', 'start'];

const allowList = () => {
  const allow = settings().permissions?.allow;
  assert.ok(Array.isArray(allow), 'settings.json has permissions.allow');
  return allow;
};

test('AC-35: permissions.allow has exactly one `Bash(<command> *)` entry for each command of the Interface list', () => {
  const allow = allowList();
  for (const cmd of ALLOWED) {
    const entry = `Bash(${cmd} *)`;
    assert.equal(allow.filter((a) => a === entry).length, 1, `exactly one ${entry}`);
  }
  const bash = allow.filter((a) => typeof a === 'string' && a.startsWith('Bash('));
  assert.deepEqual([...bash].sort(), ALLOWED.map((c) => `Bash(${c} *)`).sort(), 'no Bash entry beyond the list');
});

test('AC-35: npm scripts are named one by one — no entry allows `run *`', () => {
  const allow = allowList();
  assert.ok(allow.length > 0, 'permissions.allow is not empty');
  for (const a of allow) {
    assert.doesNotMatch(String(a), /\brun \*/, a);
    assert.doesNotMatch(String(a), /^Bash\((npm|node)( --prefix \S+)? \*\)$/, a);
  }
});

test('AC-35: no allow entry names git, answer-gate, lock-restore, unlock-record, db:deploy, backfill or start', () => {
  const allow = allowList();
  assert.ok(allow.length > 0, 'permissions.allow is not empty');
  for (const a of allow) {
    for (const word of FORBIDDEN) assert.ok(!String(a).includes(word), `${a} names ${word}`);
  }
});

// ---------------------------------------------------------------------- AC-55

// A hook module is every `.claude/hooks/*.mjs` that is not a test nor a test
// kit (`*-kit.mjs` are shared test fixtures: only tests import them).
const isTest = (f) => f.endsWith('.test.mjs');
const isKit = (f) => f.endsWith('-kit.mjs');
const hookFiles = () => readdirSync(HOOKS).filter((f) => f.endsWith('.mjs'));
const modules = () => hookFiles().filter((f) => !isTest(f) && !isKit(f));

function walkMd(rel, out = []) {
  const abs = join(REPO, rel);
  if (!existsSync(abs)) return out;
  if (statSync(abs).isDirectory()) for (const f of readdirSync(abs)) walkMd(join(rel, f), out);
  else if (rel.endsWith('.md')) out.push(rel);
  return out;
}

test('AC-55: prompt-gate.mjs and spec-mutants.mjs are gone', () => {
  for (const f of ['prompt-gate.mjs', 'spec-mutants.mjs']) {
    assert.equal(existsSync(join(HOOKS, f)), false, `.claude/hooks/${f} still exists`);
  }
  assert.doesNotMatch(read('.claude/settings.json'), /prompt-gate|spec-mutants/);
});

test('AC-55: every hook module is registered in settings.json, imported by another hook, or named in a skill, an agent or CLAUDE.md', () => {
  const settingsText = read('.claude/settings.json');
  const docs = [...walkMd('.claude/skills'), ...walkMd('.claude/agents'), 'CLAUDE.md'].map((rel) => read(rel)).join('\n');
  const sources = Object.fromEntries(modules().map((f) => [f, readFileSync(join(HOOKS, f), 'utf8')]));
  const unused = [];
  for (const f of modules()) {
    const registered = settingsText.includes(`.claude/hooks/${f}`);
    const imported = Object.entries(sources).some(([other, text]) => other !== f && text.includes(f));
    const named = docs.includes(f);
    if (!registered && !imported && !named) unused.push(f);
  }
  assert.deepEqual(unused, [], `unused hook modules: ${unused.join(', ')}`);
  // The two modules this item removes must not be what keeps the list clean.
  for (const gone of ['prompt-gate.mjs', 'spec-mutants.mjs']) assert.ok(!modules().includes(gone), `${gone} is still a hook module`);
});

// The ways a test imports a hook module: a static import of a sibling, a
// dynamic import of one, or a dynamic import of a path built with join().
// (An `existsSync(join(HOOKS, 'x.mjs'))` that proves a module is gone is not
// an import.)
const MODULE_IMPORTS = [
  /^(?:import\b[^'"\n]*|\}\s*)from\s+['"]\.\/([\w.-]+\.mjs)['"]/gm,
  /\bimport\(\s*['"]\.\/([\w.-]+\.mjs)['"]\s*\)/g,
  /\bimport\(\s*join\([^()\n]*?['"](?:\.claude\/hooks\/)?([\w.-]+\.mjs)['"]\s*\)/g,
];

test('AC-55: no test file imports a hook module that does not exist', () => {
  const existing = new Set(hookFiles());
  const missing = [];
  let seen = 0;
  for (const f of hookFiles().filter(isTest)) {
    const text = readFileSync(join(HOOKS, f), 'utf8');
    const refs = new Set();
    for (const re of MODULE_IMPORTS) for (const m of text.matchAll(re)) refs.add(m[1]);
    seen += refs.size;
    for (const ref of refs) if (!existing.has(ref)) missing.push(`${f} → ${ref}`);
  }
  assert.ok(seen > 50, `the scan sees the suite's imports (${seen})`);
  assert.deepEqual(missing, []);
  for (const gone of ['prompt-gate.mjs', 'spec-mutants.mjs']) assert.ok(!existing.has(gone), `${gone} still exists, so a test may still import it`);
});
