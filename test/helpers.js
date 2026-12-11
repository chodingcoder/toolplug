// Shared helpers for the tests: a fake home folder with fake app settings, and a way to run the CLI in it.
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const ROOT = fileURLToPath(new URL('..', import.meta.url));
export const BIN = join(ROOT, 'bin', 'toolplug.js');
export const FIX = join(ROOT, 'test', 'fixtures');

/** A temporary folder, removed by the returned cleanup. */
export function tempDir(prefix = 'toolplug-test-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

/**
 * A fake home with the folders that make apps look installed.
 * @param {string} dir
 * @param {string[]} apps ids from APPS
 */
export function fakeHome(dir, apps = ['claude-desktop', 'claude-code', 'codex', 'cursor']) {
  const appData = join(dir, 'AppData', 'Roaming');
  const local = join(dir, 'AppData', 'Local');
  const xdg = join(dir, '.config');
  /** @type {import('../src/apps.js').Env} */
  const env = { home: dir, platform: process.platform, appData, localAppData: local, xdgConfig: xdg };
  const support = process.platform === 'win32' ? appData : process.platform === 'darwin' ? join(dir, 'Library', 'Application Support') : xdg;
  mkdirSync(local, { recursive: true });
  for (const a of apps) {
    if (a === 'claude-desktop') mkdirSync(join(support, 'Claude'), { recursive: true });
    if (a === 'claude-code') mkdirSync(join(dir, '.claude'), { recursive: true });
    if (a === 'codex') mkdirSync(join(dir, '.codex'), { recursive: true });
    if (a === 'cursor') mkdirSync(join(dir, '.cursor'), { recursive: true });
    if (a === 'vscode') mkdirSync(join(support, 'Code', 'User'), { recursive: true });
    if (a === 'windsurf') mkdirSync(join(dir, '.codeium', 'windsurf'), { recursive: true });
    if (a === 'gemini') mkdirSync(join(dir, '.gemini'), { recursive: true });
    if (a === 'lmstudio') mkdirSync(join(dir, '.lmstudio'), { recursive: true });
  }
  /** Environment variables that make the CLI use this home. */
  const vars = {
    HOME: dir,
    USERPROFILE: dir,
    APPDATA: appData,
    LOCALAPPDATA: local,
    XDG_CONFIG_HOME: xdg,
    CODEX_HOME: '',
    NO_COLOR: '1',
  };
  return { env, vars, support };
}

/**
 * @param {string} path
 * @param {string} text
 */
export function write(path, text) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

/**
 * Run the CLI and wait for it.
 * @param {string[]} args
 * @param {Record<string, string>} [vars]
 * @param {{ timeout?: number, cwd?: string }} [opts]
 */
export function runCli(args, vars = {}, opts = {}) {
  const env = { ...process.env, NO_COLOR: '1', ...vars };
  for (const [k, v] of Object.entries(vars)) if (v === '') delete env[k];
  const r = spawnSync(process.execPath, [BIN, ...args], { encoding: 'utf8', env, timeout: opts.timeout ?? 60_000, cwd: opts.cwd ?? ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr, out: r.stdout + r.stderr };
}

/** Start the CLI in the background. */
export function startCli(/** @type {string[]} */ args, /** @type {Record<string, string>} */ vars = {}) {
  const env = { ...process.env, NO_COLOR: '1', ...vars };
  for (const [k, v] of Object.entries(vars)) if (v === '') delete env[k];
  return spawn(process.execPath, [BIN, ...args], { env, cwd: ROOT, stdio: ['pipe', 'pipe', 'pipe'] });
}

/** Python 3.8+ for the tests, or null: TOOLPLUG_TEST_PYTHON, then python3 / python / py. */
export function testPython() {
  const tries = process.env.TOOLPLUG_TEST_PYTHON ? [[process.env.TOOLPLUG_TEST_PYTHON]] : [['python3'], ['python'], ['py', '-3']];
  for (const [cmd, ...pre] of tries) {
    const r = spawnSync(cmd, [...pre, '-c', 'import sys;print(sys.executable);print(sys.version_info[1])'], { encoding: 'utf8', timeout: 15_000 });
    const [exe, minor] = (r.stdout || '').trim().split(/\r?\n/);
    if (r.status === 0 && Number(minor) >= 8) return exe.trim();
  }
  return null;
}
