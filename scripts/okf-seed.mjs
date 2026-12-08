// Seed of the item doc (feature pipeline-writes-okf, AC-12). `wf.mjs start`
// writes the doc of a new item from docs/templates/<feature|fix|hotfix>.md;
// this module builds its text, purely:
//
//   - a frontmatter with exactly type (Feature | Fix | Hotfix | Retire), title (the
//     slug with `-` → space and the first letter upper case), description
//     (PROVISIONAL_DESCRIPTION, replaced by hand by the `docs` stage) and
//     timestamp (`now`, UTC, no fraction), in the line format of
//     scripts/okf-migrate.mjs — text values JSON-quoted, type and timestamp
//     bare, no tags;
//   - then the template body without the template's own frontmatter, with
//     four swaps in the header (the lines before the first `## `): `<name>`
//     in the first H1, `<slug>` in the `- **Slug:**` line, `<YYYY-MM-DD>` in
//     the `- **Date:**` line and, for a hotfix, `<incident | small>` in the
//     `- **Kind:**` line. A line that is missing is not swapped; nothing else
//     changes.
//
// A template whose frontmatter is invalid (unclosed block, BOM, `\r`, bad
// line) gives { error: "template-invalid" }; one without frontmatter is all
// body.

import { PROVISIONAL_DESCRIPTION, isoSeconds, parseFrontmatter } from "./okf-check.mjs";
import { L } from "./locale.mjs";

const ITEM_TYPES = { feature: "Feature", fix: "Fix", hotfix: "Hotfix", retire: "Retire" };

// The title of a slug: `send-queue` → `Send queue`.
const titleOf = (slug) => {
  const t = slug.replaceAll("-", " ");
  return t.charAt(0).toUpperCase() + t.slice(1);
};

// The text of the item doc of `type`/`slug`, from the template text:
// { text } or { error: "template-invalid" }. Throws for an unknown type, a
// slug that is not a string or an invalid `now`.
export function seedItemDoc({ templateText, type, slug, date, now, hotfixKind }) {
  if (!Object.hasOwn(ITEM_TYPES, type)) throw new Error(`okf-seed: unknown type: ${type}`);
  if (typeof slug !== "string" || slug === "") throw new Error("okf-seed: slug missing");
  const ms = (now instanceof Date ? now : new Date(now)).getTime();
  if (!Number.isFinite(ms)) throw new Error("okf-seed: invalid now instant");
  const parsed = parseFrontmatter(templateText);
  if (parsed.error) return { error: "template-invalid" };
  const lines = (parsed.data ? parsed.body : String(templateText)).split("\n");

  let headerEnd = lines.findIndex((l) => l.startsWith("## "));
  if (headerEnd < 0) headerEnd = lines.length;
  // The first header line that `is` the line of the swap: its first `from`
  // becomes `to` (a function replacement, so `$` in a value stays literal).
  const swap = (is, from, to) => {
    if (typeof to !== "string") return;
    const at = lines.slice(0, headerEnd).findIndex(is);
    if (at >= 0) lines[at] = lines[at].replace(from, () => to);
  };
  const title = titleOf(slug);
  swap((l) => l.startsWith("# "), "<name>", title);
  swap((l) => l.startsWith("- **Slug:**"), "<slug>", slug);
  swap((l) => l.startsWith(`- **${L("label.date")}:**`), "<YYYY-MM-DD>", date);
  if (type === "hotfix") swap((l) => l.startsWith(`- **${L("label.hotfixKind")}:**`), "<incident | small>", hotfixKind);

  const frontmatter = [
    `type: ${ITEM_TYPES[type]}`,
    `title: ${JSON.stringify(title)}`,
    `description: ${JSON.stringify(PROVISIONAL_DESCRIPTION)}`,
    `timestamp: ${isoSeconds(ms)}`,
  ];
  return { text: `---\n${frontmatter.join("\n")}\n---\n${lines.join("\n")}` };
}
