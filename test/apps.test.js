import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readFileSync, readdirSync, existsSync, mkdirSync } from 'node:fs';
import { APPS, appById, installedApps, readServers, addServer, removeServer, toolplugTarget, readJsonFile, addTomlServer, removeTomlServer } from '../src/apps.js';
import { parseToml } from '../src/toml.js';
import { planConnect, applyConnect, unplug, listPlugged } from '../src/plug.js';
import { tempDir, fakeHome, write } from './helpers.js';

const ENTRY = { command: '/usr/bin/node', args: ['/opt/toolplug/bin/toolplug.js', 'serve', '/home/me/tools.js'] };

test('installed apps are found by their folders', () => {
  const { dir, cleanup } = tempDir();
  try {
    const { env } = fakeHome(dir, ['claude-desktop', 'cursor', 'gemini']);
    assert.deepEqual(installedApps(env).map((a) => a.id), ['claude-desktop', 'cursor', 'gemini']);
    assert.equal(appById('Claude Desktop')?.id, 'claude-desktop');
    assert.equal(appById('nope'), null);
  } finally {
    cleanup();
  }
});

test('JSON: adding keeps the other settings, the indentation and makes a backup', () => {
  const { dir, cleanup } = tempDir();
  try {
    const { env } = fakeHome(dir);
    const app = /** @type {any} */ (appById('claude-desktop'));
    const file = app.file(env);
    write(file, '{\n    "mcpServers": {\n        "other": { "command": "x" }\n    },\n    "theme": "dark"\n}\n');
    const r = /** @type {any} */ (addServer(app, env, 'tools', ENTRY));
    assert.equal(r.ok, true);
    const text = readFileSync(file, 'utf8');
    assert.match(text, /\n {4}"theme": "dark"/, 'four-space indentation is kept');
    const data = JSON.parse(text);
    assert.equal(data.theme, 'dark');
    assert.deepEqual(data.mcpServers.other, { command: 'x' });
    assert.deepEqual(data.mcpServers.tools, ENTRY);
    assert.ok(r.backup && existsSync(r.backup));
    assert.equal(readdirSync(join(dir, '.toolplug', 'backups')).length, 1);
    const again = /** @type {any} */ (addServer(app, env, 'tools', ENTRY));
    assert.equal(again.unchanged, true, 'the same entry twice changes nothing');
    assert.equal(readdirSync(join(dir, '.toolplug', 'backups')).length, 1);
  } finally {
    cleanup();
  }
});

test('JSON: a missing file is created; an empty one is fine', () => {
  const { dir, cleanup } = tempDir();
  try {
    const { env } = fakeHome(dir);
    const cursor = /** @type {any} */ (appById('cursor'));
    assert.equal(/** @type {any} */ (addServer(cursor, env, 'a', ENTRY)).ok, true);
    assert.deepEqual(JSON.parse(readFileSync(cursor.file(env), 'utf8')), { mcpServers: { a: ENTRY } });
    const gem = /** @type {any} */ (appById('gemini'));
    write(gem.file(env), '');
    assert.equal(/** @type {any} */ (addServer(gem, env, 'a', ENTRY)).ok, true);
  } finally {
    cleanup();
  }
});

test('JSON: a broken file is reported with its line and column, and left alone', () => {
  const { dir, cleanup } = tempDir();
  try {
    const { env } = fakeHome(dir);
    const app = /** @type {any} */ (appById('cursor'));
    write(app.file(env), '{\n  "mcpServers": {\n    "a": { "command": "x" },,\n  }\n}\n');
    const r = /** @type {any} */ (addServer(app, env, 'b', ENTRY));
    assert.equal(r.ok, false);
    assert.match(r.error, /not valid JSON \(line 3/);
    assert.match(readFileSync(app.file(env), 'utf8'), /,,/);
  } finally {
    cleanup();
  }
});

test('JSON with comments is read, but not rewritten', () => {
  const { dir, cleanup } = tempDir();
  try {
    const { env } = fakeHome(dir, ['vscode']);
    const app = /** @type {any} */ (appById('vscode'));
    write(app.file(env), '{\n  // mine\n  "servers": { "x": { "type": "stdio", "command": "y" }, },\n}\n');
    const read = /** @type {any} */ (readServers(app, env));
    assert.equal(read.ok, true);
    assert.equal(read.comments, true);
    assert.deepEqual(Object.keys(read.servers), ['x']);
    const r = /** @type {any} */ (addServer(app, env, 'b', ENTRY));
    assert.equal(r.ok, false);
    assert.match(r.error, /has comments/);
    assert.equal(readJsonFile(app.file(env)).ok, true);
    const plan = planConnect([app], env, 'b', ENTRY, '/home/me/tools.js');
    assert.equal(plan[0].action, 'manual');
    assert.match(plan[0].message || '', /"b": \{\n {2}"type": "stdio"/);
  } finally {
    cleanup();
  }
});

test('VS Code uses "servers" and "type": "stdio"', () => {
  const { dir, cleanup } = tempDir();
  try {
    const { env } = fakeHome(dir, ['vscode']);
    const app = /** @type {any} */ (appById('vscode'));
    addServer(app, env, 'a', ENTRY);
    const data = JSON.parse(readFileSync(app.file(env), 'utf8'));
    assert.deepEqual(data, { servers: { a: { type: 'stdio', ...ENTRY } } });
  } finally {
    cleanup();
  }
});

test('Codex TOML: add, replace and remove one table, keeping the rest', () => {
  const before = 'model = "gpt"\n\n[mcp_servers.keep]\ncommand = "keep"\n\n[mcp_servers.keep.env]\nA = "1"\n\n[mcp_servers.tools]\ncommand = "old"\n\n[mcp_servers.tools.env]\nB = "2"\n\n[profiles.fast]\nmodel = "x"\n';
  const winEntry = { command: 'C:\\Program Files\\nodejs\\node.exe', args: ['C:\\tools\\toolplug.js', 'serve', 'C:\\Users\\me\\내 도구.js'], env: { KEY: 'v"1' } };
  const after = addTomlServer(before, 'tools', winEntry);
  const data = parseToml(after);
  assert.equal(data.model, 'gpt');
  assert.deepEqual(data.mcp_servers.keep, { command: 'keep', env: { A: '1' } });
  assert.deepEqual(data.mcp_servers.tools, winEntry, 'old table and its sub-table are replaced; backslashes and quotes survive');
  assert.deepEqual(data.profiles, { fast: { model: 'x' } });
  const removed = removeTomlServer(after, 'tools');
  assert.equal(removed.removed, true);
  const left = parseToml(removed.text);
  assert.deepEqual(Object.keys(left.mcp_servers), ['keep']);
  assert.deepEqual(left.profiles, { fast: { model: 'x' } });
  assert.equal(removeTomlServer(removed.text, 'tools').removed, false);
});

test('Codex TOML through the app: names with dots are quoted', () => {
  const { dir, cleanup } = tempDir();
  try {
    const { env } = fakeHome(dir);
    const app = /** @type {any} */ (appById('codex'));
    write(app.file(env), '# my settings\nmodel = "o"\n');
    addServer(app, env, 'my.tools', ENTRY);
    const text = readFileSync(app.file(env), 'utf8');
    assert.match(text, /^# my settings/);
    assert.match(text, /\[mcp_servers\."my\.tools"\]/);
    assert.deepEqual(/** @type {any} */ (readServers(app, env)).servers['my.tools'], ENTRY);
    assert.equal(/** @type {any} */ (removeServer(app, env, 'my.tools')).removed, true);
    assert.deepEqual(/** @type {any} */ (readServers(app, env)).servers, {});
  } finally {
    cleanup();
  }
});

test('toolplug recognises only its own entries', () => {
  assert.equal(toolplugTarget(ENTRY), '/home/me/tools.js');
  assert.equal(toolplugTarget({ command: 'cmd', args: ['/c', 'npx', '-y', 'toolplug@0.1.0', 'serve', 'C:\\t.py'] }), 'C:\\t.py');
  assert.equal(toolplugTarget({ command: 'npx', args: ['-y', 'other-server', 'serve', 'x'] }), null);
  assert.equal(toolplugTarget({ url: 'https://x' }), null);
});

test('plan: add, same, replace, and names used by something else', () => {
  const { dir, cleanup } = tempDir();
  try {
    const { env } = fakeHome(dir);
    const apps = ['claude-desktop', 'cursor', 'codex'].map((id) => /** @type {any} */ (appById(id)));
    write(apps[1].file(env), JSON.stringify({ mcpServers: { tools: { command: 'npx', args: ['someone-else'] } } }));
    let plan = planConnect(apps, env, 'tools', ENTRY, '/home/me/tools.js');
    assert.deepEqual(plan.map((p) => p.action), ['add', 'taken', 'add']);
    applyConnect(plan, env, 'tools', ENTRY);
    plan = planConnect(apps, env, 'tools', ENTRY, '/home/me/tools.js');
    assert.deepEqual(plan.map((p) => p.action), ['same', 'taken', 'same']);
    plan = planConnect(apps, env, 'tools', { ...ENTRY, env: { A: '1' } }, '/home/me/tools.js');
    assert.deepEqual(plan.map((p) => p.action), ['replace', 'taken', 'replace']);
    plan = planConnect(apps, env, 'tools', ENTRY, '/home/me/other.js');
    assert.equal(plan[0].action, 'taken', 'same name, different file');
    assert.deepEqual(listPlugged(env).plugged.map((p) => p.app.id).sort(), ['claude-desktop', 'codex']);
  } finally {
    cleanup();
  }
});

test('unplug removes only toolplug entries unless forced', () => {
  const { dir, cleanup } = tempDir();
  try {
    const { env } = fakeHome(dir);
    const desktop = /** @type {any} */ (appById('claude-desktop'));
    const cursor = /** @type {any} */ (appById('cursor'));
    addServer(desktop, env, 'tools', ENTRY);
    write(cursor.file(env), JSON.stringify({ mcpServers: { tools: { command: 'npx', args: ['someone-else'] } } }));
    const r = unplug(env, 'tools');
    const by = Object.fromEntries(r.map((x) => [x.app.id, x.status]));
    assert.equal(by['claude-desktop'], 'removed');
    assert.equal(by.cursor, 'not-ours');
    assert.ok(JSON.parse(readFileSync(cursor.file(env), 'utf8')).mcpServers.tools);
    const forced = unplug(env, 'tools', { force: true });
    assert.equal(forced.find((x) => x.app.id === 'cursor')?.status, 'removed');
  } finally {
    cleanup();
  }
});

test('Claude Desktop from the Microsoft Store uses its package folder', { skip: process.platform !== 'win32' && 'Windows only' }, () => {
  const { dir, cleanup } = tempDir();
  try {
    const { env } = fakeHome(dir, []);
    const pkg = join(env.localAppData || '', 'Packages', 'Claude_pzs8sxrjxfjjc', 'LocalCache', 'Roaming', 'Claude');
    mkdirSync(pkg, { recursive: true });
    const app = /** @type {any} */ (appById('claude-desktop'));
    assert.equal(app.installed(env), true);
    assert.equal(app.file(env), join(pkg, 'claude_desktop_config.json'));
  } finally {
    cleanup();
  }
});

test('every app has a config path for every system', () => {
  for (const platform of ['win32', 'darwin', 'linux']) {
    const env = { home: '/h', platform, appData: 'C:\\A', localAppData: 'C:\\L' };
    for (const a of APPS) assert.ok(a.file(env), `${a.id} on ${platform}`);
  }
});
