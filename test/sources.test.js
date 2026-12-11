import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readFileSync, existsSync, symlinkSync } from 'node:fs';
import { loadSource, classify, defaultName } from '../src/sources.js';
import { FIX, tempDir, write, testPython } from './helpers.js';

const text = (/** @type {any} */ r) => r.content[0].text;
const tool = (/** @type {any} */ s, /** @type {string} */ n) => s.tools.find((/** @type {any} */ t) => t.name === n);

test('classify and default names', () => {
  assert.equal(/** @type {any} */ (classify(join(FIX, 'js', 'tools.mjs'))).kind, 'js');
  assert.equal(/** @type {any} */ (classify(join(FIX, 'py', 'tools.py'))).kind, 'python');
  assert.equal(/** @type {any} */ (classify(join(FIX, 'folder'))).kind, 'folder');
  assert.match(/** @type {any} */ (classify(join(FIX, 'nope.js'))).error, /not found/);
  assert.match(/** @type {any} */ (classify(join(FIX, 'folder', 'a.txt'))).error, /reads \.js/);
  assert.equal(defaultName('/x/weather.js', 'js'), 'weather');
  assert.equal(defaultName('/x/my-project/index.js', 'js'), 'my-project', 'generic file names use the folder name');
  assert.equal(defaultName('/x/my notes', 'folder'), 'my-notes');
});

test('JavaScript: exported functions become tools; the rest is skipped', async () => {
  const s = await loadSource(join(FIX, 'js', 'tools.mjs'));
  assert.deepEqual(s.tools.map((t) => t.name).sort(), ['add', 'fails', 'image', 'shout', 'weather']);
  assert.equal(tool(s, 'add').description, 'Add two numbers.');
  assert.equal(text(await tool(s, 'add').call({ a: 2, b: '3' })), '5', 'text arguments are turned into numbers');
  const w = await tool(s, 'weather').call({ city: 'Seoul' });
  assert.deepEqual(JSON.parse(text(w)), { city: 'Seoul', units: 'metric', temp: 21 });
  assert.equal(tool(s, 'weather').inputSchema.required[0], 'city');
});

test('JavaScript: errors come back as tool errors, not crashes', async () => {
  const s = await loadSource(join(FIX, 'js', 'tools.mjs'));
  const r = await tool(s, 'fails').call({});
  assert.equal(r.isError, true);
  assert.equal(text(r), 'Error: this always fails');
});

test('JavaScript: { content: [...] } is passed through (images)', async () => {
  const s = await loadSource(join(FIX, 'js', 'tools.mjs'));
  const r = await tool(s, 'image').call({});
  assert.equal(r.content[0].type, 'image');
});

test('CommonJS module.exports', async () => {
  const s = await loadSource(join(FIX, 'js', 'cjs-tools.cjs'));
  assert.deepEqual(s.tools.map((t) => t.name), ['hello']);
  assert.equal(text(await s.tools[0].call({})), 'hello world');
  assert.equal(s.tools[0].description, 'Say hello.');
});

test('export default { ... }', async () => {
  const s = await loadSource(join(FIX, 'js', 'default-object.mjs'));
  assert.deepEqual(s.tools.map((t) => t.name), ['times']);
  assert.equal(text(await s.tools[0].call({ a: 6, b: 7 })), '42');
});

test('TypeScript (Node.js 22.18 and newer)', { skip: !(/** @type {any} */ (process).features?.typescript) && 'this Node.js cannot run .ts files' }, async () => {
  const s = await loadSource(join(FIX, 'js', 'ts-tools.ts'));
  assert.equal(text(await tool(s, 'repeat').call({ word: 'hi', times: 3 })), 'hi hi hi');
  assert.equal(tool(s, 'repeat').inputSchema.properties.times.type, 'number');
  assert.deepEqual(tool(s, 'area').inputSchema.properties.kind.enum, ['circle', 'square']);
  assert.equal(text(await tool(s, 'area').call({ kind: 'square', size: 3 })), '9');
});

test('a file with a syntax error fails to load with a message', async () => {
  await assert.rejects(loadSource(join(FIX, 'js', 'broken.mjs')), /SyntaxError|Unexpected/);
});

test('.env next to the file is read without overriding real variables', async () => {
  const { dir, cleanup } = tempDir();
  try {
    write(join(dir, '.env'), 'TOOLPLUG_TEST_A=from-file\nTOOLPLUG_TEST_B=from-file\n');
    write(join(dir, 'env.mjs'), 'export function read() { return [process.env.TOOLPLUG_TEST_A, process.env.TOOLPLUG_TEST_B].join(","); }\n');
    process.env.TOOLPLUG_TEST_B = 'real';
    const s = await loadSource(join(dir, 'env.mjs'));
    assert.equal(text(await s.tools[0].call({})), 'from-file,real');
  } finally {
    delete process.env.TOOLPLUG_TEST_A;
    delete process.env.TOOLPLUG_TEST_B;
    cleanup();
  }
});

test('folder: list, read and search', async () => {
  const s = await loadSource(join(FIX, 'folder'));
  assert.deepEqual(s.tools.map((t) => t.name), ['list_files', 'read_file', 'search_files']);
  const list = text(await tool(s, 'list_files').call({}));
  assert.match(list, /a\.txt/);
  assert.match(list, /sub\//);
  assert.doesNotMatch(list, /private-notes/, 'hidden files are not listed');
  assert.equal(text(await tool(s, 'read_file').call({ path: 'a.txt' })).split('\n')[0], 'hello from a');
  const part = text(await tool(s, 'read_file').call({ path: 'a.txt', start_line: 2, max_lines: 1 }));
  assert.match(part, /lines 2–2 of/);
  const found = text(await tool(s, 'search_files').call({ query: 'NEEDLE' }));
  assert.match(found, /a\.txt:3: needle here/);
  assert.match(found, /sub\/b\.md:2: another needle/);
});

test('folder: nothing outside the folder, no hidden files, no binary files', async () => {
  const s = await loadSource(join(FIX, 'folder'));
  const read = tool(s, 'read_file');
  for (const p of ['../js/tools.mjs', '..\\js\\tools.mjs', '/etc/passwd', 'C:\\Windows\\win.ini', 'sub/../../js/tools.mjs']) {
    const r = await read.call({ path: p });
    assert.equal(r.isError, true, p);
  }
  const hidden = await read.call({ path: '.private-notes.txt' });
  assert.equal(hidden.isError, true);
  assert.match(text(hidden), /--hidden/);
  const bin = await read.call({ path: 'bin.dat' });
  assert.equal(bin.isError, true);
  assert.match(text(bin), /not a text file/);
  assert.equal(tool(s, 'write_file'), undefined, 'no write_file unless --write');
});

test('folder: --hidden shares dot-files', async () => {
  const s = await loadSource(join(FIX, 'folder'), { hidden: true });
  assert.equal(text(await tool(s, 'read_file').call({ path: '.private-notes.txt' })).trim(), 'SECRET=1');
});

test('folder: links that point outside are refused', async (t) => {
  const { dir, cleanup } = tempDir();
  const outside = tempDir();
  try {
    write(join(outside.dir, 'secret.txt'), 'outside');
    try {
      symlinkSync(join(outside.dir, 'secret.txt'), join(dir, 'link.txt'));
    } catch {
      t.skip('cannot make symbolic links here');
      return;
    }
    write(join(dir, 'inside.txt'), 'inside');
    const s = await loadSource(dir);
    const r = await tool(s, 'read_file').call({ path: 'link.txt' });
    assert.equal(r.isError, true);
    assert.match(text(r), /outside/);
    assert.match(text(await tool(s, 'search_files').call({ query: 'side' })), /^inside\.txt:1: inside$/, 'search does not follow the link');
    assert.match(text(await tool(s, 'list_files').call({})), /link\.txt {2}\(link, not followed\)/);
  } finally {
    cleanup();
    outside.cleanup();
  }
});

test('folder: --write adds write_file, inside the folder only', async () => {
  const { dir, cleanup } = tempDir();
  try {
    const s = await loadSource(dir, { write: true });
    const w = tool(s, 'write_file');
    assert.ok(w);
    assert.match(text(await w.call({ path: 'notes/new.md', content: '# hi\n' })), /Wrote notes\/new\.md/);
    assert.equal(readFileSync(join(dir, 'notes', 'new.md'), 'utf8'), '# hi\n');
    const out = await w.call({ path: '../escape.txt', content: 'x' });
    assert.equal(out.isError, true);
    assert.equal(existsSync(join(dir, '..', 'escape.txt')), false);
  } finally {
    cleanup();
  }
});

const PY = testPython();

test('Python: functions, types, docstrings, prints and errors', { skip: !PY && 'no Python 3.8+ found' }, async () => {
  const s = await loadSource(join(FIX, 'py', 'tools.py'), { python: /** @type {string} */ (PY) });
  try {
    assert.deepEqual(s.tools.map((t) => t.name), ['greet', 'stats', 'mode', 'later', 'boom']);
    const greet = tool(s, 'greet');
    assert.equal(greet.description, 'Greet someone.');
    assert.equal(greet.inputSchema.properties.name.description, 'Who to greet');
    assert.equal(greet.inputSchema.properties.excited.type, 'boolean');
    assert.deepEqual(greet.inputSchema.required, ['name']);
    assert.equal(text(await greet.call({ name: 'Ana', excited: true })), 'Hello, Ana!', 'print() does not get in the way');
    assert.deepEqual(tool(s, 'stats').inputSchema.properties.numbers, { type: 'array', items: { type: 'number' } });
    assert.deepEqual(JSON.parse(text(await tool(s, 'stats').call({ numbers: [1, 2, 3] }))), { count: 3, mean: 2 });
    assert.deepEqual(tool(s, 'mode').inputSchema.properties.kind.enum, ['a', 'b']);
    assert.equal(tool(s, 'mode').inputSchema.properties.kind.description, 'The mode');
    assert.deepEqual(tool(s, 'mode').inputSchema.required, ['kind']);
    assert.equal(text(await tool(s, 'later').call({ x: '21' })), '42');
    const boom = await tool(s, 'boom').call({});
    assert.equal(boom.isError, true);
    assert.equal(text(boom), 'ValueError: bad input');
  } finally {
    await s.close();
  }
});

test('Python: a file that fails to import says why', { skip: !PY && 'no Python 3.8+ found' }, async () => {
  await assert.rejects(loadSource(join(FIX, 'py', 'broken.py'), { python: /** @type {string} */ (PY) }), /this_module_does_not_exist_xyz/);
});

test('Python: a missing interpreter is reported', async () => {
  await assert.rejects(loadSource(join(FIX, 'py', 'tools.py'), { python: join(FIX, 'no-such-python') }), /cannot run Python/);
});

test('folder: a linked folder (junction on Windows) is not followed', async (t) => {
  const { dir, cleanup } = tempDir();
  const outside = tempDir();
  try {
    write(join(outside.dir, 'secret.txt'), 'top secret');
    write(join(dir, 'mine.txt'), 'mine');
    try {
      symlinkSync(outside.dir, join(dir, 'linked'), 'junction');
    } catch {
      t.skip('cannot make folder links here');
      return;
    }
    const s = await loadSource(dir);
    assert.match(text(await tool(s, 'search_files').call({ query: 'secret' })), /No matches/);
    const r = await tool(s, 'read_file').call({ path: 'linked/secret.txt' });
    assert.equal(r.isError, true);
    assert.match(text(r), /outside/);
    const l = await tool(s, 'list_files').call({ path: 'linked' });
    assert.equal(l.isError, true);
  } finally {
    cleanup();
    outside.cleanup();
  }
});
