// Stop gate. After `specs` the pipeline runs to completion by itself: block
// stopping until the stage reaches "done". `specs` never holds the turn — it
// is where the user is asked. An item of the old flow (no `flow`) still obeys
// its `mode`: only `auto` is held.
//
// Every branch below exists to guarantee the block is ESCAPABLE. A Stop hook
// that blocks without the state changing re-fires forever, so the gate opens
// when: Claude Code says it already forced a continuation (stop_hook_active),
// the item explicitly handed control back (`wf await`, specs only), the item
// belongs to a different or dead session, or the same stage has been blocked
// too many times.
//
// Every release ends the hook with `await exitAfterFlush(0)`: exit 0, and
// nothing after it runs.

import { cli as gcli, cliShort as gcliShort } from "./plugin-root.mjs";
import { readHookInput, findRoot, ownRoot, readState, writeState, isLive, isLegacy, stamp } from "./state.mjs";
import { exitAfterFlush } from "./exit-after-flush.mjs";
import { L } from "./locale.mjs";

// Loaded lazily: a tree whose hooks predate heavy-slot.mjs (or a copy of this
// hook without it) must still gate stops — with no heavy step to see.
let heavyStepRunning = () => false;
let heavyConfig = () => ({});
let heavyLastPreemptAt = () => null;
try {
  ({ heavyStepRunning, heavyConfig, heavyLastPreemptAt = () => null } = await import("./heavy-slot.mjs"));
} catch {
  /* no heavy-slot.mjs next to this hook */
}

// Same stage blocked this many times in a row -> the turn is not progressing.
// Hand control back rather than spinning.
const MAX_STOP_ROUNDS = 3;

// How long one wait episode on a heavy step may release stops before the hook
// asks for `wf.mjs bail`. Read from the heavy-queue configuration at each
// check (pipeline-examples-autonomy AC-52), 12 h when it cannot be read.
function waitCeilingHours(root) {
  try {
    const hours = heavyConfig({ root }).waitCeilingHours;
    return Number(hours) > 0 ? Number(hours) : 12;
  } catch {
    return 12;
  }
}

const input = readHookInput();
// The harness runs "$CLAUDE_PROJECT_DIR/.claude/hooks/guard-completion.mjs",
// i.e. the MAIN checkout's copy, even when the session lives in a worktree.
// So the script's own location is the wrong key here: it would read the main
// tree's state and leave every worktree session ungated. The payload's cwd is
// the session's tree, which is the one `wf` writes from. ownRoot() is only a
// fallback for a payload with no usable cwd.
const root = input.cwd ? findRoot(input.cwd) : ownRoot();
const state = readState(root);

// Claude Code sets this when the previous stop was already hook-blocked.
// Never block twice in a row: this single check is what bounds the loop.
if (input.stop_hook_active) await exitAfterFlush(0);

// No item, still in specs, already done -> stopping is normal.
if (!state || !state.stage || state.stage === "done" || state.stage === "specs") await exitAfterFlush(0);
// An old item in pause mode stops between stages, as it always did.
if (isLegacy(state) && state.mode !== "auto") await exitAfterFlush(0);

// Stale or foreign item: an abandoned worktree must not gate unrelated work.
// Checked BEFORE the hand-back below, which mutates state — otherwise any
// session could consume a pending question it never saw, and reset the
// counters of an item it does not own.
// A live heavy step of this tree is the item at work, however long ago its
// state was last written: without it the wait ceiling below, as long as the
// staleness window or longer, could never be reached.
const heavy = heavyStepRunning(root);
if (!isLive(heavy ? stamp(state) : state, input.session_id)) await exitAfterFlush(0);

// The item asked for the user (`wf await`, recorded in specs). The gate must
// permit that stop — ONCE. Clearing it here is what keeps it a hand-back
// instead of an off switch: `stage` is not guaranteed to follow.
if (state.awaitingUser) {
  const { awaitingUser, ...rest } = state;
  writeState(root, { ...rest, stopRounds: {} });
  await exitAfterFlush(0);
}

// fix heavy-step-queue: the agent launched a heavy step (mechanic, premutate,
// `heavy-slot.mjs run`) in the background and is waiting for the harness to
// wake it when the step exits. That wait is not "not progressing": release the
// stop without counting it. The wait is bounded per episode — `heavyWait`
// starts at the first released stop of this stage and is cleared by any stop
// with no heavy step alive — so a queue stuck past the ceiling ends the run
// through `wf.mjs bail`, which ends the step. Nothing is ever killed here.
const { heavyWait, ...withoutWait } = state;
let base = state;
let ceilingHit = null;
let ceilingHours = null;
if (heavy) {
  const now = Date.now();
  let since = heavyWait?.stage === state.stage ? Date.parse(heavyWait.since) : NaN;
  if (Number.isNaN(since)) {
    writeState(root, { ...state, heavyWait: { stage: state.stage, since: new Date(now).toISOString() } });
    await exitAfterFlush(0);
  }
  // fix heavy-queue-hotfix-priority-preempt (AC-18): a step of this worktree
  // that gave its slot to a hotfix after the episode began restarts it — the
  // ceiling counts from that preemption, not from the first wait.
  const preempted = Date.parse(heavyLastPreemptAt(root) ?? "");
  if (preempted > since) {
    since = preempted;
    base = { ...state, heavyWait: { stage: state.stage, since: new Date(preempted).toISOString() } };
    writeState(root, base);
  }
  ceilingHours = waitCeilingHours(root);
  if (now - since <= ceilingHours * 3_600_000) await exitAfterFlush(0);
  ceilingHit = Math.floor((now - since) / 3_600_000);
} else if (heavyWait !== undefined) {
  base = withoutWait;
}

const rounds = { ...(base.stopRounds || {}) };
rounds[state.stage] = (rounds[state.stage] || 0) + 1;
writeState(root, { ...base, stopRounds: rounds });

if (rounds[state.stage] > MAX_STOP_ROUNDS) await exitAfterFlush(0);

// `bail` is the one way out of a run that cannot go on, and it is refused in
// docs — there the way out is the page and `finish`.
const inDocs = state.stage === "docs";
const next = inDocs
  ? `Docs is the last stage: publish the summary page, paste its link under '## ${L("heading.publishedSummary")}' in the item doc, then complete the item with \`${gcli("wf")} finish\` — that is the only way to reach 'done'.`
  : `Advance with \`${gcli("wf")} stage <next>\` and keep going.`;
const waited =
  ceilingHit === null
    ? ""
    : `A heavy step of this worktree has kept this stage waiting for ${ceilingHit}h (ceiling ${ceilingHours}h per wait). ` +
      (inDocs ? "" : `End the run: \`${gcli("wf")} bail "heavy queue for ${ceilingHit}h"\` — it ends that step and frees its slot. `);

process.stdout.write(
  JSON.stringify({
    decision: "block",
    reason:
      waited +
      `"${state.item}" is at the '${state.stage}' stage, not done ` +
      `(stop ${rounds[state.stage]}/${MAX_STOP_ROUNDS} at this stage). ` +
      next +
      (inDocs
        ? ""
        : ` The run does not stop in the middle: if it cannot go on, end it with \`${gcli("wf")} bail "<reason>"\`` +
          " — straight to docs, and the page says DO NOT MERGE.") +
      " Do not hand-edit .claude/state/.",
  })
);
exitAfterFlush(0);
