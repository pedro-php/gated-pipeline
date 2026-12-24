---
name: feature
description: Build a new feature through the full specs -> tests -> implementation -> validation -> docs pipeline, with stage gates enforced by hooks. Invoke with /gated-pipeline:feature <short description>.
disable-model-invocation: true
allowed-tools: Bash(gated *)
argument-hint: "[short feature description]"
---
# /feature — full pipeline for a new capability

The protocol comes in slices. `gated wf protocol core` is the authoritative core (state CLI, path rules); every `gated wf start` / `gated wf stage <next>` reply carries the slices of the stage it enters in `protocol.markdown` (docs-first rule, stage duties, published pages, merge, the gate) and names the ones the stage pulls later in `protocol.more` — `gated wf protocol <id>` prints each. Never read a protocol file whole. This file only adds entry steps.

From `tests` on, each stage runs in a `gated-pipeline:pipeline-stage` agent: see item 7 of the slice `agents` (`gated wf protocol agents`) and `gated wf resume`.

## Start
0. **Branch first.** `gated wf start` refuses on `development`/`main` and on a detached HEAD. Already in an item worktree → step 1. Otherwise, unless the user asked to work on the mainline, do not ask anything: `EnterWorktree` (name = the slug of step 1), then `git merge --ff-only development` in it (its base may lag), then start there. Only when the user asked for the mainline: ask, with `AskUserQuestion`, exactly the `question` and labels `gated wf mainline-question <slug>` prints — its approve records a waiver for this session and this slug, which `start` consumes; the reject → the worktree way.
1. Derive kebab-case `<slug>` from request.
2. `gated wf start <slug> feature` — one flow, nothing to choose.

## Run
`gated wf stage <next>` right before each stage, then do stage duties exactly per the slices its reply carries. /feature specifics:
- **specs** — interview first (`interview-scope`, `interview-edges`, `interview-tenancy` samples until dry, register of premises, `gated wf questions`); then the **last contact** with the user before the merge question: ask every open question now, as many `AskUserQuestion` calls as it takes. Spec in the doc `gated wf start` seeded from `docs/templates/feature.md` (OKF frontmatter included; internal links root-absolute), written at Opus high effort (`gated-pipeline:spec-writer` agent when the session is not Opus): an **example table** under each AC (or `**No table:** <reason>`), optional `## Rules`, `## Interface`, `**Failure:**` on every AC, and the 3 `spec-questioner` samples triaged into `## Sample questions`. Changes something the user sees → list each screen in `## Screens` and **draw it** (`gated wf screens` prints how, `gated wf screens <file.html>` hands the drawings over). Then **always** publish the spec page with those drawings, record its link with `gated wf page spec <url>` (never in the doc: the page is deleted after the merge), and ask the approval question built by `gated wf spec-question` (exact text and labels). Only an approved spec passes `gated wf stage tests`; from there it is frozen.
- **tests** — `gated-pipeline:test-writer` agent from `spec-extract.mjs`: one `specRows` runner per AC with a table, hand-written tests for `No table` ACs and `R-n`. `gated wf stage implementation` runs `red-check.mjs` and `gated spec-rows check|runners`.
- **implementation** — by the `gated-pipeline:implementer` agent, briefed with the spec extract, the tests and the conventions only. Existing tests are locked; a conflicting test → `gated wf unlock-request <file> "<why>"`, then the `test-owner` edits it (recorded, shown on the page). A wrong example row → `## Contested rows`, and the run continues.
- **validation** — the gate slices: `validation` in the reply of `gated wf stage validation`, the rest by `gated wf protocol <id>` when its step comes. Fixes go to the `implementer` on Opus xhigh (role `implementer-deep`), never to you.
- **docs** — `gated wf stage docs` regenerates and stamps the bundle (`okfStamp`). Replace the provisional `description` with one sentence in the docs' language; after the last edit in `docs/`, `gated okf-migrate --stamp` and commit. `finish` checks the full OKF bundle; escape `finish --no-okf "<reason>"` (never covers `pii-suspect`).

After specs the run never stops for the user: no way forward → `gated wf bail "<reason>"`, which still ends in a published page.

Two pages get published and linked in the doc — the spec page (before the approval question) and the summary page at **docs** (before `finish`). `wf` refuses both steps without the link. Contract + shell: slice `pages` (`gated wf protocol pages`); facts: `gated summary-facts`.

After `finish`, ask the merge question built by `gated wf merge-question` next to the page link (slice `merge`, "Merge — only the user approves"). Never merge without the recorded answer, never push. Merged: the pages are temporary — delete each page of `temporaryPages` (`{ page, url }`) with the claude-artifacts MCP: `get_artifact` on the url gives `slug` and `title`, then `delete_artifact` with both (the user confirms each).
