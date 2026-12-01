// premutate-server-rapido AC-11: a mutant judged is on disk even when the Stryker process is SIGKILLed
// right after (no exit listener runs). Spec: "a cada mutante julgado"; Falha "um stop no meio perde o que foi julgado".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HOOKS = process.env.HOOKS_DIR ?? dirname(fileURLToPath(import.meta.url));

const CHILD = [
  "const { strykerPlugins } = await import(process.env.REPORTER_URL);",
  "const Reporter = strykerPlugins[0].injectableClass;",
  "const r = new Reporter({ warn() {} });",
  "const N = 3000;",
  "const plans = Array.from({ length: N }, (_, i) => ({",
  "  mutant: { id: String(i), fileName: '/pkg/src/a.ts', mutatorName: 'StringLiteral', replacement: '\"m' + i + '\"',",
  "    location: { start: { line: i, column: 0 }, end: { line: i, column: 5 } } },",
  "}));",
  "r.onMutationTestingPlanReady({ mutantPlans: plans });",
  "for (const i of [0, 1, 2]) {",
  "  r.onMutantTested({ id: String(i), fileName: '/pkg/src/a.ts', mutatorName: 'StringLiteral', replacement: '\"m' + i + '\"',",
  "    location: { start: { line: i + 1, column: 1 }, end: { line: i + 1, column: 6 } },",
  "    status: 'Killed', killedBy: [], coveredBy: [], testsCompleted: 1, duration: 1 });",
  "}",
  "process.kill(process.pid, 'SIGKILL');",
].join('\n');

const PREFIX = 'process.env.GATE_MUTATE_PROGRESS = process.env.PROGRESS_FILE;\n';
test('premutate-server-rapido AC-11: judged mutants are on disk after a SIGKILL right after the verdicts', () => {
  const root = mkdtempSync(join(tmpdir(), 'progress-kill-'));
  const pkg = join(root, 'server');
  mkdirSync(join(root, 'a', 'b'), { recursive: true });
  mkdirSync(pkg, { recursive: true });
  const file = join(root, 'a', 'b', 'premutate-progress.json');
  const script = join(root, 'child.mjs');
  writeFileSync(script, PREFIX + CHILD);
  const reporterUrl = pathToFileURL(join(HOOKS, 'stryker-progress-reporter.mjs')).href;
  const res = spawnSync(process.execPath, [script], {
    cwd: pkg,
    env: Object.assign({}, process.env, { REPORTER_URL: reporterUrl, PROGRESS_FILE: file }),
    timeout: 8000,
  });
  assert.equal(res.signal, 'SIGKILL', 'child must die by SIGKILL: ' + res.stderr);
  const data = JSON.parse(readFileSync(file, 'utf8'));
  assert.equal(data.entries.length, 3, 'all 3 judged mutants survive the SIGKILL');
  assert.deepEqual(data.entries.map((e) => e.status), ['Killed', 'Killed', 'Killed']);
});
