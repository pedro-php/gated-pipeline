# Changelog

## 0.3.0 — 2026-12-01

The plugin is now the pipeline that ran inside the Acme monorepo, not a
rewrite of it. Earlier 0.x releases (the simplified rebuild) are replaced.

- Engine scripts in `scripts/`, agents, skills (`feature`, `fix`, `hotfix`,
  `retire`, `heavy-config`), protocol slices and templates imported from
  Acme `9440fc4` (see `IMPORTED_FROM`).
- Repository adapter `gated.config.json` replaces the hard-coded app registry
  and risk axes; `gated config check|show|init`.
- `gated <tool>` on the Bash PATH replaces `node .claude/hooks/<tool>.mjs`;
  private hook scripts are not reachable through it.
- New hooks: `session-marker` (SessionStart) and `guard-engine` (protects the
  installed engine and its data).
- Items record the plugin version; `wf stage` refuses after an engine change.
- Agents are namespaced `gated-pipeline:<name>`.
- New skill `/gated-pipeline:setup`.
