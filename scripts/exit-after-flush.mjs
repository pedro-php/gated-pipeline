// exitAfterFlush(code) — end a hook only once what it wrote reached the reader
// (fix gate-mutate-stdout-truncated).
//
// On a pipe, Node writes stdout and stderr asynchronously: `write(big)` followed
// by an immediate exit hands the kernel what fits in the pipe and drops the
// rest — `wf.mjs round premutate` received 146 176 bytes of a 2 MB gate-mutate
// JSON. This helper records the code, waits until both streams handed
// everything to the kernel, and only then ends the process with that code:
//
//   - nothing pending (small output, a file, a TTY, a reader already gone):
//     it ends right away, synchronously — the call does not return;
//   - output still on its way: it waits for stdout and stderr together and
//     returns a promise that never settles, so callers `return
//     exitAfterFlush(n)` or `await exitAfterFlush(n)` and nothing of theirs
//     runs after it — but a callback they scheduled before the call (a timer,
//     a write callback) still runs while the output drains: the helper cannot
//     cancel it;
//   - a reader that closed (EPIPE) or a destroyed stream ends the wait for that
//     stream; a write error never changes the code (a block stays a block) and
//     never becomes an unhandled 'error' with a stack;
//   - a reader that stalls is waited for HOOK_FLUSH_TIMEOUT_MS at most (30 s by
//     default; an invalid, zero or negative value means the default): then the
//     undelivered rest is dropped and the process ends with the code anyway.
//     The window is one of no progress, not a deadline: it starts over every
//     time the reader takes something, so a reader that reads slowly but keeps
//     reading (`wf.mjs get | <slow consumer>`) gets everything, as it did when
//     the hooks ended naturally.
//
// The first call wins: a later one changes neither the code nor the output.
// While ending, an exception still thrown by the caller's stack (a guard
// unwinding past its decision) is swallowed: it would never have run had the
// process ended at the call.

const DEFAULT_TIMEOUT_MS = 30_000;
// The longest window honoured (~24.8 days, the timers' own limit): a bigger
// value is clamped to it.
const MAX_TIMEOUT_MS = 2_147_483_647;
// The wait looks at what is still on its way every tenth of the window, and at
// least this often: a stall is seen at most this late.
const MAX_LOOK_MS = 250;

const streams = () => [process.stdout, process.stderr];
const ignore = () => {};

let ending = null;

function exitCodeOf(code) {
  return Number.isInteger(code) && code >= 0 && code <= 255 ? code : 1;
}

function flushTimeoutMs() {
  const ms = Number(process.env.HOOK_FLUSH_TIMEOUT_MS);
  return Number.isFinite(ms) && ms > 0 ? Math.min(ms, MAX_TIMEOUT_MS) : DEFAULT_TIMEOUT_MS;
}

// Bytes accepted by the stream and not yet handed to the kernel. A destroyed
// stream delivers nothing more: nothing to wait for.
const pendingIn = (stream) => !stream.destroyed && stream.writableLength > 0;

// What one stream still has to hand over, as two counts: the bytes it holds
// (`writableLength`: the chunk being written and those queued behind it) and,
// of the chunk being written, what libuv has not given the kernel yet
// (`_handle.writeQueueSize`). One big write — the whole `wf.mjs get` state is
// one — keeps `writableLength` still until its last byte left: only the
// second count moves while it drains. A destroyed stream holds nothing.
function backlogOf(stream) {
  if (stream.destroyed) return [0, 0];
  const queued = stream._handle?.writeQueueSize;
  return [stream.writableLength, Number.isFinite(queued) ? queued : 0];
}

// Did something leave the process between two looks? A finished chunk shrinks
// what the stream holds, a chunk still draining shrinks the libuv queue.
// Output written meanwhile only grows them: it is not progress.
const progressed = ([held, queued], [heldNow, queuedNow]) => heldNow < held || queuedNow < queued;

// Calls `onStall` once neither stream progressed for `windowMs`. The window
// starts over at every delivery: a reader that stopped is given up on
// `windowMs` after its last read, one that keeps reading is never cut.
function whenStalled(windowMs, onStall) {
  let seen = streams().map(backlogOf);
  let movedAt = performance.now();
  const look = () => {
    const now = streams().map(backlogOf);
    if (now.some((backlog, i) => progressed(seen[i], backlog))) movedAt = performance.now();
    seen = now;
    if (performance.now() - movedAt >= windowMs) onStall();
  };
  setInterval(look, Math.min(Math.ceil(windowMs / 10), MAX_LOOK_MS)).unref();
}

// Settles once everything written to `stream` before now was handed over, or
// can no longer be: the write failed (EPIPE), the stream errored or closed.
function flushed(stream) {
  return new Promise((resolve) => {
    let settled = false;
    const settle = () => {
      if (settled) return;
      settled = true;
      stream.off("error", settle);
      stream.off("close", settle);
      stream.off("finish", settle);
      resolve();
    };
    stream.on("error", settle);
    stream.on("close", settle);
    // An ended stream takes no more writes: it is flushed when it finishes.
    if (stream.writableEnded) {
      stream.on("finish", settle);
      return;
    }
    try {
      // Writes complete in order: the callback of this empty write runs once
      // every earlier chunk was handed over, or failed.
      stream.write("", settle);
    } catch {
      settle();
    }
  });
}

/**
 * Ends the process with `code` once stdout and stderr are flushed, or once the
 * reader took nothing for HOOK_FLUSH_TIMEOUT_MS. `code` missing or not an
 * integer in [0, 255] → 1.
 * @param {number} [code]
 * @returns {Promise<never>}
 */
export function exitAfterFlush(code) {
  if (ending) return ending;
  const exitCode = exitCodeOf(code);
  process.exitCode = exitCode;
  ending = new Promise(() => {});
  const terminate = () => process.exit(exitCode);
  // A reader that went away (`wf.mjs get | head`) fails the writes with EPIPE:
  // from here on that is never an unhandled 'error' (a stack, exit 1).
  for (const stream of streams()) stream.on("error", ignore);
  const pending = streams().filter(pendingIn);
  // Everything is already with the kernel: end now, the call does not return.
  if (!pending.length) terminate();
  process.on("uncaughtException", ignore);
  whenStalled(flushTimeoutMs(), terminate);
  Promise.all(pending.map(flushed)).then(terminate);
  return ending;
}
