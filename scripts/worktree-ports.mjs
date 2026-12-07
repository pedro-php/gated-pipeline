// Derives a stable, exclusive block of host ports for a worktree and writes it into its .env.
// Pure Node, synchronous. Warnings never carry a value read from a .env.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { loadConfig } from './config.mjs';

// The default port keys; a project lists its own in gated.config.json `worktreePorts`.
export const WORKTREE_PORT_KEYS = [
  'APP_PORT',
  'FRONTEND_PORT',
  'SOCKET_PORT',
  'POSTGRES_PORT',
  'REDIS_PORT',
  'RABBITMQ_PORT',
  'RABBITMQ_MGMT_PORT',
  'GATEWAY_PORT',
  'LANDING_PORT',
];

const LO = 20000;
const HI = 32767;
const STEP = 16;
const SLOTS = 798;

function listenPorts() {
  const ports = new Set();
  for (const file of ['/proc/net/tcp', '/proc/net/tcp6']) {
    let text;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    for (const line of text.split('\n').slice(1)) {
      const f = line.trim().split(/\s+/);
      if (f.length < 4 || f[3] !== '0A') continue;
      const port = parseInt(f[1].split(':')[1], 16);
      if (Number.isInteger(port)) ports.add(port);
    }
  }
  return ports;
}

function defaultIsBound() {
  let cache;
  return (port) => {
    cache ??= listenPorts();
    return cache.has(port);
  };
}

function parseValidPort(value) {
  if (typeof value !== 'string' || !/^\d+$/.test(value.trim())) return undefined;
  const n = Number(value.trim());
  return n >= LO && n <= HI ? n : undefined;
}

export function deriveWorktreePorts({ name, current = {}, claimed = new Set(), isBound, keys = WORKTREE_PORT_KEYS } = {}) {
  const bound = isBound ?? defaultIsBound();
  const base = LO + STEP * (createHash('sha256').update(String(name)).digest().readUInt32BE(0) % SLOTS);
  const used = new Set();
  const free = (p) => !claimed.has(p) && !used.has(p) && !bound(p);
  const out = {};
  keys.forEach((key, i) => {
    let port = parseValidPort(current[key]);
    if (port === undefined || claimed.has(port) || used.has(port)) {
      port = undefined;
      if (free(base + i)) port = base + i;
      else {
        const span = HI - LO + 1;
        for (let j = 0; j < span; j++) {
          const p = LO + ((base + 9 - LO + j) % span);
          if (free(p)) {
            port = p;
            break;
          }
        }
      }
      if (port === undefined) throw new Error('no free port');
    }
    used.add(port);
    out[key] = port;
  });
  return out;
}

function defaultListWorktrees(root) {
  const out = execFileSync('git', ['worktree', 'list', '--porcelain'], { cwd: root, encoding: 'utf8', timeout: 10000, stdio: ['ignore', 'pipe', 'ignore'] });
  return out
    .split('\n')
    .filter((l) => l.startsWith('worktree '))
    .map((l) => l.slice('worktree '.length));
}

// Reads the port keys of a .env text: first occurrence of each key, as a trimmed string.
function readPortKeys(text, keys) {
  const found = {};
  for (const raw of text.split('\n')) {
    const line = raw.replace(/\r$/, '');
    const eq = line.indexOf('=');
    if (eq < 0) continue;
    const key = line.slice(0, eq);
    if (keys.includes(key) && !(key in found)) found[key] = line.slice(eq + 1).trim();
  }
  return found;
}

function lstatOrNull(file) {
  try {
    return fs.lstatSync(file);
  } catch {
    return null;
  }
}

function neighborPorts(dir, keys) {
  const file = path.join(dir, '.env');
  const st = lstatOrNull(file);
  if (!st || !st.isFile()) return [];
  try {
    const values = readPortKeys(fs.readFileSync(file, 'utf8'), keys);
    return Object.values(values)
      .map(parseValidPort)
      .filter((p) => p !== undefined);
  } catch {
    return [];
  }
}

function applyPorts(text, ports, keys) {
  const endsNl = text.endsWith('\n');
  const lines = text === '' ? [] : (endsNl ? text.slice(0, -1) : text).split('\n');
  const crlf = text.includes('\r\n');
  const seen = new Set();
  const next = lines.map((raw) => {
    const cr = raw.endsWith('\r') ? '\r' : '';
    const line = cr ? raw.slice(0, -1) : raw;
    for (const key of keys) {
      if (line.startsWith(`${key}=`)) {
        seen.add(key);
        return `${key}=${ports[key]}${cr}`;
      }
    }
    return raw;
  });
  const missing = keys.filter((key) => !seen.has(key));
  // The separator after the last original line must keep the file's EOL (CRLF).
  if (crlf && missing.length > 0 && next.length > 0 && !next[next.length - 1].endsWith('\r')) next[next.length - 1] += '\r';
  for (const key of missing) next.push(`${key}=${ports[key]}${crlf ? '\r' : ''}`);
  const finalNl = endsNl || (text === '' && next.length > 0);
  // Without a final newline the file keeps none, so its last line must not end in a lone CR.
  if (!finalNl && crlf && missing.length > 0) next[next.length - 1] = next[next.length - 1].replace(/\r$/, '');
  return next.join('\n') + (finalNl ? '\n' : '');
}

export function writeWorktreePorts(root, { main, isBound, listWorktrees } = {}) {
  const rootAbs = path.resolve(root);
  let keys = WORKTREE_PORT_KEYS;
  try {
    keys = loadConfig(rootAbs).worktreePorts ?? WORKTREE_PORT_KEYS;
  } catch {
    return { written: false, warning: 'gated.config.json is invalid; ports not written' };
  }
  if (main !== undefined && rootAbs === path.resolve(main)) return { written: false };
  const envFile = path.join(rootAbs, '.env');
  const st = lstatOrNull(envFile);
  if (st && !st.isFile()) return { written: false, warning: `.env is not a regular file (symlink or directory); ports not written` };

  // The file is bytes, not necessarily UTF-8: it is edited as latin1 (one char per byte, the port
  // lines are ASCII), so every byte outside the rewritten port lines is written back unchanged.
  let bytes;
  if (st) {
    try {
      bytes = fs.readFileSync(envFile);
    } catch {
      return { written: false, warning: '.env could not be read; ports not written' };
    }
  } else {
    const example = path.join(rootAbs, '.env.example');
    const exSt = lstatOrNull(example);
    if (!exSt || !exSt.isFile()) return { written: false, warning: '.env and .env.example are missing; ports not written' };
    try {
      bytes = fs.readFileSync(example);
    } catch {
      return { written: false, warning: '.env.example could not be read; ports not written' };
    }
  }
  const text = bytes.toString('latin1');

  let warning;
  const claimed = new Set();
  try {
    const mainAbs = main === undefined ? undefined : path.resolve(main);
    for (const dir of (listWorktrees ?? (() => defaultListWorktrees(rootAbs)))()) {
      const abs = path.resolve(dir);
      if (abs === rootAbs || abs === mainAbs) continue;
      for (const p of neighborPorts(abs, keys)) claimed.add(p);
    }
  } catch {
    claimed.clear();
    warning = 'git worktree list failed; ports derived without neighbours';
  }

  let ports;
  try {
    ports = deriveWorktreePorts({ name: path.basename(rootAbs), current: readPortKeys(bytes.toString('utf8'), keys), claimed, isBound, keys });
  } catch {
    return { written: false, warning: '.env ports not written: no free port' };
  }

  const next = applyPorts(text, ports, keys);
  if (st && next === text) return warning ? { written: false, warning } : { written: false };
  try {
    if (st) fs.writeFileSync(envFile, Buffer.from(next, 'latin1'));
    else {
      fs.writeFileSync(envFile, Buffer.from(next, 'latin1'), { mode: 0o600 });
      fs.chmodSync(envFile, 0o600);
    }
  } catch {
    return { written: false, warning: '.env could not be written' };
  }
  return warning ? { written: true, warning } : { written: true };
}
