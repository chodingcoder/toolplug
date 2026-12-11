// @ts-check
// `toolplug share`: the same tools over HTTPS, for Claude on the web and ChatGPT,
// which connect from their own servers and so cannot start a program on your computer.
// The address has a long random part; only someone with the full address can use the tools.
import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { serveHttp, probeHttp } from './mcp.js';
import { stateDir, which, writeAtomic, killTree, sleep, resolveSpawn } from './util.js';

/**
 * The secret path part for this file or folder; kept between runs so a fixed address keeps working.
 * @param {string} target absolute path
 * @param {string} home
 * @param {boolean} [fresh] make a new one
 */
export function secretFor(target, home, fresh = false) {
  const file = join(stateDir(home), 'share.json');
  /** @type {Record<string, string>} */
  let saved = {};
  try {
    saved = JSON.parse(readFileSync(file, 'utf8'));
  } catch {}
  const key = resolve(target);
  if (!fresh && typeof saved[key] === 'string' && saved[key].length >= 20) return saved[key];
  saved[key] = randomBytes(24).toString('base64url');
  writeAtomic(file, JSON.stringify(saved, null, 2) + '\n');
  return saved[key];
}

/**
 * @typedef {object} Tunnel
 * @property {string} url    public https base URL
 * @property {string} via    cloudflared, ngrok
 * @property {() => void} stop
 */

/**
 * Open a public HTTPS address to a local port with cloudflared (no account needed) or ngrok.
 * @param {number} port
 * @param {'auto' | 'cloudflared' | 'ngrok'} which_
 * @returns {Promise<Tunnel>}
 */
export async function openTunnel(port, which_ = 'auto') {
  const local = `http://127.0.0.1:${port}`;
  const tryCloudflared = which_ === 'cloudflared' || (which_ === 'auto' && which('cloudflared'));
  if (tryCloudflared) {
    const exe = which('cloudflared');
    if (!exe) throw new Error('cloudflared is not installed');
    return startAndWatch(exe, ['tunnel', '--no-autoupdate', '--url', local], /https:\/\/[a-z0-9-]+\.trycloudflare\.com/, 'cloudflared');
  }
  const tryNgrok = which_ === 'ngrok' || (which_ === 'auto' && which('ngrok'));
  if (tryNgrok) {
    const exe = which('ngrok');
    if (!exe) throw new Error('ngrok is not installed');
    return startAndWatch(exe, ['http', String(port), '--log', 'stdout', '--log-format', 'json'], /"url":"(https:\/\/[^"]+)"/, 'ngrok');
  }
  throw new Error('no tunnel program found');
}

/**
 * @param {string} exe
 * @param {string[]} args
 * @param {RegExp} pattern
 * @param {string} via
 * @returns {Promise<Tunnel>}
 */
function startAndWatch(exe, args, pattern, via) {
  return new Promise((resolvePromise, reject) => {
    const how = resolveSpawn(exe, args);
    const child = spawn(how.file, how.args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, windowsVerbatimArguments: how.verbatim });
    let log = '';
    const timer = setTimeout(() => {
      killTree(child);
      reject(new Error(`${via} did not give an address in 40s:\n${log.trim().split('\n').slice(-6).join('\n')}`));
    }, 40_000);
    const onLine = (/** @type {string} */ line) => {
      log += line + '\n';
      const m = pattern.exec(line);
      if (m) {
        clearTimeout(timer);
        resolvePromise({ url: (m[1] || m[0]).replace(/\/$/, ''), via, stop: () => killTree(child) });
      }
    };
    createInterface({ input: /** @type {any} */ (child.stdout) }).on('line', onLine);
    createInterface({ input: /** @type {any} */ (child.stderr) }).on('line', onLine);
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`${via} stopped (exit ${code}):\n${log.trim().split('\n').slice(-6).join('\n')}`));
    });
  });
}

/**
 * Wait until the public address answers as an MCP server (new tunnel names take a few seconds to resolve).
 * @param {string} url
 * @param {number} [ms]
 */
export async function waitReachable(url, ms = 45_000) {
  const until = Date.now() + ms;
  let last = null;
  while (Date.now() < until) {
    last = await probeHttp({ url, timeoutMs: 8000 });
    if (last.ok) return last;
    await sleep(1500);
  }
  return last;
}

/**
 * Install hints for a tunnel program on this system.
 */
export function tunnelHelp() {
  if (process.platform === 'win32') return 'winget install --id Cloudflare.cloudflared';
  if (process.platform === 'darwin') return 'brew install cloudflared';
  return 'see https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/';
}

export { serveHttp };
