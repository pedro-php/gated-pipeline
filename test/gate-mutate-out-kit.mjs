// Extra helpers of run OUT (premutate-server-rapido: static field, tree check, timing, partialKilledBy).
// Not a test file. Built on gate-mutate-static-kit.mjs (not edited): the same 3-pass fake Stryker plus
//   - `duration` on every judged mutant of the report except `Ignored` (default 7 ms);
//   - FAKE_EDIT (JSON { pass, files?, path, mode }): at the end of the call of that pass (and, with
//     `files`, whose `--mutate` files include all of them) the fake appends a line to `path` (relative to
//     the package dir, `../docs/x.md` reaches the repo); mode `instrument`: the file holds `stryMutAct_`
//     during the call and is restored at its end.
import { STATIC_STRYKER, staticRepo } from './gate-mutate-static-kit.mjs';
import { runSplit } from './gate-mutate-split-kit.mjs';
import { write } from './test-kit.mjs';

const swap = (text, from, to) => {
  if (!text.includes(from)) throw new Error(`the static kit changed: ${from}`);
  return text.replace(from, to);
};

const EDIT_DEFS = String.raw`const names = [];
const edit = env.FAKE_EDIT ? JSON.parse(env.FAKE_EDIT) : null;
const editHit = Boolean(edit) && !retry && pass === edit.pass && (!edit.files || edit.files.every((f) => files.includes(f)));
const { dirname } = await import('node:path');
const original = editHit && edit.mode === 'instrument' ? readFileSync(edit.path, 'utf8') : null;
if (original !== null) writeFileSync(edit.path, original + '\n// stryMutAct_\n');
const applyEdit = () => {
  if (!editHit) return;
  if (edit.mode === 'instrument') { writeFileSync(edit.path, original); return; }
  mkdirSync(dirname(edit.path), { recursive: true });
  appendFileSync(edit.path, '\n// edited mid-run\n');
};`;

let patched = swap(STATIC_STRYKER, 'const names = [];', EDIT_DEFS);
patched = swap(patched, 'const finish = () => {', 'const finish = () => {\n  applyEdit();');
patched = swap(
  patched,
  'testsCompleted: v.testsCompleted, location:',
  "testsCompleted: v.testsCompleted, ...(v.status === 'Ignored' ? {} : { duration: v.duration ?? 7 }), location:"
);
export const OUT_STRYKER = patched;

// staticRepo with the patched fake.
export function outRepo(files, opts = {}) {
  const made = staticRepo(files, opts);
  write(made.root, 'fake-stryker.mjs', OUT_STRYKER);
  return made;
}

// A run that keeps the fake's state (what it saw before), so a second run is a resume.
export const runAgain = (root, planObj, opts = {}) => runSplit(root, planObj, opts);

// A log line Stryker prints after the dry run.
export const dryLog = (net, overhead) => `Initial test run succeeded. Ran 3 tests in 1 second (net ${net} ms, overhead ${overhead} ms).`;
