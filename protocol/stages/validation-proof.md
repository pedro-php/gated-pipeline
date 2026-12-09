## Prove every fix backwards — by command

A test passing with AND without the fix pins nothing — repair or delete it. In `server/`,
`socket/`, `frontend/` and `packages/<name>/` source the proof is **mutation**: `gate-mutate.mjs` runs
Stryker from round 1 (scope: [`mechanic-integrity`](mechanic-integrity.md) item 8). In a risk-axis file, a mutant that survives, has no
covering test, or was silenced with `// Stryker disable` **fails the gate** unless the doc's `## Equivalent
mutants` lists its `path:line` with why the mutation cannot change observable behavior **and** the
refute judge cannot break it; in a no-risk-axis file it is a page warning. Every `notMutated` entry
(reasons: item 8) gets the manual proof, recorded in the round table: revert the fix, confirm RED (the pipeline's own scripts via `gated backwards-proof`; e2e specs and Go by
hand). "nothing to mutate" means only that the diff has no source at all.

**Fixes never weaken tests.** A fix may add tests, never remove or loosen an assertion (every
line of an `expect(...)` statement counts), remove a test case, delete a test file, add
`skip`/`only`/`todo`/`skipIf`/`runIf`, or change which tests run through config (`jest`/`vite`/
`vitest`/`stryker` config files, test keys in `package.json`). `gated gate-diff weakened` runs from
round 1 (baselines: `mechanic-integrity` item 7); a hit **fails the gate** unless the file is in the unlock history
(`unlocked: <reason>` — the `test-owner` changed it) or listed in the doc's `## Tests changed between rounds`; either way, summarize it in `## Weakened tests`.

**Merging `development` mid-run.** Prefer merging it (`gated wf sync`, step 0c) before `round start`;
a later merge works but costs a full premutate run. Every photograph records
`merge-base HEAD development` (`gate.bases[round-1]`, `testLock.base`) and its HEAD (`gate.heads[round-1]`,
`testLock.head`). When a window's ends have different bases (merge, fast-forward or rebase onto
`development`), `gated gate-diff weakened`/`lines`, `gate-mutate.mjs` and `summary-facts.mjs` compare
paths the item had not touched from the new base (merged-in changes are neither weakenings nor
mutation targets), list them in `viaMerge` (`--pending` JSON carries `toBase`); a moved base forces
a full run (`base-moved`). Paths the item had already changed, or committed itself before the base
moved (its first-parent, non-merge commits plus every commit the branch reflog shows it moved onto,
except what a fast-forward brought), are compared as before, never `viaMerge` (fails closed); if the
reflog misses the window (no heads, expired reflog, HEAD off the branch) and the first-parent
line runs through `development`'s, the window is compared plainly.
