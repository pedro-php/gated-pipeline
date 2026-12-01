// Feature mutate-so-o-que-mudou — the pure functions of the incremental
// premutate: fullRunReason (AC-1), packageReset (AC-2), mapOldLine (AC-3),
// incrementalWindow (AC-4), mergeCarriedReport (AC-5), carriedSampling (AC-6),
// and the rules that are properties over them (R-1, R-2, R-3, R-7, R-10).
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/mutate-incremental-pure.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { specRows, code, json, fn, call, mutateLib, diffLib, linesOf, mulberry32, int, pick, genHeaders, KILLED } from './mutate-incremental-kit.test.mjs';

const CASES = 200;

// ---------------------------------------------------------------------- AC-1

for (const row of specRows('mutate-so-o-que-mudou', 'AC-1')) {
  test(`AC-1.${row.ex}: fullRunReason(registro, janela) → ${row['esperado']}`, async () => {
    const fullRunReason = await fn(mutateLib, 'fullRunReason');
    const got = call('fullRunReason', fullRunReason, json(row['registro anterior']), json(row['janela atual']));
    assert.equal(got, json(row['esperado']));
  });
}

// ---------------------------------------------------------------------- AC-2
// AC-2 states what every row shares: the base tree, the default window
// ("padrão") and the valid mark ("marca válida") the rows override.
const BASE = 'a'.repeat(40);
const WINDOW = { from: 'f'.repeat(40), mutateSample: 1000 };
const VALID_MARK = {
  tree: BASE,
  from: 'f'.repeat(40),
  round: 0,
  mutateSample: 1000,
  mutated: ['src/a.ts:1-100'],
  leftOut: [],
  report: 'abcd'.repeat(16),
};

function markText(cell) {
  const text = String(cell).trim();
  const valid = /^marca válida(?: com `([^`]+)`)?$/.exec(text);
  if (valid) return JSON.stringify(valid[1] ? { ...VALID_MARK, ...JSON.parse(`{${valid[1]}}`) } : VALID_MARK);
  const raw = code(text);
  return raw === 'null' ? null : raw;
}

// gate-mutate-reuse-speedup AC-4 replaced the `null` rows of this table
// (p, q, r, s): a mark without `strykerVersion` now resets with
// "stryker-version", checked after every reason here. Those rows keep their
// intent (valid mark, nothing else changed -> null) by recording the same
// Stryker version the call says is installed. Rows with another reason are
// untouched: their reason comes first.
const INSTALLED_STRYKER = '10.1.1';

function rowMark(row) {
  const mark = markText(row['marca (texto)']);
  if (json(row['esperado']) !== null) return mark;
  return JSON.stringify({ ...JSON.parse(mark), strykerVersion: INSTALLED_STRYKER });
}

for (const row of specRows('mutate-so-o-que-mudou', 'AC-2')) {
  test(`AC-2.${row.ex}: packageReset → ${row['esperado']}`, async () => {
    const packageReset = await fn(mutateLib, 'packageReset');
    const window = row.janela.trim() === 'padrão' ? WINDOW : json(row.janela);
    const got = call('packageReset', packageReset, {
      strykerVersion: INSTALLED_STRYKER,
      mark: rowMark(row),
      reportHash: json(row['relatório']),
      baseTree: BASE,
      from: window.from,
      mutateSample: window.mutateSample,
      changed: json(row['mudanças do pacote']),
    });
    assert.equal(got, json(row['esperado']));
  });
}

// ---------------------------------------------------------------------- AC-3

for (const row of specRows('mutate-so-o-que-mudou', 'AC-3')) {
  test(`AC-3.${row.ex}: mapOldLine(${code(row['cabeçalhos'])}, ${code(row.linha)}) → ${code(row['esperado'])}`, async () => {
    const mapOldLine = await fn(diffLib, 'mapOldLine');
    assert.equal(call('mapOldLine', mapOldLine, json(row['cabeçalhos']), json(row.linha)), json(row['esperado']));
  });
}

// ---------------------------------------------------------------------- AC-4

for (const row of specRows('mutate-so-o-que-mudou', 'AC-4')) {
  test(`AC-4.${row.ex}: incrementalWindow → remutate ${code(row['esperado: remutar'])}, carried ${code(row['esperado: carregadas'])}`, async () => {
    const incrementalWindow = await fn(mutateLib, 'incrementalWindow');
    const got = call('incrementalWindow', incrementalWindow, {
      window: json(row.janela),
      history: json(row['histórico']),
      survivors: json(row.sobreviventes),
      killed: json(row.mortos),
      headers: json(row['cabeçalhos']),
      risky: json(row.risco),
    });
    assert.deepEqual(got?.remutate, json(row['esperado: remutar']), 'remutate');
    assert.deepEqual(got?.leftOut, json(row['esperado: leftOut']), 'leftOut');
    assert.equal(got?.carried, json(row['esperado: carregadas']), 'carried');
  });
}

// ---------------------------------------------------------------------- AC-5
// Notação: mutants `arquivo:início-fim:Status[:mutador]`, compared as a set.

const DEFAULT_MUTATOR = 'ConditionalExpression';
function mutant(spec) {
  const [file, span, status, mutatorName = DEFAULT_MUTATOR] = spec.split(':');
  const [start, end] = span.split('-').map(Number);
  return {
    file,
    m: {
      id: spec,
      mutatorName,
      replacement: 'true',
      status,
      location: { start: { line: start, column: 1 }, end: { line: end, column: 5 } },
    },
  };
}
function report(list) {
  if (list === null) return null;
  const files = {};
  for (const s of list) {
    const { file, m } = mutant(s);
    (files[file] ??= { mutants: [] }).mutants.push(m);
  }
  return { files };
}
function notation(rep, withMutator) {
  return Object.entries(rep?.files ?? {})
    .flatMap(([file, v]) =>
      (v?.mutants ?? []).map((m) => `${file}:${m.location.start.line}-${m.location.end.line}:${m.status}${withMutator ? `:${m.mutatorName}` : ''}`)
    )
    .sort();
}

for (const row of specRows('mutate-so-o-que-mudou', 'AC-5')) {
  test(`AC-5.${row.ex}: mergeCarriedReport → ${code(row['esperado'])}`, async () => {
    const mergeCarriedReport = await fn(mutateLib, 'mergeCarriedReport');
    const prev = json(row['relatório anterior']);
    const cur = json(row['relatório novo']);
    const want = json(row['esperado']);
    const withMutator = [...(prev ?? []), ...cur, ...want].some((s) => s.split(':').length > 3);
    const got = call('mergeCarriedReport', mergeCarriedReport, {
      previous: report(prev),
      current: report(cur),
      headers: json(row['cabeçalhos']),
      window: json(row.janela),
    });
    assert.deepEqual(notation(got, withMutator), [...want].sort());
  });
}

// ---------------------------------------------------------------------- AC-6

for (const row of specRows('mutate-so-o-que-mudou', 'AC-6')) {
  test(`AC-6.${row.ex}: carriedSampling(${code(row.pkg)}, population ${code(row.population)}, leftOut ${code(row.leftOut)}) → ${code(row['esperado'])}`, async () => {
    const carriedSampling = await fn(mutateLib, 'carriedSampling');
    const got = call('carriedSampling', carriedSampling, {
      pkg: code(row.pkg),
      population: json(row.population),
      leftOut: json(row.leftOut),
      mutants: json(row.mutants),
      killed: json(row.killed),
      alive: json(row.alive),
    });
    assert.deepEqual(got, json(row['esperado']));
  });
}

// ------------------------------------------------------- generated inputs

const STATUSES = ['Killed', 'Timeout', 'CompileError', 'Survived', 'NoCoverage', 'RuntimeError', 'Ignored'];
const FILES = ['a.ts', 'b.ts'];

function genRanges(rnd, file, len, max = 3) {
  const out = [];
  let at = 1;
  for (let i = 0; i < max && at <= len; i++) {
    const a = int(rnd, at, Math.min(len, at + 10));
    const b = int(rnd, a, Math.min(len, a + 6));
    out.push(`${file}:${a}-${b}`);
    at = b + 2;
  }
  return out;
}

// A per-file world: old length, headers, new length.
function genWorld(rnd) {
  const world = {};
  for (const f of FILES) {
    const oldLen = int(rnd, 5, 40);
    const touched = rnd() < 0.7;
    const { headers, newLen } = touched ? genHeaders(rnd, oldLen) : { headers: [], newLen: oldLen };
    world[f] = { oldLen, newLen: Math.max(newLen, 0), headers };
  }
  const headers = {};
  for (const f of FILES) if (world[f].headers.length || rnd() < 0.5) headers[f] = world[f].headers;
  return { world, headers };
}

// Images of old `file:line`s through the module's own mapOldLine (pinned by AC-3 and R-7).
function imagesOf(mapOldLine, headers, lines) {
  const out = new Set();
  for (const l of lines) {
    const file = l.slice(0, l.lastIndexOf(':'));
    const n = Number(l.slice(l.lastIndexOf(':') + 1));
    const img = mapOldLine(headers[file] ?? [], n);
    if (img !== null && img !== undefined) out.add(`${file}:${img}`);
  }
  return out;
}

// ---------------------------------------------------------------------- R-1

test('R-1: every mutant mergeCarriedReport carries from the previous report is dead, untouched since the base tree and inside the current window', async () => {
  const mergeCarriedReport = await fn(mutateLib, 'mergeCarriedReport');
  const mapOldLine = await fn(diffLib, 'mapOldLine');
  const rnd = mulberry32(20261006);
  for (let i = 0; i < CASES; i++) {
    const { world, headers } = genWorld(rnd);
    const window = FILES.flatMap((f) => (world[f].newLen > 0 && rnd() < 0.8 ? genRanges(rnd, f, world[f].newLen, 2) : []));
    const prevSpecs = FILES.flatMap((f) =>
      Array.from({ length: int(rnd, 0, 6) }, () => {
        const a = int(rnd, 1, world[f].oldLen);
        const b = Math.min(world[f].oldLen, a + int(rnd, 0, 2));
        return `${f}:${a}-${b}:${pick(rnd, STATUSES)}:${pick(rnd, ['ConditionalExpression', 'BooleanLiteral'])}`;
      })
    );
    const curSpecs = FILES.flatMap((f) =>
      world[f].newLen > 0
        ? Array.from({ length: int(rnd, 0, 3) }, () => {
            const a = int(rnd, 1, world[f].newLen);
            return `${f}:${a}-${a}:${pick(rnd, STATUSES)}:${pick(rnd, ['ConditionalExpression', 'BooleanLiteral'])}`;
          })
        : []
    );
    const previous = report(prevSpecs);
    const current = report(curSpecs);
    const got = call('mergeCarriedReport', mergeCarriedReport, { previous, current, headers, window });
    const inWindow = new Set(linesOf(window));
    const key = (file, m) => `${file}|${m.location.start.line}:${m.location.start.column}|${m.location.end.line}:${m.location.end.column}|${m.mutatorName}|${m.replacement}`;
    const fresh = new Set(Object.entries(current.files).flatMap(([f, v]) => v.mutants.map((m) => key(f, m))));
    for (const [file, v] of Object.entries(got?.files ?? {})) {
      for (const m of v?.mutants ?? []) {
        if (fresh.has(key(file, m))) continue;
        const ctx = `case ${i}: ${file}:${m.location.start.line}-${m.location.end.line}:${m.status} prev=${JSON.stringify(prevSpecs)} headers=${JSON.stringify(headers)} window=${JSON.stringify(window)}`;
        assert.ok(KILLED.has(m.status), `carried mutant is dead — ${ctx}`);
        const origin = (previous.files[file]?.mutants ?? []).find((p) => {
          if (p.status !== m.status || p.mutatorName !== m.mutatorName || p.replacement !== m.replacement) return false;
          const span = [];
          for (let n = p.location.start.line; n <= p.location.end.line; n++) span.push(mapOldLine(headers[file] ?? [], n));
          const consecutive = span.every((x, k) => x !== null && (k === 0 || x === span[k - 1] + 1));
          return consecutive && span[0] === m.location.start.line && span.at(-1) === m.location.end.line;
        });
        assert.ok(origin, `carried mutant comes from an untouched dead mutant of the previous report — ${ctx}`);
        for (let n = m.location.start.line; n <= m.location.end.line; n++) {
          assert.ok(inWindow.has(`${file}:${n}`), `every line of the carried span is in the window — ${ctx}`);
        }
      }
    }
  }
});

// ------------------------------------------------------------ R-2 and R-3

function genIncremental(rnd) {
  const { world, headers } = genWorld(rnd);
  const window = FILES.flatMap((f) => (world[f].newLen > 0 && rnd() < 0.85 ? genRanges(rnd, f, world[f].newLen, 2) : []));
  const mutated = [];
  const leftOut = [];
  for (const f of FILES) {
    for (const r of genRanges(rnd, f, world[f].oldLen, 3)) (rnd() < 0.7 ? mutated : leftOut).push(r);
  }
  const survivors = FILES.flatMap((f) => (rnd() < 0.15 ? [f] : genRanges(rnd, f, world[f].oldLen, int(rnd, 0, 2)).map((r) => r)));
  const killed = FILES.flatMap((f) => genRanges(rnd, f, world[f].oldLen, int(rnd, 0, 2)));
  const risky = FILES.filter(() => rnd() < 0.3);
  return { window, history: { mutated, leftOut }, survivors, killed, headers, risky };
}

test('R-2: every window line without history is handed to Stryker or left out, and never counted as carried', async () => {
  const incrementalWindow = await fn(mutateLib, 'incrementalWindow');
  const mapOldLine = await fn(diffLib, 'mapOldLine');
  const rnd = mulberry32(7);
  for (let i = 0; i < CASES; i++) {
    const input = genIncremental(rnd);
    const got = call('incrementalWindow', incrementalWindow, input);
    const win = linesOf(input.window);
    const known = imagesOf(mapOldLine, input.headers, [...linesOf(input.history.mutated), ...linesOf(input.history.leftOut)]);
    const mutatedImages = imagesOf(mapOldLine, input.headers, linesOf(input.history.mutated));
    const remutate = new Set(linesOf(got?.remutate));
    const left = new Set(linesOf(got?.leftOut));
    const ctx = `case ${i}: ${JSON.stringify(input)} → ${JSON.stringify(got)}`;
    for (const l of win.filter((x) => !known.has(x))) {
      assert.ok(remutate.has(l) || left.has(l), `${l} has no history: remutated or left out — ${ctx}`);
    }
    const carried = win.filter((l) => mutatedImages.has(l) && !remutate.has(l)).length;
    assert.equal(got?.carried, carried, `carried counts only images of mutated lines outside remutate — ${ctx}`);
  }
});

test('R-3: every previous survivor whose line has an image in the window is remutated (a survivor without a line: the whole file)', async () => {
  const incrementalWindow = await fn(mutateLib, 'incrementalWindow');
  const mapOldLine = await fn(diffLib, 'mapOldLine');
  const rnd = mulberry32(33);
  for (let i = 0; i < CASES; i++) {
    const input = genIncremental(rnd);
    const got = call('incrementalWindow', incrementalWindow, input);
    const win = linesOf(input.window);
    const inWin = new Set(win);
    const remutate = new Set(linesOf(got?.remutate));
    const ctx = `case ${i}: ${JSON.stringify(input)} → ${JSON.stringify(got)}`;
    for (const s of input.survivors) {
      const wanted = s.includes(':') ? [...imagesOf(mapOldLine, input.headers, linesOf([s]))].filter((l) => inWin.has(l)) : win.filter((l) => l.startsWith(`${s}:`));
      for (const l of wanted) assert.ok(remutate.has(l), `survivor ${s} → ${l} is remutated — ${ctx}`);
    }
  }
});

// ---------------------------------------------------------------------- R-7

test('R-7: mapOldLine keeps order (l1 < l2 ⇒ image(l1) < image(l2)) and leaves every line before the first hunk where it was', async () => {
  const mapOldLine = await fn(diffLib, 'mapOldLine');
  const rnd = mulberry32(77);
  for (let i = 0; i < CASES; i++) {
    const oldLen = int(rnd, 1, 60);
    const { headers } = genHeaders(rnd, oldLen, 4);
    const images = [];
    for (let l = 1; l <= oldLen + 3; l++) images.push([l, call('mapOldLine', mapOldLine, headers, l)]);
    const mapped = images.filter(([, img]) => img !== null);
    for (let k = 1; k < mapped.length; k++) {
      assert.ok(mapped[k][1] > mapped[k - 1][1], `case ${i}: ${JSON.stringify(headers)} maps ${mapped[k - 1][0]}→${mapped[k - 1][1]} and ${mapped[k][0]}→${mapped[k][1]}`);
    }
    const first = headers.length ? Number(/^@@ -(\d+)/.exec(headers[0])[1]) : oldLen + 4;
    for (let l = 1; l < first; l++) {
      assert.equal(call('mapOldLine', mapOldLine, headers, l), l, `case ${i}: ${JSON.stringify(headers)}: line ${l} is before the first hunk`);
    }
  }
});

// --------------------------------------------------------------------- R-10

const GARBAGE = [null, undefined, 0, -1, 1.5, Number.NaN, '', 'x', '--output=x', 'HEAD~1', [], [1], {}, { a: 1 }, true, 'a'.repeat(40), 'A'.repeat(40), 'g'.repeat(40)];
const SHA = 'a'.repeat(40);
const VALID_RECORD = { round: 0, tree: SHA, exit: 0, rewinds: 0, result: { from: 'f'.repeat(40) } };

function corruptRecord(rnd) {
  if (rnd() < 0.2) return pick(rnd, GARBAGE.filter((g) => g !== null && g !== undefined));
  const rec = structuredClone(VALID_RECORD);
  const field = pick(rnd, ['round', 'tree', 'exit', 'rewinds', 'result', 'result.from']);
  const bad = pick(
    rnd,
    GARBAGE.filter((g) => {
      if (field === 'round' || field === 'rewinds') return !(Number.isInteger(g) && g >= 0);
      if (field === 'exit') return g !== 0 && g !== 1 && g !== 2;
      if (field === 'result') return g === null || typeof g !== 'object' || Array.isArray(g) || !('from' in g);
      return !(typeof g === 'string' && /^[0-9a-f]{40}$/.test(g));
    })
  );
  if (field === 'result.from') rec.result.from = bad;
  else if (bad === undefined) delete rec[field];
  else rec[field] = bad;
  return rec;
}

test('R-10: fullRunReason never throws, and a malformed record is a full run (a reason, never null)', async () => {
  const fullRunReason = await fn(mutateLib, 'fullRunReason');
  const rnd = mulberry32(10);
  for (let i = 0; i < CASES; i++) {
    const prev = corruptRecord(rnd);
    const got = call('fullRunReason', fullRunReason, prev, { round: 0, from: 'f'.repeat(40), rewinds: 0 });
    assert.ok(typeof got === 'string' && got.length > 0, `case ${i}: ${JSON.stringify(prev)} → ${JSON.stringify(got)}`);
  }
  for (const cur of GARBAGE) call('fullRunReason', fullRunReason, VALID_RECORD, cur);
});

test('R-10: packageReset never throws, and a malformed mark resets the package (a reason, never null)', async () => {
  const packageReset = await fn(mutateLib, 'packageReset');
  const rnd = mulberry32(11);
  const goodMark = { tree: SHA, from: 'f'.repeat(40), round: 0, mutateSample: 1000, mutated: ['src/a.ts:1-10'], leftOut: [], report: 'ab'.repeat(32) };
  for (let i = 0; i < CASES; i++) {
    let text;
    if (rnd() < 0.3) {
      text = JSON.stringify(goodMark).slice(0, int(rnd, 0, 60));
    } else {
      const m = structuredClone(goodMark);
      const field = pick(rnd, Object.keys(goodMark));
      m[field] = pick(rnd, [null, -1, 1.5, '', '--output=x', ['src/a.ts:5-3'], ['x'], {}, 'zz'.repeat(32)]);
      text = JSON.stringify(m);
    }
    const got = call('packageReset', packageReset, {
      mark: text,
      reportHash: 'ab'.repeat(32),
      baseTree: SHA,
      from: 'f'.repeat(40),
      mutateSample: 1000,
      changed: [],
    });
    assert.ok(typeof got === 'string' && got.length > 0, `case ${i}: ${text} → ${JSON.stringify(got)}`);
  }
  for (const g of GARBAGE) call('packageReset', packageReset, { mark: JSON.stringify(goodMark), reportHash: 'ab'.repeat(32), baseTree: SHA, from: 'f'.repeat(40), mutateSample: 1000, changed: g });
});

test('R-10: mapOldLine never throws; malformed headers or line give null', async () => {
  const mapOldLine = await fn(diffLib, 'mapOldLine');
  const rnd = mulberry32(12);
  const BAD_HEADERS = [null, undefined, 'x', 5, {}, ['lixo'], [null], [5], ['@@ -a +b @@'], ['@@ -1.5 +2 @@'], ['@@ -2 +2 @@', '@@ -1 +1 @@']];
  for (let i = 0; i < CASES; i++) {
    const headers = pick(rnd, BAD_HEADERS);
    const line = pick(rnd, [null, undefined, 0, -3, 1.5, '3', Number.NaN, 5]);
    const got = call('mapOldLine', mapOldLine, headers, line);
    assert.equal(got, null, `case ${i}: ${JSON.stringify(headers)}, ${JSON.stringify(line)} → ${JSON.stringify(got)}`);
  }
});
