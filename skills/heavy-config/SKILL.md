---
name: heavy-config
description: Show or change the limits of this machine's heavy queue — slots, memory of a heavy step, Stryker concurrency, wait ceiling, held warning, mutation sample, hotfix preemption grace. Invoke with /heavy-config [<key> <value>].
disable-model-invocation: true
argument-hint: "[<key> <value>]"
---
# /heavy-config — limits of the heavy queue

The limits live in one file per machine, shared by every worktree. Only the user changes them:
no tool writes that file (`guard-stage.mjs` denies it), and no environment variable can raise a
limit — a variable only tightens one. The file is written by the `answer-gate.mjs` hook, and only
when the user answers the exact question below.

## 1. Show
Run `node .claude/hooks/heavy-slot.mjs config` and show the user the values, the origin of
each (`default`, `file` or `env`) and anything listed in `invalid`.

| key | range | what it limits |
|---|---|---|
| `slots` | 1–8 | heavy steps running at once on this machine |
| `memHigh` | `<n>G`, 1–64 | memory above which a heavy step is throttled |
| `memMax` | `<n>G`, 1–64, ≥ `memHigh` | memory at which a heavy step is killed |
| `mutateConcurrency` | 1–16 | test runners per Stryker run |
| `waitCeilingHours` | 1–72 | how long a run may wait on the queue before it must bail |
| `warnMinutes` | 1–240 | hold time after which `status` flags an entry as `held` |
| `mutateSample` | 0 or 2–20000 | mutants `gate-mutate` aims at per package and run in files with no risk axis: it draws `mutateSample / 2` changed lines (default 1000 ≈ ±3%); also the cap of a targeted survivor hunt. `0` turns sampling off |
| `preemptGraceMinutes` | 0–120 | minutes a step of an active `/hotfix incident` waits with no free slot before the queue preempts the newest normal step of another worktree (default 5); `0` turns preemption off. No environment variable changes it |

With no arguments, stop here.

## 2. Change one key
1. Say plainly what the change costs before asking: more `slots`, memory or concurrency is what
   ran this machine out of memory before. Recommend against a raise the machine cannot carry.
   A larger `mutateSample` (or `0`) makes every mutation run hold its slot longer; a smaller one
   widens the margin of the estimate the page shows. A smaller `preemptGraceMinutes` ends other
   worktrees' steps sooner for a `/hotfix incident` (they exit 75 and run again); `0` makes an
   incident wait for a free slot like everyone else.
2. Build the question with `node .claude/hooks/heavy-slot.mjs config-question <key> <value>`.
   A refusal (exit 1) means an unknown key or a value out of range: report it and stop.
3. Ask it with `AskUserQuestion`, using the printed `question` text **verbatim** and exactly the
   two options `approve` and `reject` (`Definir`, `Manter`). Any other wording, or an answer typed
   as free text, changes nothing.
4. Run `node .claude/hooks/heavy-slot.mjs config` again and show the result. On `Definir` the key
   now has origin `file`; if it does not, the question no longer matched the current value — build
   it again from step 2.

One key per question. `slots` and `preemptGraceMinutes` are read at each admission check, so steps
already waiting obey the new value; a step already running keeps the memory limits and the sample it
started with.
