**validation** — `gated wf stage validation` brings this slice (`protocol.markdown`) and names the others in `protocol.more`.

## Validation gate

Index: [`gate.md`](../gate.md); `gated wf protocol <id>` prints each when its step comes. Core: [`pipeline.md`](../pipeline.md).

Deterministic checks run **once** per round, as a script (`gate-mechanic.mjs`). Judges may run code
in a read-only sandbox; a finding counts only when a test reproduces it. Rounds ≥2 review **what
the fixes changed**, not the whole change again.

## Tier — computed, not chosen

`gated wf tier` computes `full|reduced` plus risk axes from the diff paths (`risk-paths.mjs`,
`gated.config.json`) into `state.gate.tier`, used by `gate-mechanic.mjs`. Write tier and axes into
the item doc before any spawn. The list also bars
`/hotfix` (`gated wf stage validation` refuses a hotfix touching a risk path; escape
`--force-lane "<reason>"`, recorded).

Axes: schema, perms, money, socket, ingestion, concurrency (a changed file with `@Cron`,
`setInterval`, `setNx`, `FOR UPDATE` or `$transaction`), pipeline (`.claude/**`, `gated.config.json`), native — paths from the project's `gated.config.json` (`gated config show`). Any axis → **full**; none → **reduced**.

| Tier | Sonnet lenses (routed by the diff) | Opus |
|---|---|---|
| **reduced** | `tenancy-perms`, `concurrency`, `input-validation`, `contract` — only those whose area the diff touches | only escalations and refutes |
| **full** | same routing | `depth` + `spec-blind`, two passes with different inputs — `depth` gets the spec extract, `spec-blind` the diff only; plus refutes |

Lens `mobile-platform`: `platformLens` apps.

Agents: the routed lenses and the preflight are `validator-judge` (sonnet, `high`); `depth`,
`spec-blind` and every refute are `validator-depth` (opus, `xhigh`). In rounds 1–2 a refute batch goes
first to `validator-refute` (sonnet, `high`); only what does not come back accepted reaches
`validator-depth`; round 3 goes straight there. Round 2 (`SCOPE: fix-diff`) rechecks at
`high` (`depth-recheck`, `spec-blind-recheck`) and its exception: [Judges](validation-judges.md).

The two Opus passes differ in **input**: a second sample of the same prompt only repeats the first.
Uncertain Sonnet finding → the round's refute batch.

**Folding a lens — reduced tier only.** Round 1's `gated wf round start` decides it once, frozen
in `gate.fold`: `input-validation` and `contract` are folded (not run) only for a reduced-tier
feature or fix with no risk axis, a `preflight` recorded in this item (not `--no-preflight`)
and a clean full window of `gated gate-stats --lens --tier reduced` — the last 20
reduced items of the local ledger (`<git-common-dir>/gated-gate/lens-runs.jsonl`), no unreadable
line, no confirmed finding without a lens — where the lens ran ≥ 10 times and confirmed no finding
alone. Rounds 2–3 and `round retry` reuse it. The mechanic only reads it: `Lenses:`
drops the lens, `Folded:` says why; a risk axis gained since brings it back. Every routed lens
folded → `Lenses: none`: no Sonnet judge; the vote rests on mechanic, mutation and refutes. Record each fold under the doc's `## Decisions`.

## Rounds

**0. Open the round** — `gated wf round start` **before** anything else, every round. It counts
the round, photographs the tree (next round's diff base), refuses past
the cap with `ROUND CAP REACHED`, and returns `fixerIfFail` (step 5) and `judges`: `"panel"`
rounds 1–2, `"none"` round 3 (mechanic only). It refuses a photograph identical to the last (nothing fixed; no round
counted); `gate-diff`/`gate-mutate` exit 2 if the tree changes after it outside uncited docs
(`codeDocs`) — open it only after fixes and RED regression tests are written; no code edits while
it runs. It also needs a `round premutate` of the window it closes (round N needs
`premutate.round === N-1`) on the **same tree** it photographs; exit 1 needs `--survivors "<reason>"`
(or a waiver given on that window and tree), exit 2 never opens. With the proof on that tree
clean, the round's `gate-mutate` reuses it (`reused: "premutate"`).

**0b. Infrastructure failure** — round lost to the environment (Stryker dry-run timeout, registry
401, missing env var): `gated wf round retry "<reason>"` re-runs it in place — same round number,
`fixerIfFail` and `judges`, new photograph. **Once per round**, only in `validation`, round open. Since the photograph only config or environment may change (`package.json`/lockfile,
`stryker`/`jest`/`vitest` configs, `.env*`, compose files, `Dockerfile`); anything else outside `docs/`
is a fix (next round). Each retry is a page condition.

**0c. Development moved** — item needs what `development` gained: `gated wf sync` (clean tree, no
gate-mutate running), never a bare `git merge` (the test lock reverts what it brings). It merges
`refs/heads/development`, accepts locked tests only development changed, keeps the item's version of
a test both sides changed (page condition for the test-owner), and re-photographs an open round when
no code changed since `round start` (no round or retry spent). Conflict → aborted.

**1. Resolve scope** — `gated wf pref-get testScope`: `all` or `specific` (asked in `specs`; null =
`specific`) — never ask here.
