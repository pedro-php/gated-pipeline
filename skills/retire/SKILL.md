---
name: retire
description: Retire lane — the one lane that deletes existing tests, merges them into it.each or moves their setup to a harness, always with proof (dead mutants, line coverage, a judge's refutation), never touching code. Invoke with /gated-pipeline:retire <path|glob>.
disable-model-invocation: true
allowed-tools: Bash(gated *)
argument-hint: "<path|glob>"
---
# /retire — retire tests with proof

The core protocol is `gated wf protocol core`; every `gated wf start` / `gated wf stage <next>` reply carries the slices of the stage it enters. The lane has no implementation stage: `specs → tests → validation → docs`. A retire never changes code (`dirty src` refuses it).

## Start
1. Branch first, as in `/feature`.
2. `gated wf start <slug> retire <path|glob>` — the target is canonical and must hold runnable tests. Any repo-relative path or glob is taken (not `node_modules`, `.git` or the engine's own copy). Each test file belongs to the deepest configured package holding it, else to the repository root; that owner gives its test pattern and runner (jest, vitest, or `node --test` for a test that imports `node:test` — measured by coverage only: Stryker does not run it, so a risk candidate there stays).

## Specs (one approval: the plan)
1. **Interview and scope.** First the interview (`interview-scope`, `interview-edges`, `interview-tenancy` samples until dry, register of premises), which `plan-question` requires. Write `## Retirement scope` of the retire doc: `Target:` and the `**Premises**` register. `gated retire collect` gathers the nominations that the feature/fix docs list under `## Retirement candidates` (it reads them, it never writes there). There is no scope approval and no batch line.
2. **Subjects.** `gated retire subjects` lists the subjects of the target (tests, sources, fingerprint); it runs nothing.
3. **Pickers.** One `gated-pipeline:retire-picker` agent (Opus) per subject, all in one message, in parallel. The prompt carries the subject, its `tests`, `source` and `fingerprint`. Each answers its lines as text after a `MODEL: <id>` line (record it with `gated wf model retire-picker <id>`); you write the rest of that answer to a file outside the repo exactly as it came, unedited (no edit, no merge by hand), and run `gated retire plan <subject> <file>`, which validates the lines and joins them under `## Specifications`. `plan` lists each refused line in `refused` and keeps the others; a short title that names one literal test is completed to the full name and the line number goes to `completed` (numbers only; a short title that names two or more tests is refused `ambiguous title`); the subject is then read, even when every line was refused, and a second `plan` of it is refused with `subject already in the plan` (single pass): never fix a line yourself and never ask its picker again. Only a refusal of the whole file (exit 1, nothing written, such as `stale plan` or `picker file without fingerprint`) leaves the subject unread: run `subjects` again and give it a new picker.
4. **Plan.** Publish the plan page, record its link with `gated wf page plan <url>`, then ask the question `gated wf plan-question` prints (`Approve plan` / `Revise plan`). An empty plan (every subject read, no line) skips the question and goes to docs.
5. `gated wf resume` says which step is next.
An item of the old flow (`L-n` lines under `## Retirement scope`) is refused by every `retire.mjs` command but `check`: start the item again.

## Run
- **tests** — the retirement and its proof, per subject:
  1. one `test-owner` per file applies the approved `P-n` lines; nothing outside the approved plan. When `delete` leaves a file with no test, the whole file goes. In a merge, each row of the table renders the exact original title of its member (for example, title `'%s'` with the title in the row). In short: never run two restore commands at once;
  2. `gated retire prove <subject>` proves the subject: line coverage before and after off the risk paths; on a risk path, Stryker only over the lines the risk candidates cover. It restores every candidate that lost a kill or a covered line;
  3. for each candidate still out, in this order: the `validator-refute` proposes a witness (patch) or none; `gated retire witness <P-n> <patch>` judges it; then `gated wf cascade witness <P-n> <found|none|missing>` routes it. Only a confirmed witness is settled by the Sonnet; a route `opus` voids that verdict for `gated retire check` until a `validator-depth` proposes and `gated retire witness` judges again;
  4. every candidate that fails a proof goes back with its reason: `gated retire restore <P-n|G-n> --reason <reason>` — no FAIL, no round spent.
  `stage validation` refuses while a subject lacks the proof of its current tree or a removed candidate lacks its witness verdict (`gated retire check`).
- **validation** — mechanic only: the gate mechanic plus `gated retire check`, no judge. A FAIL is fixed only by `gated retire restore <P-n|G-n> --reason <reason>`, never by editing code.
- **docs** — summary page, then `finish` and the merge question, as in `/feature`.

Only the user approves the plan and the merge. After specs the run never stops for the user: no way forward → `gated wf bail "<reason>"`.
