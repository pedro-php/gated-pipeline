// pipeline-essentials AC-6 / R-1: the strict read list for a Bash command that names
// the pipeline state directory (.claude/state). Pure helpers, no dependencies beyond
// node:path / node:fs / git: guard-stage.mjs calls `stateReadVerdict(command, cwd, env)`.
//
// jscpd-tests-state-read: sed brackets are read as POSIX (`[[:alpha:]/]`, `[]/]`) in the
// regex of `s` and in addresses; a leading `cd <dir> && ...` sequence is accepted as the
// context of a read (target by realpath, inside the git root); every word resolves
// against the directory the segment runs in; a cwd inside the state names it.
//
// The command is tokenized as a shell does (quotes protect operators; an unbalanced
// quote is a problem), split into segments on `|`, `||`, `&&`, `;`, `&` and newline, and
// every segment must start with a literal verb of the list, with the options each
// verb allows, and carry no construct that can write or run something else.
//
// Where each command runs is followed as a set of directories (see `follow`): a `cd`
// may fail, so the list operators decide which of its outcomes the next command sees.
// Whatever the follower cannot model exactly (a directory changer it does not know, a
// `cd` to a computed place, a CDPATH or HOME the line may set, too many candidates)
// becomes the unknown directory. The unknown directory does not name the state by itself:
// there a word names it by its text or absolute path, and a relative path names it where
// it may be written (a redirection target, an operand of a command that writes its
// operands): fail closed for writes, silent for the commands that run there.

import { resolve, sep } from "node:path";
import { readdirSync, realpathSync, statSync } from "node:fs";
import { spawnSync } from "node:child_process";

const VERBS = new Set(["cat", "head", "tail", "grep", "ls", "wc", "diff", "stat", "sed", "jq", "find"]);
const FIND_VALUED = new Set(["-name", "-path", "-type", "-newer", "-mtime", "-size", "-maxdepth", "-mindepth", "-printf"]);
const FIND_FLAGS = new Set(["-print"]);

// ---- tokenizer ------------------------------------------------------------
// -> { segments: Word[][], seps: string[], problems: string[], words: Word[], stream, dynamic }.
// `seps[k]` is the separator that ends segment k (`&&`, `||`, `|`, `;`, `&` or newline); a
// Word is { value, quoted, chars: [{ c, q, wild }], expands, braces, subs } (`q`: a quoted
// character, `wild`: an unquoted glob character, `expands`: an active `$` or backtick,
// `braces`: an unquoted `{`, `subs`: the scripts of the substitutions it carries). `stream`
// is the token list the follower parses: words, redirection targets, operators, `(`, `)`.
// `dynamic`: the line expands something (`$`, a backtick, a brace).
const ANSI = { n: "\n", t: "\t", r: "\r", a: "\x07", b: "\b", e: "\x1b", E: "\x1b", f: "\f", v: "\v", "\\": "\\", "'": "'", '"': '"', "?": "?" };
// Reserved words after which a command (a `case`) may start.
const RESERVED_WORDS = new Set(["do", "then", "else", "elif", "if", "while", "until", "time"]);

export function tokenize(command) {
  const text = String(command).replace(/^\s+|\s+$/g, "");
  const problems = [];
  const stream = [];
  let dynamic = false;
  const problem = (p) => {
    if (!problems.includes(p)) problems.push(p);
  };
  let i = 0;
  // Here-documents whose body starts at the next newline: { delim, strip, literal, tok }.
  const pending = [];

  // The index that closes a substitution whose body starts at j: the `)` of a `$(` or
  // the next backtick; -1 when it does not close. The body is read as a script: a `#`
  // that starts a word comments to the end of the line, and the `)` that ends a `case`
  // pattern does not close the substitution.
  function closer(j, tick) {
    let depth = 1;
    // open `case`s: { phase: "subject" | "pattern" | "body", fresh, parens }
    const cases = [];
    let wordStart = true;
    let cmdPos = true;
    for (let k = j; k < text.length; k++) {
      const c = text[k];
      const atStart = wordStart;
      wordStart = " \t\n;&|()".includes(c);
      if (c === "\\") {
        k++;
        continue;
      }
      if (tick) {
        if (c === "`") return k;
        continue;
      }
      const top = cases.at(-1);
      if (c === "'") {
        k = text.indexOf("'", k + 1);
        if (k === -1) return -1;
      } else if (c === '"') {
        for (k++; k < text.length && text[k] !== '"'; k++) if (text[k] === "\\") k++;
        if (k >= text.length) return -1;
      } else if (c === "#" && atStart) {
        k = text.indexOf("\n", k);
        if (k === -1) return -1;
        wordStart = true;
        cmdPos = true;
        continue;
      } else if (atStart && /[A-Za-z]/.test(c)) {
        const kw = /^[A-Za-z]+(?=[\s;&|()<>]|$)/.exec(text.slice(k, k + 16))?.[0];
        if (kw === "esac" && top) cases.pop();
        else if (kw === "case" && cmdPos) cases.push({ phase: "subject", fresh: false, parens: 0 });
        else if (kw === "in" && top?.phase === "subject") Object.assign(top, { phase: "pattern", fresh: true });
        if (top?.phase === "pattern" && kw !== "in") top.fresh = false;
        cmdPos = kw !== undefined && RESERVED_WORDS.has(kw);
        if (kw) {
          k += kw.length - 1;
          wordStart = false;
        }
        continue;
      } else if (c === "(") {
        if (top?.phase === "pattern") {
          if (!top.fresh) top.parens++;
          top.fresh = false;
        } else depth++;
      } else if (c === ")") {
        if (top?.phase === "pattern" && top.parens > 0) top.parens--;
        else if (top?.phase === "pattern") top.phase = "body";
        else if (--depth === 0) return k;
      } else if (c === ";" && (text[k + 1] === ";" || text[k + 1] === "&" || text[k + 1] === "|")) {
        if (top?.phase === "body") Object.assign(top, { phase: "pattern", fresh: true, parens: 0 });
        k++;
        if (text[k + 1] === "&") k++;
      } else if (top?.phase === "pattern" && c !== " " && c !== "\t" && c !== "\n") top.fresh = false;
      if (" \t".includes(c)) continue;
      cmdPos = "\n;&|(){!".includes(c);
    }
    return -1;
  }

  function readWord() {
    const from = i;
    const chars = [];
    const subs = [];
    let quoted = false;
    let expands = false;
    let braces = false;
    const push = (c, q, wild = false) => chars.push({ c, q, wild });
    const expansion = (p) => {
      problem(p);
      expands = true;
      dynamic = true;
    };
    // A substitution from text[i] to `end` stays whole in the word; its body is a script.
    const substitution = (body, end, q) => {
      subs.push(text.slice(body, end));
      for (; i <= end; i++) push(text[i], q);
      i = end;
    };
    // A `$(` at text[i]: a command substitution, or an arithmetic expansion `$((…))` that
    // runs only the substitutions it holds; one that does not close runs to the end.
    const dollarParen = () => {
      const end = closer(i + 2, false);
      if (end === -1) {
        problem("an unclosed `$(`");
        subs.push(text.slice(i + 2));
        for (; i < text.length; i++) push(text[i], true);
        i = text.length - 1;
      } else if (text[i + 2] === "(" && text[end - 1] === ")" && closer(i + 3, false) === end - 1) {
        subs.push(...docWord(i + 3, end - 1, false).subs);
        for (; i <= end; i++) push(text[i], true);
        i = end;
      } else substitution(i + 2, end, true);
    };
    for (; i < text.length; i++) {
      let c = text[i];
      if (c === " " || c === "\t" || c === "\n" || "|&;<>()".includes(c)) break;
      if (c === "$" && text[i + 1] === '"') {
        // `$"…"` (a locale-translated string) is read as the double-quoted string
        problem("`$` outside single quotes");
        c = text[++i];
      }
      if (c === "'") {
        quoted = true;
        const end = text.indexOf("'", i + 1);
        for (i++; i < (end === -1 ? text.length : end); i++) push(text[i], true);
        if (end === -1) {
          problem("unbalanced quotes");
          break;
        }
      } else if (c === "$" && text[i + 1] === "'") {
        // ANSI-C quoting: the escapes decode (`$'\x2eclaude'` is `.claude`).
        problem("`$` outside single quotes");
        quoted = true;
        let closed = false;
        for (i += 2; i < text.length; i++) {
          const d = text[i];
          if (d === "'") {
            closed = true;
            break;
          }
          if (d !== "\\" || i + 1 >= text.length) {
            push(d, true);
            continue;
          }
          const e = text[++i];
          const digits = (re, max) => {
            let s = "";
            while (s.length < max && re.test(text[i + 1] ?? "")) s += text[++i];
            return s;
          };
          if (Object.hasOwn(ANSI, e)) push(ANSI[e], true);
          else if (e === "x" || e === "u" || e === "U") {
            const h = digits(/[0-9a-fA-F]/, e === "x" ? 2 : e === "u" ? 4 : 8);
            const n = parseInt(h, 16);
            if (!h) push("\\" + e, true);
            else push(n <= 0x10ffff ? String.fromCodePoint(n) : "\ufffd", true);
          } else if (/[0-7]/.test(e)) push(String.fromCharCode(parseInt(e + digits(/[0-7]/, 2), 8) & 0xff), true);
          else if (e === "c" && i + 1 < text.length) push(String.fromCharCode(text[++i].charCodeAt(0) & 31), true);
          else push("\\" + e, true);
        }
        if (!closed) {
          problem("unbalanced quotes");
          break;
        }
      } else if (c === '"') {
        quoted = true;
        let closed = false;
        for (i++; i < text.length; i++) {
          const d = text[i];
          if (d === '"') {
            closed = true;
            break;
          }
          if (d === "\\" && i + 1 < text.length && '"\\$`\n'.includes(text[i + 1])) {
            // a backslash-newline inside double quotes is removed (a line continuation)
            if (text[++i] !== "\n") push(text[i], true);
          } else if (d === "$" || d === "`") {
            expansion(d === "$" ? "`$` outside single quotes" : "a backtick (command substitution)");
            if (d === "$" && text[i + 1] === "(") {
              dollarParen();
              continue;
            }
            const end = d === "`" ? closer(i + 1, true) : -1;
            if (end !== -1) substitution(i + 1, end, true);
            else push(d, true);
          } else push(d, true);
        }
        if (!closed) {
          problem("unbalanced quotes");
          break;
        }
      } else if (c === "\\") {
        if (text[i + 1] === "\n") {
          i++;
          continue;
        }
        quoted = true;
        if (i + 1 < text.length) push(text[++i], true);
      } else if (c === "`") {
        expansion("a backtick (command substitution)");
        const end = closer(i + 1, true);
        if (end !== -1) substitution(i + 1, end, false);
        else push(c, false);
      } else {
        if (c === "$") expansion("`$` outside single quotes");
        if (c === "$" && text[i + 1] === "(") {
          dollarParen();
          continue;
        }
        if (c === "{" || c === "}") {
          problem("a brace group or expansion");
          dynamic = true;
          if (c === "{") braces = true;
        }
        push(c, false, c === "*" || c === "?" || c === "[" || c === "]");
      }
    }
    return { value: chars.map((x) => x.c).join(""), quoted, chars, expands, braces, subs, raw: text.slice(from, i) };
  }

  // The `)` that ends an arithmetic command `((…))` whose `((` is at j, or -1 when the
  // two parentheses do not close together (then they are two subshells).
  function arithEnd(j) {
    const end = closer(j + 1, false);
    return end !== -1 && text[end - 1] === ")" && closer(j + 2, false) === end - 1 ? end : -1;
  }

  // The body of a here-document, text[from..end): data for the command, never commands;
  // with an unquoted delimiter its `$(…)` and backticks run (as in double quotes).
  function docWord(from, end, literal) {
    const chars = [];
    const subs = [];
    let expands = false;
    const push = (c) => chars.push({ c, q: true, wild: false });
    for (let j = from; j < end; j++) {
      const c = text[j];
      if (literal) push(c);
      else if (c === "\\" && j + 1 < end && "$`\\\n".includes(text[j + 1])) {
        if (text[++j] !== "\n") push(text[j]);
      } else if (c === "$" || c === "`") {
        expands = true;
        dynamic = true;
        const open = c === "`" ? 1 : text[j + 1] === "(" ? 2 : 0;
        const close = open ? closer(j + open, c === "`") : -1;
        if (close === -1 || close >= end) push(c);
        else {
          subs.push(text.slice(j + open, close));
          for (; j <= close; j++) push(text[j]);
          j = close;
        }
      } else push(c);
    }
    return { value: chars.map((x) => x.c).join(""), quoted: true, chars, expands, braces: false, subs, raw: text.slice(from, end) };
  }

  // At the start of a line: the bodies of the here-documents of the line before, up to
  // each delimiter line (tabs stripped for `<<-`); a body with no delimiter runs to the end.
  function bodies() {
    for (const h of pending.splice(0)) {
      const from = i;
      let end = text.length;
      let next = text.length;
      for (let j = i; ; ) {
        const nl = text.indexOf("\n", j);
        const stop = nl === -1 ? text.length : nl;
        const line = text.slice(j, stop);
        if ((h.strip ? line.replace(/^\t+/, "") : line) === h.delim) {
          end = j;
          next = nl === -1 ? text.length : nl + 1;
          break;
        }
        if (nl === -1) break;
        j = nl + 1;
      }
      i = next;
      h.tok.w = docWord(from, end, h.literal);
    }
  }

  // The word a redirection writes to: judged like a word, never an argument of the verb.
  function target(dup) {
    while (text[i] === " " || text[i] === "\t") i++;
    const w = readWord();
    if (!dup || !/^(\d+-?|-)$/.test(w.value)) stream.push({ t: "r", w });
    return w;
  }

  // Parses a redirection whose `>` is at text[i] (fd given, or "" for `&>`/default).
  function redirect(fd) {
    i++; // the `>`
    if (text[i] === "(") {
      problem("a process substitution `>(`");
      return;
    }
    if (text[i] === ">") {
      i++;
      problem("an appending redirection `>>`");
      if (text[i] === "|" || text[i] === "!") i++; // `>>|`, zsh `>>!`
      target(false);
      return;
    }
    if (text[i] === "&") {
      i++;
      if (fd === "2" && /^1(?=$|[\s|&;)<>])/.test(text.slice(i, i + 2))) {
        i++;
        return;
      }
      problem("a descriptor redirection other than `2>&1` (`>&`)");
      target(true);
      return;
    }
    if (text[i] === "|" || text[i] === "!") i++; // `>|`, zsh `>!`
    const w = target(false);
    if (w.value !== "/dev/null") problem(`an output redirection to \`${w.value || "?"}\` (only \`/dev/null\` is allowed)`);
  }

  const op = (v) => stream.push({ t: "op", v });
  while (i < text.length) {
    const c = text[i];
    if (c === " " || c === "\t") {
      i++;
    } else if (c === "\\" && text[i + 1] === "\n") {
      i += 2;
    } else if (c === "\n") {
      i++;
      bodies();
      op("\n");
    } else if (c === ";") {
      i++;
      op(";");
    } else if (c === "|") {
      i++;
      if (text[i] === "|") {
        i++;
        op("||");
      } else {
        if (text[i] === "&") {
          i++;
          problem("`|&`");
        }
        op("|");
      }
    } else if (c === "&" && text[i + 1] === "&") {
      i += 2;
      // a newline after `&&` continues the list (after the bodies of its here-documents)
      while (text[i] === " " || text[i] === "\t" || text[i] === "\n") if (text[i++] === "\n") bodies();
      op("&&");
    } else if (c === "&" && text[i + 1] === ">") {
      i++;
      redirect("");
    } else if (c === "&") {
      i++;
      problem("a background `&`");
      op("&");
    } else if (c === "<") {
      i++;
      problem(text[i] === "(" ? "a process substitution `<(`" : "an input redirection or here-document (`<`, `<<`)");
      if (text[i] === "<" && text[i + 1] === "<") {
        // a here-string `<<<`: its word is data for the command, never a delimiter
        i += 2;
        while (text[i] === " " || text[i] === "\t") i++;
        stream.push({ t: "h", w: readWord() });
      } else if (text[i] === "<") {
        i++;
        const strip = text[i] === "-";
        if (strip) i++;
        while (text[i] === " " || text[i] === "\t") i++;
        const w = readWord();
        const tok = { t: "h", w: null };
        stream.push(tok);
        pending.push({ delim: w.value, strip, literal: w.quoted, tok });
      }
    } else if (c === ">") {
      redirect("");
    } else if (c === "(" && text[i + 1] === "(" && arithEnd(i) !== -1) {
      // an arithmetic command `((…))`: one word that runs only the substitutions it holds
      const end = arithEnd(i);
      problem("an arithmetic command `((`");
      const w = docWord(i + 2, end - 1, false);
      w.raw = w.value = text.slice(i, end + 1);
      w.chars = [...w.value].map((ch) => ({ c: ch, q: true, wild: false }));
      w.arith = true;
      stream.push({ t: "w", w });
      i = end + 1;
    } else if (c === "(" || c === ")") {
      i++;
      problem("a subshell or group `(`");
      stream.push({ t: c });
    } else if (c === "#") {
      // a comment runs to the end of the line; its text is data (it names the state by text)
      problem("a comment `#`");
      const nl = text.indexOf("\n", i);
      const end = nl === -1 ? text.length : nl;
      stream.push({ t: "h", w: docWord(i, end, true) });
      i = end;
    } else {
      const w = readWord();
      if (!w.quoted && /^\d+$/.test(w.value) && text[i] === ">") redirect(w.value);
      else stream.push({ t: "w", w });
    }
  }
  bodies();

  const segments = [[]];
  const seps = [];
  const words = [];
  for (const tk of stream) {
    if (tk.t === "w") {
      segments[segments.length - 1].push(tk.w);
      words.push(tk.w);
    } else if (tk.t === "op") {
      seps.push(tk.v);
      segments.push([]);
    }
  }
  return { segments, seps, problems, words, stream, dynamic };
}

// The list a stream stands for: items { op, pipe } where `op` is the operator before the
// pipeline (`start`, `;`, newline, `&`, `&&`, `||`) and `pipe` its elements, each a command
// { words, redirs } or a subshell { group: items }.
function parse(stream) {
  let pos = 0;
  const list = (inGroup) => {
    const items = [];
    let op = "start";
    let pipe = [];
    let cmd = null;
    const endCmd = () => {
      if (cmd) pipe.push(cmd);
      cmd = null;
    };
    const endPipe = (next) => {
      endCmd();
      items.push({ op, pipe });
      op = next;
      pipe = [];
    };
    while (pos < stream.length) {
      const tk = stream[pos++];
      if (tk.t === "w" || tk.t === "r" || tk.t === "h") {
        cmd ??= { words: [], redirs: [], docs: [] };
        (tk.t === "w" ? cmd.words : tk.t === "r" ? cmd.redirs : cmd.docs).push(tk.w);
      } else if (tk.t === "(") {
        endCmd();
        pipe.push({ group: list(true) });
      } else if (tk.t === ")") {
        if (inGroup) break;
      } else if (tk.v === "|") endCmd();
      else endPipe(tk.v);
    }
    endPipe(null);
    return items;
  };
  return list(false);
}

// ---- globs ------------------------------------------------------------------
// A glob is matched by a linear wildcard matcher (two pointers, one star to go back
// to), never a RegExp built from the word.
const CLASSES = {
  alpha: /\p{L}/u,
  digit: /[0-9]/,
  alnum: /[\p{L}0-9]/u,
  upper: /\p{Lu}/u,
  lower: /\p{Ll}/u,
  space: /\s/,
  blank: /[ \t]/,
  punct: /[!-/:-@[-`{-~]/,
  print: /[^\x00-\x1f\x7f]/,
  graph: /[^\s\x00-\x1f\x7f]/,
  cntrl: /[\x00-\x1f\x7f]/,
  xdigit: /[0-9A-Fa-f]/,
  word: /[\p{L}0-9_]/u,
};

// One path segment of a glob -> tokens: star, any, lit { c }, set { neg, tests }. A
// bracket expression whose `[` does not close is a literal `[`; a `]` first in the set is
// a member; a class it does not know matches any character (fail closed). Where each
// set closes is found in one backward pass, so a long run of `[` or `[:` costs linear time.
function compileGlob(chars) {
  const n = chars.length;
  // classEnd[kind][m]: the first m' >= m where `kind]` (`:]`, `=]`, `.]`) starts, or -1
  const classEnd = {};
  for (const kind of ":=.") {
    const at = new Int32Array(n + 1).fill(-1);
    for (let m = n - 2; m >= 0; m--) at[m] = chars[m].c === kind && chars[m + 1].c === "]" ? m : at[m + 1];
    classEnd[kind] = at;
  }
  // The element of a set at j: { next, test } — a class `[:name:]`, a range `a-z` or a character.
  const element = (j) => {
    const c = chars[j].c;
    if (c === "[" && j + 1 < n && ":=.".includes(chars[j + 1].c)) {
      const kind = chars[j + 1].c;
      const e = classEnd[kind][Math.min(j + 2, n)];
      if (e !== -1) {
        const name = textOf(chars.slice(j + 2, e));
        const re = Object.hasOwn(CLASSES, name) ? CLASSES[name] : null;
        return { next: e + 2, test: kind !== ":" ? (ch) => ch === name : re ? (ch) => re.test(ch) : () => true };
      }
    }
    if (j + 2 < n && chars[j + 1].c === "-" && !(chars[j + 2].c === "]" && chars[j + 2].wild)) {
      const lo = c.codePointAt(0);
      const hi = chars[j + 2].c.codePointAt(0);
      return { next: j + 3, test: (ch) => ch.codePointAt(0) >= lo && ch.codePointAt(0) <= hi };
    }
    return { next: j + 1, test: (ch) => ch === c };
  };
  // closeAt[j]: the `]` that closes a set whose element after the first starts at j, or -1
  const closeAt = new Int32Array(n + 1).fill(-1);
  for (let j = n - 1; j >= 0; j--) closeAt[j] = chars[j].c === "]" && chars[j].wild ? j : closeAt[Math.min(element(j).next, n)];
  // The set whose `[` is just before chars[j]: { end, tok }, or null when it does not close.
  const readSet = (j) => {
    let neg = false;
    if (j < n && (chars[j].c === "!" || chars[j].c === "^")) {
      neg = true;
      j++;
    }
    if (j >= n) return null;
    const end = closeAt[Math.min(element(j).next, n)];
    if (end === -1) return null;
    const tests = [];
    for (let m = j; m < end; ) {
      const el = element(m);
      tests.push(el.test);
      m = el.next;
    }
    return { end, tok: { k: "set", neg, tests } };
  };
  const toks = [];
  for (let k = 0; k < n; k++) {
    const { c, wild } = chars[k];
    if (wild && c === "*") {
      if (toks.at(-1)?.k !== "star") toks.push({ k: "star" });
    } else if (wild && c === "?") toks.push({ k: "any" });
    else if (wild && c === "[") {
      const set = readSet(k + 1);
      if (set) {
        toks.push(set.tok);
        k = set.end;
      } else toks.push({ k: "lit", c });
    } else toks.push({ k: "lit", c });
  }
  return toks;
}

// opts: { dot, nocase } — `dot`: a leading `*`/`?` may match a leading dot (dotglob).
function globMatch(toks, name, opts) {
  if (name.startsWith(".") && !opts.dot && toks.length && (toks[0].k === "star" || toks[0].k === "any")) return false;
  const chars = [...name];
  const hit = (t, ch) => (t.k === "lit" ? t.c === ch : t.tests.some((f) => f(ch)) !== t.neg);
  const one = (t, ch) => t.k === "any" || hit(t, ch) || (opts.nocase && (hit(t, ch.toLowerCase()) || hit(t, ch.toUpperCase())));
  let p = 0;
  let s = 0;
  let star = -1;
  let mark = 0;
  while (s < chars.length) {
    if (p < toks.length && toks[p].k === "star") {
      star = p++;
      mark = s;
    } else if (p < toks.length && one(toks[p], chars[s])) {
      p++;
      s++;
    } else if (star !== -1) {
      p = star + 1;
      s = ++mark;
    } else return false;
  }
  while (p < toks.length && toks[p].k === "star") p++;
  return p === toks.length;
}

// ---- bounds -----------------------------------------------------------------
// `paths`: the matches of one glob (an entry that is no link costs no lookup, so a big
// directory is listed whole); the listings, the lookups and the nesting bound the rest.
const LIMITS = { dirs: 64, paths: 100000, readdirs: 2000, syscalls: 50000, depth: 4, variants: 256 };

class Overflow extends Error {}
const overflow = (what, n) => new Overflow(`a command with more ${what} than can be followed (over ${n}): it cannot be shown to stay out of the state`);

// The brace group whose `{` is chars[a]: { b, alts } (alts: char lists) or { b, range:
// [lo, hi] } for a letter sequence; null when chars[a] opens no group. A numeric
// sequence stands for one digit: no digit is part of `.claude` or `state`.
function braceGroup(chars, a) {
  if (chars[a].q || chars[a].c !== "{" || (a > 0 && chars[a - 1].c === "$" && !chars[a - 1].q)) return null;
  let depth = 0;
  let b = -1;
  const commas = [];
  for (let k = a; k < chars.length; k++) {
    const x = chars[k];
    if (x.q) continue;
    if (x.c === "{") depth++;
    else if (x.c === "}" && --depth === 0) {
      b = k;
      break;
    } else if (x.c === "," && depth === 1) commas.push(k);
  }
  if (b === -1) return null;
  if (commas.length) {
    const alts = [];
    let from = a + 1;
    for (const c of [...commas, b]) {
      alts.push(chars.slice(from, c));
      from = c + 1;
    }
    return { b, alts };
  }
  const body = chars
    .slice(a + 1, b)
    .map((x) => x.c)
    .join("");
  if (/^[-+]?\d+\.\.[-+]?\d+(\.\.[-+]?\d+)?$/.test(body)) return { b, alts: [[{ c: "0", q: true, wild: false }]] };
  const letters = /^(.)\.\.(.)(\.\.[-+]?\d+)?$/u.exec(body);
  if (!letters) return null;
  return { b, range: [letters[1].codePointAt(0), letters[2].codePointAt(0)].sort((x, y) => x - y) };
}

// The brace expansions of a word, as char lists (`{.claude,x}/state` is two words).
function braceVariants(chars, out = []) {
  for (let a = 0; a < chars.length; a++) {
    const g = braceGroup(chars, a);
    if (!g) continue;
    let alts = g.alts;
    if (g.range) {
      const [lo, hi] = g.range;
      if (hi - lo >= LIMITS.variants) throw overflow("brace expansions", LIMITS.variants);
      alts = [];
      for (let n = lo; n <= hi; n++) alts.push([{ c: String.fromCodePoint(n), q: true, wild: false }]);
    }
    for (const alt of alts) braceVariants([...chars.slice(0, a), ...alt, ...chars.slice(g.b + 1)], out);
    return out;
  }
  out.push(chars);
  if (out.length > LIMITS.variants) throw overflow("brace expansions", LIMITS.variants);
  return out;
}

// Whether a brace expansion of `chars` may hold the text `needle`, without listing the
// expansions: a substring automaton (its state: the longest prefix of `needle` just
// read) run over every alternative of every group.
function mayHold(chars, needle) {
  const step = (q, c) => {
    if (q === needle.length) return q;
    const s = needle.slice(0, q) + c;
    for (let k = Math.min(s.length, needle.length); k > 0; k--) if (s.endsWith(needle.slice(0, k))) return k;
    return 0;
  };
  const run = (cs, start) => {
    let states = start;
    for (let a = 0; a < cs.length; a++) {
      const g = braceGroup(cs, a);
      if (!g) {
        states = new Set([...states].map((q) => step(q, cs[a].c)));
        continue;
      }
      const next = new Set();
      if (g.range) {
        // a character outside `needle` acts as any other: one stands for them all
        const [lo, hi] = g.range;
        const inRange = (c) => c.codePointAt(0) >= lo && c.codePointAt(0) <= hi;
        const picks = [...new Set([...needle].filter(inRange))];
        if (hi - lo + 1 > picks.length) picks.push("\u0000");
        for (const c of picks) for (const q of states) next.add(step(q, c));
      } else for (const alt of g.alts) for (const q of run(alt, states)) next.add(q);
      states = next;
      a = g.b;
    }
    return states;
  };
  return run(chars, new Set([0])).has(needle.length);
}

// ---- naming the state directory -------------------------------------------
const NAMES_TEXT = /\.claude\/state/;
const norm = (p) => p.replace(/\/+/g, "/").replace(/(^|\/)(\.\/)+/g, "$1");
const textOf = (chars) => chars.map((x) => x.c).join("");
const inStatePath = (p) => p.split("/").some((x, k, a) => x === ".claude" && a[k + 1] === "state");
const join2 = (a, b) => (a.endsWith("/") ? a + b : a + "/" + b);

function splitSlash(chars) {
  const parts = [[]];
  for (const x of chars) {
    if (x.c === "/") parts.push([]);
    else parts[parts.length - 1].push(x);
  }
  return parts;
}

function realOrNull(p) {
  try {
    return realpathSync(p);
  } catch {
    return null;
  }
}

// ---- where each command runs ----------------------------------------------------
const UNKNOWN = "\u0000unknown";
const RESERVED = new Set(["!", "{", "}", "if", "then", "else", "elif", "fi", "do", "done", "while", "until", "time", "esac", "coproc"]);
const PRECOMMANDS = new Set(["builtin", "command", "nocorrect", "noglob"]);
const UNORDERED = new Set(["for", "while", "until", "select", "case", "function", "coproc", "trap", "repeat", "foreach"]);
const LOSERS = new Set(["popd", "source", ".", "alias"]);
const DIR_WORDS = new Set(["cd", "chdir", "pushd", "popd"]);
const ASSIGNERS = new Set(["declare", "typeset", "local", "export", "readonly", "read", "mapfile", "readarray", "getopts", "printf", "let", "vared"]);
const OPT_SETTERS = new Set(["shopt", "setopt", "unsetopt", "set", "emulate"]);
const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh", "mksh", "ash", "yash"]);
// Commands that touch no file: a computed word of theirs is no path.
const INERT = new Set(["pwd", "echo", "printf", "true", "false", ":", "test", "[", "[[", "basename", "dirname"]);
// Commands that at most read (guard-stage's plain readers, and `cd`): run with no
// redirection in an unknown directory, they cannot write the state (AC-14.k of
// round2-lock: `cd $D && ls` is not a command on the state).
const HARMLESS = new Set([...INERT, "cat", "grep", "ls", "head", "tail", "wc", "diff", "stat", "cd", "chdir"]);
// oh-my-zsh, which the Bash tool's zsh loads: `-` (`cd -`), `1`…`9` (`cd -N`), `...`
// (`cd ../..`), `take`/`mkcd` (make a directory and enter it), `po`/`pu`, zoxide, autojump.
const ALIAS_CHANGERS = /^(-|[1-9]|\.{3,}|take[a-z]*|mkcd|po|pu|z|zi|j)$/;
// Commands that write or delete the paths they are given: in a directory the follower
// cannot know, a relative operand of theirs may be in the state.
const WRITERS = new Set(["rm", "rmdir", "unlink", "shred", "mv", "cp", "ln", "install", "rsync", "touch", "mkdir", "mkfifo", "mknod", "tee", "truncate", "dd", "chmod", "chown", "chgrp", "chattr", "setfacl", "tar", "unzip", "patch", "split", "csplit"]);
// Commands that run in a directory they are given (`env -C <dir> <command>`).
const CHDIR_WRAPPERS = { env: { chdir: ["-C", "--chdir"], valued: ["-u", "--unset", "-S", "--split-string"] }, sudo: { chdir: ["-D", "--chdir"], valued: ["-u", "-g", "-h", "-p", "-r", "-t", "-U", "-T", "-C", "--user", "--group", "--host", "--prompt", "--role", "--type", "--other-user", "--command-timeout", "--close-from"] } };

// Commands that run the command in their arguments (`xargs rm`, `sudo rm`).
const WRAPPERS = new Set(["xargs", "sudo", "doas", "env", "nice", "nohup", "time", "timeout", "exec", "stdbuf", "ionice", "chrt", "taskset", "flock", "strace", "ltrace", "busybox", "parallel", "watch", "unbuffer", "fakeroot", "setsid"]);
const baseName = (w) => w.value.split("/").pop();

// Whether a command may write or delete the paths it is given.
function writes(sh) {
  const h = sh.head;
  if (!h) return false;
  if (h.expands || h.braces) return true;
  const name = baseName(h);
  if (WRITERS.has(name)) return true;
  if (name === "sed" || name === "perl") return sh.args.some((a) => /^-[A-Za-z]*i/.test(a.value) || a.value.startsWith("--in-place"));
  if (name === "find") return sh.args.some((a) => /^-(delete|exec|execdir|ok|okdir|fprint0?|fprintf|fls)$/.test(a.value));
  if (WRAPPERS.has(name)) return sh.args.some((a) => a.expands || a.braces || WRITERS.has(baseName(a)) || ["sed", "perl", "find"].includes(baseName(a)));
  return false;
}

// The part of a word that may be a path: an operand, or the value of `--opt=value`;
// null for a plain option.
function operandOf(w) {
  if (!/^-/.test(w.value) || w.value === "-") return w;
  const eq = w.value.indexOf("=");
  if (eq === -1 || eq === w.value.length - 1) return null;
  return { ...w, value: w.value.slice(eq + 1), chars: w.chars.slice(eq + 1) };
}

// A tilde prefix the follower cannot read (`~-`, `~1`, `~user`, `~` with no HOME): the
// word is a path from a directory it cannot know.
function unknownTilde(w, home) {
  if (!w.chars.length || w.chars[0].c !== "~" || w.chars[0].q) return false;
  const cut = w.value.indexOf("/");
  const pre = cut === -1 ? w.value : w.value.slice(0, cut);
  return !(pre === "~+" || (pre === "~" && home !== null));
}

// `env -C <dir> <command>`, `sudo -D <dir> <command>`: { dir, rest } or null.
function chdirWrapped(sh) {
  const h = sh.head;
  const spec = h && !h.quoted && Object.hasOwn(CHDIR_WRAPPERS, baseName(h)) ? CHDIR_WRAPPERS[baseName(h)] : null;
  if (!spec) return null;
  const args = sh.args;
  const tail = (w, n) => ({ ...w, value: w.value.slice(n), chars: w.chars.slice(n) });
  let dir = null;
  let k = 0;
  for (; k < args.length; k++) {
    const v = args[k].value;
    if (v === "--") {
      k++;
      break;
    }
    if (!v.startsWith("-") || v === "-") break;
    const long = spec.chdir.find((o) => o.startsWith("--") && v.startsWith(o + "="));
    const short = spec.chdir.find((o) => !o.startsWith("--") && new RegExp(`^-[A-Za-z0-9]*${o[1]}`).test(v));
    if (long) dir = tail(args[k], long.length + 1);
    else if (spec.chdir.includes(v)) dir = args[++k] ?? null;
    else if (short && !v.startsWith("--")) {
      const at = v.indexOf(short[1]) + 1;
      dir = at < v.length ? tail(args[k], at) : (args[++k] ?? null);
    } else if (spec.valued.includes(v)) k++;
  }
  while (k < args.length && isAssign(args[k])) k++;
  return dir && k < args.length ? { dir, rest: args.slice(k) } : null;
}

const isAssign = (w) => {
  const m = /^[A-Za-z_][A-Za-z0-9_]*(\[[^\]]*\])?\+?=/.exec(w.value);
  return m !== null && w.chars.slice(0, m[0].length).every((x) => !x.q);
};

// The command a word list runs: reserved words, prefix assignments and precommand
// modifiers (`builtin`, `command`) are skipped; `!` negates.
function shape(words) {
  let k = 0;
  let negated = false;
  let assigns = false;
  while (k < words.length) {
    const w = words[k];
    if (!w.quoted && RESERVED.has(w.value)) {
      if (w.value === "!") negated = !negated;
      k++;
    } else if (isAssign(w)) {
      assigns = true;
      k++;
    } else if (PRECOMMANDS.has(w.value)) {
      k++;
      while (k < words.length && /^-./.test(words[k].value)) k++;
    } else break;
  }
  return { negated, assigns, head: words[k] ?? null, args: words.slice(k + 1) };
}

// How a command may move the shell: "cd", "eval" (a literal script run here), "lose"
// (a directory changer that cannot be followed), "autocd" (a lone directory name, zsh
// AUTO_CD) or null.
function changer(cmd, sh) {
  const h = sh.head;
  if (!h || h.arith) return null;
  if (h.value === "cd" || h.value === "chdir") return "cd";
  // `pushd <dir>` moves like `cd <dir>`; any other form (`-n`, `+N`, a swap) is not followed
  if (h.value === "pushd") return sh.args.length === 1 && !/^[-+]/.test(sh.args[0].value) ? "cd" : "lose";
  if (h.value === "eval") return sh.args.some((a) => a.expands || a.braces) ? "lose" : "eval";
  if (LOSERS.has(h.value) || h.expands || h.braces) return "lose";
  // the aliases and functions of the user's zsh that move the shell (`-` is `cd -`)
  if (!h.quoted && ALIAS_CHANGERS.test(h.value)) return "lose";
  // a command that may run its argument (`xargs cd`, `env cd`)
  if (!HARMLESS.has(h.value) && sh.args.some((a) => DIR_WORDS.has(a.value))) return "lose";
  if (!sh.args.length && !cmd.redirs.length) return "autocd";
  return null;
}

// Scripts a command runs in a child shell: its substitutions and `sh -c <script>`.
function childScripts(cmd) {
  const out = [];
  for (const w of [...cmd.words, ...cmd.redirs, ...cmd.docs]) out.push(...w.subs);
  const ws = cmd.words;
  const shell = ws.findIndex((w) => SHELLS.has(w.value.split("/").pop()));
  if (shell === -1) return out;
  const flag = ws.findIndex((w, k) => k > shell && /^-[A-Za-z]*c[A-Za-z]*$/.test(w.value));
  if (flag === -1) return out;
  let m = flag + 1;
  while (m < ws.length && /^[-+]./.test(ws[m].value)) m++;
  if (m < ws.length && !ws[m].expands && !ws[m].braces) out.push(ws[m].value);
  return out;
}

class Named {
  constructor(why, at) {
    this.why = why;
    this.at = at;
  }
}

// Throws Named when a command of the line names the state, from any directory it may
// run in; Overflow past a bound. The sets hold absolute paths, lexical and physical
// (a `..` after a link goes up from its target), and UNKNOWN.
function follow(command, tk, startDirs, env) {
  const budget = { readdirs: 0, syscalls: 0 };
  const listCache = new Map();
  const realCache = new Map();
  const variantCache = new WeakMap();
  const lineWords = [...tk.words, ...tk.stream.filter((x) => x.t === "r").map((x) => x.w)];
  const bashopts = String(env.BASHOPTS ?? "");
  const taint = {
    cdpath: false,
    home: false,
    cdable: bashopts.includes("cdable_vars"),
    dot: bashopts.includes("dotglob") || Boolean(env.GLOBIGNORE),
    nocase: bashopts.includes("nocaseglob"),
  };
  const cdpathEntries = env.CDPATH ? String(env.CDPATH).split(":") : [];
  let lostAt = null;

  const named = (why) => new Named(why, lostAt);
  const union = (a, b) => {
    const s = new Set(a);
    for (const x of b) s.add(x);
    if (s.size > LIMITS.dirs) throw overflow("directories", LIMITS.dirs);
    return s;
  };
  const lost = (cmd) => {
    lostAt ??= cmd.words
      .map((w) => w.raw)
      .join(" ")
      .slice(0, 80);
    return [UNKNOWN];
  };

  // What the line may set without the follower seeing it: CDPATH, HOME, the options of
  // cd and of globs, by name (in any word) or by a name it computes.
  function absorb(text, words, tree) {
    const flat = [text, ...words.map((w) => w.value)].join("\n");
    const squashed = flat.toLowerCase().replace(/_/g, "");
    if (/cdpath/i.test(flat)) taint.cdpath = true;
    if (/HOME/.test(flat)) taint.home = true;
    if (squashed.includes("cdablevars")) taint.cdable = true;
    if (/dotglob|globdots|globignore/.test(squashed)) taint.dot = true;
    if (squashed.includes("caseglob")) taint.nocase = true;
    const visit = (items) => {
      for (const { pipe } of items)
        for (const el of pipe) {
          if (el.group) {
            visit(el.group);
            continue;
          }
          const sh = shape(el.words);
          const h = sh.head?.value;
          const computed = (a) => {
            const eq = a.value.indexOf("=");
            return /[$`{]/.test(eq === -1 ? a.value : a.value.slice(0, eq)) && (a.expands || a.braces);
          };
          if (ASSIGNERS.has(h) && sh.args.some(computed)) Object.assign(taint, { cdpath: true, home: true, cdable: true, dot: true, nocase: true });
          if (OPT_SETTERS.has(h) && sh.args.some((a) => a.expands || a.braces)) Object.assign(taint, { cdable: true, dot: true, nocase: true });
        }
    };
    visit(tree);
  }

  const home = () => (taint.home || typeof env.HOME !== "string" || !env.HOME ? null : env.HOME);

  function spend() {
    if (++budget.syscalls > LIMITS.syscalls) throw overflow("path lookups", LIMITS.syscalls);
  }

  // The kernel's resolution of a path string (links, then `..`), up to the deepest
  // ancestor that exists; the rest is joined as written.
  function physical(p) {
    if (realCache.has(p)) return realCache.get(p);
    let head = p;
    const tail = [];
    let out;
    for (;;) {
      spend();
      try {
        out = resolve(realpathSync.native(head), ...tail);
        break;
      } catch {
        const cut = head.lastIndexOf("/");
        if (cut === -1 || head === "/") {
          out = resolve(p);
          break;
        }
        tail.unshift(head.slice(cut + 1));
        head = cut === 0 ? "/" : head.slice(0, cut);
      }
    }
    realCache.set(p, out);
    return out;
  }

  function listDir(p) {
    if (listCache.has(p)) return listCache.get(p);
    if (++budget.readdirs > LIMITS.readdirs) throw overflow("directory listings", LIMITS.readdirs);
    let names = [];
    try {
      const entries = readdirSync(p, { withFileTypes: true });
      names = entries.map((e) => e.name);
      // an entry that is no link is where its directory is: no lookup of its own
      const real = physical(p);
      for (const e of entries) if (!e.isSymbolicLink()) realCache.set(join2(p, e.name), join2(real, e.name));
    } catch (e) {
      if (e instanceof Overflow) throw e;
      names = [];
    }
    listCache.set(p, names);
    return names;
  }

  function isDirectory(p) {
    spend();
    try {
      return statSync(p).isDirectory();
    } catch {
      return false;
    }
  }

  // The paths a word stands for from `dir`: itself, or every disk match of its glob
  // parts (a pattern that matches nothing stays as written, as bash keeps it, unless
  // `literal` is false). null when a tilde prefix cannot be read.
  function pathsOf(dir, chars, literal = true) {
    let lead = chars;
    let base = dir;
    if (lead.length && lead[0].c === "~" && !lead[0].q) {
      const cut = lead.findIndex((x) => x.c === "/");
      const pre = textOf(cut === -1 ? lead : lead.slice(0, cut));
      if (pre === "~" && home() !== null) base = home();
      else if (pre !== "~+") return null;
      lead = cut === -1 ? [] : lead.slice(cut + 1);
    } else if (lead.length && lead[0].c === "/") base = "/";
    let paths = [base];
    for (const part of splitSlash(lead)) {
      if (!part.length) continue;
      if (!part.some((x) => x.wild)) {
        const name = textOf(part);
        paths = paths.map((p) => join2(p, name));
        continue;
      }
      const toks = compileGlob(part);
      const next = [];
      for (const p of paths)
        for (const n of listDir(p))
          if (globMatch(toks, n, taint)) {
            next.push(join2(p, n));
            if (next.length > LIMITS.paths) throw overflow("glob matches", LIMITS.paths);
          }
      paths = next;
      if (!paths.length) break;
    }
    if (!paths.length && literal) return [join2(base, textOf(lead))];
    return paths;
  }

  const inState = (p) => inStatePath(resolve(p)) || inStatePath(physical(p));
  const segMatch = (part, name) => (part.some((x) => x.wild) ? globMatch(compileGlob(part), name, taint) : textOf(part) === name);
  // A glob that can match `.claude` followed by `state`, whatever the disk holds.
  function globPairs(chars) {
    if (!chars.some((x) => x.wild)) return false;
    const parts = splitSlash(chars);
    for (let k = 0; k + 1 < parts.length; k++)
      if (parts[k].length && parts[k + 1].length && segMatch(parts[k], ".claude") && segMatch(parts[k + 1], "state")) return true;
    return false;
  }

  function variants(w) {
    if (!w.braces) return [w.chars];
    if (!variantCache.has(w)) variantCache.set(w, braceVariants(w.chars));
    return variantCache.get(w);
  }

  // A word names the state wherever it runs: by its text or by a glob of it.
  function namesText(w) {
    for (const chars of variants(w)) {
      if (NAMES_TEXT.test(norm(textOf(chars)))) return true;
      const eq = chars.findIndex((x) => x.c === "=");
      if (eq !== -1 && NAMES_TEXT.test(norm(textOf(chars.slice(eq + 1))))) return true;
      if (globPairs(chars)) return true;
    }
    return false;
  }

  // A word names the state from `dir`: by its text, or by the path it resolves to (also
  // the part after `=`, and the file of an attached option `-o<file>`).
  function namesWord(w, dir) {
    if (namesText(w)) return true;
    for (const chars of variants(w)) {
      const value = norm(textOf(chars));
      const eq = chars.findIndex((x) => x.c === "=");
      const forms = [chars];
      if (eq !== -1) forms.push(chars.slice(eq + 1));
      if (/^-[A-Za-z]./.test(value)) forms.push(chars.slice(2));
      for (const form of forms) for (const p of pathsOf(dir, form) ?? []) if (inState(p)) return true;
    }
    return false;
  }

  // A command names the state from any directory it may run in. In the unknown one (or
  // from a tilde it cannot read) a word names it by its text or its absolute path, and a
  // relative path names it only where it may be written: a redirection target, an operand
  // of a command that writes its operands. A command with a word the line computes may get
  // any word the line writes (`S=state; rm -r $S`). A command that touches no file and
  // makes more brace expansions than can be listed names the state only if one may hold
  // the text `state`.
  function judge(cmd, dirs) {
    const sh = shape(cmd.words);
    const plain = (set) => sh.head !== null && !cmd.redirs.length && !sh.head.expands && !sh.head.braces && set.has(sh.head.value);
    const inert = plain(INERT);
    const ws = [...cmd.words, ...cmd.redirs];
    const bounded = (w, f) => {
      try {
        return f();
      } catch (e) {
        if (e instanceof Overflow && inert && !w.chars.some((x) => x.wild) && !mayHold(w.chars, "state")) return false;
        throw e;
      }
    };
    // a here-document body is data: it names the state by its text only
    for (const w of cmd.docs) if (namesText(w)) throw named("word");
    const dyn = !inert && [...ws, ...cmd.docs].some((w) => w.expands);
    const blind = [...cmd.redirs, ...(writes(sh) ? sh.args.map(operandOf).filter(Boolean) : [])];
    for (const d of dirs) {
      if (d === UNKNOWN) {
        for (const w of ws) if (bounded(w, () => namesText(w) || (/^[/~]/.test(w.value) && namesWord(w, "/")))) throw named("word");
        if (blind.some((w) => !w.value.startsWith("/") && (w.value[0] !== "~" || unknownTilde(w, home())))) throw named("unknown");
        continue;
      }
      if (inStatePath(d)) throw named("word");
      for (const w of ws) if (bounded(w, () => namesWord(w, d))) throw named("word");
      if (blind.some((w) => unknownTilde(w, home()))) throw named("word");
      if (dyn) for (const w of lineWords) if (!w.expands && namesWord(w, d)) throw named("word");
    }
    // `env -C <dir> <command>`: the command runs in <dir>
    const wrapped = chdirWrapped(sh);
    if (wrapped) {
      const inner = { words: wrapped.rest, redirs: [], docs: [] };
      let into = new Set();
      for (const d of dirs) into = union(into, cdTargets(inner, { args: [wrapped.dir] }, d));
      judge(inner, into);
    }
  }

  // Where `cd <args>` may land from `d` (it may also fail and stay: the caller's).
  function cdTargets(cmd, sh, d) {
    if (d === UNKNOWN) return [UNKNOWN];
    const args = sh.args;
    let k = 0;
    for (; k < args.length; k++) {
      const v = args[k].value;
      if (args[k].expands || args[k].braces) return lost(cmd);
      if (v === "--") {
        k++;
        break;
      }
      if (v.length < 2 || v[0] !== "-") break;
      if (!/^-[PLe@qs]+$/.test(v)) return lost(cmd);
    }
    const ops = args.slice(k);
    if (ops.length > 1 || ops.some((o) => o.expands || o.braces)) return lost(cmd);
    const out = [];
    const add = (str) => out.push(resolve(str), physical(str));
    if (!ops.length) {
      if (home() === null) return lost(cmd);
      add(home());
      return out;
    }
    const w = ops[0];
    const v = w.value;
    if (v === "") return [d];
    if (v === "-" || /^[+-]\d+$/.test(v)) return lost(cmd);
    const tilde = v[0] === "~" && !w.chars[0].q;
    if (w.chars.some((x) => x.wild)) {
      if (cdpathEntries.length || taint.cdpath || taint.cdable) return lost(cmd);
      const m = pathsOf(d, w.chars, false) ?? [];
      if (m.length !== 1) return lost(cmd);
      add(m[0]);
    } else if (tilde) {
      const p = pathsOf(d, w.chars);
      if (!p) return lost(cmd);
      add(p[0]);
    } else if (v[0] === "/") add(v);
    else {
      const dotted = v === "." || v === ".." || v.startsWith("./") || v.startsWith("../");
      if (!dotted && (taint.cdpath || taint.cdable)) return lost(cmd);
      if (!dotted) for (const e of cdpathEntries) add(join2(e.startsWith("/") ? e : join2(d, e || "."), v));
      add(join2(d, v));
    }
    return out;
  }

  function autoTargets(sh, d) {
    const v = sh.head.value;
    if (d === UNKNOWN || !v || v.startsWith("-")) return [];
    const str = v.startsWith("/") ? v : join2(d, v);
    return isDirectory(str) ? [resolve(str), physical(str)] : [];
  }

  function moves(cmd, sh, kind, dirs) {
    let s = new Set();
    for (const d of dirs) s = union(s, kind === "cd" ? cdTargets(cmd, sh, d) : autoTargets(sh, d));
    return s;
  }

  // A script nested deeper than the bound, with every script inside it: not followed, so
  // each of its commands runs in the unknown directory and is judged there (the depth is
  // no refusal by itself), one script after another within a budget of text read.
  function flat(script) {
    lostAt ??= "a script nested too deep";
    const queue = [script];
    let read = 0;
    const each = (items) => {
      for (const { pipe } of items)
        for (const el of pipe) {
          if (el.group) {
            each(el.group);
            continue;
          }
          judge(el, [UNKNOWN]);
          queue.push(...childScripts(el));
          const sh = shape(el.words);
          if (changer(el, sh) === "eval") queue.push(sh.args.map((a) => a.value).join(" "));
          const action = sh.head?.value === "trap" && sh.args.find((a) => !a.value.startsWith("-"));
          if (action) queue.push(action.value);
        }
    };
    while (queue.length) {
      const s = queue.pop();
      read += s.length;
      if (read > LIMITS.paths) throw overflow("text in nested scripts", LIMITS.paths);
      const t = tokenize(s);
      lineWords.push(...t.words);
      const tree = parse(t.stream);
      absorb(s, t.words, tree);
      each(tree);
    }
  }

  // A script of its own (a substitution, `sh -c`, `eval`): followed from `dirs`. `eval`
  // runs in the shell, so its moves are the command's.
  function nested(script, dirs, depth) {
    if (depth + 1 > LIMITS.depth) {
      flat(script);
      return { s: new Set([UNKNOWN]), f: new Set([UNKNOWN]) };
    }
    const t = tokenize(script);
    lineWords.push(...t.words);
    const tree = parse(t.stream);
    absorb(script, t.words, tree);
    if (isUnordered(t)) {
      const all = fixpoint(tree, dirs, depth + 1);
      return { s: all, f: all };
    }
    const { S, F } = runList(tree, dirs, depth + 1);
    return { s: S, f: F };
  }

  function runCmd(cmd, R, depth) {
    judge(cmd, R);
    for (const script of childScripts(cmd)) nested(script, R, depth);
    const sh = shape(cmd.words);
    const kind = changer(cmd, sh);
    let res = null;
    if (kind === "eval") res = nested(sh.args.map((a) => a.value).join(" "), R, depth);
    else if (kind === "lose") {
      lost(cmd);
      const all = union(R, [UNKNOWN]);
      res = { s: all, f: all };
    } else if (kind === "cd") res = { s: moves(cmd, sh, kind, R), f: R };
    else if (kind === "autocd") {
      const t = moves(cmd, sh, kind, R);
      if (t.size) res = { s: union(R, t), f: R };
    }
    if (res && sh.negated) {
      const all = union(res.s, res.f);
      res = { s: all, f: all };
    }
    return res;
  }

  // A pipeline from `R`: one command moves the shell; in a pipeline of several (each a
  // child, but zsh runs the last in the shell) every move is kept, with `R`.
  function runPipe(pipe, R, depth) {
    if (!pipe.length) return { s: R, f: R };
    let moved = new Set();
    let single = null;
    for (const el of pipe) {
      if (el.group) {
        runList(el.group, R, depth);
        continue;
      }
      const res = runCmd(el, R, depth);
      if (pipe.length === 1) single = res;
      else if (res) moved = union(moved, union(res.s, res.f));
    }
    if (pipe.length === 1) return single ?? { s: R, f: R };
    const all = union(R, moved);
    return { s: all, f: all };
  }

  // An and-or list: S where the last pipeline may have succeeded, F where it may have
  // failed; `&&` runs the next in S, `||` in F, any other separator in both.
  function runList(items, start, depth) {
    let S = new Set(start);
    let F = new Set();
    for (const { op, pipe } of items) {
      const R = op === "&&" ? S : op === "||" ? F : union(S, F);
      const { s, f } = runPipe(pipe, R, depth);
      if (op === "&&") {
        S = s;
        F = union(F, f);
      } else if (op === "||") {
        S = union(S, s);
        F = f;
      } else {
        S = s;
        F = f;
      }
    }
    return { S, F };
  }

  // Every command of a list, with the scripts that run in the shell (`eval`, `trap`) or
  // in a child of it, for a line that may run out of written order.
  function collect(items, out, depth) {
    for (const { pipe } of items)
      for (const el of pipe) {
        if (el.group) {
          collect(el.group, out, depth);
          continue;
        }
        const sh = shape(el.words);
        let kind = changer(el, sh);
        const scripts = childScripts(el);
        if (kind === "eval") scripts.push(sh.args.map((a) => a.value).join(" "));
        if (sh.head?.value === "trap") {
          const action = sh.args.find((a) => !a.value.startsWith("-"));
          if (action && (action.expands || action.braces)) kind = "lose";
          else if (action) scripts.push(action.value);
        }
        // past the depth bound, a script that runs in the shell leaves it anywhere
        const deep = depth + 1 > LIMITS.depth;
        out.push({ cmd: el, sh, kind: deep && kind === "eval" ? "lose" : kind });
        for (const script of scripts) {
          if (deep) {
            if (sh.head?.value === "trap") out.push({ cmd: el, sh, kind: "lose" });
            flat(script);
            continue;
          }
          const t = tokenize(script);
          lineWords.push(...t.words);
          const tree = parse(t.stream);
          absorb(script, t.words, tree);
          collect(tree, out, depth + 1);
        }
      }
  }

  // A line with a loop, a function, a trap or a `case`: any command may run after any
  // other, so every one is judged in every directory the line may reach. Each round
  // judges the directories it found before growing the set, so a line that names the
  // state says so before the set outgrows its bound. A loop that keeps moving (`cd docs`
  // again and again) reaches more directories than the bound: past it the line runs in a
  // directory the follower cannot know, judged as such, not refused for the count alone.
  function fixpoint(items, start, depth) {
    const cmds = [];
    collect(items, cmds, depth);
    let all = new Set(start);
    const judged = new Set();
    let widened = false;
    for (let grew = true; grew; ) {
      const fresh = [...all].filter((d) => !judged.has(d));
      for (const d of fresh) judged.add(d);
      for (const { cmd } of cmds) judge(cmd, fresh);
      grew = false;
      if (widened) return new Set([UNKNOWN]);
      for (const { cmd, sh, kind } of cmds) {
        if (kind !== "cd" && kind !== "autocd" && kind !== "lose") continue;
        let next;
        try {
          next = kind === "lose" ? union(all, lost(cmd)) : union(all, moves(cmd, sh, kind, all));
        } catch (e) {
          if (!(e instanceof Overflow && e.message === overflow("directories", LIMITS.dirs).message)) throw e;
          // the directories found so far are judged next round, then the unknown one
          widened = true;
          all = new Set([...all].filter((d) => !judged.has(d)).concat(lost(cmd)));
          grew = true;
          break;
        }
        if (next.size > all.size) grew = true;
        all = next;
      }
    }
    return all;
  }

  const tree = parse(tk.stream);
  absorb(command, tk.words, tree);
  if (isUnordered(tk)) fixpoint(tree, startDirs, 0);
  else runList(tree, startDirs, 0);
}

function isUnordered(t) {
  if (t.words.some((w) => UNORDERED.has(w.value))) return true;
  return t.stream.some((x, k) => x.t === "(" && t.stream[k + 1]?.t === ")");
}

// ---- the git root, for `cd` -------------------------------------------------
function gitOut(dir, args) {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith("GIT_")) delete env[k];
  try {
    const r = spawnSync("git", args, { cwd: dir, encoding: "utf8", env, timeout: 10000 });
    return r.status === 0 ? r.stdout.trim() : null;
  } catch {
    return null;
  }
}

// The git toplevel of `dir`; in a submodule, the toplevel of the superproject, up to the top.
function findRoot(dir) {
  let top = gitOut(dir, ["rev-parse", "--show-toplevel"]);
  top = top ? realOrNull(top) : null;
  if (!top) return null;
  for (let n = 0; n < 16; n++) {
    const up = gitOut(top, ["rev-parse", "--show-superproject-working-tree"]);
    const real = up ? realOrNull(up) : null;
    if (!real || real === top) break;
    top = real;
  }
  return top;
}

const insideRoot = (root, p) => p === root || p.startsWith(root.endsWith(sep) ? root : root + sep);

// A plain `cd <path>` / `cd -- <path>`: the path word, or null when the form is not accepted.
function cdTarget(seg) {
  let args = seg.slice(1);
  if (args[0] && args[0].value === "--") args = args.slice(1);
  if (args.length !== 1) return null;
  const w = args[0];
  if (!w.value || w.value.startsWith("-")) return null;
  if (!w.quoted && w.value.startsWith("~")) return null;
  if (w.chars.some((x) => x.wild)) return null;
  return w;
}

const isCd = (seg) => seg.length > 0 && !seg[0].quoted && seg[0].value === "cd";

// ---- per-verb option rules --------------------------------------------------
function sedScriptProblem(script) {
  let k = 0;
  const n = script.length;
  // k at a `[`: the index of its closing `]`, or -1 (unclosed, a class without its
  // closer, a newline inside). POSIX: `]` right after `[` or `[^` is literal, the
  // backslash is literal, `[:c:]` `[.x.]` `[=x=]` are read whole.
  const bracketEnd = (start) => {
    let j = start + 1;
    if (script[j] === "^") j++;
    if (script[j] === "]") j++;
    for (; j < n; j++) {
      const ch = script[j];
      if (ch === "\n") return -1;
      if (ch === "[" && ":.=".includes(script[j + 1] ?? "\0")) {
        const e = script.indexOf(script[j + 1] + "]", j + 2);
        if (e === -1 || script.slice(j, e).includes("\n")) return -1;
        j = e + 1;
      } else if (ch === "]") return j;
    }
    return -1;
  };
  const skipRegex = (delim) => {
    // k is just past the opening delimiter; brackets protect the delimiter.
    for (; k < n; k++) {
      if (script[k] === "\\") k++;
      else if (script[k] === "[") {
        const end = bracketEnd(k);
        if (end === -1) return false;
        k = end;
      } else if (script[k] === delim) {
        k++;
        return true;
      }
    }
    return false;
  };
  const skipPlain = (delim) => {
    for (; k < n; k++) {
      if (script[k] === "\\") k++;
      else if (script[k] === delim) {
        k++;
        return true;
      }
    }
    return false;
  };
  const skipLine = () => {
    while (k < n && script[k] !== "\n") k++;
  };
  while (k < n) {
    const c = script[k];
    if (" \t\n;{}!".includes(c)) {
      k++;
      continue;
    }
    // an address
    if (/[\d$,+~]/.test(c)) {
      k++;
      continue;
    }
    if (c === "/" || c === "\\") {
      let delim = "/";
      if (c === "\\") delim = script[++k] ?? "/";
      k++;
      if (delim === "[" || delim === "]" || !skipRegex(delim)) return "an unreadable address";
      while (script[k] === "I" || script[k] === "M") k++;
      continue;
    }
    k++;
    if ("pdnNgGhHxDP=zF".includes(c)) continue;
    if ("lqQL".includes(c)) {
      while (/\d/.test(script[k] ?? "")) k++;
      continue;
    }
    if ("aicrR".includes(c)) {
      if (c === "r" || c === "R") return `the \`${c}\` command`;
      skipLine();
      continue;
    }
    // A label/branch ends at whitespace or `;` (GNU sed), so text after it may be a
    // `w <file>` command; a read never needs them, so refuse them (fail closed).
    if ("btT:".includes(c)) return `the \`${c}\` command`;
    if (c === "s" || c === "y") {
      const delim = script[k++];
      if (!delim || delim === "\n" || delim === "\\") return "an unreadable `s`/`y` command";
      if (c === "s" && (delim === "[" || delim === "]")) return "an unreadable `s`/`y` command";
      if (!(c === "s" ? skipRegex(delim) : skipPlain(delim))) return "an unreadable `s`/`y` command";
      // replacement (no brackets here)
      if (!skipPlain(delim)) return "an unreadable `s`/`y` command";
      // The flags of `s`: GNU sed skips blanks between them (`s/a/b/ w f` writes `f`), and
      // a character it does not know stops it, so only the known flags pass.
      for (; c === "s" && k < n; k++) {
        const f = script[k];
        if (f === " " || f === "\t") continue;
        if (";}\n#".includes(f)) break;
        if (f === "w" || f === "e") return `the \`${f}\` flag of \`s\``;
        if (!/[gIiMmp0-9]/.test(f)) return `the flag \`${f}\` of \`s\``;
      }
      continue;
    }
    if (c === "#") {
      skipLine();
      continue;
    }
    return `the sed command \`${c}\``;
  }
  return null;
}

function sedProblem(args) {
  let quiet = false;
  let haveScript = false;
  let past = false;
  for (let k = 0; k < args.length; k++) {
    const w = args[k].value;
    if (!past && w === "--") {
      past = true;
    } else if (!past && w.startsWith("-") && w !== "-") {
      if (w.startsWith("--")) return `sed option \`${w}\` (only -n -E -r -e)`;
      for (let j = 1; j < w.length; j++) {
        const o = w[j];
        if (o === "n") quiet = true;
        else if (o === "E" || o === "r") continue;
        else if (o === "e") {
          const attached = w.slice(j + 1);
          const script = attached || args[++k]?.value;
          if (script === undefined) return "sed -e without a script";
          const bad = sedScriptProblem(script);
          if (bad) return `sed script with ${bad}`;
          haveScript = true;
          break;
        } else return `sed option \`-${o}\` (only -n -E -r -e)`;
      }
    } else if (!haveScript) {
      const bad = sedScriptProblem(w);
      if (bad) return `sed script with ${bad}`;
      haveScript = true;
    }
  }
  return quiet ? null : "sed without `-n`";
}

function jqProblem(args) {
  for (const { value: w } of args) {
    if (w === "--from-file" || w === "--library-path" || w.startsWith("--from-file=") || w.startsWith("--library-path=")) return `jq option \`${w}\``;
    if (/^-[A-Za-z]*[fL]/.test(w) && !w.startsWith("--")) return `jq option \`${w}\` (-f/-L)`;
  }
  return null;
}

function findProblem(args) {
  for (let k = 0; k < args.length; k++) {
    const w = args[k].value;
    if (FIND_VALUED.has(w)) {
      k++;
      continue;
    }
    if (FIND_FLAGS.has(w)) continue;
    if (w.startsWith("-") || w === "!" || w === "(" || w === ")") return `find predicate \`${w}\` (only -name -path -type -newer -mtime -size -maxdepth -mindepth -print -printf)`;
  }
  return null;
}

// ---- the verdict ------------------------------------------------------------
// -> { names: boolean, problem: string | null }. `problem` is set only when the
// command names the state directory and is not a strict read. The git root is read
// only when the command starts with a `cd` and names the state.
export function stateReadVerdict(command, cwd = ".", env = process.env) {
  const tk = tokenize(command);
  const { segments, seps, problems } = tk;
  const lexical = resolve(cwd);
  const start = realOrNull(lexical) ?? lexical;
  const inState = inStatePath(start) || inStatePath(lexical);
  const hint = inState ? "; the shell is inside the state directory: run `cd <root>` alone first" : "";
  let lostHint = "";
  let names = inState;
  if (!inState) {
    try {
      follow(command, tk, [...new Set([lexical, start])], env ?? {});
    } catch (e) {
      if (e instanceof Overflow) return { names: true, problem: e.message };
      if (!(e instanceof Named)) return { names: true, problem: `a command the guard could not follow (${e?.message ?? e})` };
      names = true;
      if (e.why === "unknown" && e.at) lostHint = `; the directory it runs in cannot be followed past \`${e.at}\``;
    }
  }
  if (!names) return { names: false, problem: null };
  const refuse = (problem) => ({ names, problem: problem + lostHint + hint });
  if (problems.length) return refuse(problems[0]);

  // the leading `cd <path> &&` sequence
  let k = 0;
  let cur = start;
  let root;
  for (; k < segments.length && isCd(segments[k]); k++) {
    const w = cdTarget(segments[k]);
    if (!w) return refuse(`a \`cd form\` that is not \`cd <path>\` or \`cd -- <path>\` (no \`-\`, \`~\`, glob, option or second argument): \`${segments[k].slice(1).map((x) => x.value).join(" ")}\``);
    if (k + 1 < segments.length && seps[k] !== "&&") return refuse(`a \`cd separator\` other than \`&&\` (\`${seps[k] === "\n" ? "newline" : seps[k]}\`) after \`cd ${w.value}\``);
    const cdpath = env?.CDPATH;
    if (cdpath && !w.value.startsWith("/") && !w.value.startsWith("./") && !w.value.startsWith("../"))
      return refuse(`\`cd ${w.value}\` with CDPATH set (start the path with \`./\`)`);
    const abs = resolve(cur, w.value);
    const real = realOrNull(abs);
    let isDir = false;
    try {
      isDir = real !== null && statSync(real).isDirectory();
    } catch {
      isDir = false;
    }
    if (!isDir) return refuse(`\`cd missing\`: \`cd ${w.value}\` is not an existing directory`);
    if (root === undefined) root = findRoot(start);
    if (!root || !insideRoot(root, real) || !insideRoot(root, abs)) return refuse(`\`cd outside\` the repository root: \`cd ${w.value}\``);
    cur = real;
  }

  for (let j = k; j < segments.length; j++) {
    const seg = segments[j];
    if (!seg.length) return refuse("an empty segment (a stray `;`, `|`, `&&` or newline)");
    if (isCd(seg)) return refuse("a `cd after` a segment that is not a `cd` (only leading `cd <path> &&` is accepted)");
    const [head, ...args] = seg;
    if (head.quoted || !VERBS.has(head.value))
      return refuse(`the segment \`${head.value}\` does not start with a literal read verb (cat head tail grep ls wc diff stat sed jq find)`);
    const out = args.find((a) => a.value.startsWith("--output"));
    if (out) return refuse(`the option \`${out.value}\` of \`${head.value}\``);
    const bad = head.value === "sed" ? sedProblem(args) : head.value === "jq" ? jqProblem(args) : head.value === "find" ? findProblem(args) : null;
    if (bad) return refuse(bad);
  }
  return { names, problem: null };
}
