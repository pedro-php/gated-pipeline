// Shared fixture for the token-ledger CLI tests (item token-ledger): a temp git repo with docs, state,
// fake transcripts and a fake gate-stats dir; the CLI runs as a subprocess. Not a test file.
import { spawnSync, execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export const HOOK = fileURLToPath(new URL('./token-ledger.mjs', import.meta.url));
export const NOW = '2026-11-11T12:00:00.000Z';
export const NOW_PREFIX = '2026-11-11T12:00:00';
export const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export const strip = (cell) => String(cell).replace(/`/g, '');

export function put(path, text) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

export const iso = (day, hhmm = '12:00', sec = '00') => `${day}T${hhmm}:${sec}.000Z`;

export function callLine({ id, ts, model = 'claude-opus-5-5', branch = 'worktree-alfa', usage, extra = {}, content }) {
  const j = {
    type: 'assistant',
    timestamp: ts,
    gitBranch: branch,
    ...extra,
    message: { id, model, usage: { input_tokens: 0, output_tokens: 0, ...usage }, ...(content ? { content } : {}) },
  };
  return JSON.stringify(j);
}

export function docText({ title = 'Feature: x', section = null, spec = true } = {}) {
  return [
    '---',
    `title: ${title}`,
    '---',
    '',
    `# ${title}`,
    '',
    '## Especificações',
    '',
    'texto da spec',
    '',
    ...(section ? [section.trimEnd(), ''] : []),
    ...(spec ? ['## Spec publicada', '', 'https://example.invalid/spec', ''] : []),
  ].join('\n');
}

export function sectionMd({ usd = '10,00', tokens = '1.000.000', label = 'merge', cut = '2026-10-21T12:00:00.000Z' } = {}) {
  return [
    '## Custo em tokens',
    '',
    '<!-- gerado por token-ledger.mjs; não edite -->',
    '',
    `- **Total:** ${tokens} tokens · US$ ${usd} · corte ${cut} (${label})`,
    '',
    '| estágio | entrada | escrita 5m | escrita 1h | leitura cache | saída | US$ |',
    '|---|---|---|---|---|---|---|',
    `| specs | ${tokens} | 0 | 0 | 0 | 0 | ${usd} |`,
    `| total | ${tokens} | 0 | 0 | 0 | 0 | ${usd} |`,
    '',
    '| estágio | papel | chamadas | tokens | US$ |',
    '|---|---|---|---|---|',
    `| specs | principal | 1 | ${tokens} | ${usd} |`,
    '',
  ].join('\n');
}

// Everything under dir except .git, as { relativePath: content }.
export function snapshot(dir) {
  const out = {};
  const walk = (d, rel) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (e.name === '.git') continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(join(d, e.name), r);
      else out[r] = readFileSync(join(d, e.name), 'utf8');
    }
  };
  walk(dir, '');
  return out;
}

// Lines of the `## heading` section (up to the next `## `), or null.
export function sectionOf(md, heading) {
  const lines = md.split('\n');
  const i = lines.findIndex((l) => l.trim() === heading);
  if (i < 0) return null;
  let j = i + 1;
  while (j < lines.length && !/^## /.test(lines[j])) j += 1;
  return lines.slice(i + 1, j);
}

const gitEnv = (date) => ({
  ...process.env,
  GIT_AUTHOR_NAME: 't',
  GIT_AUTHOR_EMAIL: 't@example.invalid',
  GIT_COMMITTER_NAME: 't',
  GIT_COMMITTER_EMAIL: 't@example.invalid',
  GIT_AUTHOR_DATE: date,
  GIT_COMMITTER_DATE: date,
});
const git = (repo, args, date = '2026-10-01T00:00:00Z') =>
  execFileSync('git', ['-C', repo, '-c', 'commit.gpgsign=false', ...args], { env: gitEnv(date), stdio: 'pipe' });

/**
 * docs: { 'docs/features/2026-10-20-alfa.md': text }   active: { slug, doc } | null
 * merges: { slug: ISO }   card: text | null   events: Event[] | null (written to GATE_STATS_DIR)
 */
export function makeWorld({ docs = {}, active = null, merges = {}, card = null, events = null } = {}) {
  const base = mkdtempSync(join(tmpdir(), 'ledger-cli-'));
  const repo = join(base, 'repo');
  const root = join(base, 'tx');
  const stats = join(base, 'stats');
  const home = join(base, 'home');
  for (const d of [repo, root, stats, home]) mkdirSync(d, { recursive: true });
  git(repo, ['init', '-q', '-b', 'development']);
  put(join(repo, 'README.md'), 'readme\n');
  put(join(repo, 'docs', 'knowledge', '.keep'), '');
  for (const [p, text] of Object.entries(docs)) put(join(repo, p), text);
  if (card !== null) put(join(repo, 'docs', 'knowledge', 'custo-tokens.md'), card);
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-q', '-m', 'init']);
  for (const [slug, when] of Object.entries(merges)) {
    git(repo, ['checkout', '-q', '-b', `worktree-${slug}`], when);
    put(join(repo, `work-${slug}.txt`), 'w\n');
    git(repo, ['add', `work-${slug}.txt`], when);
    git(repo, ['commit', '-q', '-m', `work ${slug}`], when);
    git(repo, ['checkout', '-q', 'development'], when);
    git(repo, ['merge', '-q', '--no-ff', '-m', `Merge branch 'worktree-${slug}'`, `worktree-${slug}`], when);
  }
  if (active) put(join(repo, '.claude', 'state', 'current.json'), JSON.stringify({ slug: active.slug, artifacts: { doc: active.doc } }));
  if (events) put(join(stats, 'stage-events.jsonl'), events.map((e) => JSON.stringify(e)).join('\n') + '\n');

  const env = () => ({ ...process.env, HOME: home, GATE_STATS_DIR: stats, TOKEN_LEDGER_ROOT: root, TOKEN_LEDGER_NOW: NOW });
  return {
    base,
    repo,
    root,
    stats,
    home,
    read: (p) => readFileSync(join(repo, p), 'utf8'),
    write: (p, text) => put(join(repo, p), text),
    transcripts(lines, { proj = 'proj', session = 'sess1' } = {}) {
      put(join(root, proj, `${session}.jsonl`), lines.join('\n') + '\n');
    },
    resetTranscripts() {
      rmSync(root, { recursive: true, force: true });
      mkdirSync(root, { recursive: true });
    },
    snap: () => snapshot(repo),
    mtime: (p) => statSync(join(repo, p)).mtimeMs,
    run(args, extraEnv = {}) {
      const r = spawnSync('node', [HOOK, ...args], { cwd: repo, env: { ...env(), ...extraEnv }, encoding: 'utf8' });
      return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '', signal: r.signal };
    },
    cleanup: () => rmSync(base, { recursive: true, force: true }),
  };
}

export function withWorld(opts, fn) {
  const w = makeWorld(opts);
  try {
    return fn(w);
  } finally {
    w.cleanup();
  }
}
