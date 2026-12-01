---
name: feature
description: Build a new feature through the full specs -> tests -> implementation -> validation -> docs pipeline, with stage gates enforced by hooks. Invoke with /feature <short description>.
disable-model-invocation: true
argument-hint: "[short feature description]"
---
# /feature — full pipeline for a new capability

The protocol comes in slices. `node .claude/hooks/wf.mjs protocol core` is the authoritative core (state CLI, path rules); every `wf.mjs start` / `wf.mjs stage <next>` reply carries the slices of the stage it enters in `protocol.markdown` (docs-first rule, stage duties, published pages, merge, the gate) and names the ones the stage pulls later in `protocol.more` — `wf.mjs protocol <id>` prints each. Never read a protocol file whole. This file only adds entry steps.

From `tests` on, each stage runs in a `pipeline-stage` agent: see item 7 of the slice `agents` (`wf.mjs protocol agents`) and `wf.mjs resume`.

## Start
0. **Branch first.** `wf.mjs start` refuses on `development`/`main` and on a detached HEAD. Already in an item worktree → step 1. Otherwise, unless the user asked to work on the mainline, do not ask anything: `EnterWorktree` (name = the slug of step 1), then `git merge --ff-only development` in it (its base may lag), then start there. Only when the user asked for the mainline: ask, with `AskUserQuestion`, exactly the `question` and labels `node .claude/hooks/wf.mjs mainline-question <slug>` prints — its approve records a waiver for this session and this slug, which `start` consumes; the reject → the worktree way.
1. Derive kebab-case `<slug>` from request.
2. `node .claude/hooks/wf.mjs start <slug> feature` — one flow, nothing to choose.

## Run
`wf.mjs stage <next>` right before each stage, then do stage duties exactly per the slices its reply carries. /feature specifics:
- **specs** — interview first (`interview-scope`, `interview-edges`, `interview-tenancy` samples until dry, register of premises, `wf.mjs questions`); then the **last contact** with the user before the merge question: ask every open question now, as many `AskUserQuestion` calls as it takes. Spec in the doc `wf.mjs start` seeded from `docs/templates/feature.md` (OKF frontmatter included; internal links root-absolute), written at Opus high effort (`spec-writer` agent when the session is not Opus): an **example table** under each AC (or `**Sem tabela:** <motivo>`), optional `## Regras`, `## Interface`, `**Falha:**` on every AC, and the 3 `spec-questioner` samples triaged into `## Perguntas das amostras`. Then **always** publish the spec page, link it under `## Spec publicada`, and ask the approval question built by `wf.mjs spec-question` (exact text and labels). Only an approved spec passes `wf.mjs stage tests`; from there it is frozen.
- **tests** — `test-writer` agent from `spec-extract.mjs`: one `specRows` runner per AC with a table, hand-written tests for `Sem tabela` ACs and `R-n`. `wf.mjs stage implementation` runs `red-check.mjs` and `spec-rows.mjs check|runners`.
- **implementation** — by the `implementer` agent, briefed with the spec extract, the tests and the conventions only. Existing tests are locked; a conflicting test → `wf.mjs unlock-request <file> "<why>"`, then the `test-owner` edits it (recorded, shown on the page). A wrong example row → `## Linhas contestadas`, and the run continues.
- **validation** — the gate slices: `validation` in the reply of `wf.mjs stage validation`, the rest by `wf.mjs protocol <id>` when its step comes. Fixes go to the `implementer` on Opus xhigh (role `implementer-deep`), never to you.
- **docs** — `wf.mjs stage docs` regenerates and stamps the bundle (`okfStamp`). Replace the provisional `description` with one pt-BR sentence; after the last edit in `docs/`, `node scripts/okf-migrate.mjs --stamp` and commit. `finish` checks the full OKF bundle; escape `finish --no-okf "<motivo>"` (never covers `pii-suspect`).

After specs the run never stops for the user: no way forward → `wf.mjs bail "<motivo>"`, which still ends in a published page.

Two pages get published and linked in the doc — the spec page (before the approval question) and the summary page at **docs** (before `finish`). `wf` refuses both steps without the link. Contract + shell: slice `pages` (`wf.mjs protocol pages`); facts: `node .claude/hooks/summary-facts.mjs`.

After `finish`, ask the merge question built by `wf.mjs merge-question` next to the page link (slice `merge`, "Merge — only the user approves"). Never merge without the recorded answer, never push.
