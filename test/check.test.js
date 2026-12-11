import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { probeStdio, probeHttp, serveHttp } from '../src/mcp.js';
import { checkAll, advice } from '../src/check.js';
import { loadSource } from '../src/sources.js';
import { BIN, FIX, tempDir, fakeHome, write } from './helpers.js';

const node = process.execPath;

test('probe: a working server lists its tools', async () => {
  const p = await probeStdio({ command: node, args: [BIN, 'serve', join(FIX, 'js', 'tools.mjs')] });
  assert.equal(p.ok, true);
  assert.ok(p.tools?.includes('add'));
});

test('probe: a server that exits shows its error output', async () => {
  const p = await probeStdio({ command: node, args: ['-e', 'console.error("Error: API_KEY is not set"); process.exit(3)'] });
  assert.equal(p.ok, false);
  assert.equal(p.problem, 'exited');
  assert.match(p.message || '', /exit code 3/);
  assert.match(p.detail || '', /API_KEY is not set/);
  assert.match(advice(p), /env/);
});

test('probe: a missing program', async () => {
  const p = await probeStdio({ command: 'toolplug-no-such-program-xyz', args: [] });
  assert.equal(p.problem, 'not-found');
  assert.match(p.detail || '', /full path/);
});

test('probe: text on stdout instead of MCP messages', async () => {
  const p = await probeStdio({ command: node, args: ['-e', 'console.log("Server running!"); setInterval(()=>{}, 1000)'], timeoutMs: 1500 });
  assert.equal(p.ok, false);
  assert.equal(p.problem, 'stdout-noise');
  assert.match(p.detail || '', /Server running!/);
});

test('probe: a server that never answers', async () => {
  const p = await probeStdio({ command: node, args: ['-e', 'setInterval(()=>{}, 1000)'], timeoutMs: 1200 });
  assert.equal(p.problem, 'timeout');
});

test('probe: env values from the config reach the server', async () => {
  const p = await probeStdio({ command: node, args: ['-e', 'if (process.env.NEEDED !== "yes") { console.error("NEEDED missing"); process.exit(1) } setInterval(()=>{},1000)'], env: { NEEDED: 'no' }, timeoutMs: 1500 });
  assert.equal(p.problem, 'exited');
});

test('probe over HTTP: working, refused, and sign-in needed', async () => {
  const source = await loadSource(join(FIX, 'js', 'tools.mjs'));
  const server = await serveHttp({ tools: () => source.tools, name: 'w', path: '/k/mcp' });
  const auth = createServer((_req, res) => res.writeHead(401).end()).listen(0, '127.0.0.1');
  await new Promise((r) => auth.once('listening', r));
  try {
    const good = await probeHttp({ url: `http://127.0.0.1:${server.port}/k/mcp` });
    assert.equal(good.ok, true);
    assert.ok(good.tools?.includes('add'));
    const port = /** @type {any} */ (auth.address()).port;
    const locked = await probeHttp({ url: `http://127.0.0.1:${port}/mcp` });
    assert.equal(locked.problem, 'auth');
    await new Promise((r) => auth.close(r));
    const gone = await probeHttp({ url: `http://127.0.0.1:${port}/mcp`, timeoutMs: 3000 });
    assert.equal(gone.ok, false);
    assert.equal(gone.problem, 'network');
  } finally {
    await server.close();
    if (auth.listening) auth.close();
  }
});

test('checkAll: every server in every app, switched-off ones skipped, same command started once', async () => {
  const { dir, cleanup } = tempDir();
  try {
    const { env, support } = fakeHome(dir, ['claude-desktop', 'cursor']);
    const good = { command: node, args: [BIN, 'serve', join(FIX, 'js', 'cjs-tools.cjs')] };
    write(
      join(support, 'Claude', 'claude_desktop_config.json'),
      JSON.stringify({
        mcpServers: {
          good,
          bad: { command: node, args: ['-e', 'process.exit(1)'] },
          off: { command: 'nothing', disabled: true },
        },
      }),
    );
    write(join(dir, '.cursor', 'mcp.json'), JSON.stringify({ mcpServers: { 'same-good': good } }));
    const seen = [];
    const results = await checkAll(env, { onProgress: (l) => seen.push(l) });
    const desktop = results.find((r) => r.app.id === 'claude-desktop');
    const status = Object.fromEntries((desktop?.servers || []).map((s) => [s.name, s.status]));
    assert.deepEqual(status, { good: 'ok', bad: 'fail', off: 'off' });
    assert.equal(results.find((r) => r.app.id === 'cursor')?.servers[0].status, 'ok');
    assert.equal(seen.length, 2, 'the same command is started once for both apps');
    const only = await checkAll(env, { name: 'bad' });
    assert.deepEqual(only.flatMap((r) => r.servers.map((s) => s.name)), ['bad']);
  } finally {
    cleanup();
  }
});

test('checkAll: a broken settings file is reported', async () => {
  const { dir, cleanup } = tempDir();
  try {
    const { env } = fakeHome(dir, ['cursor']);
    write(join(dir, '.cursor', 'mcp.json'), '{ "mcpServers": ');
    const results = await checkAll(env);
    assert.match(results[0].error || '', /not valid JSON/);
  } finally {
    cleanup();
  }
});

test('checkAll: a toolplug entry whose file is gone is reported as broken', async () => {
  const { dir, cleanup } = tempDir();
  try {
    const { env } = fakeHome(dir, ['cursor']);
    write(join(dir, '.cursor', 'mcp.json'), JSON.stringify({ mcpServers: { gone: { command: node, args: [BIN, 'serve', join(dir, 'moved-away.js')] } } }));
    const [cursor] = await checkAll(env);
    assert.equal(cursor.servers[0].status, 'fail');
    assert.match(cursor.servers[0].message || '', /could not load the file/);
  } finally {
    cleanup();
  }
});
