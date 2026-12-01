// Feature pipeline-pl-1-33 — the protocol text, agents, skills, templates and
// docs the new pipeline is made of. These files ARE the pipeline's program.
// Run: node --test .claude/hooks/pl-docs.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { join, dirname, resolve, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { classifyPath } from './state.mjs';
import { protocolText } from './protocol-slices.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel) => readFileSync(join(REPO, rel), 'utf8');
const has = (rel) => existsSync(join(REPO, rel));

// The file pipeline.md itself — for its size and its split (AC-31) only.
const pipeline = () => read('.claude/skills/_pipeline/pipeline.md');
// The protocol's rule text (token-diet AC-9: pipeline.md and gate.md were
// moved word for word into the slices of protocol-slices.mjs).
const protocol = () => protocolText(REPO);
const gate = protocol;
const judge = () => read('.claude/agents/validator-judge.md');

function frontmatter(md) {
  const m = md.match(/^---\n([\s\S]*?)\n---/);
  const out = {};
  for (const line of (m?.[1] ?? '').split('\n')) {
    const kv = line.match(/^([\w-]+):\s*(.*)$/);
    if (kv) out[kv[1]] = kv[2].trim();
  }
  return out;
}

// --- specs ---------------------------------------------------------------------

test('AC-3: specs are written by Opus at high effort (spec-writer agent)', () => {
  const fm = frontmatter(read('.claude/agents/spec-writer.md'));
  assert.equal(fm.model, 'opus');
  assert.equal(fm.effort, 'high');
  assert.match(protocol(), /spec-writer/);
});

test('AC-6: spec-questioner is a Sonnet agent with the three checklists', () => {
  const md = read('.claude/agents/spec-questioner.md');
  assert.equal(frontmatter(md).model, 'sonnet');
  for (const lens of ['edge', 'testab', 'tenan']) assert.match(md, new RegExp(lens, 'i'), lens);
  assert.match(protocol(), /spec-questioner/);
  assert.match(protocol(), /Perguntas das amostras/);
});

test('AC-4 AC-5 AC-18: templates carry Interface, Falha per AC, a Log hint and the samples section', () => {
  for (const t of ['feature', 'fix']) {
    const md = read(`docs/templates/${t}.md`);
    assert.match(md, /^## Interface$/m, t);
    assert.match(md, /- novo: `/, t);
    assert.match(md, /- existente: `/, t);
    assert.match(md, /\*\*AC-1\*\*[^\n]*\*\*Falha:\*\*/, t);
    assert.match(md, /\*\*Log:\*\*/, t);
    assert.match(md, /^## Perguntas das amostras$/m, t);
  }
});

// --- tests -----------------------------------------------------------------------

test('AC-7: test-writer is a Sonnet agent that sees only the spec and the Interface', () => {
  const md = read('.claude/agents/test-writer.md');
  // Model moved Opus -> Sonnet by agent-split-token-cut AC-14 (user decision).
  assert.equal(frontmatter(md).model, 'sonnet');
  assert.match(md, /spec-extract/);
  assert.match(md, /never[^\n]*implementation|nunca[^\n]*implementa/i);
  assert.match(protocol(), /test-writer/);
});

test('AC-12: server has test:db with its own Jest config, and *.db-spec.ts is a test file', () => {
  const pkg = JSON.parse(read('server/package.json'));
  assert.match(pkg.scripts['test:db'], /jest --config .*jest\.db\.config/);
  const cfg = read('server/test/db/jest.db.config.json');
  assert.match(cfg, /db-spec/);
  assert.equal(classifyPath(REPO, 'server/src/push/x.repository.db-spec.ts'), 'test');
  assert.ok(has('server/test/db/test-prisma.ts'));
});

test('AC-13 AC-18: per-package conventions cover fakes and decision logs', () => {
  const server = read('docs/knowledge/conventions-server.md');
  assert.match(server, /repository falso|fake/i);
  assert.match(server, /toHaveBeenCalledWith/);
  const common = read('docs/knowledge/conventions.md');
  assert.match(common, /log de decisão/i);
  assert.match(common, /debug/);
});

test('AC-14: fast-check is pinned in server and frontend', () => {
  for (const p of ['server', 'frontend']) {
    const v = JSON.parse(read(`${p}/package.json`)).devDependencies?.['fast-check'];
    assert.match(v ?? '', /^\d+\.\d+\.\d+$/, p);
  }
});

// --- implementation ------------------------------------------------------------

test('AC-16: test-owner never receives the implementation', () => {
  const md = read('.claude/agents/test-owner.md');
  assert.match(md, /never[^\n]*implementation|nunca[^\n]*implementa/i);
  assert.match(protocol(), /test-owner/);
});

// --- validation ----------------------------------------------------------------

test('AC-19: the validator agent is gone and nothing live refers to it', () => {
  assert.ok(!has('.claude/agents/validator.md'));
  const live = ['CLAUDE.md', '.claude/skills', '.claude/agents', 'docs/knowledge', 'docs/templates'];
  const files = [];
  const walk = (rel) => {
    const abs = join(REPO, rel);
    if (statSync(abs).isDirectory()) for (const f of readdirSync(abs)) walk(join(rel, f));
    else if (/\.md$/.test(rel)) files.push(rel);
  };
  live.forEach(walk);
  for (const f of files) {
    assert.doesNotMatch(read(f), /subagent_type: "validator"|agents\/validator\.md|`validator` (mechanic|agent)/, f);
  }
  assert.match(gate(), /gate-mechanic\.mjs/);
});

test('AC-21: judges may run code in a read-only sandbox and deliver findings as failing tests', () => {
  const md = judge();
  assert.match(md, /LOG_LEVEL=debug/);
  assert.match(md, /scratch|rascunho/i);
  assert.match(md, /failing test|teste que falha/i);
  assert.doesNotMatch(md, /never\*\* run `npm run lint\|build\|test`/);
});

// pipeline-exemplos-autonomia AC-47: validator-judge keeps the routed lenses;
// depth and spec-blind moved to validator-depth (pinned in auto-agents.test.mjs).
test('AC-22: the judge carries the routed lenses as short checklists', () => {
  const md = judge();
  for (const l of ['tenancy-perms', 'concurrency', 'input-validation', 'contract']) {
    assert.match(md, new RegExp(`### LENS: ${l}`), l);
  }
  assert.match(gate(), /gate-stats\.mjs/);
});

test('AC-18 AC-21: judges read decision logs as hints, never as proof', () => {
  assert.match(judge(), /log[^\n]*(hint|pista)[^\n]*(proof|prova)|(proof|prova)[^\n]*log/i);
});

test('AC-23: refuter writes a repro; unproven risks have their own section', () => {
  assert.match(gate(), /refut[^\n]*(failing test|teste)/i);
  for (const t of ['feature', 'fix']) assert.match(read(`docs/templates/${t}.md`), /^## Riscos não provados$/m, t);
});

test('AC-24: every pipeline agent pins effort and opens its output with MODEL:', () => {
  const agents = readdirSync(join(REPO, '.claude/agents')).filter((f) => f.endsWith('.md'));
  assert.ok(agents.length >= 6);
  for (const a of agents) {
    const md = read(`.claude/agents/${a}`);
    const fm = frontmatter(md);
    assert.match(fm.model ?? '', /^(opus|sonnet|haiku|inherit)$/, a);
    assert.match(fm.effort ?? '', /^(low|medium|high|xhigh|max)$/, a);
    assert.match(md, /MODEL: <id>/, a);
  }
  assert.match(gate(), /wf\.mjs model/);
});

test('AC-25: round 3 is mechanic-only', () => {
  assert.match(gate(), /round 3[^\n]*(mechanic|script)[^\n]*only|judges: "none"/i);
});

test('AC-33: judges receive spec-extract output', () => {
  assert.match(gate(), /spec-extract\.mjs/);
});

// --- merge ---------------------------------------------------------------------

test('AC-1: the hotfix skill asks incident or small and fixes majors in small', () => {
  const md = read('.claude/skills/hotfix/SKILL.md');
  assert.match(md, /incident/);
  assert.match(md, /small/);
  assert.match(md, /--force-lane/);
  assert.doesNotMatch(md, /Fit check \(advisory/);
});

// --- context ---------------------------------------------------------------------

test('AC-30: CLAUDE.md is at most 6 KB and carries no incident history', () => {
  const md = read('CLAUDE.md');
  assert.ok(Buffer.byteLength(md) <= 6 * 1024, `${Buffer.byteLength(md)} bytes`);
  assert.doesNotMatch(md, /Aug–Sep 2026|34–41%|11 gate rounds/);
});

test('AC-31: pipeline and gate are split; conventions are split per package', () => {
  assert.ok(has('.claude/skills/_pipeline/gate.md'));
  assert.doesNotMatch(pipeline(), /^## Validation gate \(ensemble\)$/m);
  for (const p of ['server', 'socket', 'frontend']) assert.ok(has(`docs/knowledge/conventions-${p}.md`), p);
  assert.ok(Buffer.byteLength(pipeline()) < 20 * 1024);
});

// GFM heading slug, the anchor a markdown link targets.
function slug(h) {
  return h
    .trim()
    .toLowerCase()
    .replace(/<[^>]+>/g, '')
    .replace(/[^\p{L}\p{N}\s_-]/gu, '')
    .replace(/\s/g, '-');
}
function anchorsOf(md) {
  const seen = new Map();
  const out = new Set();
  let fence = false;
  for (const line of md.split('\n')) {
    if (/^```/.test(line)) fence = !fence;
    if (fence) continue;
    const m = line.match(/^#{1,6}\s+(.*)$/);
    if (!m) continue;
    const base = slug(m[1]);
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    out.add(n ? `${base}-${n}` : base);
  }
  return out;
}

const SPLIT = [
  'docs/knowledge/contracts/rest-api',
  'docs/knowledge/contracts/socket-events',
  'docs/knowledge/modules/chat',
  'docs/knowledge/modules/agentes',
  'docs/knowledge/modules/calendar',
];

test('AC-32: the five big cards are folders with an index.md index', () => {
  for (const d of SPLIT) {
    assert.ok(!has(`${d}.md`), `${d}.md still exists`);
    assert.ok(has(`${d}/index.md`), `${d}/index.md`);
    assert.ok(readdirSync(join(REPO, d)).filter((f) => f.endsWith('.md')).length >= 2, d);
  }
});

test('AC-32: no markdown link in docs/, .claude/ or CLAUDE.md is broken (file and anchor)', () => {
  const roots = ['docs', '.claude/skills', '.claude/agents', 'CLAUDE.md'];
  const files = [];
  const walk = (rel) => {
    const abs = join(REPO, rel);
    if (statSync(abs).isDirectory()) {
      for (const f of readdirSync(abs)) if (f !== 'node_modules') walk(join(rel, f));
    } else if (rel.endsWith('.md')) files.push(rel);
  };
  roots.forEach(walk);
  const broken = [];
  const cache = new Map();
  for (const f of files) {
    const md = read(f).replace(/```[\s\S]*?```/g, '').replace(/`[^`\n]*`/g, '');
    for (const m of md.matchAll(/\]\(([^)\s]+)\)/g)) {
      const href = m[1];
      if (/^(https?:|mailto:|#)/.test(href)) continue;
      const [path, anchor] = href.split('#');
      // Root-absolute links (`/knowledge/x.md`) resolve against the docs/
      // bundle root; everything else resolves against the linking file.
      const rootAbs = /^\/(?!\/)/.test(path);
      const target = rootAbs
        ? resolve(join(REPO, 'docs'), `.${decodeURI(path)}`)
        : resolve(join(REPO, dirname(f)), decodeURI(path));
      const rel = relative(REPO, target);
      // Only links into the knowledge base are checked: historical item docs
      // link to source files that were renamed long ago.
      if (!rel.startsWith('docs/knowledge')) continue;
      if (!existsSync(target)) {
        broken.push(`${f} → ${href}`);
        continue;
      }
      if (anchor && target.endsWith('.md') && SPLIT.some((d) => rel.startsWith(d))) {
        if (!cache.has(target)) cache.set(target, anchorsOf(readFileSync(target, 'utf8')));
        if (!cache.get(target).has(decodeURIComponent(anchor))) broken.push(`${f} → ${href} (anchor)`);
      }
    }
  }
  assert.deepEqual(broken.slice(0, 20), [], `${broken.length} broken`);
});

test('AC-34: the pipeline card exists and index.md links it', () => {
  assert.ok(has('docs/knowledge/pipeline.md'));
  assert.match(read('docs/knowledge/index.md'), /\(\/knowledge\/pipeline\.md\)/);
});
