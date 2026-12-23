**3. Judges** (`judges: "panel"` only) — spawn the routed lenses **in one message** (concurrent,
independent contexts): `subagent_type: "gated-pipeline:validator-judge"` (sonnet) for
`tenancy-perms`, `concurrency`, `input-validation`, `contract`; `subagent_type: "gated-pipeline:validator-depth"`
(opus, effort `xhigh`) for `depth` and `spec-blind`. Identical prompt except the `LENS:` line. Every
judge gets: the output of `gated spec-extract <doc>` (never the whole doc;
`spec-blind` gets **no** spec at all), changed packages, test paths,
scope, the round's FACTS path and only its packages' diff files (`facts-round-<n>.diff-<package>.md`,
listed with line counts under the FACTS `## Diff`) — never FACTS or diff content in the prompt. Copy the mechanic's `FACTS file: <n> lines` line into the
prompt: the judge pages the file by it, and stops with `FACTS file missing or incomplete` when the file
is missing or lacks `<!-- end of facts -->` (`spec-blind` reads it too). Record each judge's first line
with `gated wf model <lens> <id>`. Never let a judge see another judge's output.
- **Judges may execute** in a read-only sandbox (rules in `agents/validator-judge.md` in the plugin directory, `gated root`).
  Decision logs (`**Log:**` points) are hints, never proof.
- **Round 2: `SCOPE: fix-diff`.** Paste `gated gate-diff lines` output (the
  fix diff) and the findings the fixes answer. Each diff file carries 20 lines of context around every change (round 2: the blocks of
  `gated gate-diff hunks`, after the `lines` JSON). **Exception:** when the fix diff touches
  schema/migration, concurrency, tenancy/perms or money, round 2 runs the round-1 panel over the
  whole change at `xhigh` — write that decision into the doc. Outside it, round 2 runs `depth` and
  `spec-blind` as `subagent_type: "gated-pipeline:validator-depth"` (opus, effort `high`), recorded with `gated wf model depth-recheck <id>
  --effort high` / `gated wf model spec-blind-recheck <id> --effort high` (refused unless the id has
  opus and the effort matches).
- **Refute.** In rounds 1–2 the refute batch goes first to `subagent_type: "gated-pipeline:validator-refute"`
  (sonnet, high; recorded as `gated wf model validator-refute <id>`), routed per item by the vote; in
  round 3, and for every item the vote does not accept, it runs on `validator-depth` (xhigh), in
  batched runs of at most 6 items (rules in the vote). The prompt lists the items `R1`, `R2`, … (finding
  or mutant) and never names the lens that raised it (the main agent keeps that
  record). Ids are unique in the round and an item sent on keeps its id.
- **A cut pass is incomplete** (`Status: partial (turn cap)` or no `Status:` line): the rules are in
  the vote.

## Validation scopes
- **all** → lint + build + all unit tests + e2e (`node scripts/e2e/run.mjs`).
- **specific** (default) → lint + build (changed packages) + only this change's tests.

A stored legacy `none` counts as `specific`. Every scope also runs `npm --prefix server run
typecheck` when `server` changed and `npm --prefix socket run typecheck` when `socket` changed.

Judge `mobile-platform` (validator-judge): `platformLens` apps. Judge `design-system` (validator-judge):
UI source of `designSystem.packages` changed.
