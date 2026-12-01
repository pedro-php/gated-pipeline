// Item mobile-expo-fundacao — AC-9 (mobile dependency pins vs lockfile / server) and
// AC-16 (pipeline surfaces outside the hooks code cite the mobile app).
// The approved example rows are the cases (specRows); cells are read by small
// parsers keyed by `ex`, never copied here.
// Run: node --test .claude/hooks/mobile-package-surfaces.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { join, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';

const { specRows } = createRequire(import.meta.url)('../../spec-rows/load.cjs');
const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const yaml = createRequire(join(REPO, 'server', 'package.json'))('js-yaml');

const abs = (rel) => join(REPO, rel);
const text = (rel) => {
  assert.ok(existsSync(abs(rel)), `${rel} must exist`);
  return readFileSync(abs(rel), 'utf8');
};
const json = (rel) => JSON.parse(text(rel));
const ticks = (cell) => [...cell.matchAll(/`([^`]+)`/g)].map((m) => m[1]);
const EXACT = /^\d+\.\d+\.\d+$/;
const sectionOf = (md, heading) => {
  const i = md.indexOf(heading);
  assert.ok(i >= 0, `section ${heading} must exist`);
  const rest = md.slice(i + heading.length);
  const next = rest.search(/\n#{1,3} /);
  return next < 0 ? rest : rest.slice(0, next);
};

const mobile = () => json('mobile/package.json');
const server = () => json('server/package.json');
const depsOf = (pkg) => ({ ...pkg.dependencies, ...pkg.devDependencies });
const flat = (o) => Object.values(o).flatMap((v) => (typeof v === 'object' ? flat(v) : [v]));

for (const row of specRows('mobile-expo-fundacao', 'AC-9')) {
  test(`AC-9.${row.ex}: ${row['verificação (JSON parseado)']}`, () => {
    const esp = row['esperado'];
    const pkg = mobile();
    const t = ticks(esp);
    switch (row.ex) {
      case 'a': {
        const all = depsOf(pkg);
        assert.ok(Object.keys(all).length > 0);
        for (const [name, v] of Object.entries(all)) assert.match(v, EXACT, name);
        break;
      }
      case 'b': {
        for (const key of ticks(row['verificação (JSON parseado)'])) {
          const block = pkg[key];
          if (block === undefined) continue;
          for (const v of flat(block)) assert.match(v, EXACT, key);
        }
        break;
      }
      case 'c':
        assert.equal(pkg.dependencies.expo, t[0]);
        break;
      case 'd':
        for (const k of ['@stryker-mutator/core', '@stryker-mutator/jest-runner']) {
          assert.ok(server().devDependencies[k]);
          assert.equal(pkg.devDependencies[k], server().devDependencies[k]);
        }
        break;
      case 'e':
        assert.ok(server().devDependencies.jest);
        assert.equal(pkg.devDependencies.jest, server().devDependencies.jest);
        break;
      case 'f': {
        const [depsPart, devPart] = esp.split('`devDependencies`');
        for (const n of ticks(depsPart).filter((x) => x !== 'dependencies')) assert.ok(pkg.dependencies?.[n], `dependencies.${n}`);
        for (const n of ticks(devPart)) assert.ok(pkg.devDependencies?.[n], `devDependencies.${n}`);
        break;
      }
      case 'g': {
        const lock = json('mobile/package-lock.json');
        assert.equal(String(lock.lockfileVersion), t[0]);
        const root = lock.packages[''];
        assert.deepEqual(root.dependencies, pkg.dependencies);
        assert.deepEqual(root.devDependencies, pkg.devDependencies);
        break;
      }
      case 'h': {
        const lock = json('mobile/package-lock.json');
        assert.equal(lock.packages['node_modules/expo']?.version, t[0]);
        break;
      }
      case 'i': {
        for (const n of t.slice(0, 5)) assert.ok(pkg.scripts?.[n], `script ${n}`);
        // cell after the five names: `build` = `<command>`; `lint` sem `--fix`
        const [buildKey, buildCmd, lintKey, fixFlag] = t.slice(5);
        assert.equal(pkg.scripts[buildKey], buildCmd);
        assert.ok(!pkg.scripts[lintKey].includes(fixFlag), 'lint without --fix');
        break;
      }
      case 'j':
        assert.equal(pkg.name, t[0]);
        assert.equal(String(pkg.private), t[1]);
        assert.equal(pkg.main, t[2]);
        break;
      default:
        assert.fail(`unhandled row ${row.ex}`);
    }
  });
}

const SETTINGS = '.claude/settings.json';
const CI = '.github/workflows/ci.yml';
const CONV = 'docs/knowledge/conventions-mobile.md';

for (const row of specRows('mobile-expo-fundacao', 'AC-16')) {
  test(`AC-16.${row.ex}: ${row['arquivo']} ${row['verificação']}`, async () => {
    const esp = row['esperado'];
    const t = ticks(esp);
    switch (row.ex) {
      case 'a': {
        const allow = json(SETTINGS).permissions.allow;
        const wanted = t.filter((x) => x.startsWith('Bash('));
        assert.equal(wanted.length, 3);
        for (const p of wanted) assert.ok(allow.includes(p), p);
        break;
      }
      case 'b': {
        const job = yaml.load(text(CI)).jobs['lint-unit'];
        assert.ok(job.strategy.matrix.pkg.includes(t[0]));
        for (const s of job.steps) {
          if (typeof s.if === 'string') assert.ok(!/!=\s*'mobile'/.test(s.if) && !/!contains\(/.test(s.if), s.if);
        }
        break;
      }
      case 'c': {
        const cond = ticks(row['verificação']).find((x) => x.startsWith('if:')).slice(3).trim();
        const steps = yaml.load(text(CI)).jobs['lint-unit'].steps.filter((s) => s.if === cond);
        assert.ok(steps.length > 0, 'step with the mobile condition');
        // cell: `run` = `<command>`
        const [field, cmd] = t;
        assert.ok(steps.some((s) => String(s[field]).trim() === cmd), `${field} = ${cmd}`);
        break;
      }
      case 'd': {
        const md = text('.claude/agents/validator-judge.md');
        const name = t[0];
        const desc = md.match(/^description:[\s\S]*?(?=\n[a-z]+:|\n---)/m)?.[0] ?? '';
        assert.ok(desc.includes(name), 'description');
        assert.ok(md.split('\n').some((l) => l.includes('LENS:') && l.includes(name)), 'LENS: line');
        const sec = sectionOf(md, `### LENS: ${name}`).toLowerCase();
        const items = esp
          .split('cita ')[1]
          .replace(/\([^)]*\)/g, '')
          .split(/,| e /)
          .map((s) => s.trim().toLowerCase())
          .filter(Boolean);
        assert.equal(items.length, 5);
        for (const it of items) assert.ok(sec.includes(it), it);
        break;
      }
      case 'e': {
        const target = t.find((x) => x.includes('conventions-mobile'));
        assert.ok(existsSync(abs(target)), `${target} exists`);
        // bare names in the cell sit in the directory of the first path listed
        const [first, ...rest] = ticks(row['arquivo']);
        const files = [first, ...rest.map((f) => (f.includes('/') ? f : join(dirname(first), f)))];
        assert.equal(files.length, 3);
        // pipeline-essencial AC-1/AC-3 deleted per-role agent files: a listed file that
        // no longer exists must be a role launched (launchFor) as another listed agent,
        // so the convention link reaches it through that agent's prompt.
        const { launchFor } = await import('./agent-effort.mjs');
        for (const f of files) {
          if (existsSync(abs(f))) {
            assert.ok(text(f).includes('conventions-mobile.md'), f);
            continue;
          }
          const launch = launchFor(REPO, basename(f, '.md'));
          assert.ok(launch, `${f} removed: its role must still be launchable`);
          const via = join(dirname(f), `${launch.agent}.md`);
          assert.ok(files.includes(via), `${f} launched as ${via}, a listed agent`);
          assert.ok(text(via).includes('conventions-mobile.md'), via);
        }
        break;
      }
      case 'f': {
        const md = text('.claude/skills/_pipeline/stages/tests.md');
        // pipeline-essencial AC-7 cut the slice: the per-package test kinds and the
        // package-convention links moved to the test-writer prompt (inventory: "Jest+RNTL
        // no mobile" → test-writer.md). A cell value missing from the slice must be in
        // that prompt, and the slice must point to it.
        const WRITER = '.claude/agents/test-writer.md';
        for (const x of t) {
          if (md.includes(x)) continue;
          assert.ok(md.includes(WRITER), `${x}: tests.md must point to ${WRITER}`);
          assert.ok(text(WRITER).includes(x), `${x} in ${WRITER}`);
        }
        for (const w of ['jest-expo', 'RNTL', 'Jest']) assert.ok(md.includes(w), w);
        break;
      }
      case 'g': {
        const line = text('CLAUDE.md')
          .split('\n')
          .find((l) => l.includes(t[0]));
        assert.ok(line, 'line listing mobile/');
        assert.ok(line.includes(t[1]), t[1]);
        assert.match(line, /Expo/);
        assert.match(line, /Jest/);
        break;
      }
      case 'h': {
        const md = text(CONV);
        const priv = sectionOf(md, '## Sessão e privacidade');
        assert.ok(priv.includes('expo-secure-store'));
        assert.ok(priv.includes('AsyncStorage'));
        for (const id of ['installationId', 'deviceId', 'Android ID']) assert.ok(priv.includes(id), id);
        const layout = sectionOf(md, '## Layout');
        assert.ok(layout.includes('src/app/'));
        assert.match(layout, /nenhum teste|sem teste|nunca/i);
        break;
      }
      default:
        assert.fail(`unhandled row ${row.ex}`);
    }
  });
}
