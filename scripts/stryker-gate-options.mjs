// Options the three stryker.config.mjs share (fix heavy-step-queue): a lighter
// Stryker for the gate. Imported by server/, socket/ and frontend/
// stryker.config.mjs; it reads the env gate-mutate.mjs sets and the heavy-queue
// config file (heavy-slot.mjs config).
//
//   mutateConcurrency (config file) — runners per Stryker (1–16, default 4).
//   GATE_MUTATE_CONCURRENCY — lowers it; above the configured value it is ignored.
//   GATE_MUTATE_FILES       — JSON list of the package-relative files gate-mutate
//                             mutates; disableTypeChecks is narrowed to them.
//   GATE_MUTATE_TESTS       — JSON list of the guarding tests; a non-empty list
//                             turns enableFindRelatedTests off (testRegex narrows).
//   GATE_MUTATE_STATIC      — `ignore` turns Stryker's ignoreStatic on (premutate pass 1).
//   GATE_MUTATE_PROGRESS    — progress file; adds the `gate-progress` reporter.
//   GATE_MUTATE_PER_FILE    — `off` puts a Jest package back on the stock `jest`
//                             runner (default: `gate-jest`, test files per mutant).
//   GATE_MUTATE_PER_LINE    — `on` loads the line cap (one mutant per line);
//                             gate-mutate sets it, `off` in its parent env
//                             runs every mutant.

import { fileURLToPath } from 'node:url';
import { heavyConfig } from './heavy-slot.mjs';

export const DEFAULT_CONCURRENCY = 4;
// A runner is recycled after this many mutants (Stryker's default 0 = never),
// so a jest runner cannot grow for the whole run.
export const MAX_TEST_RUNNER_REUSE = 25;
export const RUNNER_HEAP = '--max-old-space-size=1536';

export function gateConcurrency(env = process.env) {
  return heavyConfig({ env }).mutateConcurrency;
}

// Stryker's FileMatcher resolves the pattern from the package (path.resolve),
// turns every backslash into a slash and matches with minimatch (dot: true),
// after brace expansion. So no backslash escape survives: every glob-special
// character is written as a one-character class instead. `{`, `}` and `,` would
// still be read by brace expansion even inside a class, so they are written as
// NEGATED classes whose ranges exclude every other character (NUL aside, which
// no file name holds). `!` is literal unless it starts the pattern or opens an
// extglob `!(`, and neither can happen here: the pattern starts with `/` and
// every `(` is escaped.
const FIRST = '\u0001';
const LAST = '￿';
const EXACT = {
  ',': `[^${FIRST}-+--${LAST}]`,
  '{': `[^${FIRST}-z|-${LAST}]`,
  '}': `[^${FIRST}-|~-${LAST}]`,
};
const CLASS = new Set(['*', '?', '[', ']', '(', ')', '+', '@']);

export function globLiteral(path) {
  let out = '';
  for (const c of path) out += EXACT[c] ?? (CLASS.has(c) ? `[${c}]` : c);
  return out;
}

// false without a list: false never rewrites a file (P6). One file: its
// literal glob. Several: a brace list of literal globs.
export function disableTypeChecksFor(env = process.env) {
  let files = [];
  try {
    files = JSON.parse(env.GATE_MUTATE_FILES || '[]');
  } catch {
    files = [];
  }
  if (!Array.isArray(files)) return false;
  const unique = [...new Set(files.filter((f) => typeof f === 'string' && f.length))];
  if (!unique.length) return false;
  const globs = unique.map(globLiteral);
  return globs.length === 1 ? globs[0] : `{${globs.join(',')}}`;
}

// Jest's dependency extractor (jest-haste-map) strips /*…*/ before //…, so a
// `/*` inside a line comment swallows the imports after it and findRelatedTests
// drops the guarding specs (fake NoCoverage). With a GATE_MUTATE_TESTS list the
// testRegex already narrows the run, so related-tests lookup is turned off.
export function findRelatedTestsFor(env = process.env) {
  try {
    const tests = JSON.parse(env.GATE_MUTATE_TESTS || '[]');
    return !(Array.isArray(tests) && tests.length > 0);
  } catch {
    return true;
  }
}

export function gateStrykerOptions(env = process.env) {
  return {
    enableFindRelatedTests: findRelatedTestsFor(env),
    maxTestRunnerReuse: MAX_TEST_RUNNER_REUSE,
    concurrency: gateConcurrency(env),
    disableTypeChecks: disableTypeChecksFor(env),
    // killedBy lists every killing test, not only the first (AC-26).
    disableBail: true,
    // Static mutants are judged apart (AC-1): only the exact value `ignore` skips them.
    ignoreStatic: env.GATE_MUTATE_STATIC === 'ignore',
  };
}

const PROGRESS_REPORTER = fileURLToPath(new URL('./stryker-progress-reporter.mjs', import.meta.url));
const LINE_CAP = fileURLToPath(new URL('./stryker-line-cap.mjs', import.meta.url));
// Beside mutation.json, relative to the package: what the cap dropped
// (`{ candidates, kept }`), written by the plugin and read by gate-mutate.
export const LINE_CAP_FILE = 'reports/mutation/gate-line-cap.json';
// What gate-mutate hands its Stryker: only the exact value `off` in the env of
// gate-mutate itself turns the cap off.
export const lineCapMode = (env = process.env) => (env.GATE_MUTATE_PER_LINE === 'off' ? 'off' : 'on');

// `reporters` and plugins of a stryker.config.mjs: the `gate-progress` reporter
// with a progress file, and the line cap (stryker-line-cap.mjs, one mutant per
// line) only for the exact value `on` of GATE_MUTATE_PER_LINE.
export function gateReporterOptions(env = process.env) {
  const reporters = ['json', 'clear-text'];
  const appendPlugins = [];
  if (env.GATE_MUTATE_PROGRESS) {
    reporters.push('gate-progress');
    appendPlugins.push(PROGRESS_REPORTER);
  }
  if (env.GATE_MUTATE_PER_LINE === 'on') appendPlugins.push(LINE_CAP);
  return appendPlugins.length ? { reporters, appendPlugins } : { reporters };
}

const PER_FILE_RUNNER = fileURLToPath(new URL('./stryker-jest-per-file.mjs', import.meta.url));

// `testRunner`, `reporters` and plugins of a Jest package's stryker.config.mjs:
// the `gate-jest` runner (stryker-jest-per-file.mjs), which loads for each
// mutant only the test files that cover it. Only the exact value `off` of
// GATE_MUTATE_PER_FILE puts the package back on the stock `jest` runner.
export function gateJestOptions(env = process.env) {
  const reporter = gateReporterOptions(env);
  if (env.GATE_MUTATE_PER_FILE === 'off') return { testRunner: 'jest', ...reporter };
  return { testRunner: 'gate-jest', ...reporter, appendPlugins: [...(reporter.appendPlugins ?? []), PER_FILE_RUNNER] };
}

// Env of a Stryker child: the gate-mutate switches never leak into the processes
// test-dedupe and retire start (R-3); every other key of env and extra stays.
// The line cap goes with them: those two prove a test by the mutants only it
// kills, and a capped run would hide them. gate-mutate sets the three itself.
export function strykerChildEnv(env, extra) {
  const out = { ...env, ...(extra ?? {}) };
  delete out.GATE_MUTATE_STATIC;
  delete out.GATE_MUTATE_PROGRESS;
  delete out.GATE_MUTATE_PER_LINE;
  return out;
}
