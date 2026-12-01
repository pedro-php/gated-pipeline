// Item pipeline-essencial — what the pipeline drops and what stays.
//   AC-1  removed parts are gone and nothing alive names them
//   AC-2  the gate no longer depends on jscpd
//   AC-5  one hook filters Bash output; guards come before it in settings.json
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, basename, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bashOutputRewrite } from './bash-output-filter.mjs';
import { testOutputRewrite } from './test-output.mjs';
import { launchFor, effortOf } from './agent-effort.mjs';
import { makeRepo, wf, read, hook, write } from './test-kit.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SELF = '.claude/hooks/pipeline-essencial.test.mjs';

const ticks = (cell) => [...String(cell).matchAll(/`([^`]*)`/g)].map((m) => m[1]);

function liveFiles() {
  const r = spawnSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 28 });
  assert.equal(r.status, 0);
  return r.stdout.split('\n').filter(Boolean).filter((f) => existsSync(join(ROOT, f)));
}

function inScope(f) {
  if (f === SELF) return false;
  if (f.startsWith('.claude/state/') || f.includes('node_modules/')) return false;
  return f.startsWith('.claude/') || f.startsWith('docs/knowledge/') || f === 'CLAUDE.md';
}

function occurrences(name, scopeTest) {
  const hits = [];
  for (const f of liveFiles().filter(inScope).filter(scopeTest)) {
    let text;
    try { text = readFileSync(join(ROOT, f), 'utf8'); } catch { continue; }
    if (text.includes(name)) hits.push(f);
  }
  return hits;
}

for (const row of specRows('pipeline-essencial', 'AC-1')) {
  test(`AC-1.${row.ex}: ${row['parte removida']}`, () => {
    const [name, ...scopes] = ticks(row['nome procurado']);
    const fileCell = row['esperado: arquivo'];
    const all = liveFiles();
    const paths = ticks(fileCell);
    const wantsAbsent = /ausente/.test(fileCell);
    const wantsPresent = /presente/.test(fileCell);
    if (wantsAbsent || wantsPresent) {
      // the name itself counts as a file when the cell says "idem" (row f)
      const candidates = new Set(paths);
      if (wantsAbsent && /idem/.test(fileCell) && name.endsWith('.mjs')) candidates.add(name);
      for (const p of candidates) {
        const full = p.includes('/') ? [p] : [`.claude/hooks/${p}`, `.claude/agents/${p}`];
        for (const c of full) {
          if (wantsAbsent) assert.ok(!existsSync(join(ROOT, c)) && !all.includes(c), `${c} must be gone`);
        }
        if (wantsPresent) assert.ok(all.some((f) => basename(f) === p), `${p} must exist`);
        if (wantsAbsent && !p.includes('/')) assert.ok(!all.some((f) => basename(f) === p), `${p} must be gone everywhere`);
      }
    }
    const occ = row['esperado: ocorrências'];
    if (occ.trim() === '0') {
      const scopeTest = scopes.length
        ? (f) => scopes.some((s) => (s.endsWith('/**') ? f.startsWith(s.slice(0, -2)) : f === s))
        : () => true;
      assert.deepEqual(occurrences(name, scopeTest), [], `${name} still cited`);
    } else {
      // "permitido": the role name stays a valid name in the code that uses it
      assert.ok(occurrences(name, (f) => f === '.claude/hooks/wf.mjs').length > 0, `${name} must still appear in wf.mjs`);
      assert.ok(!existsSync(join(ROOT, '.claude/agents/implementer-deep.md')), 'implementer-deep.md must be gone');
    }
  });
}

const AC2_ROOT = (f) => join(ROOT, f);
for (const row of specRows('pipeline-essencial', 'AC-2')) {
  test(`AC-2.${row.ex}: ${row['arquivo']} — ${row['esperado']}`, () => {
    const file = ticks(row['arquivo'])[0];
    const name = ticks(row['esperado'])[0] ?? 'jscpd';
    const text = readFileSync(AC2_ROOT(file), 'utf8');
    if (file.endsWith('package.json')) {
      const pkg = JSON.parse(text);
      const keys = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'].flatMap((k) => Object.keys(pkg[k] ?? {}));
      assert.deepEqual(keys.filter((k) => k.includes(name)), []);
    } else if (file.endsWith('package-lock.json')) {
      const lock = JSON.parse(text);
      const keys = [...Object.keys(lock.packages ?? {}), ...Object.keys(lock.dependencies ?? {})];
      assert.deepEqual(keys.filter((k) => k.includes(name)), []);
    } else {
      assert.ok(!text.includes(name), `${file} still mentions ${name}`);
    }
  });
}

function fakeCwd(withWrapper) {
  const dir = mkdtempSync(join(tmpdir(), 'pe-ac5-'));
  if (withWrapper) {
    mkdirSync(join(dir, '.claude', 'hooks'), { recursive: true });
    writeFileSync(join(dir, '.claude', 'hooks', 'test-output.mjs'), '// wrapper\n');
  }
  return dir;
}

for (const row of specRows('pipeline-essencial', 'AC-5')) {
  test(`AC-5.${row.ex}: ${row['comando']} -> ${row['esperado: comando final']}`, () => {
    const cell = row['comando'].trim();
    const command = ticks(cell)[0] ?? '';
    const withWrapper = row['cwd tem o wrapper'].trim() === 'sim';
    const envCell = ticks(row['env'])[0];
    const saved = process.env.FULL_OUTPUT;
    delete process.env.FULL_OUTPUT;
    if (envCell) { const [k, v] = envCell.split('='); process.env[k] = v; }
    const cwd = fakeCwd(withWrapper);
    try {
      const verdict = bashOutputRewrite(command, { cwd });
      const expected = row['esperado: comando final'];
      const final = verdict.rewrite ? (verdict.prefix ?? '') + verdict.command : null;
      if (/<base64|idem/.test(expected)) {
        const t = testOutputRewrite(command, process.env);
        assert.equal(t.rewrite, true);
        assert.equal(t.command, `node .claude/hooks/test-output.mjs run --b64 ${Buffer.from(command, 'utf8').toString('base64')}`);
        assert.equal(verdict.rewrite, true);
        assert.equal(final, t.command);
      } else {
        assert.ok(!final || !final.includes('test-output.mjs run'), `unexpected test rewrite: ${final}`);
        if (!/sem reescrita de teste/.test(expected)) assert.equal(verdict.rewrite, false);
      }
    } finally {
      if (saved === undefined) delete process.env.FULL_OUTPUT; else process.env.FULL_OUTPUT = saved;
      rmSync(cwd, { recursive: true, force: true });
    }
  });
}

// ---------------------------------------------------------------- AC-3 / AC-4 / R-2

const nullable = (cell) => (String(cell).trim() === 'null' ? null : String(cell).replaceAll('`', '').trim());
const STATE_REL = '.claude/state/current.json';

for (const row of specRows('pipeline-essencial', 'AC-3')) {
  test(`AC-3.${row.ex}: launchFor(${row['papel']})`, () => {
    const cell = String(row['papel']).trim();
    const role = cell === 'vazio' ? '' : ticks(cell)[0];
    const launch = launchFor(ROOT, role);
    const agent = nullable(row['esperado: agente']);
    if (agent === null) {
      assert.equal(launch, null);
    } else {
      assert.deepEqual(launch, { agent, model: nullable(row['esperado: modelo']), effort: nullable(row['esperado: esforço']) });
    }
    assert.equal(effortOf(ROOT, role), row['esperado: effortOf'].trim());
  });
}

const PINNED = ['implementer-deep', 'depth-recheck', 'spec-blind-recheck'];

function agentsOfRepo() {
  const out = {};
  const dir = join(ROOT, '.claude', 'agents');
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.md'))) out[`.claude/agents/${f}`] = readFileSync(join(dir, f), 'utf8');
  return out;
}

const tempRoots = [];
function modelRepo(started = true) {
  const root = makeRepo(agentsOfRepo());
  tempRoots.push(root);
  if (started) {
    const s = wf(root, ['start', 'x', 'fix', 'auto']);
    assert.equal(s.status, 0, s.stderr);
  }
  return root;
}
const stateOf = (root) => JSON.parse(read(root, STATE_REL));

for (const row of specRows('pipeline-essencial', 'AC-4')) {
  test(`AC-4.${row.ex}: wf.mjs model ${row['papel']} -> ${row['esperado: resultado']}`, () => {
    const role = ticks(row['papel'])[0];
    const idCell = String(row['id do modelo']).trim();
    const id = idCell === 'vazio' ? '' : ticks(idCell)[0];
    const effCell = String(row['`--effort`'] ?? row['--effort'] ?? Object.entries(row).find(([k]) => k.includes('--effort'))[1]).trim();
    const noItem = /sem item ativo/.test(effCell);
    const args = ['model', role, id];
    if (/^flag sem valor/.test(effCell)) args.push('--effort');
    else if (effCell.startsWith('`')) args.push('--effort', ticks(effCell)[0] === '""' ? '' : ticks(effCell)[0]);
    const result = String(row['esperado: resultado']);
    const accepted = result.trim() === 'aceito';
    const reason = accepted ? null : ticks(result)[0];

    const root = modelRepo(!noItem);
    let seed = null;
    if (!noItem && !accepted) {
      const seedEffort = PINNED.includes(role) ? launchFor(ROOT, role).effort : 'low';
      const s = wf(root, ['model', role, 'seed-opus-1', '--effort', seedEffort]);
      assert.equal(s.status, 0, `seed: ${s.stderr}`);
      seed = { model: stateOf(root).models[role], effort: stateOf(root).efforts[role] };
      assert.equal(seed.effort, seedEffort);
    }
    const r = wf(root, args);
    if (accepted) {
      assert.equal(r.status, 0, r.stderr);
      const st = stateOf(root);
      assert.equal(st.models[role], id);
      assert.equal(st.efforts[role], ticks(row['esperado: efforts[papel]'])[0]);
    } else {
      assert.notEqual(r.status, 0, 'refused with a non-zero exit');
      assert.ok(r.stderr.includes(reason), `stderr names "${reason}": ${r.stderr}`);
      if (!noItem) {
        const st = stateOf(root);
        assert.equal(st.efforts[role], seed.effort, 'efforts[role] unchanged');
        assert.equal(st.models[role], seed.model, 'models[role] unchanged');
      }
    }
  });
}

test('R-2: pinned roles accept a launch iff the id has opus (any case) and --effort is the pinned effort', () => {
  const ids = ['claude-opus-5-5', 'CLAUDE-OPUS-5-5', 'Claude-Opus-5', 'claude-sonnet-5-5', 'claude-haiku-5'];
  const efforts = ['low', 'medium', 'high', 'xhigh', 'max', null];
  for (const role of PINNED) {
    const pinned = launchFor(ROOT, role).effort;
    const root = modelRepo();
    for (const id of ids) {
      for (const e of efforts) {
        const before = JSON.stringify(stateOf(root).efforts ?? {});
        const r = wf(root, e === null ? ['model', role, id] : ['model', role, id, '--effort', e]);
        const want = /opus/i.test(id) && e === pinned;
        assert.equal(r.status === 0, want, `${role} ${id} ${e}: exit ${r.status} ${r.stderr}`);
        if (want) assert.equal(stateOf(root).efforts[role], pinned);
        else assert.equal(JSON.stringify(stateOf(root).efforts ?? {}), before, `${role} ${id} ${e}: nothing recorded`);
      }
    }
  }
});

// ---------------------------------------------------------------- AC-6 / R-1

const ST = '.claude/state';
const AC6_TEMPS = [];
function guardRepo() {
  const root = makeRepo({ 'a.txt': 'a\n' });
  AC6_TEMPS.push(root);
  write(root, `${ST}/current.json`, JSON.stringify({ item: 'x', slug: 'x', type: 'fix', flow: 2, stage: 'implementation', session: 's-1', touched: new Date().toISOString() }));
  mkdirSync(join(root, ST, 'approvals'), { recursive: true });
  return root;
}
const guardBash = (root, command) => hook(root, 'guard-stage.mjs', { session_id: 's-1', tool_name: 'Bash', tool_input: { command } });
const denied = (r) => r.decision === 'deny' && /Blocked:/.test(r.stdout);
// the cell is markdown: strip the (possibly double) backtick fence around the command
const cellCommand = (cell) => String(cell).trim().replace(/^`+\s?/, '').replace(/\s?`+$/, '');

for (const row of specRows('pipeline-essencial', 'AC-6')) {
  test(`AC-6.${row.ex}: ${row['comando']} -> ${row['esperado']}`, () => {
    const command = cellCommand(row['comando']);
    const r = guardBash(guardRepo(), command);
    if (/^bloqueado/.test(row['esperado'].trim())) assert.ok(denied(r), `must be blocked: ${command}\n${r.stdout}`);
    else assert.notEqual(r.decision, 'deny', `must be allowed: ${command}\n${r.stdout}`);
  });
}

// Oracle over the generated structure: a segment is a read segment iff it starts with a
// literal list verb and carries no forbidden construct. Built from the pool, never from the guard.
const SEG_POOL = [
  ['cat .claude/state/a.json', true], ['head -n 3 .claude/state/a.json', true], ['ls .claude/state', true],
  ['grep -c x .claude/state/a.json', true], ['wc -l', true], ['jq .stage .claude/state/current.json', true],
  ['cat .claude/state/a.json 2>/dev/null', true], ['cat .claude/state/a.json >/dev/null 2>&1', true],
  ['cat .claude/state/a.json 2>&1', true], ['stat .claude/state', true], ['tail -n 2 .claude/state/log.md', true],
  ['node x.mjs', false], ['rm .claude/state/a.json', false], ['cp x .claude/state/b.json', false],
  ['tee .claude/state/b.json', false], ['xargs cat', false], ['cd .claude/state', 'cd'], ['env cat .claude/state/a.json', false],
  ['VAR=1 cat .claude/state/a.json', false], ['/bin/cat .claude/state/a.json', false],
  ['cat .claude/state/a.json > /tmp/x', false], ['cat .claude/state/a.json >> f', false], ['cat .claude/state/a.json 1>&2', false],
  ['cat $(echo .claude/state/a.json)', false], ['ls .claude/state `echo x`', false], ['cat .claude/state/a.json &', false],
];
const JOINERS = ['|', '&&', ';', '||'];
function prng(seed) {
  let a = seed;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// A pool tag 'cd' marks a context segment (jscpd-tests-state-read AC-3/AC-7): it is valid only
// inside the leading run of `cd` segments joined by `&&` — every segment before it is a `cd`,
// every joiner before it and the joiner right after it is `&&`. Any other segment must be a read.
const segmentsValid = (segs, joins) => segs.every(([, tag], i) => {
  if (tag !== 'cd') return tag === true;
  const leading = segs.slice(0, i).every(([, t]) => t === 'cd') && joins.slice(0, i).every((j) => j === '&&');
  return leading && (i === segs.length - 1 || joins[i] === '&&');
});

test('R-1: guard-stage allows a command naming .claude/state/ only if every segment is a read segment', () => {
  const rnd = prng(20261116);
  const pick = (xs) => xs[Math.floor(rnd() * xs.length)];
  const cases = [
    [[['cd .claude/state', 'cd'], ['node x.mjs', false]], ['&&']],
    [[['cat $(echo .claude/state/a.json)', false]], []],
    [[['cat .claude/state/a.json', true], ['tee .claude/state/b.json', false]], ['|']],
    [[['cat .claude/state/a.json', true], ['cd .claude/state', 'cd']], ['&&']],
    [[['cd .claude/state', 'cd'], ['rm .claude/state/a.json', false]], ['&&']],
  ];
  const mustBlock = [
    'cd .claude/state && node x.mjs',
    'cat .claude/state/a.json && cd .claude/state',
    'cd .claude/state && rm .claude/state/a.json',
  ];
  for (let i = 0; i < 150; i++) {
    const n = 1 + Math.floor(rnd() * 3);
    const segs = Array.from({ length: n }, () => pick(SEG_POOL));
    cases.push([segs, Array.from({ length: n - 1 }, () => pick(JOINERS))]);
  }
  const root = guardRepo();
  for (const [segs, joins] of cases) {
    const command = segs.map(([s], i) => (i === 0 ? s : ` ${joins[i - 1]} ${s}`)).join('');
    if (!command.includes(ST)) continue;
    const allowed = guardBash(root, command).decision !== 'deny';
    if (allowed) assert.ok(segmentsValid(segs, joins), `allowed but not a pure read: ${command}`);
  }
  for (const command of mustBlock) assert.ok(denied(guardBash(root, command)), `must be blocked: ${command}`);
});

test('AC-5: settings.json registers bash-output-filter only, guards come before it', () => {
  const raw = readFileSync(join(ROOT, '.claude/settings.json'), 'utf8');
  assert.ok(!raw.includes('test-output-filter.mjs'));
  const groups = JSON.parse(raw).hooks.PreToolUse;
  const idx = (name) => groups.findIndex((g) => g.hooks.some((h) => h.command.includes(`${name}.mjs`)));
  const bash = groups.findIndex((g) => g.matcher.split('|').includes('Bash') && g.hooks.some((h) => h.command.includes('bash-output-filter.mjs')));
  assert.ok(bash >= 0, 'bash-output-filter.mjs registered in PreToolUse under Bash');
  for (const guard of ['guard-stage', 'guard-worktree-path', 'guard-heavy', 'guard-long-wait']) {
    const i = idx(guard);
    assert.ok(i >= 0, `${guard} registered`);
    assert.ok(i < bash, `${guard} (${i}) before bash-output-filter (${bash})`);
  }
});

// ---- AC-7 / AC-8 / AC-9: lean text, rules kept, inventory ----
const words = (text) => text.split(/\s+/).filter(Boolean).length;
function mdFilesUnder(dir) {
  const out = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...mdFilesUnder(p));
    else if (e.name.endsWith('.md')) out.push(p);
  }
  return out;
}
function limitOf(cell) {
  const m = /([≤≥])\s*([\d.]+)/.exec(cell);
  assert.ok(m, `no limit in "${cell}"`);
  return { op: m[1], n: Number(m[2].replace(/\./g, '')) };
}
function checkLimit(actual, cell) {
  const { op, n } = limitOf(cell);
  if (op === '≤') assert.ok(actual <= n, `${actual} should be ≤ ${n}`);
  else assert.ok(actual >= n, `${actual} should be ≥ ${n}`);
}
const CARD = join(ROOT, 'docs/knowledge/pipeline.md');

for (const row of specRows('pipeline-essencial', 'AC-7')) {
  test(`AC-7.${row.ex}: ${row.medida}`, () => {
    const card = readFileSync(CARD, 'utf8');
    if (row.ex === 'a') {
      const files = [
        ...mdFilesUnder(join(ROOT, '.claude/skills/_pipeline')),
        ...readdirSync(join(ROOT, '.claude/agents')).filter((f) => f.endsWith('.md')).map((f) => join(ROOT, '.claude/agents', f)),
      ];
      const total = files.reduce((s, f) => s + words(readFileSync(f, 'utf8')), 0);
      checkLimit(total, row.esperado);
    } else if (row.ex === 'b') {
      checkLimit(words(card), row.esperado);
    } else if (row.ex === 'c') {
      checkLimit((card.match(/^```mermaid\b/gm) || []).length, row.esperado);
    } else if (row.ex === 'd') {
      const missing = [];
      for (const m of card.matchAll(/\]\(([^)\s]+\.md)(#[^)]*)?\)/g)) {
        const target = m[1];
        if (/^https?:/.test(target)) continue;
        const path = target.startsWith('/') ? join(ROOT, 'docs', target) : join(dirname(CARD), target);
        if (!existsSync(path)) missing.push(target);
      }
      assert.deepEqual(missing, [], 'links without file');
    } else if (row.ex === 'e') {
      const heads = card.split('\n').filter((l) => l.startsWith('#') && l.includes('Histórico'));
      assert.deepEqual(heads, []);
    } else {
      assert.fail(`unknown row ${row.ex}`);
    }
  });
}

for (const row of specRows('pipeline-essencial', 'AC-8')) {
  test(`AC-8.${row.ex}: ${row.regra}`, () => {
    const file = join(ROOT, row.arquivo.replace(/`/g, ''));
    const cell = row['esperado: contém'];
    if (/arquivo ausente/.test(cell)) {
      assert.ok(!existsSync(file), `${row.arquivo} should be absent`);
      return;
    }
    const keyword = /`([^`]+)`/.exec(cell)?.[1];
    assert.ok(keyword, `no keyword in ${cell}`);
    assert.ok(existsSync(file), `${row.arquivo} exists`);
    assert.ok(readFileSync(file, 'utf8').includes(keyword), `${row.arquivo} contains ${keyword}`);
  });
}

const ITEM_DOC = join(ROOT, 'docs/features/2026-11-16-pipeline-essencial.md');
function inventory() {
  const text = readFileSync(ITEM_DOC, 'utf8');
  const lines = text.split('\n');
  const start = lines.findIndex((l) => l.trim() === '## Inventário de regras');
  if (start < 0) return null;
  let end = lines.findIndex((l, i) => i > start && l.startsWith('## '));
  if (end < 0) end = lines.length;
  return lines.slice(start + 1, end);
}
function inventoryRows(section) {
  const cells = (l) => l.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
  const h = section.findIndex((l) => /^\|\s*regra\s*\|\s*onde antes\s*\|\s*onde depois\s*\|\s*estado\s*\|\s*$/.test(l));
  if (h < 0) return null;
  const rows = [];
  for (const l of section.slice(h + 2)) {
    if (!l.trim().startsWith('|')) break;
    rows.push(cells(l));
  }
  return rows;
}

test('AC-9: the item doc has an Inventário de regras section', () => {
  assert.ok(inventory(), 'section "## Inventário de regras" exists');
});

test('AC-9: the inventory table has the header and at least one data row', () => {
  const section = inventory();
  assert.ok(section, 'section exists');
  const rows = inventoryRows(section);
  assert.ok(rows, 'header | regra | onde antes | onde depois | estado |');
  assert.ok(rows.length >= 1, 'at least one data row');
});

test('AC-9: every estado is presente or "removida — <evidence>", never ausente', () => {
  const rows = inventoryRows(inventory() ?? []);
  assert.ok(rows && rows.length >= 1, 'inventory table with rows');
  for (const r of rows) {
    const estado = r[3];
    assert.notEqual(estado, 'ausente', `row "${r[0]}" is ausente`);
    const ok = estado === 'presente' || (estado.startsWith('removida — ') && estado.slice('removida — '.length).trim() !== '');
    assert.ok(ok, `row "${r[0]}" has invalid estado "${estado}"`);
  }
});

test('AC-9: every onde depois of a presente row is an existing path', () => {
  const rows = inventoryRows(inventory() ?? []);
  assert.ok(rows && rows.length >= 1, 'inventory table with rows');
  for (const r of rows.filter((x) => x[3] === 'presente')) {
    const path = r[2].replace(/`/g, '').split(' › ')[0].replace(/:\d+(-\d+)?$/, '').trim();
    assert.ok(path && existsSync(join(ROOT, path)), `row "${r[0]}": "${path}" exists`);
  }
});

test('AC-9: a **Juiz cego:** line records the restoration count', () => {
  const section = inventory();
  assert.ok(section, 'section exists');
  const line = section.find((l) => l.startsWith('**Juiz cego:**'));
  assert.ok(line, '**Juiz cego:** line');
  assert.match(line, /\d+ restaurad/);
});

// ---------------------------------------------------------------- refusal order and fixtures (AC-3 / AC-4)

test('pipeline-essencial AC-4 a pinned role with a non-Opus model and no --effort is refused for the model first', () => {
  const root = modelRepo();
  const before = JSON.stringify(stateOf(root));
  const r = wf(root, ['model', 'implementer-deep', 'claude-sonnet-5-5']);
  assert.notEqual(r.status, 0);
  assert.ok(r.stderr.includes('is not Opus'), r.stderr);
  assert.ok(!r.stderr.includes('--effort required'), r.stderr);
  assert.equal(JSON.stringify(stateOf(root)), before, 'state unchanged');
});

test('pipeline-essencial AC-4 the --effort flag in the model-id slot is a usage refusal and records nothing', () => {
  const root = modelRepo();
  const before = JSON.stringify(stateOf(root));
  const r = wf(root, ['model', 'implementer', '--effort', 'high']);
  assert.notEqual(r.status, 0);
  assert.ok(r.stderr.includes('usage: model'), r.stderr);
  const st = stateOf(root);
  assert.equal(st.models?.implementer, undefined, 'models.implementer not recorded');
  assert.equal(JSON.stringify(st), before, 'state unchanged');
});

test('pipeline-essencial AC-3 launchFor is null when the agent frontmatter model is not an allowed model', () => {
  const root = mkdtempSync(join(tmpdir(), 'launchfor-'));
  tempRoots.push(root);
  mkdirSync(join(root, '.claude', 'agents'), { recursive: true });
  const agent = (model) => `---\nname: fixture-agent\nmodel: ${model}\neffort: high\n---\nbody\n`;
  writeFileSync(join(root, '.claude', 'agents', 'fixture-agent.md'), agent('haiku'));
  assert.equal(launchFor(root, 'fixture-agent'), null);
  assert.equal(effortOf(root, 'fixture-agent'), 'unknown');
  writeFileSync(join(root, '.claude', 'agents', 'fixture-agent.md'), agent('opus'));
  assert.deepEqual(launchFor(root, 'fixture-agent'), { agent: 'fixture-agent', model: 'opus', effort: 'high' });
});

for (const row of specRows('hooks-tests-vermelhos', 'AC-4')) {
  test(`hooks-tests-vermelhos AC-4.${row.ex}: ${row.medida}`, () => {
    const ceiling = Number(/\d+/.exec(row.esperado)[0]);
    if (row.ex === 'a') {
      const files = [
        ...mdFilesUnder(join(ROOT, '.claude/skills/_pipeline')),
        ...readdirSync(join(ROOT, '.claude/agents')).filter((f) => f.endsWith('.md')).map((f) => join(ROOT, '.claude/agents', f)),
      ];
      const total = files.reduce((s, f) => s + words(readFileSync(f, 'utf8')), 0);
      assert.ok(total <= ceiling, `${total} should be ≤ ${ceiling}`);
    } else {
      const wordRow = specRows('pipeline-essencial', 'AC-7').find((r) => r.ex === 'a');
      assert.ok(wordRow, 'AC-7.a row exists');
      assert.equal(limitOf(wordRow.esperado).n, ceiling);
    }
  });
}
