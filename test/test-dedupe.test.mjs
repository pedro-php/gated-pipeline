// Feature dedupe-redundant-tests — the redundant-test finder
// (`.claude/hooks/test-dedupe.mjs`): kill sets per test from a Stryker report,
// the pick of redundant tests, the protections, the before/after check, the
// line count, the ledger and its evidence, and the CLI.
//
// Every AC with an example table is a runner over the approved rows
// (spec-rows/dedupe-redundant-tests.json); the cells are read by the small
// parsers below, which fail on any cell they do not understand. R-1..R-7 are
// properties over seeded random inputs.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/test-dedupe.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  killSets,
  pickRedundant,
  protectionReason,
  dedupeReportPath,
  checkAfter,
  countTestLoc,
  ledgerMarkdown,
  checkEvidence,
  skippedTests,
  testIds,
} from './test-dedupe.mjs';
// The directed-hunt report names (target file/report) left gate-mutate with
// the hunt (pipeline-essentials AC-1.g); R-1 checks the reports it still writes.
import { REPORT, RETRY_REPORT, CARRY_FILE, SAMPLE_FILE } from './gate-mutate.mjs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const HOOK = join(ROOT, '.claude', 'hooks', 'test-dedupe.mjs');

const temps = [];
const tempDir = () => {
  const d = mkdtempSync(join(tmpdir(), 'test-dedupe-'));
  temps.push(d);
  return d;
};
after(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

// ------------------------------------------------------------ vocabulary
// "How to read the tables": tN is a test of FILE0, mN a mutant of MFILE0 at line
// N, columns 1–2, ConditionalExpression → true; keys are always full.

const FILE0 = 'server/src/a/x.spec.ts';
const MFILE0 = 'server/src/a/x.ts';
const SEP = ' › ';
const tkey = (name, file = FILE0) => `${file}${SEP}${name}`;
const mkey = (line, file = MFILE0) => JSON.stringify([file, line, 1, line, 2, 'ConditionalExpression', 'true']);
// ⟨AC3⟩ / ⟨R1⟩ in a cell → the text of that id.
const realIds = (s) => String(s).replace(/⟨(AC|R)(\d+)⟩/g, '$1-$2');
// mN in a message → the full key of that mutant.
const withMutantKeys = (s) => String(s).replace(/\bm(\d+)\b/g, (_, n) => mkey(Number(n)));
const literal = (cell) => (cell === '""' ? '' : cell);
const title = (ac, row, cell) => `${ac}.${row.ex}: ${String(cell).replace(/\n/g, ' ').slice(0, 90)}`;
const byBytes = (a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b));

// Splits at `sep` outside {}, [], () and double quotes.
function splitTop(s, sep) {
  const out = [];
  let depth = 0;
  let quoted = false;
  let cur = '';
  for (const ch of String(s)) {
    if (ch === '"') quoted = !quoted;
    if (!quoted && '{[('.includes(ch)) depth++;
    if (!quoted && '}])'.includes(ch)) depth--;
    if (ch === sep && depth === 0 && !quoted) {
      out.push(cur.trim());
      cur = '';
    } else cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

// `t1`, `T1`, `server/src/a/y.spec.ts:t2` or an already full key.
function testRef(tok) {
  const t = String(tok).trim();
  if (t.includes(SEP)) return t;
  const m = t.match(/^(?:(.+):)?([^:\s]+)$/);
  assert.ok(m, `test reference understood: ${tok}`);
  return tkey(m[2], m[1] ?? FILE0);
}

function mutantRef(tok) {
  const m = String(tok).trim().match(/^m(\d+)(?:@(\S+))?$/);
  assert.ok(m, `mutant reference understood: ${tok}`);
  return mkey(Number(m[1]), m[2] ?? MFILE0);
}

// `[a, b]` → items.
function list(cell, item = (x) => x) {
  const m = String(cell).trim().match(/^\[(.*)\]$/s);
  assert.ok(m, `list understood: ${cell}`);
  return m[1].trim() ? splitTop(m[1], ',').map(item) : [];
}

// `t1{m1,m2}; t2{}` → Record<testKey, mutantKey[]>.
function killsCell(cell) {
  if (cell === '(empty)' || cell === '(no test)') return {};
  const kills = {};
  for (const part of splitTop(cell, ';')) {
    const m = part.match(/^(.*)\{(.*)\}$/);
    assert.ok(m, `kills understood: ${part}`);
    const key = testRef(m[1]);
    assert.ok(!(key in kills), `test listed twice in the cell: ${key}`);
    kills[key] = m[2].trim() ? splitTop(m[2], ',').map(mutantRef) : [];
  }
  return kills;
}

// `t1 → [t2]; t3 → []` → Record<testKey, testKey[]>.
function twinsCell(cell) {
  if (cell === '—') return {};
  const twins = {};
  for (const part of splitTop(cell, ';')) {
    const m = part.match(/^(.+?) → (\[.*\])$/);
    assert.ok(m, `twins understood: ${part}`);
    twins[testRef(m[1])] = list(m[2], testRef);
  }
  return twins;
}

// `t1: [⟨AC3⟩]; t2: []` → Record<testKey, string[]>.
function idsCell(cell) {
  if (cell === '—') return {};
  const ids = {};
  for (const part of splitTop(cell, ';')) {
    const m = part.match(/^(.+?): (\[.*\])$/);
    assert.ok(m, `ids understood: ${part}`);
    ids[testRef(m[1])] = list(m[2], realIds);
  }
  return ids;
}

const sortedKills = (kills) =>
  Object.fromEntries(Object.entries(kills).map(([t, ms]) => [t, [...ms].sort(byBytes)]));

// `error `msg`` → msg, or null.
const errorOf = (cell) => String(cell).match(/^error `(.*)`$/)?.[1] ?? null;
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const throwsWith = (fn, msg) => assert.throws(fn, { message: new RegExp(escapeRe(msg)) });

// The subject of a test file (with its package prefix): directory + name up
// to the first dot.
function subjectOf(file) {
  const i = file.lastIndexOf('/');
  return `${file.slice(0, i)}/${file.slice(i + 1).split('.')[0]}`;
}
const fileOfKey = (key) => key.split(SEP)[0];

// ------------------------------------------------------------ AC-1 killSets

// A Stryker report from the "report" cell. Mutants live in MFILE0 and
// tests in FILE0 (tN has id "N"), unless the cell says otherwise.
function strykerReport(cell) {
  if (cell === '`{}`') return {};
  const mutants = [];
  const tests = new Map(); // file → Map(id → name)
  const excluded = new Set();
  let noTests = false;
  const addTest = (file, id, name) => {
    if (!tests.has(file)) tests.set(file, []);
    tests.get(file).push({ id, name });
  };
  const seen = new Set();
  const ref = (tok) => {
    const m = tok.trim().match(/^t(\d+)$/);
    assert.ok(m, `test id understood: ${tok}`);
    if (!seen.has(m[1])) {
      seen.add(m[1]);
      addTest(FILE0, m[1], `t${m[1]}`);
    }
    return m[1];
  };
  const refs = (s) => (s.trim() ? s.split(',').map(ref) : []);
  for (const part of splitTop(cell, ';')) {
    let m;
    if (
      (m = part.match(
        /^m(\d+):(\w+)(?:\[([^\]]*)\])?(?: cov\[([^\]]*)\])?(?: \(id (\d+) outside testFiles\))?$/,
      ))
    ) {
      const n = Number(m[1]);
      if (m[5]) excluded.add(m[5]);
      const killedBy = m[3] === undefined ? undefined : refs(m[3]);
      const coveredBy = m[4] === undefined ? killedBy : refs(m[4]);
      mutants.push({
        id: String(n),
        mutatorName: 'ConditionalExpression',
        replacement: 'true',
        location: { start: { line: n, column: 1 }, end: { line: n, column: 2 } },
        status: m[2],
        ...(killedBy ? { killedBy } : {}),
        ...(coveredBy ? { coveredBy } : {}),
      });
    } else if (part === 'testFiles empty') noTests = true;
    else if (part === 'files without a mutant') {
      /* the default: MFILE0 with no mutant */
    } else if ((m = part.match(/^testFiles with (.+)$/))) refs(m[1]);
    else if ((m = part.match(/^id (\d+) in (\S+) and in (\S+)$/))) {
      addTest(m[2], m[1], `t${m[1]}`);
      addTest(m[3], m[1], `t${m[1]}`);
    } else if ((m = part.match(/^ids (\d+) and (\d+), both named (\S+) in the same file$/))) {
      addTest(FILE0, m[1], m[3]);
      addTest(FILE0, m[2], m[3]);
    } else assert.fail(`"report" understood: ${part}`);
  }
  const testFiles = {};
  if (!noTests) {
    for (const [file, ts] of tests) {
      const kept = ts.filter((t) => !excluded.has(t.id));
      if (kept.length) testFiles[file] = { tests: kept };
    }
  }
  return {
    schemaVersion: '1',
    thresholds: { high: 80, low: 60 },
    files: { [MFILE0]: { language: 'typescript', source: '', mutants } },
    testFiles,
  };
}

for (const row of specRows('dedupe-redundant-tests', 'AC-1')) {
  test(title('AC-1', row, row['report']), () => {
    const report = strykerReport(row['report']);
    const err = errorOf(row['expected: kills']);
    if (err) {
      assert.equal(row['expected: unattributed'], '—');
      return throwsWith(() => killSets(report), err);
    }
    const got = killSets(report);
    assert.deepEqual(sortedKills(got.kills), sortedKills(killsCell(row['expected: kills'])));
    assert.deepEqual(
      [...got.unattributed].sort(byBytes),
      list(row['expected: unattributed'], mutantRef).sort(byBytes),
    );
  });
}

// ------------------------------------------------------- AC-2 pickRedundant

for (const row of specRows('dedupe-redundant-tests', 'AC-2')) {
  test(title('AC-2', row, `${row.kills} · protected ${row.protected}`), () => {
    const got = pickRedundant({ kills: killsCell(row.kills), protectedTests: list(row.protected, testRef) });
    assert.deepEqual(got.removed, list(row['expected: removed'], testRef));
    assert.deepEqual(got.twins, twinsCell(row['expected: twins']));
  });
}

// ------------------------------------------------ AC-3 same subject only

for (const row of specRows('dedupe-redundant-tests', 'AC-3')) {
  test(title('AC-3', row, `${row.first} · ${row.second}`), () => {
    const kills = { ...killsCell(row.first), ...killsCell(row.second) };
    // Every file cited also has an anchor test with a mutant of its own, so
    // no file ever holds a single test.
    const files = [...new Set(Object.keys(kills).map(fileOfKey))];
    files.forEach((file, i) => {
      kills[tkey('anchor', file)] = [mkey(900 + i)];
    });
    const got = pickRedundant({ kills });
    assert.deepEqual(got.removed, list(row['expected: removed'], testRef));
  });
}

// ------------------------------------------------------ AC-4 risk floor

for (const row of specRows('dedupe-redundant-tests', 'AC-4')) {
  test(title('AC-4', row, row.kills), () => {
    // The default isRisk (riskAxes by path) decides which mutant is on a risk path.
    const got = pickRedundant({ kills: killsCell(row.kills) });
    assert.deepEqual(got.removed, list(row['expected: removed'], testRef));
  });
}

// ------------------------------------------- AC-5 last test naming an id

for (const row of specRows('dedupe-redundant-tests', 'AC-5')) {
  test(title('AC-5', row, `${row.kills} · ids ${row.ids}`), () => {
    const got = pickRedundant({ kills: killsCell(row.kills), ids: idsCell(row.ids) });
    assert.deepEqual(got.removed, list(row['expected: removed'], testRef));
  });
}

// ------------------------------------------------ AC-6 last test of a file

for (const row of specRows('dedupe-redundant-tests', 'AC-6')) {
  test(title('AC-6', row, row.kills), () => {
    const got = pickRedundant({ kills: killsCell(row.kills) });
    assert.deepEqual(got.removed, list(row['expected: removed'], testRef));
  });
}

// --------------------------------------------------- AC-18 empty kill set

for (const row of specRows('dedupe-redundant-tests', 'AC-18')) {
  test(title('AC-18', row, `${row.kills} · ids ${row.ids} · protected ${row.protected}`), () => {
    const got = pickRedundant({
      kills: killsCell(row.kills),
      ids: idsCell(row.ids),
      protectedTests: list(row.protected, testRef),
    });
    assert.deepEqual(got.removed, list(row['expected: removed'], testRef));
    assert.deepEqual(got.twins, twinsCell(row['expected: twins']));
  });
}

// ------------------------------------------------- AC-19 skipped tests

for (const row of specRows('dedupe-redundant-tests', 'AC-19')) {
  test(title('AC-19', row, row.text), () => {
    const got = skippedTests(FILE0, literal(row.text));
    assert.deepEqual(got, list(row['expected'], testRef));
  });
}

// ---------------------------------------------- AC-7 protectionReason

// The facts of a row, from the "facts" cell.
function factsOf(file, cell) {
  const facts = { file: literal(file) };
  if (cell === '—' || cell === 'none of the facts above') return facts;
  let m;
  if (/^the file (?:also )?reads `src\/` as text(?: \(`readsSourceAsText`\))?$/.test(cell)) {
    facts.readsSourceAsText = true;
  } else if (cell === 'the file calls `specRows(`') facts.callsSpecRows = true;
  else if (/^covers m\d+, an unattributed mutant$/.test(cell)) facts.coversUnattributed = true;
  else if ((m = cell.match(/^the file covers (\S+), outside the batch's mutated files$/))) {
    assert.notEqual(m[1], MFILE0);
    facts.coveredFiles = [m[1]];
    facts.batchFiles = [MFILE0];
  } else if (cell === 'the test is `it.skip`') facts.killsNothing = true;
  else if ((m = cell.match(/^K empty; covers (?:only )?(\S+)$/))) {
    facts.killsNothing = true;
    facts.coveredFiles = [m[1]];
    facts.batchFiles = [m[1]];
  } else assert.fail(`"facts" understood: ${cell}`);
  return facts;
}

for (const row of specRows('dedupe-redundant-tests', 'AC-7')) {
  test(title('AC-7', row, `${row.file} · ${row.facts}`), () => {
    const facts = factsOf(row.file, row.facts);
    const err = errorOf(row['expected']);
    if (err) return throwsWith(() => protectionReason(facts), err);
    const expected = row['expected'] === 'null' ? null : JSON.parse(row['expected']);
    assert.equal(protectionReason(facts), expected);
  });
}

// --------------------------------------------------- AC-8 report path

for (const row of specRows('dedupe-redundant-tests', 'AC-8')) {
  test(title('AC-8', row, `${row.package} ${row.subject}`), () => {
    const subject = literal(row.subject);
    const err = errorOf(row['expected']);
    if (err) return throwsWith(() => dedupeReportPath(row.package, subject), err);
    assert.equal(dedupeReportPath(row.package, subject), row['expected']);
  });
}

// ------------------------------------------------- AC-9..AC-11 checkAfter

function mutantsCell(cell) {
  if (cell === '(empty)' || /^\(m\d+ absent\)$/.test(cell)) return {};
  const out = {};
  for (const part of splitTop(cell, ';')) {
    const m = part.match(/^m(\d+):(\w+)$/);
    assert.ok(m, `mutant status understood: ${part}`);
    out[mkey(Number(m[1]))] = m[2];
  }
  return out;
}

function coverageCell(cell) {
  if (cell === '(empty)' || /^\(\S+ absent\)$/.test(cell)) return {};
  const out = {};
  for (const part of splitTop(cell, ';')) {
    const m = part.match(/^(\S+) L (\d+)\/(\d+) R (\d+)\/(\d+)$/);
    assert.ok(m, `coverage understood: ${part}`);
    out[m[1]] = {
      lines: { covered: Number(m[2]), total: Number(m[3]) },
      branches: { covered: Number(m[4]), total: Number(m[5]) },
    };
  }
  return out;
}

function testCountsCell(cell) {
  if (cell === '(empty)' || /^\(\S+ absent\)$/.test(cell)) return {};
  const out = {};
  for (const part of splitTop(cell, ';')) {
    const m = part.match(/^(\S+): (\d+)(?: \(\d+ merged into a \d+-row \.each\))?$/);
    assert.ok(m, `test count understood: ${part}`);
    out[m[1]] = Number(m[2]);
  }
  return out;
}

const side = (over) => ({ mutants: {}, coverage: {}, tests: {}, ...over });

for (const row of specRows('dedupe-redundant-tests', 'AC-9')) {
  test(title('AC-9', row, `${row.before} → ${row.after}`), () => {
    const got = checkAfter({
      before: side({ mutants: mutantsCell(row.before) }),
      after: side({ mutants: mutantsCell(row.after) }),
    });
    assert.deepEqual(got, JSON.parse(row['expected']).map(withMutantKeys));
  });
}

// --- AC-10 checkAfter coverage
for (const row of specRows('dedupe-redundant-tests', 'AC-10')) {
  test(title('AC-10', row, `${row['coverage before']} → ${row['coverage after']}`), () => {
    const got = checkAfter({
      before: side({ coverage: coverageCell(row['coverage before']) }),
      after: side({ coverage: coverageCell(row['coverage after']) }),
    });
    assert.deepEqual(got, JSON.parse(row['expected']));
  });
}

for (const row of specRows('dedupe-redundant-tests', 'AC-11')) {
  test(title('AC-11', row, `${row['tests before']} − ${row['removed from the file']} → ${row['tests after']}`), () => {
    const before = testCountsCell(row['tests before']);
    const removed = Number(row['removed from the file']);
    const files = Object.keys(before);
    assert.ok(files.length === 1 || removed === 0, 'removals name the single file of "tests before"');
    const removedByFile = files.length === 1 ? { [files[0]]: removed } : {};
    const got = checkAfter({
      before: side({ tests: before }),
      after: side({ tests: testCountsCell(row['tests after']) }),
      removedByFile,
    });
    assert.deepEqual(got, JSON.parse(row['expected']));
  });
}

// ------------------------------------------------------- AC-12 countTestLoc

function writePackage(root, pkg, cell) {
  mkdirSync(join(root, pkg), { recursive: true });
  if (cell === '(empty package)') return;
  for (const part of splitTop(cell, ';')) {
    let m;
    let path;
    let text;
    if ((m = part.match(/^(\S+) \((\d+)\)$/))) {
      path = m[1];
      text = 'x\n'.repeat(Number(m[2]));
    } else if ((m = part.match(/^(\S+) with the text "(.*)" \(no final \\n\)$/))) {
      path = m[1];
      text = m[2].replace(/\\n/g, '\n');
      assert.ok(!text.endsWith('\n'));
    } else assert.fail(`"files" understood: ${part}`);
    const abs = join(root, pkg, path);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, text);
  }
}

for (const row of specRows('dedupe-redundant-tests', 'AC-12')) {
  test(title('AC-12', row, row.files), () => {
    const root = tempDir();
    writePackage(root, 'server', row.files);
    assert.deepEqual(countTestLoc(root, 'server'), {
      testLoc: Number(row['expected: test']),
      srcLoc: Number(row['expected: source']),
    });
  });
}

// ------------------------------------------------ evidence (AC-13, AC-14)

const PKGS = ['server', 'frontend', 'socket'];
const pkgOf = (file) => file.split('/')[0];
// Subject relative to the package: `server/src/a/x.spec.ts` → `src/a/x`.
const relSubject = (file) => subjectOf(file).slice(pkgOf(file).length + 1);
// `server/src/a/x` → { pkg, subject }.
const batchRef = (s) => ({ pkg: s.split('/')[0], subject: s.slice(s.indexOf('/') + 1) });

// The base of AC-14: budget 1800, cap 60, one batch server/src/a/x verified,
// 3 mutated files, 0 minutes spent before, t2 removed with 2 kills and twin
// t1, t1 in afterTests, server tests 100 → 91, frontend and socket without
// entries and with equal lines.
function baseEvidence() {
  const loc = (before, after) => ({ before: { testLoc: before, srcLoc: 50 }, after: { testLoc: after, srcLoc: 50 } });
  return {
    budgetMinutes: 1800,
    fileCap: 60,
    packages: { server: loc(100, 91), frontend: loc(100, 100), socket: loc(100, 100) },
    skipped: [],
    batches: [
      {
        pkg: 'server',
        subject: 'src/a/x',
        verified: true,
        mutatedFiles: 3,
        spentBeforeMinutes: 0,
        minutes: 10,
        reverted: false,
        reason: null,
        lost: [],
        coverageDrops: [],
        countProblems: [],
        afterTests: [tkey('t1')],
        entries: [entry('t2', { twins: [tkey('t1')], kills: 2, deltaLines: -9 })],
      },
    ],
  };
}

function entry(test, over = {}) {
  return {
    file: FILE0,
    test,
    action: 'removed',
    twins: [],
    kills: 0,
    ids: [],
    axis: null,
    deltaLines: -1,
    ...over,
  };
}

// The base changed by the "evidence" cell of AC-14.
function evidenceCell(cell) {
  if (cell === 'null') return null;
  const ev = baseEvidence();
  const batch = () => {
    assert.ok(ev.batches.length, 'cell changes a batch that exists');
    return ev.batches[0];
  };
  const entryOf = (name) => {
    const e = batch().entries.find((x) => x.test === name);
    assert.ok(e, `entry ${name} in the base`);
    return e;
  };
  const clauses = [
    [/^\(the base\)/, () => {}],
    [
      /^(t\d+) with kills (\d+) and twins \[\]/,
      (m) => Object.assign(entryOf(m[1]), { kills: Number(m[2]), twins: [] }),
    ],
    [/^(t\d+) with twins \[\]/, (m) => Object.assign(entryOf(m[1]), { twins: [] })],
    [/^(t\d+) also removed in the batch/, (m) => batch().entries.push(entry(m[1]))],
    [/^lost (\[[^\]]*\])/, (m) => (batch().lost = list(m[1], mutantRef))],
    [/^batch reverted/, () => Object.assign(batch(), { reverted: true, reason: 'verification reported a loss' })],
    [/^with entry (t\d+)/, (m) => entryOf(m[1])],
    [/^no entries/, () => (batch().entries = [])],
    [
      /^(server|frontend|socket) test (\d+) → (\d+)/,
      (m) => {
        ev.packages[m[1]].before.testLoc = Number(m[2]);
        ev.packages[m[1]].after.testLoc = Number(m[3]);
      },
    ],
    [/^coverage dropped in (\S+)/, (m) => batch().coverageDrops.push(m[1])],
    [/^(?:with )?(\d+) mutated files/, (m) => (batch().mutatedFiles = Number(m[1]))],
    [/^(\d+) min spent before the batch/, (m) => (batch().spentBeforeMinutes = Number(m[1]))],
    [/^batches \[\]/, () => (ev.batches = [])],
    [
      /^not analysed (\[[^\]]*\])/,
      (m) => (ev.skipped = list(m[1], (s) => ({ ...batchRef(s), reason: 'over the cap (61 > 60)' }))),
    ],
    [/^wrong count in (\S+)/, (m) => batch().countProblems.push(m[1])],
    [/^(t\d+) outside afterTests/, (m) => (batch().afterTests = batch().afterTests.filter((t) => t !== tkey(m[1])))],
    [
      /^batch (\S+) appears twice, identical/,
      (m) => {
        assert.equal(`${batch().pkg}/${batch().subject}`, m[1]);
        ev.batches.push(structuredClone(batch()));
      },
    ],
    [/^batch with verified false/, () => (batch().verified = false)],
    [
      /^entry of (\S+) in batch (\S+)/,
      (m) => {
        assert.equal(`${batch().pkg}/${batch().subject}`, m[2]);
        entryOf('t2').file = m[1];
      },
    ],
  ];
  let rest = cell;
  while (rest) {
    const hit = clauses.find(([re]) => re.test(rest));
    assert.ok(hit, `"evidence" understood at: ${rest}`);
    const m = rest.match(hit[0]);
    hit[1](m);
    rest = rest.slice(m[0].length).replace(/^(?:; |, | and | )/, '');
  }
  return ev;
}

for (const row of specRows('dedupe-redundant-tests', 'AC-14')) {
  test(title('AC-14', row, row['evidence']), () => {
    const got = checkEvidence(evidenceCell(row['evidence']));
    assert.deepEqual(got, JSON.parse(row['expected']).map(withMutantKeys));
  });
}

// --------------------------------------------------------- AC-13 ledger

const LEDGER_TITLE = '# Ledger of removed redundant tests';
const LEDGER_HEADER = '| package | file | test | action | twin(s) | kills | ids | axis | Δ lines |';
const SEPARATOR_ROW = /^\|(\s*:?-+:?\s*\|){9}$/;

// The "input" cell of AC-13: one entry of a clean evidence, or one batch.
function entryEvidence(cell) {
  const ev = baseEvidence();
  const b = ev.batches[0];
  const flat = () => {
    for (const p of PKGS) ev.packages[p].after.testLoc = ev.packages[p].before.testLoc;
  };
  let m;
  if ((m = cell.match(/^batch (\S+) reverted, lost (m\d+)$/))) {
    Object.assign(b, batchRef(m[1]), {
      reverted: true,
      lost: [mutantRef(m[2])],
      reason: `mutant no longer killed: ${mutantRef(m[2])}`,
      entries: [],
    });
    flat();
    return ev;
  }
  if ((m = cell.match(/^batch (\S+) not analysed, (.+)$/))) {
    ev.batches = [];
    ev.skipped = [{ ...batchRef(m[1]), reason: m[2] }];
    flat();
    return ev;
  }
  if (cell === 'evidence without entries') {
    b.entries = [];
    flat();
    return ev;
  }
  const parts = splitTop(cell, ';');
  assert.ok(parts.length >= 4, `"input" understood: ${cell}`);
  const [pkg, file, testCell, action, ...rest] = parts;
  const quoted = testCell.match(/^test (.+)$/);
  const name = quoted ? quoted[1].split(' + line break + ').map((s) => JSON.parse(s)).join('\n') : testCell;
  const e = entry(name, { file, action, deltaLines: 0 });
  for (const part of rest) {
    if ((m = part.match(/^twins (\[.*\])$/))) e.twins = list(m[1], testRef);
    else if ((m = part.match(/^kills (\d+)$/))) e.kills = Number(m[1]);
    else if ((m = part.match(/^ids (\[.*\])$/))) e.ids = list(m[1], realIds);
    else if ((m = part.match(/^axis (.+)$/))) e.axis = m[1] === '—' ? null : m[1];
    else if ((m = part.match(/^Δ ([+-]\d+)$/))) e.deltaLines = Number(m[1]);
    else assert.fail(`"input" field understood: ${part}`);
  }
  assert.equal(pkgOf(file), pkg);
  Object.assign(b, { pkg, subject: relSubject(file), entries: [e], afterTests: [...e.twins] });
  flat();
  ev.packages[pkg].after.testLoc = ev.packages[pkg].before.testLoc - 9;
  return ev;
}

const tableRows = (md) => md.split('\n').filter((l) => l.startsWith('|'));

for (const row of specRows('dedupe-redundant-tests', 'AC-13')) {
  test(title('AC-13', row, row.input), () => {
    const ev = entryEvidence(row.input);
    const expected = row['expected: line'];
    const err = errorOf(expected);
    if (err) return throwsWith(() => ledgerMarkdown(ev), err);
    const md = ledgerMarkdown(ev);
    const lines = md.split('\n');
    if (expected === 'only the title, the header and the table separator') {
      const visible = lines.filter((l) => l.trim());
      assert.equal(visible.length, 3, md);
      assert.equal(visible[0], LEDGER_TITLE);
      assert.equal(visible[1], LEDGER_HEADER);
      assert.match(visible[2], SEPARATOR_ROW);
      return;
    }
    assert.equal(lines.find((l) => l.trim()), LEDGER_TITLE);
    assert.ok(lines.includes(LEDGER_HEADER), md);
    const line = withMutantKeys(realIds(expected));
    assert.ok(lines.includes(line), `line ${JSON.stringify(line)} in:\n${md}`);
    if (line.startsWith('|')) assert.equal(tableRows(md).length, 3, md);
    else {
      const heading = /reverted:/.test(line) ? '## Reverted batches' : '## Batches not analysed';
      const at = lines.indexOf(heading);
      assert.ok(at >= 0 && at < lines.indexOf(line), `${heading} above the item:\n${md}`);
    }
  });
}

// ---------------------------------------------------------- AC-20 testIds

for (const row of specRows('dedupe-redundant-tests', 'AC-20')) {
  test(title('AC-20', row, row.text), () => {
    assert.deepEqual(testIds(realIds(literal(row.text))), list(row['expected'], realIds));
  });
}

// --------------------------------------------------------------- AC-21 CLI

const ac14 = new Map(specRows('dedupe-redundant-tests', 'AC-14').map((r) => [r.ex, r]));

// Tokens of the "arguments" cell; a placeholder in parentheses is one token.
function cliArgs(cell, dir) {
  if (cell === '(none)') return { args: [], out: null };
  let out = null;
  const args = (cell.match(/\([^)]*\)|\S+/g) ?? []).map((tok) => {
    let m;
    if (tok === '(temporary file)') return (out = join(dir, 'ledger.md'));
    if (tok === '(clean evidence)') return writeJson(dir, 'clean.json', JSON.stringify(baseEvidence()));
    if (tok === '(JSON cut in the middle)') {
      const text = JSON.stringify(baseEvidence());
      return writeJson(dir, 'cut.json', text.slice(0, Math.floor(text.length / 2)));
    }
    if ((m = tok.match(/^\(the evidence of row (\w+) of criterion 14\)$/))) {
      const r = ac14.get(m[1]);
      assert.ok(r, `row ${m[1]} of AC-14`);
      return writeJson(dir, `row-${m[1]}.json`, JSON.stringify(evidenceCell(r['evidence'])));
    }
    assert.ok(!tok.startsWith('('), `placeholder understood: ${tok}`);
    return tok;
  });
  return { args, out };
}

function writeJson(dir, name, text) {
  const p = join(dir, name);
  writeFileSync(p, text);
  return p;
}

for (const row of specRows('dedupe-redundant-tests', 'AC-21')) {
  test(title('AC-21', row, row.arguments), () => {
    const dir = tempDir();
    const { args, out } = cliArgs(row.arguments, dir);
    const r = spawnSync(process.execPath, [HOOK, ...args], { cwd: ROOT, encoding: 'utf8', timeout: 60000 });
    assert.equal(r.status, Number(row['expected: output']), `stderr: ${r.stderr}`);
    const file = row['expected: output file'];
    if (file === '—') return;
    assert.ok(out, 'the row names an output file');
    if (file === 'not created') return assert.ok(!existsSync(out), `${out} must not exist`);
    assert.equal(file, "equal to the evidence's ledgerMarkdown");
    const evidence = JSON.parse(readFileSync(args[args.indexOf('--evidence') + 1], 'utf8'));
    assert.ok(existsSync(out), `${out} written`);
    assert.equal(readFileSync(out, 'utf8'), ledgerMarkdown(evidence));
  });
}

// ----------------------------------------------------------- R-n properties

// Seeded PRNG (mulberry32): a failing case is reproducible.
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const pick = (r, xs) => xs[Math.floor(r() * xs.length)];
const subset = (r, xs, p) => xs.filter(() => r() < p);
function shuffle(r, xs) {
  const a = [...xs];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

test('R-1: dedupeReportPath never names a gate-mutate report and lives under reports/mutation/dedupe/', () => {
  const r = rng(1);
  const gate = new Set([REPORT, RETRY_REPORT, CARRY_FILE, SAMPLE_FILE]);
  const chars = 'abcXYZ019._-';
  const segment = () => {
    for (;;) {
      const s = Array.from({ length: 1 + Math.floor(r() * 6) }, () => pick(r, [...chars])).join('');
      if (s !== '.' && s !== '..' && !s.includes('__')) return s;
    }
  };
  for (let i = 0; i < 300; i++) {
    const pkg = pick(r, PKGS);
    const subject = ['src', ...Array.from({ length: 1 + Math.floor(r() * 3) }, segment)].join('/');
    const p = dedupeReportPath(pkg, subject);
    assert.ok(!gate.has(p), `${pkg} ${subject} → ${p}`);
    assert.ok(p.startsWith('reports/mutation/dedupe/'), `${pkg} ${subject} → ${p}`);
  }
});

// Random kill sets over two subjects of server, one of frontend, with risk
// mutants (server/src/perms/) among the plain ones.
const GEN_FILES = [
  'server/src/a/x.spec.ts',
  'server/src/a/x.extra.spec.ts',
  'server/src/b/y.spec.ts',
  'frontend/src/u/H.pin.test.tsx',
  'frontend/src/u/H.list.test.tsx',
];
const GEN_MUTANTS = [
  ...[1, 2, 3, 4, 5].map((n) => mkey(n)),
  ...[1, 2, 3].map((n) => mkey(n, 'server/src/perms/p.ts')),
  ...[1, 2].map((n) => mkey(n, 'frontend/src/u/H.tsx')),
];
const GEN_NAMES = ['t1', 't2', 't3', 't4', 'T1', 'case b'];
const GEN_IDS = ['AC-1', 'AC-2', 'R-1'];
const isRisk = (file) => file.startsWith('server/src/perms/');
const mutantFile = (m) => JSON.parse(m)[0];

function genCase(r) {
  const kills = {};
  const n = Math.floor(r() * 10);
  for (let i = 0; i < n; i++) {
    const key = tkey(pick(r, GEN_NAMES), pick(r, GEN_FILES));
    kills[key] = shuffle(r, GEN_MUTANTS).slice(0, Math.floor(r() * 4));
  }
  const keys = Object.keys(kills);
  const protectedTests = subset(r, keys, 0.15);
  if (r() < 0.2) protectedTests.push(tkey('ghost', 'server/src/z/z.spec.ts'));
  const ids = {};
  for (const k of keys) if (r() < 0.35) ids[k] = subset(r, GEN_IDS, 0.5);
  return { kills, protectedTests, ids };
}

const CASES = 300;

test('R-2: every removed test is unprotected and its kill set is covered by kept tests of its own subject', () => {
  const r = rng(2);
  for (let i = 0; i < CASES; i++) {
    const c = genCase(r);
    const { removed } = pickRedundant({ ...c, isRisk });
    const gone = new Set(removed);
    for (const t of removed) {
      assert.ok(!c.protectedTests.includes(t), `protected ${t} removed`);
      const covered = new Set(
        Object.keys(c.kills)
          .filter((u) => !gone.has(u) && subjectOf(fileOfKey(u)) === subjectOf(fileOfKey(t)))
          .flatMap((u) => c.kills[u]),
      );
      for (const m of c.kills[t]) assert.ok(covered.has(m), `${t} removed but ${m} left without a kept killer`);
    }
  }
});

test('R-3: pickRedundant gives the same removed and twins for any order of the keys of kills and protectedTests', () => {
  const r = rng(3);
  for (let i = 0; i < CASES; i++) {
    const c = genCase(r);
    const first = pickRedundant({ ...c, isRisk });
    const kills = Object.fromEntries(shuffle(r, Object.entries(c.kills)));
    const second = pickRedundant({ ...c, kills, protectedTests: shuffle(r, c.protectedTests), isRisk });
    assert.deepEqual(second.removed, first.removed);
    assert.deepEqual(second.twins, first.twins);
  }
});

test('R-4: every risk-path mutant keeps at least min(2, killers before) killers after', () => {
  const r = rng(4);
  for (let i = 0; i < CASES; i++) {
    const c = genCase(r);
    const gone = new Set(pickRedundant({ ...c, isRisk }).removed);
    for (const m of GEN_MUTANTS.filter((x) => isRisk(mutantFile(x)))) {
      const killers = Object.keys(c.kills).filter((u) => c.kills[u].includes(m));
      const kept = killers.filter((u) => !gone.has(u));
      assert.ok(kept.length >= Math.min(2, killers.length), `${m}: ${killers.length} → ${kept.length}`);
    }
  }
});

test('R-5: every id named in a file is still named there, and no file of kills is emptied', () => {
  const r = rng(5);
  for (let i = 0; i < CASES; i++) {
    const c = genCase(r);
    const gone = new Set(pickRedundant({ ...c, isRisk }).removed);
    const keys = Object.keys(c.kills);
    for (const f of new Set(keys.map(fileOfKey))) {
      const inFile = keys.filter((k) => fileOfKey(k) === f);
      const kept = inFile.filter((k) => !gone.has(k));
      assert.ok(kept.length > 0, `${f} emptied`);
      for (const id of new Set(inFile.flatMap((k) => c.ids[k] ?? []))) {
        assert.ok(
          kept.some((k) => (c.ids[k] ?? []).includes(id)),
          `${id} no longer named in ${f}`,
        );
      }
    }
  }
});

// A random evidence near the base: every field a problem can come from moves.
function genEvidence(r) {
  const ev = baseEvidence();
  const b = ev.batches[0];
  b.verified = r() < 0.85;
  b.mutatedFiles = pick(r, [0, 1, 3, 60, 61]);
  b.spentBeforeMinutes = pick(r, [0, 1799, 1800, 1810]);
  b.reverted = r() < 0.25;
  b.lost = r() < 0.25 ? [mkey(1)] : [];
  b.coverageDrops = r() < 0.2 ? ['x.ts'] : [];
  b.countProblems = r() < 0.2 ? ['x.spec.ts'] : [];
  const extra = entry('t1', { kills: pick(r, [0, 1]), twins: r() < 0.5 ? [tkey('t2')] : [] });
  b.entries = subset(r, [b.entries[0], extra], 0.7);
  for (const e of b.entries) {
    if (r() < 0.2) e.twins = [];
    if (r() < 0.2) e.kills = 0;
  }
  b.afterTests = subset(r, [tkey('t1'), tkey('t2'), tkey('t3')], 0.7);
  if (r() < 0.15) ev.batches.push(structuredClone(b));
  if (r() < 0.2) ev.packages.server.after.testLoc = 100;
  return ev;
}

test('R-6: a clean evidence has only verified, capped, in-budget, consistent batches with live twins', () => {
  const r = rng(6);
  let clean = 0;
  for (let i = 0; i < 600; i++) {
    const ev = i === 0 ? baseEvidence() : genEvidence(r);
    if (checkEvidence(ev).length) continue;
    clean++;
    for (const b of ev.batches) {
      assert.ok(b.verified, 'verified');
      assert.ok(b.mutatedFiles > 0 && b.mutatedFiles <= ev.fileCap, `mutatedFiles ${b.mutatedFiles}`);
      assert.ok(b.spentBeforeMinutes < ev.budgetMinutes, `spentBeforeMinutes ${b.spentBeforeMinutes}`);
      if (b.reverted) assert.deepEqual(b.entries, []);
      else {
        assert.deepEqual(b.lost, []);
        assert.deepEqual(b.coverageDrops, []);
        assert.deepEqual(b.countProblems, []);
      }
      const removedKeys = new Set(b.entries.filter((e) => e.action === 'removed').map((e) => tkey(e.test, e.file)));
      for (const e of b.entries) {
        if (e.kills > 0) assert.notDeepEqual(e.twins, [], `${e.test} kills ${e.kills} without a twin`);
        for (const g of e.twins) {
          assert.ok(b.afterTests.includes(g), `twin ${g} in afterTests`);
          assert.ok(!removedKeys.has(g), `twin ${g} also removed`);
        }
      }
    }
  }
  assert.ok(clean > 0, 'some generated evidence is clean');
});

// Test names mixing words, separators, pipes, backslashes, line breaks,
// angle brackets, long digit runs and e-mail addresses.
const NAME_PARTS = [
  'sends',
  'account',
  'café',
  ' ',
  ' ',
  '|',
  '\\',
  '\\|',
  '\n',
  '\r\n',
  '<',
  '>',
  '<b>',
  '-',
  '.',
  '(',
  ')',
  '+',
  '7',
  '42',
  '1234',
  '12345678',
  '(10) 55500-0001',
  '+1 555 010 0199',
  '1234.5678.90',
  'contact@example.com',
  'a.b+c@mail.example.org',
];
const DIGIT_RUN = /\d(?:[ \-.()+]*\d){7,}/;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/;

test('R-7: any test name gives exactly one table row, with no stray pipe, line break, <, long digit run or e-mail', () => {
  const r = rng(7);
  for (let i = 0; i < 400; i++) {
    const name = Array.from({ length: 1 + Math.floor(r() * 8) }, () => pick(r, NAME_PARTS)).join('');
    if (name.trim() === '' || name === 't1') continue;
    const ev = entryEvidence(`server; ${FILE0}; t2; removed; twins [${tkey('t1')}]; kills 1; ids []; axis —; Δ -5`);
    ev.batches[0].entries[0].test = name;
    const md = ledgerMarkdown(ev);
    const rows = tableRows(md).filter((l) => l !== LEDGER_HEADER && !SEPARATOR_ROW.test(l));
    assert.equal(rows.length, 1, `${JSON.stringify(name)} →\n${md}`);
    const [row] = rows;
    assert.ok(row.startsWith(`| server | ${FILE0} | `), `${JSON.stringify(name)} → ${row}`);
    assert.ok(row.endsWith(` | removed | ${tkey('t1')} | 1 | — | — | -5 |`), `${JSON.stringify(name)} → ${row}`);
    assert.equal(row.match(/(?<!\\)\|/g).length, 10, `${JSON.stringify(name)} → ${row}`);
    assert.ok(!row.includes('\r'), `${JSON.stringify(name)} → ${row}`);
    assert.ok(!row.includes('<'), `${JSON.stringify(name)} → ${row}`);
    assert.doesNotMatch(row, DIGIT_RUN, JSON.stringify(name));
    assert.doesNotMatch(row, EMAIL, JSON.stringify(name));
  }
});
