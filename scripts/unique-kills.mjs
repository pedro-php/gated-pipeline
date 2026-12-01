// Fix test-redundancy-reduce (AC-27, AC-28, R-4): the unique-kill signal. A test
// new to the package (name absent from the merge-base) is classed by the mutants
// it kills against the union the old tests kill; the FACTS line follows the class.
import { killSets } from "./test-dedupe.mjs";
import { itemIdsIn } from "./test-fold.mjs";
import { riskAxes } from "./risk-paths.mjs";
import { testTitlePaths } from "./test-weight.mjs";

const SEP = " › ";
const fileOfKey = (key) => (key.includes(SEP) ? key.slice(0, key.indexOf(SEP)) : key);
const nameOfKey = (key) => (key.includes(SEP) ? key.slice(key.indexOf(SEP) + SEP.length) : "");
const mutantFileOf = (mutantKey) => {
  try {
    return String(JSON.parse(mutantKey)[0]);
  } catch {
    return String(mutantKey);
  }
};

// ------------------------------------------------------------ test titles
// The names Jest and Stryker report are expanded: `it.each(rows)('rejeita %s')`
// is "rejeita a", `it(\`AC-3.${row.ex}: soma\`)` is "AC-3.a: soma". The titles
// of a source are read as statics (exact) and templates (a RegExp each, the
// interpolations and the `.each` placeholders as wildcards).

const TEST_CALL = /(?<![\w$.])(?:describe|it|test|suite|context|fdescribe|xdescribe|fit|xit|xtest)((?:\s*\.\s*[A-Za-z]+)*)/g;
const QUOTES = "'\"`";
const ESCAPES = { n: "\n", t: "\t", r: "\r" };
const skipWs = (s, i) => {
  while (i < s.length && /\s/.test(s[i])) i++;
  return i;
};

// A string literal at s[i]: { parts, end } — `parts` alternates text and null
// (a `${…}` of a template literal); null when it does not close.
function readString(s, i) {
  const q = s[i];
  const parts = [];
  let text = "";
  for (let j = i + 1; j < s.length; j++) {
    const c = s[j];
    if (c === "\\") {
      text += ESCAPES[s[j + 1]] ?? s[j + 1] ?? "";
      j++;
    } else if (c === q) {
      parts.push(text);
      return { parts, end: j + 1 };
    } else if (q !== "`" && c === "\n") return null;
    else if (q === "`" && c === "$" && s[j + 1] === "{") {
      parts.push(text, null);
      text = "";
      let depth = 1;
      let k = j + 2;
      for (; k < s.length && depth > 0; k++) {
        const d = s[k];
        if (QUOTES.includes(d)) {
          const inner = readString(s, k);
          if (!inner) return null;
          k = inner.end - 1;
        } else if (d === "{") depth++;
        else if (d === "}") depth--;
      }
      if (depth !== 0) return null;
      j = k - 1;
    } else text += c;
  }
  return null;
}

// The end (exclusive) of the bracket group or template literal at s[i]; -1 when open.
function skipGroup(s, i) {
  if (s[i] === "`") return readString(s, i)?.end ?? -1;
  let depth = 0;
  for (let j = i; j < s.length; j++) {
    const c = s[j];
    if (QUOTES.includes(c)) {
      const r = readString(s, j);
      if (!r) return -1;
      j = r.end - 1;
    } else if ("([{".includes(c)) depth++;
    else if (")]}".includes(c) && --depth === 0) return j + 1;
  }
  return -1;
}

const escapeRe = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const EACH_PLACEHOLDER = /%%|%#|%[sdifjoOpc]|\$[A-Za-z_$][\w$]*(?:\.[\w$]+)*/g;
const HAS_PLACEHOLDER = /%#|%[sdifjoOpc]|\$[A-Za-z_$]/;
const eachPiece = (t) => {
  let out = "";
  let at = 0;
  for (const m of t.matchAll(EACH_PLACEHOLDER)) {
    out += escapeRe(t.slice(at, m.index)) + (m[0] === "%%" ? "%" : m[0] === "%#" ? "\\d+" : ".*?");
    at = m.index + m[0].length;
  }
  return out + escapeRe(t.slice(at));
};

// { statics: Set<string>, templates: RegExp[] } of the test and describe titles of `source`.
export function testTitles(source) {
  const s = String(source ?? "");
  const statics = new Set();
  const templates = new Map();
  for (const m of s.matchAll(TEST_CALL)) {
    const each = m[1].replace(/\s/g, "").split(".").includes("each");
    let i = skipWs(s, m.index + m[0].length);
    if (each) {
      if (s[i] !== "(" && s[i] !== "`") continue;
      i = skipGroup(s, i);
      if (i === -1) continue;
      i = skipWs(s, i);
    }
    if (s[i] !== "(") continue;
    i = skipWs(s, i + 1);
    if (!QUOTES.includes(s[i] ?? "\0")) continue;
    const str = readString(s, i);
    if (!str) continue;
    const dynamic = str.parts.includes(null) || (each && str.parts.some((p) => p !== null && HAS_PLACEHOLDER.test(p)));
    if (!dynamic) {
      statics.add(str.parts[0]);
      continue;
    }
    // A title made only of placeholders (`'%s'`, `'$name'`, `` `${x}` ``) matches every name: it marks none old.
    if (!literalText(str.parts, each)) continue;
    const pattern = str.parts.map((p) => (p === null ? ".*?" : each ? eachPiece(p) : escapeRe(p))).join("");
    if (!templates.has(pattern)) templates.set(pattern, new RegExp(`^${pattern}$`, "s"));
  }
  return { statics, templates: [...templates.values()] };
}

// Whether the parts of a title (text, null for a `${…}`) keep any text once the
// `.each` placeholders are out.
function literalText(parts, each) {
  return parts.some((p) => p !== null && (each ? p.replace(EACH_PLACEHOLDER, "") : p).trim() !== "");
}

// Fix test-redundancy-reduce, gate round 2 (AC-27): the names the tests of
// `source` report, read from its token tree — each test's whole path (the
// describe titles around it and its own, joined by a space, as Jest and Stryker
// join them): { statics: Set<string>, templates: RegExp[] }. A level that is no
// literal title (`it(c.nome, …)`, a title made only of placeholders) stands for
// one of the strings of the file; with none, its paths name nothing. A source
// the tree cannot read falls back to its titles (`testTitles`), matched as a
// chain (`chain: true`).
export function testNames(source, file) {
  const read = testTitlePaths(String(source ?? ""), file);
  if (!read) return { ...testTitles(source), chain: true };
  const literals = read.literals.filter((t) => t.trim() !== "");
  const any = literals.length ? `(?:${literals.map(escapeRe).join("|")})` : null;
  const statics = new Set();
  const templates = new Map();
  for (const path of read.paths) {
    const pieces = path.map(levelPiece);
    if (pieces.some((p) => p === null) && !any) continue;
    const filled = pieces.map((p) => p ?? { pattern: any });
    if (filled.every((p) => p.text !== undefined)) {
      statics.add(filled.map((p) => p.text).join(" "));
      continue;
    }
    const pattern = filled.map((p) => (p.text !== undefined ? escapeRe(p.text) : p.pattern)).join(" ");
    if (!templates.has(pattern)) templates.set(pattern, new RegExp(`^${pattern}$`, "s"));
  }
  return { statics, templates: [...templates.values()] };
}

// One level of a title path: { text } (a static title), { pattern } (a template),
// or null (no literal text: a title read from a variable, or only placeholders).
function levelPiece(level) {
  if (level.kind !== "text" || !literalText(level.parts, level.each)) return null;
  const dynamic = level.parts.includes(null) || (level.each && level.parts.some((p) => p !== null && HAS_PLACEHOLDER.test(p)));
  if (!dynamic) return { text: level.parts[0] };
  return { pattern: level.parts.map((p) => (p === null ? ".*?" : level.each ? eachPiece(p) : escapeRe(p))).join("") };
}

// Whether `name` is the name of a test of `titles` (from `testNames`): a whole
// path, static or (with `templates`) a template one.
export function nameMatches(name, titles, { templates = true } = {}) {
  const n = String(name);
  if (titles.chain) return titleChain(n, templates ? titles : { statics: titles.statics });
  return titles.statics.has(n) || (templates && titles.templates.some((re) => re.test(n)));
}

// Whether `name` is a chain of titles (describe titles and the test's, joined by a space).
export function titleChain(name, { statics = new Set(), templates = [] } = {}) {
  const n = String(name);
  const seg = (t) => statics.has(t) || templates.some((re) => re.test(t));
  const memo = new Map();
  const from = (i) => {
    if (memo.has(i)) return memo.get(i);
    let ok = seg(n.slice(i));
    for (let j = n.indexOf(" ", i); !ok && j !== -1; j = n.indexOf(" ", j + 1)) if (j > i && seg(n.slice(i, j)) && from(j + 1)) ok = true;
    memo.set(i, ok);
    return ok;
  };
  return from(0);
}

// report: mutation-testing-elements JSON. Returns [{ file, name, classe, mutantFiles }]
// for each new test; `mutantFiles` are the report paths of the mutants it kills
// (prefixed with opts.dir when given, to be repo-relative). `dynamicNames`: the
// new names that only a template title (or no title at all) produces — their
// title is dynamic, so they are "não comparável".
export function uniqueKills(report, { baseNames = [], slug = "", existing = [], dir = "", dynamicNames = [] } = {}) {
  const base = new Set(baseNames);
  const existed = new Set(existing);
  const dynamic = new Set(dynamicNames);
  const prefix = dir ? `${dir.replace(/\/$/, "")}/` : "";
  const entryOf = (file, name, classe, mutantFiles = [], partial = false) => ({ file, name, classe, mutantFiles, ...(partial ? { partial: true } : {}) });

  let sets;
  try {
    sets = killSets(report);
  } catch {
    // A report that cites an unknown test (or is unreadable): nothing to compare.
    const out = [];
    for (const [file, data] of Object.entries(report?.testFiles ?? {})) {
      for (const t of data?.tests ?? []) {
        const name = typeof t?.name === "string" ? t.name : String(t?.id ?? "?");
        if (!base.has(name)) out.push(entryOf(file, name, "não comparável"));
      }
    }
    return out;
  }
  // premutate-server-rapido AC-19: a mutant killed by a run with fewer tests than the full guard
  // (`partialKilledBy`) has an incomplete `killedBy`: it never makes a new test `útil`.
  const partialKeys = new Set();
  for (const [file, data] of Object.entries(report?.files ?? {})) {
    for (const m of Array.isArray(data?.mutants) ? data.mutants : []) {
      if (m?.partialKilledBy !== true) continue;
      partialKeys.add(
        JSON.stringify([file, m.location?.start?.line ?? null, m.location?.start?.column ?? null, m.location?.end?.line ?? null, m.location?.end?.column ?? null, m.mutatorName ?? null, m.replacement ?? null]),
      );
    }
  }
  const keys = Object.keys(sets.kills);
  const isNew = (key) => !base.has(nameOfKey(key));
  const oldUnion = new Set();
  for (const k of keys) if (!isNew(k)) for (const m of sets.kills[k]) oldUnion.add(m);

  const out = [];
  for (const key of keys) {
    if (!isNew(key)) continue;
    const file = fileOfKey(key);
    const name = nameOfKey(key);
    const killed = sets.kills[key];
    const mutantFiles = [...new Set(killed.map(mutantFileOf))].map((f) => prefix + f);
    let classe;
    let partial = false;
    if (name.includes("${") || dynamic.has(name)) classe = "não comparável";
    else if (!killed.length) classe = "sem dados";
    else if (killed.some((m) => !partialKeys.has(m) && !oldUnion.has(m))) classe = "útil";
    else if (itemIdsIn(name, { slug, existing: existed.has(file) }).length) classe = "nomeia critério";
    else if (killed.some((m) => partialKeys.has(m))) {
      classe = "não comparável";
      partial = true;
    } else classe = "redundante";
    out.push(entryOf(file, name, classe, mutantFiles, partial));
  }
  return out;
}

// One FACTS line for an entry, or "" when the test needs no mention. A null
// entry is a missing report. readFile(rel) feeds riskAxes (perms by content).
// `capped`: the report was cut by the line cap (one mutant a line) — the mutant only this test
// kills may be one the cap dropped, so "redundante" cannot be told: a note, never a FAIL.
export function uniqueKillLine(entry, readFile = () => null, { capped = false } = {}) {
  if (!entry) return "morte única: sem relatório";
  if (entry.classe === "redundante" && capped) return `morte única: não comparável (line cap) — ${entry.name}`;
  if (entry.classe === "redundante") {
    const axes = riskAxes((entry.mutantFiles ?? []).filter(Boolean), readFile);
    return axes.length
      ? `teste redundante — FAIL (${axes.join(", ")}): ${entry.name}`
      : `teste redundante (aviso): ${entry.name}`;
  }
  if (entry.classe === "não comparável" && entry.partial) {
    // A partial kill hides what the full guard would say: show the risk axes of the files it kills.
    const axes = riskAxes((entry.mutantFiles ?? []).filter(Boolean), readFile);
    return `morte única: não comparável${axes.length ? ` (${axes.join(", ")})` : ""} — ${entry.name}`;
  }
  if (entry.classe === "sem dados" || entry.classe === "não comparável") {
    return `morte única: ${entry.classe} — ${entry.name}`;
  }
  return "";
}
