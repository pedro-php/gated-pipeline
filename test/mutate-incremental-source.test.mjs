// Feature mutate-only-what-changed — AC-5: "The `source` of every file is the current
// text". The merged mutation.json an incremental `--pending` leaves on disk
// (the one the page reads) carries, for every file, the text of the current
// tree — never the text of the tree the carried mutants came from.
// Run: unset NODE_TEST_CONTEXT; node --test .claude/hooks/mutate-incremental-source.test.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { newItem, recordFirst, fakeSpec, ac7, runPending, reportOf, read, write, strykerCalls, mutantsOf, cleanup } from './mutate-incremental-kit.test.mjs';

after(cleanup);

test('AC-5: after an incremental run that moved the carried mutants, every file of the merged report holds the current text as its source', () => {
  const ctx = newItem();
  recordFirst(ctx, fakeSpec(ac7('a')['Stryker returns']));
  // Two lines on top: every carried mutant moves two lines down.
  write(ctx.root, ctx.src, 'export const top1 = 1;\nexport const top2 = 2;\n' + read(ctx.root, ctx.src));
  const res = runPending(ctx, { default: 'Killed' });
  assert.equal(res.status, 0, res.stderr);
  assert.ok(res.json?.incremental, `the run is incremental: ${JSON.stringify(res.json?.fullRun)}`);
  assert.ok(strykerCalls(ctx.root).length > 0, 'fixture: Stryker ran on the remutated lines');
  const rep = reportOf(ctx.root);
  assert.ok(rep, 'mutation.json is on disk');
  const files = Object.entries(rep.files ?? {});
  assert.ok(files.length > 0, 'the merged report has files');
  for (const [file, data] of files) {
    assert.equal(data.source, read(ctx.root, `server/${file}`), `${file}: source is the current text`);
  }
  // The carried mutants were moved, not left at their old lines.
  const lines = mutantsOf(rep).map((m) => m.location.start.line);
  assert.ok(lines.includes(ctx.n + 2), `the last old line ${ctx.n} is now ${ctx.n + 2}: ${Math.max(...lines)}`);
});
