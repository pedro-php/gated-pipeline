// Types of `spec-rows/load.cjs`, so a TypeScript runner (`server/`, `socket/`,
// `frontend/`) can `import { specRows } from '<rel>/spec-rows/load.cjs'` and
// pass the typed lint rules (`no-unsafe-call`, `no-unsafe-member-access`).

/**
 * Rows of `ac` in `spec-rows/<slug>.json` that are not contested, in the order
 * of the doc. Every cell is the text of the table cell, keyed by column name
 * (`ex` first). Throws an `Error` whose message carries `spec-rows:` for an
 * unknown slug or AC.
 */
export function specRows(slug: string, ac: string): Record<string, string>[];
