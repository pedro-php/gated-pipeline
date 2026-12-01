## History — why the gate looks like this

- **Tests that pin nothing** (GREEN with and without the fix): proof is by command (`gate-mutate`, `backwards-proof`), never by sentence.
- **The fix is proven before the next round** (`round premutate`, arid lines, `round retry` for infrastructure): round-3 failures were survivors on round 2's fix lines.
- **Rounds do not converge by re-review**: a third of the findings in rounds ≥2 came from the previous fix — hence the cap, a fixer with a fresh context and the mechanic-only round 3.
- **Opus judges are the bulk of the cost**: the tier is computed, the lenses routed, the two Opus passes get different inputs (same-prompt samples correlate).
- **The run never parks waiting for a click**: the user is asked in `specs` and at the merge question; in between each decision is a line of the page (`## Testes enfraquecidos`, `## Avisos do teto`) or a `gated wf bail`.
- **A fixer that knows the check aims at the check**: the `implementer` is briefed with spec, tests and conventions only, also for a fix (run at effort `xhigh`).
- **Survivors in low-risk code ate the rounds**: outside the risk axes a survivor is a warning on the page.
