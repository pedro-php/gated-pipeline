**2. Mechanic** — run `node .claude/hooks/gate-mechanic.mjs` yourself (`--json` for the JSON FACTS).
It runs everything in [Mechanic checklist](mechanic-checklist.md) and prints the FACTS block plus the
routed `Lenses:` line. No agent, no verdict — the vote is yours.

**The print is lean; the file is whole.** Every run writes the round's FACTS file
`facts-round-<n>.md` (shape: [FACTS](mechanic-facts.md)). The print shows at most 10 `Changed files`
(then `- … +<N> (Full output: …)`), cuts a key line past 1500 characters (`… (+<N> chars — Full
output)`; indented failure lines stay whole) and ends with `Full output: <path>` right after `FACTS
file: <n> lines` — the count the judges page the file by. `--full` prints the FACTS whole; `--json` is
unchanged. Judges and the vote read the file.

**Heavy steps run in the background.** Launch `node .claude/hooks/gate-mechanic.mjs` and
`node .claude/hooks/wf.mjs round premutate` with Bash `run_in_background: true` — never in the
foreground, where the 10-minute Bash ceiling hits while the step waits in the queue. Meanwhile do
independent work (spec extract, judge prompts, doc rows), never anything that edits the tree under
test; the harness notifies you when the command exits. The Stop hook releases a stop while a heavy
step of this worktree is alive, without counting it. Past the wait ceiling of one wait episode
(`waitCeilingHours` of the machine config, 12 h by default) it blocks: end the run with `node
.claude/hooks/wf.mjs bail "fila pesada há <N>h"` (it stops this worktree's own step, frees its slot,
goes to `docs`; never another worktree's step).

**Subagents poll.** Wait for a launched worker with `test-output.mjs wait-agent <transcript file>` (Bash `timeout: 178000`;
exit 124 = still running: wait again; exit 3 = the worker stopped without a report: relaunch it once, a second exit 3 of
the step `wf.mjs bail`; no `sleep` loop). A
subagent that runs a heavy step — the fixer (through `heavy-slot.mjs run --`), the preflight judge, a
refuter — launches it in the background with `TEST_TAG=<tag>` (new per launch) and blocks on
`node .claude/hooks/test-output.mjs wait --tag <tag>` (Bash `timeout: 178000`; 124 = wait again with the
same tag) until it exits, never ending its turn while it runs: a subagent cannot rely on a notice from a background
task after it stops.

**Exit 75 — preempted, not failed.** The queue preempts the newest normal step of another worktree
for a waiting `/hotfix incident`: that step puts the tree back (Stryker leftovers included), frees its
slot and ends with exit 75 (`EX_TEMPFAIL`) and stderr `heavy: preempted by hotfix <name>, requeued`,
keeping its place in the queue for 30 min. Whatever exits 75 (`gate-mechanic.mjs`, `wf.mjs round
premutate`, `heavy-slot.mjs run --`): run the same command again, right away, the same way. Never read
75 as a mechanical failure, never `round retry` for it, never `round start` to get past it: the round
was not spent. A `stage validation` or `round start` refused for a missing or old proof says `exited
75` — the same re-run is the way out.

**Exit 76 — killed by memory, not failed.** A heavy step that exits 76, or whose background task ends
`killed`, 137 or 143 with no FACTS, was killed for lack of memory: no round spent. Launch `node
.claude/hooks/heavy-slot.mjs wait-mem --step <step>` **in the background**, wait for its notification,
then run **the same command** again: never `round retry`, never `round start`, never ask the user.
`<step>` is `mechanic` for `gate-mechanic.mjs` (also when its e2e step exited 76, or its gate-mutate
ran out of memory with a single file: no FACTS; the re-run resumes from the progress), `premutate` for
`wf.mjs round premutate`, `run` for `heavy-slot.mjs run -- …`, `e2e` for `node scripts/e2e/run.mjs` on
its own. If `wait-mem` exits `2`, `3` or `4`, end the run with `node .claude/hooks/wf.mjs bail "<its
stderr>"`.

**The queue.** Heavy steps — the mechanic's test phase, `test:db`, the hook suite and `gate-mutate`
(`round premutate` included) — share one queue for the machine (`.claude/hooks/heavy-slot.mjs`; see
`docs/knowledge/pipeline.md`): the steps of an active `/hotfix` are admitted before every normal one,
FIFO inside each lane; only a `/hotfix incident` that waited past `preemptGraceMinutes` makes the queue
preempt a normal step. Slots (2 by default), memory limits, Stryker concurrency, the `held` warning,
the wait ceiling and the grace come from the machine config (`node .claude/hooks/heavy-slot.mjs
config`; only the user changes it, via `/heavy-config`); `heavy-slot.mjs status` shows the queue. An
ad-hoc test run of the main agent inside a worktree goes through it too: `node
.claude/hooks/heavy-slot.mjs run -- <command>` (`guard-heavy.mjs` denies the raw `npm test` / `npx
jest|vitest` there). Never kill a waiting or running heavy step to unblock the queue, yours or another
worktree's — a long hold (`held >20m`, `warnMinutes`) is the user's call; the preemption is the
queue's alone, never the agent's.

**Sampling.** Outside risk paths `gate-mutate` mutates a sample: a package with more than
`mutateSample / 2` changed lines in files with no risk axis has only that many drawn (same tree, same
lines); a risk-axis file is always mutated whole. FACTS then shows `sample <pkg>: …` and the score is
an estimate. A `gate-mutate` started while another is alive in this worktree refuses with
`a gate-mutate run is live in this worktree` (exit 2, a lock in `mutate-lock.json` held by the pid that started it): it is
not a mechanical failure — wait for the live run, then run it again; never kill it or remove the lock.

**Resume.** `gate-mutate` records each mutant's verdict in `.claude/state/mutate-progress.json`. After a
stop or a kill, the same command in the same window resumes by itself and runs only what has no verdict
(`progress resumed: N` in the `Mutants` line); a changed window, Stryker version or config discards the
file (`progress discarded: <reason>`) and starts from zero. Run the same command again — no flag.
