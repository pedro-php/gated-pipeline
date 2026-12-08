## Published pages

Two pages reach the **user**: the spec (always, before a single test exists) and the closing
summary, both published with the **Artifact** tool and linked from the item doc (`wf` enforces both
links: `stage tests`, `finish`). `/hotfix` has no specs stage, so only the summary.

**Facts come from a command, never from memory.** `gated summary-facts` prints
JSON: item, diff, `AC-n`/`R-n` with their tests, gate tier/scope/verdict/rounds, integrity,
`contestedRows`, `bail`, models, risk, visual proof, prose, `okfBundle`, the **decision**, and
`missing` — what it could not establish. **`missing` weighs on the decision.**

**The summary page is generated, not hand-filled.** `gated summary-page --out
<scratchpad>/summary.html` renders it from those facts. The agent writes **prose into the item doc**
and nowhere else — `## In short` (one paragraph, ≤ 600 characters), `## What changed`,
`## Findings and next steps`, `## Cap warnings`, `## Weakened tests`, `## Visual proof`,
`## Pre-mortem`, `## Rollback` (`**Signal:**`, `**Threshold:**`), `## Not tested`, `## Decisions` — and
the verdict comes from `decide()`, never from the agent:

| Verdict | When |
|---|---|
| **DO NOT MERGE** | gate verdict missing or `FAIL` · `AC-n` or `R-n` with no test that names it (`**Proof:** gate` + PASS + `Scope: all` = condition) · `[blocker]` deferred/open · `.only` added · invalid OKF bundle · run ended by `bail` (and, with it, spec changed after approval) |
| **MERGE WITH CONDITIONS** | none of the above, but: `ROUND CAP REACHED` · finding deferred/open · contested example row · AC without an example table · Interface changed after approval · test changed by the test owner · live mutant (outside a risk path = warning, the count only) · migration · feature without e2e · AC "not checked — e2e" · `## Unproven risks` not empty · `--rewind` and other escapes · `skip`/`todo` added · `frontend/` without visual proof · `## Not tested` not empty · `missing` not empty |
| **MERGE** | none of the above |

Severity prefixes the finding in its `Gate rounds` row (`[blocker]`, `[major]`, `[minor]`).
`gated wf finish` refuses a doc without `In short` (or over 600 characters), `What
changed`, `Findings and next steps`, `Pre-mortem` or the `**Signal:**` of `Rollback`. It also refuses
an empty **`## Cap warnings`** when the cap was reached (what still fails, per finding) and an
empty **`## Weakened tests`** when a test was weakened or unlocked (file, change, why) —
`_(none)_` counts as empty there. Both cite ids and paths, never excerpts.

| Page | Sections, in this order |
|---|---|
| **Spec** (always, before `tests`) | header (item · kind · date · **awaiting approval**) · **Goal** in one sentence · `## Origin` (`/fix` only: the tracer's hypothesis) · **Acceptance criteria** `AC-n`, one per line, with the **Failure** and the **example table** — this is what the user approves · **Rules** · **Interface** · **Scope** in/out · **Contradictions checked** · **Sample questions** and what was answered · **Plan**: affected packages and contracts, expected tier |
| **Summary** (docs, always — generated) | The first three sections in visible text ≤ 2000 characters (`PAGE_TEXT_MAX`): **Decision** (verdict, action, reasons, conditions) · **In short** · **What changed**. When they do not fit, the generator cuts by priority and marks it with `…`. Then **Findings and next steps** (≤ 1000, `ACHADOS_TEXT_MAX`): generated gate line + the doc's bullets. Last, only when they apply, **Cap warnings** and **Weakened tests** (≤ 500 each, `WARN_TEXT_MAX`). No header or footer |

The spec page also carries the **register of premises** next to the recorded answers (`gated wf questions` prints the summary line: passes, asked, resolved by docs, status).

**Visual proof** (decision only; `frontend/` without it is a condition). The item's e2e specs save
`page.screenshot()` into `e2e/evidence/<slug>/` (gitignored; `visual.candidates`); upload them
as assets of the summary Artifact (`artifact-capabilities` skill, `assets`) and paste
`![caption](url)` under `## Visual proof`, url **exactly** as returned. No e2e → `no visual proof — <reason>`.

**Mechanics**
- Summary: `gated summary-page --out …`, then publish that file; never edit the generated HTML.
- Spec: shell `docs/templates/artifact-page.html` → scratchpad, fill `<main>`, publish.
- Publishing: **Artifact** (`file_path`, `icon`, `title`); a republish passes the existing `url`.
- Link in the doc (`## Published spec` / `## Published summary`) **before** `gated wf spec-question` /
  `gated wf finish`; the placeholder does not count. No secret, token, `.env` or customer data.
- Recorded escape: `gated wf finish --no-summary "<reason>"` (a `/hotfix` incident; the following `/fix` publishes).
