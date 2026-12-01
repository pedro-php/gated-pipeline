---
name: setup
description: Prepare this repository for the gated pipeline — write gated.config.json (the apps, their commands, the risk axes), the permission rule for the pipeline's tools, and the .gitignore line for its state. Shows every change and asks before writing. Invoke with /gated-pipeline:setup.
disable-model-invocation: true
allowed-tools: Bash(gated *) Read AskUserQuestion
---
# /gated-pipeline:setup — adopt the pipeline in this repository

Nothing is written before the user approves it. Work from the repository's top level (`git rev-parse --show-toplevel`).

1. **Look.** Run `gated config check`. Read `.claude/settings.json` (if any) and `.gitignore`.
2. **Propose**, as one diff the user can read:
   - `gated.config.json` — if it is missing, the output of `gated config init` (each top-level directory with a `package.json` becomes an app, with the npm scripts it has). Say what to check by hand: the `testFile` pattern of each app, `sourceDirs`, `riskAxes` (paths whose change needs the full gate: schema, permissions, money, concurrency), `branches.base`. If it exists, only report `gated config check`.
   - `.claude/settings.json` › `permissions.allow` gains `"Bash(gated *)"` — one rule for every tool of the pipeline. Keep every rule already there.
   - `.gitignore` gains `.claude/state/` (per-worktree pipeline state; never committed) unless a line already covers it.
   - Optionally `docs/templates/` — only if the user wants their own spec/summary templates; otherwise the plugin's defaults are used.
3. **Ask** with `AskUserQuestion`: "Apply these changes?" — options `Apply` / `Not now`. On `Not now`, stop.
4. **Apply** what was approved: `gated config init --write` for the config (it refuses to overwrite an existing file), then edit `.claude/settings.json` and `.gitignore` with Edit/Write. Run `gated config check` again and show its line.
5. Tell the user how to start: `/gated-pipeline:feature <what to build>`, `/gated-pipeline:fix <what is broken>`, `/gated-pipeline:hotfix <incident>`. A new session (or `/reload-plugins`) is needed if the plugin was enabled during this one: `wf start` refuses until the plugin's hooks have run in the session.

Never commit these changes yourself; the user decides when.
