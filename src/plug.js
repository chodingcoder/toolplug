// @ts-check
// Plug a file or folder into every AI app on this computer: the command each app runs, and the edits.
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync, cpSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import { APPS, installedApps, readServers, addServer, removeServer, toolplugTarget, appById, entryFor } from './apps.js';
import { probeStdio } from './mcp.js';
import { VERSION, stateDir, isFile } from './util.js';

/**
 * @typedef {import('./apps.js').Entry} Entry
 * @typedef {import('./apps.js').App} App
 * @typedef {import('./apps.js').Env} Env
 * @typedef {import('./sources.js').Source} Source
 */

const SCRIPT = fileURLToPath(new URL('../bin/toolplug.js', import.meta.url));
const PKG_ROOT = fileURLToPath(new URL('..', import.meta.url));

/**
 * The toolplug.js the apps should run. Run through npx, toolplug lives in npm's cache, which can be
 * cleaned at any time; so a copy is kept in ~/.toolplug/runtime/<version> (toolplug has no
 * dependencies, so the copy is a few small files). Apps then start it without npm or the network.
 * @param {string} [home]
 */
export function stableScript(home) {
  if (!/[\\/]_npx[\\/]/.test(SCRIPT)) return SCRIPT;
  const root = join(stateDir(home), 'runtime', VERSION);
  const target = join(root, 'bin', 'toolplug.js');
  if (isFile(target) && isFile(join(root, 'src', 'cli.js')) && isFile(join(root, 'package.json'))) return target;
  const tmp = `${root}.tmp-${process.pid}`;
  rmSync(tmp, { recursive: true, force: true });
  mkdirSync(tmp, { recursive: true });
  for (const part of ['bin', 'src', 'package.json', 'LICENSE']) {
    if (existsSync(join(PKG_ROOT, part))) cpSync(join(PKG_ROOT, part), join(tmp, part), { recursive: true });
  }
  rmSync(root, { recursive: true, force: true });
  renameSync(tmp, root);
  return target;
}

/**
 * The command an app runs to start this source: `node <toolplug.js> serve <path>`, with full paths,
 * so it works even when the app does not see your terminal's PATH.
 * @param {Source} source
 * @param {{ write?: boolean, hidden?: boolean, env?: Record<string, string>, home?: string }} opts
 * @returns {Entry}
 */
export function serveEntry(source, opts = {}) {
  const args = ['serve', source.path];
  if (source.kind === 'folder' && opts.write) args.push('--write');
  if (source.kind === 'folder' && opts.hidden) args.push('--hidden');
  if (source.kind === 'python' && source.python) args.push('--python', source.python);
  return {
    command: process.execPath,
    args: [stableScript(opts.home), ...args],
    ...(opts.env && Object.keys(opts.env).length ? { env: opts.env } : {}),
  };
}

/**
 * Which apps to use: the installed ones, narrowed by --only / --skip.
 * @param {Env} env
 * @param {{ only?: string[], skip?: string[] }} opts
 * @returns {{ apps: App[], unknown: string[] }}
 */
export function pickApps(env, opts = {}) {
  /** @type {string[]} */
  const unknown = [];
  const ids = (/** @type {string[] | undefined} */ list) =>
    (list || []).map((x) => {
      const a = appById(x.trim());
      if (!a) unknown.push(x);
      return a?.id;
    });
  const only = ids(opts.only).filter(Boolean);
  const skip = new Set(ids(opts.skip));
  let apps = only.length ? APPS.filter((a) => only.includes(a.id)) : installedApps(env);
  apps = apps.filter((a) => !skip.has(a.id));
  return { apps, unknown };
}

/**
 * @typedef {object} PlanItem
 * @property {App} app
 * @property {'add' | 'replace' | 'same' | 'taken' | 'error' | 'manual'} action
 * @property {string} file
 * @property {string} [message]
 */

/**
 * What connecting would do in each app, without changing anything.
 * @param {App[]} apps
 * @param {Env} env
 * @param {string} name
 * @param {Entry} entry
 * @param {string} targetPath
 * @returns {PlanItem[]}
 */
export function planConnect(apps, env, name, entry, targetPath) {
  return apps.map((app) => {
    const r = readServers(app, env);
    if (!r.ok) return { app, action: 'error', file: r.file, message: r.error };
    if (r.comments) {
      const key = app.format === 'vscode' ? 'servers' : 'mcpServers';
      const snippet = `${JSON.stringify(name)}: ${JSON.stringify(entryFor(app, entry), null, 2)}`;
      return { app, action: 'manual', file: r.file, message: `this file has comments, which toolplug would lose, so it was not changed. Add this inside "${key}" yourself:\n${snippet}` };
    }
    const existing = r.servers[name];
    if (!existing) return { app, action: 'add', file: r.file };
    const target = toolplugTarget(existing);
    if (!target) return { app, action: 'taken', file: r.file, message: `"${name}" is already used by another server` };
    if (resolve(target) !== resolve(targetPath)) return { app, action: 'taken', file: r.file, message: `"${name}" already plugs in ${target}` };
    const sameArgs = JSON.stringify([existing.command, existing.args, existing.env || {}]) === JSON.stringify([entry.command, entry.args, entry.env || {}]);
    return { app, action: sameArgs ? 'same' : 'replace', file: r.file };
  });
}

/**
 * Apply a plan.
 * @param {PlanItem[]} plan
 * @param {Env} env
 * @param {string} name
 * @param {Entry} entry
 */
export function applyConnect(plan, env, name, entry) {
  return plan.map((item) => {
    if (item.action !== 'add' && item.action !== 'replace') return { ...item, done: item.action === 'same' };
    const r = addServer(item.app, env, name, entry);
    if (!r.ok) return { ...item, message: r.error, done: false };
    return { ...item, done: true, backup: r.backup };
  });
}

/**
 * Check that the entry starts and lists the same tools as the loaded source.
 * @param {Entry} entry
 * @param {Source} source
 */
export async function verifyEntry(entry, source) {
  const probe = await probeStdio({ command: /** @type {string} */ (entry.command), args: entry.args, env: entry.env, timeoutMs: 60_000 });
  if (!probe.ok) return probe;
  const want = source.tools.map((t) => t.name).sort().join(',');
  const got = (probe.tools || []).slice().sort().join(',');
  if (want !== got) return { ...probe, ok: false, message: `it started, but listed ${probe.tools?.length ?? 0} tools instead of ${source.tools.length}` };
  return probe;
}

/**
 * Every server toolplug added, per app.
 * @param {Env} env
 */
export function listPlugged(env) {
  /** @type {Array<{ app: App, name: string, target: string, entry: Entry }>} */
  const out = [];
  /** @type {Array<{ app: App, error: string }>} */
  const errors = [];
  for (const app of APPS) {
    if (!app.installed(env) && !existsSync(app.file(env))) continue;
    const r = readServers(app, env);
    if (!r.ok) {
      errors.push({ app, error: r.error });
      continue;
    }
    for (const [name, entry] of Object.entries(r.servers)) {
      const target = toolplugTarget(entry);
      if (target) out.push({ app, name, target, entry });
    }
  }
  return { plugged: out, errors };
}

/**
 * Remove a toolplug server from every app. Servers toolplug did not add are left alone unless force.
 * @param {Env} env
 * @param {string} name
 * @param {{ force?: boolean, only?: string[] }} [opts]
 */
export function unplug(env, name, opts = {}) {
  /** @type {Array<{ app: App, status: 'removed' | 'absent' | 'not-ours' | 'error', file: string, message?: string, backup?: string | null }>} */
  const results = [];
  const { apps } = pickApps(env, { only: opts.only });
  const all = opts.only?.length ? apps : APPS.filter((a) => a.installed(env) || existsSync(a.file(env)));
  for (const app of all) {
    const r = readServers(app, env);
    if (!r.ok) {
      results.push({ app, status: 'error', file: r.file, message: r.error });
      continue;
    }
    const entry = r.servers[name];
    if (!entry) {
      results.push({ app, status: 'absent', file: r.file });
      continue;
    }
    if (!toolplugTarget(entry) && !opts.force) {
      results.push({ app, status: 'not-ours', file: r.file, message: `"${name}" was not added by toolplug; left as is (use --force to remove it anyway)` });
      continue;
    }
    const d = removeServer(app, env, name);
    if (!d.ok) results.push({ app, status: 'error', file: d.file, message: d.error });
    else results.push({ app, status: d.removed ? 'removed' : 'absent', file: d.file, backup: d.backup });
  }
  return results;
}
