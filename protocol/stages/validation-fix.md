**5. Fix + re-run — hard cap 3 rounds, counted by `wf`** — fix every CONFIRMED finding, re-run
from step 0. Stay in `validation` while fixing — **never** `gated wf stage
implementation` (refused without `--rewind "<reason>"`, which lands on the page;
`stage specs --rewind` is refused once the spec is approved; a spec to reopen → bail, see
`pipeline.md`). The test lock holds (`pipeline.md` § Path rules): no fix edits an existing test. State the round in the doc ("gate round 2/3").
Every fix is **proven before the next round**: after the fixer hands back, run `gated wf round
premutate` (mutates the fix window in the working tree); an unjustified survivor goes back to the
fixer as a missing test. Who fixes: `fixerIfFail`:
- Below the cap, a `survivor` or `C` item goes first to the `implementer` (sonnet), one attempt per item (feature and fix lanes; hotfix and retire: straight to
  `implementer-deep`). Call `gated wf cascade fix <id> <kind> untried` before the attempt (prints
  `{"route":"implementer"}`); after it, `… passed` (prints `{"route":"done"}`) or `… failed` (prints
  `{"route":"implementer-deep"}`). It runs under the same locks (test lock, `gate-diff
  weakened`, `round premutate`). Failed attempt: restore the files it touched, then call
  `implementer-deep` for the failed items; kinds `A`, `B`, `G` go
  straight to `implementer-deep`.
- `fixerIfFail: "implementer-deep"` (every round below the cap) — the main agent **never fixes** (except
  a docs-only **G**: see the vote). Spawn the `gated-pipeline:implementer` agent on Opus at effort `xhigh` (role `implementer-deep`; fresh
  context each time), record it with `gated wf model implementer-deep <id> --effort xhigh`, and give it
  the spec extract, diagnosis and RED test of each CONFIRMED finding (never a finding's prose
  alone), `docs/knowledge/conventions.md` and the package file. Brief it in plain behaviour —
  "this test fails, here is why", "no test fails when `<path:line>` becomes `<replacement>`: add one"
  — without this file's vocabulary, round history or who found what. It rethinks the design
  behind the failures rather than patching each, never adds `// Stryker disable` (a silenced line
  still fails), works in worktree paths only. Only the main agent writes `## Tests changed between rounds` and `## Equivalent mutants`; an equivalent-mutant entry is settled by step 4's refute row, never granted to excuse a fix.
- `fixerIfFail: "none"` (the round at the cap FAILs) — nobody fixes. Put surviving findings in
  deferred work, explain each in `## Cap warnings` (what still fails, why not fixed — ids and paths;
  `finish` refuses it empty, the page shows it), advance to `docs`,
  record verdict **ROUND CAP REACHED**. The cap cannot be extended (`round start` refuses a 4th
  round; no flag); the user settles it at the merge question.

**Where the gate's tests live.** A finding's RED test (judge, refuter or fixer) and every
mutant-killing test go into an existing test file of the module, titled `<slug> AC-n`,
importing its harness if `.claude/test-harness.json` registers one; under the test lock the fixer
appends to a locked file (inserted lines only — `appendOnlyProblems`; listed on the page). Never a new
`*.mutants.*` file (`mutantNames`), a file that skips its harness (`harness`) or a new test file in a
module that already has tests (`fold`) — the only exception is a file the item doc justifies under
`## New test files`. Name that file in every fixer brief.

**6. Record the round** in the doc's `Gate rounds` table — one row per finding:
`round | finding | lens | category | RED test | result`. Categories:

| Cat. | Meaning |
|---|---|
| **A** | original implementation defect |
| **B** | defect from a previous round's fix |
| **C** | test that does not pin (passes with and without the fix; weak or missing assertion) |
| **D** | spec gap needing a user decision |
| **E** | did not reproduce / refuted |
| **F** | mechanical (flake, environment) |
| **G** | doc/contract drift |

`gated gate-stats` reads the `lens` column for each lens's reproduce rate (found vs CONFIRMED); a
lens mostly refuted or unreproduced is noise — sharpen or drop it. `lens` names only who
raised the finding, joined by ` · ` (`preflight` and `mechanic` count too), a refuter in
parentheses. A confirmed finding says `CONFIRMED` in `result` even when fixed inside the round
(`CONFIRMED — G — fixed in the round`): `fixed` alone reads as not confirmed.

Record in the doc: verdict, mechanic one-liner, confirmed findings, judge disagreements, refuted-but-noted items, `## Unproven risks`.
