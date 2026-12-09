### Convention checks — mechanical, run for every scope
Run each on **changed files** (`git status --porcelain` / `git diff --name-only`). Report every hit;
no skip, no soften, no interpretation.

1. **AC coverage** — grep this change's test files for each `AC-<n>` ID of the spec doc; report ACs
   with ≥1 hit and with zero. A doc with no `AC-n` IDs → `skipped`.
2. **Repositories only** — DB access outside repository classes is forbidden:
   `grep -rnE "prisma\.|\$queryRaw|\$executeRaw" server/src --include="*.ts" | grep -v "\.repository\.ts"`
   → every hit with `file:line`.
3. **Swagger** — report each changed `*.controller.ts` with a route decorator (`@Get|@Post|@Put|@Patch|@Delete`)
   and zero `@Api` decorators.
4. **AsyncAPI** — a new/changed socket event name (emitted or handled in `socket/src` or `server/src`)
   must appear under `docs/knowledge/contracts/socket-events/` (the whole folder); report missing ones.
5. **Pinned versions** — changed `package.json`: `grep -nE '"[~^][0-9]' <file>`, every hit; changed
   Dockerfiles/compose images pin the full patch tag (no `latest`, no bare major).
6. **Docs language** — changed `docs/**` markdown in the docs' language (`locale` in
   `gated.config.json`, `en` by default; code/paths/identifiers/`AC-n` verbatim). With `en`, report
   Portuguese body prose; other locales: check off (`Docs language: off (locale <l>)`).
6a. **Web APIs in `mobile/`** — `webApis` (hook `gate-mechanic.mjs`): a line added to a `mobile/src`
   file (not a test, mock or setup) that, outside strings and comments, uses a web-only API (`window.`,
   `document.`, `navigator.` member access, `localStorage`, `sessionStorage`) or imports `react-dom`
   (or `react-dom/…`), `react-router-dom`, `@acme/frontend…` or a path with a `frontend/` segment is
   a hit unless the SAME line carries `// web-ok: <reason>` (the line above does not count).
   `Dimensions.get('window')` is no hit. Report every hit with `file:line`.
6b. **Source read as text** — report an added test line reading a `src/` file as text (`readFileSync`/
   `readSource` with a `src/` path); reading `prisma/migrations/**` SQL does not count.
6c. **Spec rows** — `gated spec-rows check`, every round: `spec-rows/<slug>.json` must
   equal what the doc generates (an edited cell, a missing file, a contested row that does not exist).
   A difference = `Spec rows: drift`, a mechanical failure: fix the code, never the JSON.
6d. **OKF structure** — every round, `gated okf-check --root docs --structure` (card
   `docs/knowledge/okf.md`): frontmatter, types, links, personal data. A problem is
   `OKF (structure): fail — …`, a mechanical failure with no vote; a
   repository without `docs/index.md` is `skipped`. A stale index, a pending stamp and the provisional `description` are
   left to `gated wf finish` (not a finding).
