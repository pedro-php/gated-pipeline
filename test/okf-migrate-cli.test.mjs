// Feature docs-open-knowledge-format — the `node scripts/okf-migrate.mjs`
// command line: flags, report, exit codes, --check (AC-13) and --anonymize
// (AC-33), run as a child process over synthetic bundles in os.tmpdir().
// Run: node --test .claude/hooks/okf-migrate-cli.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { symlinkSync } from 'node:fs';
import { join, posix } from 'node:path';
import { MIGRATE, cli, code, drop, fmOf, get, put, report, specRows, spans, tmpBundle, tree, unescapeNl } from './okf-kit.test.mjs';

async function withBundle(fn) {
  const { base, root } = tmpBundle();
  try {
    return await fn(root, base);
  } finally {
    drop(base);
  }
}

// `--root <fixture>` and friends → argv.
function argv(cmd, { root, base }) {
  const out = [];
  for (const tok of cmd.split(' ').filter(Boolean)) {
    if (tok === '<fixture>') out.push(root);
    else if (tok.startsWith('<tmp>/')) out.push(join(base, tok.slice('<tmp>/'.length)));
    else if (tok === '<regular-file>') out.push(put(base, 'regular-file.txt', 'x\n'));
    else if (tok === '<symlink-to-the-fixture>') {
      const link = join(base, 'link-to-the-fixture');
      symlinkSync(root, link);
      out.push(link);
    } else out.push(tok);
  }
  return out;
}

const usage = (stderr) => stderr.split('\n').some((l) => l.startsWith('usage: okf-migrate.mjs'));

// ------------------------------------------------------------------- AC-13

const AC13 = specRows('docs-open-knowledge-format', 'AC-13');
const rowA = AC13.find((r) => r.ex === 'a');
const fixtureFiles = spans(rowA['bundle state']).filter((x) => x.endsWith('.md'));
const fixtureA = (root) => {
  for (const p of fixtureFiles) put(root, p, `# ${posix.basename(p, '.md')}\n\nText of ${p}.\n`);
};

for (const row of AC13) {
  test(`AC-13.${row.ex}: okf-migrate ${row.command} on ${row['bundle state']} → exit ${row['expected: exit']}, ${row['expected: output']}`, () =>
    withBundle(async (root, base) => {
      const state = row['bundle state'];
      const output = row['expected: output'];
      if (/empty bundle/.test(state)) {
        // only the root folder
      } else if (/the result of example k/.test(state)) {
        fixtureA(root);
        put(root, 'knowledge/d.md', '---\ntitle: "D"\n# D\n');
        cli(MIGRATE, ['--root', root]);
      } else if (/the bundle of example a plus `knowledge\/d\.md`/.test(state)) {
        fixtureA(root);
        put(root, 'knowledge/d.md', '---\ntitle: "D"\n# D\n');
      } else if (/the result of example a/.test(state)) {
        fixtureA(root);
        cli(MIGRATE, ['--root', root]);
        const s = spans(state);
        if (/edited in/.test(state)) {
          const rel = s.find((x) => x.endsWith('.md'));
          const line = s.find((x) => x.startsWith('description:'));
          const text = get(root, rel) ?? '';
          put(root, rel, text.replace(/^description: .*$/m, line));
        } else if (/plus a link/.test(state)) {
          const rel = s.find((x) => x.endsWith('.md') && x.includes('/'));
          put(root, rel, `${get(root, rel) ?? ''}\nSee ${s.find((x) => x.startsWith('['))} here.\n`);
        } else if (/plus a new/.test(state)) {
          const rel = s.find((x) => x.endsWith('.md'));
          put(root, rel, '# New\n\nNew text.\n');
        }
      } else {
        // `never migrated`, `the bundle of example a`, or no state given (`—`)
        fixtureA(root);
      }

      const before = tree(root);
      const args = argv(code(row.command), { root, base });
      const r = cli(MIGRATE, args);
      const exit = Number(code(row['expected: exit']));
      assert.equal(r.status, exit, `exit ${exit}; stdout ${r.stdout.slice(0, 300)}; stderr ${r.stderr.slice(0, 300)}`);

      if (exit === 2) {
        assert.equal(r.stdout, '', 'stdout empty on exit 2');
        if (/stderr names the root/.test(output)) assert.ok(r.stderr.includes(args[args.indexOf('--root') + 1]), r.stderr);
        if (/usage line/.test(output)) assert.ok(usage(r.stderr), `usage line on stderr: ${r.stderr}`);
        if (/nothing written/.test(output)) assert.deepEqual(tree(root), before);
        return;
      }

      if (/stdout exactly/.test(output)) {
        const [json, nl] = spans(output);
        assert.equal(r.stdout, json + unescapeNl(nl));
        if (/no file created/.test(output)) assert.deepEqual(tree(root), {});
        return;
      }

      const out = report(r);
      assert.deepEqual(Object.keys(out), ['changed', 'files', 'broken', 'outside', 'invalid', 'anonymized', 'anonymizeSkipped']);
      const changed = /`changed: (\d+)`/.exec(output);
      if (changed) assert.equal(out.changed, Number(changed[1]));
      if (/`files` = the 3 files/.test(output)) {
        const extra = spans(output).filter((x) => x.endsWith('.md'));
        assert.deepEqual(out.files, [...fixtureFiles, ...extra].sort());
      }
      const contains = /`files` contains (.*)$/.exec(output);
      if (contains) for (const f of spans(contains[1]).filter((x) => x.endsWith('.md'))) assert.ok(out.files.includes(f), `files has ${f}: ${out.files}`);
      if (/tree byte-for-byte identical|no file written/.test(output)) assert.deepEqual(tree(root), before);
      const desc = /the description stays `([^`]+)`/.exec(output);
      if (desc) assert.equal(fmOf(root, spans(state).find((x) => x.endsWith('.md'))).data.description, desc[1]);
      const invalid = /`invalid` = `([^`]+)`/.exec(output);
      if (invalid) assert.deepEqual(out.invalid, JSON.parse(invalid[1]));
      if (/the other files migrated/.test(output)) for (const f of fixtureFiles) fmOf(root, f);
      const invalidWith = /`invalid` with `([^`]+)`/.exec(output);
      if (invalidWith) assert.ok(out.invalid.some((e) => e.file === invalidWith[1]), JSON.stringify(out.invalid));
      if (/no temporary leftover/.test(output)) {
        assert.deepEqual(Object.keys(tree(root)).sort(), [...new Set([...Object.keys(before), ...out.files])].sort());
      }
    }));
}

// ------------------------------------------------------------------- AC-33

const AC33 = specRows('docs-open-knowledge-format', 'AC-33');
const a33 = AC33.find((r) => r.ex === 'a');
const PHONE = spans(a33['bundle state'])[1];
const A_FILE = spans(a33['bundle state'])[0];
const aState = (root) => {
  put(root, A_FILE, `# A\n\nCall ${PHONE} today.\n`);
  cli(MIGRATE, ['--root', root]);
};
// Item 2 (pipeline-escreve-okf) AC-27: every entry carries `max`, an integer
// ≥ 1; without it the list is out of format and `--anonymize` exits 2 (AC-28 d).
// `max` = the doc's count of the fixture's only PII (PHONE). A listed doc with
// no occurrence gets `max: 1` — a stale count, which AC-28 says is not a
// format error (AC-28 c), so AC-33.i still tests what it tested.
const allow = (root, files) =>
  JSON.stringify(
    files.map((file) => ({
      file,
      reason: 'the number is the evidence',
      max: Math.max(1, (get(root, file) ?? '').split(PHONE).length - 1),
    })),
  );
// Item 2 AC-1 converts every `.md` of the bundle, so the item-1 row's
// `reports/r.md` is now converted (and anonymized). AC-33.f pins "non-converted
// files are never touched": keep it on what AC-1 still leaves out — a non-`.md`
// file at the row's path and the row's `.md` under a dot-folder (AC-1 h, k).
const nonConverted = (rel) => [rel.replace(/\.md$/, '.txt'), `.${rel}`];

for (const row of AC33) {
  test(`AC-33.${row.ex}: okf-migrate ${row.command} on ${row['bundle state']} → exit ${row['expected: exit']}, ${row['expected: output and disk']}`, () =>
    withBundle(async (root, base) => {
      const state = row['bundle state'];
      const want = row['expected: output and disk'];
      const s = spans(state);
      let watched = A_FILE;
      let alsoWatched = [];
      if (/already migrated/.test(state) || /the bundle of example a, before/.test(state)) aState(root);
      else if (/the result of example a/.test(state)) {
        aState(root);
        cli(MIGRATE, ['--root', root, '--anonymize']);
      } else if (/the bundle of example a with/.test(state)) {
        aState(root);
        put(root, s[0], allow(root, [s[1]]));
      } else if (/not converted/.test(state)) {
        [watched, ...alsoWatched] = nonConverted(s[0]);
        for (const f of [watched, ...alsoWatched]) put(root, f, `# R\n\nCall ${s[1]} today.\n`);
        put(root, 'knowledge/b.md', '# B\n\nText.\n');
      } else if (/with content/.test(state)) {
        put(root, A_FILE, `# A\n\nCall ${PHONE} today.\n`);
        put(root, s[0], s[1]);
      } else if (/never migrated/.test(state)) {
        watched = s[0];
        put(root, watched, `# Feature: A\n\n**Goal:** Call ${s[1]} tomorrow.\n\nCall ${s[1]} today.\n`);
      } else if (/exception list with/.test(state)) {
        aState(root);
        put(root, s[0], '# B\n\nText.\n');
        put(root, '.okf-pii-allow.json', allow(root, [s[0]]));
      } else assert.fail(`AC-33.${row.ex}: no fixture for "${state}"`);

      const before = tree(root);
      const watchedBefore = get(root, watched);
      const alsoBefore = alsoWatched.map((f) => get(root, f));
      // `the same command again` repeats the command of row a.
      const cmd = /the same command/.test(row.command) ? code(a33.command) : code(row.command);
      const r = cli(MIGRATE, argv(cmd, { root, base }));
      const exit = Number(code(row['expected: exit']));
      assert.equal(r.status, exit, `exit ${exit}; stdout ${r.stdout.slice(0, 300)}; stderr ${r.stderr.slice(0, 300)}`);

      if (exit === 2) {
        assert.equal(r.stdout, '');
        const cited = spans(want).find((x) => x.startsWith('.okf'));
        if (cited) assert.ok(r.stderr.includes(cited), r.stderr);
        assert.deepEqual(tree(root), before, 'nothing written');
        return;
      }
      const out = report(r);
      const w = spans(want);
      const listIs = (key) => {
        const m = new RegExp(`\`${key}\` = \`([^\`]+)\``).exec(want);
        if (m) assert.deepEqual(out[key], JSON.parse(m[1]));
        if (new RegExp(`\`${key}: \\[\\]\``).test(want)) assert.deepEqual(out[key], []);
      };
      listIs('anonymized');
      listIs('anonymizeSkipped');
      const changed = /`changed: (\d+)`/.exec(want);
      if (changed) assert.equal(out.changed, Number(changed[1]));
      if (/nothing written/.test(want)) assert.deepEqual(tree(root), before);
      if (/untouched|phone intact/.test(want)) {
        assert.equal(get(root, watched), watchedBefore);
        alsoWatched.forEach((f, i) => assert.equal(get(root, f), alsoBefore[i], `${f} untouched`));
      }
      const now = get(root, watched) ?? '';
      if (/^`anonymized` = .*; file with `/.test(want)) assert.ok(now.includes(w.at(-1)) && !now.includes(PHONE), now);
      if (/frontmatter `description` and body with/.test(want)) {
        const synthetic = w.find((x) => x.startsWith('('));
        const fm = fmOf(root, watched);
        assert.ok(String(fm.data.description).includes(synthetic), `description: ${fm.data.description}`);
        assert.ok(fm.body.includes(synthetic), fm.body);
        assert.equal(now.includes(w.at(-1)), false, `no ${w.at(-1)} left`);
      }
    }));
}
