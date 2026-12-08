### FACTS — the shape the mechanic prints
```
FACTS
Scope: <all|specific> · Round: <n> · Tier: <full|reduced> (<axes>)
Commands:
- <exact command> → exit <code> <one-line summary>
Failing tests: (omit if none)
- <suite › test name — assertion message, file:line>
Convention greps:
- AC coverage: covered <AC-1,AC-3> · uncovered <AC-2> | skipped (no AC IDs)
- Repositories | Swagger | AsyncAPI | Pinned versions | Docs language | Source-text tests: clean | <file:line …> (Docs language: also `off (locale <l>)`)
- Harness | Mutant names (a new test file named *.mutants.* / *.mutantes.*) | Web APIs (on an added `mobile/src` line): clean | <hits> — any hit fails
- OKF (structure): clean | skipped (docs/index.md missing) | fail — <file rule detail · …> · +<n>
- Spec rows: clean | drift <problem …>
- Registry: <problem · …> (only when the package registry is not clean — a mechanical failure)
- DB tests: ran → exit <code>[ (throwaway container)] | fail — <reason> | no repository changed
- Weakened tests: clean | <path — kind — line — text …> · justified <path — kind — line — doc line> (mark each "new this round")
- Mutants: clean | skipped (nothing to mutate) | exit 2 <reason> | <path:line — status — mutator → replacement …> · justified <…> (mark "new this round") · arid · warning · sample <pkg>: <sampled>/<population> lines, score <n>% ±<m> · notMutated <path — reason> · phantom retry · reused premutate · incremental: <r> remutated, <c> carried, base <8 of tree> | full run: <reason>
Lenses: <routed lenses>
Folded: <lens> — 0 solo-confirmed in <runs> runs (last 20 reduced items) (only when a routed lens was folded; `Lenses: none` when none is left)
Changed files:
- <path> (+N/-M)
FACTS file: <n> lines (lean print only; the judge prompt carries it)
Full output: .claude/state/out/facts-round-<n>.md | not written — <reason>
```
Facts only, error output verbatim. Never `VERDICT` — the main agent computes it from the facts plus
the judges' findings.

**The FACTS file** `facts-round-<n>.md` — written atomically by every run, replaced by a re-run of
the round: a header (item, round, tier, scope, changed packages, item tests), the whole FACTS,
`## Diff` (one line per package, `- <package>: <file> (<n> lines)` or `(empty)`) and the last line
`<!-- end of facts -->`. The diff goes to one file per package, `facts-round-<n>.diff-<package>.md`,
ending with the same marker, with 20 lines of context: rounds 0–1 the whole change against the
merge-base with `development`, untracked files included; round ≥ 2 the `gated gate-diff lines` JSON, a
blank line, then the `diff --git` blocks of `gated gate-diff hunks`. A path's package comes from the
registry (`packages/<name>` → `<name>`), the rest is `.claude`, `docs`, `e2e` or `root`; a moved file
is a removal in the old package and a creation in the new. Each judge reads only the files of its
packages — a convention, not a lock. Left out: the item doc, `docs/features|fixes|hotfixes/**` and
`spec-rows/**` (`<omitted: spec>`), `.env*`, an untracked binary or file over 256 KiB; secrets are
masked (`***`). It is output, not state: ignored by git, outside every photograph, deleted by
`gated wf finish` and `gated wf abandon`.
