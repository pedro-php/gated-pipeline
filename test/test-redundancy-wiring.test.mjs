// Fix test-redundancy-reduce, run `wiring` — where the existing modules call the
// new test-fold functions: AC-11 (conventionGreps/mechanicFailed/renderFacts),
// AC-12 (mutantNameHits), AC-14 (red-check, acCoverage, acEvidence read ids
// through itemIdsIn), AC-15 (agent/stage/template texts), AC-17/AC-18
// (guard-stage + unlock-record + lock-restore: append-only edits of locked
// tests), AC-19 (testLockFacts.appends), AC-29 (summary page lines), R-1.
// The approved example rows are the cases.
// Run: node --test .claude/hooks/test-redundancy-wiring.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync, mkdtempSync, mkdirSync, rmSync, copyFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { makeRepo, write, read, commitAll, wf, hook, HOOKS } from './test-kit.mjs';
import { snapshotTree } from './gate-diff.mjs';
import { protectedVersions } from './state.mjs';
import { conventionGreps, mechanicFailed, renderFacts } from './gate-mechanic.mjs';
import { mutantNameHits } from './test-weight.mjs';
import { redCheck } from './red-check.mjs';
import { testLockFacts, decide } from './summary-facts.mjs';
import * as pageMod from './summary-page.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
const { renderPage, visibleText } = pageMod;
const REPO = join(HOOKS, '..', '..');
const SLUG_ITEM = 'exemplo-item';

const NONE = /^\((nenhum|nenhuma|vazio)\)$/;
const isNone = (cell) => NONE.test(String(cell).trim());
const list = (cell) => (isNone(cell) ? [] : String(cell).split(' · '));
const yes = (cell) => {
  assert.ok(cell === 'sim' || cell === 'não', `a yes/no cell: ${cell}`);
  return cell === 'sim';
};
const unq = (cell) => String(cell).replace(/^`(.*)`$/, '$1');
const done = (root) => rmSync(root, { recursive: true, force: true });

// A clean round's FACTS; only `greps` comes from the fixture.
const cleanFacts = (greps) => ({
  scope: 'specific',
  round: 1,
  tier: 'reduced',
  axes: [],
  files: [],
  commands: [],
  greps,
  db: { run: false, reason: 'no repository changed' },
  weakened: 'clean',
  mutants: 'clean',
  specRows: 'clean',
  registry: 'clean',
  okfBundle: 'ok',
  lenses: [],
});

// ------------------------------------------------------------------- AC-11

const CHAT = 'server/src/chat';
const FORK = `${CHAT}/send.service.fork.spec.ts`;

// A repo whose `development` holds send.service.ts + send.service.spec.ts and
// whose branch added `added` (lines in the `added` list conventionGreps reads).
function foldRepo(addedFiles) {
  const root = makeRepo({
    [`${CHAT}/send.service.ts`]: 'export const s = 1;\n',
    [`${CHAT}/send.service.spec.ts`]: "it('a', () => {})\n",
  });
  const added = [];
  for (const f of addedFiles) {
    write(root, f, "it('b', () => {})\n");
    added.push({ file: f, line: 1, text: "it('b', () => {})" });
  }
  commitAll(root, 'item');
  return { root, added };
}

for (const row of specRows('test-redundancy-reduce', 'AC-11')) {
  test(`AC-11.${row.ex}: greps.fold ${row['greps.fold']}, justificados ${row['arquivos justificados']} → mechanicFailed ${row['esperado: mechanicFailed']}`, () => {
    const fails = yes(row['esperado: mechanicFailed']);
    const wantFacts = isNone(row['esperado: FATOS contém']) ? null : row['esperado: FATOS contém'];
    const hasHit = !isNone(row['greps.fold']);
    const justified = !isNone(row['arquivos justificados']);

    // (1) the facts as the rows give them: `greps.fold` is a list of hit strings.
    const { root: r0, added: a0 } = foldRepo([]);
    const base = conventionGreps({ root: r0, files: [], doc: '', tests: [], added: a0 });
    done(r0);
    const direct = { ...base, fold: hasHit ? [row['greps.fold']] : [] };
    assert.equal(mechanicFailed(cleanFacts(direct)), fails, 'mechanicFailed over greps.fold');
    if (hasHit) assert.ok(renderFacts(cleanFacts(direct)).includes(wantFacts), 'FATOS show the fold hit');

    // (2) the same case through conventionGreps on a real tree.
    const { root, added } = foldRepo(hasHit || justified ? [FORK] : []);
    const doc = justified ? `## Arquivos de teste novos\n- \`${FORK}\` — suíte lenta isolada\n` : '';
    const greps = conventionGreps({ root, files: [], doc, tests: [], added });
    assert.ok(Array.isArray(greps.fold), `conventionGreps().fold is a list: ${JSON.stringify(greps.fold)}`);
    assert.equal(greps.fold.length, hasHit ? 1 : 0, JSON.stringify(greps.fold));
    if (hasHit)
      assert.equal(
        greps.fold[0],
        `arquivo de teste novo em módulo com testes: ${FORK} → ${CHAT}/send.service (1 existentes)`,
      );
    assert.equal(mechanicFailed(cleanFacts(greps)), fails, 'mechanicFailed over conventionGreps');
    const text = renderFacts(cleanFacts(greps));
    if (hasHit) assert.ok(text.includes('arquivo de teste novo em módulo com testes'), text);
    if (justified) assert.ok(text.includes(`fold justificado: ${FORK}`), text);
    else assert.ok(!text.includes('fold justificado:'), text);
    done(root);
  });
}

// ------------------------------------------------------------------- AC-12

for (const row of specRows('test-redundancy-reduce', 'AC-12')) {
  test(`AC-12.${row.ex}: mutantNameHits(${row.adicionado}) → ${row['esperado: acerto']}`, () => {
    const hits = mutantNameHits([row.adicionado]);
    if (yes(row['esperado: acerto'])) {
      assert.equal(hits.length, 1, JSON.stringify(hits));
      assert.ok(hits[0].includes(row.adicionado), hits[0]);
    } else assert.deepEqual(hits, []);
  });
}

// ------------------------------------------------------------------- AC-14
// The rows say `C2` for "criterion 2"; the spec's criteria are `AC-n`, so the
// title is read with `C<n>` as `AC-<n>` (a bare id in a file that existed on
// the base is not credited; with the item's slug in front it is).

const ac = (title) => unq(title).replace(/\bC(\d+)/g, 'AC-$1');
const ASSERT_IMPORT = "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\n";
const failing = (title) => `test('${title}', () => {\n  assert.equal(1, 2);\n});\n`;
const DOC_AC2 = '# Fix: exemplo item\n\n## Especificações\n- [ ] **AC-2** — dois\n\n## Validação\n- Escopo: all · Resultado: PASS\n';

// A repo with the item started (so the state names the slug and the doc). The
// base holds `lib/e.test.mjs` when it existed there; the item touches it or
// adds it. Returns { root, rel, doc, slug }.
function itemRepo(row, { submodule = false } = {}) {
  const title = ac(row['título do teste']);
  const existed = row['arquivo existia na base'] === 'sim';
  const rel = 'lib/e.test.mjs';
  const root = makeRepo(existed ? { [rel]: `${ASSERT_IMPORT}test('base', () => {});\n${/^AC-/.test(title) ? failing(title) : ''}` } : { 'README.md': 'x\n' });
  const started = wf(root, ['start', SLUG_ITEM, 'fix', 'auto']);
  assert.equal(started.status, 0, started.stderr);
  const slug = started.json?.slug ?? SLUG_ITEM;
  const docRel = started.json.artifacts.doc;
  const bare = /^AC-/.test(title);
  if (existed) write(root, rel, read(root, rel) + (bare ? '// touched by the item\n' : failing(title.startsWith(slug) ? title : `${slug} ${title}`)));
  else write(root, rel, `${ASSERT_IMPORT}${failing(title)}`);
  write(root, docRel, DOC_AC2);
  commitAll(root, 'item');
  return { root, rel, docRel, slug };
}

const credits = (row) => yes(row['esperado: critério 2 creditado']);

for (const row of specRows('test-redundancy-reduce', 'AC-14')) {
  test(`AC-14.${row.ex}: ${row['leitor']}, ${row['arquivo existia na base']}, ${row['título do teste']} → creditado ${row['esperado: critério 2 creditado']}`, () => {
    const reader = row['leitor'];
    if (row['arquivo existia na base'].startsWith('não, expandido')) return submoduleCase(row);
    const { root, rel, docRel } = itemRepo(row);
    const doc = readFileSync(join(root, docRel), 'utf8');
    if (reader === 'red-check') {
      const res = redCheck(root, doc);
      if (credits(row)) assert.ok(res.okAcs.includes('AC-2'), `AC-2 credited by red-check: ${JSON.stringify(res)}`);
      else {
        assert.ok(res.missing.includes('AC-2'), `AC-2 not credited by red-check: ${JSON.stringify(res)}`);
        assert.equal(res.ok, false);
      }
    } else if (reader === 'acCoverage') {
      const g = conventionGreps({ root, files: [rel], doc, tests: [rel], added: [] });
      assert.ok(typeof g.acCoverage === 'object', JSON.stringify(g.acCoverage));
      if (credits(row)) assert.ok(g.acCoverage.covered.includes('AC-2'), JSON.stringify(g.acCoverage));
      else assert.ok(g.acCoverage.uncovered.includes('AC-2'), JSON.stringify(g.acCoverage));
    } else {
      const f = factsOf(root);
      const ev = f.acEvidence.find((a) => a.id === 'AC-2');
      assert.equal(ev?.verified, credits(row), JSON.stringify(ev));
    }
    done(root);
  });
}

function factsOf(root) {
  const r = spawnSync('node', [join(root, '.claude', 'hooks', 'summary-facts.mjs')], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, CLAUDE_CODE_SESSION_ID: 's-1' },
  });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}

// Row h: the test sits in a submodule — the main repository's tree holds only
// the gitlink, so the file counts as new and its bare id is credited.
function submoduleCase(row) {
  const FILE_OK = ['-c', 'protocol.file.allow=always'];
  const sh = (cwd, ...args) => {
    const r = spawnSync('git', [...FILE_OK, ...args], { cwd, encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
    return r.stdout;
  };
  const ident = (dir) => {
    sh(dir, 'config', 'user.email', 't@t');
    sh(dir, 'config', 'user.name', 't');
  };
  const put = (root, path, text) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  const title = ac(row['título do teste']);
  const src = mkdtempSync(join(tmpdir(), 'wt-wiring-src-'));
  sh(src, 'init', '-q', '-b', 'main');
  ident(src);
  put(src, 'web.test.mjs', `${ASSERT_IMPORT}test('base', () => {});\n`);
  sh(src, 'add', '-A');
  sh(src, 'commit', '-qm', 'src');
  const root = mkdtempSync(join(tmpdir(), 'wt-wiring-sub-'));
  mkdirSync(join(root, '.claude', 'hooks'), { recursive: true });
  for (const f of readdirSync(HOOKS).filter((f) => f.endsWith('.mjs') && !f.endsWith('.test.mjs')))
    copyFileSync(join(HOOKS, f), join(root, '.claude', 'hooks', f));
  sh(root, 'init', '-q', '-b', 'development');
  ident(root);
  put(root, '.gitignore', '.claude/state/\n');
  put(root, 'README.md', 'base\n');
  sh(root, 'add', '-A');
  sh(root, 'commit', '-qm', 'base');
  sh(root, 'submodule', 'add', '-q', src, 'forkmod');
  sh(root, 'add', '-A');
  sh(root, 'commit', '-qm', 'sub');
  sh(root, 'checkout', '-qb', 'work');
  ident(join(root, 'forkmod'));
  const started = wf(root, ['start', SLUG_ITEM, 'fix', 'auto']);
  assert.equal(started.status, 0, started.stderr);
  put(root, started.json.artifacts.doc, DOC_AC2);
  put(join(root, 'forkmod'), 'web.test.mjs', `${ASSERT_IMPORT}test('base', () => {});\n${failing(title)}`);
  sh(join(root, 'forkmod'), 'add', '-A');
  sh(join(root, 'forkmod'), 'commit', '-qm', 'bump');
  sh(root, 'add', '-A');
  sh(root, 'commit', '-qm', 'item');
  const f = factsOf(root);
  const ev = f.acEvidence.find((a) => a.id === 'AC-2');
  assert.equal(ev?.verified, credits(row), JSON.stringify(ev));
  done(root);
  done(src);
}

// ------------------------------------------------------------------- AC-15

// Rows superseded by pipeline-essencial (its `## Substitui` lists this runner,
// replaced by AC-7), each re-pinned by the tests right below:
//   f, g — the deep implementer's own agent file is gone (pipeline-essencial
//          AC-1.d, AC-3: the role launches as `implementer`); f is row h, g is
//          re-pinned on implementer.md.
//   i, j — the card was cut to a short summary (pipeline-essencial AC-7); the
//          new-test-file rule lives in validation-fix.md (row b), test-writer.md
//          (row e) and implementer.md; jscpd is gone (AC-2) and nothing living
//          cites it (AC-1), so the card must not name it.
const SUPERSEDED_15 = new Set(['f', 'g', 'i', 'j']);
// Prose is wrapped at a line width: compare with runs of whitespace as one space.
const flat = (s) => String(s).replace(/\s+/g, ' ');

for (const row of specRows('test-redundancy-reduce', 'AC-15').filter((r) => !SUPERSEDED_15.has(r.ex))) {
  test(`AC-15.${row.ex}: ${row.arquivo} contém ${row['esperado: contém']}, não contém ${row['esperado: não contém']}`, () => {
    const text = flat(readFileSync(join(REPO, row.arquivo), 'utf8'));
    const has = unq(row['esperado: contém']);
    assert.ok(text.includes(has), `${row.arquivo} must contain: ${has}`);
    if (!isNone(row['esperado: não contém'])) {
      const not = unq(row['esperado: não contém']);
      assert.ok(!text.includes(not), `${row.arquivo} must not contain: ${not}`);
    }
  });
}

test('pipeline-essencial AC-7 (replaces AC-15.f/g): implementer.md carries the deep fixer rules — existing test file, append-only to a locked file, new file only under ## Arquivos de teste novos', () => {
  const text = flat(readFileSync(join(REPO, '.claude/agents/implementer.md'), 'utf8'));
  assert.ok(text.includes('existing test file'), 'existing test file first');
  assert.ok(text.includes('append'), 'a locked test file accepts an append');
  assert.ok(text.includes('## Arquivos de teste novos'), 'a new test file only justified in the item doc');
  assert.ok(!/<module>\.<slug>\.gate\./.test(text), 'no gate-only test file naming');
});

test('pipeline-essencial AC-7 / AC-2 (replaces AC-15.i/j): the cut card cites neither jscpd nor the gate-only test file naming', () => {
  const text = readFileSync(join(REPO, 'docs/knowledge/pipeline.md'), 'utf8');
  assert.ok(!text.includes('jscpd'), 'the card must not cite jscpd');
  assert.ok(!text.includes('<module>.<slug>.gate.'), 'the card must not name <module>.<slug>.gate.* files');
});

// ------------------------------------------------- AC-17 / AC-18 / R-1 fixture

const SPEC = 'server/src/chat/send.service.spec.ts';
const HARNESS = 'server/src/chat/test-utils/send-harness.ts';
const SESSION = 's-1';
const IMPORT = "import { helper } from './helper';";
const blockOf = (name, n) => `it('${name}', () => {\n  expect(${n}).toBe(${n});\n});`;
const A = "it('a', () => {\n  expect(helper()).toBe(1);\n});";
const B = blockOf('b', 2);
const C = blockOf('c', 3);
const REF = `${IMPORT}\n\n${A}\n`;
const HARNESS_REF = 'export function fakeRepo(rows: string[]) {\n  return { find: () => rows };\n}\n';
const HARNESS_LINE = '  return { find: () => rows };';

const EDIT_B = { old_string: A, new_string: `${A}\n\n${B}` };
const EDIT_C = { old_string: B, new_string: `${B}\n\n${C}` };

function applyEdits(content, edits) {
  let out = content;
  for (const e of edits) {
    if (!out.includes(e.old_string)) return null;
    out = out.replace(e.old_string, () => e.new_string);
  }
  return out;
}

function lockedRepo({ snapshot } = {}) {
  const root = makeRepo({ [SPEC]: REF, [HARNESS]: HARNESS_REF, 'lib/a.mjs': 'export const a = 1;\n' });
  write(
    root,
    '.claude/state/current.json',
    JSON.stringify(
      {
        item: 'x',
        slug: 'x',
        type: 'fix',
        flow: 2,
        stage: 'implementation',
        session: SESSION,
        touched: new Date().toISOString(),
        testLock: { files: [SPEC, HARNESS], snapshot: snapshot ?? snapshotTree(root) },
      },
      null,
      2,
    ),
  );
  return root;
}

// The tool call as the hook payload carries it.
function payload(root, { agent, tool, file = SPEC, edits, content }) {
  const abs = join(root, file);
  const tool_input = tool === 'Write' ? { file_path: abs, content } : tool === 'MultiEdit' ? { file_path: abs, edits } : { file_path: abs, ...edits[0] };
  return { session_id: SESSION, ...(agent ? { agent_type: agent } : {}), tool_name: tool, tool_input };
}

const guard = (root, p) => hook(root, 'guard-stage.mjs', p);
const post = (root, p) => hook(root, 'unlock-record.mjs', { ...p, hook_event_name: 'PostToolUse', tool_response: { success: true } });
const appendsOf = (root) => {
  const text = read(root, '.claude/state/lock-appends.jsonl');
  return text ? text.split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
};

function lockRestore(root, command = 'true') {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const r = spawnSync(process.execPath, [join(root, '.claude', 'hooks', 'lock-restore.mjs')], {
    cwd: root,
    input: JSON.stringify({
      session_id: SESSION,
      hook_event_name: 'PostToolUse',
      cwd: root,
      tool_name: 'Bash',
      tool_input: { command, description: 'x' },
      tool_response: { stdout: '', stderr: '', interrupted: false },
    }),
    encoding: 'utf8',
    env,
  });
  assert.equal(r.status, 0, r.stderr);
}

// ------------------------------------------------------------------- AC-17

const CHANGES = {
  'acréscimo puro de um teste': () => ({ tool: 'Edit', edits: [EDIT_B] }),
  'acréscimo puro em dois pontos': () => ({
    tool: 'MultiEdit',
    edits: [{ old_string: IMPORT, new_string: `${IMPORT}\nimport { other } from './other';` }, EDIT_B],
  }),
  'arquivo inteiro igual à referência mais um teste': () => ({ tool: 'Write', content: `${REF}\n${B}\n` }),
  'troca de uma linha existente': () => ({ tool: 'Edit', edits: [{ old_string: 'toBe(1)', new_string: 'toBe(2)' }] }),
  'acréscimo de uma linha dentro de um teste existente': () => ({
    tool: 'Edit',
    edits: [{ old_string: '  expect(helper()).toBe(1);', new_string: '  expect(helper()).toBe(1);\n  expect(2).toBe(2);' }],
  }),
  'acréscimo puro, referência ilegível': () => ({ tool: 'Edit', edits: [EDIT_B], snapshot: 'deadbeef' }),
  '`old_string` que não está no arquivo': () => ({ tool: 'Edit', edits: [{ old_string: 'isto não está no arquivo', new_string: 'x' }] }),
  'linha nova dentro de um auxiliar do harness travado': () => ({
    tool: 'Edit',
    file: HARNESS,
    edits: [{ old_string: HARNESS_LINE, new_string: `  const copy = [...rows];\n${HARNESS_LINE}` }],
  }),
};
const AGENTS = {
  'implementer-deep': 'implementer-deep',
  implementer: 'implementer',
  'test-writer': 'test-writer',
  'validator-depth': 'validator-depth',
  '(agente principal, sem agent_type)': null,
  'test-owner com pedido desta sessão': 'test-owner',
};

for (const row of specRows('test-redundancy-reduce', 'AC-17')) {
  test(`AC-17.${row.ex}: ${row.agente} ${row.ferramenta} (${row['mudança']}) → ${row['esperado: decisão']}`, () => {
    const make = CHANGES[row['mudança']];
    assert.ok(make, `a change this fixture can build: ${row['mudança']}`);
    assert.ok(row.agente in AGENTS, `an agent this fixture knows: ${row.agente}`);
    const change = make();
    assert.equal(change.tool, row.ferramenta);
    const agent = AGENTS[row.agente];
    const root = lockedRepo({ snapshot: change.snapshot });
    if (agent === 'test-owner') {
      const req = wf(root, ['unlock-request', SPEC, 'the spec renamed the field'], { CLAUDE_CODE_SESSION_ID: SESSION });
      assert.equal(req.status, 0, req.stderr);
    }
    const r = guard(root, payload(root, { agent, ...change }));
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.decision, row['esperado: decisão'], r.reason);
    const recorded = appendsOf(root);
    if (row['esperado: decisão'] === 'deny') {
      assert.ok(r.reason.includes(row['esperado: motivo contém']), `reason "${r.reason}" cites ${row['esperado: motivo contém']}`);
      assert.deepEqual(recorded, [], 'a denied edit records no append');
    } else if (agent === 'test-owner') {
      assert.deepEqual(recorded, [], 'the test-owner edit is an unlock, not an append');
    } else {
      assert.equal(recorded.length, 1, JSON.stringify(recorded));
      assert.equal(recorded[0].file, change.file ?? SPEC);
      assert.equal(recorded[0].agent, agent);
      assert.ok(typeof recorded[0].sha === 'string' && recorded[0].sha.length > 0, 'the approved content sha is recorded');
    }
    done(root);
  });
}

// ------------------------------------------------------------------- AC-18

// The tool ran: apply an allowed append by hand, then the PostToolUse hook.
function permit(root, edits, agent = 'implementer-deep') {
  const p = payload(root, { agent, tool: 'Edit', edits });
  const g = guard(root, p);
  assert.equal(g.decision, 'allow', `fixture: the append is allowed: ${g.reason}`);
  const next = applyEdits(readFileSync(join(root, SPEC), 'utf8'), edits);
  assert.notEqual(next, null);
  writeFileSync(join(root, SPEC), next);
  const r = post(root, { ...p, cwd: root });
  assert.equal(r.status, 0, r.stderr);
  return next;
}
const withB = REF.replace(A, `${A}\n\n${B}`);
const withBC = withB.replace(B, `${B}\n\n${C}`);

const SEQUENCES = {
  'Edit permitido acrescenta o teste b; depois um Bash que não toca o arquivo': (root) => {
    permit(root, [EDIT_B]);
    lockRestore(root);
  },
  'Edit permitido acrescenta o teste b; depois um Bash que reescreve a linha 1': (root) => {
    const next = permit(root, [EDIT_B]);
    writeFileSync(join(root, SPEC), next.replace(IMPORT, '// rewritten by a command'));
    lockRestore(root, `sed -i '1s/.*/\\/\\/ rewritten/' ${SPEC}`);
  },
  'Bash acrescenta o teste b com `>>`, sem Edit': (root) => {
    writeFileSync(join(root, SPEC), `${REF}\n${B}\n`);
    lockRestore(root, `cat >> ${SPEC}`);
  },
  'Edit negado (troca de linha); depois um Bash qualquer': (root) => {
    const g = guard(root, payload(root, { agent: 'implementer-deep', tool: 'Edit', edits: [{ old_string: 'toBe(1)', new_string: 'toBe(2)' }] }));
    assert.equal(g.decision, 'deny');
    lockRestore(root);
  },
  'dois Edits permitidos seguidos, testes b e c': (root) => {
    permit(root, [EDIT_B]);
    permit(root, [EDIT_C]);
    lockRestore(root);
  },
  'Edit permitido; a versão protegida gravada fica ilegível; depois um Bash': (root) => {
    permit(root, [EDIT_B]);
    const file = join(root, '.claude/state/protected-tests.json');
    const entries = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : [];
    writeFileSync(file, JSON.stringify(entries.map((e) => ({ ...e, content: 123 })), null, 2));
    lockRestore(root);
  },
  'Edit permitido; outro processo muda o arquivo antes do PostToolUse': (root) => {
    const p = payload(root, { agent: 'implementer-deep', tool: 'Edit', edits: [EDIT_B] });
    assert.equal(guard(root, p).decision, 'allow');
    writeFileSync(join(root, SPEC), `${REF}// written by another process\n`);
    post(root, { ...p, cwd: root });
    lockRestore(root);
  },
};
const FINALS = {
  'referência mais o teste b': () => withB,
  'referência mais o teste b, linha 1 original': () => withB,
  referência: () => REF,
  'referência mais os testes b e c': () => withBC,
};

for (const row of specRows('test-redundancy-reduce', 'AC-18')) {
  test(`AC-18.${row.ex}: ${row['sequência']} → versão protegida ${row['esperado: versão protegida']}`, () => {
    const run = SEQUENCES[row['sequência']];
    assert.ok(run, `a sequence this fixture can play: ${row['sequência']}`);
    const finalOf = FINALS[row['esperado: conteúdo no fim']];
    assert.ok(finalOf, `a final content this fixture knows: ${row['esperado: conteúdo no fim']}`);
    const root = lockedRepo();
    run(root);
    assert.equal(read(root, SPEC), finalOf(), 'content at the end');
    const version = protectedVersions(root).get(SPEC);
    if (row['esperado: versão protegida'] === 'append') {
      assert.equal(version?.via, 'append', JSON.stringify(version));
      assert.equal(Buffer.from(version.content, 'base64').toString('utf8'), finalOf());
    } else assert.equal(version, undefined, `no readable protected version: ${JSON.stringify(version)}`);
    done(root);
  });
}

// --------------------------------------------------------------------- R-1
// Any new test of an unseen title, inserted between lines of a locked test (top
// level or inside an existing describe), touching no line, is allowed by the
// guard and recorded as an append.

test('R-1: guard-stage allows any untitled-before test inserted between lines of a locked test, and records it', () => {
  const REF_D = `${IMPORT}\n\ndescribe('send', () => {\n  it('a', () => {\n    expect(helper()).toBe(1);\n  });\n});\n`;
  const root = makeRepo({ [SPEC]: REF_D, [HARNESS]: HARNESS_REF });
  write(
    root,
    '.claude/state/current.json',
    JSON.stringify({ item: 'x', slug: 'x', type: 'fix', flow: 2, stage: 'implementation', session: SESSION, touched: new Date().toISOString(), testLock: { files: [SPEC], snapshot: snapshotTree(root) } }),
  );
  let seed = 20261020;
  const rnd = (n) => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed % n;
  };
  for (let i = 0; i < 8; i++) {
    const title = `novo ${i} ${Array.from({ length: 1 + rnd(5) }, () => 'abcdefgh'[rnd(8)]).join('')}`;
    const n = 10 + rnd(90);
    const t = `it('${title}', () => {\n  expect(${n}).toBe(${n});\n});`;
    const inside = rnd(2) === 0;
    const edit = inside
      ? { old_string: '    expect(helper()).toBe(1);\n  });\n', new_string: `    expect(helper()).toBe(1);\n  });\n\n${t.replace(/^/gm, '  ')}\n` }
      : { old_string: '  });\n});\n', new_string: `  });\n});\n\n${t}\n` };
    writeFileSync(join(root, SPEC), REF_D);
    const r = guard(root, payload(root, { agent: 'implementer-deep', tool: 'Edit', edits: [edit] }));
    assert.equal(r.decision, 'allow', `case ${i} (${inside ? 'inside describe' : 'top level'}): ${r.reason}`);
  }
  assert.equal(appendsOf(root).length, 8);
  done(root);
});

// ------------------------------------------------------------------- AC-19

for (const row of specRows('test-redundancy-reduce', 'AC-19')) {
  test(`AC-19.${row.ex}: ${row['registros na trava']} → appends ${row['esperado: appends']}`, () => {
    const root = mkdtempSync(join(tmpdir(), 'wt-wiring-lock-'));
    const cell = row['registros na trava'];
    const file = /(\S+\.spec\.ts)/.exec(cell)?.[1];
    const dir = join(root, '.claude', 'state');
    mkdirSync(dir, { recursive: true });
    const append = JSON.stringify({ file, agent: 'implementer-deep', sha: 'abc123', at: new Date().toISOString() });
    const appendLines = [];
    if (/JSON inválido/.test(cell)) appendLines.push('{ not json');
    if (/acréscimo/.test(cell)) appendLines.push(append);
    if (/^dois acréscimos/.test(cell)) appendLines.push(append);
    if (appendLines.length) writeFileSync(join(dir, 'lock-appends.jsonl'), appendLines.join('\n') + '\n');
    if (/desbloqueio do test-owner/.test(cell))
      writeFileSync(
        join(dir, 'unlock-history.jsonl'),
        JSON.stringify({ file, at: new Date().toISOString(), session: SESSION, via: 'test-owner', reason: 'x' }) + '\n',
      );
    const facts = testLockFacts(root);
    assert.deepEqual(facts.appends, list(row['esperado: appends']));
    if (/desbloqueio/.test(cell)) assert.deepEqual(facts.unlocks.map((u) => u.file), [file], 'the unlock stays apart');
    else assert.deepEqual(facts.unlocks, []);
    done(root);
  });
}

// ------------------------------------------------------------------- AC-29

const baseDecide = () => ({
  type: 'fix',
  base: { ref: 'development' },
  gate: { verdict: 'PASS', scope: 'all', rows: [] },
  acEvidence: [],
  missing: [],
  testLock: { blocked: 0, unlocks: [], appends: [] },
});
const asLines = (v) => (Array.isArray(v) ? v : v ? String(v).split('\n') : []);

for (const row of specRows('test-redundancy-reduce', 'AC-29')) {
  test(`AC-29.${row.ex}: appends ${row.appends}, justificados ${row.justificados} → linhas na página`, () => {
    const appends = list(row.appends);
    const justified = list(row.justificados).map((c) => {
      const [file, motivo] = c.split(' — ');
      return { file, motivo };
    });
    assert.equal(typeof pageMod.lockAppendsLine, 'function');
    assert.equal(typeof pageMod.justifiedFilesLine, 'function');
    const { lockAppendsLine, justifiedFilesLine } = pageMod;
    const f = { ...baseDecide(), testLock: { blocked: 0, unlocks: [], appends }, justifiedFiles: justified };
    const wantLines = isNone(row['esperado: linhas na página']) ? [] : [row['esperado: linhas na página']];
    const got = [...asLines(lockAppendsLine(f)), ...asLines(justifiedFilesLine(f))];
    assert.deepEqual(got, wantLines);

    // Information only: decide(f) gets no reason and no condition from them.
    const plain = decide(baseDecide());
    const withThem = decide(f);
    assert.deepEqual(withThem.reasons, plain.reasons);
    assert.deepEqual(withThem.conditions, plain.conditions);
    const fromThem = withThem.conditions.filter((c) => !plain.conditions.includes(c));
    assert.deepEqual(fromThem, list(row['esperado: condições de decide vindas deles']), 'conditions decide gets from them');
    assert.equal(withThem.verdict, plain.verdict);

    // And the page shows them.
    const page = visibleText(
      renderPage(
        {
          ...f,
          item: 'x',
          flow: 2,
          decision: withThem,
          prose: { summary: 'resumo', changed: ['mudou'], findings: [] },
          integrity: {},
        },
        '',
      ),
    );
    for (const line of wantLines) assert.ok(page.includes(line), `the page shows: ${line}`);
  });
}
