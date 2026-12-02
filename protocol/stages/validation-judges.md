**3. Judges** (`judges: "panel"` only) — spawn the routed lenses **in one message** so they run
concurrently with independent contexts: `subagent_type: "gated-pipeline:validator-judge"` (sonnet) for
`tenancy-perms`, `concurrency`, `input-validation`, `contract`; `subagent_type: "gated-pipeline:validator-depth"`
(opus, effort `xhigh`) for `depth` and `spec-blind`. Identical prompt except the `LENS:` line. Every
judge gets: the output of `gated spec-extract <doc>` (never the whole doc, whose
round history would anchor it; `spec-blind` gets **no** spec at all), changed packages, test paths,
scope, the path of the round's FACTS file and only the diff files of the packages it reviews
(`facts-round-<n>.diff-<package>.md`, listed with their line counts under `## Diff` of the FACTS) —
never the FACTS nor a diff in the prompt. Copy the mechanic's `FACTS file: <n> lines` line into the
prompt: the judge pages the file by it, and stops with `FACTS file missing or incomplete` when the file
is missing or lacks `<!-- end of facts -->` (the file holds no spec, so `spec-blind` reads it too).
Record each judge's first line with `gated wf model <lens> <id>`. Never let a judge see another judge's
output — that collapses the ensemble to one opinion.
- **Judges may execute** in a read-only sandbox (rules in `agents/validator-judge.md` in the plugin directory, `gated root`): scratch
  tests **outside the repo**, never edit the tree. A `blocker`/`major` arrives as a failing test (or a
  `Repro:` concrete enough to become one). Decision logs (`**Log:**` points) are hints, never proof.
- **Round 2: `SCOPE: fix-diff`.** Paste the output of `gated gate-diff lines` (the
  fix diff) and the list of findings the fixes answer. Judges review those lines plus the direct
  callers/callees: did the fix really fix it, did it break something next to it, does a test pin it.
  Each diff file carries 20 lines of context around every change (round 2: the blocks of
  `gated gate-diff hunks`, after the `lines` JSON). **Exception:** when the fix diff touches
  schema/migration, concurrency, tenancy/perms or money, round 2 runs the round-1 panel over the
  whole change at `xhigh` — write that decision into the doc. Outside it, round 2 runs `depth` and
  `spec-blind` as the `gated-pipeline:validator-depth` agent launched at effort `high` (`subagent_type:
  "validator-depth"`, model opus, effort `high`), recorded with `gated wf model depth-recheck <id>
  --effort high` / `gated wf model spec-blind-recheck <id> --effort high` (refused unless the id has
  opus and the effort matches).
- **Refute.** In rounds 1–2 the refute batch goes first to `subagent_type: "gated-pipeline:validator-refute"`
  (sonnet, high; recorded as `gated wf model validator-refute <id>`), routed per item by the vote; in
  round 3, and for every item the vote does not accept, it runs on `validator-depth` (xhigh), in
  batched runs of at most 6 items (rules in the vote). The prompt lists the items `R1`, `R2`, … — the
  finding or the mutant of each — and never names the lens that raised it (the main agent keeps that
  record). Ids are unique in the round and an item sent on keeps its id, since `gated wf cascade refute`
  records by round and id.
- **A cut pass is incomplete** (`Status: partial (turn cap)` or no `Status:` line): the rules are in
  the vote.

## Validation scopes
- **all** → lint + build + all unit tests + e2e (`node scripts/e2e/run.mjs`, per-worktree isolated).
- **specific** (default) → lint + build (changed packages) + only this change's tests.

A stored `none` from before counts as `specific`. Every scope also runs `npm --prefix server run
typecheck` when `server` changed and `npm --prefix socket run typecheck` when `socket` changed.

Judge `mobile-platform` (validator-judge): `platformLens` apps.
