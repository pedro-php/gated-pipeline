// Line cap of the gate's Stryker (hotfix stryker-one-per-line-and-llm-mutant):
// ONE mutant per changed line.
//
// Stryker has no option to pick which mutants of a line run, so this module —
// loaded as a plugin (`appendPlugins`, stryker-gate-options.mjs) — wraps the
// instrumenter the Stryker core uses: the code is instrumented exactly as
// stock (same ids, same switches), and the list of mutants handed to the core
// is cut to one per (file, start line). A dropped mutant is a switch nobody
// turns on.
//
//   GATE_MUTATE_PER_LINE — only the exact value `on` installs the cap.
//                          gate-mutate sets it on its Stryker (`off` in the
//                          parent turns the cap off for that run); test-dedupe
//                          and /retire never get it (strykerChildEnv).
//
// The choice is a pure function of the line's mutants (`capMutants`), so a
// narrower run that still holds the chosen mutant — pass 2 and 3, a phantom
// retry, a resume — chooses it again.

import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { LINE_CAP_FILE } from './stryker-gate-options.mjs';

// Beside mutation.json, relative to the package: what the cap dropped.
export const CAP_FILE = LINE_CAP_FILE;

// Which mutant of a line stays: the first mutator of this list that the line
// has. Decisions and comparisons first (a wrong branch is what a test most
// often misses), structure after, a string literal last (its mutant is the
// one most often equivalent: a label, a log text). A heuristic, not measured.
export const OPERATOR_ORDER = [
  'ConditionalExpression',
  'EqualityOperator',
  'LogicalOperator',
  'ArithmeticOperator',
  'UnaryOperator',
  'UpdateOperator',
  'AssignmentOperator',
  'BooleanLiteral',
  'OptionalChaining',
  'MethodExpression',
  'ArrayDeclaration',
  'ObjectLiteral',
  'BlockStatement',
  'ArrowFunction',
  'Regex',
  'StringLiteral',
];

const text = (v) => (typeof v === 'string' ? v : '');
const byCodeUnit = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

// The rank of a mutant inside its line: operator order (a mutator the list
// does not name comes after every named one, by name), then where it starts,
// then its replacement — never the id nor the order of arrival, which change
// from one run to the next.
function rank(m) {
  const name = text(m.mutatorName);
  const at = OPERATOR_ORDER.indexOf(name);
  return [
    at === -1 ? OPERATOR_ORDER.length : at,
    at === -1 ? name : '',
    m.location?.start?.column ?? 0,
    text(m.replacement),
    m.location?.end?.line ?? 0,
    m.location?.end?.column ?? 0,
  ];
}

function before(a, b) {
  const [x, y] = [rank(a), rank(b)];
  for (let i = 0; i < x.length; i++) {
    const d = typeof x[i] === 'number' ? x[i] - y[i] : byCodeUnit(x[i], y[i]);
    if (d !== 0) return d < 0;
  }
  return false;
}

const isIgnored = (m) => m?.status === 'Ignored';

// One live mutant per (file, start line); the kept ones stay in the order they
// came. A mutant already Ignored (`// Stryker disable`) passes through: it
// takes no line and is no candidate.
export function capMutants(mutants) {
  const list = Array.isArray(mutants) ? mutants : [];
  const chosen = new Map();
  let candidates = 0;
  for (const m of list) {
    if (isIgnored(m)) continue;
    candidates += 1;
    const line = `${m.fileName}\u0000${m.location?.start?.line}`;
    const now = chosen.get(line);
    if (now === undefined || before(m, now)) chosen.set(line, m);
  }
  const kept = new Set(chosen.values());
  return { mutants: list.filter((m) => isIgnored(m) || kept.has(m)), candidates, kept: kept.size };
}

const INSTALLED = Symbol.for('gated.gate.line-cap');

export function isCapped(Instrumenter) {
  return Instrumenter?.prototype?.instrument?.[INSTALLED] === true;
}

function writeCount(cwd, count) {
  try {
    const file = join(cwd, CAP_FILE);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(count));
  } catch (e) {
    process.stderr.write(`stryker-line-cap: count not written (${e.code ?? e.message})\n`);
  }
}

// Wraps `Instrumenter.prototype.instrument` once: same instrumented files,
// capped list of mutants, and the count written to CAP_FILE under `cwd`.
export function installLineCap(Instrumenter, { cwd = process.cwd() } = {}) {
  if (isCapped(Instrumenter)) return;
  const stock = Instrumenter.prototype.instrument;
  async function instrument(...args) {
    const result = await stock.apply(this, args);
    const { mutants, candidates, kept } = capMutants(result.mutants);
    writeCount(cwd, { candidates, kept });
    return { ...result, mutants };
  }
  instrument[INSTALLED] = true;
  Instrumenter.prototype.instrument = instrument;
}

// A Stryker child (test runner or checker worker) loads the plugins too; none
// of them instruments, so none needs the instrumenter loaded.
export function isStrykerWorker(argv = process.argv) {
  return /[\\/]child-proxy[\\/]child-process-proxy-worker\.js$/.test(text(argv?.[1]));
}

// The instrumenter module the Stryker core of the package in `cwd` imports —
// the same URL, so the class patched here is the one the core instantiates.
function instrumenterUrl(cwd) {
  const core = createRequire(join(cwd, 'package.json')).resolve('@stryker-mutator/core/package.json');
  const manifest = createRequire(core).resolve('@stryker-mutator/instrumenter/package.json');
  const main = JSON.parse(readFileSync(manifest, 'utf8')).exports?.['.'];
  const entry = typeof main === 'string' ? main : (main?.import ?? main?.default);
  if (typeof entry !== 'string') throw new Error('@stryker-mutator/instrumenter has no "." export');
  return pathToFileURL(realpathSync(join(dirname(manifest), entry))).href;
}

if (process.env.GATE_MUTATE_PER_LINE === 'on' && !isStrykerWorker(process.argv)) {
  try {
    const { Instrumenter } = await import(instrumenterUrl(process.cwd()));
    installLineCap(Instrumenter, { cwd: process.cwd() });
  } catch (e) {
    // Never a broken run: without the cap Stryker runs every mutant, and
    // gate-mutate reports the package with no count.
    process.stderr.write(`stryker-line-cap: not installed, every mutant runs (${e.message})\n`);
  }
}

// Nothing to register: the module works by being loaded.
export const strykerPlugins = [];
