// Fix hooks-pacote-contracts — the mechanic's `Registry` fact and
// `mechanicFailed` (AC-26), and every planned command run by argv, without a
// shell: `npm` from the one fixed login-shell probe, `node` as
// process.execPath (AC-28). The probe is simulated by a fake `bash` ahead in
// PATH; `npm` and `node` are fakes that log how they were called.
// Run: node --test .claude/hooks/pacote-mecanico.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { rmSync, writeFileSync, chmodSync, existsSync, readFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import * as mechanic from './gate-mechanic.mjs';
import { makeRepo, wf, write, git, featureDoc } from './test-kit.mjs';
import { scrubEnv, childEnv, tmp, legacyItem } from './heavy-kit.mjs';

scrubEnv();
const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');

const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

const spans = (s) => [...String(s).matchAll(/`([^`]*)`/g)].map((m) => m[1]);
const code = (s) => spans(s)[0] ?? String(s).trim();
const value = (s) => {
  const raw = code(s);
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
};

// ------------------------------------------------------------------- AC-26

// FACTS of a clean round as collectMechanicFacts returns them; each row
// changes what its `fatos` cell names.
function baseFacts() {
  return {
    scope: 'specific',
    round: 1,
    tier: 'reduced',
    axes: [],
    files: ['server/src/a.ts', 'server/src/a.spec.ts'],
    commands: [
      { pkg: 'server', kind: 'lint', cmd: 'npm --prefix server run lint:ci', exit: 0, tail: '' },
      { pkg: 'server', kind: 'build', cmd: 'npm --prefix server run build', exit: 0, tail: '' },
      { pkg: 'server', kind: 'typecheck', cmd: 'npm --prefix server run typecheck', exit: 0, tail: '' },
      { pkg: 'server', kind: 'test', cmd: 'npm --prefix server test -- src/a.spec.ts', exit: 0, tail: '' },
    ],
    greps: {
      acCoverage: { covered: ['AC-1'], uncovered: [] },
      repositories: [],
      swagger: [],
      asyncApi: [],
      pinned: [],
      docsLanguage: [],
      sourceText: [],
    },
    db: { run: false, reason: 'no repository changed' },
    weakened: 'clean',
    mutants: 'clean',
    specRows: 'clean',
    lenses: ['input-validation'],
  };
}

function factsOf(cell) {
  const f = baseFacts();
  if (/um comando com saída `(\d+)`/.test(cell)) f.commands[0].exit = Number(/um comando com saída `(\d+)`/.exec(cell)[1]);
  for (const [, k, v] of cell.matchAll(/`(\w+)` `([^`]+)`/g)) f[k] = v;
  return f;
}

const AC26 = specRows('hooks-pacote-contracts', 'AC-26');
for (const row of AC26) {
  test(`AC-26.${row.ex}: ${row.fatos} → Registry line ${row['esperado: linha `Registry` no FACTS']}, mechanicFailed ${row['esperado: `mechanicFailed`']}`, () => {
    assert.equal(typeof mechanic.mechanicFailed, 'function', 'gate-mechanic exports mechanicFailed(facts)');
    const f = factsOf(row.fatos);
    const lines = mechanic.renderFacts(f).split('\n');
    const registryLines = lines.filter((l) => l.startsWith('- Registry:'));
    const want = row['esperado: linha `Registry` no FACTS'];
    if (want === 'ausente') assert.deepEqual(registryLines, []);
    else assert.deepEqual(registryLines, [code(want)]);
    assert.equal(mechanic.mechanicFailed(f), value(row['esperado: `mechanicFailed`']));
  });
}

// ------------------------------------------------------------------- AC-28

// The fakes, in one directory put first in PATH.
function fakeBin() {
  const bin = tmp('pkg-fakebin-');
  const logs = { bash: join(bin, 'bash.log'), npm: join(bin, 'npm.log'), node: join(bin, 'node.log'), probe: join(bin, 'probe.log') };
  // bash: logs its argv (unit-separated), prints FAKE_BASH_OUT, exits FAKE_BASH_EXIT.
  writeFileSync(
    join(bin, 'bash'),
    [
      '#!/bin/sh',
      `for a in "$@"; do printf '%s\\037' "$a" >> '${logs.bash}'; done`,
      `printf '\\n' >> '${logs.bash}'`,
      'if [ -n "$FAKE_BASH_OUT" ]; then printf \'%s\\n\' "$FAKE_BASH_OUT"; fi',
      'exit "${FAKE_BASH_EXIT:-0}"',
      '',
    ].join('\n'),
  );
  // npm: logs the program it is, its argv and whether it ran inside a heavy slot.
  writeFileSync(
    join(bin, 'npm'),
    [
      `#!${process.execPath}`,
      "const { appendFileSync } = require('node:fs');",
      `appendFileSync(${JSON.stringify(logs.npm)}, JSON.stringify({ program: process.argv[1], args: process.argv.slice(2), slot: process.env.HEAVY_SLOT_ID ?? null }) + '\\n');`,
      '',
    ].join('\n'),
  );
  // node: a `node` taken from PATH is logged, then the real one runs.
  writeFileSync(join(bin, 'node'), ['#!/bin/sh', `printf '%s\\n' "$*" >> '${logs.node}'`, `exec '${process.execPath}' "$@"`, ''].join('\n'));
  for (const f of ['bash', 'npm', 'node']) chmodSync(join(bin, f), 0o755);
  return { bin, logs };
}
const lines = (file) => (existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean) : []);
const jsonLines = (file) => lines(file).map((l) => JSON.parse(l));
const bashCalls = (file) => lines(file).map((l) => l.split('\x1f').slice(0, -1));

// A hook test in the fixture: logs the Node it runs under and the argv of the
// `node --test` process that launched it (Linux /proc).
const PROBE_TEST = (log) =>
  [
    "import { appendFileSync, readFileSync } from 'node:fs';",
    "import { test } from 'node:test';",
    "test('probe', () => {",
    "  let parent = [];",
    "  try { parent = readFileSync(`/proc/${process.ppid}/cmdline`, 'utf8').split('\\0').filter(Boolean); } catch {}",
    `  appendFileSync(${JSON.stringify(log)}, JSON.stringify({ execPath: process.execPath, parent }) + '\\n');`,
    '});',
    '',
  ].join('\n');

// packages/contracts has `lint` and no `lint:ci` (AC-2.h): with both, the
// registry plans `run lint:ci` (AC-2.p) and the AC-28 rows name `run lint`.
const PKG_JSON = (name, extra = {}) =>
  JSON.stringify({ name, version: '0.0.1', private: true, scripts: { lint: 'x', build: 'x', typecheck: 'x', test: 'x', ...extra } });
const APP_SCRIPTS = { 'lint:ci': 'x', 'test:db': 'x' };

// An item in `implementation` whose change touches packages/contracts (source
// and a spec), a server repository and a hook test.
function mechanicRepo(probeLog) {
  const root = makeRepo({
    '.gitignore': '.claude/state/\nnode_modules/\nreports/\n.stryker-tmp/\n',
    'packages/contracts/package.json': PKG_JSON('@acme/contracts'),
    'packages/contracts/src/a.ts': 'export const a = 1;\n',
    'server/package.json': PKG_JSON('server', APP_SCRIPTS),
    'server/src/x.repository.ts': 'export const x = 1;\n',
    'scripts/e2e/run.mjs': 'process.exit(0);\n',
  });
  temps.push(root);
  const started = wf(root, ['start', 'x', 'fix', 'auto']);
  assert.equal(started.status, 0, `start: ${started.stderr}`);
  legacyItem(root);
  write(root, started.json.artifacts.doc, featureDoc({ extra: '**Mutantes de spec:** não\n' }));
  for (const args of [['stage', 'tests'], ['stage', 'implementation', '--no-red-check', 'fixture']]) {
    const r = wf(root, args);
    assert.equal(r.status, 0, `wf ${args.join(' ')}: ${r.stderr}`);
  }
  write(root, 'packages/contracts/src/a.ts', 'export const a = 2;\n');
  write(root, 'packages/contracts/src/a.spec.ts', "it('a', () => {});\n");
  write(root, 'server/src/x.repository.ts', 'export const x = 2;\n');
  write(root, '.claude/hooks/zz-probe.test.mjs', PROBE_TEST(probeLog));
  return root;
}

// A TCP port that accepts connections, for DATABASE_URL_TEST.
function listen() {
  return new Promise((resolve) => {
    const server = createServer((s) => s.end());
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

function probeEnv(fake, sonda) {
  const out = /imprime `([^`]*)`/.exec(sonda);
  return {
    FAKE_BASH_OUT: out ? out[1].replaceAll('<dir-falso>', fake.bin) : '',
    FAKE_BASH_EXIT: /sai `(\d+)`/.exec(sonda)?.[1] ?? '0',
  };
}

function runMechanic(root, fake, sonda, scope, extra = {}) {
  const env = childEnv({
    CLAUDE_CODE_SESSION_ID: 's-1',
    CLAUDE_CODE_CHILD_SESSION: '',
    HEAVY_SLOT_DIR: tmp('pkg-queue-'),
    PATH: `${fake.bin}:${process.env.PATH}`,
    ...probeEnv(fake, sonda),
    ...extra,
  });
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [join(root, '.claude', 'hooks', 'gate-mechanic.mjs'), '--scope', scope], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    const timer = setTimeout(() => child.kill('SIGKILL'), 240_000);
    child.once('exit', (status) => {
      clearTimeout(timer);
      resolve({ status, stdout, stderr });
    });
  });
}

// The run every "roda" row of the gate-mechanic reads: scope all, probe ok.
const runs = new Map();
function mechanicRun(sonda, scope) {
  const key = `${sonda}|${scope}`;
  if (!runs.has(key)) {
    runs.set(
      key,
      (async () => {
        const fake = fakeBin();
        const root = mechanicRepo(fake.logs.probe);
        const db = await listen();
        const res = await runMechanic(root, fake, sonda, scope, { DATABASE_URL_TEST: `postgresql://u:p@127.0.0.1:${db.address().port}/t` });
        db.close();
        return { fake, root, res };
      })(),
    );
  }
  return runs.get(key);
}

// merge-approved's default check, in a child whose PATH holds the fakes.
function approvedRepo() {
  const root = makeRepo({
    '.gitignore': '.claude/state/\nnode_modules/\n',
    'packages/contracts/package.json': PKG_JSON('@acme/contracts'),
    'packages/contracts/src/a.ts': 'export const a = 1;\n',
  });
  temps.push(root);
  write(root, 'packages/contracts/src/a.ts', 'export const a = 2;\n');
  git(root, ['add', '-A']);
  git(root, ['commit', '-qm', 'feature']);
  const sha = git(root, ['rev-parse', 'feature/x']);
  git(root, ['checkout', '-q', 'development']);
  mkdirSync(join(root, 'packages/contracts/node_modules'), { recursive: true });
  write(root, '.claude/state/approvals/feature__x.json', JSON.stringify({ branch: 'feature/x', sha, override: null }));
  write(
    root,
    'merge-run.mjs',
    [
      "import { mergeApproved } from './.claude/hooks/merge-approved.mjs';",
      "const r = mergeApproved({ root: process.cwd(), branch: 'feature/x', decision: 'MERGE' });",
      "process.stdout.write('@@R@@' + JSON.stringify(r));",
      '',
    ].join('\n'),
  );
  return root;
}
function runMerge(fake, sonda) {
  const root = approvedRepo();
  const devBefore = git(root, ['rev-parse', 'development']);
  const env = childEnv({ PATH: `${fake.bin}:${process.env.PATH}`, ...probeEnv(fake, sonda) });
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['merge-run.mjs'], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.once('exit', (status) => {
      const at = stdout.lastIndexOf('@@R@@');
      resolve({ status, root, devBefore, result: at >= 0 ? JSON.parse(stdout.slice(at + 5)) : null });
    });
  });
}

const AC28 = specRows('hooks-pacote-contracts', 'AC-28');
const SONDA = 'sonda (`bash` falso no `PATH`)';
const NOT_FOUND = 'npm não encontrado pelo shell de login';
for (const row of AC28) {
  test(`AC-28.${row.ex}: ${row.executor}, probe ${row[SONDA]}: ${row.comando} → ${row['esperado: programa executado']} ${row['esperado: argv']}, ${row['esperado: resultado']}`, { timeout: 300_000 }, async () => {
    const cmd = code(row.comando);
    const result = row['esperado: resultado'];
    const program = row['esperado: programa executado'];
    const argv = row['esperado: argv'];

    if (/merge-approved/.test(row.executor)) {
      const fake = fakeBin();
      const { result: r, root, devBefore } = await runMerge(fake, row[SONDA]);
      assert.ok(r, 'mergeApproved returns its result');
      const check = (r.checks ?? []).find((c) => c.cmd === cmd);
      assert.ok(check, `a check ${cmd}: ${JSON.stringify((r.checks ?? []).map((c) => c.cmd))}`);
      const npm = jsonLines(fake.logs.npm);
      if (program === 'nenhum') {
        // The checks run before the merge commit (AC-1/AC-3 of
        // merge-approved-checa-antes): the install of the package goes first,
        // the probe fails there, and every later check of the package is
        // `não rodou — instalação falhou`, so the merge is refused.
        assert.deepEqual(npm, [], 'nothing ran');
        assert.notEqual(check.status, 0);
        assert.equal(check.phase, 'pre');
        const install = (r.checks ?? []).find((c) => c.cmd === 'npm --prefix packages/contracts ci --ignore-scripts');
        assert.ok(install, `the install check: ${JSON.stringify(r.checks)}`);
        assert.notEqual(install.status, 0);
        assert.ok(JSON.stringify(install).includes(NOT_FOUND), `the install check says ${NOT_FOUND}: ${JSON.stringify(install)}`);
        assert.equal(check.reason, 'instalação falhou');
        assert.equal(r.ok, false, 'a check that did not run refuses the merge');
        assert.ok(String(r.reason).includes(`não rodou: ${cmd} — instalação falhou`), `refusal names ${cmd}: ${r.reason}`);
        assert.equal(git(root, ['rev-parse', 'development']), devBefore, 'development did not move');
      } else {
        const ran = npm.find((c) => JSON.stringify(c.args) === JSON.stringify(value(argv)));
        assert.ok(ran, `npm ran with ${argv}: ${JSON.stringify(npm)}`);
        assert.equal(ran.program, code(program).replaceAll('<dir-falso>', fake.bin));
        assert.equal(result, 'roda');
      }
      return;
    }

    if (program === 'nenhum') {
      // A probe that finds no absolute npm: nothing runs, the mechanic fails.
      const fake = fakeBin();
      const root = mechanicRepo(fake.logs.probe);
      const res = await runMechanic(root, fake, row[SONDA], 'specific');
      assert.deepEqual(jsonLines(fake.logs.npm), [], 'no npm ran');
      assert.ok(res.stdout.includes(NOT_FOUND), `FACTS say ${NOT_FOUND}`);
      assert.match(result, /`mechanicFailed` `true`/);
      assert.equal(res.status, 1, 'mechanicFailed → exit 1');
      return;
    }

    const { fake, res } = await mechanicRun(row[SONDA], 'all');
    // FACTS keeps today's text (gate.md "FACTS — the shape"): planned commands
    // under `Commands:`, test:db only as its `- DB tests:` line, no command.
    if (/test:db/.test(row.executor)) assert.match(res.stdout, /^- DB tests: ran → exit 0\b/m, 'FACTS say the DB tests ran');
    else assert.ok(res.stdout.includes(cmd), `FACTS list ${cmd}`);
    if (code(program) === 'process.execPath') {
      const probes = jsonLines(fake.logs.probe);
      assert.equal(probes.length, 1, 'the hook suite ran the fixture probe test once');
      assert.equal(probes[0].execPath, process.execPath);
      assert.equal(probes[0].parent[0], process.execPath, 'node --test was launched as process.execPath');
      assert.deepEqual(probes[0].parent.slice(1), value(argv), 'with the glob as one literal argument (no shell)');
      assert.deepEqual(lines(fake.logs.node).filter((l) => l.includes('--test')), [], 'never a `node` from PATH');
    } else {
      const npm = jsonLines(fake.logs.npm);
      const ran = npm.filter((c) => JSON.stringify(c.args) === JSON.stringify(value(argv)));
      assert.equal(ran.length, 1, `npm ran once with ${argv}: ${JSON.stringify(npm.map((c) => c.args))}`);
      assert.equal(ran[0].program, code(program).replaceAll('<dir-falso>', fake.bin));
      if (/fora da fila/.test(row.executor)) assert.equal(ran[0].slot, null, 'outside the heavy queue');
      if (/na fila pesada/.test(row.executor)) assert.ok(ran[0].slot, 'inside the heavy slot');
    }
    if (/sonda chamada/.test(result)) {
      const calls = bashCalls(fake.logs.bash);
      const times = Number(/chamada `(\d+)` vez/.exec(result)[1]);
      assert.equal(calls.length, times, `bash calls: ${JSON.stringify(calls)}`);
      for (const c of calls) assert.deepEqual(c, value(/argv (`[^`]+`)/.exec(result)[1]));
    } else {
      assert.equal(result, 'roda');
      assert.ok(bashCalls(fake.logs.bash).every((c) => c[0] === '-lc' && c[1] === 'command -v npm'), 'bash is only the npm probe');
    }
  });
}

// The docs-language grep reads prose only: a line inside a fenced code block
// (an AC quoting an English line verbatim, as AC-19 does) is code. The fence
// state is the whole file's, so a changed line inside a fence the hunk does not
// show is still code; a file that cannot be read is judged by its added lines.
test('cascata-seguimento AC-19: docs language skips every line inside a fenced code block, by the fences of the whole file', () => {
  const ENGLISH = (n) => `The gate reads the file and checks that the line ${n} is the one to keep.`;
  const root = makeRepo({
    'docs/fixes/velho.md': [
      '# Item',
      '',
      '- [ ] **AC-19** — A linha passa a ser exatamente:',
      '',
      '  ```',
      `  ${ENGLISH(1)}`,
      '  ```',
      '',
      'Texto em português depois do bloco.',
      '',
    ].join('\n'),
  });
  temps.push(root);
  write(root, 'docs/fixes/velho.md', readFileSync(join(root, 'docs/fixes/velho.md'), 'utf8').replace(ENGLISH(1), ENGLISH(2)));
  write(
    root,
    'docs/novo.md',
    [
      '# Novo', // 1
      '', // 2
      '~~~~', // 3
      ENGLISH(3), // 4
      '~~~', // 5 — shorter than the opening run: still inside
      ENGLISH(4), // 6
      '~~~~', // 7
      '', // 8
      '```js title="x"', // 9 — an info string
      ENGLISH(5), // 10
      '``` not a close', // 11 — text after the run: still inside
      ENGLISH(6), // 12
      '```', // 13
      '', // 14
      `This prose ${ENGLISH(7)}`, // 15 — outside every fence: flagged
      '', // 16
      '   ```', // 17 — never closed: code to the end
      ENGLISH(8), // 18
      '',
    ].join('\n'),
  );
  const added = mechanic.addedLines(root);
  assert.ok(added.some((l) => l.file === 'docs/fixes/velho.md' && l.text.includes(ENGLISH(2))), 'the changed fenced line is an added line');
  assert.deepEqual(mechanic.conventionGreps({ root, files: [], doc: '', tests: [], added }).docsLanguage, ['docs/novo.md:15']);

  const ghost = [
    { file: 'docs/sumiu.md', line: 3, text: '```' },
    { file: 'docs/sumiu.md', line: 4, text: ENGLISH(9) },
    { file: 'docs/sumiu.md', line: 5, text: '```' },
    { file: 'docs/sumiu.md', line: 9, text: ENGLISH(10) },
  ];
  assert.deepEqual(mechanic.conventionGreps({ root, files: [], doc: '', tests: [], added: ghost }).docsLanguage, ['docs/sumiu.md:9']);
});

const docsLanguageOf = (name, lines) => {
  const root = makeRepo({ 'README.md': '# base\n' });
  temps.push(root);
  write(root, name, lines.join('\n') + '\n');
  return mechanic.conventionGreps({ root, files: [], doc: '', tests: [], added: mechanic.addedLines(root) }).docsLanguage;
};

// A backtick run whose info string holds a backtick is inline code, not a fence.
test('cascata-seguimento AC-19: a line opening with a backtick run whose info string has a backtick is prose, not a fence', () => {
  const ENGLISH = 'The gate reads the file and checks that the line is the one to keep.';
  const flagged = docsLanguageOf('docs/inline.md', [
    '# Novo', // 1
    '', // 2
    '```npm test``` roda a suíte.', // 3 — not a fence
    '', // 4
    ENGLISH, // 5 — prose: flagged
    '',
  ]);
  assert.deepEqual(flagged, ['docs/inline.md:5']);
});

// A fence closes only with a run of its own character.
test('cascata-seguimento AC-19: a backtick run inside a tilde fence does not close it', () => {
  const ENGLISH = (n) => `The gate reads the file and checks that the line ${n} is the one to keep.`;
  const flagged = docsLanguageOf('docs/mixed.md', [
    '~~~', // 1
    '```', // 2 — a backtick run: still inside the tilde fence
    ENGLISH(1), // 3 — inside: code
    '~~~', // 4
    '',
    ENGLISH(2), // 6 — outside: flagged
    '',
  ]);
  assert.deepEqual(flagged, ['docs/mixed.md:6']);
});

// retire-restore-completo AC-9 — `Docs language` drops every code span by the CommonMark rule
// (N backticks open a span that closes at the next run of exactly N). The literal line of each
// row is the approved input block of the spec; the verdict is the row's `esperado`.
const AC9_LINES = {
  a: '- **P-1** — apagar · `a.spec.ts` › ``the cache and the key of the user is set`` · duplicado',
  b: 'Nota `the and of to` fim',
  c: 'Nota ```the and of to is``` fim',
  d: 'Nota ``the cache and the key of the user',
  e: 'Nota `the and` of to is with',
  f: 'the cache and the key of the user is set',
  g: 'Nota `the and of to is`` fim',
  h: 'Nota `x`` the and of to is ``y` fim',
  i: 'Nota \\`the and of to is` fim',
  j: 'Nota ``the and of to is',
};
for (const row of specRows('retire-restore-completo', 'AC-9')) {
  test(`retire-restore-completo AC-9.${row.ex}: ${row.esperado}`, () => {
    const flagged = docsLanguageOf('docs/novo.md', ['# Novo', '', AC9_LINES[row.ex], '']);
    assert.deepEqual(flagged, row.esperado === 'acusa' ? ['docs/novo.md:3'] : []);
  });
}
