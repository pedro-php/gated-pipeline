// gate-testdb — the database the gate mechanic's `test:db` runs against (fix
// gate-followups, Defeito 1). gate-mechanic.mjs imports it; it runs nothing
// by itself.
//
// A `DATABASE_URL_TEST` that answers (a TCP connection accepted within 1.5 s
// on its host and port; a malformed URL does not answer) is used as it is.
// Otherwise the mechanic brings up a throwaway Postgres, runs `test:db`
// against it and removes it — never a silent skip. The contract with Docker:
// the program is `docker` from the PATH, or the executable in GATE_DOCKER_CMD
// (honoured like GATE_STRYKER_CMD), called directly, never through a shell,
// with only these argv:
//
//   run -d --rm --label gated.gate-testdb=<h> --label gated.gate-testdb.owner=<pid>:<start>
//       -e POSTGRES_PASSWORD -p 127.0.0.1::5432 <image>     → the id on stdout
//   port <id> 5432/tcp                                       → 127.0.0.1:<port>
//   exec <id> pg_isready -h 127.0.0.1 -U postgres            (until 0, or GATE_TESTDB_READY_MS, default 60000)
//   ps -aq --filter label=gated.gate-testdb=<h>  ·  inspect --format …   (leftovers)
//   rm -f -v <id…>
//
// `<h>` is the first 16 hex of the sha256 of the realpath of the worktree root,
// compared by equality. `<image>` is the `image` of the `postgres` service of
// docker-compose.yaml; nothing else of that service is used. The password is
// random per run and goes ONLY through the environment of the `docker` process
// (`-e` without a value) and of `test:db` (inside the URL): never in argv, a
// file or the output. Before `run`, the containers of this worktree whose
// owner (pid and start time) is dead are removed — a mechanic killed with
// SIGKILL left them. The container lives inside the caller's heavy slot: the
// caller holds `mechanic` while any of this runs, and the container is removed
// on every way out — a return, an exception, SIGINT or SIGTERM.

import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";
import { pidAlive, pidStartOf } from "./heavy-slot.mjs";
import { exitAfterFlush } from "./exit-after-flush.mjs";

export const TESTDB_LABEL = "gated.gate-testdb";
export const OWNER_LABEL = "gated.gate-testdb.owner";
const READY_DEFAULT_MS = 60_000;
const PROBE_MS = 1_500;
// A first `run` pulls the image.
const RUN_TIMEOUT_MS = 600_000;
const CALL_TIMEOUT_MS = 60_000;
const RETRY_MS = 500;
// A password shorter than this is masked only inside a URL: alone, it would
// mask every word it happens to be.
const MASK_ALONE_MIN = 8;
// A secret at least this long (the container's random password) is no word of
// any text: it is masked wherever it shows. A shorter one may be a word — a
// local `postgres` password is also a path segment, an image name and a URL
// scheme — so it is masked only where it stands as a token of its own.
const MASK_EVERYWHERE_MIN = 32;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const linesOf = (text) =>
  String(text ?? "")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);

// `<h>`: the label value of this worktree's containers.
export function worktreeLabel(root) {
  return createHash("sha256").update(realpathSync(root)).digest("hex").slice(0, 16);
}

// The `image` of the `postgres` service of a docker-compose text, or null. A
// small reader of the block form the repository uses: `services:` at the top,
// one key per service, the service's keys one level deeper.
export function postgresImage(text) {
  if (typeof text !== "string") return null;
  const rows = text.split(/\r?\n/);
  const indent = (l) => l.length - l.trimStart().length;
  const isContent = (l) => l.trim() !== "" && !l.trimStart().startsWith("#");
  const start = rows.findIndex((l) => /^services:\s*(#.*)?$/.test(l));
  if (start === -1) return null;
  let serviceIndent = null;
  let inPostgres = false;
  let keyIndent = null;
  for (const l of rows.slice(start + 1)) {
    if (!isContent(l)) continue;
    const n = indent(l);
    if (n === 0) break;
    if (serviceIndent === null) serviceIndent = n;
    if (n <= serviceIndent) {
      inPostgres = n === serviceIndent && /^postgres:\s*(#.*)?$/.test(l.trim());
      keyIndent = null;
      continue;
    }
    if (!inPostgres) continue;
    if (keyIndent === null) keyIndent = n;
    if (n !== keyIndent) continue;
    const m = /^image:\s*(\S.*?)\s*(?:\s#.*)?$/.exec(l.trim());
    if (m) return m[1].replace(/^(["'])(.*)\1$/, "$2") || null;
  }
  return null;
}

// GATE_TESTDB_READY_MS: whole milliseconds; anything else is the default.
export function readyMs(value) {
  return /^\s*\d+\s*$/.test(String(value ?? "")) ? Number(value) : READY_DEFAULT_MS;
}

// Whether a DATABASE_URL_TEST answers: a TCP connection accepted within 1.5 s
// on its host and port (5432 when none). A malformed URL does not answer. The
// URL never leaves this process (no argv, no output).
export function dbUrlReachable(url, timeoutMs = PROBE_MS) {
  let host;
  let port;
  try {
    const u = new URL(url);
    host = u.hostname.replace(/^\[(.*)\]$/, "$1");
    port = Number(u.port || 5432);
  } catch {
    return Promise.resolve(false);
  }
  if (!host || !Number.isInteger(port) || port < 1 || port > 65535) return Promise.resolve(false);
  return new Promise((resolve) => {
    let settled = false;
    const socket = connect({ host, port });
    const done = (ok) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(ok);
    };
    const timer = setTimeout(() => done(false), timeoutMs);
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
  });
}

// The secrets of a DB URL to mask: the URL itself and its password — as
// written, and decoded when it decodes — when long enough to be masked alone.
export function urlSecrets(url) {
  if (typeof url !== "string" || !url) return [];
  const out = [url];
  let raw;
  try {
    raw = new URL(url).password;
  } catch {
    return out; // a malformed URL is masked as a whole only
  }
  const add = (p) => {
    if (p.length >= MASK_ALONE_MIN && !out.includes(p)) out.push(p);
  };
  add(raw);
  try {
    add(decodeURIComponent(raw));
  } catch {
    /* a stray `%`: the password as written is the one to mask */
  }
  return out;
}

const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// `s` as a token of its own: not glued to a path or identifier character, and
// not the head of a `scheme://`, an `image:tag` or a `name.ext`.
const standingAlone = (s) => new RegExp(`(?<![\\w./-])${escapeRegExp(s)}(?![\\w/-]|[.:]\\w|:\\/\\/)`, "g");
const POSTGRES_CREDENTIALS = /(postgres(?:ql)?:\/\/)[^\s/@]+@/gi;

// `text` with the secrets replaced by `***`, longest first: a URL, or a secret
// of MASK_EVERYWHERE_MIN or more, wherever it shows; then the credentials of
// every postgres URL; then a shorter secret (≥ MASK_ALONE_MIN) only where it
// stands alone — a `postgres` password never eats the `postgres` of a scheme,
// a path or an image name, so no URL is left unrecognised and unmasked.
export function redact(text, secrets = []) {
  const list = [...new Set(secrets)].filter((x) => typeof x === "string" && x).sort((a, b) => b.length - a.length);
  const everywhere = list.filter((s) => s.includes("://") || s.length >= MASK_EVERYWHERE_MIN);
  const alone = list.filter((s) => !everywhere.includes(s) && s.length >= MASK_ALONE_MIN);
  let out = String(text ?? "");
  for (const s of everywhere) out = out.split(s).join("***");
  out = out.replace(POSTGRES_CREDENTIALS, "$1***@");
  for (const s of alone) out = out.replace(standingAlone(s), "***");
  return out;
}

const dockerProgram = () => process.env.GATE_DOCKER_CMD || "docker";

// One docker call: no shell, a bounded wait, the environment given.
function docker(root, args, { env = process.env, timeout = CALL_TIMEOUT_MS } = {}) {
  const r = spawnSync(dockerProgram(), args, { cwd: root, env, encoding: "utf8", timeout, maxBuffer: 16 * 1024 * 1024 });
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "", error: r.error ?? null };
}

const absent = (r) => r.error?.code === "ENOENT";
// Why a call failed, in a few words (its last stderr line, never an argv).
const why = (r, what) => {
  if (r.error) return `${what}: ${r.error.code ?? r.error.message}`;
  const last = linesOf(r.stderr).at(-1);
  return `${what} exit ${r.status}${last ? `: ${last.slice(0, 160)}` : ""}`;
};

// An owner label `<pid>:<start>` that names a live process.
function ownerAlive(owner) {
  const m = /^(\d+):(\d+)$/.exec(String(owner ?? ""));
  return Boolean(m) && pidAlive(Number(m[1]), Number(m[2]));
}

// AC-4: the containers labelled with exactly this worktree's `<h>` whose
// owner is not alive are removed; nothing else is touched. `absent`: the
// program could not be launched.
function removeLeftovers(root, h) {
  const ps = docker(root, ["ps", "-aq", "--filter", `label=${TESTDB_LABEL}=${h}`]);
  if (absent(ps)) return { absent: true, removed: [] };
  const ids = ps.status === 0 ? linesOf(ps.stdout) : [];
  if (!ids.length) return { absent: false, removed: [] };
  const seen = docker(root, ["inspect", "--format", "{{.Id}} {{json .Config.Labels}}", ...ids]);
  const dead = [];
  for (const line of linesOf(seen.stdout)) {
    const cut = line.indexOf(" ");
    if (cut < 1) continue;
    let labels = null;
    try {
      labels = JSON.parse(line.slice(cut + 1));
    } catch {
      continue;
    }
    if (labels?.[TESTDB_LABEL] !== h || ownerAlive(labels[OWNER_LABEL])) continue;
    dead.push(line.slice(0, cut));
  }
  if (dead.length) docker(root, ["rm", "-f", "-v", ...dead]);
  return { absent: false, removed: dead };
}

// The host port of `docker port <id> 5432/tcp` (`127.0.0.1:<port>`), or null.
function hostPort(text) {
  for (const l of linesOf(text)) {
    const m = /^127\.0\.0\.1:(\d+)$/.exec(l);
    if (m && Number(m[1]) >= 1 && Number(m[1]) <= 65535) return Number(m[1]);
  }
  return null;
}

// `pg_isready` inside the container until it answers 0 or `ms` run out.
// The waits between tries are timers, so a signal is handled meanwhile.
async function ready(root, id, ms) {
  const deadline = Date.now() + ms;
  for (;;) {
    const left = deadline - Date.now();
    const r = docker(root, ["exec", id, "pg_isready", "-h", "127.0.0.1", "-U", "postgres"], {
      timeout: Math.max(1_000, Math.min(CALL_TIMEOUT_MS, left)),
    });
    if (r.status === 0) return true;
    if (Date.now() >= deadline) return false;
    await sleep(Math.min(RETRY_MS, Math.max(0, deadline - Date.now())));
  }
}

// AC-2/AC-3/AC-4, R-4..R-6: runs `use(url)` against a throwaway Postgres and
// returns what it returned (`tail` masked), or `{ failure }` when the
// container did not come up — then `use` never runs. The caller holds the
// heavy slot for the whole call.
export async function withThrowawayPostgres(root, use) {
  const compose = join(root, "docker-compose.yaml");
  const image = postgresImage(existsSync(compose) ? readFileSync(compose, "utf8") : null);
  if (!image) return { failure: "container did not come up (docker-compose.yaml has no image for the postgres service)" };
  const h = worktreeLabel(root);
  if (removeLeftovers(root, h).absent) return { failure: "docker missing" };

  const password = randomBytes(24).toString("hex");
  const box = { id: null, removed: false };
  const remove = () => {
    if (!box.id || box.removed) return;
    box.removed = true;
    docker(root, ["rm", "-f", "-v", box.id]);
  };
  // R-4: on SIGINT/SIGTERM the container goes first, while the slot is still
  // held (prepended: before the heavy slot's own handler releases it). With no
  // other handler left, the signal ends the process as it would have.
  const onSignal = (sig) => {
    remove();
    if (process.listenerCount(sig) <= 1) exitAfterFlush(sig === "SIGINT" ? 130 : 143);
  };
  const onTerm = () => onSignal("SIGTERM");
  const onInt = () => onSignal("SIGINT");
  process.prependListener("SIGTERM", onTerm);
  process.prependListener("SIGINT", onInt);
  try {
    const owner = `${process.pid}:${pidStartOf(process.pid) ?? 0}`;
    const run = docker(
      root,
      ["run", "-d", "--rm", "--label", `${TESTDB_LABEL}=${h}`, "--label", `${OWNER_LABEL}=${owner}`, "-e", "POSTGRES_PASSWORD", "-p", "127.0.0.1::5432", image],
      { env: { ...process.env, POSTGRES_PASSWORD: password }, timeout: RUN_TIMEOUT_MS },
    );
    if (absent(run)) return { failure: "docker missing" };
    const id = linesOf(run.stdout).at(-1) ?? "";
    // An id printed by a failed run is still a container to remove.
    if (/^[0-9a-f]{12,64}$/.test(id)) box.id = id;
    if (run.status !== 0 || !box.id) return { failure: `container did not come up (${why(run, "docker run")})` };
    const port = hostPort(docker(root, ["port", box.id, "5432/tcp"]).stdout);
    if (!port) return { failure: "container did not come up (docker port did not report the port)" };
    const ms = readyMs(process.env.GATE_TESTDB_READY_MS);
    if (!(await ready(root, box.id, ms))) return { failure: `container did not become ready (pg_isready in ${ms} ms)` };
    const url = `postgresql://postgres:${password}@127.0.0.1:${port}/postgres`;
    const result = await use(url);
    return { ...result, tail: redact(result?.tail, [url, password]) };
  } finally {
    remove();
    process.off("SIGTERM", onTerm);
    process.off("SIGINT", onInt);
  }
}
