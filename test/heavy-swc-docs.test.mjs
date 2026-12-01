// Fix heavy-step-queue, part D — what the @swc/jest switch leaves in text:
// the beyond-horizon spec mocks the rule module instead of spying on its
// namespace (D5), no config/comment/card still names ts-jest, the protocol and
// the socket card tell the socket typecheck, and CI runs it for server and
// socket (D10). Workflows are parsed as YAML and their `if` evaluated per
// matrix leg.
// Run: node --test .claude/hooks/heavy-swc-docs.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { protocolText } from './protocol-slices.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel) => readFileSync(join(REPO, rel), 'utf8');
// The gate's rule text moved word for word from gate.md into the protocol
// slices (token-diet AC-9): a read of gate.md as rule text reads them.
const GATE_MD = '.claude/skills/_pipeline/gate.md';
const ruleText = (rel) => (rel === GATE_MD ? protocolText(REPO) : read(rel));
const paragraphsOf = (md) => md.split(/\n\s*\n/);

const TS_JEST = /ts-jest|ts_jest|tsjest/i;

// --------------------------------------------------------------------- AC-61

const BEYOND_HORIZON_SPEC = 'server/src/calendar/scheduled-message-series.beyond-horizon.spec.ts';

const TITLES = [
  'AC-8: the incident — monthly with the 1st cancelled, edited to yearly → saved, next send 20/10/2027 materialized',
  'AC-8: "Após N envios" with budget left → the next send beyond the horizon is materialized',
  'AC-8: a rule with sends inside the horizon is unchanged — nothing beyond it is added (control)',
  'AC-8: a first send more than 12 months away is saved with that send (control: cycle 0)',
  'AC-8: yearly whose 1st day the caixa is closed → saved with the next send, 20/10/2027',
  'AC-9: materialize keeps the next send of a live series with no pending send inside the horizon',
  'AC-9: the job, run twice, hands the SAME single key both times — no duplicate',
  'AC-9: a series with sends inside the horizon is still bounded by it (control)',
  'AC-9: a finished "Após N envios" series is never expanded past the horizon',
  'AC-9: the yearly incident finds its next send without expanding decades ahead',
  'AC-10: a daily series whose caixa never opens expands to the cycle cap at most once',
  'AC-10: the search stops at the window that exactly reaches the last cycle — no wider one',
  'AC-9: an empty 2-year window keeps widening; the next window hands exactly ONE send',
  'AC-9: an end date after that send does not stop the search early',
  'AC-9: a daily series whose first day is closed hands only its next day, not every day of the window',
  'AC-10: an end date inside the first window ends the search there — no wider window',
  'AC-10: an end date exactly at a window end ends the search at that window',
  'AC-9: a rule with no send left makes the job invent none (control)',
  'AC-10: create, skipNonWorking on a caixa that never opens → 400 NO_SENDS, nothing written',
  'AC-10: create, yearly on a day the caixa closes EVERY year → 400 NO_SENDS',
  'AC-10: edit, the incident with an end date before the next yearly send → 400 NO_SENDS',
  'AC-10: edit, recurrenceUntil already past → 400 NO_SENDS',
  'AC-10: edit, every combined send already made → the "todos os envios combinados" message, unchanged',
];

test('AC-61: the beyond-horizon spec mocks ./scheduled-message-series.rule with a pass-through seriesSendTimes, same 23 titles and 56 expect(', () => {
  const spec = read(BEYOND_HORIZON_SPEC);
  assert.doesNotMatch(spec, /jest\.spyOn\(\s*rule\b/, 'no jest.spyOn(rule, …) left');

  const at = spec.indexOf("jest.mock('./scheduled-message-series.rule'");
  assert.ok(at !== -1, "jest.mock('./scheduled-message-series.rule', …) is present");
  const end = spec.indexOf('\n});', at);
  assert.ok(end !== -1, 'the jest.mock factory closes');
  const factory = spec.slice(at, end);

  const requireActual = /jest\.requireActual(?:<[^>]*>)?\(\s*['"]\.\/scheduled-message-series\.rule['"]\s*,?\s*\)/;
  assert.match(factory, requireActual, 'the factory requires the actual module itself');
  const bound = new RegExp(`(?:const|let|var)\\s+(\\w+)\\s*=\\s*${requireActual.source}`).exec(factory);
  const actual = bound ? bound[1] : null;
  if (actual) {
    assert.match(factory, new RegExp(`\\.\\.\\.\\s*${actual}\\b`), `the factory spreads ${actual}`);
  } else {
    assert.match(factory, new RegExp(`\\.\\.\\.\\s*${requireActual.source}`), 'the factory spreads jest.requireActual(…)');
  }
  const fnAt = factory.search(/seriesSendTimes\s*:\s*jest\.fn\(/);
  assert.ok(fnAt !== -1, 'seriesSendTimes is defined as jest.fn(…)');
  const fnBody = factory.slice(fnAt);
  const callsReal = actual
    ? new RegExp(`\\b${actual}\\.seriesSendTimes\\b`)
    : new RegExp(`${requireActual.source}\\s*\\.seriesSendTimes\\b`);
  assert.match(fnBody, callsReal, 'the jest.fn calls the real seriesSendTimes');

  const titles = [...spec.matchAll(/\bit\(\s*'((?:[^'\\]|\\.)*)'/g)].map((m) => m[1]);
  assert.deepEqual(titles, TITLES);
  assert.equal((spec.match(/expect\(/g) ?? []).length, 56);
});

// --------------------------------------------------------------------- AC-62

test('AC-62: no config, comment or workflow of the switch still names ts-jest', () => {
  const files = [
    'server/package.json',
    'server/test/jest-e2e.json',
    'server/test/db/jest.db.config.json',
    'server/stryker.config.mjs',
    'socket/package.json',
    'socket/jest.config.js',
    'socket/stryker.config.mjs',
    '.claude/hooks/gate-mechanic.mjs',
    '.claude/hooks/stryker-gate-options.mjs',
    '.claude/skills/_pipeline/gate.md',
    '.github/workflows/ci.yml',
    '.github/workflows/development.yml',
    '.github/workflows/landing.yml',
  ];
  const hits = [];
  for (const rel of files) {
    const text = ruleText(rel);
    text.split('\n').forEach((line, i) => {
      if (TS_JEST.test(line)) hits.push(`${rel}:${i + 1}: ${line.trim()}`);
    });
  }
  assert.deepEqual(hits, []);
});

// --------------------------------------------------------------------- AC-63

test('AC-63: the server/socket cards name @swc/jest and say the transform does not check types; no card names ts-jest', () => {
  const cards = [
    'docs/knowledge/conventions-server.md',
    'docs/knowledge/conventions-socket.md',
    'docs/knowledge/modules/socket.md',
    'docs/knowledge/modules/planos.md',
  ];
  for (const rel of cards) assert.doesNotMatch(read(rel), TS_JEST, rel);
  const noTypes =
    /n[ãa]o (checa|verifica|confere|faz checagem d[eo])[^.\n]*tipo|sem (checagem|verifica[çc][ãa]o) de tipos?|s[óo] transpila|apenas transpila/i;
  for (const rel of ['docs/knowledge/conventions-server.md', 'docs/knowledge/conventions-socket.md']) {
    const md = read(rel);
    assert.match(md, /@swc\/jest/, `${rel} names @swc/jest`);
    const p = paragraphsOf(md).find((x) => /@swc\/jest/.test(x) && noTypes.test(x));
    assert.ok(p, `${rel}: the paragraph naming @swc/jest says it does not check types`);
  }
});

// --------------------------------------------------------------------- AC-68

// The **none** item left gate.md with the scope (pipeline-exemplos-autonomia AC-33).
test('AC-68: gate.md runs npm --prefix socket run typecheck next to the server one — Commands by scope, Every scope also runs', () => {
  const gate = ruleText(GATE_MD);
  const paras = paragraphsOf(gate);
  const SOCKET_TC = 'npm --prefix socket run typecheck';
  const SERVER_TC = 'npm --prefix server run typecheck';

  // pipeline-essencial AC-7 cut the slices: "Commands, by scope" now states the
  // rule per package ("when `server` or `socket` changed it also runs that
  // package's `typecheck`"); the literal commands live in "Every scope also runs".
  const commands = paras.find((p) => p.includes('**Commands, by scope**'));
  assert.ok(commands, 'the "Commands, by scope" paragraph exists');
  assert.match(
    commands,
    /When\s+`server`\s+or\s+`socket`\s+changed\s+it\s+also\s+runs\s+that\s+package's\s+`typecheck`/,
    'Commands, by scope: server and socket typecheck when that package changed',
  );

  const every = paras.find((p) => p.includes('Every scope also runs'));
  assert.ok(every, 'the "Every scope also runs" sentence exists');
  const flat = every.replace(/\s+/g, ' ');
  assert.ok(flat.includes(SERVER_TC), 'Every scope also runs: server typecheck');
  assert.ok(flat.includes(SOCKET_TC), 'Every scope also runs: socket typecheck');
  assert.ok(flat.includes(`\`${SERVER_TC}\` when \`server\` changed`), 'Every scope also runs: server typecheck when server changed');
  assert.ok(flat.includes(`\`${SOCKET_TC}\` when \`socket\` changed`), 'Every scope also runs: socket typecheck when socket changed');
});

test('AC-68: conventions-socket.md tells to run npm --prefix socket run typecheck when a signature a spec uses changes', () => {
  const md = read('docs/knowledge/conventions-socket.md');
  const p = paragraphsOf(md).find((x) => x.includes('npm --prefix socket run typecheck'));
  assert.ok(p, 'conventions-socket.md names npm --prefix socket run typecheck');
  assert.match(p, /spec/i, 'the paragraph ties it to specs');
  assert.match(p, /assinatura|signature/i, 'the paragraph ties it to a changed signature');
});

// --------------------------------------------------------------------- AC-69

const yaml = createRequire(join(REPO, 'server', 'package.json'))('js-yaml');

// Evaluate a GitHub Actions `if` for one matrix leg. Supports what a step
// guard on matrix.pkg uses: ==, !=, &&, ||, !, parentheses, single-quoted
// strings, contains(), fromJSON() and startsWith().
function evalIf(expr, pkg) {
  if (expr === undefined || expr === null) return true;
  if (typeof expr === 'boolean') return expr;
  let e = String(expr).trim();
  const wrapped = /^\$\{\{([\s\S]*)\}\}$/.exec(e);
  if (wrapped) e = wrapped[1].trim();
  e = e
    .replace(/\bmatrix\.pkg\b/g, JSON.stringify(pkg))
    .replace(/!=/g, '!==')
    .replace(/([^!=])==(?!=)/g, '$1===')
    .replace(/\bfromJSON\(/g, '__fromJSON(')
    .replace(/\bcontains\(/g, '__contains(')
    .replace(/\bstartsWith\(/g, '__startsWith(');
  assert.doesNotMatch(e, /\b(github|env|steps|needs|inputs|vars|secrets|runner|job)\./, `unsupported if: ${expr}`);
  const fn = new Function(
    '__fromJSON',
    '__contains',
    '__startsWith',
    `return (${e});`,
  );
  return Boolean(
    fn(
      (s) => JSON.parse(s),
      (hay, needle) => (Array.isArray(hay) ? hay.includes(needle) : String(hay).includes(String(needle))),
      (s, p) => String(s).startsWith(String(p)),
    ),
  );
}

const render = (run, pkg) => String(run ?? '').replace(/\$\{\{\s*matrix\.pkg\s*\}\}/g, pkg).trim();

// arquitetura-a1-a2 (AC-36): packages/contracts joins the lint-unit matrix; it
// is Jest/@swc/jest like server and socket (AC-19), so it is typechecked too.
const TYPECHECKED_BASE = ['server', 'socket', 'packages/contracts'];
// mobile-expo-fundacao (AC-16.b/c): only ci.yml gains the mobile leg, with its
// own typecheck step; development.yml's matrix stays without mobile.
const TYPECHECKED_BY_WORKFLOW = {
  '.github/workflows/ci.yml': [...TYPECHECKED_BASE, 'mobile'],
  '.github/workflows/development.yml': TYPECHECKED_BASE,
};

test('AC-69: the typecheck step of the per-package job runs for server, socket and packages/contracts (and mobile in ci.yml; not frontend), with that package\'s command, before its tests', () => {
  for (const [rel, TYPECHECKED] of Object.entries(TYPECHECKED_BY_WORKFLOW)) {
    const wf = yaml.load(read(rel));
    const jobs = Object.entries(wf.jobs ?? {}).filter(([, j]) => Array.isArray(j?.strategy?.matrix?.pkg));
    assert.ok(jobs.length >= 1, `${rel}: a job with a matrix.pkg`);
    for (const [name, job] of jobs) {
      const legs = job.strategy.matrix.pkg;
      for (const pkg of TYPECHECKED) assert.ok(legs.includes(pkg), `${rel} ${name}: ${pkg} in the matrix`);
      assert.ok(legs.includes('frontend'), `${rel} ${name}: frontend in the matrix`);
      const steps = job.steps ?? [];
      const typecheckIdx = steps.map((s, i) => (s?.name === 'typecheck' ? i : -1)).filter((i) => i !== -1);
      assert.ok(typecheckIdx.length >= 1, `${rel} ${name}: a step named typecheck`);
      for (const pkg of legs) {
        const active = typecheckIdx.filter((i) => evalIf(steps[i].if, pkg));
        if (TYPECHECKED.includes(pkg)) {
          assert.equal(active.length, 1, `${rel} ${name}: exactly one typecheck step runs for ${pkg}`);
          const i = active[0];
          assert.equal(render(steps[i].run, pkg), `npm --prefix ${pkg} run typecheck`, `${rel} ${name}: ${pkg} typecheck command`);
          const testIdx = steps.findIndex(
            (s, j) => j !== i && evalIf(s?.if, pkg) && new RegExp(`npm --prefix ${pkg} (run )?test(\\s|$)`).test(render(s?.run, pkg)),
          );
          assert.ok(testIdx !== -1, `${rel} ${name}: a test step for ${pkg}`);
          assert.ok(i < testIdx, `${rel} ${name}: typecheck comes before the tests for ${pkg}`);
        } else {
          assert.equal(active.length, 0, `${rel} ${name}: no typecheck step for ${pkg}`);
        }
      }
    }
  }
});
