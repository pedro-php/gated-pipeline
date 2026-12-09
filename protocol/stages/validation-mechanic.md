**2. Mechanic** — run `gated gate-mechanic` yourself (`--json`: JSON FACTS).
It runs [Mechanic checklist](mechanic-checklist.md), prints the FACTS block and routed `Lenses:`
line. No agent, no verdict — the vote is yours.

**The print is lean; the file is whole.** Every run writes
`facts-round-<n>.md` (shape: [FACTS](mechanic-facts.md)). The print shows ≤ 10 `Changed files`
(then `- … +<N> (Full output: …)`), cuts a key line past 1500 characters (`… (+<N> chars — Full
output)`; indented failure lines stay whole) and ends with `Full output: <path>` right after `FACTS
file: <n> lines` (judges page the file by it). `--full` prints the FACTS whole; `--json` is
unchanged. Judges and vote read the file.

**Heavy steps run in the background.** Launch `gated gate-mechanic` and
`gated wf round premutate` with Bash `run_in_background: true`, never foreground. Meanwhile do independent work (spec extract, judge prompts, doc rows), never editing
the tree under test; the harness notifies you on exit. The Stop hook releases, uncounted, a stop while
this worktree's heavy step is alive; past one wait episode's ceiling (machine config
`waitCeilingHours`, default 12 h) it blocks: end the run with `gated wf bail "heavy queue for <N>h"`
(stops this worktree's own step, never another's, frees its slot, goes to `docs`).

**Subagents poll.** Wait for a launched worker with `gated test-output wait-agent <transcript file>` (Bash `timeout: 178000`;
exit 124 = still running: wait again; exit 3 = the worker stopped without a report: relaunch it once, a second exit 3 of
the step `gated wf bail`; no `sleep` loop). A
subagent that runs a heavy step — the fixer (through `gated heavy-slot run --`), the preflight judge, a
refuter — launches it in the background with `TEST_TAG=<tag>` (new per launch) and blocks on
`gated test-output wait --tag <tag>` (Bash `timeout: 178000`; 124 = wait again with the
same tag) until it exits, never ending its turn while it runs: a subagent cannot rely on a notice from a background
task after it stops.

**Exit 75 — preempted, not failed.** The queue preempts another worktree's newest normal step
for a waiting `/hotfix incident`: that step puts the tree back (Stryker leftovers included), frees its
slot and ends with exit 75 (`EX_TEMPFAIL`) and stderr `heavy: preempted by hotfix <name>, requeued`,
keeping its place in the queue for 30 min. Whatever exits 75 (`gate-mechanic.mjs`, `gated wf round
premutate`, `gated heavy-slot run --`): run the same command again, right away, the same way — not a
mechanical failure; never `round retry` for it, never `round start` to get past it (no round spent). A `stage
validation` or `round start` refused for a missing or old proof says `exited 75`: the same re-run.

**Exit 76 — killed by memory, not failed.** A heavy step exiting 76, or whose background task ends
`killed`, 137 or 143 with no FACTS, was killed for memory: no round spent. Launch `gated
heavy-slot wait-mem --step <step>` **in the background**, wait for its notification, then run **the
same command** again: never `round retry`, never `round start`, never ask the user.
`<step>`: `mechanic` for `gate-mechanic.mjs` (also when its e2e step exited 76, or its gate-mutate
ran out of memory on a single file: no FACTS; the re-run resumes from the progress), `premutate` for
`gated wf round premutate`, `run` for `gated heavy-slot run -- …`, `e2e` for `node scripts/e2e/run.mjs` on
its own. `wait-mem` exit `2`, `3` or `4` → end the run with `gated wf bail "<its
stderr>"`.

**The queue.** Heavy steps — the mechanic's test phase, `test:db`, the hook suite and `gate-mutate`
(`round premutate` included) — share one machine queue (`gated heavy-slot`; see
`docs/knowledge/pipeline.md`): the steps of an active `/hotfix` are admitted before every normal one,
FIFO inside each lane; only a `/hotfix incident` that waited past `preemptGraceMinutes` makes the queue
preempt a normal step. Slots (2 by default), memory limits, Stryker concurrency, the `held` warning,
the wait ceiling and the grace come from the machine config (`gated heavy-slot config`; only the user
changes it, via `/heavy-config`); `gated heavy-slot status` shows the queue. The main agent's ad-hoc
test run in a worktree goes through it too: `gated heavy-slot run -- <command>` (`guard-heavy.mjs`
denies the raw `npm test` / `npx jest|vitest` there). Never kill a waiting or running heavy step to unblock the queue,
yours or another worktree's — a long hold (`held >20m`, `warnMinutes`) is the user's call;
the preemption is the queue's alone, never the agent's.

**Sampling.** Outside risk paths `gate-mutate` mutates a sample: a package with over
`mutateSample / 2` changed lines in no-risk-axis files has only that many drawn (same tree, same
lines); a risk-axis file is always mutated whole. FACTS then shows `sample <pkg>: …` (score is an
estimate). A `gate-mutate` started while another is alive in this worktree refuses with
`a gate-mutate run is live in this worktree` (exit 2; lock `mutate-lock.json`, held by the starting pid):
not a mechanical failure — wait for it, rerun; never kill it or remove the lock.

**Resume.** `gate-mutate` records each mutant's verdict in `.claude/state/mutate-progress.json`. After a
stop or kill, rerun the same command (no flag): in the same window it runs only what has no verdict
(`progress resumed: N` in the `Mutants` line); a changed window, Stryker version or config discards the
file (`progress discarded: <reason>`), restarting from zero.
