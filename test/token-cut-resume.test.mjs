// Fix token-cut-stage-session-slices-effort — AC-4, AC-5, AC-6: `wf.mjs resume`
// (the next step of the main agent, from the item's state) and
// `wf.mjs resume --slices` (the stage agent's first command; it records itself
// in `state.stageAgents`). Black-box through the CLI on fixture git repos.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/token-cut-resume.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { write } from './test-kit.mjs';
import { cleanup, fixtureEnv, fixtureRepo, ok, patchState, spans, state, walkItem, wfx } from './token-diet-kit.test.mjs';
import { interfaceFingerprint, rowsFingerprint } from './spec-rows.mjs';
import { stageProtocol } from './protocol-slices.mjs';
import { specApprovalPath } from './state.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
const SLUG = 'token-cut-stage-session-slices-effort';
after(cleanup);

const STAGES = ['specs', 'tests', 'implementation', 'validation', 'docs', 'done'];
const typeOf = (cell) => /^(feature|fix|hotfix)\b/.exec(String(cell).trim())?.[1] ?? 'fix';
const stageIn = (cell) => spans(cell).find((s) => STAGES.includes(s));

// An item of `type` standing in `stage`. Stages past `tests` are reached by
// patching the state of an item walked to `tests` (the walk itself is not
// what is under test); `hotfix` walks to `implementation`.
function item(root, env, { type = 'fix', stage = 'tests', slug = 'x' } = {}) {
  if (type === 'hotfix') walkItem(root, { slug, type, stage: 'implementation', env });
  else walkItem(root, { slug, type, stage: stage === 'specs' ? 'specs' : 'tests', env });
  if (type === 'hotfix' ? stage !== 'implementation' : STAGES.indexOf(stage) > 1) patchState(root, (s) => (s.stage = stage));
}
const record = (root, stage, n, launches) =>
  patchState(root, (s) => {
    s.stageAgents = { stage, recipients: Array.from({ length: n }, (_, i) => `seed-${i + 1}`), launches };
  });
const approve = (root, patch = {}) => {
  const s = state(root);
  const text = readFileSync(join(root, s.artifacts.doc), 'utf8');
  mkdirSync(join(root, '.claude', 'state'), { recursive: true });
  writeFileSync(specApprovalPath(root), JSON.stringify({ slug: s.slug ?? 'x', rowsFingerprint: rowsFingerprint(text), interfaceFingerprint: interfaceFingerprint(text), ...patch }));
};

const resume = (root, env, args = []) => wfx(root, ['resume', ...args], env);

// ------------------------------------------------------------------ AC-4

for (const row of specRows('token-cut-stage-session-slices-effort', 'AC-4')) {
  test(`${SLUG} AC-4.${row.ex}: ${row['estado do item']} [${row['registro do estágio (`recipients`/`launches`)']}] → ${row['esperado: `action`']}`, () => {
    const cell = row['estado do item'];
    const reg = /^(\d+)\/(\d+)$/.exec(String(row['registro do estágio (`recipients`/`launches`)']).trim());
    const root = fixtureRepo();
    const env = fixtureEnv(root);
    const wantExit = Number(row['esperado: exit']);
    if (/^nenhum item/.test(cell)) {
      const r = resume(root, env);
      assert.equal(r.status, wantExit);
      assert.equal(r.stdout, '');
      assert.match(r.stderr, /wf: no active item/);
      return;
    }
    const stage = stageIn(cell);
    item(root, env, { type: typeOf(cell), stage });
    if (stage === 'specs' && /aprovação/.test(cell)) {
      if (/rowsFingerprint. de uma versão anterior/.test(cell)) approve(root, { rowsFingerprint: 'old'.repeat(21) });
      else if (/interfaceFingerprint. de uma versão anterior/.test(cell)) approve(root, { interfaceFingerprint: 'old'.repeat(21) });
      else approve(root);
    }
    const recStage = /registro de `(\w+)`/.exec(cell)?.[1] ?? stage;
    if (reg) record(root, recStage, Number(reg[1]), Number(reg[2]));
    const r = resume(root, env);
    assert.equal(r.status, wantExit, r.stderr);
    assert.ok(r.json, `one JSON line: ${r.stdout}`);
    assert.equal(r.json.action, spans(row['esperado: `action`'])[0]);
    const wantResp = String(row['esperado: `respawn`']).trim();
    if (wantResp === 'ausente') assert.ok(!('respawn' in r.json), 'respawn absent');
    else assert.equal(r.json.respawn, spans(wantResp)[0] === 'true');
    if (r.json.action === 'spawn-stage' && reg) {
      const s = state(root);
      const was = recStage === stage ? Number(reg[2]) : 0;
      assert.equal(s.stageAgents.launches, was + 1, 'launches +1 recorded');
      assert.equal(s.stageAgents.stage, stage);
    }
  });
}

test(`${SLUG} AC-4: bail does not count another launch`, () => {
  const root = fixtureRepo();
  const env = fixtureEnv(root);
  item(root, env, { stage: 'tests' });
  record(root, 'tests', 2, 2);
  assert.equal(resume(root, env).json?.action, 'bail');
  assert.equal(state(root).stageAgents.launches, 2);
});

// ------------------------------------------------------------------ AC-5

const KEYS = ['item', 'type', 'stage', 'root', 'doc', 'round', 'action', 'recipients', 'launches'];
const long = (n) => 'a'.repeat(n);

for (const row of specRows('token-cut-stage-session-slices-effort', 'AC-5')) {
  test(`${SLUG} AC-5.${row.ex}: ${row['estado / ambiente']} → ${row['esperado']}`, () => {
    const want = row['esperado'];
    let root;
    let env;
    let r;
    switch (row.ex) {
      case 'a':
      case 'b':
      case 'c': {
        root = fixtureRepo();
        env = fixtureEnv(root);
        item(root, env, { slug: 'item-x', stage: 'tests' });
        let doc = state(root).artifacts.doc;
        if (row.ex === 'c') {
          doc = spans(row['estado / ambiente']).find((s) => s.endsWith('.md'));
          write(root, doc, '# Fix: item-x\n');
          patchState(root, (s) => (s.artifacts.doc = doc));
        }
        r = resume(root, env);
        assert.equal(r.status, 0, r.stderr);
        assert.ok(r.json, `a JSON line: ${r.stderr}`);
        for (const k of KEYS) assert.ok(k in r.json, `key ${k}`);
        assert.equal(r.json.item, 'item-x');
        assert.equal(r.json.stage, 'tests');
        assert.equal(r.json.root, root);
        assert.equal(r.json.doc, doc);
        assert.equal(r.json.round, 0);
        assert.equal(r.json.agent, 'pipeline-stage');
        const needle = row.ex === 'a' ? 'item-x' : row.ex === 'b' ? spans(want)[1] : doc;
        assert.ok(r.json.brief.includes(needle), `brief has ${needle}`);
        assert.ok(r.json.brief.includes('tests') && r.json.brief.includes(root), 'brief names stage and root');
        break;
      }
      case 'd': {
        let dir = realpathSync(tmpdir());
        let i = 0;
        while (300 - 7 - 6 - (dir.length + 1 + 20) > 20) dir = join(dir, `${long(19)}${i++ % 10}`);
        dir = join(dir, long(300 - 7 - 6 - dir.length - 1));
        mkdirSync(dir, { recursive: true });
        const old = process.env.TMPDIR;
        process.env.TMPDIR = dir;
        try {
          root = fixtureRepo();
        } finally {
          if (old === undefined) delete process.env.TMPDIR;
          else process.env.TMPDIR = old;
        }
        assert.ok(root.length <= 300 && root.length >= 290, `root length ${root.length}`);
        env = fixtureEnv(root);
        item(root, env, { slug: long(64), stage: 'tests' });
        r = resume(root, env);
        assert.equal(r.status, 0, r.stderr);
        assert.ok(r.json, 'a JSON line');
        assert.ok(r.json.brief.length <= 1200, `brief ${r.json.brief.length}`);
        assert.ok(Buffer.byteLength(r.stdout.trimEnd()) <= 2000, `line ${Buffer.byteLength(r.stdout)} bytes`);
        break;
      }
      case 'e': {
        root = fixtureRepo();
        env = fixtureEnv(root);
        item(root, env, { stage: 'tests' });
        patchState(root, (s) => (s.testLock = { ...(s.testLock ?? {}), files: Array.from({ length: 300 }, (_, i) => `server/src/m${i}/f${i}.spec.ts`) }));
        r = resume(root, env);
        assert.equal(r.status, 0, r.stderr);
        assert.ok(r.json, 'a JSON line');
        assert.ok(!('testLock' in r.json) && !('protocol' in r.json));
        assert.equal(r.stdout.trimEnd().split('\n').length, 1);
        break;
      }
      case 'f':
      case 'g':
      case 'h':
      case 'i': {
        root = fixtureRepo();
        env = fixtureEnv(root);
        const stage = row.ex === 'f' || row.ex === 'i' ? 'tests' : 'docs';
        item(root, env, { stage });
        const n = row.ex === 'f' || row.ex === 'g' ? 1 : 2;
        record(root, stage, n, n);
        r = resume(root, env);
        assert.equal(r.status, 0, r.stderr);
        assert.ok(r.json, 'a JSON line');
        if (row.ex === 'f') {
          assert.equal(r.json.recipients, 1);
          assert.equal(r.json.launches, 2);
          assert.equal(state(root).stageAgents.launches, 2);
        } else if (row.ex === 'g') {
          assert.equal(typeof r.json.brief, 'string');
          assert.equal(r.json.agent, 'pipeline-stage');
          assert.equal(r.json.action, 'publish-summary');
        } else if (row.ex === 'h') {
          assert.ok(!('brief' in r.json) && !('agent' in r.json));
        } else {
          // `reason` = `<value>`: the expected value is the span after `=`.
          assert.equal(r.json.reason, spans(want.slice(want.indexOf('=') + 1))[0]);
        }
        break;
      }
      case 'j': {
        root = fixtureRepo();
        env = fixtureEnv(root);
        item(root, env, { stage: 'tests' });
        patchState(root, (s) => delete s.artifacts.doc);
        r = resume(root, env);
        assert.equal(r.status, 0, r.stderr);
        assert.ok(r.json, 'a JSON line');
        assert.equal(r.json.doc, null);
        break;
      }
      case 'k':
      case 'l': {
        root = fixtureRepo();
        env = fixtureEnv(root);
        item(root, env, { stage: 'tests' });
        patchState(root, (s) => (s.session = 'sess-a'));
        r = resume(root, { ...env, CLAUDE_CODE_SESSION_ID: row.ex === 'k' ? 'sess-b' : undefined });
        assert.equal(r.status, 0, r.stderr);
        assert.equal(state(root).session, row.ex === 'k' ? 'sess-b' : 'sess-a');
        break;
      }
      default:
        assert.fail(`row ${row.ex} understood`);
    }
  });
}

test(`${SLUG} AC-5: the state written by resume stays readable`, () => {
  const root = fixtureRepo();
  const env = fixtureEnv(root);
  item(root, env, { stage: 'tests' });
  ok(resume(root, env), 'resume');
  assert.ok(state(root), 'state parses after resume');
  assert.ok(resume(root, env).json?.action, 'second resume reads the written state');
});

// ------------------------------------------------------------------ AC-6

function listOf(cell) {
  const m = /\[([^\]]*)\]/.exec(String(cell));
  return m ? m[1].split(',').map((x) => x.trim()).filter(Boolean) : [];
}

const AC6 = specRows('token-cut-stage-session-slices-effort', 'AC-6');
const callerOf = (who) => /--recipient\s+(agent-\w+)/.exec(who)?.[1];
const argsOf = (who) => ['--slices', ...(callerOf(who) ? ['--recipient', callerOf(who)] : [])];
function envOf(env, who) {
  const e = { ...env };
  const envSess = /ambiente `(sess-\w)`/.exec(who)?.[1];
  if (envSess) e.CLAUDE_CODE_SESSION_ID = envSess;
  if (/ambiente sem sessão/.test(who)) e.CLAUDE_CODE_SESSION_ID = undefined;
  return e;
}

for (const row of AC6) {
  test(`${SLUG} AC-6.${row.ex}: ${row.estado} / ${row['quem chama']} → exit ${row['esperado: exit']}`, () => {
    const root = fixtureRepo();
    const env = fixtureEnv(root);
    // "o de a, depois de a": row a's state, then row a's call; this row's call
    // runs in row a's environment (same conversation) unless it names its own.
    const rowA = /depois de a/.test(row.estado) ? AC6.find((x) => x.ex === 'a') : null;
    const cell = rowA ? rowA.estado : row.estado;
    const who = row['quem chama'];
    const callEnv = envOf(rowA && !/ambiente/.test(who) ? envOf(env, rowA['quem chama']) : env, who);
    const args = argsOf(who);
    if (/^nenhum item/.test(cell)) {
      const r = resume(root, callEnv, args);
      assert.equal(r.status, 1);
      assert.equal(r.stdout, '');
      assert.match(r.stderr, /wf: no active item/);
      return;
    }
    const stage = stageIn(cell);
    item(root, env, { type: typeOf(cell), stage });
    const sess = /sessão `(sess-\w)`/.exec(cell)?.[1];
    if (sess) patchState(root, (s) => (s.session = sess));
    if (/launches. 1/.test(cell)) record(root, 'tests', 0, 1);
    if (/registro de `tests`/.test(cell)) record(root, 'tests', 2, 2);
    if (rowA) {
      const first = resume(root, envOf(env, rowA['quem chama']), argsOf(rowA['quem chama']));
      assert.equal(first.status, 0, first.stderr);
    }
    const before = JSON.stringify(state(root).stageAgents ?? null);
    const r = resume(root, callEnv, args);
    const wantExit = Number(row['esperado: exit']);
    assert.equal(r.status, wantExit, r.stderr);
    const outCell = String(row['esperado: stdout']);
    if (wantExit === 1) {
      assert.equal(r.stdout, '', 'nothing on stdout');
      assert.ok(r.stderr.includes(spans(outCell)[0]), `stderr has ${spans(outCell)[0]}: ${r.stderr}`);
      assert.equal(JSON.stringify(state(root).stageAgents ?? null), before, 'state untouched');
      return;
    }
    assert.ok(r.json, `JSON line: ${r.stdout.slice(0, 200)}`);
    assert.deepEqual(r.json.protocol, stageProtocol(root, typeOf(cell), stage));
    const sa = state(root).stageAgents;
    const wantCell = String(row['esperado: `stageAgents`']);
    assert.equal(sa.stage, spans(wantCell)[0]);
    assert.deepEqual(sa.recipients, listOf(wantCell));
    assert.equal(sa.launches, Number(/launches` (\d+)/.exec(wantCell)[1]));
  });
}

// The report rule the brief hands the stage agent is the one of AC-2.
const REPORT_KEYS = ['MODEL:', 'STAGE:', 'RESULT:', 'NEXT:', 'POINTERS:'];
function assertReportRule(brief, where) {
  const rule = brief.split('\n').find((l) => l.startsWith('Report:'));
  assert.ok(rule, `${where}: a Report: line in ${brief}`);
  assert.match(rule, /\b1500 characters\b/, `${where}: the 1500-character cap`);
  for (const k of REPORT_KEYS) assert.ok(rule.includes(k), `${where}: line ${k}`);
  assert.match(rule, /ids and paths only/, `${where}: pointers are ids and paths`);
  assert.match(rule, /no log or test excerpts/, `${where}: no excerpts`);
  assert.match(rule, /no customer data/, `${where}: no customer data`);
  assert.doesNotMatch(brief, /commands and their exit codes|files changed/, `${where}: asks nothing past the AC-2 lines`);
}

test(`${SLUG} AC-5: the brief carries the AC-2 report rule (1500 characters, MODEL:/STAGE:/RESULT:/NEXT:/POINTERS:, ids and paths only) and still fits 1200`, async () => {
  const root = fixtureRepo();
  const env = fixtureEnv(root);
  item(root, env, { slug: 'item-x', stage: 'tests' });
  const r = resume(root, env);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.json?.action, 'spawn-stage', r.stdout);
  assertReportRule(r.json.brief, 'resume');
  const { briefFor } = await import('./stage-resume.mjs');
  const slug = long(64);
  for (const stage of STAGES.slice(1, 5)) {
    const brief = briefFor({ item: slug, stage, root: `/${long(299)}`, doc: `docs/fixes/2026-10-26-${slug}.md` });
    assertReportRule(brief, `briefFor ${stage}`);
    assert.ok(brief.length <= 1200, `brief ${brief.length} at slug 64 / root 300`);
  }
});
