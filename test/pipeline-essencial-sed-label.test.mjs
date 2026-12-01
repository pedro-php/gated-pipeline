// pipeline-essencial AC-6 / R-1: a sed label/branch command ends at whitespace or `;`, so
// text after it can be a `w <file>` command. A read of the state dir must never contain one.
import test, { describe } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readdirSync, readFileSync, realpathSync, symlinkSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { stateReadVerdict } from "./state-read.mjs";

const HOOKS = dirname(fileURLToPath(import.meta.url));
const ST = ".claude/" + "state";
const SCRIPTS = [":a w /tmp/x", "b a w /tmp/x", "t a w /tmp/x", "T a w /tmp/x", ":a;w /tmp/x", "b a;p"];

for (const script of SCRIPTS) {
  const command = `sed -n '${script}' ${ST}/log.md`;
  test(`pipeline-essencial AC-6 sed label script is refused: ${script}`, () => {
    const v = stateReadVerdict(command, process.cwd());
    assert.ok(v.problem, `expected a problem, got ${JSON.stringify(v)}`);
  });
  test(`pipeline-essencial AC-6 guard-stage denies sed label script: ${script}`, () => {
    const root = mkdtempSync(join(tmpdir(), "sedlabel-"));
    spawnSync("git", ["init", "-q"], { cwd: root });
    mkdirSync(join(root, ST), { recursive: true });
    writeFileSync(
      join(root, ST, "current.json"),
      JSON.stringify({ item: "x", slug: "x", type: "fix", flow: 2, stage: "implementation", session: "s-1", touched: new Date().toISOString() }),
    );
    const input = JSON.stringify({ session_id: "s-1", cwd: root, tool_name: "Bash", tool_input: { command } });
    const r = spawnSync("node", [join(HOOKS, "guard-stage.mjs")], { cwd: root, input, encoding: "utf8", env: { ...process.env, CLAUDE_PROJECT_DIR: root } });
    assert.match(r.stdout, /Blocked:/, `must be blocked: ${command}\n${r.stdout}${r.stderr}`);
  });
}

test("pipeline-essencial AC-6 plain sed -n print of the state dir stays a read", () => {
  assert.equal(stateReadVerdict(`sed -n '1,5p' ${ST}/log.md`, process.cwd()).problem, null);
});

// ---- the `w`/`e` flags of `s`, and each other refusal of a state read (AC-6 / R-1) -----------
const FLAG_CASES = [
  [`sed -n 's/a/b/w /tmp/x' ${ST}/a.json`, /`w` flag/],
  [`sed -n 's/a/b/gw /tmp/x' ${ST}/a.json`, /`w` flag/],
  [`sed -n 's/a/b/e' ${ST}/a.json`, /`e` flag/],
];
for (const [command, why] of FLAG_CASES) {
  test(`pipeline-essencial AC-6 sed s flag w/e is refused: ${command}`, () => {
    const v = stateReadVerdict(command, process.cwd());
    assert.match(v.problem ?? "", why, JSON.stringify(v));
  });
  test(`pipeline-essencial AC-6 guard-stage denies sed s flag w/e: ${command}`, () => {
    const root = mkdtempSync(join(tmpdir(), "sedflag-"));
    spawnSync("git", ["init", "-q"], { cwd: root });
    mkdirSync(join(root, ST), { recursive: true });
    writeFileSync(
      join(root, ST, "current.json"),
      JSON.stringify({ item: "x", slug: "x", type: "fix", flow: 2, stage: "implementation", session: "s-1", touched: new Date().toISOString() }),
    );
    const input = JSON.stringify({ session_id: "s-1", cwd: root, tool_name: "Bash", tool_input: { command } });
    const r = spawnSync("node", [join(HOOKS, "guard-stage.mjs")], { cwd: root, input, encoding: "utf8", env: { ...process.env, CLAUDE_PROJECT_DIR: root } });
    assert.match(r.stdout, /Blocked:/, `must be blocked: ${command}\n${r.stdout}${r.stderr}`);
  });
}

const REFUSALS = [
  [`jq --from-file f.jq ${ST}/a.json`, /jq option `--from-file`/],
  [`jq --from-file=f.jq ${ST}/a.json`, /jq option `--from-file=f\.jq`/],
  [`jq --library-path d . ${ST}/a.json`, /jq option `--library-path`/],
  [`jq --library-path=d . ${ST}/a.json`, /jq option `--library-path=d`/],
  [`jq -f f.jq ${ST}/a.json`, /jq option `-f` \(-f\/-L\)/],
  [`jq -L d . ${ST}/a.json`, /jq option `-L` \(-f\/-L\)/],
  [`jq -nf f.jq ${ST}/a.json`, /jq option `-nf` \(-f\/-L\)/],
  [`cat --output=/tmp/x ${ST}/a.json`, /option `--output=\/tmp\/x` of `cat`/],
  [`ls --output-file ${ST}`, /option `--output-file` of `ls`/],
  [`cat < ${ST}/a.json`, /input redirection or here-document/],
  [`cat <<EOF ${ST}/a.json`, /input redirection or here-document/],
  [`cat <(cat ${ST}/a.json)`, /process substitution/],
  [`(cat ${ST}/a.json)`, /subshell or group/],
  [`cat ${ST}/a.json |& cat`, /`\|&`/],
  [`sed -n 'r /tmp/x' ${ST}/a.json`, /the `r` command/],
  [`sed -n 'R /tmp/x' ${ST}/a.json`, /the `R` command/],
  [`\\cat ${ST}/a.json`, /does not start with a literal read verb/],
  [`"cat" ${ST}/a.json`, /does not start with a literal read verb/],
];
for (const [command, why] of REFUSALS) {
  test(`pipeline-essencial AC-6 state read refusal: ${command}`, () => {
    const v = stateReadVerdict(command, process.cwd());
    assert.match(v.problem ?? "", why, JSON.stringify(v));
  });
}

// ---- jscpd-tests-state-read (A): AC-1, AC-2, AC-7, AC-8, R-2 ---------------------------------
const { specRows } = createRequire(import.meta.url)("../../spec-rows/load.cjs");
const SLUG = "jscpd-tests-state-read";
const REPO = join(HOOKS, "..", "..");
const SELF = "pipeline-essencial-sed-label.test.mjs";

const cell = (s) => s.replace(/^`|`$/g, "").replaceAll("<ST>", ST).replaceAll("⏎", "\n");

function sedRoot() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sedbracket-")));
  spawnSync("git", ["init", "-q"], { cwd: root });
  mkdirSync(join(root, ST), { recursive: true });
  mkdirSync(join(root, ".claude", "hooks"), { recursive: true });
  writeFileSync(join(root, ST, "current.json"), "{}");
  return root;
}
const SED_ROOT = sedRoot();

describe("jscpd-tests-state-read AC-1", () => {
for (const row of specRows("jscpd-tests-state-read", "AC-1")) {
  const rel = cell(row["arquivo"]);
  test(`${SLUG} AC-1.${row.ex}: ${rel} is gone from disk`, () => {
    assert.equal(row["esperado: no disco"], "ausente");
    assert.equal(existsSync(join(REPO, rel)), false, `${rel} still on disk`);
  });
  test(`${SLUG} AC-1.${row.ex}: ${rel} is gone from the git index`, () => {
    assert.equal(row["esperado: git ls-files"], "vazio");
    const r = spawnSync("git", ["ls-files", "--", rel], { cwd: REPO, encoding: "utf8" });
    assert.equal(r.stdout.trim(), "", `${rel} still tracked`);
  });
  test(`${SLUG} AC-1.${row.ex}: no hook file cites the jscpd ratchet tests`, () => {
    const citing = readdirSync(HOOKS).filter((f) => {
      if (f === SELF) return false;
      try {
        return /jscpd-(crash|ratchet|slot-run)\.test\.mjs/.test(readFileSync(join(HOOKS, f), "utf8"));
      } catch {
        return false;
      }
    });
    assert.equal(citing.length, Number(row["esperado: arquivos que citam"]), citing.join(", "));
  });
}
});

function checkVerdict(ac, row) {
  test(`${SLUG} ${ac}.${row.ex}: ${cell(row["comando"])} is a ${row["esperado"]}`, () => {
    const v = stateReadVerdict(cell(row["comando"]), SED_ROOT);
    if (row["esperado"] === "recusa") {
      assert.equal(typeof v.problem, "string", JSON.stringify(v));
      assert.ok(v.problem.length > 0, JSON.stringify(v));
    } else {
      assert.equal(v.problem, null, JSON.stringify(v));
      assert.equal(v.names, true, JSON.stringify(v));
    }
  });
}
describe("jscpd-tests-state-read AC-2", () => {
  for (const row of specRows("jscpd-tests-state-read", "AC-2")) checkVerdict("AC-2", row);
});
describe("jscpd-tests-state-read AC-8", () => {
  for (const row of specRows("jscpd-tests-state-read", "AC-8")) checkVerdict("AC-8", row);
});

describe("jscpd-tests-state-read AC-7", () => {
test(`${SLUG} AC-7: the contested pipeline-essencial AC-6.af row is gone from the rows`, () => {
  const rows = specRows("pipeline-essencial", "AC-6");
  assert.equal(rows.filter((r) => r.ex === "af").length, 0);
});
});

// R-2: dangerous command outside any bracket / regex field, after random well-formed brackets.
function mulberry32(seed) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
// [delimiter, regex-field body with a bracket expression that hides the delimiter]
const BRACKETS = [
  ["/", "[[:alpha:]/]"], ["/", "[]/]"], ["/", "[^]/]"], ["/", "[/]"], ["/", "[[.-.]/]"],
  ["/", "[[=a=]/]"], ["/", "[\\]"], ["|", "[|]"], ["|", "[[:digit:]|]"], ["%", "[%]"], [",", "[,]"],
];
// s flags; `w a/p` and `w a/;p` are file names that a parser reading `/w a/` as an address would take for commands
const DANGER_S = ["w /tmp/x", "gw /tmp/x", "pw /tmp/x", "e", "ge", "pe", "w a/p", "gw a/p", "w a/;p", "pw b/p"];
const DANGER_CMD = ["w /tmp/x", "W /tmp/x", "e", "r /tmp/x", "R /tmp/x"]; // commands
describe("jscpd-tests-state-read R-2", () => {
test(`${SLUG} R-2: hidden w/W/e/r/R after random brackets is always refused`, () => {
  const rnd = mulberry32(20261117);
  const pick = (xs) => xs[Math.floor(rnd() * xs.length)];
  let n = 0;
  for (let i = 0; i < 600; i++) {
    let s = "";
    const lead = Math.floor(rnd() * 3);
    for (let k = 0; k < lead; k++) {
      const [d, b] = pick(BRACKETS);
      s += `s${d}${b}${d}X${d}p;`;
    }
    const [d, b] = pick(BRACKETS);
    const kind = rnd();
    // the replacement may hold spaces and a command letter (`x p`): a parser that closes the
    // regex field early reads what follows as a new script and lets the flag `w` through
    if (kind < 0.4) s += `s${d}${b}${d}${pick(["X", "x p", "a b", "p p"])}${d}${pick(DANGER_S)}`;
    else if (kind < 0.7) s += `${d === "/" ? "/" : "\\" + d}${b}${d}${pick(DANGER_CMD)}`;
    else s += `${pick(DANGER_CMD)}`;
    if (s.length > 200) continue;
    n++;
    const command = `sed -n '${s}' ${ST}/log.md`;
    const v = stateReadVerdict(command, SED_ROOT);
    assert.notEqual(v.problem, null, `must refuse: ${command}`);
  }
  assert.ok(n >= 300, `only ${n} cases generated`);
});
});

// ---- jscpd-tests-state-read (B): AC-3, AC-4, AC-5, AC-6, AC-9, R-1 ----------------------------
const git = (cwd, ...args) => {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`);
};
const ACTIVE = () => JSON.stringify({ item: "x", slug: "x", type: "fix", flow: 2, stage: "implementation", session: "s-1", touched: new Date().toISOString() });
function cdFixture() {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "cdfix-")));
  const fora = join(base, "fora");
  const root = join(base, "repo");
  const outro = join(base, "repo-outro");
  const subSrc = join(base, "subsrc");
  for (const d of [fora, root, outro, subSrc]) mkdirSync(d, { recursive: true });
  mkdirSync(join(fora, ST), { recursive: true });
  writeFileSync(join(fora, ST, "current.json"), "{}");
  mkdirSync(join(outro, ST), { recursive: true });
  writeFileSync(join(outro, ST, "current.json"), "{}");
  const ident = ["-c", "user.email=t@t", "-c", "user.name=t"];
  git(subSrc, "init", "-q");
  writeFileSync(join(subSrc, "a.txt"), "a");
  git(subSrc, "add", ".");
  git(subSrc, ...ident, "commit", "-q", "-m", "s");
  git(root, "init", "-q");
  mkdirSync(join(root, ST, "sub"), { recursive: true });
  mkdirSync(join(root, ".claude", "hooks"), { recursive: true });
  mkdirSync(join(root, "docs"), { recursive: true });
  writeFileSync(join(root, ST, "current.json"), ACTIVE());
  writeFileSync(join(root, ST, "log.md"), "log");
  writeFileSync(join(root, ST, "sub", "k"), "k");
  writeFileSync(join(root, ".claude", "hooks", "h"), "h");
  writeFileSync(join(root, "docs", "d.md"), "d");
  writeFileSync(join(root, "package.json"), "{}");
  symlinkSync(fora, join(root, "ln"));
  symlinkSync("docs", join(root, "lnd"));
  const nested = join(root, ".claude", "worktrees", "outro");
  mkdirSync(join(nested, ST), { recursive: true });
  git(nested, "init", "-q");
  writeFileSync(join(nested, ST, "current.json"), "{}");
  git(nested, "add", ".");
  git(nested, ...ident, "commit", "-q", "-m", "n");
  git(root, "add", ".");
  git(root, ...ident, "commit", "-q", "-m", "r");
  git(root, ...ident, "-c", "protocol.file.allow=always", "submodule", "add", "-q", subSrc, "e2e");
  git(root, ...ident, "commit", "-q", "-m", "sm");
  return { base, root, fora, outro };
}
const FX = cdFixture();
test.after(() => rmSync(FX.base, { recursive: true, force: true }));

const unq = (s) => {
  // CommonMark double-backtick code span: `` x `` -> x (one space per side stripped when both present).
  const dbl = /^``(?!`)([\s\S]*?[^`])``$/.exec(s);
  if (dbl) {
    const c = dbl[1];
    return c.length > 1 && c.startsWith(" ") && c.endsWith(" ") ? c.slice(1, -1) : c;
  }
  const t = s.replace(/^`|`$/g, "").trim();
  return /^`[^`]+`$/.test(t) ? t.slice(1, -1) : t;
};
const fcell = (s) =>
  cell(unq(s) === "—" ? "" : s)
    .replaceAll("<ROOT>", FX.root)
    .replaceAll("<FORA>", FX.fora);
const motivo = (s) => unq(s).replaceAll("<ST>", ST);
const envOf = (s) => {
  const t = s === undefined ? "—" : unq(s);
  if (t === "—") return {};
  const i = t.indexOf("=");
  return { [t.slice(0, i)]: t.slice(i + 1) };
};

function checkCd(ac, row) {
  const cmd = fcell(row["comando"]);
  const cwd = row["cwd"] === undefined ? FX.root : fcell(row["cwd"]);
  test(`${SLUG} ${ac}.${row.ex}: ${cmd.replaceAll("\n", "⏎")} is ${row["esperado"]}`, () => {
    const v = stateReadVerdict(cmd, cwd, envOf(row["env"]));
    if (row["esperado"] === "recusa") {
      assert.equal(typeof v.problem, "string", JSON.stringify(v));
      assert.ok(v.problem.length > 0, JSON.stringify(v));
    } else if (row["esperado"] === "leitura") {
      assert.equal(v.names, true, JSON.stringify(v));
      assert.equal(v.problem, null, JSON.stringify(v));
    } else {
      assert.equal(row["esperado"], "não nomeia");
      assert.equal(v.names, false, JSON.stringify(v));
      assert.equal(v.problem, null, JSON.stringify(v));
    }
    const m = row["esperado: motivo"];
    if (m !== undefined && unq(m) !== "—") assert.ok((v.problem ?? "").includes(motivo(m)), `motivo ${motivo(m)} not in ${JSON.stringify(v)}`);
  });
}
describe("jscpd-tests-state-read AC-3", () => {
  for (const row of specRows("jscpd-tests-state-read", "AC-3")) checkCd("AC-3", row);
});
describe("jscpd-tests-state-read AC-4", () => {
  for (const row of specRows("jscpd-tests-state-read", "AC-4")) checkCd("AC-4", row);
});
describe("jscpd-tests-state-read AC-5", () => {
  for (const row of specRows("jscpd-tests-state-read", "AC-5")) checkCd("AC-5", row);
});
describe("jscpd-tests-state-read AC-9", () => {
  for (const row of specRows("jscpd-tests-state-read", "AC-9")) checkCd("AC-9", row);
});

describe("jscpd-tests-state-read AC-6", () => {
for (const row of specRows("jscpd-tests-state-read", "AC-6")) {
  const cmd = fcell(row["comando"]);
  const cwd = fcell(row["cwd"]);
  test(`${SLUG} AC-6.${row.ex}: guard-stage ${row["esperado: saída do hook"]} for ${cmd}`, () => {
    const input = JSON.stringify({ session_id: "s-1", cwd, tool_name: "Bash", tool_input: { command: cmd } });
    const r = spawnSync("node", [join(HOOKS, "guard-stage.mjs")], { cwd, input, encoding: "utf8", env: { ...process.env, CLAUDE_PROJECT_DIR: FX.root } });
    const out = r.stdout + r.stderr;
    const hit = out.includes("names the pipeline state directory");
    if (row["esperado: saída do hook"] === "bloqueado") {
      assert.ok(r.stdout.includes('"deny"'), out);
      assert.ok(hit, out);
    } else {
      assert.equal(row["esperado: saída do hook"], "não bloqueado");
      assert.equal(hit, false, out);
    }
  });
}
});

describe("jscpd-tests-state-read R-1", () => {
test(`${SLUG} R-1: with problem null every segment after the leading cd starts with a read verb`, () => {
  const rnd = mulberry32(20261118);
  const pick = (xs) => xs[Math.floor(rnd() * xs.length)];
  const S = join(FX.root, ST);
  const READS = [`cat ${S}/current.json`, `ls ${S}`, `head -n 1 ${S}/log.md`, `grep x ${S}/log.md`, `wc -l ${S}/log.md`];
  const WRITES = [`rm ${S}/current.json`, `cp ${S}/current.json /tmp/x`, `node -e 1 ${S}/current.json`, `echo x > ${S}/f`, `tee ${S}/f`, `mv ${S}/log.md /tmp/y`, `touch ${S}/f`];
  const VALID = [[], ["cd docs"], ["cd .claude/hooks"], ["cd .claude", "cd hooks"], ["cd docs", "cd .."], ["cd ."], ["cd -- docs"], ["cd lnd"]];
  const INVALID = ["cd /tmp &&", "cd &&", "cd - &&", "cd docs ;", "cd ln &&", "cd .. &&", "cd nonexistent &&", "cd docs ||", "cd ~ &&"];
  const VALIDREAD = new RegExp(`^(cat|head|tail|grep|ls|wc|diff|stat|sed|jq|find)( |$)`);
  let nulls = 0;
  for (let i = 0; i < 400; i++) {
    const bad = rnd() < 0.3;
    const writes = rnd() < 0.4;
    const cds = pick(VALID);
    const segs = [];
    for (let k = 0, n = 1 + Math.floor(rnd() * 2); k < n; k++) segs.push(pick(READS));
    if (writes) segs.splice(Math.floor(rnd() * (segs.length + 1)), 0, pick(WRITES));
    let command = [...cds, ...segs].join(" && ");
    if (bad) command = `${pick(INVALID)} ${command}`;
    const v = stateReadVerdict(command, FX.root, {});
    if (bad || writes) assert.equal(typeof v.problem, "string", `must refuse: ${command} -> ${JSON.stringify(v)}`);
    else assert.equal(v.problem, null, `must accept: ${command} -> ${JSON.stringify(v)}`);
    if (v.problem === null) {
      nulls++;
      const rest = command.split(/\s*&&\s*/).filter((s) => !/^cd(\s|$)/.test(s));
      assert.ok(rest.length > 0 && rest.every((s) => VALIDREAD.test(s)), command);
    }
  }
  assert.ok(nulls >= 50, `only ${nulls} accepted cases`);
});
});
