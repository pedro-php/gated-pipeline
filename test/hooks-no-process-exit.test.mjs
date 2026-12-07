// Fix gate-mutate-stdout-truncated AC-7 — no hook module ends the process with
// `process.exit` (in any spelling) in code: ending is `exitAfterFlush(code)`
// or `process.exitCode = code` with a natural return. Comments and the inside
// of string/template literals (child scripts built as text, backwards-proof
// mutants) do not count; template interpolations are code.
// Run: node --test .claude/hooks/hooks-no-process-exit.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, dirname, relative, basename } from 'node:path';
import { fileURLToPath } from 'node:url';

const HOOKS = dirname(fileURLToPath(import.meta.url));

// Keywords after which a `/` starts a regular expression, not a division.
const REGEX_AFTER_WORD = new Set(['return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void', 'throw', 'case', 'do', 'else', 'yield', 'await']);
// A string literal keeps its text only when it is a plain name (so
// `process['exit']` and `from 'node:process'` stay visible); anything else is
// emptied, so `'process.exit(1)'` as text can never look like code.
const KEEP_TEXT = /^(?:[A-Za-z_$][\w$]*|node:process)$/;

// The source with comments blanked and literal contents removed; newlines are
// kept so an index still maps to its line.
function codeOnly(src) {
  let out = '';
  let i = 0;
  const n = src.length;
  const templates = []; // brace depth inside each open `${ … }`
  const newlines = (text) => text.replace(/[^\n]/g, '');
  const emit = (text) => {
    out += text;
  };
  const literal = (quote, body) => emit(`${quote}${KEEP_TEXT.test(body) ? body : ''}${quote}${newlines(body)}`);
  // A `/` opens a regex after an operator, an opening bracket, a keyword, or
  // at the start; after a name, a number, `)`, `]` or a literal it divides.
  const regexAllowed = () => {
    const before = out.slice(-64).replace(/\s+$/, '');
    if (!before) return true;
    const word = /[A-Za-z_$][\w$]*$/.exec(before);
    if (word) return REGEX_AFTER_WORD.has(word[0]);
    return /[(,=:[!&|?{};+\-*%<>~^]$/.test(before);
  };

  // Read a template from just after its opening backtick (or a closing `}` of
  // an interpolation) up to the closing backtick or the next `${`.
  const templatePart = () => {
    let body = '';
    while (i < n) {
      const c = src[i];
      if (c === '\\') {
        body += src.slice(i, i + 2);
        i += 2;
        continue;
      }
      if (c === '`') {
        i += 1;
        return { body, open: false };
      }
      if (c === '$' && src[i + 1] === '{') {
        i += 2;
        return { body, open: true };
      }
      body += c;
      i += 1;
    }
    return { body, open: false };
  };
  const afterTemplatePart = (part, first) => {
    const keep = first && !part.open && KEEP_TEXT.test(part.body) ? part.body : '';
    out += keep + newlines(part.body);
    if (part.open) {
      out += '${';
      templates.push(0);
    } else {
      emit('`');
    }
  };

  if (src.startsWith('#!')) {
    const end = src.indexOf('\n');
    i = end === -1 ? n : end;
  }
  while (i < n) {
    const c = src[i];
    const next = src[i + 1];
    if (c === '/' && next === '/') {
      const end = src.indexOf('\n', i);
      i = end === -1 ? n : end;
      continue;
    }
    if (c === '/' && next === '*') {
      const end = src.indexOf('*/', i + 2);
      const stop = end === -1 ? n : end + 2;
      out += ` ${newlines(src.slice(i, stop))}`;
      i = stop;
      continue;
    }
    if (c === '"' || c === "'") {
      let j = i + 1;
      let body = '';
      while (j < n && src[j] !== c && src[j] !== '\n') {
        if (src[j] === '\\') {
          body += src.slice(j, j + 2);
          j += 2;
          continue;
        }
        body += src[j];
        j += 1;
      }
      i = src[j] === '\n' ? j : j + 1;
      literal(c, body);
      continue;
    }
    if (c === '`') {
      i += 1;
      out += '`';
      afterTemplatePart(templatePart(), true);
      continue;
    }
    if (c === '/' && regexAllowed()) {
      let j = i + 1;
      let inClass = false;
      while (j < n && src[j] !== '\n') {
        const d = src[j];
        if (d === '\\') {
          j += 2;
          continue;
        }
        if (d === '[') inClass = true;
        else if (d === ']') inClass = false;
        else if (d === '/' && !inClass) break;
        j += 1;
      }
      j += 1;
      while (j < n && /[a-z]/i.test(src[j])) j += 1;
      i = j;
      emit('/re/');
      continue;
    }
    if (templates.length && c === '{') templates[templates.length - 1] += 1;
    if (templates.length && c === '}') {
      if (templates[templates.length - 1] === 0) {
        templates.pop();
        i += 1;
        out += '}';
        afterTemplatePart(templatePart(), false);
        continue;
      }
      templates[templates.length - 1] -= 1;
    }
    emit(c);
    i += 1;
  }
  return out;
}

const RULES = [
  { form: 'process.exit', re: /\bprocess\s*(?:\?\.|\.)\s*exit\b/g },
  { form: 'process.reallyExit', re: /\bprocess\s*(?:\?\.|\.)\s*reallyExit\b/g },
  { form: 'process["exit"]', re: /\bprocess\s*(?:\?\.)?\s*\[\s*(["'`])(?:exit|reallyExit)\1\s*\]/g },
  { form: 'const { exit } = process', re: /\{[^{}]*\b(?:exit|reallyExit)\b[^{}]*\}\s*=\s*(?:globalThis\s*\.\s*)?process\b/g },
  { form: "import { exit } from 'process'", re: /\bimport\s*\{[^}]*\b(?:exit|reallyExit)\b[^}]*\}\s*from\s*(["'])(?:node:)?process\1/g },
  { form: "require('process').exit", re: /\brequire\s*\(\s*(["'])(?:node:)?process\1\s*\)\s*(?:\?\.|\.)\s*(?:exit|reallyExit)\b/g },
];

// Every way the source ends the process by `process.exit`, as "line: form".
function exitCalls(src) {
  const code = codeOnly(src);
  const hits = [];
  for (const { form, re } of RULES) {
    for (const m of code.matchAll(re)) {
      const line = code.slice(0, m.index).split('\n').length;
      hits.push(`${line}: ${form}`);
    }
  }
  return hits.sort((a, b) => parseInt(a, 10) - parseInt(b, 10) || a.localeCompare(b));
}

const KNOWN_POSITIVE = [
  "import { readFileSync } from 'node:fs';",
  'if (bad) process.exit(2);',
  "process['exit'](1);",
  'const { exit } = process;',
  'process.reallyExit(0);',
  'const msg = `ending ${process.exit(4)} now`;',
  'process?.exit(5);',
  '',
].join('\n');

const KNOWN_FALSE_POSITIVE = [
  '// process.exit(1) is gone: we end through exitAfterFlush',
  '/* process.exit(2) */',
  "const child = 'process.exit(3)';",
  'const script = `process.stdout.write(x); process.exit(${code});`;',
  'const mutant = "process[\'exit\'](1)";',
  'process.exitCode = 2;',
  "const re = /process\\.exit\\(|['\"]/g;",
  'const half = total / 2; const q = (a) / process.exitCode;',
  "function f(t) { return /['\"]/.test(t) && !/process\\.exit\\(/.test(t); }",
  'return exitAfterFlush(code);',
  '',
].join('\n');

test('AC-7: the scan flags a known true positive — every spelling of process.exit in code, by line', () => {
  assert.deepEqual(exitCalls(KNOWN_POSITIVE), [
    '2: process.exit',
    '3: process["exit"]',
    '4: const { exit } = process',
    '5: process.reallyExit',
    '6: process.exit',
    '7: process.exit',
  ]);
});

test('AC-7: the scan ignores a known false positive — comments, strings, template text, regex, process.exitCode', () => {
  assert.deepEqual(exitCalls(KNOWN_FALSE_POSITIVE), []);
});

function hookModules(dir) {
  const found = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const abs = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== 'node_modules') found.push(...hookModules(abs));
      continue;
    }
    if (!entry.name.endsWith('.mjs') || entry.name.endsWith('.test.mjs')) continue;
    const rel = relative(HOOKS, abs);
    if (rel === 'test-kit.mjs' || rel === 'exit-after-flush.mjs') continue;
    found.push(abs);
  }
  return found;
}

test('AC-7: no module under .claude/hooks (recursive; minus *.test.mjs, test-kit.mjs, exit-after-flush.mjs) calls process.exit in code', () => {
  const modules = hookModules(HOOKS);
  assert.ok(modules.some((f) => basename(f) === 'wf.mjs'), 'the scan reaches the hook modules');
  const hits = [];
  for (const file of modules) {
    for (const hit of exitCalls(readFileSync(file, 'utf8'))) hits.push(`${relative(HOOKS, file)}:${hit}`);
  }
  assert.deepEqual(hits, []);
});
