// Test fold: keeps new tests in the existing test file of their module and keeps
// a locked test file append-only (fix test-redundancy-reduce).
//   moduleOf            module of a test file (registry `module: true`, else longest dotted prefix with a source)
//   foldHits            new test files whose module already has tests of the same kind
//   justifiedTestFiles  files the item doc justifies in `## New test files`
//   itemIdsIn           criterion and rule ids a test text credits to the item
//   appendOnlyProblems  why `next` is not `reference` plus inserted lines
//   baseTestFiles       test files that exist at the merge-base
//   submoduleBaseTests  Go test files of the Go fork at the base gitlink
//   existingTestFiles   baseTestFiles plus submoduleBaseTests
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { L, reEsc } from "./locale.mjs";

import { goFork, hookRegistry } from './packages.mjs';
import { forkGit } from './risk-paths.mjs';
import { comparePilot, declaratorsOf, globRe, statementsOf, tokenTree } from './test-weight.mjs';

const TEST_SUFFIX = /\.(?:spec\.tsx?|test\.tsx?|db-spec\.ts)$/;
const DB_SUFFIX = /\.db-spec\.ts$/;
let folded = null;
const inApp = (rel) => {
  folded ??= hookRegistry().filter((e) => e.foldsTests === true);
  return folded.some((e) => rel.startsWith(`${e.dir}/`));
};

const isTestFile = (rel) => TEST_SUFFIX.test(rel);

// ------------------------------------------------------------------- moduleOf

export function moduleOf(rel, { exists, registry = [] }) {
  if (!inApp(rel) || !isTestFile(rel)) return null;
  const entry = registry.find((e) => e.module === true && globRe(e.files).test(rel));
  if (entry) return entry.files;
  const slash = rel.lastIndexOf('/');
  const dir = rel.slice(0, slash);
  const parts = rel.slice(slash + 1).replace(TEST_SUFFIX, '').split('.');
  for (let n = parts.length; n >= 1; n--) {
    const prefix = parts.slice(0, n).join('.');
    if (exists(`${dir}/${prefix}.ts`) || exists(`${dir}/${prefix}.tsx`)) return `${dir}/${prefix}`;
  }
  return null;
}

// ------------------------------------------------------------------- foldHits

export function foldHits({ added, before, exists, registry = [], justified = [] }) {
  const skip = new Set(justified);
  const hits = [];
  for (const file of added) {
    if (skip.has(file)) continue;
    const mod = moduleOf(file, { exists, registry });
    if (mod === null) continue;
    const db = DB_SUFFIX.test(file);
    const same = before.filter((b) => DB_SUFFIX.test(b) === db && exists(b) && moduleOf(b, { exists, registry }) === mod);
    if (same.length > 0) hits.push(`new test file in a module with tests: ${file} → ${mod} (${same.length} existing)`);
  }
  return hits;
}

// --------------------------------------------------------- justifiedTestFiles

export function justifiedTestFiles(doc) {
  const lines = String(doc).split(/\r?\n/);
  const heading = new RegExp(`^##\\s+${reEsc(L("heading.newTestFiles"))}\\s*$`);
  const start = lines.findIndex((l) => heading.test(l));
  if (start === -1) return [];
  const out = [];
  const seen = new Set();
  for (let i = start + 1; i < lines.length && !/^##\s/.test(lines[i]); i++) {
    const m = /^\s*-\s+`([^`]+)`\s+—\s*(.*)$/.exec(lines[i]);
    if (!m || !/\S/.test(m[2]) || seen.has(m[1])) continue;
    seen.add(m[1]);
    out.push({ file: m[1], reason: m[2].trim() });
  }
  return out;
}

// ----------------------------------------------------------------- itemIdsIn

const ID = '[A-Z]{1,2}-?\\d+(?![A-Za-z0-9])';
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function itemIdsIn(text, { slug, existing }) {
  const re = existing
    ? new RegExp(`(?<![A-Za-z0-9_-])${escapeRe(slug)} (${ID})`, 'g')
    : new RegExp(`(?<![A-Za-z0-9])(${ID})`, 'g');
  return [...new Set([...String(text).matchAll(re)].map((m) => m[1]))];
}

// ------------------------------------------------------------ appendOnlyProblems

const DECL = /^(?:export\s+(?:default\s+)?)?(?:async\s+)?(?:function\*?\s+([A-Za-z_$][\w$]*)|(?:const|let|var)\s+([A-Za-z_$][\w$]*)|class\s+([A-Za-z_$][\w$]*))/;

const squash = (lines) =>
  lines
    .map((l) => l.trim().replace(/\s+/g, ' '))
    .filter(Boolean)
    .join('\n');

const startOf = (x) => (isGroup(x) ? (x.open ?? x.items[0]) : x);
const endOf = (x) => {
  if (!isGroup(x)) return x.s + x.v.length;
  if (x.close) return x.close.s + x.close.v.length;
  return x.items.length ? endOf(x.items[x.items.length - 1]) : x.open.s + x.open.v.length;
};
// Offset of the start of each line of `text`; `lineAt` finds the line of an offset.
function lineIndex(text) {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === '\n') starts.push(i + 1);
  return (off) => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= off) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };
}

// Top-level declarations (function, const/let/var, class) by name → normalized
// text, found by the token boundaries of the statements of `tree`. A head is
// the first token of a statement, or a top-level token at the start of a line:
// with no `;`, the statement split glues a line to a statement that ends in a
// token still taking an operand in an expression (`=> void`, the `>>` of
// `Awaited<ReturnType<F>>`, `let cb: () => void`), so a declaration on that
// line is found by its line, as when declarations were read line by line. A
// line-start head of the same name continues the declaration before it (a head
// over two lines, `export default` / `function f`; overload signatures).
// A declaration ends where the next head of its statement starts, or with the
// statement (its `;` included).
function declarations(text, tree) {
  const out = new Map();
  const lines = text.split('\n');
  const lineAt = lineIndex(text);
  const items = tree.items;
  const nameAt = (tok) => {
    const m = DECL.exec(text.slice(tok.s, tok.s + 400));
    return m ? (m[1] ?? m[2] ?? m[3]) : null;
  };
  const add = (name, head, last) => {
    let end = endOf(last);
    const next = items[items.indexOf(last) + 1];
    if (next && next.t === 'p' && next.v === ';') end = next.s + 1;
    if (!out.has(name)) out.set(name, squash(lines.slice(lineAt(head.s), lineAt(Math.max(end - 1, head.s)) + 1)));
  };
  for (const st of statementsOf(items)) {
    let cur = null;
    st.forEach((x, k) => {
      const tok = startOf(x);
      const name = k === 0 || text[tok.s - 1] === '\n' ? nameAt(tok) : null;
      if (name === null || name === cur?.name) return;
      if (cur) add(cur.name, cur.head, st[k - 1]);
      cur = { name, head: tok };
    });
    if (cur) add(cur.name, cur.head, st[st.length - 1]);
  }
  return out;
}

// Net bracket change of each line of `text`, over bracket tokens only.
function lineDeltas(text, tree) {
  const lineAt = lineIndex(text);
  const delta = new Array(text.split('\n').length).fill(0);
  const at = (tk, d) => {
    delta[lineAt(tk.s + tk.v.length - 1)] += d;
  };
  const walk = (items) => {
    for (const x of items) {
      if (isGroup(x)) {
        if (x.open) at(x.open, 1);
        walk(x.items);
        if (x.close) at(x.close, -1);
      }
    }
  };
  walk(tree.items);
  return delta;
}

const SCRIPT = /\.[cm]?[jt]sx?$/;

// What an inserted block may do to the locked lines around it: it must be
// balanced — it opens and closes no scope of its own around a locked line.
// What its statements bind and run is read on the token tree (`insertedEffects`).
function insertedProblems(nxt, matched, delta) {
  const out = [];
  for (let i = 0; i < nxt.length; i++) {
    if (matched.has(i)) continue;
    const start = i;
    while (i + 1 < nxt.length && !matched.has(i + 1)) i++;
    let rel = 0;
    for (let j = start; j <= i; j++) {
      rel += delta[j];
      if (rel < 0) {
        out.push(`context changed: line ${j + 1}: inserted block closes an existing scope`);
        return out;
      }
    }
    if (rel !== 0) {
      out.push(`context changed: line ${start + 1}: inserted block opens a scope over existing lines`);
      return out;
    }
  }
  return out;
}

// ------------------------------------------------------------ insertedEffects
// Gate round 1 (AC-16 Failure, R-1): read as a token tree, a statement made only
// of inserted lines (a new statement) sits at the top level or directly in an
// existing describe, and it may not
//   - bind a name the existing code of its scope reads, or a test global
//     (`it`, `expect`, …): `context changed: line n: <name> shadows an existing binding`;
//   - import a module only for its side effects.
// Inserted lines inside an existing statement that is not a describe (a
// helper, a class, a hook, a test) are `insertion inside an existing <what>`.
//
// Gate round 2 (AC-16, R-1): what a new statement runs while the file loads —
// the top level and the describe bodies — is read statement by statement
// against an allowlist (`loadTime`). The body of a new test runs at test time:
// what it assigns or calls is no change to the old tests.

const TEST_GLOBALS = new Set([
  'it', 'test', 'describe', 'suite', 'expect', 'beforeEach', 'beforeAll', 'afterEach', 'afterAll', 'jest', 'vi', 'fit', 'xit', 'xtest',
  'fdescribe', 'xdescribe',
]);
const DESCRIBE_FNS = new Set(['describe', 'suite', 'fdescribe', 'xdescribe']);
const TEST_FNS = new Set(['it', 'test', 'fit', 'xit', 'xtest']);
const HOOK_FNS = new Set(['beforeEach', 'beforeAll', 'afterEach', 'afterAll']);
const ASSIGN_OPS = new Set(['=', '+=', '-=', '*=', '/=', '%=', '**=', '<<=', '>>=', '>>>=', '&=', '|=', '^=', '&&=', '||=', '??=']);
const DECLARE_WORDS = new Set(['const', 'let', 'var']);
// The built-in methods that change their first argument.
const MUTATORS = {
  Object: new Set(['assign', 'defineProperty', 'defineProperties', 'setPrototypeOf', 'freeze', 'seal', 'preventExtensions']),
  Reflect: new Set(['set', 'defineProperty', 'deleteProperty', 'setPrototypeOf', 'preventExtensions']),
};
// Built-in functions and namespace methods (null: every method) that read their
// arguments and build a new value: calling them as the file loads changes nothing.
const PURE_CALLS = new Set([
  'specRows', 'String', 'Number', 'Boolean', 'BigInt', 'Symbol', 'parseInt', 'parseFloat', 'isNaN', 'isFinite', 'encodeURIComponent',
  'decodeURIComponent', 'encodeURI', 'decodeURI', 'structuredClone',
]);
const PURE_METHODS = new Map([
  ['JSON', null],
  ['Math', null],
  ['Object', new Set(['keys', 'values', 'entries', 'fromEntries', 'getOwnPropertyNames', 'getPrototypeOf', 'is', 'isFrozen', 'hasOwn', 'create'])],
  ['Array', new Set(['isArray', 'from', 'of'])],
  ['Number', new Set(['isFinite', 'isInteger', 'isNaN', 'isSafeInteger', 'parseFloat', 'parseInt'])],
  ['String', new Set(['fromCharCode', 'fromCodePoint', 'raw'])],
  ['Date', new Set(['now', 'parse', 'UTC'])],
]);
// Constructors of a new built-in value: what they receive is read, not kept shared.
const PURE_CTORS = new Set([
  'Map', 'Set', 'WeakMap', 'WeakSet', 'Array', 'Date', 'Error', 'TypeError', 'RangeError', 'RegExp', 'URL', 'URLSearchParams', 'Uint8Array',
  'Promise', 'AbortController', 'Headers', 'Request', 'Response', 'FormData', 'Blob',
]);
// Words that name no binding.
const KEYWORDS = new Set([
  'this', 'super', 'null', 'undefined', 'true', 'false', 'NaN', 'Infinity', 'arguments', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete',
  'void', 'await', 'yield', 'async', 'function', 'class', 'return', 'if', 'else', 'for', 'while', 'do', 'switch', 'case', 'default', 'break',
  'continue', 'throw', 'try', 'catch', 'finally', 'const', 'let', 'var', 'export', 'from', 'as', 'satisfies', 'keyof', 'extends',
  'implements', 'static', 'debugger', 'with', 'enum', 'type', 'interface', 'declare', 'readonly', 'abstract', 'public', 'private',
  'protected', 'is', 'asserts', 'infer', 'unique',
]);
// Words that start no operand: an operator word, a word that needs a value after it, a statement word.
const NOT_PRIMARY = new Set([
  'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void', 'await', 'yield', 'as', 'satisfies', 'keyof', 'extends', 'implements',
  'return', 'case', 'else', 'throw', 'do', 'async', 'function', 'class', 'const', 'let', 'var', 'export', 'default', 'from', 'static',
  'readonly', 'abstract', 'public', 'private', 'protected', 'declare', 'if', 'for', 'while', 'switch', 'catch', 'with', 'try', 'finally',
]);
// Statement words outside the allowlist of load-time code.
const CONTROL_WORDS = new Set(['if', 'for', 'while', 'do', 'switch', 'try', 'with', 'throw', 'else', 'break', 'continue', 'debugger']);
// Words after which an expression (so a JSX element) may start.
const EXPR_WORDS = new Set(['return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void', 'throw', 'case', 'do', 'else', 'await', 'yield', 'extends', 'default']);
// A token before a `{` that puts it in a type, not in a body.
const TYPE_PUNCT = new Set([':', '|', '&', '<', ',', '=>']);
const TYPE_WORDS = new Set(['typeof', 'keyof', 'extends', 'implements']);

const isGroup = (x) => Boolean(x) && x.items !== undefined;
const isP = (x, v) => Boolean(x) && !isGroup(x) && x.t === 'p' && x.v === v;
const isId = (x, v) => Boolean(x) && !isGroup(x) && x.t === 'id' && (v === undefined || x.v === v);
const opens = (x, c) => isGroup(x) && x.open?.t === 'p' && x.open.v === c;
const isMember = (items, k) => isP(items[k - 1], '.') || isP(items[k - 1], '?.');
const isTpl = (x) => Boolean(x) && (x.t === 'tpl' || (isGroup(x) && x.open?.t === 'tplHead'));
const firstTok = (x) => (isGroup(x) ? x.open : x);
const inType = (prev) => (Boolean(prev) && !isGroup(prev) && prev.t === 'p' && TYPE_PUNCT.has(prev.v)) || (isId(prev) && TYPE_WORDS.has(prev.v));

function flatTokens(items, out = []) {
  for (const x of items) {
    if (isGroup(x)) {
      if (x.open) out.push(x.open);
      flatTokens(x.items, out);
      if (x.close) out.push(x.close);
    } else out.push(x);
  }
  return out;
}

// A key of an object literal or an object type at items[k] (`{ status: 'ok' }`,
// `{ n?: number }`): an identifier that starts an entry and is followed by `:`.
// A shorthand (`{ status }`) and a ternary branch (`a ? b : c`) are no key.
const KEY_PREFIX = new Set(['readonly', 'public', 'private', 'protected', 'static', 'declare', 'abstract']);
function isKey(items, k) {
  const next = items[k + 1];
  if (!(isP(next, ':') || (isP(next, '?') && isP(items[k + 2], ':')))) return false;
  const prev = items[k - 1];
  return prev === undefined || isP(prev, ',') || isP(prev, ';') || (isId(prev) && KEY_PREFIX.has(prev.v));
}

// Identifiers read or bound (not a member name after `.`, not an object key), of the tokens `keep` accepts.
function freeIds(items, keep = () => true, out = new Set(), inObject = false) {
  items.forEach((x, k) => {
    if (isGroup(x)) {
      freeIds(x.items, keep, out, opens(x, '{'));
      return;
    }
    if (x.t !== 'id' || isMember(items, k) || !keep(x)) return;
    if (inObject && isKey(items, k)) return;
    out.add(x.v);
  });
  return out;
}

function splitComma(items) {
  const out = [[]];
  for (const x of items) {
    if (isP(x, ',')) out.push([]);
    else out[out.length - 1].push(x);
  }
  return out.filter((e) => e.length);
}

// The names a binding pattern binds: `a`, `{ a, b: c = 1, ...d }`, `[a, [b]]`,
// a parameter list `(a: T, b = 1, private c)`.
function patternIds(x) {
  if (isId(x)) return [x.v];
  if (!isGroup(x)) return [];
  const out = [];
  for (const el of splitComma(x.items)) {
    let e = el;
    const eq = e.findIndex((y) => isP(y, '='));
    if (eq !== -1) e = e.slice(0, eq);
    if (isP(e[0], '...')) e = e.slice(1);
    const colon = e.findIndex((y) => isP(y, ':'));
    if (colon !== -1) e = opens(x, '{') ? e.slice(colon + 1) : e.slice(0, colon);
    const ids = e.filter((y) => isId(y));
    if (isGroup(e[0])) out.push(...patternIds(e[0]));
    else if (ids.length) out.push(ids[ids.length - 1].v);
  }
  return out;
}

// The test-call chain at items[k] (`it(…)`, `describe.each(rows)(…)`, `xit(…)`): { fn, args, end } or null.
function testChain(items, k) {
  const x = items[k];
  if (!isId(x) || isMember(items, k) || !TEST_GLOBALS.has(x.v)) return null;
  let j = k + 1;
  let last = -1;
  for (;;) {
    const y = items[j];
    if (isP(y, '.') && isId(items[j + 1])) j += 2;
    else if (opens(y, '(')) {
      last = j;
      j++;
    } else if (isTpl(y)) j++;
    else break;
  }
  if (last === -1 || last !== j - 1) return null;
  return { fn: x.v, args: items[last], end: last };
}

// The block body of the last argument of a call (`() => {…}`, `function () {…}`), or null.
function callbackBody(args) {
  const arg = splitComma(args.items).at(-1) ?? [];
  const arrow = arg.findIndex((y) => isP(y, '=>'));
  if (arrow !== -1) {
    const rest = arg.slice(arrow + 1);
    return rest.length === 1 && opens(rest[0], '{') ? rest[0] : null;
  }
  const last = arg.at(-1);
  return arg.some((y) => isId(y, 'function')) && opens(last, '{') ? last : null;
}

// The statement-level names a new statement binds: [{ name, tok }], or
// { sideEffect } for `import './x'`.
function statementNames(st) {
  let k = 0;
  while (isId(st[k], 'export') || isId(st[k], 'declare') || isId(st[k], 'default')) k++;
  const h = st[k];
  if (!isId(h)) return { names: [] };
  if (h.v === 'import') {
    if (st[k + 1]?.t === 'str') return { sideEffect: h };
    if (isId(st[k + 1], 'type') || isP(st[k + 1], '.') || opens(st[k + 1], '(')) return { names: [] };
    const names = [];
    for (let j = k + 1; j < st.length && !isId(st[j], 'from'); j++) {
      const x = st[j];
      if (opens(x, '{')) {
        for (const el of splitComma(x.items)) {
          const ids = el.filter((y) => isId(y) && y.v !== 'type');
          if (ids.length) names.push(ids.at(-1));
        }
      } else if (isId(x, 'as') && isId(st[j + 1])) {
        names.push(st[j + 1]);
        j++;
      } else if (isId(x) && !isP(st[j + 1], '*')) names.push(x);
    }
    return { names: names.map((tok) => ({ name: tok.v, tok })) };
  }
  if (isId(h, 'async') && isId(st[k + 1], 'function')) k++;
  const head = st[k];
  if (isId(head, 'function')) {
    const at = isP(st[k + 1], '*') ? k + 2 : k + 1;
    return { names: isId(st[at]) ? [{ name: st[at].v, tok: st[at] }] : [] };
  }
  if (isId(head, 'class') || isId(head, 'enum')) return { names: isId(st[k + 1]) ? [{ name: st[k + 1].v, tok: st[k + 1] }] : [] };
  if (isId(head) && DECLARE_WORDS.has(head.v)) {
    const names = [];
    for (const d of declaratorsOf(st.slice(k + 1))) {
      const toks = isGroup(d[0]) ? flatTokens([d[0]]) : [d[0]];
      for (const n of patternIds(d[0])) names.push({ name: n, tok: toks.find((t) => isId(t, n)) ?? toks[0] });
    }
    return { names };
  }
  return { names: [] };
}

// --------------------------------------------------------- expression shapes

// The index of the `>` that closes the `<` at items[j], or -1 (a comparison).
function angleEnd(items, j) {
  let depth = 0;
  for (let m = j; m < items.length; m++) {
    const x = items[m];
    if (isP(x, '<')) depth++;
    else if (isP(x, '>')) depth--;
    else if (isP(x, '>>')) depth -= 2;
    else if (isP(x, '>>>')) depth -= 3;
    else if (['=', ';', '&&', '||', '?', '??'].some((v) => isP(x, v))) return -1;
    if (depth <= 0) return depth === 0 ? m : -1;
  }
  return -1;
}

// The index of the first token after the type that starts at items[k] (after `as` / `satisfies`).
function typeEnd(items, k) {
  let angle = 0;
  for (; k < items.length; k++) {
    const x = items[k];
    if (isP(x, '<')) angle++;
    else if (isP(x, '>') && angle > 0) angle--;
    else if (isP(x, '>>') && angle > 1) angle -= 2;
    else if (angle > 0) continue;
    else if (!(isId(x) || isGroup(x) || ['str', 'num', 'tpl'].includes(x.t) || ['.', '|', '&', '=>'].some((v) => isP(x, v)))) return k;
  }
  return k;
}

// The arrow function at items[k]: { params, block | expr, end } or null.
function arrowAt(items, k) {
  let j = k;
  if (isId(items[j], 'async') && (opens(items[j + 1], '(') || (isId(items[j + 1]) && isP(items[j + 2], '=>')))) j++;
  if (isP(items[j], '<')) {
    const m = angleEnd(items, j);
    if (m !== -1 && opens(items[m + 1], '(')) j = m + 1;
  }
  const params = items[j];
  if (!(opens(params, '(') || (isId(params) && !KEYWORDS.has(params.v) && !isMember(items, j)))) return null;
  let a = j + 1;
  if (opens(params, '(') && isP(items[a], ':')) {
    while (a < items.length && !isP(items[a], '=>') && !isP(items[a], ',') && !isP(items[a], ';')) a++;
  }
  if (!isP(items[a], '=>')) return null;
  if (opens(items[a + 1], '{')) return { params, block: items[a + 1], end: a + 1 };
  let e = a + 1;
  while (e < items.length && !isP(items[e], ',') && !isP(items[e], ';')) e++;
  return { params, expr: items.slice(a + 1, e), end: e - 1 };
}

// The index of the body `{` of a function whose return type (if any) starts at items[j], or -1.
function bodyIndex(items, j) {
  if (opens(items[j], '{')) return j;
  if (!isP(items[j], ':')) return -1;
  for (let m = j + 1; m < items.length; m++) {
    if (isP(items[m], ';')) return -1;
    if (opens(items[m], '{') && !inType(items[m - 1])) return m;
  }
  return -1;
}

// The function declaration or expression at items[k]: { name, params, block, end } or null
// (a signature without body has block null).
function functionAt(items, k) {
  let j = k;
  if (isId(items[j], 'async') && isId(items[j + 1], 'function')) j++;
  if (!isId(items[j], 'function')) return null;
  j++;
  if (isP(items[j], '*')) j++;
  const name = isId(items[j]) ? items[j] : null;
  if (name) j++;
  if (isP(items[j], '<')) {
    const m = angleEnd(items, j);
    if (m === -1) return null;
    j = m + 1;
  }
  if (!opens(items[j], '(')) return null;
  const b = bodyIndex(items, j + 1);
  if (b === -1) return { name, params: items[j], block: null, end: items.length - 1 };
  return { name, params: items[j], block: items[b], end: b };
}

// The items, whole, as one function expression (`(x) => …`, `function () {…}`), or null.
function fnExprOf(items) {
  const arrow = arrowAt(items, 0);
  if (arrow && arrow.end === items.length - 1) return arrow;
  const fn = functionAt(items, 0);
  return fn && fn.block && fn.end === items.length - 1 ? fn : null;
}

// A primary expression starts at items[k]: a name, a literal, a bracket group, a template.
function primaryAt(items, k) {
  const x = items[k];
  if (!x) return false;
  if (isGroup(x)) return true;
  if (['str', 'num', 'tpl', 're'].includes(x.t)) return true;
  return isId(x) && !NOT_PRIMARY.has(x.v);
}

// The postfix chain from the primary at items[k]: { root, segs, end } — a seg is
// a member (`.b`), an index (`[i]`), a call (`(…)`) or a tagged template; a
// non-null `!` and the type arguments of a call (`fn<T>()`) are read through.
function chainAt(items, k) {
  const segs = [];
  let j = k + 1;
  for (;;) {
    const x = items[j];
    if ((isP(x, '.') || isP(x, '?.')) && isId(items[j + 1])) {
      segs.push({ kind: 'member', name: items[j + 1].v });
      j += 2;
    } else if (isP(x, '?.') && (opens(items[j + 1], '(') || opens(items[j + 1], '['))) j++;
    else if (opens(x, '(')) {
      segs.push({ kind: 'call', group: x, tok: firstTok(items[j - 1]) });
      j++;
    } else if (opens(x, '[') && !x.open.nl) {
      segs.push({ kind: 'index', group: x });
      j++;
    } else if (isTpl(x)) {
      segs.push({ kind: 'tagged', tpl: x, tok: firstTok(items[j - 1]) });
      j++;
    } else if (isP(x, '!') && !x.nl) j++;
    else if (isP(x, '<')) {
      const m = angleEnd(items, j);
      if (m === -1 || !(opens(items[m + 1], '(') || isTpl(items[m + 1]))) break;
      j = m + 1;
    } else break;
  }
  return { root: items[k], segs, end: j - 1 };
}

// A JSX element starts at items[k] (only in a .jsx/.tsx file).
function jsxAt(items, k) {
  if (!isP(items[k], '<') || !(isId(items[k + 1]) || isP(items[k + 1], '>'))) return false;
  const prev = items[k - 1];
  if (!prev) return true;
  if (isGroup(prev)) return false;
  if (prev.t === 'p') return true;
  return isId(prev) && EXPR_WORDS.has(prev.v);
}

// The index of the last token of the JSX element at items[k]; `onExpr` gets the
// items of each `{…}` in it (an attribute value, a spread, a child). The `=`
// of an attribute is no assignment.
function jsxEnd(items, k, onExpr) {
  let depth = 0;
  for (; k < items.length; k++) {
    const x = items[k];
    if (isGroup(x)) {
      if (opens(x, '{')) onExpr(x.items);
    } else if (isP(x, '<') && isP(items[k + 1], '/')) {
      while (k < items.length && !isP(items[k], '>')) k++;
      if (--depth === 0) return k;
    } else if (isP(x, '<')) depth++;
    else if (isP(x, '/>') && --depth === 0) return k;
  }
  return items.length - 1;
}

// The interpolations of a tagged template, each as items.
function tplArgs(tpl) {
  if (!isGroup(tpl)) return [];
  const out = [[]];
  for (const x of tpl.items) {
    if (x.t === 'tplMid') out.push([]);
    else out[out.length - 1].push(x);
  }
  return out.filter((e) => e.length);
}

// A static member of a class runs as the file loads: `static x = …`, `static {…}`.
function staticRuns(body, m) {
  if (!isId(body[m], 'static') || isMember(body, m)) return false;
  let n = m + 1;
  while (['readonly', 'declare', 'override', 'accessor'].some((w) => isId(body[n], w))) n++;
  if (opens(body[n], '{')) return true;
  while ((isId(body[n], 'async') || isId(body[n], 'get') || isId(body[n], 'set') || isP(body[n], '*')) && !opens(body[n + 1], '(')) n++;
  const after = body[n + 1];
  return !(opens(after, '(') || isP(after, '<'));
}

// ------------------------------------------------------------------ loadTime
// The allowlist of what a new statement may run while the file loads:
//   - an import of new names, `export … from`, a type, an interface, an enum;
//   - a function declaration (its body runs when called);
//   - a class declaration without static members or decorators;
//   - a const/let/var whose initializer runs nothing shared;
//   - a test (its title and table are read now, its body at test time), a new
//     describe (its body is load-time code again), a hook inside a new
//     describe, a `for (const x of …)` over such statements.
// An initializer, a title, a table, the `extends` of a class may
//   - assign (`=`, `+=`, `++`, `delete`, `Object.assign`) only to new names
//     that hold a new value — never to an existing binding, a global, nor a
//     new name that aliases one (`const r = repo`);
//   - call no method of an existing binding (or of an alias) when no call sits
//     between the root and the method — `specRows(…).map(…)` is a method of a
//     new value; `jest` / `vi` only as `fn(…)` and its `.mock…` chain;
//   - pass no existing binding (`x`, `x.y`, `x!`, `x as T`, `[x]`, `{ x }`) to a
//     function, except a pure built-in (`JSON.*`, `Math.*`, `Object.keys` …);
//   - invoke a function (an IIFE, a new helper, a callback of a load-time call)
//     whose body breaks none of these.
// Anything else is `the inserted block runs a statement while the file loads`.
function loadTime({ at, jsx }) {
  const problems = [];
  const say = (tok, msg) => problems.push(`${at(tok)}: the inserted block ${msg}`);
  const changes = (tok, origin) => problems.push(`${at(tok)}: the inserted block changes ${origin}, which it does not declare`);
  const invoked = new Set();
  const resolving = new Set();

  // A scope: the names new statements declare there → { origin, fn }; `origin`
  // is the existing binding the value aliases (null: a new value). `describe`:
  // true in the body of a new describe, false at the top and in an existing one.
  const scope = (parent, describe) => ({ names: new Map(), parent, describe });
  const lookup = (s, name) => {
    for (let c = s; c; c = c.parent) if (c.names.has(name)) return c.names.get(name);
    return null;
  };
  const inNewDescribe = (s) => {
    for (let c = s; c; c = c.parent) if (c.describe !== undefined) return c.describe;
    return false;
  };
  // The existing binding a name stands for: itself when no new statement declares it.
  const originOf = (s, name) => {
    if (KEYWORDS.has(name)) return null;
    const e = lookup(s, name);
    return e ? e.origin : name;
  };

  // The names the statements bind in their scope, before any of them runs (hoisting, forward use).
  function declare(stmts, s) {
    for (const st of stmts) {
      let k = 0;
      while (isId(st[k], 'export') || isId(st[k], 'default')) k++;
      if (isId(st[k], 'import') || isId(st[k], 'declare')) continue;
      if (isId(st[k], 'abstract')) k++;
      const fn = functionAt(st, k);
      if (fn) {
        if (fn.name) s.names.set(fn.name.v, { origin: null, fn: fn.block ? fn : null });
      } else if ((isId(st[k], 'class') || isId(st[k], 'enum')) && isId(st[k + 1])) s.names.set(st[k + 1].v, { origin: null, fn: null });
      else if (isId(st[k], 'const') && isId(st[k + 1], 'enum') && isId(st[k + 2])) s.names.set(st[k + 2].v, { origin: null, fn: null });
      else if (isId(st[k]) && DECLARE_WORDS.has(st[k].v)) {
        for (const d of declaratorsOf(st.slice(k + 1))) for (const n of patternIds(d[0])) s.names.set(n, { origin: null, fn: null });
      }
    }
  }

  // ------------------------------------------------------------ value origins

  // The existing binding the value of the items may be (or hold), or null.
  function valueOrigin(items, s) {
    for (let k = 0; k < items.length; k++) {
      const x = items[k];
      if (isId(x, 'as') || isId(x, 'satisfies')) {
        k = typeEnd(items, k + 1) - 1;
        continue;
      }
      // `!x`, `typeof x`, `new X(…)`: a new value.
      if (isId(x, 'typeof') || isId(x, 'void') || isId(x, 'delete') || isId(x, 'new') || isP(x, '!')) {
        if (primaryAt(items, k + 1)) k = chainAt(items, k + 1).end;
        continue;
      }
      const arrow = arrowAt(items, k);
      const fn = arrow ?? functionAt(items, k);
      if (fn) {
        k = fn.end;
        continue;
      }
      if (isId(x, 'class')) {
        k = classEnd(items, k);
        continue;
      }
      if (jsx && jsxAt(items, k)) {
        k = jsxEnd(items, k, () => {});
        continue;
      }
      if (!primaryAt(items, k)) continue;
      const c = chainAt(items, k);
      k = c.end;
      const o = chainOrigin(c, s);
      if (o) return o;
    }
    return null;
  }

  function chainOrigin(c, s) {
    const call = c.segs.findIndex((g) => g.kind === 'call' || g.kind === 'tagged');
    const { root } = c;
    if (call !== -1) {
      // What a new function returns may be an existing binding; what a helper or a method returns is its own.
      if (call !== 0) return null;
      if (isId(root)) {
        const e = lookup(s, root.v);
        return e?.fn ? fnOrigin(e.fn, s) : null;
      }
      const fn = opens(root, '(') ? fnExprOf(root.items) : null;
      return fn ? fnOrigin(fn, s) : null;
    }
    if (isId(root)) return originOf(s, root.v);
    if (opens(root, '{')) return objectOrigin(root.items, s);
    if (opens(root, '(') || opens(root, '[')) return valueOrigin(root.items, s);
    return null;
  }

  function objectOrigin(items, s) {
    for (const e of splitComma(items)) {
      let o = null;
      if (isP(e[0], '...')) o = valueOrigin(e.slice(1), s);
      else if (e.length === 1 && isId(e[0])) o = originOf(s, e[0].v);
      else if (keyed(e)) o = valueOrigin(e.slice(2), s);
      if (o) return o;
    }
    return null;
  }

  function fnOrigin(fn, s) {
    if (resolving.has(fn)) return null;
    resolving.add(fn);
    try {
      const inner = scope(s);
      for (const n of patternIds(fn.params)) inner.names.set(n, { origin: null, fn: null });
      if (!fn.block) return valueOrigin(fn.expr, inner);
      const stmts = statementsOf(fn.block.items);
      declare(stmts, inner);
      for (const st of stmts) {
        const o = isId(st[0], 'return') ? valueOrigin(st.slice(1), inner) : null;
        if (o) return o;
      }
      return null;
    } finally {
      resolving.delete(fn);
    }
  }

  // ------------------------------------------------------------- expressions

  const keyed = (e) => (isId(e[0]) || e[0]?.t === 'str' || e[0]?.t === 'num' || opens(e[0], '[')) && isP(e[1], ':');

  function object(items, s) {
    for (const e of splitComma(items)) {
      if (isP(e[0], '...')) walk(e.slice(1), s);
      else if (keyed(e)) {
        if (opens(e[0], '[')) walk(e[0].items, s);
        walk(e.slice(2), s);
      }
      // a shorthand only reads; a method or an accessor runs when called
    }
  }

  // An expression run as the file loads.
  function walk(items, s) {
    for (let k = 0; k < items.length; k++) {
      const x = items[k];
      if (isId(x, 'as') || isId(x, 'satisfies')) {
        k = typeEnd(items, k + 1) - 1;
        continue;
      }
      // A function expression runs when it is called: see `call` and `chain`.
      const fn = arrowAt(items, k) ?? functionAt(items, k);
      if (fn) {
        k = fn.end;
        continue;
      }
      if (isId(x, 'class')) {
        k = classDecl(items, k, s);
        continue;
      }
      if (jsx && jsxAt(items, k)) {
        k = jsxEnd(items, k, (inner) => walk(inner, s));
        continue;
      }
      if ((isP(x, '++') || isP(x, '--') || isId(x, 'delete')) && primaryAt(items, k + 1)) {
        assigns(chainAt(items, k + 1), s, x);
        continue;
      }
      if (isId(x, 'new') && primaryAt(items, k + 1)) {
        const c = chainAt(items, k + 1);
        chain(c, s, true);
        k = c.end;
        continue;
      }
      if (!primaryAt(items, k)) continue;
      const tc = testCallAt(items, k);
      if (tc) {
        testCall(items, k, tc, s);
        k = tc.end;
        continue;
      }
      const c = chainAt(items, k);
      chain(c, s, false);
      const nx = items[c.end + 1];
      if (nx && !isGroup(nx) && nx.t === 'p' && (ASSIGN_OPS.has(nx.v) || ((nx.v === '++' || nx.v === '--') && !nx.nl))) assigns(c, s, nx);
      k = c.end;
    }
  }

  // An assignment (or `++`, `delete`) to the chain c.
  function assigns(c, s, tok) {
    if (!c.segs.length && (opens(c.root, '[') || opens(c.root, '{'))) {
      const o = patternIds(c.root)
        .map((n) => originOf(s, n))
        .find(Boolean);
      if (o) changes(tok, o);
      return;
    }
    // A new name takes a new value: the binding changes, not what it held.
    if (isId(c.root) && !c.segs.length && lookup(s, c.root.v)) return;
    const o = chainOrigin(c, s);
    if (o) changes(tok, o);
  }

  // The calls of the chain c, from its root.
  function chain(c, s, ctor) {
    const { root, segs } = c;
    let recv;
    if (isId(root)) {
      const e = KEYWORDS.has(root.v) ? { origin: null } : lookup(s, root.v);
      if (!e) recv = { kind: 'existing', name: root.v };
      else if (e.origin) recv = { kind: 'alias', origin: e.origin };
      else recv = { kind: 'new', name: root.v, fn: e.fn };
    } else if (opens(root, '(') && fnExprOf(root.items) && segs[0]?.kind === 'call') recv = { kind: 'iife', fn: fnExprOf(root.items) };
    else {
      if (opens(root, '{')) object(root.items, s);
      else if (isGroup(root)) walk(root.items, s);
      const o = isGroup(root) ? chainOrigin({ root, segs: [] }, s) : null;
      recv = o ? { kind: 'alias', origin: o } : { kind: 'new', name: null, fn: null };
    }
    const path = [];
    let called = false;
    let mock = false;
    for (const seg of segs) {
      if (seg.kind === 'member') path.push(seg.name);
      else if (seg.kind === 'index') {
        walk(seg.group.items, s);
        path.push('[]');
      } else {
        const args = seg.kind === 'call' ? splitComma(seg.group.items) : tplArgs(seg.tpl);
        if (mock) values(args, s);
        // A method of what a call returned is a method of a new value (D-B).
        else if (called) call(args, s, seg.tok, path.at(-1) ?? 'function', true);
        else mock = firstCall(recv, path, args, s, seg.tok, ctor);
        called = true;
      }
    }
  }

  // The first call of a chain: whose function runs. True for a `jest.fn()` / `vi.fn()` chain.
  function firstCall(recv, path, args, s, tok, ctor) {
    if (recv.kind === 'iife') {
      call(args, s, tok, 'function', true);
      body(recv.fn, s, null);
      return false;
    }
    if (recv.kind === 'alias') {
      say(tok, `calls a method of ${recv.origin} while the file loads`);
      return false;
    }
    if (recv.kind === 'new') {
      call(args, s, tok, path.at(-1) ?? recv.name ?? 'function', true);
      if (!path.length && recv.fn) body(recv.fn, s, null);
      return false;
    }
    const { name } = recv;
    if (ctor || !path.length) {
      const pure = !path.length && (ctor ? PURE_CTORS : PURE_CALLS).has(name);
      call(args, s, tok, path.at(-1) ?? name, !pure);
      return false;
    }
    if (name === 'jest' || name === 'vi') {
      if (path.length === 1 && path[0] === 'fn') {
        values(args, s);
        return true;
      }
      say(tok, `calls a method of ${name} while the file loads`);
      return false;
    }
    if (path.length === 1 && MUTATORS[name]?.has(path[0])) {
      const o = valueOrigin(args[0] ?? [], s);
      if (o) changes(tok, o);
      else call(args, s, tok, path[0], false);
      return false;
    }
    const pure = PURE_METHODS.get(name);
    if (path.length === 1 && pure !== undefined && (pure === null || pure.has(path[0]))) {
      call(args, s, tok, path[0], false);
      return false;
    }
    say(tok, `calls a method of ${name} while the file loads`);
    return false;
  }

  // The arguments of a call run now; a function argument may run now too.
  function call(args, s, tok, fname, passes) {
    let origin = null;
    for (const arg of args) {
      const a = isP(arg[0], '...') ? arg.slice(1) : arg;
      if (fnExprOf(a)) continue;
      walk(a, s);
      const o = valueOrigin(a, s);
      if (o && passes) {
        say(tok, `passes ${o} to ${fname} while the file loads`);
        return;
      }
      origin ??= o;
    }
    for (const arg of args) {
      const fn = fnExprOf(isP(arg[0], '...') ? arg.slice(1) : arg);
      if (fn) body(fn, s, origin);
    }
  }

  // The value arguments of a call whose function arguments run at test time (a test, a hook, a mock).
  function values(args, s) {
    for (const arg of args) {
      const a = isP(arg[0], '...') ? arg.slice(1) : arg;
      if (!fnExprOf(a)) walk(a, s);
    }
  }

  // The body of a function called as the file loads; `origin`: what its parameters hold.
  function body(fn, s, origin) {
    if (invoked.has(fn)) return;
    invoked.add(fn);
    const inner = scope(s);
    for (const n of patternIds(fn.params)) inner.names.set(n, { origin, fn: null });
    if (!fn.block) {
      walk(fn.expr, inner);
      return;
    }
    const stmts = statementsOf(fn.block.items);
    declare(stmts, inner);
    for (const st of stmts) statement(st, inner, true);
  }

  // ------------------------------------------------------------- statements

  const testCallAt = (items, k) => {
    const tc = testChain(items, k);
    return tc && (TEST_FNS.has(tc.fn) || DESCRIBE_FNS.has(tc.fn) || HOOK_FNS.has(tc.fn)) ? tc : null;
  };

  // A test, a hook or a describe: its table and title run now, a test or hook body at test time.
  function testCall(items, k, tc, s) {
    const tables = [];
    for (let j = k + 1; j < tc.end; j++) {
      const x = items[j];
      if (opens(x, '(')) {
        const args = splitComma(x.items);
        values(args, s);
        tables.push(...args);
      } else if (isTpl(x) && isGroup(x)) walk(x.items, s);
    }
    const args = splitComma(tc.args.items);
    if (HOOK_FNS.has(tc.fn) && !inNewDescribe(s)) {
      say(firstTok(items[k]), 'registers a hook outside a new describe');
      return;
    }
    if (!DESCRIBE_FNS.has(tc.fn)) {
      values(args, s);
      return;
    }
    const [title = [], ...rest] = args;
    walk(title, s);
    const origin = tables.map((t) => valueOrigin(t, s)).find(Boolean) ?? null;
    for (const arg of rest) {
      const fn = fnExprOf(arg);
      if (!fn) {
        call([arg], s, firstTok(items[k]), tc.fn, true);
        continue;
      }
      const inner = scope(s, true);
      for (const n of patternIds(fn.params)) inner.names.set(n, { origin, fn: null });
      if (!fn.block) walk(fn.expr, inner);
      else {
        const stmts = statementsOf(fn.block.items);
        declare(stmts, inner);
        for (const st of stmts) statement(st, inner, false);
      }
    }
  }

  // The class at items[k]: its `extends` runs now, its static members too. The index of its body.
  function classEnd(items, k) {
    for (let j = k + 1; j < items.length; j++) if (opens(items[j], '{') && !inType(items[j - 1])) return j;
    return items.length - 1;
  }

  function classDecl(items, k, s) {
    const end = classEnd(items, k);
    if (!opens(items[end], '{')) {
      say(firstTok(items[k]), 'runs a statement while the file loads');
      return end;
    }
    const ext = items.findIndex((x, j) => j > k && j < end && isId(x, 'extends'));
    const impl = items.findIndex((x, j) => j > k && j < end && isId(x, 'implements'));
    if (ext !== -1) walk(items.slice(ext + 1, impl > ext ? impl : end), s);
    const inside = items[end].items;
    const decorated = flatTokens(items.slice(k, end + 1)).some((t) => isP(t, '@'));
    if (decorated || inside.some((_, m) => staticRuns(inside, m))) say(firstTok(items[k]), 'runs a statement while the file loads');
    return end;
  }

  function declaration(tokens, s) {
    for (const d of declaratorsOf(tokens)) {
      const names = patternIds(d[0]);
      const eq = d.findIndex((y) => isP(y, '='));
      const init = eq === -1 ? [] : d.slice(eq + 1);
      walk(init, s);
      const origin = valueOrigin(init, s);
      const fn = names.length === 1 && isId(d[0]) ? fnExprOf(init) : null;
      for (const n of names) s.names.set(n, { origin, fn });
    }
  }

  // `for (const x of …) …`: false when the head is no such loop.
  function forOf(st, k, s, inBody) {
    const head = st[k + 1].items;
    if (!(isId(head[0]) && DECLARE_WORDS.has(head[0].v)) || !(isId(head[2], 'of') || isId(head[2], 'in'))) return false;
    const iter = head.slice(3);
    walk(iter, s);
    const inner = scope(s);
    const origin = valueOrigin(iter, s);
    for (const n of patternIds(head[1])) inner.names.set(n, { origin, fn: null });
    const loop = st.slice(k + 2);
    if (opens(loop[0], '{')) {
      const stmts = statementsOf(loop[0].items);
      declare(stmts, inner);
      for (const b of stmts) statement(b, inner, inBody);
      tail(st, k + 2, s, inBody);
    } else if (loop.length) statement(loop, inner, inBody);
    return true;
  }

  // What follows a declaration on the same statement (`function f() {} jest.spyOn(…)`) is a statement of its own.
  function tail(st, end, s, inBody) {
    const rest = st.slice(end + 1);
    if (rest.length) statement(rest, s, inBody);
  }

  // A statement run as the file loads; `inBody`: in the body of a function called now.
  function statement(st, s, inBody) {
    let k = 0;
    while (isId(st[k], 'export') || isId(st[k], 'default')) k++;
    const h = st[k];
    if (!h) return;
    if (isId(h, 'declare') || isId(h, 'interface') || (isId(h, 'type') && isId(st[k + 1]))) return;
    if (isId(h, 'enum') || (isId(h, 'const') && isId(st[k + 1], 'enum'))) return;
    if (isId(h, 'import') && !opens(st[k + 1], '(') && !isP(st[k + 1], '.')) return;
    if (k > 0 && (opens(h, '{') || isP(h, '*'))) return;
    if (isId(h, 'abstract') && isId(st[k + 1], 'class')) k++;
    const fn = functionAt(st, k);
    if (fn) return tail(st, fn.end, s, inBody);
    if (isId(st[k], 'class')) return tail(st, classDecl(st, k, s), s, inBody);
    if (isId(st[k]) && DECLARE_WORDS.has(st[k].v)) return declaration(st.slice(k + 1), s);
    if (inBody && isId(h, 'return')) return walk(st.slice(k + 1), s);
    const tc = testCallAt(st, k);
    if (tc) {
      testCall(st, k, tc, s);
      return tail(st, tc.end, s, inBody);
    }
    if (isId(h, 'for') && opens(st[k + 1], '(') && forOf(st, k, s, inBody)) return;
    const control = (isId(h) && CONTROL_WORDS.has(h.v)) || opens(h, '{');
    const before = problems.length;
    if (!control) walk(st.slice(k), s);
    // `export default <value>` declares; in a called function an expression runs only what it calls.
    const declares = inBody || isId(st[k - 1], 'default');
    if (problems.length === before && (control || !declares)) say(firstTok(h), 'runs a statement while the file loads');
  }

  return { problems, scope, declare, statement };
}

function insertedEffects(nxt, matched, rel) {
  const text = nxt.join('\n');
  const root = tokenTree(text, rel);
  if (!root) return [`not analysable: ${rel}`];
  const starts = [0];
  for (let i = 0; i < nxt.length - 1; i++) starts.push(starts[i] + nxt[i].length + 1);
  const lineOf = (s) => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= s) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };
  const inserted = (t) => !matched.has(lineOf(t.s));
  const at = (t) => `context changed: line ${lineOf(t.s) + 1}`;
  const old = (t) => !inserted(t);
  const existing = freeIds(root.items, old);

  const label = (st) => {
    const chain = testChain(st, 0);
    if (chain && TEST_FNS.has(chain.fn)) return 'test';
    if (chain && HOOK_FNS.has(chain.fn)) return 'hook';
    if (chain && DESCRIBE_FNS.has(chain.fn)) return 'describe';
    let k = 0;
    while (isId(st[k], 'export') || isId(st[k], 'declare') || isId(st[k], 'default') || isId(st[k], 'async')) k++;
    if (isId(st[k], 'function')) return 'function';
    if (isId(st[k], 'class')) return 'class';
    if (isId(st[k]) && DECLARE_WORDS.has(st[k].v)) return 'declaration';
    return 'statement';
  };

  // The new statements, each with the names the existing code of its scope
  // reads and its container (the file, or the body of an existing describe).
  const fresh = [];
  const problems = [];
  const visit = (items, scopeNames, container) => {
    for (const st of statementsOf(items)) {
      const toks = flatTokens(st);
      const ins = toks.filter(inserted);
      if (!ins.length) continue;
      if (ins.length === toks.length) {
        fresh.push({ st, scopeNames, container });
        continue;
      }
      const chain = testChain(st, 0);
      const body = chain && DESCRIBE_FNS.has(chain.fn) && chain.end === st.length - 1 ? callbackBody(chain.args) : null;
      const inBody = (t) => body && t.s > body.open.s && t.s < body.close.s;
      if (body && old(body.open) && old(body.close) && ins.every(inBody)) visit(body.items, freeIds(body.items, old), body);
      else problems.push(`${at(ins[0])}: insertion inside an existing ${label(st)}`);
    }
  };
  visit(root.items, existing, root);
  if (problems.length) return problems;

  for (const { st, scopeNames } of fresh) {
    const { names = [], sideEffect } = statementNames(st);
    if (sideEffect) problems.push(`${at(sideEffect)}: import with a side effect`);
    for (const { name, tok } of names) {
      if (TEST_GLOBALS.has(name) || scopeNames.has(name)) problems.push(`${at(tok)}: ${name} shadows an existing binding`);
    }
  }
  if (problems.length) return problems;

  // What the new statements run as the file loads, each in the scope of its
  // container (an existing describe sees the new names of the file too).
  const check = loadTime({ at, jsx: /\.[cm]?[jt]sx$/.test(String(rel)) });
  const top = check.scope(null, false);
  const scopes = new Map([[root, top]]);
  for (const { container } of fresh) if (!scopes.has(container)) scopes.set(container, check.scope(top, false));
  for (const [container, s] of scopes) check.declare(fresh.filter((f) => f.container === container).map((f) => f.st), s);
  for (const { st, container } of fresh) check.statement(st, scopes.get(container), false);
  problems.push(...check.problems);
  // One problem per line: the first one found there.
  const seen = new Set();
  return problems.filter((p) => {
    const line = p.slice(0, p.indexOf(':', 'context changed: '.length));
    if (seen.has(line)) return false;
    seen.add(line);
    return true;
  });
}

export function appendOnlyProblems(reference, next, rel) {
  if (reference === null || reference === undefined) return ['unreadable reference'];
  const ref = String(reference).split('\n').map((l) => l.replace(/\r$/, ''));
  const nxt = String(next ?? '').split('\n').map((l) => l.replace(/\r$/, ''));
  const removed = [];
  const matched = new Set();
  let at = 0;
  ref.forEach((line, i) => {
    const found = nxt.indexOf(line, at);
    if (found === -1) removed.push(`line removed: ${i + 1}`);
    else {
      at = found + 1;
      matched.add(found);
    }
  });
  if (removed.length) return removed;
  // Outside script files the lines cannot be read as declarations or tests:
  // any insertion is a change.
  if (!SCRIPT.test(String(rel ?? "")) && matched.size !== nxt.length) return [`not analysable: ${rel}`];
  const refText = ref.join('\n');
  const nxtText = nxt.join('\n');
  const refTree = tokenTree(refText, rel);
  const nxtTree = tokenTree(nxtText, rel);
  if (!refTree || !nxtTree) return [`not analysable: ${rel}`];
  const was = declarations(refText, refTree);
  const now = declarations(nxtText, nxtTree);
  const changed = [...was].filter(([name, text]) => now.get(name) !== text).map(([name]) => `declaration changed: ${name}`);
  if (changed.length) return changed;
  const problems = comparePilot({ [rel]: ref.join('\n') }, { [rel]: nxt.join('\n') });
  // A file that does not parse has no tests: its `lost` lines are noise.
  const unparsable = problems.filter((p) => p.startsWith('not analysable'));
  if (unparsable.length) return unparsable;
  // The `only:` key names the test, not the modifier that flagged it.
  const named = problems.map((p) => p.replace(/^only: (\w+)\.only:/, 'only: $1:'));
  if (named.length) return named;
  const inserted = insertedProblems(nxt, matched, lineDeltas(nxtText, nxtTree));
  if (inserted.length || !SCRIPT.test(String(rel ?? '')) || matched.size === nxt.length) return inserted;
  return insertedEffects(nxt, matched, rel);
}

// -------------------------------------------------------------- baseTestFiles

// Test files (any package, hook tests included) in the tree of `base` (a git
// ref), as a Set of repo-relative paths. A submodule is a gitlink in that tree:
// `ls-tree -r` does not enter it, so its files are never "existing". No base,
// or a base git cannot read: the empty set.
const ANY_TEST_SUFFIX = /\.(?:spec\.tsx?|test\.[cm]?[jt]sx?|db-spec\.ts)$/;
export function baseTestFiles({ root, base }) {
  if (!base) return new Set();
  try {
    // -z: a path git would quote (non-ASCII, a quote) comes back as it is.
    const out = execFileSync('/usr/bin/git', ['-C', root, 'ls-tree', '-r', '-z', '--name-only', base], {
      encoding: 'utf8',
      maxBuffer: 256 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return new Set(out.split('\0').filter((f) => ANY_TEST_SUFFIX.test(f)));
  } catch {
    return new Set();
  }
}

// ---------------------------------------------------------- submoduleBaseTests

// Go test files of the Go fork (packages.mjs › goFork) in its tree at the gitlink the base
// holds, as `<fork dir>/<path>`. Every git call disarms fsmonitor and hooks
// (forkGit, R-4) and may not look above the checkout (a copy without git
// would read the parent). Blobs only (a symlink or a nested gitlink is not a
// test), never under a nested module of the fork nor a `testdata/` segment.
// No gitlink, no commit, no git, any failure: the empty set.
const GO_TEST = /[^/]_test\.go$/;
const GO_BLOB = new Set(['100644', '100755']);
export function submoduleBaseTests({ root, base }) {
  try {
    const fork = goFork(root);
    if (!base || !fork) return new Set();
    const SUBMODULE = fork.dir;
    const parent = forkGit(root);
    const link = parent(['ls-tree', '-z', base, '--', SUBMODULE]);
    const sha = link.status === 0 ? /^160000 commit ([0-9a-f]{40})\t/.exec(link.stdout.split('\0')[0])?.[1] : null;
    if (!sha) return new Set();
    const sub = forkGit(join(root, SUBMODULE), { env: { GIT_CEILING_DIRECTORIES: root } });
    const tree = sub(['ls-tree', '-r', '-z', sha]);
    if (tree.status !== 0) return new Set();
    const out = new Set();
    for (const entry of tree.stdout.split('\0')) {
      const tab = entry.indexOf('\t');
      if (tab === -1) continue;
      const [mode, type] = entry.slice(0, tab).split(' ');
      const path = entry.slice(tab + 1);
      if (type !== 'blob' || !GO_BLOB.has(mode) || !GO_TEST.test(path)) continue;
      if (fork.nested.some((d) => path.startsWith(`${d}/`)) || path.split('/').includes('testdata')) continue;
      out.add(`${SUBMODULE}/${path}`);
    }
    return out;
  } catch {
    return new Set();
  }
}

// ------------------------------------------------------------ existingTestFiles

// The tests that exist at the base: the parent's and the fork's.
export function existingTestFiles({ root, base }) {
  return new Set([...baseTestFiles({ root, base }), ...submoduleBaseTests({ root, base })]);
}
