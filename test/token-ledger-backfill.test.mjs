// Item token-ledger — AC-11 (`backfill --write` fills the section of every item doc without a closed one).
// Run: node --test .claude/hooks/token-ledger-backfill.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readdirSync } from 'node:fs';
import { withWorld, callLine, docText, sectionMd, esc, strip, iso, snapshot, NOW_PREFIX } from './token-ledger-kit.mjs';
import { spawn, execFileSync } from 'node:child_process';
import { appendFileSync, chmodSync, closeSync, constants as fsc, mkdirSync, openSync, writeFileSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { makeWorld, HOOK, NOW } from './token-ledger-kit.mjs';
import { existsSync, rmSync } from 'node:fs';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');

const CARD = 'docs/knowledge/custo-tokens.md';
const docOf = (name, lane = 'features') => `docs/${lane}/${name}.md`;
const item = (id, day, slug, input = 1000, hhmm = '12:00') =>
  callLine({ id, ts: iso(day, hhmm), branch: `worktree-${slug}`, usage: { input_tokens: input } });
const stranger = (id, day) => callLine({ id, ts: iso(day), branch: 'main', usage: { input_tokens: 5 } });
const totalLine = (md) => md.split('\n').find((l) => l.startsWith('- **Total:**'));
const merged = (when) => when;

for (const row of specRows('token-ledger', 'AC-11')) {
  const expected = strip(row['esperado']);
  const name = row['doc'];
  const slug = name.replace(/^\d{4}-\d{2}-\d{2}-/, '');
  const path = docOf(name);

  test(`AC-11 ${row.ex}: ${name} / ${row['transcritos']} / seção ${row['seção atual']} -> ${expected}`, () => {
    if (row.ex === 'a') {
      withWorld({ docs: { [path]: docText() }, merges: { [slug]: merged('2026-10-21T12:00:00Z') } }, (w) => {
        w.transcripts([item('a1', '2026-10-20', slug)]);
        const r = w.run(['backfill', '--write']);
        assert.equal(r.status, 0, r.stderr);
        const line = totalLine(w.read(path));
        assert.match(line, /^- \*\*Total:\*\* 1\.000 tokens · US\$ 0,00 · corte 2026-10-21T12:00:00(?:\.000)?Z \(merge\)$/);
      });
    } else if (row.ex === 'b' || row.ex === 'c') {
      withWorld({ docs: { [path]: docText() } }, (w) => {
        w.transcripts([stranger('s1', '2026-10-13')]);
        const r = w.run(['backfill', '--write']);
        assert.equal(r.status, 0, r.stderr);
        assert.equal(totalLine(w.read(path)), expected.replace(/^sem dados/, '- **Total:** sem dados'));
      });
    } else if (row.ex === 'd') {
      const closed = docText({ section: sectionMd({ label: 'merge', usd: '9,99' }) });
      withWorld({ docs: { [path]: closed, [docOf('2026-10-21-outro')]: docText() }, merges: { [slug]: merged('2026-10-21T12:00:00Z') } }, (w) => {
        w.transcripts([item('a1', '2026-10-20', slug), item('o1', '2026-10-21', 'outro')]);
        const r = w.run(['backfill', '--write']);
        assert.equal(r.status, 0, r.stderr);
        assert.equal(w.read(path), closed, 'closed (merge) doc intact byte for byte');
        assert.ok(totalLine(w.read(docOf('2026-10-21-outro'))), 'the run did fill the other doc');
      });
    } else if (row.ex === 'e') {
      const stale = docText({ section: sectionMd({ label: 'página', usd: '9,99', cut: '2026-11-05T09:00:00.000Z' }) });
      withWorld({ docs: { [path]: stale } }, (w) => {
        w.transcripts([item('a1', '2026-11-02', slug)]);
        const r = w.run(['backfill', '--write']);
        assert.equal(r.status, 0, r.stderr);
        const out = w.read(path);
        assert.ok(!out.includes('2026-11-05T09:00:00'), 'previous cut replaced');
        assert.match(totalLine(out), new RegExp(`corte ${esc(NOW_PREFIX)}(?:\\.\\d+)?Z \\(página\\)$`));
        assert.ok(out.endsWith(stale.slice(stale.indexOf('## Spec publicada'))), 'rest of the doc intact');
      });
    } else {
      withWorld({ docs: { [path]: docText() }, merges: { [slug]: merged('2026-10-14T12:00:00Z') } }, (w) => {
        w.transcripts([item('a1', '2026-10-13', slug)]);
        const r = w.run(['backfill', '--write']);
        assert.equal(r.status, 0, r.stderr);
        assert.match(totalLine(w.read(path)), /corte 2026-10-14T12:00:00(?:\.000)?Z \(merge, parcial\)$/);
      });
    }
  });
}

function twoDocWorld() {
  return {
    docs: {
      [docOf('2026-10-20-alfa')]: docText(),
      [docOf('2026-10-22-beta')]: docText(),
      [docOf('2026-09-01-velho', 'fixes')]: docText(),
    },
    merges: { alfa: '2026-10-21T12:00:00Z' },
  };
}
const twoDocCalls = (w) => w.transcripts([item('a1', '2026-10-20', 'alfa'), item('b1', '2026-10-22', 'beta')]);

test('AC-11 backfill writes the card last: it exists after the run and is not older than any doc', () => {
  withWorld(twoDocWorld(), (w) => {
    twoDocCalls(w);
    const r = w.run(['backfill', '--write']);
    assert.equal(r.status, 0, r.stderr);
    const card = w.mtime(CARD);
    for (const p of [docOf('2026-10-20-alfa'), docOf('2026-10-22-beta'), docOf('2026-09-01-velho', 'fixes')]) assert.ok(w.mtime(p) <= card, p);
    assert.ok(w.read(CARD).includes('## Por item'));
  });
});

test('AC-11 backfill leaves no temp file behind (temp + rename)', () => {
  withWorld(twoDocWorld(), (w) => {
    twoDocCalls(w);
    assert.equal(w.run(['backfill', '--write']).status, 0);
    const names = (d) => readdirSync(`${w.repo}/${d}`);
    assert.deepEqual(names('docs/features').sort(), ['2026-10-20-alfa.md', '2026-10-22-beta.md']);
    assert.deepEqual(names('docs/knowledge').sort(), ['.keep', 'custo-tokens.md']);
  });
});

test('AC-11 repeating after a failure in the middle gives the same bytes', () => {
  withWorld(twoDocWorld(), (w) => {
    twoDocCalls(w);
    const pristine = w.snap();
    assert.equal(w.run(['backfill', '--write']).status, 0);
    const complete = w.snap();
    // simulate a run that died after the first doc: restore the others and the card
    for (const p of [docOf('2026-10-22-beta'), docOf('2026-09-01-velho', 'fixes')]) w.write(p, pristine[p]);
    w.write(CARD, '');
    assert.equal(w.run(['backfill', '--write']).status, 0);
    assert.deepEqual(w.snap(), complete);
  });
});

test('AC-11 backfill without --write prints and touches no file', () => {
  withWorld(twoDocWorld(), (w) => {
    twoDocCalls(w);
    const before = w.snap();
    const r = w.run(['backfill']);
    assert.equal(r.status, 0, r.stderr);
    assert.ok(r.stdout.includes('## Custo em tokens') || r.stdout.includes('alfa'));
    assert.deepEqual(w.snap(), before);
    assert.deepEqual(snapshot(w.repo), before);
  });
});

test('token-ledger AC-11 backfill --write keeps an edit made to a doc while its merge cut is looked up', async () => {
  const path = docOf('2026-11-01-gama');
  const w = makeWorld({ docs: { [path]: docText() } });
  let child = null;
  try {
    // A git that holds every `git log` (the merge-cut lookup of a doc with no calls) on a FIFO.
    const bin = join(w.base, 'bin');
    const fifo = join(w.base, 'hold');
    mkdirSync(bin);
    execFileSync('mkfifo', [fifo]);
    const realGit = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
    writeFileSync(join(bin, 'git'), `#!/bin/sh\ncase " $* " in *" log "*) cat '${fifo}' >/dev/null ;; esac\nexec '${realGit}' "$@"\n`);
    chmodSync(join(bin, 'git'), 0o755);
    const env = { ...process.env, HOME: w.home, GATE_STATS_DIR: w.stats, TOKEN_LEDGER_ROOT: w.root, TOKEN_LEDGER_NOW: NOW, PATH: `${bin}:${process.env.PATH}` };
    child = spawn('node', [HOOK, 'backfill', '--write'], { cwd: w.repo, env, stdio: 'ignore' });
    const done = new Promise((res) => child.on('exit', res));
    // Wait for the lookup to block (a reader on the FIFO), edit the doc, then let the lookup go on.
    let fd = null;
    for (let i = 0; fd === null && i < 400; i += 1) {
      try {
        fd = openSync(fifo, fsc.O_WRONLY | fsc.O_NONBLOCK);
      } catch {
        await new Promise((r) => setTimeout(r, 50));
      }
    }
    assert.ok(fd !== null, 'the merge-cut lookup never ran');
    appendFileSync(join(w.repo, path), '\nEDIT DURING LOOKUP\n');
    writeSync(fd, 'go\n');
    closeSync(fd);
    assert.equal(await done, 0);
    child = null;
    const out = w.read(path);
    assert.match(out, /EDIT DURING LOOKUP/, 'the edit made during the run is kept');
    assert.equal(totalLine(out), '- **Total:** sem dados — nenhum transcrito do item');
  } finally {
    child?.kill();
    w.cleanup();
  }
});

test('token-ledger AC-11 backfill --write with an unreadable card row exits 1 and writes no doc', () => {
  const card = ['## Fora de item', '', '| dia | entrada | escrita 5m | escrita 1h | leitura cache | saída | US$ |', '|---|---|---|---|---|---|---|', '| 2026-10-01 | 1 | 0 | 0 | 0 | 0 | abc |', ''].join('\n');
  withWorld({ docs: { [docOf('2026-10-20-alfa')]: docText() }, card }, (w) => {
    w.transcripts([item('a1', '2026-10-20', 'alfa')]);
    const before = w.snap();
    const r = w.run(['backfill', '--write']);
    assert.equal(r.status, 1);
    assert.ok(r.stderr.includes('custo-tokens.md: linha 5 ilegível'), r.stderr);
    assert.deepEqual(w.snap(), before, 'no doc written, card intact');
  });
});

// Runs `backfill --write` with a git that holds every `git log` (the merge-cut lookup of a doc with no
// calls) on a FIFO; `during` runs while the lookup is held. Resolves to the exit code.
async function backfillHeldAtLookup(w, during) {
  const bin = join(w.base, 'bin');
  const fifo = join(w.base, 'hold');
  mkdirSync(bin);
  execFileSync('mkfifo', [fifo]);
  const realGit = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
  writeFileSync(join(bin, 'git'), `#!/bin/sh\ncase " $* " in *" log "*) cat '${fifo}' >/dev/null ;; esac\nexec '${realGit}' "$@"\n`);
  chmodSync(join(bin, 'git'), 0o755);
  const env = { ...process.env, HOME: w.home, GATE_STATS_DIR: w.stats, TOKEN_LEDGER_ROOT: w.root, TOKEN_LEDGER_NOW: NOW, PATH: `${bin}:${process.env.PATH}` };
  const child = spawn('node', [HOOK, 'backfill', '--write'], { cwd: w.repo, env, stdio: 'ignore' });
  const done = new Promise((res) => child.on('exit', res));
  let fd = null;
  for (let i = 0; fd === null && i < 400; i += 1) {
    try {
      fd = openSync(fifo, fsc.O_WRONLY | fsc.O_NONBLOCK);
    } catch {
      await new Promise((r) => setTimeout(r, 50));
    }
  }
  if (fd === null) {
    child.kill();
    await done;
    assert.fail('the merge-cut lookup never ran');
  }
  during();
  writeSync(fd, 'go\n');
  closeSync(fd);
  return done;
}

test('token-ledger AC-11 backfill --write does not recreate a doc removed while its merge cut is looked up', async () => {
  const path = docOf('2026-11-01-gama');
  const w = makeWorld({ docs: { [path]: docText() } });
  try {
    assert.equal(await backfillHeldAtLookup(w, () => rmSync(join(w.repo, path))), 0);
    assert.ok(!existsSync(join(w.repo, path)), 'the removed doc stays removed');
  } finally {
    w.cleanup();
  }
});
