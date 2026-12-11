// @ts-check
// The Model Context Protocol, the part toolplug needs: a tools-only server over stdio or HTTP,
// and a small client used to check that a server starts and answers.
// Spec: https://modelcontextprotocol.io/specification
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { format } from 'node:util';
import { VERSION, resolveSpawn, killTree } from './util.js';

export const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];

/**
 * @typedef {import('./sources.js').Tool} Tool
 * @typedef {{ jsonrpc: '2.0', id?: string | number | null, method?: string, params?: any, result?: any, error?: any }} Message
 * @typedef {(name: string, args: any, ms: number, isError: boolean) => void} CallListener
 */

/**
 * A JSON-RPC handler for a tools-only MCP server.
 * @param {{ tools: () => Tool[], name: string, instructions?: string, onCall?: CallListener }} opts
 * @returns {(msg: any) => Promise<Message | Message[] | null>}
 */
export function createHandler({ tools, name, instructions, onCall }) {
  /** @param {any} msg @returns {Promise<Message | null>} */
  const one = async (msg) => {
    if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
      if (msg && typeof msg === 'object' && 'id' in msg && !('method' in msg)) return null; // a response to us: ignore
      return error(msg?.id ?? null, -32600, 'Invalid request');
    }
    const isRequest = 'id' in msg && msg.id !== null && msg.id !== undefined;
    if (!isRequest) return null; // notifications: initialized, cancelled, …
    const id = msg.id;
    const p = msg.params || {};
    switch (msg.method) {
      case 'initialize': {
        const asked = p.protocolVersion;
        const protocolVersion = PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0];
        return ok(id, {
          protocolVersion,
          capabilities: { tools: { listChanged: true } },
          serverInfo: { name, version: VERSION },
          ...(instructions ? { instructions } : {}),
        });
      }
      case 'ping':
        return ok(id, {});
      case 'tools/list':
        return ok(id, { tools: tools().map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema })) });
      case 'tools/call': {
        const tool = tools().find((t) => t.name === p.name);
        if (!tool) return error(id, -32602, `Unknown tool: ${p.name}`);
        const started = Date.now();
        let result;
        try {
          result = await tool.call(p.arguments || {});
        } catch (err) {
          result = { content: [{ type: 'text', text: `Error: ${err instanceof Error ? err.message : String(err)}` }], isError: true };
        }
        onCall?.(tool.name, p.arguments || {}, Date.now() - started, !!result.isError);
        return ok(id, result);
      }
      case 'resources/list':
        return ok(id, { resources: [] });
      case 'resources/templates/list':
        return ok(id, { resourceTemplates: [] });
      case 'prompts/list':
        return ok(id, { prompts: [] });
      case 'logging/setLevel':
        return ok(id, {});
      default:
        return error(id, -32601, `Method not found: ${msg.method}`);
    }
  };
  return async (msg) => {
    if (Array.isArray(msg)) {
      const out = (await Promise.all(msg.map(one))).filter((m) => m !== null);
      return out.length ? /** @type {Message[]} */ (out) : null;
    }
    return one(msg);
  };
}

/** @param {any} id @param {any} result @returns {Message} */
const ok = (id, result) => ({ jsonrpc: '2.0', id, result });
/** @param {any} id @param {number} code @param {string} message @returns {Message} */
const error = (id, code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });

/**
 * Serve over stdin/stdout, the way desktop apps start local servers.
 * Anything else written to stdout (console.log in your tools) is moved to stderr,
 * because a stray line on stdout breaks the connection.
 * @param {{ tools: () => Tool[], name: string, instructions?: string }} opts
 * @returns {{ notifyToolsChanged: () => void, closed: Promise<void> }}
 */
export function serveStdio(opts) {
  const out = process.stdout.write.bind(process.stdout);
  const toErr = (/** @type {any[]} */ ...a) => {
    process.stderr.write(format(...a) + '\n');
  };
  console.log = toErr;
  console.info = toErr;
  console.debug = toErr;
  /** @type {any} */ (process.stdout).write = (/** @type {any} */ chunk, /** @type {any} */ enc, /** @type {any} */ cb) => process.stderr.write(chunk, enc, cb);
  const send = (/** @type {any} */ m) => out(JSON.stringify(m) + '\n');
  const handle = createHandler(opts);
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on('line', async (line) => {
    if (!line.trim()) return;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      send(error(null, -32700, 'Parse error'));
      return;
    }
    const reply = await handle(msg);
    if (reply) send(reply);
  });
  const closed = new Promise((res) => rl.on('close', () => res(undefined)));
  return {
    notifyToolsChanged: () => send({ jsonrpc: '2.0', method: 'notifications/tools/list_changed' }),
    closed,
  };
}

/**
 * Serve over HTTP ("Streamable HTTP", answering with plain JSON) at one secret path.
 * @param {{ tools: () => Tool[], name: string, instructions?: string, onCall?: CallListener, path: string, port?: number, host?: string }} opts
 * @returns {Promise<{ port: number, close: () => Promise<void> }>}
 */
export function serveHttp(opts) {
  const handle = createHandler(opts);
  const paths = new Set([opts.path, opts.path.replace(/\/mcp$/, ''), opts.path.replace(/\/mcp$/, '/')]);
  const server = createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://localhost');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', 'content-type, accept, mcp-protocol-version, mcp-session-id, authorization');
    res.setHeader('Access-Control-Expose-Headers', 'mcp-session-id');
    if (!paths.has(url.pathname)) {
      res.writeHead(404, { 'content-type': 'text/plain' }).end('Not found');
      return;
    }
    if (req.method === 'OPTIONS') {
      res.writeHead(204, { 'Access-Control-Allow-Methods': 'POST, GET, DELETE, OPTIONS' }).end();
      return;
    }
    if (req.method !== 'POST') {
      // No server-to-client stream: everything is answered in the POST response.
      res.writeHead(405, { allow: 'POST', 'content-type': 'text/plain' }).end('This is an MCP endpoint. Add its address to Claude or ChatGPT as a custom connector.');
      return;
    }
    let body = '';
    let tooBig = false;
    for await (const chunk of req) {
      body += chunk;
      if (body.length > 4 * 1024 * 1024) {
        tooBig = true;
        break;
      }
    }
    if (tooBig) {
      res.writeHead(413).end();
      return;
    }
    let msg;
    try {
      msg = JSON.parse(body);
    } catch {
      res.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify(error(null, -32700, 'Parse error')));
      return;
    }
    const reply = await handle(msg);
    if (!reply) {
      res.writeHead(202).end();
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(reply));
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(opts.port ?? 0, opts.host ?? '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        port: typeof addr === 'object' && addr ? addr.port : 0,
        close: () => new Promise((r) => server.close(() => r(undefined))),
      });
    });
  });
}

// ---------------------------------------------------------------- client side (for checks)

/**
 * @typedef {object} Probe
 * @property {boolean} ok
 * @property {string[]} [tools]
 * @property {string} [server]       serverInfo.name
 * @property {number} ms
 * @property {'not-found' | 'exited' | 'timeout' | 'stdout-noise' | 'protocol' | 'auth' | 'network' | 'http'} [problem]
 * @property {string} [message]      plain-language explanation
 * @property {string} [detail]       stderr tail, the odd stdout line, the HTTP status…
 * @property {string[]} [notes]      things that worked but are worth knowing
 */

const INIT = (/** @type {number} */ id) => ({
  jsonrpc: '2.0',
  id,
  method: 'initialize',
  params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'toolplug-check', version: VERSION } },
});

/**
 * Start a stdio server the way an app would, and ask for its tools.
 * @param {{ command: string, args?: string[], env?: Record<string, string>, cwd?: string, timeoutMs?: number }} spec
 * @returns {Promise<Probe>}
 */
export function probeStdio(spec) {
  const started = Date.now();
  const timeoutMs = spec.timeoutMs ?? 30_000;
  const env = { ...process.env, ...(spec.env || {}) };
  const how = resolveSpawn(spec.command, spec.args || [], env);
  /** @type {string[]} */
  const notes = [];
  if (how.viaCmd) notes.push(`"${spec.command}" is a .cmd script on Windows; it ran through cmd.exe. If an app cannot start it, use "command": "cmd", "args": ["/c", "${spec.command}", …]`);
  if (!how.found) {
    return Promise.resolve({
      ok: false,
      ms: 0,
      problem: 'not-found',
      message: `the command "${spec.command}" was not found`,
      detail: /[\\/]/.test(spec.command) ? 'Check the path.' : 'Use the full path to the program: apps started from the dock or start menu may not see the same PATH as your terminal.',
    });
  }
  return new Promise((resolve) => {
    let stderr = '';
    /** @type {string[]} */
    const noise = [];
    let settled = false;
    const child = spawn(how.file, how.args, {
      cwd: spec.cwd,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      windowsVerbatimArguments: how.verbatim,
    });
    const finish = (/** @type {Omit<Probe, 'ms'>} */ r) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.stdin?.end();
      killTree(child);
      resolve({ ...r, ms: Date.now() - started, ...(notes.length ? { notes } : {}) });
    };
    const timer = setTimeout(() => {
      finish({
        ok: false,
        problem: noise.length ? 'stdout-noise' : 'timeout',
        message: noise.length ? 'it printed text on stdout instead of MCP messages' : `no answer in ${Math.round(timeoutMs / 1000)}s`,
        detail: noise.length ? noise.slice(0, 3).join('\n') : tail(stderr),
      });
    }, timeoutMs);
    child.on('error', (err) => finish({ ok: false, problem: 'not-found', message: `could not start "${spec.command}": ${err.message}` }));
    child.stderr?.on('data', (d) => {
      stderr += d.toString();
      if (stderr.length > 20_000) stderr = stderr.slice(-10_000);
    });
    child.on('exit', (code) => {
      setTimeout(
        () =>
          finish({
            ok: false,
            problem: noise.length ? 'stdout-noise' : 'exited',
            message: noise.length ? 'it printed text on stdout instead of MCP messages, then stopped' : `it stopped right away (exit code ${code})`,
            detail: noise.length ? noise.slice(0, 3).join('\n') : tail(stderr) || '(nothing on stderr)',
          }),
        50,
      );
    });
    let step = 0;
    /** @type {string | null} */
    let server = null;
    const rl = createInterface({ input: /** @type {any} */ (child.stdout) });
    rl.on('line', (line) => {
      if (!line.trim()) return;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        noise.push(line.slice(0, 200));
        return;
      }
      if (msg.id === 1 && step === 0) {
        if (msg.error) return finish({ ok: false, problem: 'protocol', message: `it refused to start a session: ${msg.error.message}` });
        server = msg.result?.serverInfo?.name || null;
        step = 1;
        child.stdin?.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
        child.stdin?.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }) + '\n');
      } else if (msg.id === 2 && step === 1) {
        if (msg.error) return finish({ ok: false, problem: 'protocol', message: `it did not list its tools: ${msg.error.message}` });
        const tools = (msg.result?.tools || []).map((/** @type {any} */ t) => t.name);
        if (noise.length) notes.push(`it also printed ${noise.length} non-MCP line(s) on stdout ("${noise[0].slice(0, 60)}"); some apps drop the connection for that. Log to stderr instead`);
        finish({ ok: true, tools, ...(server ? { server } : {}) });
      }
    });
    child.stdin?.on('error', () => {});
    child.stdin?.write(JSON.stringify(INIT(1)) + '\n');
  });
}

/**
 * Ask a server at a URL for its tools (Streamable HTTP; JSON or event-stream answers).
 * @param {{ url: string, headers?: Record<string, string>, timeoutMs?: number }} spec
 * @returns {Promise<Probe>}
 */
export async function probeHttp(spec) {
  const started = Date.now();
  const signal = AbortSignal.timeout(spec.timeoutMs ?? 20_000);
  /** @type {Record<string, string>} */
  const headers = { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(spec.headers || {}) };
  /**
   * @param {any} body
   * @param {number} id
   */
  const post = async (body, id) => {
    const res = await fetch(spec.url, { method: 'POST', headers, body: JSON.stringify(body), signal });
    const session = res.headers.get('mcp-session-id');
    if (session) headers['mcp-session-id'] = session;
    if (res.status === 401 || res.status === 403) return { status: res.status, auth: true };
    if (!res.ok) return { status: res.status, text: (await res.text()).slice(0, 300) };
    if (id < 0) return { status: res.status };
    const type = res.headers.get('content-type') || '';
    const text = await res.text();
    if (type.includes('text/event-stream')) {
      for (const line of text.split(/\r?\n/)) {
        if (!line.startsWith('data:')) continue;
        try {
          const m = JSON.parse(line.slice(5));
          if (m.id === id) return { status: res.status, msg: m };
        } catch {}
      }
      return { status: res.status, text: text.slice(0, 300) };
    }
    try {
      return { status: res.status, msg: JSON.parse(text) };
    } catch {
      return { status: res.status, text: text.slice(0, 300) };
    }
  };
  try {
    const a = await post(INIT(1), 1);
    if (a.auth) return { ok: false, ms: Date.now() - started, problem: 'auth', message: `it needs a sign-in (HTTP ${a.status}); the app handles that, so it was not checked further` };
    if (!a.msg) return { ok: false, ms: Date.now() - started, problem: 'http', message: `it answered HTTP ${a.status} instead of an MCP message`, detail: a.text };
    if (a.msg.error) return { ok: false, ms: Date.now() - started, problem: 'protocol', message: `it refused to start a session: ${a.msg.error.message}` };
    headers['mcp-protocol-version'] = a.msg.result?.protocolVersion || '2025-06-18';
    await post({ jsonrpc: '2.0', method: 'notifications/initialized' }, -1);
    const b = await post({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }, 2);
    if (!b.msg || b.msg.error) return { ok: false, ms: Date.now() - started, problem: 'protocol', message: 'it did not list its tools', detail: b.msg?.error?.message || b.text };
    return { ok: true, ms: Date.now() - started, tools: (b.msg.result?.tools || []).map((/** @type {any} */ t) => t.name), server: a.msg.result?.serverInfo?.name };
  } catch (err) {
    const e = /** @type {any} */ (err);
    const code = e?.cause?.code || e?.cause?.errors?.[0]?.code;
    const reason =
      e?.name === 'TimeoutError'
        ? 'no answer in time'
        : code === 'ECONNREFUSED'
          ? 'nothing is listening at that address (ECONNREFUSED)'
          : code === 'ENOTFOUND'
            ? 'the host name does not exist (ENOTFOUND)'
            : code || e?.cause?.message || e?.message || String(err);
    return { ok: false, ms: Date.now() - started, problem: e?.name === 'TimeoutError' ? 'timeout' : 'network', message: `could not reach it: ${reason}` };
  }
}

/** @param {string} s */
function tail(s, lines = 8) {
  return s.trim().split(/\r?\n/).slice(-lines).join('\n');
}
