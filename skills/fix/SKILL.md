---
name: fix
description: Fix something broken or refactor existing code through the pipeline, regression-test first. Invoke with /fix <what is broken or what to refactor>.
disable-model-invocation: true
argument-hint: "[bug or refactor description]"
---
# /fix — repair or refactor through the pipeline

The protocol comes in slices: `node .claude/hooks/wf.mjs protocol core` (the authoritative core), then the slices each `wf.mjs start` / `wf.mjs stage <next>` reply carries (`protocol.markdown`; the ones in `protocol.more` by `wf.mjs protocol <id>`). This file only: how `/fix` differs from `/feature`.

From `tests` on, each stage runs in a `pipeline-stage` agent: see item 7 of the slice `agents` (`wf.mjs protocol agents`) and `wf.mjs resume`.

## Start
0. **Branch first.** `wf.mjs start` refuses on `development`/`main` and on a detached HEAD. Already in an item worktree → step 1. Otherwise, unless the user asked to work on the mainline, do not ask anything: `EnterWorktree` (name = the slug of step 1), then `git merge --ff-only development` in it (its base may lag), then start there. Only when the user asked for the mainline: ask, with `AskUserQuestion`, exactly the `question` and labels `node .claude/hooks/wf.mjs mainline-question <slug>` prints — its approve records a waiver for this session and this slug, which `start` consumes; the reject → the worktree way.
1. Derive kebab-case `<slug>` (e.g. `duplicate-message-on-reconnect`).
2. `node .claude/hooks/wf.mjs start <slug> fix` — one flow, nothing to choose.

## Differences from /feature
- **specs** — interview first (`interview-scope`, `interview-edges`, `interview-tenancy` samples until dry, register of premises, `wf.mjs questions`); then *never guess*, and ask everything now: this stage is the **last contact** with the user before the merge question. Short **problem statement** (observed vs expected, root cause once found, blast radius) in the doc `wf.mjs start` seeded from `docs/templates/fix.md` (OKF frontmatter included; internal links root-absolute); the ACs sit under `## Especificações`, each with `**Falha:**` and its **example table** (or `**Sem tabela:** <motivo>`), plus optional `## Regras`, `## Interface` and the `spec-questioner` samples, as in `/feature`. Flag contradiction with `docs/knowledge/`. Refactor: state goal + behavior that must stay unchanged. Then publish the spec page, link it under `## Spec publicada` and ask the approval question built by `wf.mjs spec-question`.
- **tests** — `test-writer` agent: **regression test reproduces the bug** (must fail first, for the right reason — `red-check.mjs`), as a `specRows` runner when the AC has a table. Refactor: add/keep **characterization tests** that prove behavior preserved.
- **implementation** — by the `implementer` agent: lint-safe, test-safe fix; regression test passes. Existing tests are locked: `wf.mjs unlock-request <file> "<why>"`, then the `test-owner` edits it (recorded, shown on the page). A wrong example row → `## Linhas contestadas`, and the run continues.
- **validation** — same gate as `/feature`: tier by `wf.mjs tier`, mechanic by `gate-mechanic.mjs`, routed judges, fixes by the `implementer` on Opus xhigh (role `implementer-deep`). Its rules: the gate slices (`validation`, then `protocol.more`).
- **docs** — outcome (root cause, fix, prevention, Mermaid if flow changed) into `docs/fixes/...`; update affected `docs/knowledge/` cards; replace the provisional `description` with one pt-BR sentence (`wf.mjs stage docs` already regenerated and stamped the bundle; after the last edit in `docs/`, `node scripts/okf-migrate.mjs --stamp` and commit — `finish` checks the full OKF bundle, escape `finish --no-okf "<motivo>"`, never over `pii-suspect`); write the page's prose sections in the doc; generate the **summary page** (`node .claude/hooks/summary-page.mjs --out <scratchpad>/resumo.html`), publish it and link it under `## Resumo publicado`; then `wf.mjs finish` (it refuses without that link or that prose). Then ask the merge question built by `wf.mjs merge-question`.

After specs the run never stops for the user: no way forward → `wf.mjs bail "<motivo>"`. Contract + shell of both pages: slice `pages` (`wf.mjs protocol pages`); facts: `node .claude/hooks/summary-facts.mjs`.
