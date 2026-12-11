// @ts-check
// A "source" is what you plug in: a JavaScript/TypeScript file, a Python file, or a folder.
// Each one becomes a list of tools with a name, a description, a JSON Schema and a call().
import { readFile, readdir, stat, writeFile, mkdir } from 'node:fs/promises';
import { readFileSync, realpathSync, existsSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { basename, dirname, extname, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import { describeFunction, inputSchema, coerce } from './params.js';
import { isDir, isFile, toText, safeName, which, killTree, readDotenv } from './util.js';

/**
 * @typedef {object} ToolResult
 * @property {Array<Record<string, any>>} content
 * @property {boolean} [isError]
 *
 * @typedef {object} Tool
 * @property {string} name
 * @property {string} description
 * @property {Record<string, any>} inputSchema
 * @property {(args: Record<string, any>) => Promise<ToolResult>} call
 *
 * @typedef {object} Source
 * @property {'js' | 'python' | 'folder'} kind
 * @property {string} path        absolute path of the file or folder
 * @property {string} name        suggested server name
 * @property {Tool[]} tools
 * @property {string} [python]    the Python used, for kind python
 * @property {() => Promise<void>} reload
 * @property {() => Promise<void>} close
 *
 * @typedef {object} SourceOptions
 * @property {boolean} [write]    folders: also offer write_file
 * @property {boolean} [hidden]   folders: also share dot-files (.env, .git, …)
 * @property {string} [python]    the Python to use
 */

const JS_EXT = ['.js', '.mjs', '.cjs', '.ts', '.mts', '.cts'];
const GENERIC = new Set(['index', 'tools', 'tool', 'main', 'server', 'mcp', 'app', 'functions', 'func', 'lib']);

/**
 * What kind of thing `target` is, or an error message.
 * @param {string} target
 * @returns {{ kind: 'js' | 'python' | 'folder', path: string } | { error: string }}
 */
export function classify(target) {
  const path = resolve(target);
  if (isDir(path)) return { kind: 'folder', path };
  if (!isFile(path)) return { error: `not found: ${target}` };
  const ext = extname(path).toLowerCase();
  if (ext === '.py') return { kind: 'python', path };
  if (JS_EXT.includes(ext)) return { kind: 'js', path };
  return { error: `${basename(path)}: toolplug reads .js, .mjs, .cjs, .ts and .py files, or a folder` };
}

/**
 * A server name for the apps' config: the file name, or the folder name for index.js/tools.py and friends.
 * @param {string} path
 * @param {'js' | 'python' | 'folder'} kind
 */
export function defaultName(path, kind) {
  const base = kind === 'folder' ? basename(path) : basename(path, extname(path));
  const pick = kind !== 'folder' && GENERIC.has(base.toLowerCase()) ? basename(dirname(path)) : base;
  return safeName(pick) || safeName(base) || 'my-tools';
}

/**
 * Load a file or folder as tools.
 * @param {string} target
 * @param {SourceOptions} [opts]
 * @returns {Promise<Source>}
 */
export async function loadSource(target, opts = {}) {
  const c = classify(target);
  if ('error' in c) throw new Error(c.error);
  // Secrets next to the file (.env) are available to the code, without overriding real variables.
  const envFile = join(c.kind === 'folder' ? c.path : dirname(c.path), '.env');
  if (c.kind !== 'folder') for (const [k, v] of Object.entries(readDotenv(envFile))) if (process.env[k] === undefined) process.env[k] = v;
  if (c.kind === 'js') return loadJs(c.path);
  if (c.kind === 'python') return loadPython(c.path, opts);
  return loadFolder(c.path, opts);
}

// ---------------------------------------------------------------- JavaScript / TypeScript

/**
 * @param {string} path
 * @returns {Promise<Source>}
 */
async function loadJs(path) {
  /** @type {Source} */
  const source = {
    kind: 'js',
    path,
    name: defaultName(path, 'js'),
    tools: [],
    async reload() {
      source.tools = await jsTools(path);
    },
    async close() {},
  };
  await source.reload();
  return source;
}

/**
 * @param {string} path
 * @returns {Promise<Tool[]>}
 */
async function jsTools(path) {
  const ext = extname(path).toLowerCase();
  if (/\.[mc]?ts$/.test(ext) && !(/** @type {any} */ (process).features?.typescript)) {
    throw new Error(`${basename(path)}: this Node.js (${process.version}) cannot run TypeScript files directly. Use Node.js 22.18 or newer, or a .js file`);
  }
  const text = await readFile(path, 'utf8');
  // A query string makes Node load the file again after it changes.
  const mod = await import(pathToFileURL(path).href + `?toolplug=${Date.now()}`);
  /** @type {Array<[string, Function]>} */
  const found = [];
  const seen = new Set();
  const add = (/** @type {string} */ name, /** @type {any} */ fn) => {
    if (typeof fn !== 'function' || name.startsWith('_') || seen.has(fn)) return;
    if (/^class[\s{]/.test(Function.prototype.toString.call(fn))) return;
    seen.add(fn);
    found.push([name, fn]);
  };
  for (const [name, value] of Object.entries(mod)) {
    if (name === 'default') continue;
    add(name, value);
  }
  const def = mod.default;
  if (typeof def === 'function') add(def.name && def.name !== 'default' ? def.name : defaultName(path, 'js'), def);
  else if (def && typeof def === 'object' && !Array.isArray(def)) {
    for (const [name, value] of Object.entries(def)) add(name, value);
  }
  return found.map(([name, fn]) => jsTool(text, name, fn, path));
}

/**
 * @param {string} source
 * @param {string} name
 * @param {Function} fn
 * @param {string} path
 * @returns {Tool}
 */
function jsTool(source, name, fn, path) {
  const sig = describeFunction(source, name, fn);
  const toolName = toolNameOf(name);
  const description = sig.description || `${name}(${sig.params.map((p) => p.name).join(', ')}) from ${basename(path)}`;
  return {
    name: toolName,
    description,
    inputSchema: inputSchema(sig.params),
    async call(args) {
      const a = args || {};
      try {
        let value;
        if (sig.style === 'object') {
          /** @type {Record<string, any>} */
          const obj = {};
          for (const p of sig.params) if (a[p.name] !== undefined) obj[p.name] = coerce(p, a[p.name]);
          value = await fn(obj);
        } else {
          const list = [];
          for (const p of sig.params) {
            const v = coerce(p, a[p.name]);
            if (p.rest) list.push(...(Array.isArray(v) ? v : v === undefined ? [] : [v]));
            else list.push(v);
          }
          value = await fn(...list);
        }
        return toResult(value);
      } catch (err) {
        return errorResult(err);
      }
    },
  };
}

/** @param {string} name */
function toolNameOf(name) {
  return name.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 64) || 'tool';
}

/**
 * A return value as an MCP tool result. `{ content: [...] }` is passed through, for images and the like.
 * @param {any} value
 * @returns {ToolResult}
 */
function toResult(value) {
  if (value && typeof value === 'object' && Array.isArray(value.content) && value.content.every((/** @type {any} */ c) => c && typeof c.type === 'string')) {
    return { content: value.content, ...(value.isError ? { isError: true } : {}) };
  }
  return { content: [{ type: 'text', text: clip(toText(value)) }] };
}

/** @param {any} err */
function errorResult(err) {
  const text = err instanceof Error ? `${err.name}: ${err.message}` : `Error: ${String(err)}`;
  return { content: [{ type: 'text', text }], isError: true };
}

/** @param {string} text */
function clip(text, max = 200_000) {
  return text.length > max ? text.slice(0, max) + `\n… (cut: ${text.length - max} more characters)` : text;
}

// ---------------------------------------------------------------- Python

const RUNNER = fileURLToPath(new URL('./py/runner.py', import.meta.url));

/**
 * Find Python 3.8+: --python, TOOLPLUG_PYTHON, a .venv next to the file (or above it), then PATH.
 * @param {string} file
 * @param {string} [explicit]
 * @returns {{ executable: string, version: string } | { error: string }}
 */
export function findPython(file, explicit) {
  /** @type {string[][]} */
  const candidates = [];
  const want = explicit || process.env.TOOLPLUG_PYTHON;
  if (want) candidates.push([want]);
  else {
    let dir = dirname(file);
    for (let i = 0; i < 4; i++) {
      for (const venv of ['.venv', 'venv', 'env']) {
        const p = process.platform === 'win32' ? join(dir, venv, 'Scripts', 'python.exe') : join(dir, venv, 'bin', 'python');
        if (isFile(p)) candidates.push([p]);
      }
      const up = dirname(dir);
      if (up === dir) break;
      dir = up;
    }
    if (process.platform === 'win32') candidates.push(['py', '-3'], ['python'], ['python3']);
    else candidates.push(['python3'], ['python']);
  }
  for (const [cmd, ...pre] of candidates) {
    const exe = /[\\/]/.test(cmd) ? cmd : which(cmd);
    if (!exe) continue;
    const r = spawnSync(exe, [...pre, '-c', 'import sys;print(sys.executable);print("%d.%d.%d" % sys.version_info[:3])'], {
      encoding: 'utf8',
      timeout: 10_000,
      windowsHide: true,
    });
    const lines = (r.stdout || '').trim().split(/\r?\n/);
    if (r.status === 0 && lines.length >= 2) {
      const [maj, min] = lines[1].split('.').map(Number);
      if (maj === 3 && min >= 8) return { executable: lines[0].trim(), version: lines[1] };
    }
  }
  return { error: want ? `cannot run Python at ${want}` : 'Python 3.8 or newer was not found. Install it, or pass --python <path>' };
}

/**
 * @param {string} path
 * @param {SourceOptions} opts
 * @returns {Promise<Source>}
 */
async function loadPython(path, opts) {
  const py = findPython(path, opts.python);
  if ('error' in py) throw new Error(py.error);
  /** @type {import('node:child_process').ChildProcess | null} */
  let child = null;
  /** @type {Map<number, (msg: any) => void>} */
  let pending = new Map();
  let nextId = 1;

  const start = () =>
    new Promise((resolveStart, rejectStart) => {
      const proc = spawn(py.executable, ['-u', RUNNER, path], {
        cwd: dirname(path),
        env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1', PYTHONDONTWRITEBYTECODE: '1' }, // no __pycache__ next to your file
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      });
      child = proc;
      const waiting = pending;
      let ready = false;
      let errText = '';
      proc.stderr?.on('data', (d) => {
        const s = d.toString();
        if (!ready) errText += s;
        process.stderr.write(s);
      });
      const rl = createInterface({ input: /** @type {any} */ (proc.stdout) });
      rl.on('line', (line) => {
        let msg;
        try {
          msg = JSON.parse(line);
        } catch {
          return;
        }
        if (!ready && 'ready' in msg) {
          ready = true;
          if (msg.ready) resolveStart(undefined);
          else rejectStart(new Error(`${basename(path)} failed to load:\n${String(msg.error).trim()}`));
          return;
        }
        const done = waiting.get(msg.id);
        if (done) {
          waiting.delete(msg.id);
          done(msg);
        }
      });
      proc.on('exit', (code) => {
        if (!ready) rejectStart(new Error(`Python exited (${code}) before loading ${basename(path)}${errText ? ':\n' + errText.trim() : ''}`));
        for (const done of waiting.values()) done({ error: `Python stopped (exit ${code})` });
        waiting.clear();
        if (child === proc) child = null;
      });
      proc.on('error', (err) => rejectStart(err));
    });

  /**
   * @param {Record<string, any>} msg
   * @returns {Promise<any>}
   */
  const request = async (msg) => {
    if (!child) {
      pending = new Map();
      await start();
    }
    const id = nextId++;
    return new Promise((res) => {
      pending.set(id, res);
      child?.stdin?.write(JSON.stringify({ ...msg, id }) + '\n');
    });
  };

  /** @type {Source} */
  const source = {
    kind: 'python',
    path,
    name: defaultName(path, 'python'),
    python: py.executable,
    tools: [],
    async reload() {
      if (child) killTree(child);
      child = null;
      pending = new Map();
      await start();
      const listed = await request({ op: 'list' });
      source.tools = (listed.tools || []).map((/** @type {any} */ t) => ({
        name: toolNameOf(t.name),
        description: t.description || `${t.name}() from ${basename(path)}`,
        inputSchema: t.inputSchema,
        /** @param {Record<string, any>} args */
        async call(args) {
          const r = await request({ op: 'call', name: t.name, args: args || {} });
          if (r.error) return { content: [{ type: 'text', text: r.error }], isError: true };
          return { content: [{ type: 'text', text: clip(String(r.result)) }] };
        },
      }));
    },
    async close() {
      if (child) {
        child.stdin?.end();
        killTree(child);
      }
      child = null;
    },
  };
  await source.reload();
  return source;
}

// ---------------------------------------------------------------- Folder

const SKIP_DIRS = new Set(['node_modules', '__pycache__', '.git', '.venv', 'venv', 'dist', 'build', '.next', 'target']);
const MAX_READ = 2 * 1024 * 1024;

/**
 * @param {string} root
 * @param {SourceOptions} opts
 * @returns {Promise<Source>}
 */
async function loadFolder(root, opts) {
  const realRoot = realpathSync(root);
  const label = basename(root);

  /**
   * Resolve a path the AI gave, inside the folder only.
   * @param {string | undefined} p
   */
  const inside = (p) => {
    const rel = String(p || '.').replace(/^[\\/]+/, '');
    const full = resolve(root, rel);
    const r = relative(root, full);
    if (r.startsWith('..') || resolve(r) === r) throw new Error(`"${p}" is outside the shared folder`);
    if (!opts.hidden && r.split(/[\\/]/).some((s) => s.startsWith('.') && s !== '.' && s !== '..')) {
      throw new Error(`"${p}" is a hidden file or folder; they are not shared (start toolplug with --hidden to share them)`);
    }
    if (existsSync(full)) {
      const real = realpathSync(full);
      if (real !== realRoot && !real.startsWith(realRoot + sep)) throw new Error(`"${p}" points outside the shared folder`);
    }
    return { full, rel: r.split(sep).join('/') || '.' };
  };

  /** @param {string} name */
  const skip = (name) => (!opts.hidden && name.startsWith('.')) || SKIP_DIRS.has(name);

  /**
   * @param {string} dir
   * @param {number} depth
   * @param {string[]} out
   * @param {string} prefix
   */
  const walk = async (dir, depth, out, prefix) => {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name));
    for (const e of entries) {
      if (out.length >= 500) return;
      if (skip(e.name)) continue;
      const full = join(dir, e.name);
      if (e.isSymbolicLink()) {
        out.push(`${prefix}${e.name}  (link, not followed)`);
        continue;
      }
      if (e.isDirectory()) {
        out.push(`${prefix}${e.name}/`);
        if (depth > 1) await walk(full, depth - 1, out, prefix + '  ');
      } else {
        const s = await stat(full).catch(() => null);
        out.push(`${prefix}${e.name}${s ? `  (${size(s.size)})` : ''}`);
      }
    }
  };

  /** @type {Tool[]} */
  const tools = [
    {
      name: 'list_files',
      description: `List the files and folders in the shared folder "${label}". Paths are relative to it.`,
      inputSchema: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Folder to list, relative to the shared folder', default: '.' },
          depth: { type: 'integer', description: 'How many levels of subfolders to show', default: 2 },
        },
      },
      async call(args) {
        try {
          const { full, rel } = inside(args?.path);
          const out = [];
          await walk(full, Math.max(1, Math.min(10, Number(args?.depth) || 2)), out, '');
          const head = rel === '.' ? `${label}/` : `${rel}/`;
          return text(out.length ? `${head}\n${out.map((l) => '  ' + l).join('\n')}${out.length >= 500 ? '\n  … (first 500 entries)' : ''}` : `${head} is empty`);
        } catch (err) {
          return errorResult(err);
        }
      },
    },
    {
      name: 'read_file',
      description: `Read a text file from the shared folder "${label}".`,
      inputSchema: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'File path, relative to the shared folder' },
          start_line: { type: 'integer', description: 'First line to read (1 = the start)', default: 1 },
          max_lines: { type: 'integer', description: 'How many lines to read', default: 2000 },
        },
        required: ['path'],
      },
      async call(args) {
        try {
          const { full, rel } = inside(args?.path);
          const s = await stat(full);
          if (!s.isFile()) throw new Error(`${rel} is not a file`);
          if (s.size > MAX_READ * 5) throw new Error(`${rel} is too large (${size(s.size)})`);
          const buf = await readFile(full);
          if (buf.subarray(0, 8000).includes(0)) throw new Error(`${rel} is not a text file`);
          const lines = buf.toString('utf8').split(/\r?\n/);
          const start = Math.max(1, Number(args?.start_line) || 1);
          const count = Math.max(1, Math.min(10_000, Number(args?.max_lines) || 2000));
          const part = lines.slice(start - 1, start - 1 + count);
          const end = start - 1 + part.length;
          const note = start > 1 || end < lines.length ? `[${rel}: lines ${start}–${end} of ${lines.length}]\n` : '';
          return text(note + part.join('\n'));
        } catch (err) {
          return errorResult(err);
        }
      },
    },
    {
      name: 'search_files',
      description: `Search the text files in the shared folder "${label}" for words. Returns file:line: text for each match.`,
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Text to find (not case-sensitive)' },
          path: { type: 'string', description: 'Only search inside this subfolder', default: '.' },
        },
        required: ['query'],
      },
      async call(args) {
        try {
          const q = String(args?.query || '').toLowerCase();
          if (!q) throw new Error('query is empty');
          const { full } = inside(args?.path);
          /** @type {string[]} */
          const hits = [];
          /** @param {string} dir */
          const search = async (dir) => {
            let entries;
            try {
              entries = await readdir(dir, { withFileTypes: true });
            } catch {
              return;
            }
            for (const e of entries) {
              // Links are not followed: they may lead outside the folder.
              if (hits.length >= 100 || skip(e.name) || e.isSymbolicLink()) continue;
              const p = join(dir, e.name);
              if (e.isDirectory()) {
                await search(p);
                continue;
              }
              const s = await stat(p).catch(() => null);
              if (!s || s.size > MAX_READ) continue;
              const buf = await readFile(p).catch(() => null);
              if (!buf || buf.subarray(0, 8000).includes(0)) continue;
              const lines = buf.toString('utf8').split(/\r?\n/);
              for (let i = 0; i < lines.length && hits.length < 100; i++) {
                if (lines[i].toLowerCase().includes(q)) hits.push(`${relative(root, p).split(sep).join('/')}:${i + 1}: ${lines[i].trim().slice(0, 300)}`);
              }
            }
          };
          await search(isDir(full) ? full : dirname(full));
          return text(hits.length ? hits.join('\n') + (hits.length >= 100 ? '\n… (first 100 matches)' : '') : `No matches for "${args?.query}"`);
        } catch (err) {
          return errorResult(err);
        }
      },
    },
  ];
  if (opts.write) {
    tools.push({
      name: 'write_file',
      description: `Create or replace a text file in the shared folder "${label}".`,
      inputSchema: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'File path, relative to the shared folder' },
          content: { type: 'string', description: 'The whole new content of the file' },
        },
        required: ['path', 'content'],
      },
      async call(args) {
        try {
          const { full, rel } = inside(args?.path);
          if (isDir(full)) throw new Error(`${rel} is a folder`);
          await mkdir(dirname(full), { recursive: true });
          const content = String(args?.content ?? '');
          await writeFile(full, content);
          return text(`Wrote ${rel} (${size(Buffer.byteLength(content))})`);
        } catch (err) {
          return errorResult(err);
        }
      },
    });
  }
  return {
    kind: 'folder',
    path: root,
    name: defaultName(root, 'folder'),
    tools,
    async reload() {},
    async close() {},
  };
}

/** @param {string} s */
function text(s) {
  return { content: [{ type: 'text', text: s }] };
}

/** @param {number} n */
function size(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

/**
 * Read a file's text, or '' (used for change detection).
 * @param {string} p
 */
export function readText(p) {
  try {
    return readFileSync(p, 'utf8');
  } catch {
    return '';
  }
}
