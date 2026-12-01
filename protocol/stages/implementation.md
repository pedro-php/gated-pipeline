**implementation** — done by the `implementer` subagent (sonnet, medium), never by you. Its brief is the spec extract, the test paths and the conventions files (`docs/knowledge/conventions.md` + the package file) — **nothing about what happens after it hands back**. It ships documented API surfaces (REST → Swagger `@Api*`; socket event → entry in `docs/knowledge/contracts/socket-events/`), DB access only in `*.repository.ts`, and the spec's `**Log:**` points (`debug`; `event`, `contaId`, `conversationId`, `decision`, `reason` — ids only).
- **Split into runs** exactly as in the `tests` slice (≤ 6 runs, each `AC-n` in one run, each `R-n` in
  at least one, `parallel` or `after:<id>`, flag of an empty list left out, a run in sequence gets the
  report of the run before, `TEST_TAG=<run id>-<n>` per launch), each brief's slice is `spec-extract.mjs <doc> --ac … --rules …`, recorded with `node
  .claude/hooks/wf.mjs lots implementer <plan.json>` (`stage validation` refuses without it) and `wf.mjs
  model implementer <id>` per run, the parallel runs spawned in one message.
- **A test that conflicts with the spec** → `wf.mjs unlock-request <file> "<why>"`, then spawn the `test-owner` agent (opus, fresh context: spec extract, test, failure, reason — never the implementation). Its edit is allowed at once and recorded (`via: "test-owner"`); the page says `teste alterado pelo dono do teste: <arquivo>` and any weakening is summarized in `## Testes enfraquecidos`.
- **An example row that is wrong** → the run continues: add `` - `AC-n.x` — <motivo> `` under `## Linhas contestadas`, run `node .claude/hooks/spec-rows.mjs gen` (`specRows` then skips that row). The page carries `linha de exemplo contestada: AC-n.x — <motivo>` — never a plain MERGE. Never edit the table.

**Leaving implementation** — `stage validation` needs the `preflight` judge and `round premutate` on this tree ([`gate.md`](../gate.md) › "Before round 1").

## Before round 1 — preflight and premutate

Round 1 should **verify**, not discover. Before `wf.mjs stage validation` (feature/fix):

1. **Preflight** — spawn **one** `validator-judge` with `LENS: preflight` (`model: "sonnet"`): the
   routed lenses combined, the spec extract, the diff. It does not vote; what it reproduces goes to
   the `implementer` agent (as in step 5), outside any counted round. Record it: `wf.mjs model preflight <id>`. `stage validation`
   refuses without it; skip on purpose with `--no-preflight "<motivo>"` (a page condition).
2. **Premutate** — `node .claude/hooks/wf.mjs round premutate` runs
   `node .claude/hooks/gate-mutate.mjs --pending` (the fix window on the working tree, no drift
   guard) and records `{ round, tree, exit, rewinds, result }`. Only the window's **first** premutate
   mutates it whole (`fullRun: { reason }`); later ones are **incremental**: Stryker gets the lines
   changed since the record's tree, the previous survivors and the touched dead mutants (with up to 8
   lines added at each edge, never drawn out by the sample); every other verdict is carried from
   `<pkg>/reports/mutation/gate-carry.json` + the merged `mutation.json`, so the window is proven by
   the sum of the runs. Nothing changed but docs no package file cites (`codeDocs`: a `docs/…` token
   in a package file makes that doc count as code) → no Stryker, the record's survivors classified
   again. A remembered memory limit splits a package up front. A full run happens on `no-record`,
   `previous-exit-2`, `previous-unreadable`, `other-round`,
   `other-base` (`development` moved, `round retry`), `rewind` or `unreadable-base`; one package
   loses its history alone (`reset`) when its mark, report, sample or test config changed or a
   guarding test was deleted. Exit 1 = an unjustified survivor in a **risk-axis** file (elsewhere a
   warning, exit 0): have tests added that kill it (step 5), then run it again. `stage validation`
   refuses a missing record, one from another tree, or exit 2; exit 1 opens only with `--survivors
   "<motivo>"`, which **excuses nothing** — the round reuses this premutate (no Stryker back) and the
   survivor still fails unless justified the usual way. `/hotfix` is exempt. A mechanical failure (a
   git error included) is reported as one, never as "tree changed". Coming back after `--rewind`
   (from `docs` too), prove the tree again with `round premutate`: its window is then the round still
   open.

**Three passes, and a partial progress.** A mutant that is **static** (evaluated once, when the module
loads: Nest decorators, constants, DTOs) has no coverage by test, so Stryker runs **every** test of the
run for it. `gate-mutate` therefore judges it in three passes, losing no proof: pass 1 is the normal run
with `ignoreStatic` (the static mutants come back `Ignored`); pass 2 judges each of them against the
guards of **its own file** only (one Stryker per set of identical guards, in series); pass 3 runs the
ones still alive against the **full guard**. A mutant killed by pass 2 is final, and so is one alive in
pass 2 whose own guards equal the full guard. The merged `mutation.json` is whole: `Ignored` never
reaches the verdict. A hybrid static killed in pass 1 by its `coveredBy` alone is `partialKilledBy`
(`não comparável` on a risk-axis file, never a FAIL).

Each judged mutant is written to `.claude/state/mutate-progress.json` as it finishes. An interrupted
run (stop, kill) is **resumed** by the next `round premutate` or `gate-mutate` of the same window, which
runs only the mutants with no verdict; the `Mutants` line says `progress resumed: N`, or `progress
discarded: <reason>` when the window, Stryker version, config or file does not fit (it then starts from
zero). Never delete the file by hand. A second `gate-mutate` in this worktree is refused (exit 2, `a
gate-mutate run is live in this worktree`): wait for the first, never work around it.
