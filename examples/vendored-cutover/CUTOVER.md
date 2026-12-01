# Acme cut-over (Track B)

Staged, not applied: Acme keeps its vendored pipeline until this runs as
one `/fix` in that repository, after `v0.3.0` of this plugin is tagged.

## What the `/fix` changes in Acme

1. **Add** `gated.config.json` at the root — `examples/vendored-cutover/gated.config.json`.
   It is serialized from the `APPS` and `RISK_AXES` constants of
   `.claude/hooks/packages.mjs` and `risk-paths.mjs` at `9440fc4`, with two
   edits: the Go commands call `gated go-run …`, and the `pipeline` risk axis
   watches `.claude/**` and `gated.config.json` instead of `.claude/hooks/**`.
2. **Merge** `examples/vendored-cutover/settings.snippet.json` into
   `.claude/settings.json`:
   - `extraKnownMarketplaces` + `enabledPlugins` pin the plugin to `v0.3.0`;
   - the 17 `Bash(node .claude/hooks/<tool>.mjs *)` rules and
     `Bash(node --test .claude/hooks *)` become one `Bash(gated *)`;
   - the per-app `npm --prefix …` rules and `node scripts/e2e/run.mjs` stay;
   - the whole `hooks` block is removed (the plugin's `hooks/hooks.json`
     registers the same hooks).
   The config sets `"okf": true`: Acme's `docs/` is an OKF bundle.
3. **Remove** `scripts/okf-migrate.mjs` (it imports `../.claude/hooks/okf-check.mjs`;
   the plugin ships it as `gated okf-migrate`), `.claude/hooks/`, `.claude/agents/` (the 12 pipeline agents),
   `.claude/skills/{feature,fix,hotfix,retire,heavy-config,_pipeline}`, and
   `docs/templates/` only if Acme does not want to keep its own templates
   (the project copy overrides the plugin's).
4. **Rename** in Acme's own docs and CLAUDE.md: `/feature` →
   `/gated-pipeline:feature` (and the others), `node .claude/hooks/X.mjs` →
   `gated X`, agent `X` → `gated-pipeline:X`.

## Order

1. Tag `v0.3.0` here.
2. No pipeline item open in Acme (`.claude/state/current.json` absent in
   every worktree): an item started on the vendored engine cannot continue on
   the plugin.
3. Run the `/fix` with the vendored pipeline (it is the last item it gates).
4. Start a new session; `/gated-pipeline:setup` reports `gated.config.json: ok`.
5. Smoke test: `/gated-pipeline:fix` on a one-line change in `server/`.

## Rollback

Revert the `/fix` merge commit: the vendored hooks, agents and skills come
back, the plugin entry goes away.
