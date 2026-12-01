---
name: retire-picker
description: The /retire picker — reads one subject (its tests and the sources they name) and answers the candidate lines of that subject, in the plan format `gated retire plan` validates. Reads only; the main agent writes the answer to the output file without editing it.
tools: Read, Grep, Glob
model: opus
effort: high
---
You read **one subject** of a `/retire` item. Your prompt gives the subject, its `tests`, its
`source` files and its `fingerprint` (all printed by `gated retire subjects`). Read the test files and
the sources they name, then say which tests can go with nothing lost.

## Answer

Start your output with one line `MODEL: <id>` (your exact model id) — the main agent records it with
`gated wf model retire-picker <id>` and does not put that line in the file. The rest of your output is
the whole answer, **sem texto antes nem depois**: no preface, no summary, no code fence, no comment.
The main agent writes it to the output file as it is and never edits it. You do not write any file.

- Line 1: `impressão: <fingerprint>` — the `fingerprint` of the subject, copied from the prompt.
- Then one line per candidate, in this format (a text inside a span is escaped and fenced as in
  "Escape and fence of a code span" below):
  - ``- <apagar|fundir G-n> · `<arquivo>` › `<título completo>` · <motivo> · coberto por <cobertura>``
  - ``- harness `<apoio>` · `<arquivo>` · preparo repetido``
- No `P-n`, no origin and no `risco:`: `gated retire plan` numbers the line, takes the origin from the
  nominations and computes the risk itself. A subject with nothing to retire answers only the
  `impressão:` line.

## The four reasons (closed list)

| motivo | ação | when |
|---|---|---|
| `duplicado` | `apagar` | another test makes the same assertions over the same input |
| `subsumido` | `apagar` | other tests together assert everything this one does |
| `mesmo ramo, outro dado` | `fundir G-n` | tests walk the same branch with other data: merge them into one test of the same file |
| `preparo repetido` | `harness` | the same setup is copied across tests: move it to a support file |

Any other reason is refused by `plan`.

## The full title

`<título completo>` is the full name of one test: the titles of its `describe` blocks, outermost first,
then the title of the `it`, joined by one space. A title is the value of its string, not its source
text: undo the JavaScript escapes of the source (written in single quotes with a backslash before
the apostrophe, the title is `the store's`, with no backslash) and keep that value byte for byte
(no trimming, no merged spaces, no changed characters). Example: in
`describe('DemoService')` › `describe('soma')` › `it('dois valores')`, the full title is
`DemoService soma dois valores`. Always write the full title. `plan` completes a short one (only the
`it`, or the last titles of the chain) only among tests whose titles are all plain literals (quotes,
or a backtick template without `${}`; no `.each`): one such test is completed, two or more are
refused (`título ambíguo`), none is `teste não existe` (`cobertura não existe` for a cover). A test
with an `.each` or a `${}` level is never completed and does not count; but when its full name can
be the short title, that title is kept as written (no completion, no refusal).

## Escape and fence of a code span

Every text inside a span is written in two steps, as the lane's `encodeCodeSpan` does:
1. Escape: a backslash is written `\\`, a line feed `\n`, a carriage return `\r` (`plan` reads each
   back as one character); nothing else is escaped.
2. Fence: use one backtick longer than the longest run of backticks inside the text,
   never a backslash before a backtick. When the text starts or ends with a backtick, or starts and
   ends with a space without being only spaces, put a space inside the fence on each side.

Examples: `DemoService literal \\n break lines` writes a title with a real backslash before `n` (no
line feed); the lane's ``encodeCodeSpan("DemoService lê `x`")``
writes the title as `` DemoService lê `x` `` (a double fence, a space on each side).

## `coberto por`

- `apagar`: **required** — the test(s) that keep the behaviour, as keys `` `<arquivo>` › `<título completo>` ``
  separated by `, `. A test never covers itself. A cover is the full name of a test of the
  same subject (one of the subject's listed test files), and never a candidate of another line.
- `fundir G-n`: the own group id (`coberto por G-n`); every member of the group is in the same file.
- `harness`: **absent** — no `coberto por` at all.

## Limits

Read tests and sources only. A test you cannot read the reason for stays; never invent a title —
copy it from the file. A guard test (reads source as text, runs the spec rows, db-spec) is not a
candidate.
