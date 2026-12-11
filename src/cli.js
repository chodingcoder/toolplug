// @ts-check
import { basename } from 'node:path';
import { makeUi, confirm } from './ui.js';
import { VERSION } from './util.js';
import { classify, loadSource } from './sources.js';
import { APPS, currentEnv, installedApps, entryFor } from './apps.js';
import { serveEntry, pickApps, planConnect, applyConnect, verifyEntry, listPlugged, unplug } from './plug.js';
import { serveCommand, liveTools } from './serve.js';
import { checkAll, advice } from './check.js';
import { secretFor, openTunnel, waitReachable, tunnelHelp, serveHttp } from './share.js';

const HELP = `toolplug ${VERSION} — plug your functions into Claude, ChatGPT, Codex, Cursor and other AI apps

Usage
  toolplug <file or folder>          Connect it to every AI app on this computer
  toolplug share <file or folder>    Give it a web address for Claude on the web and ChatGPT
  toolplug try <file or folder> [tool] [name=value ...]
                                     Run a tool here, the way the AI would
  toolplug list                      What toolplug has connected, and where
  toolplug check [name]              Start every MCP server in every app; report the broken ones
  toolplug remove <name>             Disconnect it from every app
  toolplug serve <file or folder>    Speak MCP on stdin/stdout (this is what the apps run)

What you can plug in
  tools.js, .mjs, .ts    every exported function is a tool; JSDoc or TypeScript types describe it
  tools.py               every top-level function is a tool; type hints and the docstring describe it
  a folder               list_files, read_file and search_files (add --write for write_file)

Options
  --name <name>          the name in the apps (default: the file or folder name)
  --only <apps>          only these apps, comma-separated, e.g. --only claude-desktop,cursor
  --skip <apps>          leave these apps out
  --env KEY=value        an environment variable for your code (repeatable); a .env file next to it is read too
  --write                folders: let the AI create and replace files
  --hidden               folders: also share hidden files and folders (.env, .git, ...)
  --python <path>        the Python to use (default: a .venv next to the file, then python3 / py)
  --dry-run              show what would change, change nothing
  -y, --yes              do not ask before changing the apps' settings

  share:  --tunnel cloudflared|ngrok|none   --url <https://your.address>   --port <n>   --new-url
  check:  --json
  -h, --help             --version

Apps: ${APPS.map((a) => a.label).join(', ')}
App ids for --only / --skip: ${APPS.map((a) => a.id).join(', ')}
`;

/**
 * @typedef {object} Opts
 * @property {string[]} positional
 * @property {string} [name]
 * @property {string[]} [only]
 * @property {string[]} [skip]
 * @property {Record<string, string>} env
 * @property {boolean} [write]
 * @property {boolean} [hidden]
 * @property {string} [python]
 * @property {boolean} [dryRun]
 * @property {boolean} [yes]
 * @property {boolean} [json]
 * @property {boolean} [force]
 * @property {'auto' | 'cloudflared' | 'ngrok' | 'none'} [tunnel]
 * @property {string} [url]
 * @property {number} [port]
 * @property {boolean} [newUrl]
 * @property {boolean} [help]
 * @property {boolean} [version]
 */

/**
 * @param {string[]} argv
 * @returns {Opts | { error: string }}
 */
export function parseArgs(argv) {
  /** @type {Opts} */
  const o = { positional: [], env: {} };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const [flag, inline] = a.startsWith('--') && a.includes('=') ? [a.slice(0, a.indexOf('=')), a.slice(a.indexOf('=') + 1)] : [a, undefined];
    const value = () => {
      if (inline !== undefined) return inline;
      const v = argv[++i];
      if (v === undefined) throw new Error(`${flag} needs a value`);
      return v;
    };
    try {
      switch (flag) {
        case '-h':
        case '--help':
          o.help = true;
          break;
        case '-v':
        case '--version':
          o.version = true;
          break;
        case '--name':
          o.name = value();
          break;
        case '--only':
          o.only = value().split(',').map((s) => s.trim()).filter(Boolean);
          break;
        case '--skip':
          o.skip = value().split(',').map((s) => s.trim()).filter(Boolean);
          break;
        case '--env': {
          const v = value();
          const eq = v.indexOf('=');
          if (eq < 1) return { error: `--env needs KEY=value, got "${v}"` };
          o.env[v.slice(0, eq)] = v.slice(eq + 1);
          break;
        }
        case '--write':
          o.write = true;
          break;
        case '--hidden':
          o.hidden = true;
          break;
        case '--python':
          o.python = value();
          break;
        case '--dry-run':
          o.dryRun = true;
          break;
        case '-y':
        case '--yes':
          o.yes = true;
          break;
        case '--json':
          o.json = true;
          break;
        case '--force':
          o.force = true;
          break;
        case '--tunnel': {
          const v = value();
          if (!['auto', 'cloudflared', 'ngrok', 'none'].includes(v)) return { error: `--tunnel is cloudflared, ngrok or none, not "${v}"` };
          o.tunnel = /** @type {any} */ (v);
          break;
        }
        case '--url':
          o.url = value();
          break;
        case '--port':
          o.port = Number(value());
          break;
        case '--new-url':
          o.newUrl = true;
          break;
        default:
          if (a.startsWith('--') || (a.startsWith('-') && a.length > 1 && !/^-\d/.test(a))) return { error: `unknown option ${a}` };
          o.positional.push(a);
      }
    } catch (err) {
      return { error: /** @type {Error} */ (err).message };
    }
  }
  return o;
}

const COMMANDS = new Set(['serve', 'share', 'try', 'list', 'check', 'remove', 'help']);

/**
 * @param {string[]} argv
 * @returns {Promise<number | null>}
 */
export async function main(argv) {
  const parsed = parseArgs(argv);
  const ui = makeUi();
  if ('error' in parsed) {
    ui.line(`toolplug: ${parsed.error}. See toolplug --help`);
    return 2;
  }
  const o = parsed;
  if (o.version) {
    process.stdout.write(VERSION + '\n');
    return 0;
  }
  let [cmd, ...rest] = o.positional;
  if (o.help || cmd === 'help') {
    process.stdout.write(HELP);
    return 0;
  }
  if (!cmd) {
    process.stdout.write(HELP);
    const found = installedApps(currentEnv());
    process.stdout.write(`\nFound on this computer: ${found.length ? found.map((a) => a.label).join(', ') : 'none of these apps'}\n`);
    return 0;
  }
  if (!COMMANDS.has(cmd)) {
    rest = [cmd, ...rest];
    cmd = 'connect';
  }
  switch (cmd) {
    case 'serve':
      if (!rest[0]) return usage(ui, 'toolplug serve <file or folder>');
      return serveCommand(rest[0], o);
    case 'connect':
      return connect(rest[0], o, ui);
    case 'share':
      if (!rest[0]) return usage(ui, 'toolplug share <file or folder>');
      return share(rest[0], o, ui);
    case 'try':
      if (!rest[0]) return usage(ui, 'toolplug try <file or folder> [tool] [name=value ...]');
      return tryTool(rest[0], rest[1], rest.slice(2), o, ui);
    case 'list':
      return list(o, ui);
    case 'check':
      return check(rest[0], o, ui);
    case 'remove':
      if (!rest[0]) return usage(ui, 'toolplug remove <name>   (toolplug list shows the names)');
      return remove(rest[0], o, ui);
  }
  return 2;
}

/**
 * @param {ReturnType<typeof makeUi>} ui
 * @param {string} text
 */
function usage(ui, text) {
  ui.line(`Usage: ${text}`);
  return 2;
}

/**
 * @param {import('./sources.js').Tool[]} tools
 */
function toolNames(tools, max = 6) {
  const names = tools.map((t) => t.name);
  return names.length > max ? names.slice(0, max).join(', ') + `, +${names.length - max} more` : names.join(', ');
}

// ---------------------------------------------------------------- connect

/**
 * @param {string} target
 * @param {Opts} o
 * @param {ReturnType<typeof makeUi>} ui
 */
async function connect(target, o, ui) {
  const c = classify(target);
  if ('error' in c) {
    ui.line(`toolplug: ${c.error}`);
    return 1;
  }
  const { color } = ui;
  const label = basename(c.path) + (c.kind === 'folder' ? '/' : '');
  ui.line(`${color.bold('toolplug')} ${VERSION} · ${label}`);
  ui.spin(`Reading ${label}`);
  let source;
  try {
    source = await loadSource(c.path, o);
  } catch (err) {
    ui.stop();
    ui.fail(`Read ${label}`, '');
    ui.line(indent(/** @type {any} */ (err).message));
    return 1;
  }
  ui.stop();
  if (!source.tools.length) {
    await source.close();
    ui.fail(`Read ${label}`, 'no tools: export a function (JavaScript) or define one at the top level (Python)');
    return 1;
  }
  ui.ok(`Read ${label}`, `${source.tools.length} tool${source.tools.length === 1 ? '' : 's'}: ${toolNames(source.tools)}`);
  const name = o.name || source.name;
  const entry = serveEntry(source, { write: o.write, hidden: o.hidden, env: o.env, home: currentEnv().home });
  await source.close();

  ui.spin('Starting it the way the apps will');
  const probe = await verifyEntry(entry, source);
  ui.stop();
  if (!probe.ok) {
    ui.fail('Start it', probe.message || 'it did not start');
    if (probe.detail) ui.line(indent(probe.detail));
    return 1;
  }
  ui.ok('Started it', `answered with ${probe.tools?.length} tool${probe.tools?.length === 1 ? '' : 's'} in ${(probe.ms / 1000).toFixed(1)}s`);

  const env = currentEnv();
  const { apps, unknown } = pickApps(env, o);
  for (const u of unknown) ui.warn(`Unknown app "${u}"`, `app ids: ${APPS.map((a) => a.id).join(', ')}`);
  if (!apps.length) {
    ui.line('');
    ui.line(`No supported AI app was found on this computer (${APPS.map((a) => a.label).join(', ')}).`);
    ui.line(`Add this to your app's MCP settings, under "mcpServers":`);
    ui.line(indent(`"${name}": ${JSON.stringify(entryFor(APPS[0], entry), null, 2)}`));
    ui.line(`For Claude on the web or ChatGPT: toolplug share ${target}`);
    return 1;
  }
  const plan = planConnect(apps, env, name, entry, source.path);
  const todo = plan.filter((p) => p.action === 'add' || p.action === 'replace');
  const manual = plan.filter((p) => p.action === 'manual');
  /** @type {Map<string, string[]>} */
  const taken = new Map();
  for (const p of plan) {
    if (p.action === 'taken') taken.set(p.message || '', [...(taken.get(p.message || '') || []), p.app.label]);
    if (p.action === 'error') ui.fail(p.app.label, p.message || '');
  }
  for (const [message, labels] of taken) ui.warn('Name in use', `${message} (${labels.join(', ')}); pick another with --name`);
  const showManual = () => {
    if (taken.size) return;
    for (const p of manual) {
      const [first, ...rest] = String(p.message).split('\n');
      ui.warn(p.app.label, first);
      ui.line(color.gray(`    ${p.file}`));
      ui.line(indent(rest.join('\n'), '    '));
    }
  };
  if (!todo.length) {
    const same = plan.filter((p) => p.action === 'same');
    if (same.length) ui.ok('Already connected', same.map((p) => p.app.label).join(', '));
    showManual();
    return plan.some((p) => p.action === 'taken' || p.action === 'error') ? 1 : 0;
  }
  if (o.dryRun) {
    ui.line('');
    ui.line(`Would ${todo.some((p) => p.action === 'replace') ? 'add or update' : 'add'} "${name}" in:`);
    for (const p of todo) ui.line(`  ${p.app.label.padEnd(16)} ${color.gray(p.file)}`);
    ui.line('');
    ui.line(`Entry: ${JSON.stringify(entry)}`);
    ui.line(color.gray('Nothing was changed (--dry-run).'));
    return 0;
  }
  if (process.stdin.isTTY && ui.tty && !o.yes) {
    ui.line('');
    const yes = await confirm(`  Connect "${name}" to ${todo.map((p) => p.app.label).join(', ')}? (Y/n) `);
    if (!yes) {
      ui.line('  Nothing was changed.');
      return 1;
    }
  }
  const done = applyConnect(plan, env, name, entry);
  let failed = false;
  for (const d of done) {
    if (d.action === 'add' || d.action === 'replace') {
      if (d.done) ui.ok(d.app.label, d.app.after ? `connected · ${d.app.after}` : 'connected');
      else {
        failed = true;
        ui.fail(d.app.label, d.message || '');
      }
    } else if (d.action === 'same') ui.ok(d.app.label, 'already connected');
  }
  showManual();
  ui.line('');
  const first = source.tools[0];
  ui.line(`  Ask your AI something that needs ${first.name === 'load_error' ? 'these tools' : `"${first.name}"`}, or: "What can the ${name} tools do?"`);
  ui.line(color.gray(`  For Claude on the web or ChatGPT: toolplug share ${target}`));
  ui.line(color.gray(`  Undo: toolplug remove ${name}`));
  return failed ? 1 : 0;
}

/** @param {string} s */
function indent(s, pad = '    ') {
  return String(s)
    .split(/\r?\n/)
    .map((l) => pad + l)
    .join('\n');
}

// ---------------------------------------------------------------- try

/**
 * @param {string} target
 * @param {string | undefined} toolName
 * @param {string[]} pairs
 * @param {Opts} o
 * @param {ReturnType<typeof makeUi>} ui
 */
async function tryTool(target, toolName, pairs, o, ui) {
  const c = classify(target);
  if ('error' in c) {
    ui.line(`toolplug: ${c.error}`);
    return 1;
  }
  let source;
  try {
    source = await loadSource(c.path, o);
  } catch (err) {
    ui.line(`toolplug: ${/** @type {any} */ (err).message}`);
    return 1;
  }
  try {
    if (!toolName) {
      process.stdout.write(`${source.tools.length} tool${source.tools.length === 1 ? '' : 's'} in ${basename(c.path)}\n\n`);
      for (const t of source.tools) {
        const props = t.inputSchema.properties || {};
        const req = new Set(t.inputSchema.required || []);
        const args = Object.entries(props)
          .map(([k, v]) => `${k}${req.has(k) ? '' : '?'}: ${/** @type {any} */ (v).enum ? /** @type {any} */ (v).enum.map((/** @type {any} */ x) => JSON.stringify(x)).join(' | ') : /** @type {any} */ (v).type || 'any'}`)
          .join(', ');
        process.stdout.write(`  ${t.name}(${args})\n`);
        if (t.description) process.stdout.write(`      ${t.description.split('\n')[0]}\n`);
      }
      process.stdout.write(`\nRun one: toolplug try ${target} ${source.tools[0]?.name || '<tool>'} name=value ...\n`);
      return 0;
    }
    const tool = source.tools.find((t) => t.name === toolName);
    if (!tool) {
      ui.line(`toolplug: no tool "${toolName}" in ${basename(c.path)}. Tools: ${toolNames(source.tools, 20)}`);
      return 1;
    }
    /** @type {Record<string, any>} */
    let args = {};
    if (pairs.length === 1 && pairs[0].trim().startsWith('{')) {
      try {
        args = JSON.parse(pairs[0]);
      } catch (err) {
        ui.line(`toolplug: the arguments are not valid JSON: ${/** @type {any} */ (err).message}`);
        return 2;
      }
    } else {
      const props = Object.keys(tool.inputSchema.properties || {});
      pairs.forEach((p, i) => {
        const eq = p.indexOf('=');
        if (eq > 0 && /^[\w$-]+$/.test(p.slice(0, eq))) args[p.slice(0, eq)] = p.slice(eq + 1);
        else if (props[i]) args[props[i]] = p; // positional, in parameter order
      });
    }
    const result = await tool.call(args);
    for (const part of result.content) {
      if (part.type === 'text') process.stdout.write(part.text + (part.text.endsWith('\n') ? '' : '\n'));
      else process.stdout.write(`[${part.type}${part.mimeType ? ' ' + part.mimeType : ''}]\n`);
    }
    return result.isError ? 1 : 0;
  } finally {
    await source.close();
  }
}

// ---------------------------------------------------------------- list / remove

/**
 * @param {Opts} o
 * @param {ReturnType<typeof makeUi>} ui
 */
function list(o, ui) {
  const env = currentEnv();
  const { plugged, errors } = listPlugged(env);
  if (o.json) {
    process.stdout.write(JSON.stringify(plugged.map((p) => ({ app: p.app.id, name: p.name, target: p.target, entry: p.entry })), null, 2) + '\n');
    return 0;
  }
  for (const e of errors) ui.fail(e.app.label, e.error);
  if (!plugged.length) {
    process.stdout.write('Nothing is plugged in yet. Start with: toolplug <file or folder>\n');
    return 0;
  }
  /** @type {Map<string, { target: string, apps: string[] }>} */
  const byName = new Map();
  for (const p of plugged) {
    const k = `${p.name}\u0000${p.target}`;
    if (!byName.has(k)) byName.set(k, { target: p.target, apps: [] });
    byName.get(k)?.apps.push(p.app.label);
  }
  for (const [k, v] of byName) {
    const name = k.split('\u0000')[0];
    process.stdout.write(`${name.padEnd(20)} ${v.target}\n${' '.repeat(21)}${v.apps.join(', ')}\n`);
  }
  return 0;
}

/**
 * @param {string} name
 * @param {Opts} o
 * @param {ReturnType<typeof makeUi>} ui
 */
function remove(name, o, ui) {
  const results = unplug(currentEnv(), name, { force: o.force, only: o.only });
  let any = false;
  let bad = false;
  for (const r of results) {
    if (r.status === 'removed') {
      any = true;
      ui.ok(r.app.label, `removed "${name}"`);
    } else if (r.status === 'not-ours') {
      bad = true;
      ui.warn(r.app.label, r.message || '');
    } else if (r.status === 'error') {
      bad = true;
      ui.fail(r.app.label, r.message || '');
    }
  }
  if (!any && !bad) ui.line(`"${name}" is not connected to any app. toolplug list shows what is.`);
  return bad ? 1 : 0;
}

// ---------------------------------------------------------------- check

/**
 * @param {string | undefined} name
 * @param {Opts} o
 * @param {ReturnType<typeof makeUi>} ui
 */
async function check(name, o, ui) {
  const env = currentEnv();
  const { color } = ui;
  if (!o.json) ui.spin('Starting each MCP server the way its app does');
  const results = await checkAll(env, { name, only: o.only, onProgress: (l) => ui.activity(l) });
  ui.stop();
  if (o.json) {
    process.stdout.write(
      JSON.stringify(
        results.map((r) => ({ app: r.app.id, file: r.file, error: r.error, servers: r.servers.map((s) => ({ name: s.name, status: s.status, mine: s.mine, tools: s.probe?.tools, problem: s.probe?.problem, message: s.message, detail: s.probe?.detail, notes: s.probe?.notes })) })),
        null,
        2,
      ) + '\n',
    );
    return results.some((r) => r.error || r.servers.some((s) => s.status === 'fail')) ? 1 : 0;
  }
  let okCount = 0;
  let failCount = 0;
  let other = 0;
  if (!results.length) {
    ui.line('No supported AI app was found on this computer.');
    return 0;
  }
  for (const r of results) {
    ui.line(`${color.bold(r.app.label)}  ${color.gray(r.file)}`);
    if (r.error) {
      failCount++;
      ui.line(`  ${color.red('✗')} ${r.error}`);
      continue;
    }
    if (!r.servers.length) {
      ui.line(color.gray(name ? `  no server named "${name}"` : '  no MCP servers'));
      continue;
    }
    for (const s of r.servers) {
      if (s.status === 'ok') {
        okCount++;
        const p = /** @type {import('./mcp.js').Probe} */ (s.probe);
        ui.line(`  ${color.green('✓')} ${s.name.padEnd(22)} ${color.gray(`${p.tools?.length ?? 0} tool${p.tools?.length === 1 ? '' : 's'} · ${(p.ms / 1000).toFixed(1)}s`)}`);
        for (const n of p.notes || []) ui.line(`    ${color.yellow('!')} ${n}`);
      } else if (s.status === 'fail') {
        failCount++;
        ui.line(`  ${color.red('✗')} ${s.name.padEnd(22)} ${s.message || ''}`);
        if (s.probe?.detail) ui.line(color.gray(indent(s.probe.detail, '      ')));
        const tip = s.probe ? advice(s.probe) : '';
        if (tip) ui.line(`      → ${tip}`);
      } else {
        other++;
        ui.line(`  ${color.gray('–')} ${s.name.padEnd(22)} ${color.gray(s.message || '')}`);
      }
    }
  }
  ui.line('');
  ui.line(`${okCount} working, ${failCount} broken${other ? `, ${other} not checked` : ''}`);
  return failCount ? 1 : 0;
}

// ---------------------------------------------------------------- share

/**
 * @param {string} target
 * @param {Opts} o
 * @param {ReturnType<typeof makeUi>} ui
 */
async function share(target, o, ui) {
  const c = classify(target);
  if ('error' in c) {
    ui.line(`toolplug: ${c.error}`);
    return 1;
  }
  const { color } = ui;
  const label = basename(c.path) + (c.kind === 'folder' ? '/' : '');
  ui.line(`${color.bold('toolplug share')} · ${label}`);
  const live = await liveTools(c.path, o);
  if (live.tools[0]?.name === 'load_error') {
    ui.fail(`Read ${label}`, '');
    ui.line(indent(live.tools[0].description));
    await live.close();
    return 1;
  }
  ui.ok(`Read ${label}`, `${live.tools.length} tool${live.tools.length === 1 ? '' : 's'}: ${toolNames(live.tools)}`);
  const secret = secretFor(c.path, currentEnv().home, o.newUrl);
  const path = `/${secret}/mcp`;
  const time = () => new Date().toTimeString().slice(0, 8);
  let server;
  try {
    server = await serveHttp({
      tools: () => live.tools,
      name: o.name || live.source?.name || 'toolplug',
      path,
      port: o.port,
      onCall: (name, args, ms, isError) => {
        const a = JSON.stringify(args);
        ui.line(`  ${color.gray(time())}  ${isError ? color.red(name) : color.cyan(name)} ${color.gray(a.length > 80 ? a.slice(0, 77) + '...' : a)}  ${color.gray(ms + 'ms')}`);
      },
    });
  } catch (err) {
    ui.fail('Local server', /** @type {any} */ (err).message);
    await live.close();
    return 1;
  }
  ui.ok('Local server', `http://127.0.0.1:${server.port}/…/mcp`);
  /** @type {import('./share.js').Tunnel | null} */
  let tunnel = null;
  let base = o.url ? o.url.replace(/\/+$/, '') : null;
  if (!base && o.tunnel !== 'none') {
    ui.spin('Opening a public HTTPS address');
    try {
      tunnel = await openTunnel(server.port, o.tunnel === 'ngrok' || o.tunnel === 'cloudflared' ? o.tunnel : 'auto');
      base = tunnel.url;
      ui.stop();
      ui.ok(`Tunnel (${tunnel.via})`, tunnel.url);
    } catch (err) {
      ui.stop();
      const msg = /** @type {any} */ (err).message;
      if (msg === 'no tunnel program found') {
        ui.warn('No tunnel', 'Claude and ChatGPT need a public HTTPS address. Install cloudflared (free, no account):');
        ui.line(`      ${tunnelHelp()}`);
        ui.line(`    then run this again. Or point your own HTTPS address at port ${server.port} and pass --url.`);
      } else ui.fail('Tunnel', msg);
    }
  }
  const stop = async () => {
    tunnel?.stop();
    await server.close();
    await live.close();
  };
  if (base) {
    const url = `${base}${path}`;
    ui.spin('Checking it from the internet');
    const reach = await waitReachable(url, o.url ? 15_000 : 45_000);
    ui.stop();
    if (reach?.ok) ui.ok('Reachable', `answered from the internet with ${reach.tools?.length} tool${reach.tools?.length === 1 ? '' : 's'}`);
    else ui.warn('Not reachable yet', `${reach?.message || 'no answer'}; the address may need a minute`);
    ui.line('');
    ui.line(`  ${color.bold('Address')} ${color.gray('(anyone with it can use these tools; keep it private)')}`);
    ui.line(`    ${color.cyan(url)}`);
    ui.line('');
    ui.line(`  ${color.bold('Claude')} ${color.gray('(claude.ai and the Claude apps; every plan, Free can add one)')}`);
    ui.line(`    Customize → Connectors → + Add → Add custom connector → paste the address → Sign-in method: No sign-in`);
    ui.line(`  ${color.bold('ChatGPT')} ${color.gray('(Business, Enterprise and Edu workspaces, on the web)')}`);
    ui.line(`    Plugins → + → Add custom MCP server → paste the address`);
    if (tunnel?.via === 'cloudflared') ui.line(color.gray(`  A quick tunnel gets a new address each time. For a fixed one, use your own domain and --url.`));
  } else {
    ui.line('');
    ui.line(`  Local address (this computer only): http://127.0.0.1:${server.port}${path}`);
  }
  ui.line('');
  ui.line(color.gray('  Waiting for calls. Ctrl+C to stop.'));
  await new Promise((res) => {
    process.once('SIGINT', res);
    process.once('SIGTERM', res);
  });
  ui.line('');
  ui.line('  Stopped. The address no longer works.');
  await stop();
  return 0;
}
