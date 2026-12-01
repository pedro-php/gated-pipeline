## Prove every fix backwards — by command

A test that passes with AND without the fix pins nothing — repair it or delete it. In `server/`,
`socket/`, `frontend/` and `packages/<nome>/` source the proof is **mutation**: `gate-mutate.mjs` runs
Stryker from round 1 — round 1 over the whole change vs `development`, later rounds over exactly the
lines the previous round's fixes changed. In a file with a risk axis, a mutant that survives, has no
covering test, or was silenced with `// Stryker disable` **fails the gate** unless the doc's `## Mutantes
equivalentes` lists its `path:line` with the reason the mutation cannot change observable behavior
**and** the refute judge cannot break it; in a file with no risk axis it is a warning on the page.
Everything reported as `notMutated` (`deleted`, `deletion-only`, `non-code`, `test-only`, `not-source`,
`outside-packages`, `no-stryker`) still gets the manual proof, recorded in the round table: revert the
fix, confirm RED (`.claude/hooks/` via `node .claude/hooks/backwards-proof.mjs`; e2e specs and Go by
hand). "nothing to mutate" means only that the diff has no source at all.

**Fixes never weaken tests.** A fix may add tests; it may not remove or loosen an assertion (every
line of an `expect(...)` statement counts), remove a test case, delete a test file, add
`skip`/`only`/`todo`/`skipIf`/`runIf`, or change which tests run through config (`jest`/`vite`/
`vitest`/`stryker` config files, test keys in `package.json`). `gate-diff.mjs weakened` runs from
round 1 — round 1 against the snapshot taken when `implementation` started, later rounds against
the previous round's photograph; a hit **fails the gate** unless the file is in the unlock history
(`destravado: <motivo>` — the `test-owner` changed it) or the doc's `## Testes alterados entre rodadas`
lists it; either way it is summarized in `## Testes enfraquecidos`.

**Merging `development` mid-run.** Prefer merging `development` into the branch before `round start`:
every photograph records `merge-base HEAD development` (`gate.bases[round-1]`, `testLock.base`) and its
HEAD (`gate.heads[round-1]`, `testLock.head`). When a window's two ends have different bases (a merge,
fast-forward or rebase onto `development`), `gate-diff.mjs weakened`/`lines`, `gate-mutate.mjs` and
`summary-facts.mjs` compare a path the item had not touched from the new base, so what the merge brought
is not a weakening or a mutation target; such paths are listed in `viaMerge`, and `--pending` JSON
carries `toBase`; a moved base forces a full run (`base-moved`). Paths the item had already changed, or
committed itself before the base moved (its first-parent, non-merge commits plus every commit the branch
reflog shows it moved onto, except what a fast-forward brought), are compared as before and never
`viaMerge` (fails closed); when the reflog does not cover the window (no heads, expired reflog, HEAD off
the branch) and the first-parent line runs through `development`'s, the window is compared plainly. A
merge after `round start` works but costs a full premutate run.
