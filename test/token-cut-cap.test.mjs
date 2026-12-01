// Feature token-cut-stage-session-slices-effort — the Bash output cap:
// AC-10 (which commands are cut), AC-11 (what the hook prints), AC-12 (the
// wrapped command and `test-output.mjs cap`), R-2 (cap on any bytes, bash and
// zsh), R-4 (the literal command), R-6 (hook shape), R-7 (never both filters).
//
// The hook suite has no fast-check: properties run on a seeded generator, so a
// failure names a reproducible seed. Fixtures: git repos in os.tmpdir().
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/token-cut-cap.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { bashOutputRewrite } from './bash-output-filter.mjs';
import { testOutputRewrite } from './test-output.mjs';
import { maskSecrets } from './gate-mechanic.mjs';
import { cleanup, cp, fixtureEnv, fixtureRepo, ok, pick, rng, spans, walkItem, wfx } from './token-diet-kit.test.mjs';
import { SLUG, capRoot, cleanEnv, hookInput, plainDir, put, runFilter, runShell, splitNote, wrapCap } from './token-cut-kit.test.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
after(cleanup);
delete process.env.FULL_OUTPUT; // AC-10.j sets it on purpose, per test

const first = (cell) => spans(cell)[0];

// Rows of this older item that pipeline-essencial AC-5 supersedes: one hook
// filters Bash output, and `bashOutputRewrite` now returns the
// `testOutputRewrite` command itself for a test command (the old rows expected
// no rewrite there, since a separate test filter did it). Those rows run the
// AC-5 rule instead.
const SUPERSEDED = new Set([
  'AC-10.i', // pipeline-essencial AC-5: a test command gets the test-output rewrite
  'AC-11.b', // pipeline-essencial AC-5: the hook prints the test-output rewrite
]);
const testRewriteOf = (cmd, env = {}) => {
  const t = testOutputRewrite(cmd, env);
  assert.equal(t.rewrite, true, `a test command: ${cmd}`);
  return t.command;
};
const CAP_DIR = join('.claude', 'state', 'out', 'bash-cap');
const X99 = 'x'.repeat(99);
const lines = (n, line = X99) => `${line}\n`.repeat(n);
const logOf = (root, note) => {
  const m = /full output: (.+?) — Read it/.exec(note);
  assert.ok(m, `note names a log: ${note}`);
  return resolve(root, m[1]);
};

// ------------------------------------------------------------------ AC-10

for (const row of specRows('token-cut-stage-session-slices-effort', 'AC-10')) {
  test(`AC-10.${row.ex}: ${row.comando} (${row.quem}) → ${row['esperado: `kind`']}`, () => {
    const root = capRoot();
    put(root, 'server/package.json', '{}\n');
    const cell = String(row.comando);
    let cmd;
    if (/70000/.test(cell)) cmd = 'echo a;'.repeat(10000);
    else if (/\(vazio\)/.test(cell)) cmd = '';
    else cmd = first(cell).replaceAll('/w/t', root);
    const who = spans(row.quem);
    const background = /run_in_background: true/.test(cell) ? true : undefined;
    let cwd = root;
    if (/sem o marcador/.test(cell)) cwd = capRoot({ marker: false });
    else if (/^cd /.test(cmd)) cwd = plainDir(); // the marker is read from the `cd` dir, not from the cwd
    const agentId = /subagente/.test(row.quem) ? who[1] : undefined;
    const sessionId = /session_id/.test(row.quem) ? who[1] : 's-1';
    const v = bashOutputRewrite(cmd, hookInput(cmd, { root: cwd, sessionId, agentId, background }));
    const want = String(row['esperado: `kind`']).trim();
    if (SUPERSEDED.has(`AC-10.${row.ex}`)) {
      assert.equal(v.rewrite, true, `pipeline-essencial AC-5: ${cmd} is rewritten`);
      assert.equal(v.command, testRewriteOf(cmd, process.env), 'exactly the test-output rewrite');
      return;
    }
    if (want === 'nenhum') {
      assert.equal(v.rewrite, false, `not cut: ${cmd.slice(0, 80)}`);
      return;
    }
    assert.equal(v.rewrite, true);
    assert.equal(v.kind, 'cap');
    const pre = /^(cd \S+ && )/.exec(cmd)?.[1] ?? '';
    assert.equal(v.command, pre + wrapCap(cmd.slice(pre.length)));
    if (/cd \/w\/t/.test(want)) assert.ok(v.command.startsWith(`cd ${root} && { ( `), 'the cd stays before the cut block');
  });
}

test('AC-10.j: FULL_OUTPUT=1 in the environment does not cut either', () => {
  const root = capRoot();
  const saved = process.env.FULL_OUTPUT;
  process.env.FULL_OUTPUT = '1';
  try {
    assert.equal(bashOutputRewrite('git log', hookInput('git log', { root })).rewrite, false);
  } finally {
    if (saved === undefined) delete process.env.FULL_OUTPUT;
    else process.env.FULL_OUTPUT = saved;
  }
});

// ------------------------------------------------------------------ AC-11

for (const row of specRows('token-cut-stage-session-slices-effort', 'AC-11')) {
  test(`AC-11.${row.ex}: ${row['entrada do hook']} → stdout ${row['esperado: stdout do hook']}, exit ${row['esperado: exit']}`, () => {
    const root = capRoot();
    const cell = String(row['entrada do hook']);
    const sp = spans(cell);
    let stdin;
    if (/^Bash sem/.test(cell)) stdin = JSON.stringify({ tool_name: 'Bash', tool_input: {}, cwd: root, session_id: 's-1' });
    else if (/^Bash/.test(cell)) {
      const extra = {};
      if (/description/.test(cell)) {
        extra.description = sp[2];
        extra.timeout = Number(sp[4]);
      }
      stdin = JSON.stringify(hookInput(sp[0], { root, extra }));
    } else if (/tool_name/.test(cell)) stdin = JSON.stringify({ ...hookInput('ls', { root }), tool_name: sp[1] });
    else stdin = 'isto não é json {';
    const r = runFilter(root, stdin);
    assert.equal(r.status, Number(row['esperado: exit']), r.stderr);
    const want = String(row['esperado: stdout do hook']);
    if (SUPERSEDED.has(`AC-11.${row.ex}`)) {
      assert.ok(r.json, `one JSON object: ${r.stdout}`);
      assert.deepEqual(Object.keys(r.json), ['hookSpecificOutput']);
      assert.equal(r.json.hookSpecificOutput.hookEventName, 'PreToolUse');
      assert.equal(r.json.hookSpecificOutput.updatedInput.command, testRewriteOf(sp[0]), 'pipeline-essencial AC-5: the test-output rewrite');
      assert.ok(!r.stdout.includes('permissionDecision'));
      return;
    }
    if (/^vazio/.test(want)) {
      assert.equal(r.stdout, '');
      return;
    }
    assert.ok(r.json, `one JSON object: ${r.stdout}`);
    assert.deepEqual(Object.keys(r.json), ['hookSpecificOutput']);
    assert.equal(r.json.hookSpecificOutput.hookEventName, 'PreToolUse');
    const u = r.json.hookSpecificOutput.updatedInput;
    assert.equal(u.command, wrapCap('ls'));
    assert.equal(u.description, sp[2] === undefined ? undefined : 'd');
    assert.equal(u.timeout, 5000);
    assert.ok(!r.stdout.includes('permissionDecision'));
  });
}

// ------------------------------------------------------------------ AC-12

// The visible output of `printf`-free commands is made of files: the content
// goes to out.txt and the original command is `cat out.txt`.
function runCap(root, content, { shell = 'bash', command } = {}) {
  let cmd = command;
  if (cmd === undefined) {
    put(root, 'out.txt', content);
    cmd = 'cat out.txt';
  }
  return runShell(root, shell, wrapCap(cmd));
}

function contentOf(ex, row) {
  switch (ex) {
    case 'b':
    case 'c':
    case 'k':
      return lines(200);
    case 'd':
      return lines(200).slice(0, -1);
    case 'e':
      return lines(34) + `${'x'.repeat(200)}\n` + lines(100);
    case 'f':
      return lines(79) + `${'x'.repeat(99)}\n`;
    case 'g':
      return 'x'.repeat(8001);
    case 'm':
      return `postgresql://u:s3nha@h/db\n${lines(90)}`;
    default:
      return assert.fail(`content of ${ex} (${row['comando original']}) understood`);
  }
}

for (const row of specRows('token-cut-stage-session-slices-effort', 'AC-12')) {
  const ex = row.ex;
  const exit = Number(row['esperado: exit']);
  const title = `AC-12.${ex}: ${row['comando original']} → ${row['esperado: saída visível']}, exit ${exit}`;

  if (['a', 'h', 'i', 'j'].includes(ex)) {
    test(title, () => {
      const root = capRoot();
      const r = runCap(root, '', { command: first(row['comando original']) });
      assert.equal(r.status, exit, r.stderr);
      const want = String(row['esperado: saída visível']);
      if (ex === 'a') assert.equal(r.stdout, 'a\nb\n');
      else if (ex === 'h') assert.equal(r.stdout, '');
      else assert.equal(r.stdout.replace(/\n$/, ''), first(want));
      assert.ok(!r.stdout.includes('[output cut'), 'no note');
    });
  } else if (ex === 'f') {
    test(title, () => {
      const root = capRoot();
      const content = contentOf('f', row);
      assert.equal(content.length, 8000);
      const r = runCap(root, content);
      assert.equal(r.status, exit);
      assert.equal(r.stdout, content);
    });
  } else if (['b', 'e'].includes(ex)) {
    test(title, () => {
      const root = capRoot();
      const want = String(row['esperado: saída visível']);
      const [head, tail] = [...want.matchAll(/linhas (\d+) a (\d+)/g)].map((m) => [Number(m[1]), Number(m[2])]);
      const [headEnd, tailFrom, tailTo] = [head[1], tail[0], tail[1]];
      const note = first(want.slice(want.indexOf('`')));
      const r = runCap(root, contentOf(ex, row));
      assert.equal(r.status, exit);
      const s = splitNote(r.stdout);
      assert.ok(s, `a cut note in ${r.stdout.slice(0, 200)}`);
      assert.ok(s.note.includes(note), `${s.note} has ${note}`);
      const headLines = s.head.replace(/\n$/, '').split('\n');
      const tailLines = s.tail.replace(/^\n/, '').replace(/\n$/, '').split('\n');
      assert.equal(headLines.length, headEnd, 'head lines');
      assert.ok(headLines.every((l) => l === 'x'.repeat(99)), 'head lines are the first lines');
      assert.equal(tailLines.length, tailTo - tailFrom + 1, 'tail lines');
      assert.ok(tailLines.every((l) => l === 'x'.repeat(99)));
      assert.ok(cp(r.stdout).length <= 8000);
    });
  } else if (['c', 'd'].includes(ex)) {
    test(title, () => {
      const root = capRoot();
      const r = runCap(root, contentOf(ex, row));
      assert.equal(r.status, exit);
      const s = splitNote(r.stdout);
      assert.ok(s, 'a cut note');
      assert.ok(s.note.includes(first(row['esperado: saída visível'])), s.note);
    });
  } else if (ex === 'g') {
    test(title, () => {
      const root = capRoot();
      const r = runCap(root, contentOf('g', row));
      assert.equal(r.status, exit);
      const s = splitNote(r.stdout);
      assert.ok(s, 'a cut note');
      assert.equal(s.head.replace(/\n$/, ''), 'x'.repeat(3500));
      assert.equal(s.tail.replace(/^\n/, '').replace(/\n$/, ''), 'x'.repeat(3500));
      assert.ok(s.note.includes('chars 3501-4501 not shown'), s.note);
    });
  } else if (ex === 'k') {
    test(title, () => {
      const root = capRoot();
      const r = runCap(root, contentOf('k', row));
      assert.equal(r.status, exit);
      const log = logOf(root, splitNote(r.stdout)?.note ?? '');
      assert.equal(readFileSync(log, 'utf8').length, 20000);
      assert.equal(statSync(log).mode & 0o777, 0o600);
      assert.equal(statSync(join(root, CAP_DIR)).mode & 0o777, 0o700);
      assert.equal(log.startsWith(join(root, CAP_DIR)), true, 'the log lives in the cap dir');
    });
  } else if (ex === 'l') {
    test(title, () => {
      const root = capRoot();
      for (let i = 0; i < 21; i++) assert.equal(runCap(root, lines(200, `${'y'.repeat(98)}${i % 10}`)).status, 0);
      assert.equal(readdirSync(join(root, CAP_DIR)).length, 20);
    });
  } else if (ex === 'm') {
    test(title, () => {
      const root = capRoot();
      const r = runCap(root, contentOf('m', row));
      assert.equal(r.status, exit);
      assert.ok(!r.stdout.includes('s3nha'), 'masked on screen');
      assert.ok(r.stdout.includes('***'));
      const s = splitNote(r.stdout);
      assert.ok(s, 'a cut note');
      assert.ok(!readFileSync(logOf(root, s.note), 'utf8').includes('s3nha'), 'masked in the log');
    });
  } else if (ex === 'n') {
    test(title, (t) => {
      if (process.getuid && process.getuid() === 0) return t.skip('root ignores directory permissions');
      const root = capRoot();
      mkdirSync(join(root, CAP_DIR), { recursive: true });
      chmodSync(join(root, CAP_DIR), 0o500);
      try {
        const r = runCap(root, lines(200));
        assert.equal(r.status, exit);
        const s = splitNote(r.stdout);
        assert.ok(s, 'still cut');
        assert.ok(s.note.includes('full output: not saved'), s.note);
      } finally {
        chmodSync(join(root, CAP_DIR), 0o700);
      }
    });
  } else if (ex === 'o') {
    test(title, async () => {
      const root = capRoot();
      const child = spawn('node', [join(root, '.claude', 'hooks', 'test-output.mjs'), 'cap'], { cwd: root, env: cleanEnv(), stdio: ['pipe', 'pipe', 'pipe'] });
      let out = '';
      child.stdout.on('data', (d) => (out += d));
      const closed = new Promise((r) => child.on('close', r)); // listen before it can exit
      child.stdin.on('error', () => {});
      child.stdin.write(lines(90)); // 9000 characters, then the command sleeps
      await new Promise((r) => setTimeout(r, 1200));
      child.kill('SIGTERM');
      const code = await closed;
      assert.equal(code, exit);
      const s = splitNote(out);
      assert.ok(s, `a cut note in ${out.slice(0, 200)}`);
      assert.ok(s.head.length > 0 && s.tail.length > 0);
      assert.ok(out.includes('(interrupted)'), out.slice(-200));
    });
  } else if (ex === 'p') {
    test(title, () => {
      const root = fixtureRepo({}, { mutation: false });
      const env = fixtureEnv(root);
      walkItem(root, { stage: 'implementation', env });
      appendFileSync(join(root, '.claude', 'hooks', 'test-output.mjs'), '\n// bash-output-filter:cap\n');
      assert.equal(runCap(root, lines(200)).status, 0);
      assert.ok(existsSync(join(root, CAP_DIR)), 'the cut left a log dir');
      ok(wfx(root, ['bail', 'fixture: encerrado'], env), 'wf bail');
      const doc = JSON.parse(readFileSync(join(root, '.claude', 'state', 'current.json'), 'utf8')).artifacts.doc;
      appendFileSync(join(root, doc), PAGE);
      const f = wfx(root, ['finish'], env);
      assert.equal(f.status, exit, f.stderr);
      assert.equal(existsSync(join(root, CAP_DIR)), false, 'finish deleted the cap logs');
    });
    test('AC-12.p (abandon): wf.mjs abandon deletes the cap logs too', () => {
      const root = fixtureRepo({}, { mutation: false });
      const env = fixtureEnv(root);
      walkItem(root, { stage: 'implementation', env });
      appendFileSync(join(root, '.claude', 'hooks', 'test-output.mjs'), '\n// bash-output-filter:cap\n');
      assert.equal(runCap(root, lines(200)).status, 0);
      assert.ok(existsSync(join(root, CAP_DIR)));
      ok(wfx(root, ['abandon'], env), 'wf abandon');
      assert.equal(existsSync(join(root, CAP_DIR)), false);
    });
  } else assert.fail(`AC-12.${ex} has no runner`);
}

test('AC-12: a dir that is a symlink is not written to; the output is still cut', (t) => {
  const root = capRoot();
  const elsewhere = plainDir();
  mkdirSync(join(root, '.claude', 'state', 'out'), { recursive: true });
  try {
    spawnSync('ln', ['-s', elsewhere, join(root, CAP_DIR)]);
  } catch {
    return t.skip('no ln');
  }
  const r = runCap(root, lines(200));
  assert.equal(r.status, 0);
  assert.deepEqual(readdirSync(elsewhere), [], 'nothing written through the link');
  assert.ok(splitNote(r.stdout)?.note.includes('full output: not saved'));
});

test('AC-12: without the exit line the cap exits 1 and the output passes', () => {
  const root = capRoot();
  const r = spawnSync('node', [join(root, '.claude', 'hooks', 'test-output.mjs'), 'cap'], { cwd: root, input: 'abc\n', encoding: 'utf8', env: cleanEnv() });
  assert.equal(r.status, 1);
  assert.equal(r.stdout, 'abc\n');
});

const PAGE = `
## Em resumo
O run foi encerrado antes de terminar; nada deve ser mergeado.

## O que mudou
- nada chegou a mudar para o usuário

## Pré-mortem
- nenhum código novo entra → nenhum risco novo

## Reversão
- **Sinal:** não se aplica, nada foi mergeado
- **Limiar:** não se aplica

## Achados e próximos passos
- refazer a spec antes de tentar de novo

## Avisos do teto
- _(nenhum)_

## Testes enfraquecidos
- _(nenhum)_

## Resumo publicado
- https://claude.ai/public/artifacts/fixture-summary
`;

// ------------------------------------------------------------------- R-2

const ALPHA = 'abcdefghijklmnopqrstuvwxyz0123456789 .,;:-_/\n\n\n';
function randomBytes(r, size) {
  const parts = [];
  while (parts.reduce((n, p) => n + p.length, 0) < size) {
    const k = r();
    if (k < 0.55) parts.push(Buffer.from(Array.from({ length: 1 + Math.floor(r() * 60) }, () => ALPHA.charCodeAt(Math.floor(r() * ALPHA.length)))));
    else if (k < 0.65) parts.push(Buffer.from('\r\n'));
    else if (k < 0.72) parts.push(Buffer.from('\r'));
    else if (k < 0.78) parts.push(Buffer.from([0]));
    else if (k < 0.9) parts.push(Buffer.from(Array.from({ length: 1 + Math.floor(r() * 4) }, () => 0x80 + Math.floor(r() * 128)))); // invalid UTF-8
    else parts.push(Buffer.from(pick(r, ['é', '日本', '😀', 'ção'])));
  }
  return Buffer.concat(parts);
}

function r2Cases() {
  const r = rng(20261026);
  const cases = [
    { size: 8000, exit: 0 },
    { size: 8001, exit: 255 },
    { size: 200, exit: 3 },
  ];
  for (let i = 0; i < 6; i++) cases.push({ size: Math.floor(r() * 30000), exit: Math.floor(r() * 256) });
  return cases.map((c, i) => {
    let buf = randomBytes(r, c.size);
    if (i % 3 === 1) buf = buf.subarray(0, Math.max(0, buf.length - 1)); // may end without \n
    return { ...c, buf };
  });
}

function zshInstalled() {
  return spawnSync('zsh', ['-c', 'exit 0']).status === 0;
}

for (const shell of ['bash', 'zsh']) {
  test(`R-2 (${shell}): cap keeps the exit, ≤ 8000 code points, identical when short, masked prefix/suffix when long`, (t) => {
    if (shell === 'zsh' && !zshInstalled()) return t.skip('zsh is not installed');
    const root = capRoot();
    for (const [i, c] of r2Cases().entries()) {
      put(root, 'raw.bin', c.buf);
      const run = runShell(root, shell, wrapCap(`cat raw.bin; exit ${c.exit}`));
      const dec = c.buf.toString('utf8');
      const where = `case ${i} (${c.buf.length} bytes, exit ${c.exit})`;
      assert.equal(run.status, c.exit, `${where}: exit`);
      assert.ok(cp(run.stdout).length <= 8000, `${where}: visible ≤ 8000 code points`);
      if (cp(dec).length <= 8000) assert.equal(run.stdout, dec, `${where}: short output identical`);
      else {
        const s = splitNote(run.stdout);
        assert.ok(s, `${where}: a cut note`);
        const head = s.head;
        const tail = s.tail;
        assert.ok(head.length > 0 && tail.length > 0, `${where}: head and tail`);
        assert.ok(dec.startsWith(head) || dec.startsWith(head.replace(/\n$/, '')), `${where}: head is a prefix`);
        assert.ok(dec.endsWith(tail) || dec.endsWith(tail.replace(/^\n/, '')), `${where}: tail is a suffix`);
        assert.equal(maskSecrets(head), head, `${where}: head masked`);
      }
    }
  });
}

// ------------------------------------------------------------------- R-4

test('R-4: every cut command is prefix + "{ ( " + body + "\\n); printf … } 2>&1 | node … cap" with prefix + body = original', () => {
  const root = capRoot();
  const r = rng(404);
  const pieces = ['ls -la', 'git status', 'echo "hi there"', 'cat README.md', "printf 'a\\n'", 'git log --oneline -5', 'grep -n foo bar.txt', 'echo $HOME', 'git diff | head -50'];
  const seps = ['; ', ' && ', ' | ', '\n', ' || '];
  for (let i = 0; i < 40; i++) {
    let body = pick(r, pieces);
    for (let k = Math.floor(r() * 3); k > 0; k--) body += pick(r, seps) + pick(r, pieces);
    const p = r() < 0.4 ? `cd ${root} && ` : '';
    const c = p + body;
    // AC-10: the marker is resolved from the cd <dir>, or without cd from the cwd.
    const v = bashOutputRewrite(c, hookInput(c, { root: p ? plainDir() : root }));
    assert.equal(v.rewrite, true, `cut: ${JSON.stringify(c)}`);
    assert.equal(v.kind, 'cap');
    assert.equal(v.command, `${p}{ ( ${body}\n); printf '\\n@@bash-cap-exit:%d\\n' "$?"; } 2>&1 | node .claude/hooks/test-output.mjs cap`);
  }
});

// ------------------------------------------------------------------- R-6

test('R-6: any stdin → exit 0, at most one updatedInput, never permissionDecision', () => {
  const root = capRoot();
  const r = rng(606);
  const tools = ['Bash', 'Edit', 'Read', 'Write', 'Agent', 'Task', 'mcp__x__y', ''];
  const events = ['PreToolUse', 'PostToolUse', 'SessionStart', 'Stop', 'PreCompact', 'UserPromptSubmit'];
  const commands = ['ls', 'npm test', 'git status', '', 'echo "x', 'ls \\', 'cd /tmp && ls', 7, null, ['ls']];
  const inputs = ['', '   ', 'not json', '{', 'null', '7', '"str"', '[]', '[1,2]', 'true', '{}', '\u0000ÿ'];
  for (let i = 0; i < 30; i++) {
    const tool_input = r() < 0.2 ? pick(r, [null, 'x', 3, []]) : { command: pick(r, commands), timeout: 1000, description: 'd', ...(r() < 0.2 ? { run_in_background: true } : {}) };
    inputs.push(JSON.stringify({ tool_name: pick(r, tools), hook_event_name: pick(r, events), tool_input, cwd: pick(r, [root, '/nonexistent', 5, null]), session_id: 's', ...(r() < 0.3 ? { agent_id: 'a1' } : {}) }));
  }
  for (const stdin of inputs) {
    const out = runFilter(root, stdin);
    assert.equal(out.status, 0, `exit 0 for ${stdin.slice(0, 80)}: ${out.stderr}`);
    assert.ok(!out.stdout.includes('permissionDecision'), 'no permissionDecision');
    if (out.stdout === '') continue;
    assert.equal(out.stdout.trimEnd().split('\n').length, 1, 'one line');
    assert.deepEqual(Object.keys(out.json), ['hookSpecificOutput']);
    assert.deepEqual(Object.keys(out.json.hookSpecificOutput).sort(), ['hookEventName', 'updatedInput']);
  }
  // Not vacuous: a plain command is rewritten.
  const rewritten = runFilter(root, JSON.stringify(hookInput('ls', { root })));
  assert.ok(rewritten.json?.hookSpecificOutput?.updatedInput?.command, 'ls is cut');
});

// ------------------------------------------------------------------- R-7

// R-7 ("never both filters") is superseded by pipeline-essencial AC-5: there is
// one filter now, and for a test command it returns the test-output rewrite.
test('R-7 (as pipeline-essencial AC-5): a command testOutputRewrite rewrites gets exactly that command from bashOutputRewrite, never the cap', () => {
  const root = capRoot();
  const r = rng(707);
  const pieces = ['npm test', 'npm run test:db', 'npx vitest run', 'npx jest', 'npm --prefix server test', 'node --test x.test.mjs', 'ls', 'git status', 'npm run lint', 'echo hi'];
  const seps = ['; ', ' && ', ' | ', ' '];
  let tested = 0;
  for (let i = 0; i < 60; i++) {
    let c = pick(r, pieces);
    if (r() < 0.4) c = `cd server && ${c}`;
    if (r() < 0.4) c += pick(r, seps) + pick(r, pieces);
    const t = testOutputRewrite(c, {});
    const b = bashOutputRewrite(c, hookInput(c, { root }));
    if (t.rewrite) {
      tested++;
      assert.equal(b.rewrite, true, `test command rewritten: ${c}`);
      assert.equal(b.command, t.command, `exactly the test-output rewrite: ${c}`);
      assert.notEqual(b.kind, 'cap', `not cut: ${c}`);
    }
  }
  assert.ok(tested > 0, 'the generator reaches test commands');
});

// ------------------------------------- R-2 / AC-12: size and masks (fix round)

// Writes <bytes> of `0` to stdout in 1 MiB chunks, as lines of <line length>
// (the last char a `\n`), or as one line when the length is 0.
const GEN = `const [total, lineLen] = process.argv.slice(2).map(Number);
const unit = lineLen ? '0'.repeat(lineLen - 1) + '\\n' : '0';
const chunk = Buffer.from(unit.repeat(Math.floor((1 << 20) / unit.length)));
let left = total;
const pump = () => {
  while (left > 0) {
    const n = Math.min(left, chunk.length);
    left -= n;
    if (!process.stdout.write(chunk.subarray(0, n))) return void process.stdout.once('drain', pump);
  }
};
pump();
`;

test(`${SLUG} R-2: an output of 140 MiB and more is cut in bounded memory (64 MB of heap) — exit kept, ≤ 8000 code points, the whole of it in the log`, () => {
  const root = capRoot();
  put(root, 'gen.mjs', GEN);
  const heap = { NODE_OPTIONS: '--max-old-space-size=64' };
  const lineN = 140 * 1024 * 1024 + 3;
  const lineRun = runShell(root, 'bash', wrapCap(`node gen.mjs ${lineN} 0; exit 7`), heap);
  assert.equal(lineRun.status, 7, lineRun.stderr.slice(-2000));
  assert.ok(cp(lineRun.stdout).length <= 8000, `visible ${cp(lineRun.stdout).length}`);
  const one = splitNote(lineRun.stdout);
  assert.ok(one, `a cut note in ${lineRun.stdout.slice(0, 200)}`);
  assert.equal(one.head, `${'0'.repeat(3500)}\n`, 'head: the first 3500 chars of the one line');
  assert.equal(one.tail, `\n${'0'.repeat(3500)}`, 'tail: its last 3500 chars');
  assert.ok(one.note.startsWith(`[output cut: ${lineN} chars, 1 lines; chars 3501-${lineN - 3500} not shown; full output: `), one.note);
  const oneLog = logOf(root, one.note);
  assert.equal(statSync(oneLog).size, lineN, 'the log holds all of it');
  assert.equal(statSync(oneLog).mode & 0o777, 0o600);
  const rows = 1468007;
  const rowsRun = runShell(root, 'bash', wrapCap(`node gen.mjs ${rows * 100} 100; exit 0`), heap);
  assert.equal(rowsRun.status, 0, rowsRun.stderr.slice(-2000));
  assert.ok(cp(rowsRun.stdout).length <= 8000, `visible ${cp(rowsRun.stdout).length}`);
  const many = splitNote(rowsRun.stdout);
  assert.ok(many, `a cut note in ${rowsRun.stdout.slice(0, 200)}`);
  assert.equal(many.head, lines(35, '0'.repeat(99)), 'head: the first 35 whole lines');
  assert.equal(many.tail, `\n${lines(35, '0'.repeat(99))}`, 'tail: the last 35 whole lines');
  assert.ok(many.note.includes(`${rows * 100} chars, ${rows} lines; lines 36-${rows - 35} not shown`), many.note);
  assert.equal(statSync(logOf(root, many.note)).size, rows * 100);
});

test(`${SLUG} AC-12: a mask that lengthens a line (x://a@ → x://***@, Bearer 1 → Bearer ***) still leaves ≤ 8000 code points — head and tail whole masked lines of ≤ 3500`, () => {
  const root = capRoot();
  for (const [line, n] of [
    ['x://a@', 2000],
    ['> Authorization: Bearer 1', 800],
    ['fetch https://u@h.io/r0', 1500],
  ]) {
    const content = lines(n, line);
    const masked = maskSecrets(`${line}\n`);
    assert.ok(masked.length > line.length + 1, `${line}: the mask lengthens the line`);
    const r = runCap(root, content);
    assert.equal(r.status, 0, r.stderr);
    assert.ok(cp(r.stdout).length <= 8000, `${line}: visible ${cp(r.stdout).length}`);
    const s = splitNote(r.stdout);
    assert.ok(s, `${line}: a cut note`);
    const tail = s.tail.replace(/^\n/, '');
    const h = s.head.length / masked.length;
    const t = tail.length / masked.length;
    for (const [name, part, k] of [
      ['head', s.head, h],
      ['tail', tail, t],
    ]) {
      assert.ok(Number.isInteger(k) && k > 0, `${line}: ${name} is whole lines (${part.length} / ${masked.length})`);
      assert.equal(part, masked.repeat(k), `${line}: ${name} = the lines masked`);
      assert.ok(cp(part).length <= 3500, `${line}: ${name} ${cp(part).length} ≤ 3500 masked`);
      assert.ok(cp(part).length + masked.length > 3500, `${line}: ${name} holds as many lines as fit`);
    }
    assert.ok(s.note.includes(`${content.length} chars, ${n} lines; lines ${h + 1}-${n - t} not shown`), `${line}: ${s.note}`);
    assert.equal(readFileSync(logOf(root, s.note), 'utf8'), maskSecrets(content), `${line}: the log is the whole text masked`);
  }
});

test(`${SLUG} AC-12: a line cut inside shows no piece of a secret the whole line masks — head and tail are a prefix and a suffix of the masked line`, () => {
  const root = capRoot();
  // The 3500th char falls inside the first userinfo, the 3500th from the end inside the second.
  const line = `${'a'.repeat(3480)} https://user:pw123456@host/x ${'b'.repeat(2000)} https://user:pwQZ7731@host/y${'c'.repeat(3488)}\n`;
  const r = runCap(root, line);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(cp(r.stdout).length <= 8000);
  const s = splitNote(r.stdout);
  assert.ok(s, 'a cut note');
  const head = s.head.replace(/\n$/, '');
  const tail = s.tail.replace(/^\n/, '');
  const masked = maskSecrets(line);
  assert.ok(masked.startsWith(head), `head is a prefix of the masked line: …${head.slice(-40)}`);
  assert.ok(masked.endsWith(tail), `tail is a suffix of the masked line: ${tail.slice(0, 40)}…`);
  for (const piece of ['user', 'pw', '1234', '7731']) {
    assert.ok(!head.includes(piece) && !tail.includes(piece), `no ${piece} on screen`);
  }
  assert.ok(head.length >= 3480 && cp(head).length <= 3500, `head ${head.length}`);
  assert.ok(tail.length >= 3488 && cp(tail).length <= 3500, `tail ${tail.length}`);
  assert.ok(s.note.includes(`${line.length} chars, 1 lines; chars ${head.length + 1}-${line.length - tail.length} not shown`), s.note);
  assert.ok(!readFileSync(logOf(root, s.note), 'utf8').includes('pw123456'), 'masked in the log');
});

// A patch header for one file, as `git diff` prints it.
const patchOf = (file) => `${['diff', '--git', `a/${file}`, `b/${file}`].join(' ')}\n--- a/${file}\n+++ b/${file}\n@@ -1,3 +1,3 @@\n`;

test(`${SLUG} AC-12: one line over 1 MiB full of URL credentials — the log is the whole text masked, whatever the offset of the 1 MiB mark`, () => {
  const unit = ['https:', '', 'u:pw123456pw123456pw123456pw123456pw123456@h '].join('/');
  const body = unit.repeat(Math.ceil((3 * 1024 * 1024) / unit.length));
  for (const lead of ['', 'x'.repeat(7), `${'y '.repeat(11)}z`]) {
    const root = capRoot();
    const content = `${lead}${body}\n`;
    const r = runCap(root, content);
    assert.equal(r.status, 0, r.stderr);
    const s = splitNote(r.stdout);
    assert.ok(s, `lead ${lead.length}: a cut note`);
    const log = readFileSync(logOf(root, s.note), 'utf8');
    const leaks = log.match(/.{0,20}pw123456.{0,20}/g) ?? [];
    assert.deepEqual(leaks.slice(0, 3), [], `lead ${lead.length}: ${leaks.length} credentials in clear in the log`);
    assert.ok(log === maskSecrets(content), `lead ${lead.length}: the log is the whole text masked (${log.length} vs ${maskSecrets(content).length})`);
    assert.ok(!s.head.includes('pw123456') && !s.tail.includes('pw123456'), `lead ${lead.length}: none on screen`);
  }
});

test(`${SLUG} AC-12: the cut tail of a config-file patch is masked in its diff context — a suffix of the whole text masked`, () => {
  const cases = [
    // the header is more than 3500 chars before the end, but inside the 32 KiB kept for the tail
    [`${patchOf('config/app.yml')}${`+${'x'.repeat(98)}\n`.repeat(90)}+  secret: s3cr3t value here\n`, 's3cr3t'],
    // the tail kept is trimmed past the header
    [`${patchOf('config.yml')}${' filler line padding padding padding padding\n'.repeat(1500)}+  db password = hunter2secretvalue\n end\n`, 'hunter2secret'],
  ];
  for (const [content, secret] of cases) {
    const masked = maskSecrets(content);
    assert.ok(!masked.includes(secret), 'the whole text masked hides it');
    const root = capRoot();
    const r = runCap(root, content);
    assert.equal(r.status, 0, r.stderr);
    const s = splitNote(r.stdout);
    assert.ok(s, `${content.length}: a cut note`);
    const tail = s.tail.replace(/^\n/, '');
    assert.ok(!tail.includes(secret), `${content.length}: the tail shows it: …${tail.slice(-60)}`);
    assert.ok(masked.endsWith(tail), `${content.length}: tail is a suffix of the masked text`);
    assert.ok(tail.length > 3000 && cp(tail).length <= 3500, `${content.length}: tail ${tail.length}`);
    assert.ok(masked.startsWith(s.head), `${content.length}: head is a prefix of the masked text`);
    assert.equal(readFileSync(logOf(root, s.note), 'utf8'), masked, `${content.length}: the log is the whole text masked`);
  }
});

test(`${SLUG} AC-12: a database URL whose userinfo runs past the head, the tail start or 1 MiB shows and saves none of it`, () => {
  for (const size of [300 * 1024, 3 * 1024 * 1024]) {
    const content = `${['postgres:', '', 'u'.repeat(size)].join('/')}@h/db\n`;
    const masked = maskSecrets(content);
    assert.ok(!masked.includes('uuuuuuuu'), 'the whole text masked hides it');
    const root = capRoot();
    const r = runCap(root, content);
    assert.equal(r.status, 0, r.stderr);
    assert.ok(cp(r.stdout).length <= 8000, `${size}: visible ${cp(r.stdout).length}`);
    const s = splitNote(r.stdout);
    assert.ok(s, `${size}: a cut note`);
    const head = s.head.replace(/\n$/, '');
    const tail = s.tail.replace(/^\n/, '');
    assert.ok(!head.includes('uuuuuuuu'), `${size}: the head shows it: ${head.slice(0, 40)}…`);
    assert.ok(!tail.includes('uuuuuuuu'), `${size}: the tail shows it: …${tail.slice(-40)}`);
    assert.ok(masked.startsWith(head) && masked.endsWith(tail), `${size}: head and tail are a prefix and a suffix of the masked text`);
    const log = readFileSync(logOf(root, s.note), 'utf8');
    assert.ok(!log.includes('uuuuuuuu'), `${size}: the log holds ${log.split('uuuuuuuu').length - 1} runs of it`);
    if (size < 1024 * 1024) assert.equal(log, masked, `${size}: the log is the whole text masked`);
  }
});
