**implementation** — done by the `gated-pipeline:implementer` subagent (sonnet, medium), never by you. Brief: spec extract, test paths, conventions files (`docs/knowledge/conventions.md` + the package file) — **nothing about what happens after it hands back**. What it ships (Swagger `@Api*`, socket-event entries, DB access only in `*.repository.ts`, the spec's `**Log:**` points with the tenant key — ids only) is in `agents/implementer.md` in the plugin directory (`gated root` prints it).
- **Split into runs** exactly as in the `tests` slice (run limits, `parallel` or
  `after:<id>`, flag of an empty list left out, `TEST_TAG=<run id>-<n>` per launch), each brief's slice
  `gated spec-extract <doc> --ac … --rules …`; record with `gated wf lots implementer <plan.json>`
  (`stage validation` refuses without it) and `wf.mjs model implementer <id>` per run; spawn the
  parallel runs in one message.
- **Test conflicting with the spec** → `gated wf unlock-request <file> "<why>"`, then spawn the `gated-pipeline:test-owner` agent (opus, fresh context: spec extract, test, failure, reason — never the implementation). Its edit is allowed at once, recorded and reported on the page, (rules in `agents/test-owner.md` in the plugin directory, `gated root`).
- **Wrong example row** → the run continues: add `` - `AC-n.x` — <reason> `` under `## Contested rows`, run `gated spec-rows gen` (`specRows` then skips that row). The page carries `contested example row: AC-n.x — <reason>` — never a plain MERGE. Never edit the table.

**Leaving implementation** — `stage validation` needs the `preflight` judge and a `round premutate` of this tree ([`gate.md`](../gate.md) › "Before round 1").

## Before round 1 — preflight and premutate

Before `gated wf stage validation` (feature/fix):

1. **Preflight** — spawn **one** `validator-judge` with `LENS: preflight` (`model: "sonnet"`): the
   routed lenses combined, spec extract, diff. No vote; what it reproduces goes to the
   `gated-pipeline:implementer` agent (as in step 5), outside any counted round. Record it: `gated wf model preflight <id>`. `stage validation`
   refuses without it; skip on purpose with `--no-preflight "<reason>"` (a page condition).
2. **Premutate** — `gated wf round premutate` runs `gated gate-mutate --pending` (fix window on the
   working tree, no drift guard) and records `{ round, tree, exit, rewinds, result }`. A window's
   **first** premutate mutates it whole (`fullRun: { reason }`); later ones are **incremental**:
   Stryker gets lines changed since the record's tree, previous survivors and touched dead mutants
   (up to 8 lines added at each edge, never drawn out by the sample); every other verdict is carried
   from `<pkg>/reports/mutation/gate-carry.json` + the merged `mutation.json`, so the window is
   proven by the sum of the runs. Only docs no package file cites changed (`codeDocs`: a `docs/…`
   token in a package file makes that doc code) → no Stryker, record's survivors classified again. A
   remembered memory limit splits a package up front. Full run on `no-record`, `previous-exit-2`,
   `previous-unreadable`, `other-round`, `other-base` (`development` moved, `round retry`), `rewind`
   or `unreadable-base`; one package alone loses its history (`reset`) when its mark, report, sample
   or test config changed or a guarding test was deleted. Exit 1 = unjustified survivor in a
   **risk-axis** file (elsewhere a warning, exit 0): have tests added that kill it (step 5), rerun.
   `stage validation` refuses a missing record, one from another tree, or exit 2; exit 1 opens only
   with `--survivors "<reason>"`, which **excuses nothing** — the round reuses this premutate (no
   Stryker again); the survivor still fails unless justified the usual way. `/hotfix` is exempt.
   Report a mechanical failure (git error included) as one, never as "tree changed". Back after
   `--rewind` (from `docs` too), prove the tree again with `round premutate`; its window is then the
   round still open.

**Static mutants** (evaluated once at module load: Nest decorators, constants, DTOs) get three
passes: pass 1, the normal run with `ignoreStatic`, returns them `Ignored`; pass 2 runs each against
**its own file's** guards (one Stryker per set of identical guards, in series); pass 3 runs survivors
against the **full guard**. A pass-2 kill is final, as is a pass-2 survivor whose own guards equal the
full guard. A hybrid static killed in pass 1 by its `coveredBy` alone is `partialKilledBy`; how
`Ignored` and `not comparable` show in the verdict: `mechanic-integrity` slice.

**Progress and lock** (rules in `validation-mechanic` § Resume and § Sampling): an interrupted run
(stop, kill) is resumed by the next `round premutate` or `gate-mutate` of the same window
(`progress resumed: N`; a changed window, Stryker version, config or file discards it). Never delete
`.claude/state/mutate-progress.json` by hand. A second `gate-mutate` in this worktree exits 2: wait
for the first, never work around it.
