// @ts-check
import { readFileSync, existsSync, statSync, mkdirSync, writeFileSync, renameSync, copyFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { delimiter, join, dirname, basename } from 'node:path';
import { homedir } from 'node:os';
import { format } from 'node:util';

export const VERSION = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;

/** @param {string} p */
export function isFile(p) {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
}

/** @param {string} p */
export function isDir(p) {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Find a program on PATH, like `which`. On Windows also tries PATHEXT (.exe, .cmd, …).
 * @param {string} name
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {string | null}
 */
export function which(name, env = process.env) {
  if (/[\\/]/.test(name)) return isFile(name) ? name : null;
  const dirs = (env.PATH || env.Path || '').split(delimiter).filter(Boolean);
  const exts = process.platform === 'win32' ? ['', ...(env.PATHEXT || '.EXE;.CMD;.BAT;.COM').toLowerCase().split(';')] : [''];
  for (const dir of dirs) {
    for (const ext of exts) {
      const p = join(dir, name + ext);
      if (isFile(p) && (process.platform !== 'win32' || ext || /\.(exe|cmd|bat|com)$/i.test(name))) return p;
    }
  }
  return null;
}

/**
 * Quote one argument for cmd.exe.
 * @param {string} arg
 */
export function cmdQuote(arg) {
  if (arg === '') return '""';
  if (!/[\s"&|<>^%(),;!]/.test(arg)) return arg;
  return '"' + arg.replace(/"/g, '""') + '"';
}

/**
 * How to start `command args` on this computer without a shell: .cmd/.bat files go through cmd.exe.
 * @param {string} command
 * @param {string[]} args
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {{ file: string, args: string[], verbatim: boolean, viaCmd: boolean, found: boolean }}
 */
export function resolveSpawn(command, args, env = process.env) {
  if (process.platform !== 'win32') {
    const found = /[\\/]/.test(command) ? isFile(command) : !!which(command, env);
    return { file: command, args, verbatim: false, viaCmd: false, found };
  }
  const resolved = which(command, env);
  if (resolved && /\.(cmd|bat)$/i.test(resolved)) {
    const line = [resolved, ...args].map(cmdQuote).join(' ');
    return { file: env.ComSpec || 'cmd.exe', args: ['/d', '/s', '/c', `"${line}"`], verbatim: true, viaCmd: true, found: true };
  }
  return { file: resolved || command, args, verbatim: false, viaCmd: false, found: !!resolved };
}

/**
 * Stop a process and its children (Windows needs taskkill for that).
 * @param {import('node:child_process').ChildProcess} child
 */
export function killTree(child) {
  if (!child || child.exitCode !== null || child.killed) return;
  if (process.platform === 'win32' && child.pid) {
    spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
  } else {
    try {
      child.kill('SIGTERM');
    } catch {}
  }
}

/** Where toolplug keeps its own small files (backups, share secrets). */
export function stateDir(home = homedir()) {
  return join(home, '.toolplug');
}

/**
 * Write a file atomically (temp file + rename), creating the folder.
 * @param {string} path
 * @param {string} text
 */
export function writeAtomic(path, text) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.toolplug-tmp-${process.pid}`;
  writeFileSync(tmp, text);
  renameSync(tmp, path);
}

/**
 * Copy a file into ~/.toolplug/backups before toolplug changes it. Returns the backup path.
 * @param {string} path
 * @param {string} label
 * @param {string} home
 */
export function backup(path, label, home) {
  if (!existsSync(path)) return null;
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..*/, '').replace('T', '-');
  const dir = join(stateDir(home), 'backups');
  mkdirSync(dir, { recursive: true });
  const dest = join(dir, `${label}-${stamp}-${basename(path)}`);
  copyFileSync(path, dest);
  return dest;
}

/**
 * Make a name that every app accepts as a server key: letters, digits, - and _.
 * @param {string} raw
 */
export function safeName(raw) {
  const s = raw
    .normalize('NFKD')
    .replace(/[^\w-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/-{2,}/g, '-')
    .slice(0, 48);
  return s;
}

/**
 * Turn a return value into text for the AI.
 * @param {any} value
 */
export function toText(value) {
  if (value === undefined) return 'Done.';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint' || value === null) return String(value);
  if (value instanceof Error) return `${value.name}: ${value.message}`;
  if (value instanceof Uint8Array) return `<${value.length} bytes>`;
  if (value instanceof Date) return value.toISOString();
  try {
    return JSON.stringify(value, (_k, v) => (typeof v === 'bigint' ? String(v) : v instanceof Map ? Object.fromEntries(v) : v instanceof Set ? [...v] : v), 2);
  } catch {
    return format('%o', value);
  }
}

/**
 * Read KEY=VALUE lines from a .env file (quotes stripped, # comments ignored).
 * @param {string} path
 * @returns {Record<string, string>}
 */
export function readDotenv(path) {
  /** @type {Record<string, string>} */
  const out = {};
  if (!isFile(path)) return out;
  for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][\w.]*)\s*=\s*(.*)\s*$/.exec(line);
    if (!m) continue;
    let v = m[2];
    if (/^(['"]).*\1$/.test(v)) v = v.slice(1, -1);
    else v = v.replace(/\s+#.*$/, '');
    out[m[1]] = v;
  }
  return out;
}

/** @param {number} ms */
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
