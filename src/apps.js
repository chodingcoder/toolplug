// @ts-check
// The AI apps toolplug can connect to: where each keeps its MCP servers, and how to read and edit that file.
// Every edit is a small change to one entry; the rest of the file is kept, and a backup is made first.
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parseToml } from './toml.js';
import { isDir, isFile, writeAtomic, backup } from './util.js';

/**
 * @typedef {object} Env
 * @property {string} home
 * @property {string} platform
 * @property {string} [appData]       Windows %APPDATA%
 * @property {string} [localAppData]  Windows %LOCALAPPDATA%
 * @property {string} [xdgConfig]     Linux $XDG_CONFIG_HOME
 * @property {string} [codexHome]     $CODEX_HOME
 *
 * @typedef {{ command?: string, args?: string[], env?: Record<string, string>, url?: string, type?: string, headers?: Record<string, string>, [k: string]: any }} Entry
 *
 * @typedef {object} App
 * @property {string} id
 * @property {string} label
 * @property {'mcpServers' | 'vscode' | 'codex'} format
 * @property {(env: Env) => string} file        the config file
 * @property {(env: Env) => boolean} installed
 * @property {string} [after]                   what to do after connecting
 */

/** @returns {Env} */
export function currentEnv() {
  const e = process.env;
  return {
    home: homedir(),
    platform: process.platform,
    appData: e.APPDATA,
    localAppData: e.LOCALAPPDATA,
    xdgConfig: e.XDG_CONFIG_HOME,
    codexHome: e.CODEX_HOME,
  };
}

/**
 * The per-user settings folder: %APPDATA% on Windows, ~/Library/Application Support on macOS, ~/.config on Linux.
 * @param {Env} env
 */
function appSupport(env) {
  if (env.platform === 'win32') return env.appData || join(env.home, 'AppData', 'Roaming');
  if (env.platform === 'darwin') return join(env.home, 'Library', 'Application Support');
  return env.xdgConfig || join(env.home, '.config');
}

/**
 * Claude Desktop from the Microsoft Store keeps its files in a package folder.
 * @param {Env} env
 */
function claudeStoreDir(env) {
  if (env.platform !== 'win32') return null;
  const packages = join(env.localAppData || join(env.home, 'AppData', 'Local'), 'Packages');
  try {
    const pkg = readdirSync(packages).find((n) => /^(AnthropicPBC\.)?Claude_/i.test(n));
    if (!pkg) return null;
    const dir = join(packages, pkg, 'LocalCache', 'Roaming', 'Claude');
    return isDir(dir) ? dir : null;
  } catch {
    return null;
  }
}

/** @type {App[]} */
export const APPS = [
  {
    id: 'claude-desktop',
    label: 'Claude Desktop',
    format: 'mcpServers',
    file: (env) => join(claudeStoreDir(env) || join(appSupport(env), 'Claude'), 'claude_desktop_config.json'),
    installed: (env) => isDir(join(appSupport(env), 'Claude')) || !!claudeStoreDir(env),
    after: 'quit and reopen Claude Desktop',
  },
  {
    id: 'claude-code',
    label: 'Claude Code',
    format: 'mcpServers',
    file: (env) => join(env.home, '.claude.json'),
    installed: (env) => isFile(join(env.home, '.claude.json')) || isDir(join(env.home, '.claude')),
    after: 'start a new session',
  },
  {
    id: 'codex',
    label: 'Codex',
    format: 'codex',
    file: (env) => join(env.codexHome || join(env.home, '.codex'), 'config.toml'),
    installed: (env) => isDir(env.codexHome || join(env.home, '.codex')),
    after: 'start a new session',
  },
  {
    id: 'cursor',
    label: 'Cursor',
    format: 'mcpServers',
    file: (env) => join(env.home, '.cursor', 'mcp.json'),
    installed: (env) => isDir(join(env.home, '.cursor')),
  },
  {
    id: 'vscode',
    label: 'VS Code',
    format: 'vscode',
    file: (env) => join(appSupport(env), 'Code', 'User', 'mcp.json'),
    installed: (env) => isDir(join(appSupport(env), 'Code', 'User')),
  },
  {
    id: 'windsurf',
    label: 'Windsurf',
    format: 'mcpServers',
    file: (env) => join(env.home, '.codeium', 'windsurf', 'mcp_config.json'),
    installed: (env) => isDir(join(env.home, '.codeium', 'windsurf')),
    after: 'press Refresh in the MCP panel',
  },
  {
    id: 'gemini',
    label: 'Gemini CLI',
    format: 'mcpServers',
    file: (env) => join(env.home, '.gemini', 'settings.json'),
    installed: (env) => isDir(join(env.home, '.gemini')),
    after: 'start a new session',
  },
  {
    id: 'lmstudio',
    label: 'LM Studio',
    format: 'mcpServers',
    file: (env) => join(env.home, '.lmstudio', 'mcp.json'),
    installed: (env) => isDir(join(env.home, '.lmstudio')),
  },
];

/**
 * @param {string} id
 */
export function appById(id) {
  const a = APPS.find((x) => x.id === id || x.label.toLowerCase() === id.toLowerCase());
  return a || null;
}

/**
 * The apps installed on this computer.
 * @param {Env} env
 */
export function installedApps(env) {
  return APPS.filter((a) => a.installed(env));
}

// ---------------------------------------------------------------- JSON files

/**
 * Remove // and /* *\/ comments and trailing commas (JSON with comments, as VS Code writes it).
 * @param {string} text
 */
function stripJsonc(text) {
  let out = '';
  let inStr = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inStr) {
      out += ch;
      if (ch === '\\') out += text[++i] ?? '';
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') {
      inStr = true;
      out += ch;
      continue;
    }
    if (ch === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      out += '\n';
      continue;
    }
    if (ch === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      const skipped = text.slice(i, end < 0 ? text.length : end + 2);
      out += skipped.replace(/[^\n]/g, ' ');
      i = end < 0 ? text.length : end + 1;
      continue;
    }
    out += ch;
  }
  return out.replace(/,(\s*[}\]])/g, '$1');
}

/**
 * Where a JSON.parse error is, as "line X, column Y".
 * @param {string} text
 * @param {any} err
 */
function jsonErrorAt(text, err) {
  const msg = String(err?.message || err);
  const lc = /line (\d+) column (\d+)/i.exec(msg);
  if (lc) return `line ${lc[1]}, column ${lc[2]}`;
  const pos = /position (\d+)/i.exec(msg);
  if (!pos) return msg;
  const before = text.slice(0, Number(pos[1]));
  const line = before.split('\n').length;
  const col = Number(pos[1]) - before.lastIndexOf('\n');
  return `line ${line}, column ${col}`;
}

/**
 * @typedef {{ ok: true, data: Record<string, any>, text: string, exists: boolean, comments: boolean } | { ok: false, error: string }} JsonRead
 */

/**
 * @param {string} path
 * @returns {JsonRead}
 */
export function readJsonFile(path) {
  if (!existsSync(path)) return { ok: true, data: {}, text: '', exists: false, comments: false };
  let text;
  try {
    text = readFileSync(path, 'utf8').replace(/^﻿/, '');
  } catch (err) {
    return { ok: false, error: `cannot read ${path}: ${/** @type {any} */ (err).message}` };
  }
  if (!text.trim()) return { ok: true, data: {}, text, exists: true, comments: false };
  try {
    const data = JSON.parse(text);
    if (!data || typeof data !== 'object' || Array.isArray(data)) return { ok: false, error: `${path} does not hold a JSON object` };
    return { ok: true, data, text, exists: true, comments: false };
  } catch (err) {
    try {
      const data = JSON.parse(stripJsonc(text));
      return { ok: true, data, text, exists: true, comments: true };
    } catch {
      return { ok: false, error: `${path} is not valid JSON (${jsonErrorAt(text, err)})` };
    }
  }
}

/**
 * Write JSON with the file's own indentation (2 spaces by default) and final newline.
 * @param {string} path
 * @param {Record<string, any>} data
 * @param {string} original
 */
function writeJsonFile(path, data, original) {
  const indentMatch = /\n([ \t]+)"/.exec(original);
  const indent = indentMatch ? indentMatch[1] : 2;
  const eol = original.includes('\r\n') ? '\r\n' : '\n';
  let text = JSON.stringify(data, null, indent);
  if (eol === '\r\n') text = text.replace(/\n/g, '\r\n');
  writeAtomic(path, text + eol);
}

// ---------------------------------------------------------------- Codex TOML

/** @param {string} name */
function tomlKey(name) {
  return /^[A-Za-z0-9_-]+$/.test(name) ? name : JSON.stringify(name);
}

/** @param {any} v */
function tomlValue(v) {
  if (Array.isArray(v)) return `[${v.map(tomlValue).join(', ')}]`;
  if (v && typeof v === 'object') return `{ ${Object.entries(v).map(([k, x]) => `${tomlKey(k)} = ${tomlValue(x)}`).join(', ')} }`;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  return JSON.stringify(String(v)); // a JSON string is a valid TOML basic string
}

/**
 * Remove the [mcp_servers.<name>] table and its sub-tables from a Codex config.
 * @param {string} text
 * @param {string} name
 * @returns {{ text: string, removed: boolean }}
 */
export function removeTomlServer(text, name) {
  const lines = text.split(/\r?\n/);
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const header = new RegExp(`^\\s*\\[\\s*mcp_servers\\s*\\.\\s*(?:${esc}|"${esc}"|'${esc}')\\s*(\\]|\\.)`);
  const anyHeader = /^\s*\[/;
  const out = [];
  let removing = false;
  let removed = false;
  for (const line of lines) {
    if (header.test(line)) {
      removing = true;
      removed = true;
      continue;
    }
    if (removing && anyHeader.test(line)) removing = false;
    if (!removing) out.push(line);
  }
  let result = out.join('\n');
  if (removed) result = result.replace(/\n{3,}/g, '\n\n');
  return { text: result, removed };
}

/**
 * Add (or replace) [mcp_servers.<name>] in a Codex config.
 * @param {string} text
 * @param {string} name
 * @param {Entry} entry
 */
export function addTomlServer(text, name, entry) {
  const base = removeTomlServer(text, name).text.replace(/\s+$/, '');
  const lines = [`[mcp_servers.${tomlKey(name)}]`];
  for (const [k, v] of Object.entries(entry)) {
    if (v === undefined) continue;
    lines.push(`${tomlKey(k)} = ${tomlValue(v)}`);
  }
  return (base ? base + '\n\n' : '') + lines.join('\n') + '\n';
}

// ---------------------------------------------------------------- read / add / remove

/**
 * The MCP servers an app has, by name.
 * @param {App} app
 * @param {Env} env
 * @returns {{ ok: true, servers: Record<string, Entry>, file: string, exists: boolean, comments?: boolean } | { ok: false, error: string, file: string }}
 */
export function readServers(app, env) {
  const file = app.file(env);
  if (app.format === 'codex') {
    if (!existsSync(file)) return { ok: true, servers: {}, file, exists: false };
    try {
      const data = parseToml(readFileSync(file, 'utf8'));
      return { ok: true, servers: { ...(data.mcp_servers || {}) }, file, exists: true };
    } catch (err) {
      return { ok: false, error: `${file} could not be read as TOML: ${/** @type {any} */ (err).message}`, file };
    }
  }
  const r = readJsonFile(file);
  if (!r.ok) return { ok: false, error: r.error, file };
  const key = app.format === 'vscode' ? 'servers' : 'mcpServers';
  const servers = r.data[key] && typeof r.data[key] === 'object' ? { ...r.data[key] } : {};
  return { ok: true, servers, file, exists: r.exists, comments: r.comments };
}

/**
 * The entry in the app's own shape.
 * @param {App} app
 * @param {Entry} entry  { command, args, env }
 */
export function entryFor(app, entry) {
  /** @type {Entry} */
  const out = {};
  if (app.format === 'vscode') out.type = 'stdio';
  out.command = entry.command;
  out.args = entry.args || [];
  if (entry.env && Object.keys(entry.env).length) out.env = entry.env;
  return out;
}

/**
 * Add a server to an app's config (replacing one with the same name).
 * @param {App} app
 * @param {Env} env
 * @param {string} name
 * @param {Entry} entry
 * @param {{ dryRun?: boolean }} [opts]
 * @returns {{ ok: true, file: string, backup: string | null, replaced: boolean, unchanged: boolean } | { ok: false, file: string, error: string }}
 */
export function addServer(app, env, name, entry, opts = {}) {
  const file = app.file(env);
  const shaped = entryFor(app, entry);
  if (app.format === 'codex') {
    const text = existsSync(file) ? readFileSync(file, 'utf8') : '';
    let replaced = false;
    try {
      replaced = !!(text && parseToml(text).mcp_servers?.[name]);
    } catch (err) {
      return { ok: false, file, error: `${file} could not be read as TOML: ${/** @type {any} */ (err).message}` };
    }
    const next = addTomlServer(text, name, shaped);
    if (replaced && removeTomlServer(text, name).removed === false) {
      return { ok: false, file, error: `"${name}" is already in ${file} in a form toolplug does not edit; change it by hand` };
    }
    if (next === text) return { ok: true, file, backup: null, replaced, unchanged: true };
    if (opts.dryRun) return { ok: true, file, backup: null, replaced, unchanged: false };
    const saved = backup(file, app.id, env.home);
    writeAtomic(file, text.includes('\r\n') ? next.replace(/\r?\n/g, '\r\n') : next);
    return { ok: true, file, backup: saved, replaced, unchanged: false };
  }
  const r = readJsonFile(file);
  if (!r.ok) return { ok: false, file, error: r.error };
  if (r.comments) {
    return { ok: false, file, error: `${file} has comments, which toolplug would lose. Add this by hand under "${app.format === 'vscode' ? 'servers' : 'mcpServers'}":\n"${name}": ${JSON.stringify(shaped)}` };
  }
  const key = app.format === 'vscode' ? 'servers' : 'mcpServers';
  const data = r.data;
  if (!data[key] || typeof data[key] !== 'object' || Array.isArray(data[key])) data[key] = {};
  const replaced = !!data[key][name];
  if (replaced && JSON.stringify(data[key][name]) === JSON.stringify(shaped)) return { ok: true, file, backup: null, replaced, unchanged: true };
  data[key][name] = shaped;
  if (opts.dryRun) return { ok: true, file, backup: null, replaced, unchanged: false };
  const saved = backup(file, app.id, env.home);
  writeJsonFile(file, data, r.text);
  return { ok: true, file, backup: saved, replaced, unchanged: false };
}

/**
 * Remove a server from an app's config.
 * @param {App} app
 * @param {Env} env
 * @param {string} name
 * @returns {{ ok: true, removed: boolean, file: string, backup: string | null } | { ok: false, file: string, error: string }}
 */
export function removeServer(app, env, name) {
  const file = app.file(env);
  if (!existsSync(file)) return { ok: true, removed: false, file, backup: null };
  if (app.format === 'codex') {
    const text = readFileSync(file, 'utf8');
    const r = removeTomlServer(text, name);
    if (!r.removed) return { ok: true, removed: false, file, backup: null };
    const saved = backup(file, app.id, env.home);
    writeAtomic(file, r.text.replace(/\s+$/, '') + (text.includes('\r\n') ? '\r\n' : '\n'));
    return { ok: true, removed: true, file, backup: saved };
  }
  const r = readJsonFile(file);
  if (!r.ok) return { ok: false, file, error: r.error };
  const key = app.format === 'vscode' ? 'servers' : 'mcpServers';
  if (!r.data[key] || !(name in r.data[key])) return { ok: true, removed: false, file, backup: null };
  if (r.comments) return { ok: false, file, error: `${file} has comments, which toolplug would lose. Remove "${name}" by hand` };
  delete r.data[key][name];
  const saved = backup(file, app.id, env.home);
  writeJsonFile(file, r.data, r.text);
  return { ok: true, removed: true, file, backup: saved };
}

/**
 * Was this entry written by toolplug? Returns the plugged-in path if so.
 * @param {Entry} entry
 * @returns {string | null}
 */
export function toolplugTarget(entry) {
  const args = Array.isArray(entry?.args) ? entry.args.map(String) : [];
  const i = args.indexOf('serve');
  if (i < 0) return null;
  const before = args.slice(0, i).join(' ') + ' ' + String(entry.command || '');
  if (!/toolplug/i.test(before)) return null;
  return args[i + 1] || null;
}
