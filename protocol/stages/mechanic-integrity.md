### Integrity checks — every round, from round 1
Both read `wf.mjs`'s photographs (round 1: taken when `implementation` started; later: the previous
`round start`); neither changes code.

7. **Weakened tests** — `gated gate-diff weakened`. Exit 1 = unjustified hits.
   Report every `unjustified` hit (`path — kind — line — text`) **and every `justified` one with
   its `justification`**, marked **new this round** when `newThisRound`. Exit 2 = tree changed
   after `round start` (quote the paths). Never fold justified entries into `clean`.
8. **Mutation** — `gated gate-mutate`. Round 1 mutates the whole change vs
   `development`, later rounds the fix lines; Stryker options in the plugin's
   `scripts/stryker-gate-options.mjs`. It runs **last and alone**, after every
   lint/build/test command has exited. Exit 2 also covers a tree changed after `round start`, a restored dead run, a target still holding `stryMutAct_`. A
   **phantom** (`Survived` with `testsCompleted: 0`) is never a survivor: `gate-mutate` re-runs Stryker
   once on the package's phantom spans with `--disableBail`, taking the retry's verdict (survived
   with tests run → real survivor; still `testsCompleted: 0` or the retry failed → exit 2, listed in
   `phantoms`). `server` tests need the Prisma client `lint:ci` generates
   (`Cannot find module '.prisma/client/default'` = not generated in this tree — exit 2, never
   worked around). Exit 0 clean or only warnings · 1 unjustified survivors (risk-axis files) · 2 mechanical failure (quote
   every `errors[].reason`, then the stderr tail). Report each `unjustified` survivor
   (`path:line — status — mutator → replacement`; a `RuntimeError` never counts as killed and shows `worker killed by memory/runtime
   error`), every `justified` one with `mutator → replacement` and `justification` (an entry is keyed
   by `path:line` only, so the mutator shows a reused entry excusing a different mutant), and every
   `notMutated` entry with its `reason` (`deleted`, `deletion-only`, `non-code`, `test-only`,
   `not-source`, `outside-packages`, `no-stryker`) — each needs the manual proof; also `arid` and
   `warning` survivors (never a FAIL; `warning` = unjustified in a file with no risk axis),
   `reused premutate` (premutate's proof of the window, exit 0 or 1, or `round-N`'s mark after
   a stop) and `excludedTests` (tests that read a `src/` file as text, left out of
   `GATE_MUTATE_TESTS`); a package left with no test takes the `NoTest` branch, never an empty
   Stryker run. The `Mutants` line ends with `static <pkg>: R restricted, S full guard, K killed in
   full guard` (judged by pass 2 on their own file's guards, needing pass 3, killed by pass 3)
   and `progress resumed: N` or `progress discarded: <reason>` (mutants carried from `mutate-progress.json`, or why the partial file was dropped). A `not comparable`
   mutant = partial kill in a risk-axis file: shown with its axis, never a FAIL. An `Ignored`
   mutant never enters the verdict (the merge replaces it).
   **One mutant per line**: `gate-mutate` keeps one per changed line (`line cap <pkg>:
   <kept>/<candidates> mutants` in the `Mutants` line); `GATE_MUTATE_PER_LINE=off` runs them all.
   **LLM mutants** (`gated llm-mutants run`, right after `gate-mutate`, only with a risk-axis source
   in the diff): the `mutant-writer`'s mutants, each run against the guarding tests.
   **Before every mechanic run**: `gated llm-mutants pending`; `needed` → give
   `gated llm-mutants plan`'s output to one `mutant-writer`, save its JSON in the scratchpad,
   `gated llm-mutants submit <file>`, `gated wf model mutant-writer <id>`. FACTS line `LLM mutants:`:
   `MISSING` (risk-axis file with no valid mutant nor reasoned skip) and `FAIL` (unjustified
   survivor, or no run) fail the mechanic. A survivor is a risk-path survivor, cleared by a killing test or a
   line under `## Equivalent mutants` with `path:line` **and** its `llm:<id>`, refuted like any
   justified survivor. Report `rejected`, `skipped` and `notCovered` entries as they come.
9. **Lenses** — judge lenses the diff routes (`tenancy-perms`, `concurrency`,
   `input-validation`, `contract`; plus `depth` and `spec-blind` on the full tier).
   `mobile-platform` joins when the diff touches a `platformLens` app.
