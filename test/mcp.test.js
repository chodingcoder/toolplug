import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { ToolListChangedNotificationSchema } from '@modelcontextprotocol/sdk/types.js';
import { createHandler, serveHttp, PROTOCOL_VERSIONS } from '../src/mcp.js';
import { loadSource } from '../src/sources.js';
import { BIN, FIX, tempDir, write, testPython } from './helpers.js';

const fakeTools = () => [
  {
    name: 'echo',
    description: 'Echo',
    inputSchema: { type: 'object', properties: { s: { type: 'string' } } },
    async call(/** @type {any} */ a) {
      return { content: [{ type: 'text', text: String(a.s) }] };
    },
  },
];

test('initialize picks the client version when supported, else the newest', async () => {
  const h = createHandler({ tools: fakeTools, name: 'x' });
  const a = /** @type {any} */ (await h({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } }));
  assert.equal(a.result.protocolVersion, '2025-03-26');
  assert.equal(a.result.serverInfo.name, 'x');
  assert.deepEqual(a.result.capabilities, { tools: { listChanged: true } });
  const b = /** @type {any} */ (await h({ jsonrpc: '2.0', id: 2, method: 'initialize', params: { protocolVersion: '1999-01-01' } }));
  assert.equal(b.result.protocolVersion, PROTOCOL_VERSIONS[0]);
});

test('requests, notifications, errors and batches', async () => {
  const h = createHandler({ tools: fakeTools, name: 'x' });
  assert.equal(await h({ jsonrpc: '2.0', method: 'notifications/initialized' }), null);
  const list = /** @type {any} */ (await h({ jsonrpc: '2.0', id: 1, method: 'tools/list' }));
  assert.equal(list.result.tools[0].name, 'echo');
  assert.equal(list.result.tools[0].call, undefined);
  const call = /** @type {any} */ (await h({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'echo', arguments: { s: 'hi' } } }));
  assert.equal(call.result.content[0].text, 'hi');
  const unknown = /** @type {any} */ (await h({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'nope' } }));
  assert.equal(unknown.error.code, -32602);
  const missing = /** @type {any} */ (await h({ jsonrpc: '2.0', id: 4, method: 'sampling/whatever' }));
  assert.equal(missing.error.code, -32601);
  const bad = /** @type {any} */ (await h({ hello: 1 }));
  assert.equal(bad.error.code, -32600);
  const empty = /** @type {any} */ (await h({ jsonrpc: '2.0', id: 5, method: 'prompts/list' }));
  assert.deepEqual(empty.result, { prompts: [] });
  const batch = /** @type {any} */ (await h([{ jsonrpc: '2.0', id: 6, method: 'ping' }, { jsonrpc: '2.0', method: 'notifications/initialized' }]));
  assert.equal(batch.length, 1);
  assert.deepEqual(batch[0].result, {});
});

/**
 * @param {string} target
 * @param {string[]} [extra]
 */
async function connectStdio(target, extra = []) {
  const transport = new StdioClientTransport({ command: process.execPath, args: [BIN, 'serve', target, ...extra], stderr: 'pipe' });
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(transport);
  return client;
}

test('stdio: the official MCP client can list and call JavaScript tools', async () => {
  const client = await connectStdio(join(FIX, 'js', 'tools.mjs'));
  try {
    const { tools } = await client.listTools();
    assert.ok(tools.some((t) => t.name === 'add'));
    const r = /** @type {any} */ (await client.callTool({ name: 'add', arguments: { a: 1, b: 2 } }));
    assert.equal(r.content[0].text, '3');
    const e = /** @type {any} */ (await client.callTool({ name: 'fails', arguments: {} }));
    assert.equal(e.isError, true);
  } finally {
    await client.close();
  }
});

test('stdio: console.log in your code does not break the connection', async () => {
  const client = await connectStdio(join(FIX, 'js', 'logs.mjs'));
  try {
    const r = /** @type {any} */ (await client.callTool({ name: 'chatty', arguments: {} }));
    assert.equal(r.content[0].text, 'done');
  } finally {
    await client.close();
  }
});

test('stdio: a file that does not load still connects and explains the error', async () => {
  const client = await connectStdio(join(FIX, 'js', 'broken.mjs'));
  try {
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map((t) => t.name), ['load_error']);
    assert.match(tools[0].description || '', /could not load broken\.mjs/);
  } finally {
    await client.close();
  }
});

test('stdio: saving the file reloads the tools and tells the app', async () => {
  const { dir, cleanup } = tempDir();
  const file = join(dir, 'live.mjs');
  write(file, 'export function one() { return 1; }\n');
  const client = await connectStdio(file);
  try {
    assert.deepEqual((await client.listTools()).tools.map((t) => t.name), ['one']);
    const changed = new Promise((resolve) => client.setNotificationHandler(ToolListChangedNotificationSchema, () => resolve(true)));
    await new Promise((r) => setTimeout(r, 100));
    write(file, 'export function one() { return 1; }\nexport function two() { return 2; }\n');
    const got = await Promise.race([changed, new Promise((r) => setTimeout(() => r(false), 8000))]);
    assert.equal(got, true, 'tools/list_changed was sent');
    assert.deepEqual((await client.listTools()).tools.map((t) => t.name).sort(), ['one', 'two']);
    const r = /** @type {any} */ (await client.callTool({ name: 'two', arguments: {} }));
    assert.equal(r.content[0].text, '2');
  } finally {
    await client.close();
    cleanup();
  }
});

const PY = testPython();

test('stdio: Python tools through the official MCP client', { skip: !PY && 'no Python 3.8+ found' }, async () => {
  const client = await connectStdio(join(FIX, 'py', 'tools.py'), ['--python', /** @type {string} */ (PY)]);
  try {
    const r = /** @type {any} */ (await client.callTool({ name: 'greet', arguments: { name: 'Bo' } }));
    assert.equal(r.content[0].text, 'Hello, Bo.');
  } finally {
    await client.close();
  }
});

test('HTTP: the official MCP client works over Streamable HTTP; only the secret path answers', async () => {
  const source = await loadSource(join(FIX, 'js', 'tools.mjs'));
  const calls = [];
  const server = await serveHttp({ tools: () => source.tools, name: 'web', path: '/s3cret/mcp', onCall: (n) => calls.push(n) });
  const base = `http://127.0.0.1:${server.port}`;
  try {
    const client = new Client({ name: 'test', version: '1' });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/s3cret/mcp`)));
    const r = /** @type {any} */ (await client.callTool({ name: 'add', arguments: { a: 20, b: 22 } }));
    assert.equal(r.content[0].text, '42');
    await client.close();
    assert.deepEqual(calls, ['add']);
    assert.equal((await fetch(`${base}/guess/mcp`, { method: 'POST', body: '{}' })).status, 404);
    assert.equal((await fetch(`${base}/`, { method: 'POST', body: '{}' })).status, 404);
    assert.equal((await fetch(`${base}/s3cret/mcp`)).status, 405);
    const note = await fetch(`${base}/s3cret/mcp`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) });
    assert.equal(note.status, 202);
    const parse = await fetch(`${base}/s3cret/mcp`, { method: 'POST', body: '{not json' });
    assert.equal(parse.status, 400);
  } finally {
    await server.close();
  }
});
