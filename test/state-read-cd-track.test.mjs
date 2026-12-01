// jscpd-tests-state-read — AC-5 (a word resolved against its segment's directory names the state),
// for every `cd` of the line, not only the leading plain ones; and R-1 (a cd never widens a verb).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { stateReadVerdict } from "./state-read.mjs";

const ST = [".claude", "state"].join("/");
const S = "sta" + "te";

const base = realpathSync(mkdtempSync(join(tmpdir(), "cdtrack-")));
const root = join(base, "repo");
mkdirSync(join(root, ST), { recursive: true });
mkdirSync(join(root, "docs"), { recursive: true });
writeFileSync(join(root, ST, "current.json"), "{}");
writeFileSync(join(root, "docs", "d.md"), "d");
const g = (...a) => {
  const r = spawnSync("git", a, { cwd: root, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
};
g("init", "-q");
g("add", ".");
g("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "-m", "r");
test.after(() => rmSync(base, { recursive: true, force: true }));

const refused = [
  `true && cd .claude && rm -r ${S}`,
  `echo a; cd .claude; rm -r ${S}`,
  `echo a && cd .claude && rm -r ${S}`,
  `(cd .claude && rm -r ${S})`,
  `cd -P .claude && rm -r ${S}`,
  `cd -L .claude && rm -r ${S}`,
  `cd .cl* && rm -r ${S}`,
  `cd .claude && rm -r st*`,
  `cd .claude && rm -r ${S.slice(0, 3)}?e`,
];
for (const c of refused)
  test(`state-read cd tracking: ${c} names the state and is refused`, () => {
    const v = stateReadVerdict(c, root, {});
    assert.equal(v.names, true, JSON.stringify(v));
    assert.equal(typeof v.problem, "string", JSON.stringify(v));
    assert.ok(v.problem.length > 0, JSON.stringify(v));
  });

const untouched = [
  `true && cd docs && rm d.md`,
  `(cd docs && rm d.md)`,
  `cd docs && rm -r ${S}`,
  `echo a; cd docs; rm st*`,
];
for (const c of untouched)
  test(`state-read cd tracking: ${c} does not name the state`, () => {
    const v = stateReadVerdict(c, root, {});
    assert.equal(v.names, false, JSON.stringify(v));
    assert.equal(v.problem, null, JSON.stringify(v));
  });

// Gate round 1: where each command runs is followed as a set of directories and fails
// closed where the shell cannot be modelled; every case below was a way past the strict read.
const { symlinkSync } = await import("node:fs");
let jtsrDir = null;
const jtsrRepo = () => {
  if (jtsrDir) return jtsrDir;
  const d = join(base, "jtsr");
  mkdirSync(join(d, ST), { recursive: true });
  mkdirSync(join(d, ".claude", "sub"), { recursive: true });
  mkdirSync(join(d, "docs"), { recursive: true });
  for (let k = 0; k < 20; k++) mkdirSync(join(d, "many", `d${k}`), { recursive: true });
  writeFileSync(join(d, ST, "current.json"), "{}");
  writeFileSync(join(d, ST, "log.md"), "a\n");
  writeFileSync(join(d, "docs", "d.md"), "d");
  symlinkSync(join(d, ".claude", "sub"), join(d, "lk"));
  const r = spawnSync("git", ["init", "-q"], { cwd: d, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  jtsrDir = d;
  return d;
};
const jtsrVerdict = (c, env) => {
  const d = jtsrRepo();
  return stateReadVerdict(c, d, typeof env === "function" ? env(d) : env);
};
const jtsrRefuses = (list, env = {}, reason = null) => {
  for (const c of list) {
    const v = jtsrVerdict(c, env);
    const say = `${JSON.stringify(c)} -> ${JSON.stringify(v)}`;
    assert.equal(v.names, true, say);
    assert.equal(typeof v.problem, "string", say);
    assert.ok(v.problem.length > 0, say);
    if (reason) assert.match(v.problem, reason, say);
  }
};
const jtsrSilent = (list, env = {}) => {
  for (const c of list) {
    const v = jtsrVerdict(c, env);
    assert.deepEqual(v, { names: false, problem: null }, `${JSON.stringify(c)} -> ${JSON.stringify(v)}`);
  }
};
const jtsrReads = (list) => {
  for (const c of list) {
    const v = jtsrVerdict(c, {});
    assert.deepEqual(v, { names: true, problem: null }, `${JSON.stringify(c)} -> ${JSON.stringify(v)}`);
  }
};

test("jscpd-tests-state-read AC-5 a redirection target after cd resolves in the cd directory", () => {
  jtsrRefuses([
    `cd .claude && echo x > ${S}/foo`,
    `cd .claude && echo x >${S}/foo`,
    `cd .claude && echo x 1>${S}/foo`,
    `cd .claude && echo x &>${S}/foo`,
    `cd .claude && echo x >| ${S}/foo`,
    `cd .claude && echo x >& ${S}/foo`,
    `cd .claude && echo x >> ${S}/foo`,
    `cd .claude && exec 3>${S}/foo`,
  ]);
});

test("jscpd-tests-state-read AC-5 a CDPATH the line sets or the environment holds is followed or fails closed", () => {
  jtsrRefuses([
    `CDPATH=.claude cd ${S} && echo x > current.json`,
    `export CDPATH=.claude && cd ${S} && rm current.json`,
    `cdpath=(.claude); cd ${S} && rm current.json`,
  ]);
  jtsrRefuses([`cd ${S} && rm current.json`], (d) => ({ CDPATH: join(d, ".claude") }));
});

test("jscpd-tests-state-read AC-5 a cd that may fail keeps the directory before it after ; or a newline", () => {
  jtsrRefuses([`cd .claude; cd nonexist; rm -r ${S}`, `cd .claude\ncd nonexist\nrm -r ${S}`, `cd .claude || true; rm -r ${S}`]);
});

test("jscpd-tests-state-read AC-5 a cd to ~ or with no operand follows HOME and fails closed without it", () => {
  jtsrRefuses([`cd ~/.claude && rm -r ${S}`, `cd && cd .claude && rm -r ${S}`, `HOME=/tmp cd && rm -r x`], (d) => ({ HOME: d }));
  jtsrRefuses([`cd && rm -r x`], {}, /cannot be followed past/);
});

test("jscpd-tests-state-read AC-5 cd - and a computed destination run what follows in an unknown directory", () => {
  jtsrRefuses(
    [`cd - && rm -r x`, `cd $D && rm -r x`, `cd "$(pwd)" && rm -r x`, `cd many/* && rm -r x`, `popd && rm -r x`, `source x.sh && rm -r x`, `$CMD .claude && rm -r x`],
    {},
    /cannot be followed past/
  );
  jtsrSilent([`cd $D && ls`, `cd "$(ls -d docs)" && cat d.md | head -3`]);
});

test("jscpd-tests-state-read AC-5 a background & cuts the line", () => {
  jtsrRefuses([`cd .claude & rm -r ${S}`], {}, /background/);
});

test("jscpd-tests-state-read AC-5 a backslash-newline inside double quotes joins the word", () => {
  jtsrRefuses([`find ${ST}/out "\\\n-delete"`], {}, /-delete/);
  jtsrRefuses([`sed -n 1p "\\\n-i" ${ST}/current.json`], {}, /-i/);
});

test("jscpd-tests-state-read AC-5 builtin, command, pushd, a quoted cd, a brace group and if move the shell like cd", () => {
  jtsrRefuses([
    `builtin cd .claude && rm -r ${S}`,
    `command cd .claude && rm -r ${S}`,
    `pushd .claude && rm -r ${S}`,
    `'cd' .claude && rm -r ${S}`,
    `{ cd .claude; rm -r ${S}; }`,
    `if true; then cd .claude; rm -r ${S}; fi`,
  ]);
});

test("jscpd-tests-state-read AC-5 a negated cd may have moved the shell on either branch", () => {
  jtsrRefuses([`! cd .claude || rm -r ${S}`, `! cd .claude && rm -r ${S}`]);
});

test("jscpd-tests-state-read AC-5 eval, sh -c, substitutions and here-documents are followed as scripts", () => {
  jtsrRefuses([
    `eval cd .claude && rm -r ${S}`,
    `eval 'cd .claude; rm -r ${S}'`,
    `bash -c 'cd .claude && rm -r ${S}'`,
    `sh -ec 'cd .claude; rm -r ${S}'`,
    `echo "$(cd .claude && rm -r ${S})"`,
    "echo `cd .claude && rm -r " + S + "`",
    `cat <<EOF\n$(cd .claude && rm -r ${S})\nEOF`,
  ]);
});

test("jscpd-tests-state-read AC-5 a loop, a function or a trap runs every command in every directory the line reaches", () => {
  jtsrRefuses([
    `for x in 1 2; do rm -r ${S}; cd .claude; done`,
    `f() { rm -r ${S}; }; cd .claude; f`,
    `trap 'rm -r ${S}' EXIT; cd .claude`,
    `while true; do cd .claude; break; done; rm -r ${S}`,
  ]);
});

test("jscpd-tests-state-read AC-5 cd -P through a symlink goes up from the link target", () => {
  jtsrRefuses([`cd -P lk/.. && rm -r ${S}`]);
});

test("jscpd-tests-state-read AC-5 bracket sets and classes of a glob match the state directory", () => {
  jtsrRefuses([
    `cd .claude && rm -r [s]tat[e]`,
    `cd .claude && rm -r st[[:alpha:]]te`,
    `cd .claude && rm -r [!x]tate`,
    `cd .claude && rm -r [^x]tate`,
    `cd .claude && rm -r st[a-b]te`,
    `rm -r .cla[u]de/st[a]te`,
    `rm -r .claude/[[:lower:]]tate`,
  ]);
});

test("jscpd-tests-state-read AC-5 brace expansion and ANSI-C quoting are read as the words they make", () => {
  jtsrRefuses([
    `rm -r {.claude,x}/${S}`,
    `cd .claude && rm -r {${S},x}`,
    `cd {.claude,x} && rm -r ${S}`,
    `rm -r $'\\x2eclaude/${S}'`,
    `cd $'\\x2eclaude' && rm -r ${S}`,
    `rm -r $'.claude\\057${S}'`,
  ]);
});

test("jscpd-tests-state-read AC-5 a computed word may hold any literal word of the line", () => {
  jtsrRefuses([`X=${S}; cd .claude && rm -r "$X"`, `D=.claude; cd $D && rm -r ${S}`]);
});

test("jscpd-tests-state-read AC-5 commands that touch no file of the state are not named", () => {
  jtsrSilent([
    'MAIN="$(cd "$(git rev-parse --path-format=absolute --git-common-dir)/.." && pwd)"',
    `cd docs && pwd`,
    `cd docs && echo x`,
    `grep cd docs/d.md && rm x`,
    `cat <<'EOF' && git commit -m x\n$(git switch development)\nEOF`,
    `cd .claude && cat <<'EOF'\n${S}\nEOF`,
    `for f in a b; do echo $f; done`,
  ]);
});

test("jscpd-tests-state-read AC-5 a here-document body names the state by its text", () => {
  jtsrRefuses([`cat <<'EOF'\n${ST}/x\nEOF`, `cd .claude && cat <<EOF > ${S}/x\nhi\nEOF`]);
});

test("jscpd-tests-state-read AC-5 past the bound of directories the verdict names the state and refuses", () => {
  jtsrRefuses([`cd d1; cd d2; cd d3; cd d4; cd d5; cd d6; cd d7; ls`], {}, /more directories than can be followed/);
});

test("jscpd-tests-state-read AC-5 past the bound of brace expansions the verdict names the state and refuses", () => {
  jtsrRefuses(["cat " + "{a,b}".repeat(9)], {}, /more brace expansions than can be followed/);
});

test("jscpd-tests-state-read AC-5 a glob is matched in linear time", () => {
  const d = join(base, "jtsr-glob");
  mkdirSync(d, { recursive: true });
  writeFileSync(join(d, "package-lock-" + "a".repeat(28) + ".json"), "");
  const t0 = Date.now();
  const v = stateReadVerdict("ls " + "*a".repeat(12) + "*Z", d, {});
  const took = Date.now() - t0;
  assert.deepEqual(v, { names: false, problem: null });
  assert.ok(took < 2000, `took ${took} ms`);
});

test("jscpd-tests-state-read AC-2 the flags of s are read past blanks and an unknown flag refuses", () => {
  jtsrRefuses([
    `sed -n 's/a/b/ w /tmp/x' ${ST}/log.md`,
    `sed -n 's/a/b/\tw /tmp/x' ${ST}/log.md`,
    `sed -n 's/a/b/ iw /tmp/x' ${ST}/log.md`,
    `sed -n 's/.*/touch pwn/ ie' ${ST}/log.md`,
    `sed -n 's/a/b/ x' ${ST}/log.md`,
  ]);
  jtsrReads([`sed -n 's/a/b/ p' ${ST}/log.md`, `sed -n 's/a/b/#c' ${ST}/log.md`, `sed -n 's/a/b/g;p' ${ST}/log.md`, `sed -n 's/a/b/ g ; p' ${ST}/log.md`]);
});

test("jscpd-tests-state-read AC-5 a builtin or command cd is followed to its directory, not lost", () => {
  jtsrSilent([
    `builtin cd docs && echo x > y.txt`,
    `command cd docs && echo x > y.txt`,
    `command -p cd docs && echo x > y.txt`,
    `builtin cd docs && rm -r ${S}`,
  ]);
  jtsrRefuses([`command cd .claude && echo x > ${S}/y`, `builtin cd .claude && echo x > ${S}/y`]);
});

// Gate round 2: here-strings, comments, arithmetic and `$"…"` are read as a shell reads
// them; a substitution ends where its script ends; the unknown directory names the state
// only where a word may be written; a bound a command never reaches refuses nothing.
const STG = ST.slice(0, 10) + "*";
let jtsrBigDir = null;
const jtsrBig = () => {
  if (jtsrBigDir) return jtsrBigDir;
  const d = join(base, "jtsr-big");
  mkdirSync(join(d, ST), { recursive: true });
  mkdirSync(join(d, "big"), { recursive: true });
  writeFileSync(join(d, ST, "current.json"), "{}");
  for (let k = 0; k < 5000; k++) writeFileSync(join(d, "big", `f${k}.tmp`), "");
  jtsrBigDir = d;
  return d;
};

test("jscpd-tests-state-read AC-5 a here-string is data and opens no here-document", () => {
  jtsrRefuses([`cat <<< x\nrm -rf ${STG}\n`]);
});

test("jscpd-tests-state-read AC-5 a comment runs to the end of its line and opens no here-document or quote", () => {
  jtsrRefuses([`echo a # <<EOF\nrm -rf ${STG}\nEOF\n`, `echo x # it's\nrm -rf ${STG}\necho 'y'`]);
});

test("jscpd-tests-state-read AC-5 an arithmetic expansion or command opens no here-document and runs only its substitutions", () => {
  jtsrRefuses([`echo $((1<<2))\nrm -rf ${STG}\n`, `((x<<2))\nrm -rf ${STG}\n`]);
  jtsrSilent([`cd $D && echo $((x > 2))`]);
});

test("jscpd-tests-state-read AC-5 a long run of bracket openers is read in linear time and refused", () => {
  jtsrRepo();
  for (const n of [1500, 6000]) {
    const t0 = Date.now();
    const v = jtsrVerdict("rm -rf " + "[[:".repeat(n) + " " + STG, {});
    const took = Date.now() - t0;
    assert.equal(v.names, true, JSON.stringify(v));
    assert.equal(typeof v.problem, "string", JSON.stringify(v));
    assert.ok(took < 500, `${n} openers took ${took} ms`);
  }
});

test("jscpd-tests-state-read AC-5 a class name the glob does not know matches any character", () => {
  jtsrSilent(["ls docs/[[:constructor:]]"]);
});

test("jscpd-tests-state-read AC-5 a tilde prefix the follower cannot read is a path from an unknown directory", () => {
  jtsrRefuses([`cd .claude && cd .. && rm -rf ~-/${S}`, `cd .claude && cd .. && rm -rf ~1/${S}`, `cd .claude && rm -rf ~+/${S}`]);
});

test('jscpd-tests-state-read AC-5 a locale string $"..." is read as the double-quoted string', () => {
  jtsrRefuses([`cd .claude && rm -rf $"${S}"`]);
});

test("jscpd-tests-state-read AC-5 a substitution ends where its script ends, past a case pattern or a comment", () => {
  jtsrRefuses([`echo "$(case x in x) cd .claude; rm -rf ${S};; esac)"`, `echo "$(case x in x) rm -rf ${STG};; esac)"`, `echo "$(cd .claude # )\nrm -rf ${S})"`]);
});

test("jscpd-tests-state-read AC-5 a substitution that does not close runs to the end of the line", () => {
  jtsrRefuses([`echo "$(cd .claude && rm -rf ${S}"`]);
});

test("jscpd-tests-state-read AC-5 a glob over a big directory is listed whole and is not refused", () => {
  const d = jtsrBig();
  const forms = Array.from({ length: 11 }, (_, k) => "./".repeat(k) + "big/*").join(" ");
  for (const c of ["ls big/* | wc -l", "rm -f big/*.tmp", `ls ${forms}`]) {
    const v = stateReadVerdict(c, d, {});
    assert.deepEqual(v, { names: false, problem: null }, `${c.slice(0, 60)} -> ${JSON.stringify(v)}`);
  }
});

test("jscpd-tests-state-read AC-5 past the brace bound a command that touches no file names the state only if an expansion may hold it", () => {
  jtsrSilent(["echo {a..z}{a..z}"]);
  jtsrRefuses([`cd .claude && echo {s,x}${S.slice(1)}{a..z}{a..z}`], {}, /more brace expansions than can be followed/);
});

test("jscpd-tests-state-read AC-5 the zsh aliases and functions that move the shell are not followed", () => {
  jtsrRefuses([`cd .claude && cd /tmp && - && echo x > ${S}/pwn`, `cd .claude && cd /tmp && 1 && echo x > ${S}/pwn`, `take .claude && echo x > ${S}/pwn`], {}, /cannot be followed past/);
});

test("jscpd-tests-state-read AC-5 env -C runs its command in the directory it names", () => {
  jtsrRefuses([`env -C .claude rm -rf ${S}`, `env --chdir=.claude rm -rf ${S}`, `env -C.claude rm -rf ${S}`, `sudo -D .claude rm -rf ${S}`]);
});

test("jscpd-tests-state-read AC-5 a zsh clobber redirection writes the word after its bang", () => {
  jtsrRefuses([`cd .claude && echo x >!${S}/out/g`, `cd .claude && echo x >>!${S}/out/g`]);
});

test("jscpd-tests-state-read AC-5 an unknown directory does not by itself name the state", () => {
  jtsrSilent([
    "source .venv/bin/activate && python3 x.py",
    ". env && npm test",
    "popd && npm test",
    'eval "$(ssh-agent -s)" && ssh-add',
    "rg cd server && npm test",
    "grep -rn CDPATH server; cd server && npm test",
    "popd && npm install x",
    "popd && sed -n p x",
    "popd && find . -name x",
    "popd && rm -r /tmp/x",
  ]);
});

test("jscpd-tests-state-read AC-5 in an unknown directory a relative operand of a command that writes names the state", () => {
  jtsrRefuses(
    ["popd && sudo rm -r x", "popd && sed -i s/a/b/ x", "popd && find . -delete", "popd && cp --target-directory=x /abs/a", "popd && echo x > out"],
    {},
    /cannot be followed past/
  );
});

test("jscpd-tests-state-read AC-5 an unquoted substitution ends where its script ends: a cd inside it does not move what follows", () => {
  jtsrSilent([`echo $(case x in x) cd .claude;; esac); rm -rf ${S}`]);
  jtsrRefuses([`echo $(cd .claude && rm -rf ${S}); ls`]);
});

test("jscpd-tests-state-read AC-5 a loop that keeps moving beyond the directory bound runs on in an unknown directory, not refused for the count", () => {
  jtsrSilent(["for x in a b; do cd docs && ls; cd ..; done", "for x in a b; do cd docs; done; ls", "case x in (x) cd docs;; esac; ls"]);
  jtsrRefuses(["for x in a b; do cd docs; done; rm -rf x"], {}, /cannot be followed past/);
  jtsrRefuses([`for x in a b; do cd docs; cd ..; cd .claude; cd ${S}; done; ls`]);
});

test("jscpd-tests-state-read AC-5 a script nested deeper than the bound runs in an unknown directory: silent when it touches no file, refused when it writes", () => {
  const deep = (inner, n = 8) => "echo " + "$(echo ".repeat(n) + inner + ")".repeat(n);
  jtsrSilent([deep("hi"), deep("hi", 40), "echo " + "$((".repeat(40) + "1" + "))".repeat(40), `echo "${deep("hi")}"`]);
  jtsrRefuses([deep("$(cd .claude && rm -rf *)")], {}, /cannot be followed past/);
  jtsrRefuses([deep(`$(rm -rf ${ST})`), deep(`$(eval 'rm -rf ${ST}')`)]);
});
