### Convention checks — mechanical, run for every scope
Run each on **changed files** (`git status --porcelain` / `git diff --name-only`). Report every hit.
Deterministic — no skip, no soften, no interpretation.

1. **AC coverage** — extract every `AC-<n>` ID from the spec doc, grep this change's test files for
   each; report which ACs have ≥1 hit and which zero. A doc with no `AC-n` IDs (fix/hotfix docs often
   have none) → `skipped`.
2. **Repositories only** — DB access outside repository classes is forbidden:
   `grep -rnE "prisma\.|\$queryRaw|\$executeRaw" server/src --include="*.ts" | grep -v "\.repository\.ts"`
   → every hit with `file:line`.
3. **Swagger** — a changed `*.controller.ts` with a route decorator (`@Get|@Post|@Put|@Patch|@Delete`)
   must also have `@Api` decorators; report routed controllers with zero `@Api` hits.
4. **AsyncAPI** — a new/changed socket event name (emitted or handled in `socket/src` or `server/src`)
   must appear under `docs/knowledge/contracts/socket-events/` (the whole folder); report the missing.
5. **Pinned versions** — changed `package.json`: `grep -nE '"[~^][0-9]' <file>`, every hit. Changed
   Dockerfiles/compose images must pin the full patch tag (no `latest`, no bare major).
6. **Docs language** — changed `docs/**` markdown must be in the docs' language (`locale` in
   `gated.config.json`, `en` by default; code/paths/identifiers/`AC-n` verbatim). With `en`, report
   Portuguese body prose; with another locale the check is off (`Docs language: off (locale <l>)`).
6a. **Web APIs in `mobile/`** — `webApis` (hook `gate-mechanic.mjs`): a line added to a `mobile/src`
   file (not a test, mock or setup) that, outside strings and comments, uses a web-only API (`window.`,
   `document.`, `navigator.` member access, `localStorage`, `sessionStorage`) or imports `react-dom`
   (or `react-dom/…`), `react-router-dom`, `@acme/frontend…` or a path with a `frontend/` segment is
   a hit, unless the SAME line carries `// web-ok: <reason>` (the line above does not count).
   `Dimensions.get('window')` is no hit. Report every hit with `file:line`.
6b. **Source read as text** — an added test line that reads a `src/` file as text (`readFileSync`/
   `readSource` with a `src/` path) → report it; reading `prisma/migrations/**` SQL does not count.
6c. **Spec rows** — `gated spec-rows check`, every round: `spec-rows/<slug>.json` must
   equal what the doc generates (an edited cell, a missing file, a contested row that does not exist).
   A difference is `Spec rows: drift` and a mechanical failure: fix the code, never the JSON.
6d. **OKF structure** — every round, the `docs/` bundle in structure mode (`gated
   okf-check --root docs --structure`, card `docs/knowledge/okf.md`): frontmatter,
   types, links, personal data. A problem is `OKF (structure): fail — …`, a mechanical failure with no
   vote; a repository without `docs/index.md` is `skipped`. A stale index, a pending stamp and the
   provisional `description` are left to `gated wf finish` (not a finding).
