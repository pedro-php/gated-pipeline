// Fix heavy-queue-hotfix-priority-preempt — the `preemptGraceMinutes` key of
// the machine's heavy-queue configuration (AC-5) and its way through
// `config-question` and the user's answer (AC-6).
// The file is the throwaway queue dir's config.json (HEAVY_SLOT_DIR), never
// this machine's.
// Run: node --test .claude/hooks/heavy-preempt-config.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { makeRepo } from './test-kit.mjs';
import { scrubEnv, childEnv, tmp, join, existsSync, readFileSync, writeConfig, runCli } from './heavy-kit.mjs';
import { specRows, ticks, unticked, jsonCell } from './heavy-preempt-kit.mjs';

scrubEnv();

const KEY = 'preemptGraceMinutes';
const ORIGINS = ['default', 'file', 'env'];

// Every object nested in `v` (v included).
function objects(v, out = []) {
  if (v && typeof v === 'object') {
    out.push(v);
    for (const x of Object.values(v)) objects(x, out);
  }
  return out;
}

// `heavy-slot.mjs config` → { value, origin, invalidText }. The value is the
// number under `preemptGraceMinutes`; the origin, the `default|file|env` under
// the same key elsewhere in the output.
function graceConfig(dir, env = {}) {
  const r = runCli(['config'], { env: { HEAVY_SLOT_DIR: dir, ...env } });
  assert.equal(r.status, 0, `heavy-slot.mjs config exits 0: ${r.stderr}`);
  let out;
  try {
    out = JSON.parse(r.stdout.trim());
  } catch {
    assert.fail(`heavy-slot.mjs config prints one JSON line: ${r.stdout}`);
  }
  const holders = objects(out).filter((o) => !Array.isArray(o) && Object.hasOwn(o, KEY));
  const valueHolder = holders.find((o) => typeof o[KEY] === 'number');
  const originHolder = holders.find((o) => ORIGINS.includes(o[KEY]));
  assert.ok(valueHolder, `the effective configuration carries ${KEY}: ${r.stdout}`);
  assert.ok(originHolder, `the origin of ${KEY} is shown: ${r.stdout}`);
  assert.ok('invalid' in out, `the output carries \`invalid\`: ${r.stdout}`);
  return { value: valueHolder[KEY], origin: originHolder[KEY], invalidText: JSON.stringify(out.invalid ?? null) };
}

function envOf(cell) {
  const t = ticks(cell);
  if (!t.length) {
    assert.match(cell.trim(), /^—$/, `no setup for environment "${cell}"`);
    return {};
  }
  const m = /^([A-Z_][A-Z0-9_]*)=(.*)$/.exec(t[0]);
  if (!m) throw new Error(`no setup for environment "${cell}"`);
  return { [m[1]]: m[2] };
}

// "ausente" → no file; "`<text>`" → the file with that exact text.
function queueDirWith(cell) {
  const dir = tmp('heavy-pre-cfg-');
  if (!/^ausente$/.test(cell.trim())) writeConfig(dir, unticked(cell));
  return dir;
}

const yesNo = (b) => (b ? 'sim' : 'não');

// ---------------------------------------------------------------------- AC-5

for (const row of specRows('heavy-queue-hotfix-priority-preempt', 'AC-5')) {
  test(`AC-5.${row.ex}: config.json ${row['`config.json`']}, env ${row.ambiente} → preemptGraceMinutes ${row['esperado: valor']} from ${row['esperado: origem']}, invalid cites it: ${row['esperado: `invalid` cita `preemptGraceMinutes`']}`, () => {
    const dir = queueDirWith(row['`config.json`']);
    const c = graceConfig(dir, envOf(row.ambiente));
    assert.equal(c.value, Number(row['esperado: valor']), 'value');
    assert.equal(c.origin, unticked(row['esperado: origem']), 'origin');
    assert.equal(yesNo(c.invalidText.includes(KEY)), row['esperado: `invalid` cita `preemptGraceMinutes`'], `invalid: ${c.invalidText}`);
  });
}

// ---------------------------------------------------------------------- AC-6

const SESSION = 's-1';

// The PostToolUse payload of AskUserQuestion, run through answer-gate.mjs of
// a throwaway repo with the queue dir in HEAVY_SLOT_DIR.
function answer(dir, questionText, label) {
  const root = makeRepo();
  const payload = {
    session_id: SESSION,
    hook_event_name: 'PostToolUse',
    cwd: root,
    tool_name: 'AskUserQuestion',
    tool_input: { questions: [{ question: questionText, header: 'Fila pesada', multiSelect: false, options: [{ label: 'Definir' }, { label: 'Manter' }] }] },
    tool_response: { answers: { [questionText]: label } },
  };
  const r = spawnSync(process.execPath, [join(root, '.claude', 'hooks', 'answer-gate.mjs')], {
    cwd: root,
    input: JSON.stringify(payload),
    encoding: 'utf8',
    env: childEnv({ HEAVY_SLOT_DIR: dir }),
  });
  rmSync(root, { recursive: true, force: true });
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
}

const rawConfig = (dir) => (existsSync(join(dir, 'config.json')) ? readFileSync(join(dir, 'config.json'), 'utf8') : null);

const AC6 = specRows('heavy-queue-hotfix-priority-preempt', 'AC-6');

for (const row of AC6) {
  test(`AC-6.${row.ex}: ${row['comando ou resposta']} with config.json ${row['`config.json` antes']} → ${row['esperado: saída']}, exit ${row['esperado: exit']}, config.json ${row['esperado: `config.json` depois']}`, () => {
    const dir = queueDirWith(row['`config.json` antes']);
    const what = row['comando ou resposta'];
    const command = /^`heavy-slot\.mjs (config-question \S+ \S+)`$/.exec(what.trim());
    let r;
    if (command) {
      r = runCli(command[1].split(' '), { env: { HEAVY_SLOT_DIR: dir } });
    } else {
      const ans = /^resposta `(Definir|Manter)` à pergunta da linha (\w)$/.exec(what.trim());
      if (!ans) throw new Error(`AC-6.${row.ex}: no setup for "${what}"`);
      const asked = AC6.find((x) => x.ex === ans[2]);
      assert.ok(asked, `AC-6: row ${ans[2]} exists`);
      r = answer(dir, unticked(asked['esperado: saída']), ans[1]);
    }
    assert.equal(r.status, Number(row['esperado: exit']), `exit: ${r.stdout}${r.stderr}`);
    const said = row['esperado: saída'];
    if (/^—$/.test(said.trim())) {
      assert.equal(r.stdout.trim(), '', 'nothing is printed');
    } else if (r.status === 0) {
      let out = null;
      try {
        out = JSON.parse(r.stdout.trim());
      } catch {
        /* asserted below */
      }
      assert.deepEqual(out, { question: unticked(said), approve: 'Definir', reject: 'Manter' }, `the question: ${r.stdout}`);
    } else {
      assert.equal(r.stdout.trim(), '', 'a refusal prints no question');
      assert.ok(r.stderr.split('\n').some((l) => l.trim() === unticked(said)), `stderr says "${unticked(said)}": ${r.stderr}`);
    }
    const after = row['esperado: `config.json` depois'];
    if (/^ausente$/.test(after.trim())) assert.equal(rawConfig(dir), null, 'no config.json');
    else {
      let parsed = null;
      try {
        parsed = JSON.parse(rawConfig(dir));
      } catch {
        /* asserted below */
      }
      assert.deepEqual(parsed, jsonCell(after), `config.json: ${rawConfig(dir)}`);
    }
  });
}
