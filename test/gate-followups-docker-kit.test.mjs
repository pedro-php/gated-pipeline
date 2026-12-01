// Shared helpers of the gate-followups-testdb*.test.mjs files (fix
// gate-followups, Defeito 1). It holds no test of its own; it is named
// *.test.mjs so it sits under the test lock with the files that use it.
//
// The mechanic runs for real (`gate-mechanic.mjs`, as the gate runs it) in a
// throwaway repo whose `server/package.json` defines what `test:db` does: a
// script that logs the DATABASE_URL_TEST it received, can echo it on stdout
// and stderr, can hold until released, and exits FAKE_TESTDB_EXIT. Docker is
// the executable in GATE_DOCKER_CMD (contract of Defeito 1): a fake that logs
// every call (argv, POSTGRES_PASSWORD from its own environment, and — on `run`
// and `rm` — the output of `heavy-slot.mjs status`), keeps its containers in a
// JSON file and answers `run`, `port`, `exec … pg_isready`, `ps`, `inspect`
// and `rm`.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, readFileSync, realpathSync, writeFileSync, readdirSync, statSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { makeRepo, walkTo, write } from './test-kit.mjs';
import { scrubEnv, childEnv, tmp } from './heavy-kit.mjs';

scrubEnv();

export { tmp, write };

export const IMAGE = 'postgres:16.4-alpine';
const COMPOSE = [
  'services:',
  '  postgres:',
  `    image: ${IMAGE}`,
  '    environment:',
  '      POSTGRES_USER: compose-user',
  '      POSTGRES_PASSWORD: compose-secret',
  '    volumes:',
  '      - pgdata:/var/lib/postgresql/data',
  '    ports:',
  '      - "5432:5432"',
  '  redis:',
  '    image: redis:7.4.1-alpine',
  'volumes:',
  '  pgdata:',
  '',
].join('\n');

// Every npm script of the fixture's server: log the step, exit 0.
const MLOG = [
  "import { appendFileSync } from 'node:fs';",
  "if (process.env.MECH_LOG) appendFileSync(process.env.MECH_LOG, process.argv[2] + '\\n');",
  '',
].join('\n');
// test:db of the fixture.
const TESTDB = [
  "import { appendFileSync, existsSync, writeFileSync } from 'node:fs';",
  'const url = process.env.DATABASE_URL_TEST ?? null;',
  "appendFileSync(process.env.FAKE_TESTDB_LOG, JSON.stringify({ url }) + '\\n');",
  "if (process.env.FAKE_TESTDB_ECHO) { console.log('connecting to ' + url); console.error('password authentication failed: ' + url); }",
  'if (process.env.FAKE_TESTDB_HOLD) {',
  "  writeFileSync(process.env.FAKE_TESTDB_HOLD + '.started', String(process.pid));",
  '  const nap = new Int32Array(new SharedArrayBuffer(4));',
  '  const until = Date.now() + 60000;',
  '  while (!existsSync(process.env.FAKE_TESTDB_HOLD) && Date.now() < until) Atomics.wait(nap, 0, 0, 50);',
  '}',
  "process.exit(Number(process.env.FAKE_TESTDB_EXIT || 0));",
  '',
].join('\n');
const step = (s) => `node ../mlog.mjs ${s}`;
const SERVER_PKG = JSON.stringify(
  {
    name: 'server',
    version: '0.0.1',
    private: true,
    scripts: {
      'lint:ci': step('lint'),
      lint: step('lint'),
      build: step('build'),
      typecheck: step('typecheck'),
      test: step('test'),
      'test:db': 'node ../testdb.mjs',
    },
  },
  null,
  2,
);

// The fake docker. Node, run directly (no shell), as the contract asks.
const FAKE_DOCKER = (node) =>
  [
    `#!${node}`,
    "const { appendFileSync, readFileSync, writeFileSync, existsSync } = require('node:fs');",
    "const { spawnSync } = require('node:child_process');",
    "const { randomBytes } = require('node:crypto');",
    'const args = process.argv.slice(2);',
    'const file = process.env.FAKE_DOCKER_STATE;',
    "const st = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { containers: [] };",
    "const save = () => writeFileSync(file, JSON.stringify(st, null, 2));",
    'const startOf = (pid) => {',
    "  try { const t = readFileSync(`/proc/${pid}/stat`, 'utf8'); return t.slice(t.lastIndexOf(')') + 2).split(' ')[19]; } catch { return null; }",
    '};',
    "const entry = { args, password: process.env.POSTGRES_PASSWORD ?? null, t: Date.now() };",
    "if (args[0] === 'run' || args[0] === 'rm') {",
    "  const r = spawnSync(process.execPath, [process.env.FAKE_HEAVY_CLI, 'status'], { encoding: 'utf8', env: process.env });",
    "  entry.slot = String(r.stdout || '') + String(r.stderr || '');",
    '}',
    'const log = (extra = {}) => appendFileSync(process.env.FAKE_DOCKER_LOG, JSON.stringify({ ...entry, ...extra }) + "\\n");',
    'const labelsOf = (c) => c.labels || {};',
    'const render = (tpl, c) =>',
    '  tpl',
    '    .replace(/\\{\\{\\s*index \\.Config\\.Labels "([^"]+)"\\s*\\}\\}/g, (_, k) => labelsOf(c)[k] ?? "<no value>")',
    '    .replace(/\\{\\{\\s*\\.Label "([^"]+)"\\s*\\}\\}/g, (_, k) => labelsOf(c)[k] ?? "")',
    '    .replace(/\\{\\{\\s*json \\.Config\\.Labels\\s*\\}\\}/g, () => JSON.stringify(labelsOf(c)))',
    '    .replace(/\\{\\{\\s*\\.Labels\\s*\\}\\}/g, () => Object.entries(labelsOf(c)).map(([k, v]) => `${k}=${v}`).join(","))',
    '    .replace(/\\{\\{\\s*json \\.\\s*\\}\\}/g, () => JSON.stringify({ Id: c.id, Config: { Labels: labelsOf(c) } }))',
    '    .replace(/\\{\\{\\s*\\.(Id|ID)\\s*\\}\\}/g, () => c.id);',
    'const formatOf = () => {',
    "  const i = args.findIndex((a) => a === '--format' || a === '-f');",
    "  if (i !== -1) return args[i + 1];",
    "  const eq = args.find((a) => a.startsWith('--format='));",
    "  return eq ? eq.slice('--format='.length) : null;",
    '};',
    'const ids = () => {',
    '  const out = [];',
    '  for (let i = 1; i < args.length; i++) {',
    "    if (args[i] === '--format' || (args[i] === '-f' && args[0] !== 'rm') || args[i] === '--filter' || args[i] === '--type') { i++; continue; }",
    "    if (args[i].startsWith('-')) continue;",
    '    out.push(args[i]);',
    '  }',
    '  return out;',
    '};',
    'const find = (id) => st.containers.find((c) => c.id === id || (id.length >= 12 && c.id.startsWith(id)));',
    'switch (args[0]) {',
    "  case 'run': {",
    '    if (process.env.FAKE_DOCKER_RUN_EXIT) {',
    '      log({ failed: true });',
    "      process.stderr.write('docker: fake run failure\\n');",
    '      process.exit(Number(process.env.FAKE_DOCKER_RUN_EXIT));',
    '    }',
    '    const labels = {};',
    "    for (let i = 1; i < args.length; i++) if (args[i] === '--label') { const kv = args[++i]; const at = kv.indexOf('='); labels[kv.slice(0, at)] = kv.slice(at + 1); }",
    "    const owner = labels['gated.gate-testdb.owner'] || '';",
    "    const ownerPid = owner.split(':')[0];",
    "    const id = randomBytes(32).toString('hex');",
    '    st.containers.push({ id, labels, image: args[args.length - 1], byRun: true });',
    '    save();',
    '    log({ id, ownerStartNow: ownerPid ? startOf(ownerPid) : null });',
    "    process.stdout.write(id + '\\n');",
    '    process.exit(0);',
    '  }',
    "  case 'port': {",
    '    log();',
    "    if (!find(args[1] || '')) { process.stderr.write('Error: No such container\\n'); process.exit(1); }",
    "    process.stdout.write((process.env.FAKE_DOCKER_PORT_OUT ?? `127.0.0.1:${process.env.FAKE_DOCKER_PORT}`) + '\\n');",
    '    process.exit(0);',
    '  }',
    "  case 'exec': {",
    '    log();',
    "    if (args.includes('pg_isready')) process.exit(process.env.FAKE_DOCKER_READY === 'never' ? 2 : 0);",
    '    process.exit(0);',
    '  }',
    "  case 'ps': {",
    '    log();',
    "    const fi = args.indexOf('--filter');",
    "    const filter = fi === -1 ? null : /^label=([^=]+)=(.*)$/.exec(args[fi + 1] || '');",
    "    const keyOnly = fi === -1 ? null : /^label=([^=]+)$/.exec(args[fi + 1] || '');",
    '    const hit = st.containers.filter((c) => (filter ? labelsOf(c)[filter[1]] === filter[2] : keyOnly ? keyOnly[1] in labelsOf(c) : true));',
    '    const fmt = formatOf();',
    "    process.stdout.write(hit.map((c) => (fmt ? render(fmt, c) : c.id.slice(0, 12))).join('\\n') + (hit.length ? '\\n' : ''));",
    '    process.exit(0);',
    '  }',
    "  case 'inspect': {",
    '    log();',
    '    const fmt = formatOf();',
    '    const found = ids().map(find);',
    '    const real = found.filter(Boolean);',
    "    if (fmt) process.stdout.write(real.map((c) => render(fmt, c)).join('\\n') + (real.length ? '\\n' : ''));",
    '    else process.stdout.write(JSON.stringify(real.map((c) => ({ Id: c.id, Config: { Labels: labelsOf(c), Image: c.image } })), null, 2) + "\\n");',
    "    if (found.some((c) => !c)) { process.stderr.write('Error: No such object\\n'); process.exit(1); }",
    '    process.exit(0);',
    '  }',
    "  case 'rm': {",
    '    const gone = [];',
    '    for (const id of ids()) { const c = find(id); if (c) { st.containers = st.containers.filter((x) => x !== c); gone.push(c.id); } }',
    '    save();',
    '    log({ removed: gone });',
    "    process.stdout.write(ids().join('\\n') + '\\n');",
    '    process.exit(0);',
    '  }',
    '  default:',
    '    log({ unknown: true });',
    "    process.stderr.write('fake docker: unknown command ' + args[0] + '\\n');",
    '    process.exit(125);',
    '}',
    '',
  ].join('\n');

// 16 hex of the sha256 of the realpath of a worktree root (contract `<h>`).
export const worktreeHash = (dir) => createHash('sha256').update(realpathSync(dir)).digest('hex').slice(0, 16);

// A fixture: an item at `implementation` whose branch changes `change` (a
// function of root). `development` holds the server package, the compose file
// and a repository.
export function dbRepo(change = (root) => write(root, 'server/src/o/pedido.repository.ts', 'export const pedido = 2;\n'), files = {}) {
  const root = makeRepo({
    '.gitignore': '.claude/state/\nnode_modules/\nreports/\n.stryker-tmp/\n',
    'docker-compose.yaml': COMPOSE,
    'mlog.mjs': MLOG,
    'testdb.mjs': TESTDB,
    'server/package.json': SERVER_PKG,
    'server/src/o/pedido.repository.ts': 'export const pedido = 1;\n',
    'server/src/o/pedido.service.ts': 'export const servico = 1;\n',
    'frontend/package.json': JSON.stringify({ name: 'frontend', version: '0.0.1', private: true, scripts: { lint: step('fe-lint'), build: step('fe-build'), test: step('fe-test') } }),
    'frontend/src/a.tsx': 'export const a = 1;\n',
    ...files,
  });
  walkTo(root, 'implementation');
  change(root);
  return root;
}

// A TCP port that accepts connections (the DB "reachable" probe), and a port
// nothing listens on.
export function listen() {
  return new Promise((resolve) => {
    const server = createServer((s) => s.end());
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}
export async function closedPort() {
  const s = await listen();
  const port = s.address().port;
  await new Promise((r) => s.close(r));
  return port;
}

// The fake docker on disk and its log/state files. `containers` seeds the
// state (containers that exist before the run).
export function fakeDocker(containers = []) {
  const dir = tmp('gf-docker-');
  const cmd = join(dir, 'docker');
  writeFileSync(cmd, FAKE_DOCKER(process.execPath));
  chmodSync(cmd, 0o755);
  const state = join(dir, 'state.json');
  writeFileSync(state, JSON.stringify({ containers }, null, 2));
  return { dir, cmd, log: join(dir, 'docker.log'), state, port: 40000 + Math.floor(Math.random() * 20000) };
}
const jsonLines = (file) =>
  existsSync(file)
    ? readFileSync(file, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l))
    : [];
export const dockerCalls = (fake) => jsonLines(fake.log);
export const dockerContainers = (fake) => JSON.parse(readFileSync(fake.state, 'utf8')).containers;
export const testdbCalls = (logFile) => jsonLines(logFile);

// Runs the mechanic (text FACTS, or `--json`). `docker`: a fakeDocker() or
// 'absent' (GATE_DOCKER_CMD names no program). `onStart(child)` may act on the
// running mechanic (send a signal). Returns status, signal, output, the pid.
export function runMechanic(root, { docker, env = {}, json = false, onStart = null, timeout = 240000 }) {
  const queue = tmp('gf-queue-');
  const testdbLog = join(tmp('gf-testdb-'), 'testdb.log');
  const dockerEnv =
    docker === 'absent'
      ? { GATE_DOCKER_CMD: join(tmp('gf-nodocker-'), 'no-such-docker') }
      : { GATE_DOCKER_CMD: docker.cmd, FAKE_DOCKER_LOG: docker.log, FAKE_DOCKER_STATE: docker.state, FAKE_DOCKER_PORT: String(docker.port) };
  const full = childEnv({
    CLAUDE_CODE_SESSION_ID: 's-1',
    CLAUDE_CODE_CHILD_SESSION: '',
    HEAVY_SLOT_DIR: queue,
    FAKE_HEAVY_CLI: join(root, '.claude', 'hooks', 'heavy-slot.mjs'),
    FAKE_TESTDB_LOG: testdbLog,
    GATE_TESTDB_READY_MS: '20000',
    DATABASE_URL_TEST: undefined,
    ...dockerEnv,
    ...env,
  });
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [join(root, '.claude', 'hooks', 'gate-mechanic.mjs'), '--scope', 'specific', ...(json ? ['--json'] : [])], {
      cwd: root,
      env: full,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    const timer = setTimeout(() => child.kill('SIGKILL'), timeout);
    if (onStart) onStart(child);
    child.once('exit', (status, signal) => {
      clearTimeout(timer);
      let facts = null;
      if (json) {
        try {
          facts = JSON.parse(stdout);
        } catch {
          /* asserted by the caller */
        }
      }
      resolve({ status, signal, stdout, stderr, facts, pid: child.pid, queue, testdbLog });
    });
  });
}

// The `- DB tests:` line of text FACTS (without the "- DB tests: " prefix).
export function dbLine(stdout) {
  const lines = stdout.split('\n').filter((l) => l.startsWith('- DB tests:'));
  assert.equal(lines.length, 1, `one DB tests line in the FACTS:\n${stdout}`);
  return lines[0].slice('- DB tests: '.length);
}

// The containers the mechanic's `run` created (ids the fake printed).
export const createdIds = (fake) => dockerCalls(fake).filter((c) => c.args[0] === 'run' && c.id).map((c) => c.id);
// Every id an `rm -f -v` call named.
export const rmCalls = (fake) => dockerCalls(fake).filter((c) => c.args[0] === 'rm');
export function removedWithFV(fake, id) {
  return rmCalls(fake).some((c) => c.args.includes('-f') && c.args.includes('-v') && c.args.some((a) => a === id || (a.length >= 12 && id.startsWith(a))));
}

// Every regular file under `dir` (skipping .git and node_modules).
export function filesUnder(dir) {
  const out = [];
  const walk = (d) => {
    for (const name of readdirSync(d)) {
      if (name === '.git' || name === 'node_modules') continue;
      const p = join(d, name);
      let st;
      try {
        st = statSync(p);
      } catch {
        continue;
      }
      if (st.isDirectory()) walk(p);
      else if (st.isFile()) out.push(p);
    }
  };
  walk(dir);
  return out;
}

// Waits for `pred()` (polling); false after `ms`.
export async function until(pred, ms = 60000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (pred()) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return false;
}
