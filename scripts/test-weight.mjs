#!/usr/bin/env node
// test-weight — the weight of the test suites and the proof that a refactor of
// test files changed nothing they pin (fix test-weight-reduce).
//
//   node .claude/hooks/test-weight.mjs check   [--root <dir>] [--base <ref>]
//   node .claude/hooks/test-weight.mjs measure [--root <dir>] [--base <ref>]
//
// Both read the registry `<root>/.claude/test-harness.json` — a list of
// `{ "files": "<glob>", "harness": "<path>", "forbid": ["<regex>"], "strict": <bool>,
// "module": <bool>, "helpers": <bool> }` (`helpers`: a test's reachable helper
// declarations must read as before, in its file or through its imports)
// (`*` matches inside one path segment). `root` defaults to the repository of
// the cwd, `base` to `development`; the base side is read at the merge-base of
// `<base>` and HEAD (what the branch started from), so commits that landed on
// `<base>` after the fork never read as a change of this branch.
//
// check    per entry, comparePilot between the files matching `files` at the
//          base (`git show`) and in the working tree (disk, untracked files
//          included), then harnessHits over the tree. Prints one problem per
//          line — `<kind>: <target>`, a test only by its key cut at 120
//          characters, never its body — and exits 1; exits 0 with nothing.
// measure  per entry, `{ base: {files, lines, preamble, tests, mutantFiles}, tree: {…} }`
//          as JSON on stdout.
// Exit 2: wrong usage (unknown option, `--base`/`--root` without a value or
// repeated), a `<ref>` that does not exist, or a root that is not a git repo.
//
// The parser is a small tokenizer for JS/TS/TSX (strings, templates with
// nested `${}`, regex literals, comments, JSX) plus bracket grouping — no
// dependency, the hooks run without node_modules. A test is identified by its
// key (modifier + normalized title) and compared by body, by the hooks that
// apply to it, by the literal fixtures it reaches and by the mock surface of
// the file where it runs.

import { cli as gcli, cliShort as gcliShort } from "./plugin-root.mjs";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { unlockedFiles } from "./state.mjs";
import { L, reEsc } from "./locale.mjs";

// ------------------------------------------------------------------ tokenizer

class Unparsable extends Error {}

const ID_START = /[\p{L}\p{Nl}$_\\]/u;
const ID_PART = /[\p{L}\p{Nl}\p{Mn}\p{Mc}\p{Nd}\p{Pc}$_\u200c\u200d]/u;
const NUMBER = /0[xXbBoO][\da-fA-F_]+n?|(?:\d[\d_]*(?:\.[\d_]*)?|\.\d[\d_]*)(?:[eE][+-]?\d[\d_]*)?n?/y;
const PUNCTS = [
  ">>>=", "...", "===", "!==", "**=", "<<=", ">>=", ">>>", "&&=", "||=", "??=",
  "=>", "==", "!=", "<=", ">=", "&&", "||", "??", "?.", "++", "--", "+=", "-=", "*=", "/=", "%=",
  "&=", "|=", "^=", "<<", ">>", "**",
];
// Keywords after which an expression (so a regex or a JSX element) may start.
const EXPR_KEYWORDS = new Set([
  "return", "typeof", "instanceof", "in", "of", "new", "delete", "void", "throw", "case", "do", "else", "await", "yield", "extends",
]);
const SPACE = /[ \t\r\f\v\u00a0\ufeff\u2028\u2029]/;

function exprCanStart(prev) {
  if (!prev) return true;
  if (prev.t === "p") return prev.v !== ")" && prev.v !== "]" && prev.v !== "}";
  if (prev.t === "id") return EXPR_KEYWORDS.has(prev.v);
  return prev.t === "tplHead" || prev.t === "tplMid";
}

// A string value written back in one canonical form: single quotes, so that
// `"a"` and `'a'` (and `'it\'s'` and `"it's"`) read the same.
function quote(value) {
  return `'${value
    .replace(/\\/g, "\\\\")
    .replace(/'/g, "\\'")
    .replace(/\n/g, "\\n")
    .replace(/\r/g, "\\r")
    .replace(/\t/g, "\\t")}'`;
}

const ESCAPES = { n: "\n", t: "\t", r: "\r", b: "\b", f: "\f", v: "\v", 0: "\0" };

// Tokens of `src`: { t, v, s, nl } — t: id | num | str | tpl | tplHead | tplMid |
// tplTail | re | jsx | p; v: the token as compared (a string by its value,
// in canonical quotes; a template or regex raw); s: offset; nl: a line break
// before it. `comments` holds the [start, end) of every comment.
function scan(src, { jsx = true } = {}) {
  const toks = [];
  const comments = [];
  const n = src.length;
  let i = 0;
  let nl = false;
  if (src.startsWith("#!")) while (i < n && src[i] !== "\n") i++;

  const push = (t, v, s) => {
    toks.push({ t, v, s, nl });
    nl = false;
  };
  const last = () => toks[toks.length - 1];

  function trivia() {
    while (i < n) {
      const c = src[i];
      if (c === "\n") {
        nl = true;
        i++;
      } else if (SPACE.test(c)) i++;
      else if (c === "/" && src[i + 1] === "/") {
        const s = i;
        while (i < n && src[i] !== "\n") i++;
        comments.push([s, i]);
      } else if (c === "/" && src[i + 1] === "*") {
        const s = i;
        const end = src.indexOf("*/", i + 2);
        if (end === -1) throw new Unparsable("open comment");
        if (src.slice(s, end).includes("\n")) nl = true;
        i = end + 2;
        comments.push([s, i]);
      } else return;
    }
  }

  function string(q) {
    const s = i;
    i++;
    let val = "";
    for (;;) {
      if (i >= n) throw new Unparsable("open string");
      const c = src[i];
      if (c === q) {
        i++;
        return push("str", quote(val), s);
      }
      if (c === "\n") throw new Unparsable("open string");
      if (c !== "\\") {
        val += c;
        i++;
        continue;
      }
      const d = src[i + 1];
      i += 2;
      if (d === undefined) throw new Unparsable("open string");
      if (d === "\r") {
        if (src[i] === "\n") i++;
      } else if (d === "\n" || d === "\u2028" || d === "\u2029") {
        /* line continuation */
      } else if (d in ESCAPES && !(d === "0" && /\d/.test(src[i] ?? ""))) val += ESCAPES[d];
      else if (d === "x" && /^[\da-fA-F]{2}/.test(src.slice(i, i + 2))) {
        val += String.fromCharCode(parseInt(src.slice(i, i + 2), 16));
        i += 2;
      } else if (d === "u" && src[i] === "{") {
        const end = src.indexOf("}", i);
        if (end === -1) throw new Unparsable("open escape");
        val += String.fromCodePoint(parseInt(src.slice(i + 1, end), 16));
        i = end + 1;
      } else if (d === "u" && /^[\da-fA-F]{4}/.test(src.slice(i, i + 4))) {
        val += String.fromCharCode(parseInt(src.slice(i, i + 4), 16));
        i += 4;
      } else val += d;
    }
  }

  function template() {
    let start = i;
    let head = true;
    i++;
    for (;;) {
      if (i >= n) throw new Unparsable("open template");
      const c = src[i];
      if (c === "\\") {
        i += 2;
        continue;
      }
      if (c === "`") {
        i++;
        return push(head ? "tpl" : "tplTail", src.slice(start, i), start);
      }
      if (c === "$" && src[i + 1] === "{") {
        i += 2;
        push(head ? "tplHead" : "tplMid", src.slice(start, i), start);
        code(true);
        start = i; // at the `}` that closes the substitution
        i++;
        head = false;
        continue;
      }
      i++;
    }
  }

  // A regex literal, or null when the line ends first (it was a division).
  function regex() {
    const s = i;
    let k = i + 1;
    let cls = false;
    for (;;) {
      if (k >= n || src[k] === "\n") return null;
      const c = src[k];
      if (c === "\\") k += 2;
      else {
        if (c === "[") cls = true;
        else if (c === "]") cls = false;
        else if (c === "/" && !cls) break;
        k++;
      }
    }
    k++;
    while (k < n && /[a-z]/i.test(src[k])) k++;
    i = k;
    push("re", src.slice(s, k), s);
    return true;
  }

  function ident() {
    const s = i;
    i++;
    while (i < n && ID_PART.test(src[i])) i++;
    push("id", src.slice(s, i), s);
  }

  function punct() {
    const s = i;
    for (const p of PUNCTS) {
      if (src.startsWith(p, i)) {
        i += p.length;
        return push("p", p, s);
      }
    }
    i++;
    push("p", src[s], s);
  }

  function jsxName() {
    const s = i;
    while (i < n && /[\p{L}\p{N}_$.:-]/u.test(src[i])) i++;
    if (i === s) throw new Unparsable("jsx");
    push("id", src.slice(s, i), s);
  }

  function jsxExpr() {
    push("p", "{", i);
    i++;
    code(true);
    push("p", "}", i);
    i++;
  }

  function jsxElement() {
    push("p", "<", i);
    i++;
    trivia();
    if (src[i] === ">") {
      push("p", ">", i);
      i++;
      return jsxChildren();
    }
    jsxName();
    for (;;) {
      trivia();
      if (i >= n) throw new Unparsable("jsx");
      if (src.startsWith("/>", i)) {
        push("p", "/>", i);
        i += 2;
        return;
      }
      if (src[i] === ">") {
        push("p", ">", i);
        i++;
        return jsxChildren();
      }
      if (src[i] === "{") {
        jsxExpr();
        continue;
      }
      jsxName();
      trivia();
      if (src[i] !== "=") continue;
      push("p", "=", i);
      i++;
      trivia();
      const c = src[i];
      if (c === '"' || c === "'") {
        const end = src.indexOf(c, i + 1);
        if (end === -1) throw new Unparsable("jsx");
        push("str", quote(src.slice(i + 1, end)), i);
        i = end + 1;
      } else if (c === "{") jsxExpr();
      else if (c === "<") jsxElement();
      else throw new Unparsable("jsx");
    }
  }

  function jsxChildren() {
    for (;;) {
      if (i >= n) throw new Unparsable("jsx");
      const c = src[i];
      if (c === "{") {
        jsxExpr();
        continue;
      }
      if (c === "<") {
        let k = i + 1;
        while (k < n && /\s/.test(src[k])) k++;
        if (src[k] !== "/") {
          jsxElement();
          continue;
        }
        push("p", "<", i);
        i = k;
        push("p", "/", i);
        i++;
        trivia();
        if (src[i] !== ">") jsxName();
        trivia();
        if (src[i] !== ">") throw new Unparsable("jsx");
        push("p", ">", i);
        i++;
        return;
      }
      const s = i;
      while (i < n && src[i] !== "<" && src[i] !== "{") i++;
      const text = src.slice(s, i).replace(/\s+/g, " ").trim();
      if (text) push("jsx", text, s);
    }
  }

  // Code up to the end, or (inside `${}` / a JSX `{}`) up to the `}` that
  // closes it, left unread.
  function code(inner) {
    let depth = 0;
    for (;;) {
      trivia();
      if (i >= n) {
        if (inner) throw new Unparsable("open brace");
        return;
      }
      const c = src[i];
      const s = i;
      if (c === "}" && inner && depth === 0) return;
      if (c === "'" || c === '"') string(c);
      else if (c === "`") template();
      else if (ID_START.test(c)) ident();
      else if (/\d/.test(c) || (c === "." && /\d/.test(src[i + 1] ?? ""))) {
        NUMBER.lastIndex = i;
        const m = NUMBER.exec(src);
        i += m ? m[0].length : 1;
        push("num", src.slice(s, i), s);
      } else if (c === "/" && exprCanStart(last()) && regex()) {
        /* regex pushed */
      } else if (c === "<" && jsx && exprCanStart(last()) && /[\p{L}_$>]/u.test(src[i + 1] ?? "")) {
        // A `<` that opens an expression is JSX; when it does not parse as
        // JSX (a generic arrow `<T,>()`), it is a plain `<`.
        const saved = { i, len: toks.length, cl: comments.length, nl };
        try {
          jsxElement();
        } catch (e) {
          if (!(e instanceof Unparsable)) throw e;
          i = saved.i;
          toks.length = saved.len;
          comments.length = saved.cl;
          nl = saved.nl;
          punct();
        }
      } else {
        if (c === "{") depth++;
        else if (c === "}") depth--;
        punct();
      }
    }
  }

  code(false);
  return { toks, comments };
}

// ------------------------------------------------------------ normalization

const WORD = /[\p{L}\p{N}_$\\]/u;

function needsSpace(a, b) {
  const x = a[a.length - 1];
  const y = b[0];
  if (WORD.test(x) && WORD.test(y)) return true;
  return (x === "+" && y === "+") || (x === "-" && y === "-") || (x === "/" && (y === "/" || y === "*"));
}

const CLOSERS = new Set([")", "]", "}"]);

// The comparable text of a token list: no `;`, no comma right before a closer,
// a space only where two tokens would otherwise read as one.
function joinTokens(toks) {
  let out = "";
  for (let k = 0; k < toks.length; k++) {
    const t = toks[k];
    if (t.t === "p" && t.v === ";") continue;
    if (t.t === "p" && t.v === ",") {
      let m = k + 1;
      while (m < toks.length && toks[m].t === "p" && toks[m].v === ";") m++;
      const nx = toks[m];
      if (nx && ((nx.t === "p" && CLOSERS.has(nx.v)) || nx.t === "tplMid" || nx.t === "tplTail")) continue;
    }
    if (out && needsSpace(out, t.v)) out += " ";
    out += t.v;
  }
  return out;
}

export function normalizeBody(text, { jsx = true } = {}) {
  return joinTokens(scan(String(text), { jsx }).toks);
}

// ------------------------------------------------------------------ grouping

const OPEN = { "(": ")", "[": "]", "{": "}" };
const isGroup = (x) => x && x.items !== undefined;
const isP = (x, v) => x && x.t === "p" && x.v === v;
const isId = (x, v) => x && x.t === "id" && (v === undefined || x.v === v);

// Brackets and templates nested into groups { open, items, close }.
function group(toks) {
  const root = { open: null, items: [], close: null };
  const stack = [root];
  for (const tk of toks) {
    const top = stack[stack.length - 1];
    if ((tk.t === "p" && OPEN[tk.v]) || tk.t === "tplHead") {
      const g = { open: tk, items: [], close: null };
      top.items.push(g);
      stack.push(g);
    } else if (tk.t === "p" && CLOSERS.has(tk.v)) {
      if (stack.length === 1 || top.open.t !== "p" || OPEN[top.open.v] !== tk.v) throw new Unparsable(tk.v);
      top.close = tk;
      stack.pop();
    } else if (tk.t === "tplTail") {
      if (stack.length === 1 || top.open.t !== "tplHead") throw new Unparsable("template");
      top.close = tk;
      stack.pop();
    } else top.items.push(tk);
  }
  if (stack.length !== 1) throw new Unparsable("open");
  return root;
}

function flat(items, out = []) {
  for (const x of items) {
    if (isGroup(x)) {
      if (x.open) out.push(x.open);
      flat(x.items, out);
      if (x.close) out.push(x.close);
    } else out.push(x);
  }
  return out;
}

const norm = (items) => joinTokens(flat(items));
const first = (x) => (isGroup(x) ? x.open : x);

// The items of a group split at its top-level commas (a trailing comma adds nothing).
function splitArgs(items) {
  const out = [[]];
  for (const x of items) {
    if (isP(x, ",")) out.push([]);
    else out[out.length - 1].push(x);
  }
  if (!out[out.length - 1].length) out.pop();
  return out;
}

// Identifiers read by these items: every `id` token not after `.` / `?.`.
function refsOf(items) {
  const toks = flat(items);
  const out = new Set();
  toks.forEach((t, k) => {
    if (t.t === "id" && !isP(toks[k - 1], ".") && !isP(toks[k - 1], "?.")) out.add(t.v);
  });
  return out;
}

// --------------------------------------------------------------- test calls

const TEST_FNS = new Set(["it", "test"]);
const TEST_MODS = new Set([
  "each", "skip", "only", "todo", "concurrent", "sequential", "fails", "skipIf", "runIf", "for", "failing", "shuffle",
]);
const HOOKS = new Set(["beforeAll", "beforeEach", "afterEach", "afterAll"]);
const isMember = (items, k) => isP(items[k - 1], ".") || isP(items[k - 1], "?.");
// The global aliases, read as the call they stand for: Jest's `xit('a')` is
// `it.skip('a')`, `fdescribe('x')` is `describe.only('x')`; Vitest's `suite`
// is `describe` (no member of its own: `suite.skip(…)` is `describe.skip(…)`).
const ALIASES = new Map([
  ["xit", ["it", "skip"]],
  ["xtest", ["test", "skip"]],
  ["fit", ["it", "only"]],
  ["xdescribe", ["describe", "skip"]],
  ["fdescribe", ["describe", "only"]],
  ["suite", ["describe"]],
]);
const fnOf = (name) => ALIASES.get(name)?.[0] ?? name;
// The describe modifiers that change which runs its tests get: a skip, a
// focus, a condition or a table (`describe.each(rows)`, `describe.for(rows)`).
// They go into the key of every test inside, their arguments included.
const DESCRIBE_RUN = new Set(["skip", "only", "todo", "skipIf", "runIf", "fails", "each", "for"]);

// `it` / `test` / `describe` (or an alias) at items[k] followed by `.mod`,
// `(…)` and tagged templates, ending in the call with the title:
// { end, modifier, members, args } or null. `modifier` is written with the
// canonical name (`xit` → `it.skip`); `members` are its `.mod` names.
function readChain(items, k) {
  let j = k + 1;
  const calls = [];
  const alias = ALIASES.get(items[k].v);
  // The members an alias stands for: `xit` → `skip`, `suite` → none.
  const aliasMembers = alias ? alias.slice(1) : [];
  const members = [...aliasMembers];
  for (;;) {
    const x = items[j];
    if (isP(x, ".") && isId(items[j + 1])) {
      if (!TEST_MODS.has(items[j + 1].v)) return null;
      members.push(items[j + 1].v);
      j += 2;
    } else if (isGroup(x) && isP(x.open, "(")) {
      calls.push(j);
      j++;
    } else if (x && (x.t === "tpl" || (isGroup(x) && x.open.t === "tplHead"))) j++;
    else break;
  }
  if (!calls.length) return null;
  const last = calls[calls.length - 1];
  if (last !== j - 1) return null;
  const next = items[j];
  if (isGroup(next) && isP(next.open, "{")) return null; // method shorthand `test() {}`
  if (isId(items[k - 1], "function")) return null;
  const args = splitArgs(items[last].items);
  if (!args.length || (calls.length > 1 && args.length < 2)) return null;
  const head = alias
    ? [{ t: "id", v: alias[0] }, ...aliasMembers.flatMap((m) => [{ t: "p", v: "." }, { t: "id", v: m }])]
    : [items[k]];
  return { end: last, modifier: [...head, ...items.slice(k + 1, last)], members, args };
}

// The block body of a function argument (`() => {…}`, `function () {…}`), or null.
function fnBlock(arg) {
  const arrow = arg.findIndex((x) => isP(x, "=>"));
  if (arrow !== -1) {
    const rest = arg.slice(arrow + 1);
    return rest.length === 1 && isGroup(rest[0]) && isP(rest[0].open, "{") ? rest[0] : null;
  }
  if (arg.some((x) => isId(x, "function"))) {
    const last = arg[arg.length - 1];
    return isGroup(last) && isP(last.open, "{") ? last : null;
  }
  return null;
}

// The hook calls written directly in a scope (file top level or a describe body).
function hooksIn(items) {
  const out = [];
  items.forEach((x, k) => {
    if (isId(x) && HOOKS.has(x.v) && !isMember(items, k) && isGroup(items[k + 1]) && isP(items[k + 1].open, "(")) {
      out.push({ text: norm([x, items[k + 1]]), refs: refsOf(items[k + 1].items) });
    }
  });
  return out;
}

// What the `const|let|var` declared directly in a describe callback read:
// name → the identifiers of its initializer (destructured names share it).
function scopeDecls(body) {
  const out = new Map();
  for (const st of statements(body.items)) {
    if (!(isId(st[0], "const") || isId(st[0], "let") || isId(st[0], "var"))) continue;
    for (const d of declarators(st.slice(1))) {
      const eq = d.findIndex((x) => isP(x, "="));
      if (eq === -1) continue;
      const names = isId(d[0]) ? [d[0].v] : isGroup(d[0]) ? [...refsOf(d[0].items)] : [];
      const refs = refsOf(d.slice(eq + 1));
      for (const n of names) out.set(n, refs);
    }
  }
  return out;
}

// `refs` closed over the describe-scoped declarations (innermost first): a test
// that reads `svc` also reads what `const svc = makeService()` reads.
function closeOverScopes(refs, decls) {
  const out = new Set(refs);
  const stack = [...refs];
  const seen = new Set();
  while (stack.length) {
    const id = stack.pop();
    if (seen.has(id)) continue;
    seen.add(id);
    for (let s = decls.length - 1; s >= 0; s--) {
      if (!decls[s].has(id)) continue;
      for (const r of decls[s].get(id)) {
        out.add(r);
        stack.push(r);
      }
      break;
    }
  }
  return out;
}

function walkTests(items, ctx, out) {
  for (let k = 0; k < items.length; k++) {
    const x = items[k];
    if (isGroup(x)) {
      walkTests(x.items, ctx, out);
      continue;
    }
    if (!isId(x) || isMember(items, k)) continue;
    const fn = fnOf(x.v);
    const isTest = TEST_FNS.has(fn);
    if (!isTest && fn !== "describe") continue;
    const chain = readChain(items, k);
    if (!chain) continue;
    const [title = [], ...rest] = chain.args;
    const key = `${norm(chain.modifier)}:${norm(title)}`;
    // What the modifier's arguments read (the table of `it.each(rows)`, the
    // condition of `it.skipIf(c)`) is context of the test, like its body.
    const modRefs = refsOf(chain.modifier.filter(isGroup));
    const only = ctx.only || chain.members.includes("only");
    if (isTest) {
      const refs = refsOf([...title, ...rest.flat()]);
      for (const r of [...modRefs, ...ctx.refs]) refs.add(r);
      for (const h of ctx.hooks) for (const r of h.refs) refs.add(r);
      out.push({
        key,
        body: norm(rest.flatMap((a, i) => (i ? [{ t: "p", v: "," }, ...a] : a))),
        hooks: ctx.hooks.map((h) => h.text),
        describes: [...ctx.describes],
        refs,
        helperRefs: closeOverScopes(refs, ctx.decls),
        mods: ctx.mods,
        scopes: ctx.scopes,
        only,
        path: [...ctx.path, titleLevel(title, chain.members)],
      });
    } else {
      const body = fnBlock(rest[0] ?? []);
      // A run modifier of the describe (`describe.skip`, `describe.skipIf(c)`,
      // `describe.each(rows)`…) is kept whole, its arguments included, as
      // `it.skipIf(c)` / `it.each(rows)` are in a key.
      const run = chain.members.some((m) => DESCRIBE_RUN.has(m));
      const inner = {
        describes: [...ctx.describes, key],
        hooks: body ? [...ctx.hooks, ...hooksIn(body.items)] : ctx.hooks,
        mods: run ? [...ctx.mods, norm(chain.modifier)] : ctx.mods,
        refs: [...ctx.refs, ...modRefs],
        only,
        // The literal fixtures declared directly in the describe callback.
        scopes: body ? [...ctx.scopes, topLiterals(body)] : ctx.scopes,
        decls: body ? [...ctx.decls, scopeDecls(body)] : ctx.decls,
        path: [...ctx.path, titleLevel(title, chain.members)],
      };
      walkTests(body ? body.items : rest.flat(), inner, out);
    }
    k = chain.end;
  }
  return out;
}

const jsxFor = (name) => !name || /\.[cm]?[jt]sx$/.test(name);

function parse(text, name) {
  try {
    const { toks } = scan(String(text), { jsx: jsxFor(name) });
    const root = group(toks);
    const tests = walkTests(root.items, { hooks: hooksIn(root.items), describes: [], mods: [], refs: [], only: false, scopes: [], decls: [], path: [] }, []);
    return { root, tests };
  } catch (e) {
    if (e instanceof Unparsable) throw new Error(`not analysable: ${name ?? "<text>"}`);
    throw e;
  }
}

// Fix test-redundancy-reduce (AC-16): the token tree test-fold's append-only
// check reads — the root group, brackets and templates nested, every token
// with its offset `s` — or null when the text does not parse. Its statements
// and declarators split as here (`statementsOf`, `declaratorsOf`).
export function tokenTree(text, name) {
  try {
    return group(scan(String(text), { jsx: jsxFor(name) }).toks);
  } catch (e) {
    if (e instanceof Unparsable) return null;
    throw e;
  }
}
export { statements as statementsOf, declarators as declaratorsOf };

// Fix test-redundancy-reduce, gate round 2 (AC-27): the title path of every
// test — the describe titles around it, outermost first, then its own — as the
// unique-kill signal reads it, and the string literals of the file (what a
// title read from a variable can be). A level is { kind: 'text', parts, each }
// (`parts` alternates text and null, a `${…}`) or { kind: 'none', each } (a
// title that is no literal); `each`: a `.each` / `.for` table expands it.
// null when the text does not parse.
const cook = (raw) => raw.replace(/\\(.)/gs, (_, c) => ESCAPES[c] ?? c);
function titleLevel(title, members) {
  const each = members.includes("each") || members.includes("for");
  const [x] = title;
  if (title.length === 1 && x.t === "str") return { kind: "text", parts: [cook(x.v.slice(1, -1))], each };
  if (title.length === 1 && x.t === "tpl") return { kind: "text", parts: [cook(x.v.slice(1, -1))], each };
  if (title.length === 1 && isGroup(x) && x.open?.t === "tplHead" && x.close?.t === "tplTail") {
    const parts = [cook(x.open.v.slice(1, -2))];
    for (const y of x.items) if (y.t === "tplMid") parts.push(null, cook(y.v.slice(1, -2)));
    parts.push(null, cook(x.close.v.slice(1, -1)));
    return { kind: "text", parts, each };
  }
  return { kind: "none", each };
}

export function testTitlePaths(text, name) {
  try {
    const { root, tests } = parse(text, name);
    const literals = new Set();
    for (const t of flat(root.items)) {
      if (t.t === "str" || t.t === "tpl") literals.add(cook(t.v.slice(1, -1)));
      else if (t.t === "num") literals.add(t.v);
    }
    return { paths: tests.map((t) => t.path), literals: [...literals] };
  } catch {
    return null;
  }
}

export function testBodies(text, name) {
  return parse(text, name).tests.map(({ key, body, hooks, describes }) => ({ key, body, hooks, describes }));
}

// --------------------------------------------------------------- mock surface

const BARE_FN = new Set(["vi.fn()", "jest.fn()"]);
const ACTUAL = new Set(["importOriginal", "requireActual", "importActual"]);
const HARNESS_FORMS = new Set(["mockKeepingActual", "mockReplacing"]);

// The expression items without `await`, wrapping parens and a trailing `as …`/`satisfies …`.
function unwrap(items) {
  let xs = items;
  for (;;) {
    const cut = xs.findIndex((x) => isId(x, "as") || isId(x, "satisfies"));
    if (cut > 0) xs = xs.slice(0, cut);
    if (isId(xs[0], "await")) xs = xs.slice(1);
    else if (xs.length === 1 && isGroup(xs[0]) && isP(xs[0].open, "(")) xs = xs[0].items;
    else return xs;
  }
}

// The value a factory returns: its expression body, or the expression of the
// `return` written directly in its block. null when it is not a function.
function factoryResult(arg) {
  const arrow = arg.findIndex((x) => isP(x, "=>"));
  let block = null;
  if (arrow !== -1) {
    const rest = arg.slice(arrow + 1);
    if (!(rest.length === 1 && isGroup(rest[0]) && isP(rest[0].open, "{"))) return unwrap(rest);
    block = rest[0];
  } else if (arg.some((x) => isId(x, "function"))) block = fnBlock(arg);
  if (!block) return null;
  const at = block.items.findIndex((x) => isId(x, "return"));
  if (at === -1) return null;
  const expr = [];
  for (const x of block.items.slice(at + 1)) {
    if (isP(x, ";") || (expr.length && first(x).nl && !isP(x, "."))) break;
    expr.push(x);
  }
  return unwrap(expr);
}

// Names and specials of an object literal's items; `spread` when it spreads.
function objectSurface(items) {
  const names = [];
  const specials = [];
  let spread = false;
  for (const prop of splitArgs(items)) {
    if (isP(prop[0], "...")) {
      spread = true;
      continue;
    }
    let head = prop[0];
    if (isId(head) && ["async", "get", "set"].includes(head.v) && isId(prop[1])) head = prop[1];
    let name;
    let value;
    if (isGroup(head) && isP(head.open, "[")) name = norm([head]);
    else if (head && (head.t === "id" || head.t === "num")) name = head.v;
    else if (head && head.t === "str") name = head.v.slice(1, -1).replace(/\\(.)/g, "$1");
    else return null;
    if (isP(prop[1], ":")) value = norm(prop.slice(2));
    else if (prop.length === 1) value = name;
    else value = norm(prop);
    names.push(name);
    if (!BARE_FN.has(value)) specials.push(`${name}=${value}`);
  }
  return { names, specials, spread };
}

const UNANALYSABLE = "not analysable";

function factorySurface(factory) {
  const whole = norm(factory);
  const bad = { real: UNANALYSABLE, names: [], specials: [whole] };
  const expr = factoryResult(factory);
  if (!expr || !expr.length) return bad;
  if (expr.length === 1 && isGroup(expr[0]) && isP(expr[0].open, "{")) {
    const o = objectSurface(expr[0].items);
    if (!o) return bad;
    let real = "no";
    if (o.spread) {
      if (![...refsOf(factory)].some((r) => ACTUAL.has(r))) return bad;
      real = "yes";
    }
    return { real, names: o.names, specials: o.specials };
  }
  // `(await import('<harness>')).mockKeepingActual(importOriginal, [names], {overrides})`
  // or `….mockReplacing([names], {overrides})`.
  const call = expr[expr.length - 1];
  const fn = expr[expr.length - 2];
  if (!(isGroup(call) && isP(call.open, "(") && isId(fn) && HARNESS_FORMS.has(fn.v))) return bad;
  if (expr.length > 2 && !isP(expr[expr.length - 3], ".")) return bad;
  const keeping = fn.v === "mockKeepingActual";
  const args = splitArgs(call.items);
  const list = args[keeping ? 1 : 0];
  const over = args[keeping ? 2 : 1];
  if (!list || list.length !== 1 || !isGroup(list[0]) || !isP(list[0].open, "[")) return bad;
  const elems = splitArgs(list[0].items);
  if (!elems.every((e) => e.length === 1 && e[0].t === "str")) return bad;
  const names = elems.map((e) => e[0].v.slice(1, -1).replace(/\\(.)/g, "$1"));
  const specials = [];
  if (over) {
    if (!(over.length === 1 && isGroup(over[0]) && isP(over[0].open, "{"))) return bad;
    const o = objectSurface(over[0].items);
    if (!o || o.spread) return bad;
    names.push(...o.names);
    specials.push(...o.specials);
  }
  return { real: keeping ? "yes" : "no", names, specials };
}

function surfaceOf(root) {
  const calls = [];
  const visit = (items) => {
    items.forEach((x, k) => {
      if (isGroup(x)) return visit(x.items);
      if (
        (isId(x, "vi") || isId(x, "jest")) &&
        !isMember(items, k) &&
        isP(items[k + 1], ".") &&
        isId(items[k + 2], "mock") &&
        isGroup(items[k + 3]) &&
        isP(items[k + 3].open, "(")
      ) {
        calls.push(items.slice(k, k + 4));
      }
    });
  };
  visit(root.items);
  const byPath = new Map();
  for (const c of calls) {
    const args = splitArgs(c[3].items);
    const p = args[0] ?? [];
    const path = p.length === 1 && p[0].t === "str" ? p[0].v.slice(1, -1).replace(/\\(.)/g, "$1") : norm(p);
    if (!byPath.has(path)) byPath.set(path, []);
    byPath.get(path).push({ call: c, args });
  }
  const out = [];
  for (const [path, list] of byPath) {
    if (list.length > 1) {
      out.push({ path, real: UNANALYSABLE, names: [], specials: list.map((l) => norm(l.call)).sort() });
      continue;
    }
    const factory = list[0].args[1];
    const s = factory
      ? list[0].args.length > 2
        ? { real: UNANALYSABLE, names: [], specials: [norm(list[0].call)] }
        : factorySurface(factory)
      : { real: "automock", names: [], specials: [] };
    out.push({ path, real: s.real, names: [...new Set(s.names)].sort(), specials: [...new Set(s.specials)].sort() });
  }
  return out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

export function mockSurface(text, name) {
  try {
    return surfaceOf(group(scan(String(text), { jsx: jsxFor(name) }).toks));
  } catch (e) {
    if (e instanceof Unparsable) throw new Error(`not analysable: ${name ?? "<text>"}`);
    throw e;
  }
}

// ------------------------------------------------------------ literal fixtures

const LITERAL_IDS = new Set(["true", "false", "null", "undefined"]);
const CONTINUES = new Set([".", "?.", "+", "-", "*", "/", "%", "&&", "||", "??", "?", ":", "|", "&", "^", "==", "===", "!=", "!==", "<", ">", "<=", ">=", "instanceof", "in"]);

function isLiteralStart(items, j) {
  const x = items[j];
  if (!x) return 0;
  if (isGroup(x)) return isP(x.open, "{") || isP(x.open, "[") || x.open.t === "tplHead" ? 1 : 0;
  if (x.t === "str" || x.t === "num" || x.t === "tpl") return 1;
  if (isId(x) && LITERAL_IDS.has(x.v)) return 1;
  if ((isP(x, "-") || isP(x, "+")) && items[j + 1]?.t === "num") return 2;
  return 0;
}

// Statements of a scope: split at `;` and at a line that starts a new
// statement with one of these words (ASI, as the files are written).
const STARTERS = new Set([
  "import", "export", "const", "let", "var", "function", "async", "class", "type", "interface", "enum", "declare",
  "describe", "it", "test", ...ALIASES.keys(), "vi", "jest", "beforeAll", "beforeEach", "afterEach", "afterAll", "for", "if",
]);

// Also split where ASI does: a line that starts with a word after a statement
// that already ends in a value (`process.env.X = '1'` after `import … from '…'`).
// Words that continue the expression before them never start one; words that
// still expect a value never end one; `if (…)` / `for (…)` still expect a body.
const NEVER_STARTS = new Set(["as", "satisfies", "instanceof", "in", "of", "from", "extends", "implements", "else", "catch", "finally", "is", "keyof"]);
const NEVER_ENDS = new Set([
  "return", "new", "typeof", "await", "void", "delete", "yield", "throw", "export", "default", "const", "let", "var",
  "async", "function", "class", "extends", "implements", "import", "type", "declare", "as", "in", "of", "instanceof",
  "satisfies", "case", "interface", "enum", "abstract", "readonly", "keyof", "else", "do", "is",
]);
const AWAITS_BODY = new Set(["if", "for", "while", "with", "switch"]);

function endsValue(cur) {
  const prev = cur[cur.length - 1];
  if (!prev) return false;
  if (isGroup(prev)) return !(isP(prev.open, "(") && isId(cur[cur.length - 2]) && AWAITS_BODY.has(cur[cur.length - 2].v));
  if (["str", "num", "tpl", "re", "jsx"].includes(prev.t)) return true;
  if (prev.t === "p") return !expectsOperand(prev);
  return isId(prev) && !NEVER_ENDS.has(prev.v);
}

// The token before a line still waits for a value: an operator (`=`, `=>`,
// `,`, `&&`…) or a word like `instanceof` / `return`. A `>` closes a generic
// type (`type A = Record<K, V>`) as often as it compares, so it waits for
// nothing; nor do the postfix `++` / `--`.
function expectsOperand(prev) {
  if (!prev || isGroup(prev)) return false;
  if (isId(prev)) return CONTINUES.has(prev.v) || NEVER_ENDS.has(prev.v);
  if (prev.t !== "p") return false;
  return !(prev.v === ">" || prev.v === "++" || prev.v === "--");
}

function statements(items) {
  const out = [];
  let cur = [];
  for (const x of items) {
    if (isP(x, ";")) {
      if (cur.length) out.push(cur);
      cur = [];
      continue;
    }
    const prev = cur[cur.length - 1];
    const starter = isId(x) && STARTERS.has(x.v) && !expectsOperand(prev);
    const asi = isId(x) && !NEVER_STARTS.has(x.v) && endsValue(cur);
    if (cur.length && first(x).nl && (starter || asi)) {
      out.push(cur);
      cur = [];
    }
    cur.push(x);
  }
  if (cur.length) out.push(cur);
  return out;
}

// The declarators of `const a = 1, b: Map<K, V> = new Map()`: split at the
// commas outside `<…>`.
function declarators(items) {
  const out = [[]];
  let angle = 0;
  for (const x of items) {
    if (isP(x, "<")) angle++;
    else if (isP(x, ">")) angle = Math.max(0, angle - 1);
    else if (isP(x, ">>")) angle = Math.max(0, angle - 2);
    if (isP(x, ",") && angle === 0) out.push([]);
    else out[out.length - 1].push(x);
  }
  return out.filter((d) => d.length);
}

// Top-level `const|let|var NAME = <literal>` of a parsed file: name → { value, refs }.
function topLiterals(root) {
  const out = new Map();
  for (const st of statements(root.items)) {
    let k = 0;
    while (isId(st[k], "export") || isId(st[k], "declare")) k++;
    if (!(isId(st[k], "const") || isId(st[k], "let") || isId(st[k], "var"))) continue;
    for (const d of declarators(st.slice(k + 1))) {
      if (!isId(d[0]) || !(isP(d[1], "=") || isP(d[1], ":"))) continue;
      const eq = d.findIndex((x) => isP(x, "="));
      if (eq === -1) continue;
      const init = d.slice(eq + 1);
      const span = isLiteralStart(init, 0);
      if (!span) continue;
      const rest = init.slice(span);
      const ends =
        !rest.length ||
        isId(rest[0], "as") ||
        isId(rest[0], "satisfies") ||
        (first(rest[0]).nl && !(rest[0].t === "p" && CONTINUES.has(rest[0].v)) && !(isGroup(rest[0]) && !isP(rest[0].open, "{")));
      if (!ends) continue;
      const value = isId(rest[0], "as") || isId(rest[0], "satisfies") ? init : init.slice(0, span);
      out.set(d[0].v, { value: norm(value), refs: refsOf(value) });
    }
  }
  return out;
}

// `import { a, b as c } from '<spec>'` at the top level: [{ local, imported, spec }].
function namedImports(root) {
  const out = [];
  const items = root.items;
  items.forEach((x, k) => {
    if (!isId(x, "import") || isMember(items, k)) return;
    let j = k + 1;
    if (isId(items[j], "type")) j++;
    while (j < items.length && !(isGroup(items[j]) && isP(items[j].open, "{")) && !isId(items[j], "from") && !isP(items[j], ";")) j++;
    const names = items[j];
    if (!(isGroup(names) && isP(names.open, "{"))) return;
    if (!isId(items[j + 1], "from") || items[j + 2]?.t !== "str") return;
    const spec = items[j + 2].v.slice(1, -1);
    for (const el of splitArgs(names.items)) {
      const ids = el.filter((t) => isId(t) && t.v !== "type");
      if (!ids.length) continue;
      const asAt = ids.findIndex((t) => t.v === "as");
      const imported = ids[0].v;
      const local = asAt !== -1 && ids[asAt + 1] ? ids[asAt + 1].v : imported;
      out.push({ local, imported, spec });
    }
  });
  return out;
}

// ---------------------------------------------------------------- file setup

const DECLARES = new Set([
  "import", "export", "const", "let", "var", "function", "class", "type", "interface", "enum", "declare", "abstract",
  "namespace", "module",
]);

// `vi.<name>(…)` / `jest.<name>(…)` at items[k].
const isViCall = (items, k, name) =>
  (isId(items[k], "vi") || isId(items[k], "jest")) &&
  !isMember(items, k) &&
  isP(items[k + 1], ".") &&
  isId(items[k + 2], name) &&
  isGroup(items[k + 3]) &&
  isP(items[k + 3].open, "(");

function isDeclaration(st) {
  const h = st[0];
  if (!isId(h)) return false;
  if (h.v === "async") return isId(st[1], "function");
  if (h.v === "import") return !(isP(st[1], ".") || (isGroup(st[1]) && isP(st[1].open, "(")));
  return DECLARES.has(h.v);
}

// A `describe` / `it` / `test` call anywhere in the items.
function hasTestCall(items) {
  return items.some((x, k) =>
    isGroup(x)
      ? hasTestCall(x.items)
      : isId(x) && (TEST_FNS.has(fnOf(x.v)) || fnOf(x.v) === "describe") && !isMember(items, k) && readChain(items, k) !== null,
  );
}

// The top-level statements that set up every test of the file but are no
// test, hook, mock or declaration — `vi.useFakeTimers()`, `process.env.X = '1'`,
// `vi.stubGlobal(…)` — plus the `vi.hoisted(…)` declarations, normalized, in
// source order. `vi.mock` is the mock surface; hooks are each test's own.
function fileSetup(root) {
  const out = [];
  for (const st of statements(root.items)) {
    if (st.some((_, k) => isViCall(st, k, "hoisted"))) {
      out.push(norm(st));
      continue;
    }
    if (isDeclaration(st) || hasTestCall(st)) continue;
    if (st.length === 4 && isViCall(st, 0, "mock")) continue;
    if (st.length === 2 && isId(st[0]) && HOOKS.has(st[0].v) && isGroup(st[1]) && isP(st[1].open, "(")) continue;
    out.push(norm(st));
  }
  return out;
}

const EXTS = ["", ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", "/index.ts", "/index.tsx", "/index.js"];

// The file `spec` names from `from`, read through `read(path)` → text | null.
function resolveImport(from, spec, read) {
  if (!spec.startsWith(".")) return null;
  const base = posix.normalize(posix.join(posix.dirname(from), spec));
  const stems = [base];
  if (/\.[cm]?jsx?$/.test(base)) stems.push(base.replace(/\.[cm]?jsx?$/, ""));
  for (const stem of stems)
    for (const ext of EXTS) {
      const text = read(stem + ext);
      if (text != null) return { path: stem + ext, text };
    }
  return null;
}

// --------------------------------------------------------------- comparePilot

const cut = (key) => (key.length > 120 ? key.slice(0, 120) : key);

// The tests of one side of a set, each with its context string.
function sideTests(files, read, problems) {
  const literalCache = new Map();
  const literalsOf = (path, text) => {
    if (!literalCache.has(path)) {
      let lits = new Map();
      try {
        lits = topLiterals(parse(text, path).root);
      } catch {
        /* an unparsable helper has no literal to offer */
      }
      literalCache.set(path, lits);
    }
    return literalCache.get(path);
  };
  const out = [];
  for (const name of Object.keys(files).sort()) {
    let parsed;
    try {
      parsed = parse(files[name], name);
    } catch {
      problems.add(`not analysable: ${name}`);
      continue;
    }
    if (!parsed.tests.length) continue;
    const local = topLiterals(parsed.root);
    const imports = namedImports(parsed.root);
    // Innermost describe first, then the file, then what it imports from test
    // support — a file of the compared set itself (its harness, AC-4.g), a
    // harness, `test-utils` or another test file, the rule of the helper
    // identity (`declReader`): a literal of the product code a test imports is
    // no fixture, and a product change to it is no `context changed`.
    const binding = (id, scopes) => {
      for (let s = scopes.length - 1; s >= 0; s--) if (scopes[s].has(id)) return scopes[s].get(id);
      if (local.has(id)) return local.get(id);
      const imp = imports.find((m) => m.local === id);
      if (!imp) return null;
      const target = resolveImport(name, imp.spec, read);
      if (!target || !(Object.hasOwn(files, target.path) || SUPPORT_PATH.test(target.path))) return null;
      return literalsOf(target.path, target.text).get(imp.imported) ?? null;
    };
    const mocks = JSON.stringify(surfaceOf(parsed.root));
    const setup = fileSetup(parsed.root);
    for (const t of parsed.tests) {
      const seen = new Map();
      const stack = [...t.refs];
      while (stack.length) {
        const id = stack.pop();
        if (seen.has(id)) continue;
        const b = binding(id, t.scopes);
        if (!b) continue;
        seen.set(id, b.value);
        stack.push(...b.refs);
      }
      const fixtures = [...seen].map(([id, v]) => `${id}=${v}`).sort();
      out.push({
        key: t.mods.length ? `${t.mods.join(">")}>${t.key}` : t.key,
        body: t.body,
        ctx: JSON.stringify({ hooks: t.hooks, fixtures, mocks, setup }),
        only: t.only,
        file: name,
        refs: [...t.refs],
        helperRefs: [...t.helperRefs],
      });
    }
  }
  return out;
}

const byKey = (tests) => {
  const m = new Map();
  for (const t of tests) {
    if (!m.has(t.key)) m.set(t.key, []);
    m.get(t.key).push(t);
  }
  return m;
};

// Reader of a side: the set's own files first, then `extra(path)` (the CLI
// reads the harness and helpers from git or disk there).
const readerOf = (files, extra) => (p) => (Object.hasOwn(files, p) ? files[p] : extra ? extra(p) : null);

// ------------------------------------------------------------ helper identity

const SELF = "__self__";
const SUPPORT_PATH = /(^|\/)test-utils\/|-harness\.[cm]?[jt]sx?$|\.(spec|test|db-spec)\.[cm]?[jt]sx?$/;
const SUPPORT_SPEC = /test-utils|-harness|\.(spec|test)(\.|$)/;

// A declaration as compared: its tokens normalized with its own name replaced,
// so the same helper under another name (an import alias) reads the same.
function declOf(name, items) {
  const toks = flat(items).map((t) => (t.t === "id" && t.v === name ? { ...t, v: SELF } : t));
  return { text: joinTokens(toks), refs: refsOf(items) };
}

// The top-level declarations (function, const/let/var, class) of a parsed file
// and its named exports with an alias or a source (`export { a as b } from '…'`).
function fileDecls(root) {
  const decls = new Map();
  const exports = new Map();
  for (const st of statements(root.items)) {
    let k = 0;
    while (isId(st[k], "export") || isId(st[k], "declare") || isId(st[k], "default")) k++;
    const exported = k > 0 && isId(st[0], "export");
    if (exported && isGroup(st[k]) && isP(st[k].open, "{")) {
      const from = isId(st[k + 1], "from") && st[k + 2]?.t === "str" ? st[k + 2].v.slice(1, -1) : null;
      for (const el of splitArgs(st[k].items)) {
        const ids = el.filter((t) => isId(t) && t.v !== "type");
        if (!ids.length) continue;
        const asAt = ids.findIndex((t) => t.v === "as");
        const local = ids[0].v;
        exports.set(asAt !== -1 && ids[asAt + 1] ? ids[asAt + 1].v : local, { local, spec: from });
      }
      continue;
    }
    const start = k;
    if (isId(st[k], "async") && isId(st[k + 1], "function")) k++;
    const head = st[k];
    if (!isId(head)) continue;
    if (head.v === "function") {
      let j = k + 1;
      if (isP(st[j], "*")) j++;
      if (isId(st[j])) decls.set(st[j].v, declOf(st[j].v, st.slice(start)));
    } else if (head.v === "class") {
      if (isId(st[k + 1])) decls.set(st[k + 1].v, declOf(st[k + 1].v, st.slice(start)));
    } else if (head.v === "const" || head.v === "let" || head.v === "var") {
      for (const d of declarators(st.slice(k + 1))) if (isId(d[0])) decls.set(d[0].v, declOf(d[0].v, [head, ...d]));
    }
  }
  return { decls, exports };
}

// A reader of declarations over `read(path)` → text | null. `find(file, name)`
// gives { text, refs, at } (the declaration, where it is written), { unreadable }
// (the name is imported but its declaration cannot be read) or null (not a
// top-level name of the file at all).
function declReader(read) {
  const files = new Map();
  const info = (path) => {
    if (!files.has(path)) {
      let v = null;
      const text = read(path);
      if (text != null) {
        try {
          const root = group(scan(String(text), { jsx: jsxFor(path) }).toks);
          v = { ...fileDecls(root), imports: namedImports(root) };
        } catch {
          v = { bad: true };
        }
      }
      files.set(path, v);
    }
    return files.get(path);
  };
  const find = (file, name, depth = 0) => {
    const f = info(file);
    const gone = depth ? { unreadable: true } : null;
    if (!f || f.bad) return gone;
    const d = f.decls.get(name);
    if (d) return { ...d, at: file };
    if (depth > 6) return { unreadable: true };
    const ex = f.exports.get(name);
    if (ex) {
      if (ex.spec === null) return ex.local === name ? gone : find(file, ex.local, depth + 1);
      return follow(file, ex.spec, ex.local, depth);
    }
    const imp = f.imports.find((m) => m.local === name);
    return imp ? follow(file, imp.spec, imp.imported, depth) : gone;
  };
  // Test support only (a harness, `test-utils`, another test file): the product
  // code a test imports is not a helper, and a support module that cannot be
  // read is `unreadable`.
  const follow = (file, spec, name, depth) => {
    const target = resolveImport(file, spec, read);
    if (!target) return SUPPORT_SPEC.test(spec) ? { unreadable: true } : null;
    return SUPPORT_PATH.test(target.path) ? find(target.path, name, depth + 1) : null;
  };
  return find;
}

// For every matched pair of tests (before, after) in a `helpers` file: each
// top-level declaration the test reaches after — in its file or, following the
// imports, in the harness, directly or through other declarations — must read
// the same as the declaration of that name before.
function helperProblems(pairs, readBefore, readAfter, problems) {
  const findBefore = declReader(readBefore);
  const findAfter = declReader(readAfter);
  const memo = new Map();
  const compare = (name, beforeFile, at) => {
    const key = `${name}\0${beforeFile}\0${at}`;
    if (!memo.has(key)) {
      const b = findBefore(beforeFile, name);
      let out = null;
      if (b && b.text !== undefined) {
        const a = findAfter(at, name);
        if (a?.unreadable) out = { bad: true };
        else if (a) out = { changed: a.text !== b.text, refs: a.refs, at: a.at, beforeAt: b.at };
      }
      memo.set(key, out);
    }
    return memo.get(key);
  };
  for (const [o, n] of pairs) {
    const seen = new Set();
    // Each name is read from the file where the after side wrote it and from
    // the file where the before side wrote it (a helper that moved to the
    // harness keeps the chain of its references on both sides).
    const queue = (n.helperRefs ?? n.refs).map((r) => [r, n.file, o.file]);
    while (queue.length) {
      const [name, at, beforeAt] = queue.pop();
      const k = `${name}@${at}@${beforeAt}`;
      if (seen.has(k)) continue;
      seen.add(k);
      const r = compare(name, beforeAt, at);
      if (!r) continue;
      if (r.bad) {
        problems.add(`helper unreadable: ${name}`);
        continue;
      }
      if (r.changed) problems.add(`helper changed: ${name}`);
      for (const w of r.refs) queue.push([w, r.at, r.beforeAt]);
    }
  }
}

export function comparePilot(before, after, { readBefore = null, readAfter = null, helpers = null } = {}) {
  const problems = new Set();
  const rb = readerOf(before, readBefore);
  const ra = readerOf(after, readAfter);
  const b = byKey(sideTests(before, rb, problems));
  const a = byKey(sideTests(after, ra, problems));
  const pairs = [];
  for (const [key, olds] of b) {
    const left = [...(a.get(key) ?? [])];
    const unmatched = [];
    for (const o of olds) {
      const i = left.findIndex((t) => t.body === o.body && t.ctx === o.ctx);
      if (i === -1) unmatched.push(o);
      else {
        pairs.push([o, left[i]]);
        left.splice(i, 1);
      }
    }
    const rest = [];
    for (const o of unmatched) {
      const i = left.findIndex((t) => t.body === o.body);
      if (i === -1) rest.push(o);
      else {
        pairs.push([o, left[i]]);
        left.splice(i, 1);
        problems.add(`context changed: ${cut(key)}`);
      }
    }
    if (rest.length && left.length) problems.add(`body changed: ${cut(key)}`);
    const now = a.get(key)?.length ?? 0;
    if (now < olds.length) problems.add(`lost: ${cut(key)}`);
    if (now > olds.length) problems.add(`duplicate: ${cut(key)}`);
  }
  // `.only` (or `fit` / `fdescribe`) on the test or a describe around it, read
  // from the call chains — a table in the key (`describe.each([{ a: 1 }])`)
  // never hides it.
  for (const [key, news] of a) {
    if (news.some((t) => t.only) && news.length > (b.get(key)?.length ?? 0)) problems.add(`only: ${cut(key)}`);
  }
  if (typeof helpers === "function") {
    helperProblems(
      pairs.filter(([, n]) => helpers(n.file)),
      rb,
      ra,
      problems,
    );
  }
  return [...problems].sort();
}

// --------------------------------------------------------------- harnessHits

// A registry glob: `*` matches inside one path segment, never across `/`;
// `{a,b}` is one of the listed names (no nesting) — an entry that covers the
// files of a group that use its harness, and only those.
const globPart = (p) =>
  p
    .split("*")
    .map((x) => x.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
    .join("[^/]*");

export function globRe(glob) {
  let body = "";
  let at = 0;
  for (const m of glob.matchAll(/\{([^{}]*)\}/g)) {
    body += globPart(glob.slice(at, m.index)) + `(?:${m[1].split(",").map(globPart).join("|")})`;
    at = m.index + m[0].length;
  }
  return new RegExp(`^${body}${globPart(glob.slice(at))}$`);
}

// The text with every comment blanked (line breaks kept), strings untouched.
function withoutComments(text, name) {
  let comments;
  try {
    comments = scan(text, { jsx: jsxFor(name) }).comments;
  } catch {
    return text.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " ")).replace(/(^|[^:])\/\/.*$/gm, "$1");
  }
  let out = "";
  let at = 0;
  for (const [s, e] of comments) {
    out += text.slice(at, s) + text.slice(s, e).replace(/[^\n]/g, " ");
    at = e;
  }
  return out + text.slice(at);
}

// Module specifiers a file imports (`import … from '<x>'`, `import '<x>'`,
// `import('<x>')`), comments excluded.
function importSpecs(text, name) {
  let toks;
  try {
    toks = scan(text, { jsx: jsxFor(name) }).toks;
  } catch {
    const plain = withoutComments(text, name);
    return [...plain.matchAll(/\bimport\b[^'"`;]*?(?:\bfrom\s*|\(\s*|\s)(['"])([^'"]+)\1/g)].map((m) => m[2]);
  }
  const out = [];
  toks.forEach((t, k) => {
    if (!isId(t, "import") || isP(toks[k - 1], ".") || isP(toks[k + 1], ".")) return;
    if (isP(toks[k + 1], "(")) {
      if (toks[k + 2]?.t === "str") out.push(toks[k + 2].v);
      return;
    }
    for (let j = k + 1; j < toks.length && j < k + 400; j++) {
      const x = toks[j];
      if (isP(x, ";") || isId(x, "import")) break;
      if (x.t === "str" && (j === k + 1 || isId(toks[j - 1], "from"))) {
        out.push(x.v);
        break;
      }
    }
  });
  return out.map((v) => v.slice(1, -1).replace(/\\(.)/g, "$1"));
}

const stem = (p) => p.replace(/\.[cm]?[jt]sx?$/, "").replace(/\/index$/, "");

function importsHarness(path, text, harness) {
  const want = stem(harness);
  return importSpecs(text, path).some((spec) => spec.startsWith(".") && stem(posix.normalize(posix.join(posix.dirname(path), spec))) === want);
}

// The entries of a registry (JSON text or a parsed value), or its problems.
function readRegistry(registry) {
  let entries = registry;
  if (typeof registry === "string") {
    try {
      entries = JSON.parse(registry);
    } catch {
      return { problems: ["invalid registry: JSON"] };
    }
  }
  if (!Array.isArray(entries)) return { problems: ["invalid registry: list"] };
  const problems = new Set();
  for (const e of entries) {
    if (!e || typeof e !== "object") {
      problems.add("invalid registry: entry");
      continue;
    }
    if (typeof e.files !== "string" || !e.files) problems.add("invalid registry: files");
    if (typeof e.harness !== "string" || !e.harness) problems.add("invalid registry: harness");
    if (e.strict !== undefined && typeof e.strict !== "boolean") problems.add("invalid registry: strict");
    if (e.module !== undefined && typeof e.module !== "boolean") problems.add("invalid registry: module");
    if (e.helpers !== undefined && typeof e.helpers !== "boolean") problems.add("invalid registry: helpers");
    const forbid = e.forbid ?? [];
    if (!Array.isArray(forbid) || !forbid.every((f) => typeof f === "string")) problems.add("invalid registry: forbid");
    else
      for (const f of forbid) {
        try {
          new RegExp(f);
        } catch {
          problems.add("invalid registry: forbid");
        }
      }
  }
  if (problems.size) return { problems: [...problems].sort() };
  return { entries: entries.map((e) => ({ ...e, forbid: (e.forbid ?? []).map((f) => new RegExp(f)), strict: e.strict === true })) };
}

// The index of the bracket that closes the one at toks[j], or -1.
function closeAt(toks, j) {
  let depth = 0;
  for (let m = j; m < toks.length; m++) {
    const t = toks[m];
    if (t.t === "p" && OPEN[t.v]) depth++;
    else if (t.t === "p" && CLOSERS.has(t.v) && --depth === 0) return m;
  }
  return -1;
}

// The value tokens of a property starting at toks[j]: up to the `,` / `;` or
// closer that ends it at its own depth (across lines).
function valueAt(toks, j) {
  const out = [];
  let depth = 0;
  for (let m = j; m < toks.length; m++) {
    const t = toks[m];
    if (t.t === "p" && OPEN[t.v]) depth++;
    else if (t.t === "tplHead") depth++;
    else if (t.t === "tplTail") depth--;
    else if (t.t === "p" && CLOSERS.has(t.v)) {
      if (depth === 0) break;
      depth--;
    } else if (depth === 0 && t.t === "p" && (t.v === "," || t.v === ";")) break;
    out.push(t);
  }
  return out;
}

// A value that only reads `overrides` — `overrides.X`, `overrides.get('X')`,
// `overrides?.[k]`, `overrides.X!` — with nothing after the read (no `??`,
// `||`, `?:`).
function overridesRead(v) {
  if (!isId(v[0], "overrides")) return false;
  let j = 1;
  while (j < v.length) {
    if ((isP(v[j], ".") || isP(v[j], "?.")) && isId(v[j + 1])) j += 2;
    else if (isP(v[j], "?.") && (isP(v[j + 1], "[") || isP(v[j + 1], "("))) j++;
    else if (isP(v[j], "!")) j++;
    else if (isP(v[j], "[") || isP(v[j], "(")) {
      const end = closeAt(v, j);
      if (end === -1) return false;
      j = end + 1;
    } else return false;
  }
  return true;
}

// A value that reads and builds nothing: a name, then only `.x`, `?.x`,
// `[k]`, `?.[k]` or `!` — no call, no literal (`given[slot.name]`).
function plainRead(v) {
  if (!isId(v[0])) return false;
  let j = 1;
  while (j < v.length) {
    if ((isP(v[j], ".") || isP(v[j], "?.")) && isId(v[j + 1])) j += 2;
    else if (isP(v[j], "?.") && isP(v[j + 1], "[")) j++;
    else if (isP(v[j], "!")) j++;
    else if (isP(v[j], "[")) {
      const end = closeAt(v, j);
      if (end === -1) return false;
      j = end + 1;
    } else return false;
  }
  return true;
}

// `strictFake(…)` and nothing after the call.
const strictFakeCall = (v) => isId(v[0], "strictFake") && isP(v[1], "(") && closeAt(v, 1) === v.length - 1;

// Tokens a type is written with, after `as` / `satisfies`.
const TYPE_PUNCT = new Set([".", "<", ">", ">>", ">>>", "|", "&", "[", "]", ","]);
const typeToken = (t) => t.t === "id" || t.t === "str" || t.t === "num" || (t.t === "p" && TYPE_PUNCT.has(t.v));

// The value without a trailing `as T` / `satisfies T` (a cast changes no
// value); a tail that is not only a type (`as Foo ?? {}`) is kept.
function withoutCast(v) {
  let depth = 0;
  for (let j = 0; j < v.length; j++) {
    const t = v[j];
    if (t.t === "p" && OPEN[t.v]) depth++;
    else if (t.t === "p" && CLOSERS.has(t.v)) depth--;
    else if (depth === 0 && j > 0 && j + 1 < v.length && (isId(t, "as") || isId(t, "satisfies")) && v.slice(j + 1).every(typeToken)) {
      return v.slice(0, j);
    }
  }
  return v;
}

// The operands of the value's `??` chain, each without its trailing cast; a
// parenthesized operand is opened (`(a ?? b) as T ?? c` → a, b, c). A
// template is never a read, split or not.
function nullishOperands(v) {
  const parts = [[]];
  let depth = 0;
  for (const t of v) {
    if (t.t === "p" && OPEN[t.v]) depth++;
    else if (t.t === "p" && CLOSERS.has(t.v)) depth--;
    if (depth === 0 && isP(t, "??")) parts.push([]);
    else parts[parts.length - 1].push(t);
  }
  return parts.flatMap((part) => {
    const x = withoutCast(part);
    return isP(x[0], "(") && closeAt(x, 0) === x.length - 1 ? nullishOperands(x.slice(1, -1)) : [x];
  });
}

// A strict `useValue:` value, judged alone: it comes from `overrides` (every
// operand of its `??` chain reads `overrides`), or it uses `strictFake(` (the
// chain ends in a `strictFake(…)` call and every operand before it only reads —
// `overrides`, or a name read without a call). A literal or a call anywhere
// else in the chain builds a fake of its own: lenient.
function strictValue(v) {
  const operands = nullishOperands(v);
  const last = operands.length - 1;
  const endsStrict = strictFakeCall(operands[last]);
  return operands.every((x, i) => overridesRead(x) || (endsStrict && (i === last || plainRead(x))));
}

// Lines (from 1) of the `useValue:` whose value is not strict. A harness the
// tokenizer cannot read shows no value strict: every `useValue:` line counts.
function lenientLines(text, name) {
  const src = String(text);
  let toks;
  try {
    toks = scan(src, { jsx: jsxFor(name) }).toks;
  } catch {
    return withoutComments(src, name)
      .split("\n")
      .flatMap((line, i) => (/\buseValue\s*:/.test(line) ? [i + 1] : []));
  }
  const out = [];
  toks.forEach((t, k) => {
    if (isId(t, "useValue") && isP(toks[k + 1], ":") && !strictValue(valueAt(toks, k + 2))) {
      out.push(src.slice(0, t.s).split("\n").length);
    }
  });
  return out;
}

// The first entry of a parsed registry whose `files` glob matches `rel`, or null.
export function registryEntryFor(rel, registry) {
  if (!Array.isArray(registry)) return null;
  for (const e of registry) if (e && typeof e.files === "string" && globRe(e.files).test(rel)) return e;
  return null;
}

export function harnessHits(files, registry) {
  const reg = readRegistry(registry);
  if (reg.problems) return reg.problems;
  const hits = new Set();
  for (const e of reg.entries) {
    if (!Object.hasOwn(files, e.harness)) {
      hits.add(`harness missing: ${e.harness}`);
      continue;
    }
    if (e.strict) {
      // Every `useValue:` value, judged alone, is `strictFake(…)` or comes
      // from `overrides`; any other fallback (`overrides.X ?? {}`) or a literal
      // beside a `strictFake(` on the same line is a lenient fake.
      for (const line of lenientLines(files[e.harness], e.harness)) hits.add(`lenient pattern: ${e.harness}:${line}`);
    }
    const re = globRe(e.files);
    for (const path of Object.keys(files)) {
      if (path === e.harness || !re.test(path)) continue;
      const text = files[path];
      // A `module: true` entry declares which files form one module (the fold,
      // AC-8) — a whole area, harness users or not — so it asks no import; the
      // entries of the groups do.
      if (e.module !== true && !importsHarness(path, text, e.harness)) hits.add(`no harness: ${path}`);
      withoutComments(text, path)
        .split("\n")
        .forEach((line, i) => {
          if (e.forbid.some((f) => f.test(line))) hits.add(`redeclares: ${path}:${i + 1}`);
        });
    }
  }
  return [...hits].sort();
}

// ------------------------------------------------------------ mutantNameHits

const TEST_FILE = /\.(spec\.tsx?|db-spec\.ts|test\.tsx?)$/;
// A segment `mutant`, `mutants`, `mutante` or `mutantes` between the start of the
// name, `.`, `-` or `_` (`webhooks.captura-mutantes.spec.ts`, `x_mutants.spec.ts`).
const MUTANT_SEGMENT = /(?:^|[.\-_])mutant(?:e|s|es)?(?=[.\-_])/i;

export function mutantNameHits(added) {
  const hits = new Set();
  for (const p of added ?? []) {
    const base = posix.basename(String(p));
    if (TEST_FILE.test(base) && MUTANT_SEGMENT.test(base)) hits.add(`mutants name: ${p}`);
  }
  return [...hits].sort();
}

// ------------------------------------------------------------------ weighFile

const TEST_LINE = /^(describe|it|test)[(.]/;

export function weighFile(name, text) {
  const src = String(text);
  const lines = src === "" ? [] : src.split("\n");
  if (src.endsWith("\n")) lines.pop();
  const at = lines.findIndex((l) => TEST_LINE.test(l.trimStart()));
  return {
    lines: lines.length,
    preamble: at === -1 ? lines.length : at,
    tests: testBodies(src, name).length,
    mutantFile: MUTANT_SEGMENT.test(posix.basename(name)),
  };
}

// ---------------------------------------------------------- substituiProblems

const SUBSTITUI_PLACEHOLDER = L("placeholder.replaces");
const SUBSTITUI_TEST = new RegExp(`^- \`[^\`]+\` › \`.+\` — ${reEsc(L("replaces.by"))} (AC-\\d+)$`);
const SUBSTITUI_FILE = new RegExp(`^- \`[^\`]+\` — ${reEsc(L("replaces.wholeFile"))}, ${reEsc(L("replaces.by"))} (AC-\\d+)$`);

function h2Section(doc, title) {
  const lines = String(doc ?? "").split("\n");
  const at = lines.findIndex((l) => l.trim() === `## ${title}`);
  if (at === -1) return null;
  const rest = lines.slice(at + 1);
  const end = rest.findIndex((l) => /^## /.test(l));
  return (end === -1 ? rest : rest.slice(0, end)).join("\n").replace(/<!--[\s\S]*?-->/g, "");
}

export function substituiProblems(doc) {
  const title = L("heading.replaces");
  const section = h2Section(doc, title);
  if (section === null) return [];
  const bullets = section
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => /^[-*] /.test(l));
  if (!bullets.length || bullets.some((l) => l === SUBSTITUI_PLACEHOLDER)) return [`## ${title} has no answer`];
  if (bullets.length === 1 && bullets[0] === `- _(${L("placeholder.none")})_`) return [];
  const acs = new Set([...(h2Section(doc, L("heading.specs")) ?? "").matchAll(/\*\*(AC-\d+)\*\*/g)].map((m) => m[1]));
  const problems = new Set();
  for (const l of bullets) {
    const m = SUBSTITUI_TEST.exec(l) ?? SUBSTITUI_FILE.exec(l);
    if (!m) problems.add(`## ${title}: line out of format`);
    else if (!acs.has(m[1])) problems.add(`## ${title}: ${m[1]} does not exist`);
  }
  return [...problems].sort();
}

// ------------------------------------------------------------------------ CLI

const USAGE = `usage: ${gcli("test-weight")} check|measure [--root <dir>] [--base <ref>]`;

function git(root, args) {
  const r = spawnSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  return r.status === 0 ? r.stdout : null;
}

function parseArgs(argv) {
  const [cmd, ...rest] = argv;
  if (cmd !== "check" && cmd !== "measure") return { error: cmd ? `unknown command: ${cmd}` : "missing command" };
  const opts = {};
  for (let k = 0; k < rest.length; k++) {
    const a = rest[k];
    if (a !== "--root" && a !== "--base") return { error: `unknown option: ${a}` };
    const v = rest[k + 1];
    if (v === undefined || v.startsWith("--")) return { error: `${a} without a value` };
    if (opts[a.slice(2)] !== undefined) return { error: `${a} repeated` };
    opts[a.slice(2)] = v;
    k++;
  }
  return { cmd, root: opts.root, base: opts.base ?? "development" };
}

// The two sides of every registry entry, read once.
function loadSides(root, baseCommit, entries) {
  const baseList = (git(root, ["ls-tree", "-r", "--name-only", baseCommit]) ?? "").split("\n").filter(Boolean);
  const inBase = new Set(baseList);
  const treeList = (git(root, ["ls-files", "--cached", "--others", "--exclude-standard"]) ?? "")
    .split("\n")
    .filter(Boolean)
    .filter((p) => existsSync(resolve(root, p)) && statSync(resolve(root, p)).isFile());
  const baseCache = new Map();
  const readBase = (p) => {
    if (!baseCache.has(p)) baseCache.set(p, inBase.has(p) ? git(root, ["show", `${baseCommit}:${p}`]) : null);
    return baseCache.get(p);
  };
  const readTree = (p) => {
    const abs = resolve(root, p);
    return existsSync(abs) && statSync(abs).isFile() ? readFileSync(abs, "utf8") : null;
  };
  return entries.map((e) => {
    const re = globRe(e.files);
    const before = {};
    const after = {};
    for (const p of baseList) if (re.test(p) && p !== e.harness) before[p] = readBase(p) ?? "";
    for (const p of [...new Set(treeList)]) if (re.test(p) && p !== e.harness) after[p] = readTree(p) ?? "";
    return { entry: e, before, after, readBase, readTree };
  });
}

function weightOf(files) {
  const w = { files: 0, lines: 0, preamble: 0, tests: 0, mutantFiles: 0 };
  for (const [name, text] of Object.entries(files)) {
    const f = weighFile(name, text);
    w.files += 1;
    w.lines += f.lines;
    w.preamble += f.preamble;
    w.tests += f.tests;
    w.mutantFiles += f.mutantFile ? 1 : 0;
  }
  return w;
}

function cli(argv) {
  const args = parseArgs(argv);
  if (args.error) {
    process.stderr.write(`test-weight: ${args.error}\n${USAGE}\n`);
    return 2;
  }
  const root = args.root ? resolve(args.root) : git(process.cwd(), ["rev-parse", "--show-toplevel"])?.trim();
  if (!root || git(root, ["rev-parse", "--git-dir"]) === null) {
    process.stderr.write(`test-weight: not a git repository: ${args.root ?? process.cwd()}\n`);
    return 2;
  }
  const ref = git(root, ["rev-parse", "--verify", "--quiet", `${args.base}^{commit}`])?.trim();
  if (!ref) {
    process.stderr.write(`test-weight: ref does not exist: ${args.base}\n`);
    return 2;
  }
  const baseCommit = git(root, ["merge-base", ref, "HEAD"])?.trim() || ref;
  const regPath = resolve(root, ".claude", "test-harness.json");
  if (!existsSync(regPath)) {
    process.stderr.write("test-weight: registry missing: .claude/test-harness.json\n");
    return 2;
  }
  const regText = readFileSync(regPath, "utf8");
  const reg = readRegistry(regText);
  if (reg.problems) {
    process.stdout.write(`${reg.problems.join("\n")}\n`);
    return 1;
  }
  const sides = loadSides(root, baseCommit, reg.entries);
  const helpers = (p) => registryEntryFor(p, reg.entries)?.helpers === true;
  if (args.cmd === "measure") {
    const out = {};
    for (const s of sides) {
      try {
        out[s.entry.files] = { base: weightOf(s.before), tree: weightOf(s.after) };
      } catch (e) {
        process.stderr.write(`test-weight: ${e.message}\n`);
        return 1;
      }
    }
    process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
    return 0;
  }
  const problems = new Set();
  const treeFiles = {};
  // A pilot file the test-owner edited during the item (recorded, shown on the
  // summary page) is a justified change: compared as its base version.
  const unlocked = unlockedFiles(root);
  for (const s of sides) {
    const after = { ...s.after };
    for (const p of unlocked) if (p in after && p in s.before) after[p] = s.before[p];
    for (const p of comparePilot(s.before, after, { readBefore: s.readBase, readAfter: s.readTree, helpers })) problems.add(p);
    Object.assign(treeFiles, s.after);
    const harness = s.readTree(s.entry.harness);
    if (harness !== null) treeFiles[s.entry.harness] = harness;
  }
  for (const p of harnessHits(treeFiles, regText)) problems.add(p);
  if (!problems.size) return 0;
  process.stdout.write(`${[...problems].sort().join("\n")}\n`);
  return 1;
}

import { runAsMain } from './run-as-main.mjs';
const mainArgv1 = process.argv[1];
const mainUrl = import.meta.url;
if (runAsMain(mainArgv1, mainUrl)) process.exitCode = cli(process.argv.slice(2));
