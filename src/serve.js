// @ts-check
// `toolplug serve <file|folder>`: what the apps run. Speaks MCP on stdin/stdout,
// reloads the tools when the file changes, and tells the AI when the file does not load.
import { watch } from 'node:fs';
import { basename, dirname } from 'node:path';
import { loadSource, classify, readText } from './sources.js';
import { serveStdio, serveHttp } from './mcp.js';

/**
 * @typedef {import('./sources.js').Tool} Tool
 * @typedef {import('./sources.js').Source} Source
 * @typedef {import('./sources.js').SourceOptions} SourceOptions
 */

/**
 * A stand-in tool that carries a load error, so the AI can tell you what is wrong.
 * @param {string} file
 * @param {string} message
 * @returns {Tool}
 */
export function errorTool(file, message) {
  const text = `toolplug could not load ${file}:\n${message}\nFix the file and save it; the tools reload by themselves.`;
  return {
    name: 'load_error',
    description: text.slice(0, 1000),
    inputSchema: { type: 'object', properties: {} },
    async call() {
      return { content: [{ type: 'text', text }], isError: true };
    },
  };
}

/**
 * A live set of tools: loads the source, and reloads it when the file changes.
 * @param {string} target
 * @param {SourceOptions} opts
 * @param {(tools: Tool[]) => void} [onChange]
 */
export async function liveTools(target, opts, onChange) {
  const c = classify(target);
  if ('error' in c) {
    // Moved or deleted since it was connected: say so to the AI instead of failing silently.
    const tools = [errorTool(basename(target), `${c.error}. If you moved it, run toolplug again with its new location.`)];
    return { kind: /** @type {'js'} */ ('js'), path: target, tools, source: null, async close() {} };
  }
  /** @type {Source | null} */
  let source = null;
  /** @type {Tool[]} */
  let tools = [];
  const file = basename(c.path);
  try {
    source = await loadSource(c.path, opts);
    tools = source.tools;
    if (!tools.length) process.stderr.write(`toolplug: ${file} has no exported functions\n`);
  } catch (err) {
    const msg = /** @type {any} */ (err)?.message || String(err);
    process.stderr.write(`toolplug: ${msg}\n`);
    tools = [errorTool(file, msg)];
  }
  /** @type {import('node:fs').FSWatcher | null} */
  let watcher = null;
  if (c.kind !== 'folder') {
    let last = readText(c.path);
    /** @type {NodeJS.Timeout | null} */
    let timer = null;
    const reload = async () => {
      const now = readText(c.path);
      if (now === last) return;
      last = now;
      try {
        if (!source) source = await loadSource(c.path, opts);
        else await source.reload();
        tools = source.tools;
        process.stderr.write(`toolplug: reloaded ${file} (${tools.length} tools)\n`);
      } catch (err) {
        const msg = /** @type {any} */ (err)?.message || String(err);
        process.stderr.write(`toolplug: ${msg}\n`);
        tools = [errorTool(file, msg)];
      }
      onChange?.(tools);
    };
    try {
      // Watching the file itself misses editors that save by renaming; watching its folder does not.
      watcher = watch(dirname(c.path), { persistent: false }, (_event, changed) => {
        if (changed && basename(String(changed)) !== file) return;
        if (timer) clearTimeout(timer);
        timer = setTimeout(reload, 250);
      });
    } catch {}
  }
  return {
    kind: c.kind,
    path: c.path,
    get tools() {
      return tools;
    },
    get source() {
      return source;
    },
    async close() {
      watcher?.close();
      await source?.close();
    },
  };
}

/**
 * @param {string} target
 * @param {SourceOptions & { name?: string }} opts
 */
export async function serveCommand(target, opts) {
  const live = await liveTools(target, opts, () => server.notifyToolsChanged());
  const name = opts.name || live.source?.name || 'toolplug';
  const server = serveStdio({
    tools: () => live.tools,
    name,
    instructions: live.kind === 'folder' ? `Tools for reading the files in the folder ${basename(live.path)}.` : undefined,
  });
  await server.closed;
  await live.close();
  return 0;
}

export { serveHttp };
