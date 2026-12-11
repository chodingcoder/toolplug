// @ts-check
// `toolplug check`: start every MCP server in every app's config the way the app would,
// and say in plain words which ones do not work and why.
import { existsSync } from 'node:fs';
import { APPS, readServers, toolplugTarget } from './apps.js';
import { probeStdio, probeHttp } from './mcp.js';

/**
 * @typedef {import('./apps.js').App} App
 * @typedef {import('./apps.js').Env} Env
 * @typedef {import('./apps.js').Entry} Entry
 * @typedef {import('./mcp.js').Probe} Probe
 *
 * @typedef {object} ServerResult
 * @property {string} name
 * @property {'ok' | 'fail' | 'off' | 'skipped'} status
 * @property {Probe} [probe]
 * @property {string} [message]
 * @property {boolean} mine          added by toolplug
 *
 * @typedef {object} AppResult
 * @property {App} app
 * @property {string} file
 * @property {string} [error]        the config file itself is broken
 * @property {ServerResult[]} servers
 */

/**
 * Is this server switched off in the app's config?
 * @param {Entry} e
 */
function isOff(e) {
  return e?.disabled === true || e?.enabled === false;
}

/**
 * @param {Entry} e
 */
function keyOf(e) {
  return JSON.stringify([e.command, e.args, e.env, e.url, e.headers, e.cwd]);
}

/**
 * Check the servers of every app on this computer.
 * @param {Env} env
 * @param {{ name?: string, only?: string[], timeoutMs?: number, concurrency?: number, onProgress?: (label: string) => void }} [opts]
 * @returns {Promise<AppResult[]>}
 */
export async function checkAll(env, opts = {}) {
  /** @type {AppResult[]} */
  const results = [];
  /** @type {Map<string, Promise<Probe>>} */
  const probes = new Map();
  /** @type {Array<() => Promise<void>>} */
  const jobs = [];
  for (const app of APPS) {
    if (opts.only?.length && !opts.only.includes(app.id)) continue;
    if (!app.installed(env) && !existsSync(app.file(env))) continue;
    const r = readServers(app, env);
    if (!r.ok) {
      results.push({ app, file: r.file, error: r.error, servers: [] });
      continue;
    }
    /** @type {AppResult} */
    const res = { app, file: r.file, servers: [] };
    results.push(res);
    for (const [name, entry] of Object.entries(r.servers)) {
      if (opts.name && name !== opts.name) continue;
      const mine = !!toolplugTarget(entry);
      if (isOff(entry)) {
        res.servers.push({ name, status: 'off', mine, message: 'switched off in the settings' });
        continue;
      }
      /** @type {ServerResult} */
      const item = { name, status: 'skipped', mine };
      res.servers.push(item);
      const url = entry.url || entry.serverUrl || entry.httpUrl;
      if (!url && !entry.command) {
        item.message = 'no command or url';
        item.status = 'fail';
        continue;
      }
      const key = keyOf(entry);
      jobs.push(async () => {
        if (!probes.has(key)) {
          opts.onProgress?.(`${app.label}: ${name}`);
          probes.set(
            key,
            url
              ? probeHttp({ url, headers: entry.headers || entry.http_headers, timeoutMs: opts.timeoutMs ?? 20_000 })
              : probeStdio({
                  command: String(entry.command),
                  args: (entry.args || []).map(String),
                  env: stringEnv(entry.env),
                  cwd: entry.cwd && existsSync(entry.cwd) ? entry.cwd : undefined,
                  timeoutMs: opts.timeoutMs ?? 30_000,
                }),
          );
        }
        let probe = await /** @type {Promise<Probe>} */ (probes.get(key));
        if (probe.ok && mine && probe.tools?.length === 1 && probe.tools[0] === 'load_error') {
          probe = { ...probe, ok: false, problem: 'exited', message: 'toolplug started, but could not load the file', detail: `see: toolplug try ${toolplugTarget(entry)}` };
        }
        item.probe = probe;
        item.status = probe.ok ? 'ok' : probe.problem === 'auth' ? 'skipped' : 'fail';
        item.message = probe.ok ? undefined : probe.message;
      });
    }
  }
  // A few at a time: some servers are slow to start (npx downloads).
  const concurrency = opts.concurrency ?? 4;
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(concurrency, jobs.length) }, async () => {
      while (next < jobs.length) await jobs[next++]();
    }),
  );
  return results;
}

/**
 * Environment values in configs are strings, but some people write numbers.
 * @param {any} env
 * @returns {Record<string, string> | undefined}
 */
function stringEnv(env) {
  if (!env || typeof env !== 'object') return undefined;
  return Object.fromEntries(Object.entries(env).map(([k, v]) => [k, String(v)]));
}

/**
 * Advice for a failed probe, in one or two lines.
 * @param {Probe} p
 */
export function advice(p) {
  switch (p.problem) {
    case 'not-found':
      return ''; // the detail already says what to do
    case 'stdout-noise':
      return 'MCP servers must write only MCP messages to stdout. Send logs to stderr (console.error, print(..., file=sys.stderr)).';
    case 'exited':
      return 'Read the error above; it is what the app sees too. A missing API key in "env" or a missing package are the usual causes.';
    case 'timeout':
      return 'It started but never answered. It may be waiting for input, or downloading something on its first run: try again.';
    case 'network':
      return 'Is the server running, and is the URL right?';
    default:
      return '';
  }
}
