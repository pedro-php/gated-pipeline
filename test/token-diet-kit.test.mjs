// Shared helpers for the token-diet suites (feature token-diet). It holds no
// test of its own; the `.test.mjs` suffix keeps it out of the hook modules
// test-kit copies into every fixture repo.
//
// Cells of the approved rows (spec-rows/token-diet.json) are read the way the
// spec says ("How to read the tables"): a code span is the literal text without
// the backticks (double backticks: without the outer pair and the edge
// space), `(empty)` is the empty string, `absent` means "does not exist", a
// list is separated by ` · `.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { approveSpec, featureDoc, makeRepo, mutationRepo, preValidation, recordLots, write } from './test-kit.mjs';
import { childEnv, tmp } from './heavy-kit.mjs';

export const HOOKS = dirname(fileURLToPath(import.meta.url));
export const REPO = join(HOOKS, '..', '..');
export const PROTOCOL_DIR = join('.claude', 'skills', '_pipeline');
export const BASELINE_DIR = join(HOOKS, 'fixtures', 'protocol-baseline');

// ------------------------------------------------------------------ cells

export const spans = (cell) => [...String(cell ?? '').matchAll(/`([^`]*)`/g)].map((m) => m[1]);

// The literal value of a cell.
export function unwrap(cell) {
  const c = String(cell ?? '').trim();
  if (c === '(empty)') return '';
  const dbl = /^``\s?([\s\S]*?)\s?``$/.exec(c);
  if (dbl) return dbl[1];
  const one = /^`([^`]*)`$/.exec(c);
  if (one) return one[1];
  return c;
}

export const none = (cell) => String(cell ?? '').trim() === '—';
export const absent = (cell) => String(cell ?? '').trim() === 'absent';

// A list cell: `[]` → [], else the ` · `-separated items, each unwrapped.
export function list(cell) {
  const c = unwrap(cell);
  if (c === '[]') return [];
  return c
    .split(' · ')
    .map((s) => unwrap(s))
    .filter((s) => s !== '');
}

// `yes` / `no` (or `present` / `absent`) → true / false; anything else fails the row.
export function yes(cell) {
  const c = String(cell ?? '').trim();
  if (c === 'yes' || c === 'present') return true;
  if (c === 'no' || c === 'absent') return false;
  return assert.fail(`yes/no cell understood: ${cell}`);
}

// Split a command cell like a shell would (double quotes group words).
export function argv(cell) {
  return [...unwrap(cell).matchAll(/"([^"]*)"|(\S+)/g)].map((m) => (m[1] !== undefined ? m[1] : m[2]));
}

// ------------------------------------------------------------------ files

export const readRepo = (rel) => readFileSync(join(REPO, rel), 'utf8');

// Markdown section `## <title>` (or deeper heading of the same text), up to
// the next heading of the same or a higher level. null when missing.
export function section(text, title) {
  const lines = String(text).split('\n');
  const start = lines.findIndex((l) => /^#{1,6} /.test(l) && l.replace(/^#{1,6} /, '').trim() === title);
  if (start < 0) return null;
  const level = /^#+/.exec(lines[start])[0].length;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    const h = /^(#{1,6}) /.exec(lines[i]);
    if (h && h[1].length <= level) {
      end = i;
      break;
    }
  }
  return lines.slice(start, end).join('\n');
}

// The YAML frontmatter of an agent file as `key → value` (flat keys only).
export function frontmatter(text) {
  const m = /^---\n([\s\S]*?)\n---\n?/.exec(String(text));
  const out = {};
  if (!m) return { fm: out, body: String(text) };
  for (const line of m[1].split('\n')) {
    const kv = /^([\w-]+):\s*(.*)$/.exec(line);
    if (kv) out[kv[1]] = kv[2].trim();
  }
  return { fm: out, body: String(text).slice(m[0].length) };
}

// Every file of the protocol dir of the real repo, as makeRepo() input — so a
// fixture has the same slices `wf.mjs` reads.
export function protocolFiles() {
  const out = {};
  const walk = (rel) => {
    const abs = join(REPO, rel);
    if (!existsSync(abs)) return;
    if (statSync(abs).isDirectory()) {
      for (const f of readdirSync(abs)) walk(join(rel, f));
    } else out[rel] = readFileSync(abs, 'utf8');
  };
  walk(PROTOCOL_DIR);
  return out;
}

// Line normalisation of R-1: no `\r`, no trailing space, link targets emptied.
export const normLine = (l) => String(l).replace(/\r/g, '').replace(/\s+$/, '').replace(/\]\([^)]*\)/g, ']()');

export const baseline = (name) => readFileSync(join(BASELINE_DIR, name), 'utf8');

// ------------------------------------------------------------------ processes

const temps = [];
export function track(dir) {
  temps.push(dir);
  return dir;
}
export function cleanup() {
  for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true });
}
export const scratch = (prefix = 'token-diet-') => track(tmp(prefix));

// Run a hook of the fixture. GATE_STATS_DIR never leaks from this process:
// only `env` sets it.
export function runHook(root, script, args = [], env = {}) {
  const e = childEnv({ CLAUDE_CODE_SESSION_ID: 's-1', CLAUDE_CODE_CHILD_SESSION: '', GATE_STATS_DIR: undefined, ...env });
  const r = spawnSync('node', [join(root, '.claude', 'hooks', script), ...args], { cwd: root, encoding: 'utf8', env: e, maxBuffer: 64 * 1024 * 1024 });
  let json = null;
  try {
    json = JSON.parse(r.stdout);
  } catch {
    /* not JSON */
  }
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '', json };
}

export const wfx = (root, args, env = {}) => runHook(root, 'wf.mjs', args, env);

export const STATE_REL = join('.claude', 'state', 'current.json');
export function state(root) {
  const abs = join(root, STATE_REL);
  return existsSync(abs) ? JSON.parse(readFileSync(abs, 'utf8')) : null;
}
export function patchState(root, fn) {
  const s = state(root);
  assert.ok(s, 'fixture: an active item');
  fn(s);
  writeFileSync(join(root, STATE_REL), `${JSON.stringify(s, null, 2)}\n`);
}

export function ok(r, what) {
  assert.equal(r.status, 0, `fixture: ${what}: ${String(r.stderr).slice(-600)}`);
  return r;
}

// A package stub whose scripts all pass, so the mechanic's commands exit 0.
const PASS = 'node -e 0';
const pkgStub = (name) => `${JSON.stringify({ name, version: '0.0.0', private: true, scripts: { test: PASS, lint: PASS, 'lint:ci': PASS, build: PASS, typecheck: PASS } }, null, 2)}\n`;

// A fixture repo: hooks (test-kit), the real protocol slices, a passing
// server package and the fake Stryker. Tracked for cleanup.
export function fixtureRepo(files = {}, { protocol = true, mutation = true } = {}) {
  const all = { ...(protocol ? protocolFiles() : {}), 'server/package.json': pkgStub('server'), 'server/src/a.ts': 'export const a = 1;\n', ...files };
  return track(mutation ? mutationRepo(all) : makeRepo(all));
}

export function fixtureEnv(root, extra = {}) {
  return { GATE_STRYKER_CMD: join(root, 'fake-stryker.mjs'), FAKE_LOG: join(root, 'fake.log'), HEAVY_SLOT_DIR: scratch('token-diet-q-'), ...extra };
}

// Start item `slug` and walk it to `stage` (specs | tests | implementation |
// validation | docs), the way test-kit's walkTo does for `x`. Returns the doc.
export function walkItem(root, { slug = 'x', type = 'feature', stage = 'specs', env = {}, doc = featureDoc() } = {}) {
  const run = (args) => wfx(root, args, env);
  const order = ['specs', 'tests', 'implementation', 'validation', 'docs'];
  assert.ok(order.includes(stage), `walkItem: unknown stage ${stage}`);
  const started = ok(run(type === 'hotfix' ? ['start', slug, 'hotfix', 'small'] : ['start', slug, type]), `wf start ${slug} ${type}`);
  const docRel = started.json?.artifacts?.doc ?? state(root)?.artifacts?.doc;
  assert.ok(docRel, 'fixture: wf start names the item doc');
  write(root, docRel, doc);
  const at = (s) => order.indexOf(stage) >= order.indexOf(s);
  if (at('tests') && type !== 'hotfix') {
    approveSpec(root, run);
    ok(run(['stage', 'tests']), 'wf stage tests');
  }
  // agent-split-token-cut AC-7: feature/fix moves need the run-split plans —
  // the test-writer's before `stage implementation`, the implementer's before
  // `stage validation` (recorded on arrival, as test-kit's walkTo does).
  if (at('implementation')) {
    if (type !== 'hotfix') recordLots(run, 'test-writer', doc);
    ok(run(['stage', 'implementation', '--no-red-check', 'fixture without tests']), 'wf stage implementation');
    if (type !== 'hotfix') recordLots(run, 'implementer', doc);
  }
  if (at('validation')) ok(run(type === 'hotfix' ? ['stage', 'validation'] : preValidation(run)), 'wf stage validation');
  if (at('docs')) ok(run(['stage', 'docs']), 'wf stage docs');
  return docRel;
}

// premutate + round start (survivors waived), checked.
export function openRoundChecked(root, env, reason = 'fixture: survivors accepted') {
  const pre = wfx(root, ['round', 'premutate'], env);
  assert.ok(pre.status === 0 || pre.status === 1, `fixture: round premutate: ${pre.stderr}`);
  return wfx(root, pre.status === 1 ? ['round', 'start', '--survivors', reason] : ['round', 'start'], env);
}

export const mechanicRun = (root, args, env) => runHook(root, 'gate-mechanic.mjs', args, env);

// The facts file of round n in a fixture (the path AC-24 fixes).
export const factsFile = (root, n) => join(root, '.claude', 'state', 'out', `facts-round-${n}.md`);
export const readIf = (abs) => (existsSync(abs) ? readFileSync(abs, 'utf8') : null);

export function writeAbs(abs, content) {
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, content);
  return abs;
}

export const rel = (root, abs) => relative(root, abs);

// The default ledger of a fixture repo (its git-common-dir is <root>/.git).
export const ledgerFile = (root) => join(root, '.git', 'gated-gate', 'lens-runs.jsonl');
export const ledgerLines = (abs) => (existsSync(abs) ? readFileSync(abs, 'utf8').split('\n').filter(Boolean) : []);

// An item doc with a `Gate rounds` table (the six columns lensStats reads).
// A row is { round?, finding, lens, result }. The Portuguese keys
// (achado, lente, resultado) are still read, for callers not yet translated.
export function roundsDoc(slug, rows) {
  return [
    `# Feature: ${slug}`,
    '',
    '## Validation',
    '',
    '### Gate rounds',
    '',
    '| round | finding | lens | category | RED test | result |',
    '|---|---|---|---|---|---|',
    ...rows.map((r) => `| ${r.round ?? 1} | ${r.finding ?? r.achado} | ${r.lens ?? r.lente} | A | — | ${r.result ?? r.resultado} |`),
    '',
  ].join('\n');
}

// A small seeded generator (the hook suite has no fast-check): every run
// explores the same cases, so a failure names a reproducible seed.
export function rng(seed) {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 0x100000000;
  };
}
export const pick = (r, xs) => xs[Math.floor(r() * xs.length)];

// Code points of a string (what AC-22 counts).
export const cp = (s) => [...String(s)];
