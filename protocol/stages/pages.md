## Published pages

Two pages reach the **user**, published with the **Artifact** tool and linked from the item doc
(`wf` enforces both links: `stage tests`, `finish`): the spec (always, before any test) and the
closing summary (`/hotfix`: summary only). Both are **temporary**: `merge-approved` names them in
`temporaryPages` once the item is merged, and the agent deletes them (slice `merge`); the doc keeps
its links.

**Facts come from a command, never memory**: `gated summary-facts` prints JSON, with the
**decision** and `missing` (what it could not establish).

**Summary page generated** from those facts by `gated summary-page --out
<scratchpad>/summary.html`. Agent writes **prose into the item doc** only — `## In short` (one paragraph,
≤ 600 characters), `## What changed`, `## Findings and next steps`, `## Cap warnings`, `## Weakened tests`,
`## Visual proof`, `## Pre-mortem`, `## Rollback` (`**Signal:**`, `**Threshold:**`), `## Not tested`, `## Decisions` ; the
verdict comes from `decide()`, never the agent:

| Verdict | When |
|---|---|
| **DO NOT MERGE** | gate verdict missing or `FAIL` · `AC-n` or `R-n` with no test that names it (`**Proof:** gate` + PASS + `Scope: all` = condition) · `[blocker]` deferred/open · `.only` added · invalid OKF bundle · run ended by `bail` (and, with it, spec changed after approval) |
| **MERGE WITH CONDITIONS** | none of the above, but: `ROUND CAP REACHED` · finding deferred/open · contested example row · AC without an example table · Interface changed after approval · test changed by the test owner · live mutant (outside a risk path = warning, the count only) · migration · feature without e2e · AC "not checked — e2e" · `## Unproven risks` not empty · `--rewind` and other escapes · `skip`/`todo` added · `frontend/` without visual proof · `## Not tested` not empty · `missing` not empty |
| **MERGE** | none of the above |

Severity prefixes each finding's `Gate rounds` row (`[blocker]`, `[major]`, `[minor]`).
`gated wf finish` refuses a doc without `In short` (or over 600 characters), `What changed`, `Findings and next steps`, `Pre-mortem` or the `**Signal:**` of `Rollback`. Also refuses
empty **`## Cap warnings`** when the cap was reached (what still fails, per finding) and empty
**`## Weakened tests`** when a test was weakened or unlocked (file, change, why); `_(none)_` = empty
there. Both cite ids and paths, never excerpts.

| Page | Sections, in this order |
|---|---|
| **Spec** (always, before `tests`) | header (item · kind · date · **awaiting approval**) · **Goal** in one sentence · `## Origin` (`/fix` only: the tracer's hypothesis) · **Acceptance criteria** `AC-n`, one per line, with **Failure** and **example table** — what the user approves · **Rules** · **Interface** · **Scope** in/out · **Contradictions checked** · **Sample questions** and what was answered · **Plan**: affected packages and contracts, expected tier |
| **Summary** (docs, always — generated) | First, ≤ 2000 visible characters together (`PAGE_TEXT_MAX`; cut by priority, marked `…`): **Decision** (verdict, action, reasons, conditions) · **In short** · **What changed**. Then **Findings and next steps** (≤ 1000, `ACHADOS_TEXT_MAX`): generated gate line + the doc's bullets. Last, only if they apply, **Cap warnings**, **Weakened tests** (≤ 500 each, `WARN_TEXT_MAX`). No header or footer |

Spec page also carries the **register of premises** beside the recorded answers (summary line from `gated wf questions`: passes, asked, resolved by docs, status).

**Visual proof** (decision only; `frontend/` without it is a condition). Item e2e specs save
`page.screenshot()` into `e2e/evidence/<slug>/` (gitignored; `visual.candidates`); upload them
as assets of the summary Artifact (`artifact-capabilities` skill, `assets`) and paste
`![caption](url)` under `## Visual proof`, url **exactly** as returned. No e2e → `no visual proof — <reason>`.

**Mechanics**
- Summary: publish what `gated summary-page --out …` wrote; never edit the generated HTML.
- Spec: shell `docs/templates/artifact-page.html` → scratchpad, fill `<main>`, publish.
- Publishing: **Artifact** (`file_path`, `icon`, `title`); a republish passes the existing `url`.
- Link in the doc (`## Published spec` / `## Published summary`) **before** `gated wf spec-question` /
  `gated wf finish`; placeholder does not count. No secret, token, `.env` or customer data.
- Recorded escape: `gated wf finish --no-summary "<reason>"` (a `/hotfix` incident; the next `/fix` publishes).
