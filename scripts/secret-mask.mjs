// secret-mask — masks credentials in text (used by gate-mechanic and, tree-independent, by test-output `step`).
import { basename } from "node:path";
import { redact } from "./gate-testdb.mjs";

// Only a LITERAL is a secret: code that names a token, a secret or a password
// (`verify(token: string, secret: Buffer)`, `tokenEnc: plainToken,`,
// `const token = await exchange(code);`) reaches the judges as written.
//
// A key holding `api_key`/`apikey`/`secret`/`token`/`password`/`passwd`
// (`API_KEY`, `apiKey`, `db_password`, `--password`…): a run of `[\w-]`
// matched only from the run's start and at most 64 characters each side of
// the word, so the scan stays linear in the text. KEY_OP's groups: 1 the key;
// 2 the operator with the key's closing quote and the spaces around it.
// Assigned: `:=`, a single `=` (not `==`, `=>`, `=~`) or a single `:` (not
// `::`).
const SECRET_KEY = String.raw`(?<![\w-])([\w-]{0,64}(?:api[_-]?key|secret|token|passw(?:or)?d)[\w-]{0,64})`;
const SECRET_WORD = /api[_-]?key|secret|token|passw(?:or)?d/i;
const KEY_OP = new RegExp(String.raw`${SECRET_KEY}(["']?[ \t]*(?::=|=(?![=>~])|:(?![:=]))[ \t]*)`, "gi");
const QUOTED_VALUE = String.raw`(["'\x60])((?:\\.|(?!\3)[^\\\n])*)(\3?)`;
// Mapped with `=>` (a PHP or Ruby hash): only a quoted literal is a value — an
// arrow function's body (`token => token.id`) stays whole.
const ARROW_SECRET = new RegExp(String.raw`${SECRET_KEY}(["']?[ \t]*=>[ \t]*)${QUOTED_VALUE}`, "gi");
// Key and operator kept; a quoted value keeps its quotes around `***`.
const maskQuoted = (_m, key, op, quote, inner, close) => `${key}${op}${quote}${inner ? "***" : ""}${close}`;

// A bare value (one not in quotes) is never a type, a keyword or an
// interpolation (`$…`); it starts with a word character — not a bracket, a
// quote or a separator. The mask `***` masked again stays `***`: masking twice
// changes nothing, and a literal that starts with `*` is masked like any other.
const ENV_KEY = /^[A-Z0-9_]*(?:API_?KEY|SECRET|TOKEN|PASSWORD|PASSWD)[A-Z0-9_]*$/;
// The lead of a key line: a diff marker, indentation, a `#` comment mark (a
// commented-out YAML, shell or `.env` line), a shell or Dockerfile word
// (`export`, `ENV`…) or a YAML list dash, then dotted segments
// (`db.password`). It holds no `=`/`:`, so only a line's first key can be on
// one.
const KEY_LINE_LEAD = /^[+ -]?[ \t]*(?:#[ \t]*)?(?:(?:export|set|env|arg|declare|local|readonly)[ \t]+|-[ \t]+)?(?:[\w-]+\.)*$/i;
const NOT_A_LITERAL = new Set(["string", "number", "boolean", "bigint", "symbol", "object", "any", "unknown", "never", "void", "null", "undefined", "true", "false"]);
const NOT_A_LITERAL_MAX = 9;
const NUMBER = /^-?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i;
const QUOTES = "\"'`";
const NOT_WORD = /[\s"'`,;()[\]{}<>|&]/;
const isBlank = (c) => c === " " || c === "\t" || c === "\r";
const isSeparator = (c) => c === "," || c === ";";
// A file of source code — there `key = value` / `key: value` is code — or of
// prose (`tokens: fatias` in Markdown is a sentence, not an assignment). Every
// other file of the diff (YAML, shell, `.npmrc`, INI, JSON, Dockerfile…) holds
// configuration — save its `#` comment lines, which are prose.
const CODE_FILE = /\.(?:[cm]?[jt]sx?|py|go|rb|php|java|kts?|rs|cs|swift|scala|vue|svelte|html?|css|scss|sass|less|sql|prisma|graphql|gql|md|mdx|markdown|txt|rst|adoc)$/i;
const CONFIG_COMMENT = /^[+ -]?[ \t]*#/;

// `at(i)`: the first index ≥ i of `line` whose character passes `stop` (the
// line's length when none); with `escapes`, a backslash skips the character
// after it. The last answer is kept: asked from inside the span it already
// read, it costs nothing — a line's growing indexes read each character once.
function seeker(line, stop, escapes = false) {
  let from = 0;
  let to = -1;
  return (i) => {
    if (i >= from && i <= to) return to;
    let j = i;
    while (j < line.length && !stop(line[j])) j += escapes && line[j] === "\\" ? 2 : 1;
    from = i;
    to = Math.min(j, line.length);
    return to;
  };
}

// `at(i)`: the quotes of `line` before index i — `odd[q]`: q seen an odd
// number of times (a string of q is open; a backslash escapes); `open`: of
// those, the last one seen, or null. Counting, not nesting: a quote inside a
// Markdown code span (`` `split('token=')` ``) still opens its own string.
// Asked with growing indexes, it reads each character once.
function quoteState(line) {
  let pos = 0;
  const odd = { '"': false, "'": false, "`": false };
  const last = { '"': -1, "'": -1, "`": -1 };
  return (i) => {
    while (pos < i) {
      const c = line[pos];
      if (c === "\\") {
        pos += 2;
        continue;
      }
      if (QUOTES.includes(c)) {
        odd[c] = !odd[c];
        last[c] = pos;
      }
      pos += 1;
    }
    let open = null;
    for (const q of QUOTES) if (odd[q] && (open === null || last[q] > last[open])) open = q;
    return { odd, open };
  };
}

// The value of a quoted key or a bare value ends before its trailing `,`/`;`
// (`API_KEY=abc;`, `"apiKey": 1,`): the separator is shown, never the value.
function trimSeparators(line, from, to) {
  let t = to;
  while (t > from && isSeparator(line[t - 1])) t -= 1;
  return t;
}

// The span of the literal that follows a key's operator — `{ from, to }` to
// mask, `next` where the scan goes on — or null when what follows is code.
//
// Quoted (`"…"`, `'…'`, `` `…` ``): always a literal, up to its closing quote
// or the line's end — except the quote that CLOSES the string the key is in
// (`split('token=')`, `"…?access_token=" + t`): after an operator with no
// quote of its own, a quote seen an odd number of times before it is no value.
//
// Bare, in a configuration file: always a literal — up to a blank, or the
// string's closing quote; on a key line, up to its `#` comment.
//
// Bare, in source code or prose (and in text of no file — the FACTS
// themselves): a literal only where code cannot be. A URL query parameter
// (`?api_key=…&`); a number under a quoted key (JSON); right after a tight `=`
// (no blank) on an env-style key (`API_KEY=…`), inside a string
// (`"token=…"`, `"host=db password=…"`), on a CLI flag (`--password=…`) or
// after the `:` of a URL (`//registry/:_authToken=…`). Past those, a value
// that reads as code — a call, a generic or an index (`(`, `)`, `<`, `[`) or a
// trailing `,`/`;` — stays; what is left is a literal when it is the tail of
// a string after a `:` (`"x-api-key: …"`), or when it ends a key line — a
// line that is nothing but `key = value` / `key: value` (`.env`, YAML, shell,
// INI; a `#` comment may follow).
function literalSpan(s, key, op, ks, p) {
  const { line } = s;
  const c = line[p];
  if (c === undefined) return null;
  const quoted = op[0] === '"' || op[0] === "'";
  const { odd, open } = s.quotes(p);
  if (QUOTES.includes(c)) {
    if (!quoted && odd[c]) return null;
    const close = s.closer[c](p + 1);
    return { from: p + 1, to: close, next: close < line.length ? close + 1 : close };
  }
  const w = s.wordEnd(p);
  if (w === p || c === "$") return null;
  if (w - p <= NOT_A_LITERAL_MAX && NOT_A_LITERAL.has(line.slice(p, w))) return null;
  const literal = (to) => ({ from: p, to, next: to });
  const before = line[ks - 1];
  if ((before === "?" || before === "&") && op === "=") return literal(w);
  if (quoted && before === op[0] && w - p <= 64 && NUMBER.test(line.slice(p, w))) return literal(w);
  const blank = s.blank(p);
  const e = open ? Math.min(blank, s.closer[open](p)) : blank;
  const keyLine = s.first && KEY_LINE_LEAD.test(line.slice(0, ks));
  if (s.config) {
    if (!keyLine) return literal(trimSeparators(line, w, e));
    const hash = line.slice(p).search(/[ \t]#/);
    let to = hash === -1 ? line.length : p + hash;
    while (to > w && isBlank(line[to - 1])) to -= 1;
    return literal(trimSeparators(line, w, to));
  }
  if ((op === "=" || op === ":=") && (ENV_KEY.test(key) || open || key[0] === "-" || (before === ":" && s.slashes !== -1 && s.slashes < ks))) {
    return literal(trimSeparators(line, w, e));
  }
  if (s.codeChar(p) < e || isSeparator(line[e - 1])) return null;
  if (open && op.includes(":") && line[e] === open) return literal(e);
  if (!keyLine) return null;
  const rest = s.nonBlank(e);
  return rest === line.length || line[rest] === "#" ? literal(e) : null;
}

// One line with its literals masked; `config`: the line belongs to a
// configuration file.
function maskLine(line, config) {
  if (!SECRET_WORD.test(line)) return line;
  const s = {
    line,
    config,
    first: true,
    quotes: quoteState(line),
    blank: seeker(line, isBlank),
    nonBlank: seeker(line, (c) => !isBlank(c)),
    wordEnd: seeker(line, (c) => NOT_WORD.test(c)),
    codeChar: seeker(line, (c) => c === "(" || c === ")" || c === "<" || c === "["),
    closer: Object.fromEntries([...QUOTES].map((q) => [q, seeker(line, (c) => c === q, true)])),
    slashes: line.indexOf("//"),
  };
  const out = [];
  let kept = 0;
  KEY_OP.lastIndex = 0;
  for (let m = KEY_OP.exec(line); m; m = KEY_OP.exec(line)) {
    const span = literalSpan(s, m[1], m[2], m.index, KEY_OP.lastIndex);
    s.first = false;
    if (!span) continue;
    if (span.to > span.from) {
      out.push(line.slice(kept, span.from), "***");
      kept = span.to;
    }
    KEY_OP.lastIndex = span.next;
  }
  if (!out.length) return line;
  out.push(line.slice(kept));
  return out.join("");
}

// The path a `diff --git a/<path> b/<path>` line opens (renames are off).
const DIFF_LINE = "diff --git ";
const diffPath = (line) => line.slice(line.lastIndexOf(" b/") + 3);
// `Bearer <token>`: a token68 value (RFC 7235 — never one that starts with
// `=`, as in `bearer = /^Bearer (.+)$/`) that looks like a credential: a digit
// in it, or 8 characters or more.
const BEARER = /\b(Bearer)[ \t]+([A-Za-z0-9._~+/-]+=*)/gi;
const maskBearer = (match, word, value) => (/\d/.test(value) || value.length >= 8 ? `${word} ***` : match);
// A credential in a URL: the whole userinfo, up to the last `@` before the
// path, so a raw `@` in the password leaks nothing. Bounded (a scheme of at
// most 32 characters, a userinfo of at most 512) so the scan stays linear.
const URL_USERINFO = /([a-z][a-z0-9+.-]{0,31}:\/\/)[^\s/'"`]{1,512}@/gi;

// Secrets masked with `***`: the DATABASE_URL_TEST ones (as the FACTS do), a
// credential in a URL, `Bearer <token>`, and the literal value of an api key,
// secret, token or password — quoted after `=`, `:`, `:=` or `=>`, or bare
// where it is a literal (literalSpan). Line by line: each `diff --git` line
// says whether the lines after it are configuration. A comparison (`==`,
// `=~`) is not an assignment and stays whole; masking twice changes nothing.
export function maskSecrets(text, secrets = []) {
  let config = false;
  return redact(String(text), secrets)
    .replace(URL_USERINFO, "$1***@")
    .replace(BEARER, maskBearer)
    .split("\n")
    .map((line) => {
      if (line.startsWith(DIFF_LINE)) config = !CODE_FILE.test(diffPath(line));
      return maskLine(line, config && !CONFIG_COMMENT.test(line));
    })
    .join("\n")
    .replace(ARROW_SECRET, maskQuoted);
}

// ------------------------------------------------------------- in pieces
//
// A text masked in pieces masks as the whole text only when each piece is
// masked in the context the text before it leaves: the configuration state of
// the last `diff --git` line and — for a piece that starts inside a line —
// what maskLine reads of the line before it (its quotes, a `//`, a `#` comment
// mark at its start, whether it may still be a key line's lead).
// `fragmentContext()` keeps that context in bounded memory, fed the text as it
// goes by. A match across two pieces is the caller's to rule out: the cap of
// test-output cuts a line only where the two sides masked apart give what the
// whole masks to.

// Appended to a text whose line goes on past it: a credential still waiting
// for the `@` that closes it (`postgres://user:…`) masks as if it had come.
const OPEN_END = "@";
// A `diff --git` line is kept by its end: CODE_FILE reads only its path's end.
const DIFF_KEEP = 4096;
const boundDiff = (line) => (line.length > 2 * DIFF_KEEP ? DIFF_LINE + line.slice(-DIFF_KEEP) : line);
// The heads of a line that may still become a key line's lead (KEY_LINE_LEAD,
// then a key), and a character none of them holds.
const LEAD_HEAD = /^[+ -]?[ \t]*(?:#[ \t]*)?(?:(?:export|set|env|arg|declare|local|readonly)[ \t]+|-[ \t]+)?(?:[\w-]+\.)*[\w-]*$/i;
const NOT_LEAD = /[^\w \t.#+-]/;
const QUOTE_OR_ESCAPE = /[\\"'`]/g;
// A word run of a lead is kept by its first 9 characters (no lead word is
// longer) and its last WORD_KEEP (more than the longest key: 64 + 8 + 64).
const WORD_KEEP = 137;
const isWordUnit = (u) => (u >= 48 && u <= 57) || (u >= 65 && u <= 90) || (u >= 97 && u <= 122) || u === 95 || u === 45;
const isBlankUnit = (u) => u === 32 || u === 9;

// A lead head shortened to one that reads the same — a blank run to its first
// 2 characters, a word run to its first 9 and last WORD_KEEP, the dotted
// segments to the last one — so a line of any length keeps a bounded head.
function shortLead(head) {
  const out = [];
  for (let i = 0; i < head.length; ) {
    const u = head.charCodeAt(i);
    let j = i + 1;
    if (isBlankUnit(u)) {
      while (j < head.length && isBlankUnit(head.charCodeAt(j))) j++;
      out.push(head.slice(i, Math.min(j, i + 2)));
    } else if (isWordUnit(u)) {
      while (j < head.length && isWordUnit(head.charCodeAt(j))) j++;
      out.push(j - i > 9 + WORD_KEEP ? head.slice(i, i + 9) + head.slice(j - WORD_KEEP, j) : head.slice(i, j));
    } else out.push(head[i]);
    i = j;
  }
  const s = out.join("");
  let run = s.length;
  while (run > 0 && (isWordUnit(s.charCodeAt(run - 1)) || s[run - 1] === ".")) run--;
  const dot = s.lastIndexOf(".");
  const prev = dot > run ? s.lastIndexOf(".", dot - 1) : -1;
  return prev >= run ? s.slice(0, run) + s.slice(prev + 1) : s;
}

const lineStart = () => ({
  mid: false,
  // The line so far while it is (or may still become) a `diff --git` line, bounded; else null.
  diffHead: "",
  // The line so far, shortened, while it may still be a key line's lead.
  lead: true,
  head: "",
  // Read once the line is no lead: its `#` mark, the quotes seen an odd number
  // of times (and when each was last seen), a `//`, a `/` at its end, a
  // backslash at its end that escapes the next character.
  comment: false,
  odd: { '"': false, "'": false, "`": false },
  seen: { '"': 0, "'": 0, "`": 0 },
  tick: 0,
  slashes: false,
  lastSlash: false,
  skip: false,
});

// The context at the start of a text: no `diff --git` line seen, at a line start.
export function fragmentContext() {
  return contextOf({ diff: null, ...lineStart() });
}

// `feed(text)`: the text read past; `mid()`: inside a line; `clone()`; and
// `mask(text, mask, open)`: `text` masked (by `mask`, maskSecrets by default)
// as in the whole text — `open`: its line goes on past it (OPEN_END appended;
// to compare masks, never to show).
function contextOf(st) {
  const scan = (seg) => {
    if (!st.slashes && ((st.lastSlash && seg[0] === "/") || seg.includes("//"))) st.slashes = true;
    st.lastSlash = seg.endsWith("/");
    QUOTE_OR_ESCAPE.lastIndex = st.skip ? 1 : 0;
    st.skip = false;
    for (let m = QUOTE_OR_ESCAPE.exec(seg); m; m = QUOTE_OR_ESCAPE.exec(seg)) {
      const c = m[0];
      if (c !== "\\") {
        st.odd[c] = !st.odd[c];
        st.seen[c] = ++st.tick;
      } else if (m.index + 1 < seg.length) QUOTE_OR_ESCAPE.lastIndex = m.index + 2;
      else st.skip = true;
    }
  };
  // The line goes on with `seg` (no `\n` in it).
  const grow = (seg) => {
    if (seg === "") return;
    st.mid = true;
    if (st.diffHead !== null) {
      const t = st.diffHead + seg;
      if (t.startsWith(DIFF_LINE)) st.diffHead = boundDiff(t);
      else st.diffHead = DIFF_LINE.startsWith(t) ? t : null;
    }
    if (st.lead) {
      const head = NOT_LEAD.test(seg) ? null : shortLead(st.head + seg);
      if (head !== null && LEAD_HEAD.test(head)) {
        st.head = head;
        st.comment = CONFIG_COMMENT.test(head);
        return;
      }
      st.comment = CONFIG_COMMENT.test(st.head + seg);
      st.lead = false;
      st.head = "";
    }
    scan(seg);
  };
  const endLine = () => {
    if (st.diffHead !== null && st.diffHead.startsWith(DIFF_LINE)) st.diff = boundDiff(st.diffHead);
    Object.assign(st, lineStart());
  };
  // What stands before a piece that starts inside a line: the line itself
  // while it may be a `diff --git` line or a lead (both bounded), else a
  // stand-in no pattern reads into — its `#` mark, a `//`, its open quotes in
  // the order seen, a control character, the backslash it ends in.
  const before = (text) => {
    if (!st.mid) return "";
    if (st.diffHead !== null) return st.diffHead;
    if (st.lead) return st.head;
    const quotes = [...QUOTES]
      .filter((q) => st.odd[q])
      .sort((a, b) => st.seen[a] - st.seen[b])
      .join("");
    const slashes = st.slashes || (st.lastSlash && text.startsWith("/"));
    return `${st.comment ? "#" : ""}${slashes ? "//" : ""}${quotes}\u0001${st.skip ? "\\" : ""}`;
  };
  return {
    mid: () => st.mid,
    clone: () => contextOf({ ...st, odd: { ...st.odd }, seen: { ...st.seen } }),
    feed(text) {
      if (text === "") return;
      const first = text.indexOf("\n");
      if (first === -1) {
        grow(text);
        return;
      }
      grow(text.slice(0, first));
      endLine();
      const last = text.lastIndexOf("\n");
      if (last > first) {
        const at = text.lastIndexOf(`\n${DIFF_LINE}`, last - 1);
        if (at >= first) st.diff = boundDiff(text.slice(at + 1, text.indexOf("\n", at + 1)));
      }
      grow(text.slice(last + 1));
    },
    mask(text, mask = maskSecrets, open = false) {
      const t = open ? text + OPEN_END : text;
      if (t === "") return "";
      const pre = st.diff === null ? "" : `${st.diff}\n`;
      const run = (s) => {
        const out = mask(pre + s);
        return pre === "" ? out : out.slice(out.indexOf("\n") + 1);
      };
      const head = before(t);
      if (head === "") return run(t);
      const out = run(head + t);
      const shown = st.diffHead !== null || st.lead ? run(head) : head;
      // A head the mask changed (a secret of its own): the piece is hidden.
      return out.startsWith(shown) ? out.slice(shown.length) : "***";
    },
  };
}
