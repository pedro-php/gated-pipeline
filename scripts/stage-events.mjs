// Feature token-ledger — AC-4: one line per accepted stage-moving command in
// `stage-events.jsonl`, next to the gate ledger. The line carries ids and
// times only: never the bail reason or any other command text.
import { appendFileSync, mkdirSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { ledgerDir } from "./gate-stats.mjs";

// Appends `{ slug, startToken, event, stage, round, at }` in ONE write (file
// 0600, directory 0700 when missing). Never throws: a failure only warns on
// stderr, the command goes on. Returns `{ written }` or `{ error }`.
export function appendStageEvent(root, event) {
  try {
    // An explicit absolute GATE_STATS_DIR is taken as given (the tree-boundary
    // check of the lens ledger does not apply to a log of ids and times).
    const given = process.env.GATE_STATS_DIR;
    const where = given && isAbsolute(given) ? { dir: resolve(given) } : ledgerDir(root);
    if (where.error) throw Object.assign(new Error(where.error), { code: "EINVAL" });
    const line =
      JSON.stringify({
        slug: event.slug,
        startToken: event.startToken,
        event: event.event,
        stage: event.stage,
        round: Number.isInteger(event.round) ? event.round : null,
        at: event.at,
      }) + "\n";
    mkdirSync(where.dir, { recursive: true, mode: 0o700 });
    const file = join(where.dir, "stage-events.jsonl");
    appendFileSync(file, line, { mode: 0o600 });
    return { written: file };
  } catch (e) {
    const code = e?.code ?? "UNKNOWN";
    process.stderr.write(`stage-events: não gravado (${code})\n`);
    return { error: code };
  }
}
