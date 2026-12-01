// premutate-server-rapido AC-11: the `gate-progress` Stryker reporter. With GATE_MUTATE_PROGRESS set it
// records the plan (`onMutationTestingPlanReady`) and every judged mutant (`onMutantTested`) in that file
// (format 1: the header gate-mutate wrote, `plan`, `mutants`, `entries`), the file always whole (see below).
//
// Two forms of a mutant meet here. The plan hands over Stryker's own mutant, positions zero-based; a judged
// mutant comes in report form (`toSchemaLocation`: one-based, as in mutation.json). The key of a mutant is
// the sha256 of its plan form (`mutantIdentity`), and the judged one takes the key its plan gave it (same
// Stryker id), so an entry always matches its plan. Every position written to the file — `mutants` and
// `entries` — is in report form: gate-mutate builds `--mutate` ranges and span checks from them.
//
// Durability and cost. Every judged mutant is in the file when `onMutantTested` returns, so a SIGKILL (agent
// kill, cgroup OOM) loses nothing judged; and the file changes only by a rename of a copy over it, so a kill
// in the middle of a write (the kernel cuts a write at a page boundary when a SIGKILL is pending) never
// leaves it half written. The reporter keeps a shadow: a second file, `<file>.shadow-a` or `-b`, with the
// same bytes as the file. A new entry is written into the shadow in place (`,<entry>]}` over its closing
// `]}`), the file gets the other shadow name as a hard link, the shadow is renamed over the file, and the
// old file, under that other name, takes the same bytes and is the next shadow: a few system calls,
// whatever the size of the file. The file is written whole (temp copy `<file>.tmp` + rename, then a new
// shadow) for the plan, for an entry that replaces one of the same (key, pass), for the first write of this
// process, and whenever the file or the shadow is not what this process last wrote (another writer, a write
// that failed). A write that fails leaves the file as it was and loses its entry (AC-11.j). Nothing reads a
// temp copy or a shadow: `wrapUp` removes the shadows, and the next whole write replaces or removes what a
// dead process left (`progressShadows`).
import { createHash } from 'node:crypto';
import { closeSync, fstatSync, linkSync, openSync, readFileSync, renameSync, rmSync, statSync, writeSync } from 'node:fs';
import { basename, dirname, relative } from 'node:path';

const FORMAT = 1;

// The identity of a mutant in Stryker's plan form (zero-based positions).
export function mutantIdentity(m) {
  const { start, end } = m.location;
  return createHash('sha256')
    .update(JSON.stringify([m.fileName, m.mutatorName, m.replacement, start.line, start.column, end.line, end.column]))
    .digest('hex');
}

// Stryker's positions are zero-based; the report's (mutation.json, onMutantTested) one-based.
const shifted = (l, d) => ({ start: { line: l.start.line + d, column: l.start.column + d }, end: { line: l.end.line + d, column: l.end.column + d } });
export const toSchemaLocation = (l) => shifted(l, 1);
export const fromSchemaLocation = (l) => shifted(l, -1);
// The key of a mutant given in report form: the key its plan gave it.
export const schemaIdentity = (m) => mutantIdentity({ ...m, location: fromSchemaLocation(m.location) });

// A test file as the report's `testFiles` keys it: relative to the package (Stryker's cwd), `/`-separated.
const reportFile = (fileName) => relative(process.cwd(), fileName).replace(/\\/g, '/');
const slotOf = (e) => `${e.key}|${e.pass}`;

function load(file) {
  try {
    const data = JSON.parse(readFileSync(file, 'utf8'));
    if (data && data.format === FORMAT && Array.isArray(data.entries)) return data;
  } catch {
    /* a missing or broken file starts empty */
  }
  return { format: FORMAT, plan: {}, entries: [] };
}

function packageLabel(file) {
  const rel = relative(dirname(dirname(dirname(file))), process.cwd());
  return !rel || rel.startsWith('..') ? basename(process.cwd()) : rel;
}

// The file up to the first entry: the header with `entries` last, its closing `]}` cut.
const headText = (head) => JSON.stringify({ ...head, entries: [] }).slice(0, -2);

// The two names a shadow of the progress file `file` takes; nothing reads them.
export const progressShadows = (file) => [`${file}.shadow-a`, `${file}.shadow-b`];

// All of `buf` at `pos`: a short write goes on from where it stopped, until done or an error says why not.
function writeAll(fd, buf, pos) {
  for (let done = 0; done < buf.length; ) {
    const n = writeSync(fd, buf, done, buf.length - done, pos + done);
    if (n <= 0) throw Object.assign(new Error('nothing written'), { code: 'EIO' });
    done += n;
  }
}

function closeQuietly(fd) {
  if (fd === null) return;
  try {
    closeSync(fd);
  } catch {
    /* already gone */
  }
}

function removeQuietly(path) {
  try {
    rmSync(path, { force: true });
  } catch {
    /* a temp name only: never read */
  }
}

class GateProgressReporter {
  static inject = ['logger'];

  constructor(logger) {
    this.logger = logger;
    this.file = process.env.GATE_MUTATE_PROGRESS || '';
    const pass = Number(process.env.GATE_MUTATE_PASS);
    this.pass = pass >= 1 && pass <= 3 ? pass : 1;
    this.names = new Map();
    this.keyById = new Map();
    if (!this.file) return;
    this.pkg = packageLabel(this.file);
    this.tmp = `${this.file}.tmp`;
    this.shadows = progressShadows(this.file);
    const { entries, ...head } = load(this.file);
    // What the file holds: the header, the serialized entries and where each (key, pass) sits.
    this.head = head;
    this.headText = headText(head);
    this.saved = entries.map((e) => JSON.stringify(e));
    this.at = new Map(entries.map((e, i) => [slotOf(e), i]));
    // A header change (the plan) the next write takes.
    this.nextHead = null;
    // The two copies this process wrote, `size` bytes each: `live` (open on the file) and `shadow` (open, at
    // `shadow.path`). Null until the first write, and after a write fails or a copy is not the one written.
    this.pair = null;
  }

  onDryRunCompleted(event) {
    const tests = event?.result?.tests ?? [];
    for (const t of tests) this.names.set(String(t.id), t.fileName ? `${reportFile(t.fileName)} › ${t.name}` : t.name);
  }

  onMutationTestingPlanReady(event) {
    if (!this.file) return;
    const plans = event?.mutantPlans ?? [];
    const keys = plans.map((p) => mutantIdentity(p.mutant));
    plans.forEach((p, i) => {
      if (p.mutant.id !== undefined && p.mutant.id !== null) this.keyById.set(String(p.mutant.id), keys[i]);
    });
    const head = this.nextHead ?? this.head;
    const plan = { ...(head.plan ?? {}) };
    const known = plan[this.pkg] ?? [];
    const seen = new Set(known);
    plan[this.pkg] = known.length ? [...known, ...keys.filter((k) => !seen.has(k))] : keys;
    const mutants = { ...(head.mutants ?? {}) };
    plans.forEach(({ mutant: m }, i) => {
      mutants[keys[i]] = { file: m.fileName, location: toSchemaLocation(m.location), mutatorName: m.mutatorName, replacement: m.replacement };
    });
    this.nextHead = { ...head, plan, mutants };
    // Written right away: the plan comes once per Stryker run, before any verdict.
    this.write(null);
  }

  // The entry is in the file, or lost with a failed write (AC-11.j), when this returns; never rejects.
  onMutantTested(result) {
    if (!this.file) return Promise.resolve();
    const named = (ids) => (ids ?? []).map((id) => this.names.get(String(id)) ?? String(id));
    const entry = {
      key: this.keyById.get(String(result.id)) ?? schemaIdentity(result),
      pkg: this.pkg,
      file: result.fileName,
      location: result.location,
      mutatorName: result.mutatorName,
      replacement: result.replacement,
      status: result.status,
      statusReason: result.statusReason ?? null,
      static: Boolean(result.static),
      testsCompleted: result.testsCompleted ?? 0,
      killedBy: named(result.killedBy),
      coveredBy: named(result.coveredBy),
      duration: result.duration ?? 0,
      pass: this.pass,
    };
    // One entry per mutant per pass: a later report of the same (key, pass) replaces the earlier one.
    this.write([slotOf(entry), JSON.stringify(entry)]);
    return Promise.resolve();
  }

  // The run is over: the shadows go, the file stays for gate-mutate.
  wrapUp() {
    this.drop();
    if (this.file) for (const name of this.shadows) removeQuietly(name);
    return Promise.resolve();
  }

  drop() {
    const p = this.pair;
    this.pair = null;
    if (!p) return;
    closeQuietly(p.live.fd);
    closeQuietly(p.shadow.fd);
  }

  failed(e) {
    this.logger.warn(`progress write failed: ${e?.code ?? 'UNKNOWN'}`);
  }

  // Writes the header change and/or one entry: through the shadow when it can (see the header), else whole.
  write(item) {
    if (item && !this.nextHead && !this.at.has(item[0]) && this.append(item)) return;
    this.rewrite(item);
  }

  // The file and the shadow are still the copies this process wrote: same inode, same length.
  unchanged(p) {
    try {
      const f = statSync(this.file);
      const s = statSync(p.shadow.path);
      return f.ino === p.live.ino && f.dev === p.live.dev && s.ino === p.shadow.ino && s.dev === p.shadow.dev && f.size === p.size && s.size === p.size;
    } catch {
      return false;
    }
  }

  // Adds a new entry through the shadow; false when there is no shadow to trust, so the caller writes whole.
  append([slot, json]) {
    const p = this.pair;
    if (!p || !this.unchanged(p)) {
      this.drop();
      return false;
    }
    const tail = Buffer.from(`${this.saved.length ? ',' : ''}${json}]}`);
    const at = p.size - 2;
    const next = p.shadow.path === this.shadows[0] ? this.shadows[1] : this.shadows[0];
    let named = false;
    try {
      // 1. The shadow, which nobody reads, takes the entry.
      writeAll(p.shadow.fd, tail, at);
      // 2. The file keeps a name once the shadow takes its place: it is the next shadow. Without that name
      //    the entry still goes in; the next write is whole.
      try {
        linkSync(this.file, next);
        named = true;
      } catch {
        /* no next shadow */
      }
      // 3. One rename puts the shadow, whole, in the place of the file.
      renameSync(p.shadow.path, this.file);
    } catch (e) {
      if (named) removeQuietly(next);
      this.drop();
      this.failed(e);
      return true;
    }
    this.at.set(slot, this.saved.length);
    this.saved.push(json);
    // 4. The old file, under its other name, takes the same bytes and is the shadow from now on.
    const old = p.live;
    p.live = { fd: p.shadow.fd, ino: p.shadow.ino, dev: p.shadow.dev };
    p.size = at + tail.length;
    try {
      if (!named) throw new Error('no name');
      writeAll(old.fd, tail, at);
      p.shadow = { ...old, path: next };
    } catch {
      closeQuietly(old.fd);
      closeQuietly(p.live.fd);
      if (named) removeQuietly(next);
      this.pair = null;
    }
    return true;
  }

  // The header and every entry, `item` in its place, through a temp copy and a rename, then a new shadow;
  // a failed write drops `item` and the header change.
  rewrite(item) {
    this.drop();
    const head = this.nextHead ?? this.head;
    this.nextHead = null;
    const text = head === this.head ? this.headText : headText(head);
    const parts = this.saved.slice();
    let placed = null;
    if (item) {
      const i = this.at.get(item[0]);
      if (i === undefined) {
        placed = parts.length;
        parts.push(item[1]);
      } else parts[i] = item[1];
    }
    const whole = Buffer.from(`${text}${parts.join(',')}]}`);
    let fd = null;
    try {
      fd = openSync(this.tmp, 'w');
      writeAll(fd, whole, 0);
      renameSync(this.tmp, this.file);
    } catch (e) {
      closeQuietly(fd);
      this.failed(e);
      return;
    }
    this.head = head;
    this.headText = text;
    this.saved = parts;
    if (placed !== null) this.at.set(item[0], placed);
    this.pair = this.shadowOf(fd, whole);
  }

  // A second copy of `whole`, a new file under the first shadow name, beside the file `live` holds; null when
  // it cannot be made.
  shadowOf(live, whole) {
    let fd = null;
    try {
      // What a dead process left under a shadow name: an old shadow, or a second name of an old file.
      for (const name of this.shadows) removeQuietly(name);
      fd = openSync(this.shadows[0], 'wx');
      writeAll(fd, whole, 0);
      const a = fstatSync(live);
      const b = fstatSync(fd);
      return { size: whole.length, live: { fd: live, ino: a.ino, dev: a.dev }, shadow: { fd, ino: b.ino, dev: b.dev, path: this.shadows[0] } };
    } catch {
      closeQuietly(fd);
      closeQuietly(live);
      removeQuietly(this.shadows[0]);
      return null;
    }
  }
}

export const strykerPlugins = [{ kind: 'Reporter', name: 'gate-progress', injectableClass: GateProgressReporter }];
