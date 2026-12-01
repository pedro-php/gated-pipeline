// Feature specs-ask-many-questions — AC-18: `guard-stage` denies forging the
// interview state (questions.json / interview.json / their locks), running
// interview-record.mjs and a subagent's --no-interview.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/interview-guard.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { makeRepo, write, hook } from './test-kit.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');

const temps = [];
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

const SESSION = 's1';
const spans = (cell) => [...String(cell).matchAll(/`([^`]*)`/g)].map((m) => m[1]);

function fixture() {
  const root = makeRepo({ 'a.txt': 'a\n' });
  temps.push(root);
  const now = new Date().toISOString();
  write(
    root,
    '.claude/state/current.json',
    JSON.stringify({ item: 'x', slug: 'x', type: 'feature', flow: 2, interview: 1, stage: 'specs', session: SESSION, touched: now, created: now.slice(0, 10), artifacts: { doc: 'docs/features/2026-11-11-x.md', tests: [] } }, null, 2) + '\n',
  );
  return root;
}

function payloadOf(row, root) {
  const entrada = spans(row.entrada)[0];
  const agent = spans(row['`agent_type`'])[0];
  const base = { tool_name: row.ferramenta, cwd: root, session_id: SESSION, ...(agent ? { agent_type: agent } : {}) };
  if (row.ferramenta === 'Bash') return { ...base, tool_input: { command: entrada } };
  return { ...base, tool_input: { file_path: join(root, entrada), content: '{}', new_string: '{}', old_string: '' } };
}

for (const row of specRows('specs-ask-many-questions', 'AC-18')) {
  test(`AC-18.${row.ex}: ${row.ferramenta} ${row.entrada} (agent_type ${row['`agent_type`']}) → ${row['esperado']}`, () => {
    const root = fixture();
    const res = hook(root, 'guard-stage.mjs', payloadOf(row, root));
    const esperado = String(row['esperado']);
    if (/^negado/.test(esperado)) {
      assert.equal(res.decision, 'deny', `must deny: ${row.entrada}`);
      for (const s of spans(esperado)) assert.ok(res.reason.includes(s), `the denial names \`${s}\`: ${res.reason}`);
    } else {
      assert.match(esperado, /^permitido/);
      assert.equal(res.decision, 'allow', `must allow: ${row.entrada} — ${res.reason}`);
    }
  });
}

// Gate round 1: the two Bash rules judge the command each statement runs — wrappers and
// assignments stripped, words free of quotes — not a pattern on the raw line.
function bashGuard(command, agent) {
  const root = fixture();
  return hook(root, 'guard-stage.mjs', { tool_name: 'Bash', cwd: root, session_id: SESSION, ...(agent ? { agent_type: agent } : {}), tool_input: { command } });
}
function denies(command, agent) {
  const res = bashGuard(command, agent);
  assert.equal(res.decision, 'deny', `must deny: ${command} — ${res.reason}`);
  return res;
}
function allows(command, agent) {
  const res = bashGuard(command, agent);
  assert.equal(res.decision, 'allow', `must allow: ${command} — ${res.reason}`);
}

test("specs-ask-many-questions AC-18 a subagent's --no-interview in single quotes is denied", () => {
  const res = denies(`node .claude/hooks/wf.mjs spec-question '--no-interview' "fixture"`, 'spec-writer');
  assert.ok(res.reason.includes('--no-interview'), res.reason);
});

test("specs-ask-many-questions AC-18 a subagent's --no-interview in double quotes is denied", () => {
  denies(`node .claude/hooks/wf.mjs spec-question "--no-interview" fixture`, 'spec-writer');
});

test("specs-ask-many-questions AC-18 a subagent's --no-interview brought in by a substitution is denied", () => {
  denies('node .claude/hooks/wf.mjs spec-question $(grep -o -- --no-interview docs/x.md) fixture', 'spec-writer');
});

test("specs-ask-many-questions AC-18 a subagent's --no-interview appended by xargs is denied", () => {
  denies('grep -o -- --no-interview docs/x.md | xargs node .claude/hooks/wf.mjs spec-question', 'spec-writer');
});

test('specs-ask-many-questions AC-18 a subagent may grep for --no-interview', () => {
  allows('grep -n -- "--no-interview" .claude/hooks/wf.mjs', 'validator-judge');
});

test('specs-ask-many-questions AC-18 env before node does not let interview-record.mjs run', () => {
  const res = denies('env node .claude/hooks/interview-record.mjs < in.json');
  assert.ok(res.reason.includes('interview-record'), res.reason);
});

test('specs-ask-many-questions AC-18 timeout 30 before node does not let interview-record.mjs run', () => {
  denies('timeout 30 node .claude/hooks/interview-record.mjs < in.json');
});

test('specs-ask-many-questions AC-18 nice, nohup and a node option before interview-record.mjs are denied', () => {
  denies('nice -n 5 nohup node --no-warnings .claude/hooks/interview-record.mjs < in.json');
});

test('specs-ask-many-questions AC-18 node --test runs every file it is given, interview-record.mjs among them', () => {
  denies('node --test .claude/hooks/interview-guard.test.mjs .claude/hooks/interview-record.mjs');
});

test('specs-ask-many-questions AC-18 a glob that expands to interview-record.mjs is denied as node script', () => {
  denies('node .claude/hooks/interview-rec*.mjs < in.json');
});

test('specs-ask-many-questions AC-18 a loop variable holding interview-record.mjs is denied as node script', () => {
  denies('for f in .claude/hooks/interview-record.mjs; do node "$f" < in.json; done');
});

test('specs-ask-many-questions AC-18 a loop variable holding interview-record.mjs is denied as the command', () => {
  denies('for f in .claude/hooks/interview-record.mjs; do "$f" < in.json; done');
});

test('specs-ask-many-questions AC-18 node -e code that imports interview-record.mjs is denied', () => {
  denies(`node -e "import('./.claude/hooks/interview-record.mjs')" < in.json`);
});

test('specs-ask-many-questions AC-18 a here-document that imports interview-record.mjs fed to node is denied', () => {
  denies("node --input-type=module <<'EOF'\nimport './.claude/hooks/interview-record.mjs';\nEOF");
});

test('specs-ask-many-questions AC-18 interview-record.mjs as the command is denied', () => {
  denies('./.claude/hooks/interview-record.mjs < in.json');
});

test('specs-ask-many-questions AC-18 grep with a quoted pattern before interview-record.mjs passes', () => {
  allows('grep -n "withStateLock" .claude/hooks/interview-record.mjs');
});

test('specs-ask-many-questions AC-18 git add with a quoted word before interview-record.mjs passes', () => {
  allows('git add -A "x" .claude/hooks/interview-record.mjs');
});

test('specs-ask-many-questions AC-18 git commit with a quoted message before interview-record.mjs passes', () => {
  allows('git commit -m "add hook" .claude/hooks/interview-record.mjs');
});

test('specs-ask-many-questions AC-18 a commit message that names interview-record.mjs passes', () => {
  allows('git commit -m "interview-record.mjs: SubagentStop hook" .claude/hooks/interview-record.mjs');
});

test('specs-ask-many-questions AC-18 interview-record.mjs as an argument of another node script passes', () => {
  allows('node scripts/check.mjs .claude/hooks/interview-record.mjs');
});

test('specs-ask-many-questions AC-18 node --test of the hook test filtered by a name pattern passes', () => {
  allows('node --test --test-name-pattern "interview-record" .claude/hooks/interview-record.test.mjs');
});

test('specs-ask-many-questions AC-18 a subagent may grep for --no-interview written without quotes', () => {
  allows('grep -n -- --no-interview .claude/hooks/wf.mjs', 'validator-judge');
});

// Gate round 2: an allowlist decides what may run the hook — any launcher the guard does not
// know runs the words it is given — and the escape is denied only where it can reach wf.mjs.
test('specs-ask-many-questions AC-18 taskset before node does not let interview-record.mjs run', () => {
  const res = denies('taskset -c 0 node .claude/hooks/interview-record.mjs < in.json');
  assert.ok(res.reason.includes('interview-record'), res.reason);
});

test('specs-ask-many-questions AC-18 ionice before node does not let interview-record.mjs run', () => {
  denies('ionice -c3 node .claude/hooks/interview-record.mjs < in.json');
});

test('specs-ask-many-questions AC-18 flock before node does not let interview-record.mjs run', () => {
  denies('flock /tmp/l node .claude/hooks/interview-record.mjs < in.json');
});

test('specs-ask-many-questions AC-18 npx node does not let interview-record.mjs run', () => {
  denies('npx node .claude/hooks/interview-record.mjs < in.json');
});

test('specs-ask-many-questions AC-18 find -exec node on interview-record.mjs is denied', () => {
  denies('find .claude/hooks -name interview-record.mjs -exec node {} ; < in.json');
});

test('specs-ask-many-questions AC-18 xargs -a reading interview-record.mjs from a process substitution into node is denied', () => {
  denies('xargs -a <(echo .claude/hooks/interview-record.mjs) node < in.json');
});

test('specs-ask-many-questions AC-18 xargs -a reading a list the line wrote with interview-record.mjs into node is denied', () => {
  denies("printf '%s\\n' .claude/hooks/interview-record.mjs > l.txt; xargs -a l.txt node < payload.json");
});

test('specs-ask-many-questions AC-18 a piped path appended by xargs to node is denied', () => {
  denies('ls .claude/hooks/interview-record.mjs | xargs node');
});

test('specs-ask-many-questions AC-18 a subagent may git grep for --no-interview', () => {
  allows('git grep -n -- --no-interview', 'validator-judge');
});

test('specs-ask-many-questions AC-18 a subagent may print the lines of wf.mjs that hold --no-interview with sed', () => {
  allows("sed -n '/--no-interview/p' .claude/hooks/wf.mjs", 'validator-judge');
});

test('specs-ask-many-questions AC-18 a subagent may search the git log for --no-interview', () => {
  allows('git log -S--no-interview --oneline', 'validator-judge');
});

test('specs-ask-many-questions AC-18 a subagent may run node --test filtered by a --no-interview name pattern', () => {
  allows('node --test --test-name-pattern "--no-interview" .claude/hooks/interview-guard.test.mjs', 'validator-judge');
});

test('specs-ask-many-questions AC-18 wf.mjs bail whose reason names interview-record.mjs passes', () => {
  allows('node .claude/hooks/wf.mjs bail "the interview-record.mjs payload has no agent_type"');
});

test('specs-ask-many-questions AC-18 wf.mjs note whose text names interview-record.mjs passes', () => {
  allows('node .claude/hooks/wf.mjs note "interview-record.mjs runs only on SubagentStop"');
});

test('specs-ask-many-questions AC-18 echo of a message that names interview-record.mjs passes', () => {
  allows('echo "interview-record.mjs runs only on SubagentStop"');
});

test('specs-ask-many-questions AC-18 a node flag before another script does not make interview-record.mjs the script', () => {
  allows('node --no-warnings scripts/check.mjs .claude/hooks/interview-record.mjs');
});

test('specs-ask-many-questions AC-18 a variable no assignment sets passes after wc of interview-record.mjs', () => {
  allows('wc -l .claude/hooks/interview-record.mjs && node --test "$F"');
});

test('specs-ask-many-questions AC-18 a variable no assignment sets passes after git diff of interview-record.mjs', () => {
  allows('git diff -- .claude/hooks/interview-record.mjs; node --test $TESTS');
});

test('specs-ask-many-questions AC-18 node --check of interview-record.mjs passes', () => {
  allows('node --check .claude/hooks/interview-record.mjs');
});

// interview-minors AC-6, AC-18, AC-19: the main agent's printer/commit/PR instructions that only
// cite the hook pass; the other guards still judge the line; a subagent is judged as before.
export function decodeCommand(cell) {
  const m = String(cell).match(/^`(.*)`$/s);
  return (m ? m[1] : String(cell)).replaceAll('⏎', '\n').replaceAll('\\|', '|');
}
export function agentOf(cell) {
  return spans(cell)[0];
}

for (const row of specRows('interview-minors', 'AC-6')) {
  test(`interview-minors AC-6.${row.ex}: ${decodeCommand(row.comando).split('\n')[0]} → ${row.esperado}`, () => {
    assert.match(row.esperado, /^permitido/);
    allows(decodeCommand(row.comando));
  });
}

for (const row of specRows('interview-minors', 'AC-18')) {
  test(`interview-minors AC-18.${row.ex}: ${decodeCommand(row.comando)} → ${row.esperado}`, () => {
    const command = decodeCommand(row.comando);
    if (/^negado/.test(row.esperado)) {
      const res = denies(command);
      for (const s of spans(row['esperado: trecho do motivo'])) assert.ok(res.reason.includes(s), `the denial names \`${s}\`: ${res.reason}`);
    } else {
      assert.match(row.esperado, /^permitido/);
      allows(command);
    }
  });
}

for (const row of specRows('interview-minors', 'AC-19')) {
  test(`interview-minors AC-19.${row.ex}: ${agentOf(row['`agent_type`']) ?? 'main'} ${decodeCommand(row.comando).split('\n')[0]} → ${row.esperado}`, () => {
    const command = decodeCommand(row.comando);
    const agent = agentOf(row['`agent_type`']);
    if (/^negado/.test(row.esperado)) denies(command, agent);
    else {
      assert.match(row.esperado, /^permitido/);
      allows(command, agent);
    }
  });
}

// interview-minors AC-7, AC-8, AC-9, R-1: every other instruction stays judged; the escape text is
// honest; the node option lists are the 24.18.0 ones.
function codeSpan(cell) {
  const m = String(cell).match(/^(`+)\s?(.*?)\s?\1(?!`)/s);
  return (m ? m[2] : String(cell)).replaceAll('⏎', '\n').replaceAll('\\|', '|');
}

for (const row of specRows('interview-minors', 'AC-7')) {
  test(`interview-minors AC-7.${row.ex}: ${codeSpan(row.comando).split('\n')[0]} → ${row.esperado}`, () => {
    assert.match(row.esperado, /^negado/);
    const res = denies(codeSpan(row.comando));
    for (const s of spans(row['esperado: trecho do motivo'])) assert.ok(res.reason.includes(s), `the denial names \`${s}\`: ${res.reason}`);
  });
}

for (const row of specRows('interview-minors', 'AC-8')) {
  test(`interview-minors AC-8.${row.ex}: ${agentOf(row['`agent_type`']) ?? 'main'} ${codeSpan(row.comando)} → ${row.esperado}`, () => {
    const command = codeSpan(row.comando);
    const agent = agentOf(row['`agent_type`']);
    if (/^negado/.test(row.esperado)) {
      const res = denies(command, agent);
      for (const s of spans(row['esperado: trecho do motivo'])) assert.ok(res.reason.includes(s), `the denial names \`${s}\`: ${res.reason}`);
      for (const s of spans(row['esperado: trecho ausente do motivo'])) assert.ok(!res.reason.includes(s), `the denial must not say \`${s}\`: ${res.reason}`);
    } else {
      assert.match(row.esperado, /^permitido/);
      allows(command, agent);
    }
  });
}

for (const row of specRows('interview-minors', 'AC-9')) {
  test(`interview-minors AC-9.${row.ex}: ${codeSpan(row.comando)} → ${row.esperado}`, () => {
    const command = codeSpan(row.comando);
    if (/^negado/.test(row.esperado)) denies(command);
    else {
      assert.match(row.esperado, /^permitido/);
      allows(command);
    }
  });
}

test('interview-minors R-1 an exempt instruction joined to a denied one by any separator, either order, stays denied; a printer piped into a stdin consumer passes', () => {
  let seed = 20241112;
  const rnd = (n) => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed % n;
  };
  const pick = (list, k) => {
    const pool = [...list];
    const out = [];
    while (out.length < k && pool.length) out.push(pool.splice(rnd(pool.length), 1)[0]);
    return out;
  };
  const exempt = specRows('interview-minors', 'AC-6')
    .filter((r) => ['a', 'e', 'h'].includes(r.ex))
    .map((r) => decodeCommand(r.comando))
    .filter((c) => !c.includes('\n'));
  assert.ok(exempt.length >= 2, 'at least two single-line exempt instructions from AC-6');
  const denied = specRows('interview-minors', 'AC-7')
    .filter((r) => ['f', 'n', 'o'].includes(r.ex))
    .map((r) => codeSpan(r.comando))
    .filter((c) => !c.includes('\n'));
  denied.push('node .claude/hooks/interview-record.mjs < in.json');
  for (const e of pick(exempt, 3)) {
    for (const c of pick(denied, 2)) {
      for (const s of ['&&', ';', '||', '|']) {
        denies(`${e} ${s} ${c}`);
        denies(`${c} ${s} ${e}`);
      }
    }
  }
  const printers = ['echo node .claude/hooks/interview-record.mjs', "printf '%s\\n' .claude/hooks/interview-record.mjs"];
  const consumers = ['sh', 'bash', 'zsh', 'node -', 'python3', 'source /dev/stdin', 'sudo sh', 'env bash'];
  for (const k of pick(consumers, 5)) allows(`${printers[rnd(printers.length)]} | ${k}`);
});

// interview-minors AC-7 (gate round 1): a `cat` inside the substitution of a statement that carries
// text is text only when its output is that text; piped on, its input is judged as a script, and a
// text body that a consumer runs (`eval`) still reaches every guard.
const HOOK_RUN = 'node .claude/hooks/interview-record.mjs < in.json';
const SRC_WRITE = 'touch server/src/forged.ts';

test('interview-minors AC-7 a cat here-document piped to sh inside a commit message substitution is judged as a script', () => {
  denies(`git commit -m "$(cat <<'EOF' | sh\n${HOOK_RUN}\nEOF\n)"`);
});

test('interview-minors AC-7 a cat here-string piped to sh inside an echo substitution is judged as a script', () => {
  denies(`echo "$(cat <<< '${HOOK_RUN}' | sh)"`);
});

test('interview-minors AC-7 a cat here-document piped to bash inside a PR body substitution is judged as a script', () => {
  denies(`gh pr create --title t --body "$(cat <<'EOF' | bash\n${HOOK_RUN}\nEOF\n)"`);
});

test('interview-minors AC-7 the text of a cat here-document printed by echo and run by eval is judged', () => {
  denies(`eval "$(echo "$(cat <<'EOF'\n${HOOK_RUN}\nEOF\n)")"`);
});

test('interview-minors AC-7 the text of a cat here-document printed by echo and used as the command is judged', () => {
  denies(`$(echo "$(cat <<'EOF'\n.claude/hooks/interview-record.mjs\nEOF\n)") < in.json`);
});

test('interview-minors AC-7 the stage guard judges a cat here-document piped to sh inside a commit message substitution', () => {
  const res = denies(`git commit -m "$(cat <<'EOF' | sh\n${SRC_WRITE}\nEOF\n)"`);
  assert.ok(res.reason.includes('server/src/forged.ts'), res.reason);
});

test('interview-minors AC-7 the stage guard judges a cat here-document piped to sh inside an echo substitution', () => {
  const res = denies(`echo "$(cat <<'EOF' | sh\n${SRC_WRITE}\nEOF\n)"`);
  assert.ok(res.reason.includes('server/src/forged.ts'), res.reason);
});

test('interview-minors AC-7 the stage guard judges the text of a cat here-document printed by echo and run by eval', () => {
  const res = denies(`eval "$(echo "$(cat <<'EOF'\n${SRC_WRITE}\nEOF\n)")"`);
  assert.ok(res.reason.includes('server/src/forged.ts'), res.reason);
});

test('interview-minors AC-6 the here-document of git commit -F - piped to sh is text to the hook guard and still judged by the stage guard', () => {
  allows(`git commit -F - <<'EOF' | sh\n${HOOK_RUN}\nEOF`);
  const res = denies(`git commit -F - <<'EOF' | sh\n${SRC_WRITE}\nEOF`);
  assert.ok(res.reason.includes('server/src/forged.ts'), res.reason);
});

test('interview-minors AC-7 a cat whose output is redirected inside a commit message substitution is not its text', () => {
  allows(`git commit -m "$(cat <<'EOF'\nfix: .claude/hooks/interview-record.mjs\nEOF\n)"`);
  denies(`git commit -m "$(cat <<'EOF' > docs/notas.md\nfix: .claude/hooks/interview-record.mjs\nEOF\n)"`);
});

// interview-minors AC-6 (gate round 2): the here-document of a statement that carries text is that
// text (`git commit -F -`) or input it ignores, wherever its output goes; `xargs` in front makes it
// the words of the command it runs, judged as a script when piped on.
test('interview-minors AC-6 git commit -F - here-document citing the hook with the output piped to tail passes', () => {
  allows(`git commit -F - <<'EOF' 2>&1 | tail -3\nfix: .claude/hooks/interview-record.mjs reads the hand-back\nEOF`);
});

test('interview-minors AC-7 the here-document xargs reads into echo, piped to sh, is judged as a script', () => {
  const res = denies(`xargs echo <<'EOF' | sh\n${HOOK_RUN}\nEOF`);
  assert.ok(res.reason.includes('interview-record'), res.reason);
});
