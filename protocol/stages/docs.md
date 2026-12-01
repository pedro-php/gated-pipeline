**docs** — `wf.mjs stage docs` runs `okf-migrate.mjs --stamp` (reply `okfStamp`). Finalize the item doc (outcome, decisions, **Mermaid** diagram; provisional `description` → one pt-BR sentence), update affected `docs/knowledge/` cards/contracts, write the page's prose. After the last `docs/` edit: `node scripts/okf-migrate.mjs --stamp` + commit. Then **generate and publish the summary page**, link it under `## Resumo publicado`, then `wf.mjs finish` — it checks the full OKF bundle too (`--no-okf "<motivo>"`, never `pii-suspect`, also after `bail`).

**E2E is declared, never omitted** — a new user-facing flow states in "Resultado" whether it gained e2e; if not, deferred work, **named, with the reason** — as are unfixed single-judge `minor`s.

`wf.mjs finish` and `wf.mjs abandon` delete the round FACTS files (`.claude/state/out/facts-round-*.md`).
