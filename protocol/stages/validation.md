**validation** — `gated wf stage validation` brings this slice (`protocol.markdown`) and names the others in `protocol.more`. Tier and mechanic by script, routed judges that must reproduce, cap 3 rounds, fixes by the `implementer` on Opus at effort xhigh (role `implementer-deep`).

## Validation gate

Lives in the gate slices under `stages/` — this one, `validation-*`, `mechanic-*`, `hotfix-gate`, `history` (index: [`gate.md`](../gate.md)); `gated wf protocol <id>` prints each when its step comes. Companion of [`pipeline.md`](../pipeline.md) (the core).

**Execution decides, not opinion.** Deterministic checks run **once** per round, as a script
(`gate-mechanic.mjs`). Judges may run code too, in a
read-only sandbox, and a finding counts only when a test reproduces it. Rounds ≥2 review **what the
fixes changed**, not the whole change again: a full re-review re-samples judges, so the gate never converges.

## Tier — computed, not chosen

`gated wf tier` computes `full|reduced` plus the risk axes from the diff paths
(`risk-paths.mjs` and `gated.config.json`) and stores it in `state.gate.tier`; `gate-mechanic.mjs` uses it.
Write the tier and axes into the item doc before spawning anyone. The same list bars the light
`/hotfix` lane (`gated wf stage validation` refuses a hotfix whose diff touches a risk path; escape
`--force-lane "<reason>"`, recorded).

Axes: schema, perms, money, socket, ingestion, concurrency (a changed file with `@Cron`,
`setInterval`, `setNx`, `FOR UPDATE` or `$transaction`), pipeline (`.claude/**`, `gated.config.json`), native — the
paths of each come from the project's `gated.config.json` (`gated config show`). Any axis → **full**; none → **reduced**.

| Tier | Sonnet lenses (routed by the diff) | Opus |
|---|---|---|
| **reduced** | `tenancy-perms`, `concurrency`, `input-validation`, `contract` — only those whose area the diff touches | only escalations and refutes |
| **full** | same routing | `depth` + `spec-blind`, two passes with different inputs — `depth` gets the spec extract, `spec-blind` the diff only; plus refutes |

Lens `mobile-platform`: `platformLens` apps.

Agents: the routed lenses and the preflight are `validator-judge` (sonnet, `high`); `depth`,
`spec-blind` and every refute are `validator-depth` (opus, `xhigh`). In rounds 1–2 a refute batch goes
first to `validator-refute` (sonnet, `high`); only what does not come back accepted reaches
`validator-depth`; round 3 goes straight there. In round 2 with `SCOPE: fix-diff`, `depth` and
`spec-blind` run as `validator-depth` launched at effort `high` (roles `depth-recheck`,
`spec-blind-recheck`; launch and record in [Judges](validation-judges.md)); the round-2 exception
(schema/migration, concurrency, tenancy/perms, money) and the Opus refutes stay at `xhigh`.

The two Opus passes differ in **input** on purpose: a second Opus sample of the same prompt only repeats
the first (correlated errors); a reviewer that never saw the spec does not inherit its mistakes.
Uncertain Sonnet finding → the round's refute batch.

**Folding a lens — reduced tier only.** `gated wf round start` of round 1 decides it once and freezes it
in `gate.fold`: `input-validation` and `contract` are folded (they do not run) only for a feature or
fix on the reduced tier with no risk axis, a `preflight` recorded in this item (not `--no-preflight`)
and a clean, full window of `gated gate-stats --lens --tier reduced` — the last 20
reduced items of the local ledger (`<git-common-dir>/gated-gate/lens-runs.jsonl`), no unreadable
line, no confirmed finding without a lens — where the lens ran ≥ 10 times and no finding was
confirmed by it alone. Rounds 2–3 and `round retry` reuse it. The mechanic only reads it: `Lenses:`
drops the lens and `Folded:` says why; a diff that gained a risk axis since brings it back. Every
routed lens folded → `Lenses: none`: no Sonnet judge runs, the vote stands on the mechanic, the
mutation and the refutes. Record each fold under the doc's `## Decisions`.

## Rounds

**0. Open the round** — `gated wf round start` **before** anything else in every
round. It counts the round, photographs the tree (what the next round diffs against), refuses past
the cap with `ROUND CAP REACHED`, and returns `fixerIfFail` (step 5) and `judges`: `"panel"` for
rounds 1–2, `"none"` for round 3 — round 3 is mechanic only: a third judged round mostly reviews the
gate's own fixes. It refuses a photograph identical to the previous one (nothing was fixed; no round
counted), and `gate-diff`/`gate-mutate` exit 2 if the tree changes after it outside uncited docs
(`codeDocs`) — open the
round only after the fixes and the RED regression tests are written, and do not edit code while it
runs. Every `round start` also needs a `round premutate` of the window it closes (round N needs
`premutate.round === N-1`) on the **same tree** it photographs; exit 1 needs `--survivors "<reason>"`
(or a waiver given on that same window and tree), exit 2 never opens. With the proof on that tree
clean, the round's `gate-mutate` reuses it (`reused: "premutate"`) instead of paying Stryker twice.

**0b. Infrastructure failure** — a round lost to the environment (Stryker dry-run timeout, registry
401, a missing env var) is re-run in place with `gated wf round retry "<reason>"`: same round number,
same `fixerIfFail`/`judges`, the photograph replaced. **Once per round**, only in `validation` with a
round open. Only config or environment may change since the photograph (`package.json`/lockfile,
`stryker`/`jest`/`vitest` configs, `.env*`, compose files, `Dockerfile`); anything else outside `docs/`
is a fix and opens the next round. Each retry is a page condition.

**0c. Development moved** — the item needs what `development` gained: `gated wf sync` (clean tree, no
gate-mutate running), never a bare `git merge` — the test lock reverts what that brings. It merges
`refs/heads/development`, accepts the locked tests only development changed, keeps the item's version
of a test both sides changed (a page condition for the test-owner), and photographs an open round
again when no code changed since `round start` — no round, no retry spent. A conflict → aborted.

**1. Resolve scope** — `gated wf pref-get testScope`: `all` or `specific`. It was asked in `specs`;
null means `specific` — never ask here, the run does not stop for the user.
