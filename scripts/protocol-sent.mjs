// Fix token-cut-stage-session-slices-effort (AC-14..AC-16, R-3): the registry of
// protocol slices already sent to a recipient — one file per recipient,
// `<root>/.claude/state/protocol-sent/<recipient>.json` = { <slice>: { sha, at } },
// written only by that recipient's calls (tmp + rename). Every failure is
// swallowed: an unreadable registry reads as empty, a failed write leaves the
// reply whole.
import { cli as gcli, cliShort as gcliShort } from "./plugin-root.mjs";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const RECIPIENT_RE = /^(main|agent|anon)-[A-Za-z0-9_-]{1,128}$/;
export const MAX_RECIPIENTS = 50;

export const sha256 = (text) => createHash("sha256").update(text).digest("hex");
export const sentDir = (root) => join(root, ".claude", "state", "protocol-sent");
const fileOf = (root, r) => join(sentDir(root), `${r}.json`);

export function readSent(root, r) {
  try {
    const v = JSON.parse(readFileSync(fileOf(root, r), "utf8"));
    return v && typeof v === "object" && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
}

// Rewrite the file of `r` with `reg`, then keep the 50 most recently modified.
export function writeSent(root, r, reg) {
  if (!RECIPIENT_RE.test(r)) return;
  try {
    const dir = sentDir(root);
    mkdirSync(dir, { recursive: true });
    const tmp = join(dir, `${r}.${process.pid}.tmp`);
    writeFileSync(tmp, JSON.stringify(reg));
    renameSync(tmp, fileOf(root, r));
    const files = readdirSync(dir)
      .filter((n) => n.endsWith(".json"))
      .map((n) => ({ n, t: statSync(join(dir, n)).mtimeMs }))
      .sort((x, y) => y.t - x.t || (x.n < y.n ? 1 : -1));
    for (const f of files.slice(MAX_RECIPIENTS)) rmSync(join(dir, f.n), { force: true });
  } catch {
    /* the reply goes on whole */
  }
}

export function clearSent(root, r) {
  try {
    if (RECIPIENT_RE.test(r)) rmSync(fileOf(root, r), { force: true });
  } catch {
    /* nothing to forget */
  }
}

export function clearAllSent(root) {
  try {
    rmSync(sentDir(root), { recursive: true, force: true });
  } catch {
    /* nothing to forget */
  }
}

// The `protocol` key for a recipient holding `reg`: the slices it already has
// with the same text are skipped (`unchanged`, `again`); `markdown` is the
// rest. Returns the key and the registry to commit once the reply is certain.
export function dedupe(protocol, reg, textOf) {
  const next = { ...reg };
  const at = new Date().toISOString();
  const sent = [];
  const skipped = [];
  for (const id of protocol.slices) {
    const text = textOf(id);
    const sha = sha256(text);
    if (reg[id]?.sha === sha) skipped.push(id);
    else {
      sent.push(text);
      next[id] = { sha, at };
    }
  }
  const key = { ...protocol, markdown: sent.join("\n\n") };
  if (skipped.length) {
    key.unchanged = skipped;
    key.again = `${gcli("wf")} protocol <id> --again`;
  }
  return { key, next };
}
