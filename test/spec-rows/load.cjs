// Loader of the approved example rows (feature pipeline-exemplos-autonomia).
// A table runner reads its cases from `spec-rows/<slug>.json` — generated from
// the spec the user approved — instead of copying values into the test file.
// CommonJS so Jest (server), Vitest and node:test can all require it.
//
// It does not check whether the file is stale: `spec-rows.mjs check` does.
const { existsSync, readFileSync } = require('node:fs');
const { join } = require('node:path');

// Rows of `ac` that are not contested, in the order of the doc. An unknown
// slug or AC throws: a typo must never run zero cases and pass.
function specRows(slug, ac) {
  const file = join(__dirname, `${slug}.json`);
  if (!/^[\w.-]+$/.test(String(slug)) || !existsSync(file)) {
    throw new Error(`spec-rows: unknown slug '${slug}' (no spec-rows/${slug}.json)`);
  }
  const acs = JSON.parse(readFileSync(file, 'utf8')).acs ?? {};
  if (!Object.hasOwn(acs, ac)) {
    throw new Error(`spec-rows: unknown AC '${ac}' in spec-rows/${slug}.json (has: ${Object.keys(acs).join(', ') || 'none'})`);
  }
  return acs[ac].rows.filter((row) => !('contestada' in row));
}

module.exports = { specRows };
