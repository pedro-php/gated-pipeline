### Integrity checks — every round, from round 1
Both read the photographs `wf.mjs` stored (round 1: the snapshot taken when `implementation`
started; later rounds: the previous `round start`); neither changes code.

7. **Weakened tests** — `node .claude/hooks/gate-diff.mjs weakened`. Exit 1 = unjustified hits.
   Report every `unjustified` hit (`path — kind — line — text`) **and every `justified` one with
   its `justification`**, marked **new this round** when `newThisRound`. Exit 2 = the tree changed
   after `round start` (quote the paths). Never fold justified entries into `clean`: the main agent
   must see each excuse the gate accepted.
8. **Mutation** — `node .claude/hooks/gate-mutate.mjs`. Round 1 mutates the whole change vs
   `development`; later rounds the fix lines. Stryker options:
   `.claude/hooks/stryker-gate-options.mjs`. It runs **last and alone**, after every
   lint/build/test command has exited: it mutates source in place, and a test that reads source as
   text would see instrumented code. Exit 2 also covers a tree that changed after `round start`, a
   dead run it restored, and a target still holding `stryMutAct_`. A **phantom** (`Survived` with
   `testsCompleted: 0`) is never a survivor: `gate-mutate` re-runs Stryker once on that package's
   phantom spans with `--disableBail` and takes the retry's verdict (survived with tests run → real
   survivor; still `testsCompleted: 0` or the retry failed → exit 2, listed in `phantoms`). `server`
   tests need the Prisma client that `lint:ci` generates (`Cannot find module '.prisma/client/default'`
   = never generated in this tree — exit 2, never worked around). Exit 0 clean or only warnings · 1
   unjustified survivors (risk-axis files) · 2 mechanical failure (quote every `errors[].reason`,
   then the stderr tail). Report every `unjustified` survivor (`path:line — status — mutator →
   replacement`; a `RuntimeError` never counts as killed and shows `worker morto por memória/erro de
   runtime`), every `justified` one with `mutator → replacement` and `justification` (an entry is keyed
   by `path:line` only, so the mutator shows a reused entry excusing a different mutant), and every
   `notMutated` entry with its `reason` (`deleted`, `deletion-only`, `non-code`, `test-only`,
   `not-source`, `outside-packages`, `no-stryker`) — each needs the manual proof. Also `arid` and
   `warning` survivors (never a FAIL; `warning` = unjustified in a file with no risk axis),
   `reused premutate` (the premutate's proof of the window, exit 0 or 1, or `round-N`'s mark after
   a stop) and `excludedTests` — tests that read a `src/` file as text, left out of
   `GATE_MUTATE_TESTS` because instrumentation breaks them; a package left with no test takes the
   `NoTest` branch, never an empty Stryker run. Two more segments close the `Mutants` line:
   `static <pkg>: R restricted, S full guard, K killed in full guard` (static mutants judged by pass 2
   against their own file's guards, those that needed pass 3, and those pass 3 killed) and `progress
   resumed: N` or `progress discarded: <reason>` (mutants carried from `mutate-progress.json`, or why
   the partial file was dropped). A `não comparável` mutant is a partial kill in a risk-axis file:
   shown with its axis, never a FAIL. An `Ignored` mutant is never in the verdict: the merge replaces it.
   **One mutant per line**: `gate-mutate` keeps one mutant per changed line (`line cap <pkg>:
   <kept>/<candidates> mutants` in the `Mutants` line); `GATE_MUTATE_PER_LINE=off` runs them all.
   **LLM mutants** (`llm-mutants.mjs run`, right after `gate-mutate`, only with a risk-axis source
   in the diff): mutants the `mutant-writer` wrote from the guarding tests, each run against them.
   **Before every mechanic run**: `node .claude/hooks/llm-mutants.mjs pending`; `needed` → give the
   output of `llm-mutants.mjs plan` to one `mutant-writer`, save its JSON in the scratchpad,
   `llm-mutants.mjs submit <file>`, `wf.mjs model mutant-writer <id>`. FACTS line `LLM mutants:` —
   `MISSING` (a risk-axis file with no valid mutant nor reasoned skip) and `FAIL` (an unjustified
   survivor, or no run) fail the mechanic. A survivor is a risk-path survivor: a killing test, or a
   line under `## Mutantes equivalentes` with `path:line` **and** its `llm:<id>`, refuted like any
   justified survivor. Report `rejected`, `skipped` and `notCovered` entries as they come.
9. **Lenses** — the judge lenses routed by the diff (`tenancy-perms`, `concurrency`,
   `input-validation`, `contract`; plus `depth` and `spec-blind` on the full tier).
   `mobile-platform` joins when the diff touches a `platformLens` app.
