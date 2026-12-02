# Changelog

## 0.3.1 — 2026-12-02

Ports the one engine change the source monorepo made after the 0.3.0 snapshot; nothing else.

- `gate-mechanic` runs `scripts/path-names.test.mjs`, when the project has it,
  in every scope that runs tests (`specific` and `all`), once and sorted with
  the other script tests (source `30d0efec3`, folders-without-spaces AC-6).
- `IMPORTED_FROM` moves to `30d0efec3`, so `cutover.mjs` accepts
  the source's current `development`.

## 0.3.0 — 2026-12-01

The plugin is now the pipeline that ran inside a private monorepo, not a
rewrite of it. Earlier 0.x releases (the simplified rebuild) are replaced.

- Engine scripts in `scripts/`, agents, skills (`feature`, `fix`, `hotfix`,
  `retire`, `heavy-config`), protocol slices and templates imported from
  the source at `9440fc4` (see `IMPORTED_FROM`).
- Repository adapter `gated.config.json` replaces the hard-coded app registry
  and risk axes; `gated config check|show|init`.
- `gated <tool>` on the Bash PATH replaces `node .claude/hooks/<tool>.mjs`;
  private hook scripts are not reachable through it.
- New hooks: `session-marker` (SessionStart) and `guard-engine` (protects the
  installed engine and its data).
- Items record the plugin version; `wf stage` refuses after an engine change.
- Agents are namespaced `gated-pipeline:<name>`.
- New skill `/gated-pipeline:setup`.
- `GATED_ENGINE` (the engine's `scripts/` path) for project code that loads an
  engine module: set by `gated`, by the Stryker runs of `gate-mutate`,
  `retire` and `test-dedupe`, and exported to the Bash tool at SessionStart;
  `gated path [module]` prints it.
- `gated hook-tests`: runs a project's own `.claude/hooks/*.test.mjs` in the
  vendored layout they were written for; `gate-mechanic` runs it.
- `gate-mechanic` no longer fails to load in a project without a Go package.
- `merge-approved` re-plans from the merged tree when a branch changes only
  `gated.config.json` (it looked for registry changes under `.claude/hooks/`
  and `packages/` only).
- `examples/vendored-cutover/`: the cut-over script refuses a vendored engine that
  drifted from `IMPORTED_FROM`, renames the kept skill and item templates to
  `gated <tool>`, and makes `stryker.config.mjs` name the fix when
  `GATED_ENGINE` is unset.
