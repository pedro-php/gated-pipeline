---
name: fix
description: Fix something broken or refactor existing code through the pipeline, regression-test first. Invoke with /gated-pipeline:fix <what is broken or what to refactor>.
disable-model-invocation: true
allowed-tools: Bash(gated *)
argument-hint: "[bug or refactor description]"
---
# /fix — repair or refactor through the pipeline

The protocol comes in slices: `gated wf protocol core` (the authoritative core), then the slices each `gated wf start` / `gated wf stage <next>` reply carries (`protocol.markdown`; the ones in `protocol.more` by `gated wf protocol <id>`). This file only: how `/fix` differs from `/feature`.

From `tests` on, each stage runs in a `gated-pipeline:pipeline-stage` agent: see item 7 of the slice `agents` (`gated wf protocol agents`) and `gated wf resume`.

## Start
0. **Branch first.** `gated wf start` refuses on `development`/`main` and on a detached HEAD. Already in an item worktree → step 1. Otherwise, unless the user asked to work on the mainline, do not ask anything: `EnterWorktree` (name = the slug of step 1), then `git merge --ff-only development` in it (its base may lag), then start there. Only when the user asked for the mainline: ask, with `AskUserQuestion`, exactly the `question` and labels `gated wf mainline-question <slug>` prints — its approve records a waiver for this session and this slug, which `start` consumes; the reject → the worktree way.
1. Derive kebab-case `<slug>` (e.g. `duplicate-message-on-reconnect`).
2. `gated wf start <slug> fix` — one flow, nothing to choose.

## Differences from /feature
- **specs** — interview first (`interview-scope`, `interview-edges`, `interview-tenancy` samples until dry, register of premises, `gated wf questions`); then *never guess*, and ask everything now: this stage is the **last contact** with the user before the merge question. Short **problem statement** (observed vs expected, root cause once found, blast radius) in the doc `gated wf start` seeded from `docs/templates/fix.md` (OKF frontmatter included; internal links root-absolute); the ACs sit under `## Specifications`, each with `**Failure:**` and its **example table** (or `**No table:** <reason>`), plus optional `## Rules`, `## Interface` and the `spec-questioner` samples, as in `/feature`. Flag contradiction with `docs/knowledge/`. Refactor: state goal + behavior that must stay unchanged. After the interview and before the draft run the `gated-pipeline:origin-tracer` (stage `specs` protocol) into `## Origin`; a user correction in chat is written with `gated origin write <doc> --entry "<line>"`, source `correction`. A fix that changes something the user sees lists each screen in `## Screens` and draws it, as in `/feature`. Then publish the spec page with those drawings, record its link with `gated wf page spec <url>` (never in the doc: the page is deleted after the merge) and ask the approval question built by `gated wf spec-question`.
- **tests** — `gated-pipeline:test-writer` agent: **regression test reproduces the bug** (must fail first, for the right reason — `red-check.mjs`), as a `specRows` runner when the AC has a table. Refactor: add/keep **characterization tests** that prove behavior preserved.
- **implementation** — by the `gated-pipeline:implementer` agent: lint-safe, test-safe fix; regression test passes. Existing tests are locked: `gated wf unlock-request <file> "<why>"`, then the `test-owner` edits it (recorded, shown on the page). A wrong example row → `## Contested rows`, and the run continues.
- **validation** — same gate as `/feature`: tier by `gated wf tier`, mechanic by `gate-mechanic.mjs`, routed judges, fixes by the `implementer` on Opus xhigh (role `implementer-deep`). Its rules: the gate slices (`validation`, then `protocol.more`).
- **docs** — outcome (root cause, fix, prevention, Mermaid if flow changed) into `docs/fixes/...`; update affected `docs/knowledge/` cards; replace the provisional `description` with one sentence in the docs' language (`gated wf stage docs` already regenerated and stamped the bundle; after the last edit in `docs/`, `gated okf-migrate --stamp` and commit — `finish` checks the full OKF bundle, escape `finish --no-okf "<reason>"`, never over `pii-suspect`); write the page's prose sections in the doc; generate the **summary page** (`gated summary-page --out <scratchpad>/summary.html`), publish it and record its link with `gated wf page summary <url>`; then `gated wf finish` (it refuses without that record or that prose). Then ask the merge question built by `gated wf merge-question`. Merged: the pages are temporary — delete each page of `temporaryPages` (`{ page, url }`) with the claude-artifacts MCP: `get_artifact` on the url gives `slug` and `title`, then `delete_artifact` with both (the user confirms each).

After specs the run never stops for the user: no way forward → `gated wf bail "<reason>"`. Contract + shell of both pages: slice `pages` (`gated wf protocol pages`); facts: `gated summary-facts`.
