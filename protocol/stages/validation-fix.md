**5. Fix + re-run — hard cap 3 rounds, counted by `wf`** — every CONFIRMED finding gets fixed, then
re-run from step 0. Stay at stage `validation` while fixing — **never** `gated wf stage
implementation` to go back (refused without `--rewind "<motivo>"`, which lands on the page;
`stage specs --rewind` is refused once the spec is approved — a spec that must reopen is a
`gated wf bail`). The test lock still holds: a fix never edits an existing test (only the
`gated-pipeline:test-owner` agent does, after `gated wf unlock-request`). State the round in the doc ("gate round 2/3").
Every fix is **proven before the next round**: after the fixer hands back, run `gated wf round
premutate` (it mutates the fix window on the working tree); an unjustified survivor goes back to the
fixer as a missing test, so round 3 (mechanic alone) never finds a fix that pins nothing. Who fixes
follows `fixerIfFail`:
- Below the cap, a `survivor` or `C` item goes first to the `implementer` (sonnet), routed by `wf.mjs
  cascade fix`, one attempt per item (feature and fix lanes; hotfix and retire go straight to
  `implementer-deep`). Call `gated wf cascade fix <id> <kind> untried` before the attempt (prints
  `{"route":"implementer"}`); after it, `… passed` (prints `{"route":"done"}`) or `… failed` (prints
  `{"route":"implementer-deep"}`). The attempt runs with the same locks (test lock, `gate-diff
  weakened`, `round premutate`). On a failed attempt, restore the files it touched to their state
  before it, and only then call `implementer-deep` for the failed items; kinds `A`, `B`, `G` go
  straight to `implementer-deep`.
- `fixerIfFail: "implementer-deep"` (every round below the cap) — the main agent **never fixes** (but for a docs-only **G**, see the vote): it
  read this file, and a fixer that knows how the work is checked aims at the check instead of the
  spec. Spawn the `gated-pipeline:implementer` agent on Opus at effort `xhigh` (role `implementer-deep`; fresh
  context each time) and record it with `gated wf model implementer-deep <id> --effort xhigh`, giving it
  the spec extract, the diagnosis and the RED test of each CONFIRMED finding (never a finding's prose
  alone), `docs/knowledge/conventions.md` + the package file. Write its brief in plain terms of
  behaviour — "this test fails, here is why", "no test fails when `<path:line>` becomes
  `<replacement>`: add one" — without this file's vocabulary, the round history or who found what. It
  reconsiders the design behind the failures instead of patching each one, never edits an existing
  test, never adds `// Stryker disable` (a silenced line still fails) and works in the worktree paths
  only. `## Testes alterados entre rodadas` and `## Mutantes equivalentes` are the main agent's to
  write; an equivalent-mutant entry is settled by the refute row of step 4, never granted to excuse a fix.
- `fixerIfFail: "none"` (the round at the cap FAILs) — nobody fixes. Write surviving findings into the
  doc's deferred work and explain each in `## Avisos do teto` (what still fails, why it was not fixed
  — ids and paths; `finish` refuses the section empty and the page shows it), advance to `docs`,
  record verdict **ROUND CAP REACHED**. The cap cannot be extended: `gated wf round start` refuses a 4th
  round and there is no extension flag. The user settles it on the page, at the merge question.

**Where the gate's tests live.** The RED test of a finding (judge, refuter or fixer) and every test
that kills a surviving mutant go into an existing test file of the module, titled `<slug> AC-n`,
importing its harness when `.claude/test-harness.json` registers one; with the test lock on, the fixer
appends to a locked file (only inserted lines — `appendOnlyProblems`; the page lists it). Never a new
`*.mutants.*` file (`mutantNames`), a file that skips its harness (`harness`) or a new test file in a
module that already has tests (`fold`) — the only exception is a file the item doc justifies under
`## Arquivos de teste novos`. Name the existing file in every fixer brief.

**6. Record the round** in the doc's `Rodadas do portão` table — one row per finding:
`rodada | achado | lente | categoria | teste RED | resultado`. Categories:

| Cat. | Meaning |
|---|---|
| **A** | defect in the original implementation |
| **B** | defect created by a previous round's fix |
| **C** | test that does not pin (passes with and without the fix; weak or missing assertion) |
| **D** | spec gap that needed a user decision |
| **E** | did not reproduce / refuted |
| **F** | mechanical (flake, environment) |
| **G** | doc/contract drift |

`gated gate-stats` reads the `lente` column for the reproduce rate per lens (found vs
CONFIRMED); a lens that mostly ends refuted or unreproduced is noise — sharpen or drop it. Name in
`lente` only who raised the finding, lens names joined by ` · ` (`preflight` and `mecânico` count too),
a refuter in parentheses. A confirmed finding says `CONFIRMED` in `resultado` also when fixed inside
the round (`CONFIRMED — G — corrigido na rodada`): `corrigido` alone reads as not confirmed.

Record in the doc (the user reads it on the page, not in the transcript): verdict, mechanic
one-liner, confirmed findings, judge disagreements, refuted-but-noted items, `## Riscos não provados`.
