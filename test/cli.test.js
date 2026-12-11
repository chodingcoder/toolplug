import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readFileSync, existsSync, writeFileSync, chmodSync } from 'node:fs';
import { runCli, startCli, tempDir, fakeHome, write, FIX, ROOT } from './helpers.js';
import { parseArgs } from '../src/cli.js';
import { secretFor, openTunnel } from '../src/share.js';
import { probeHttp } from '../src/mcp.js';

const VERSION = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version;

test('--version and --help', () => {
  assert.equal(runCli(['--version']).stdout.trim(), VERSION);
  const help = runCli(['--help']);
  assert.equal(help.code, 0);
  assert.match(help.stdout, /toolplug <file or folder>/);
  assert.match(help.stdout, /toolplug share/);
});

test('no arguments: help and the apps found', () => {
  const { dir, cleanup } = tempDir();
  try {
    const { vars } = fakeHome(dir, ['cursor']);
    const r = runCli([], vars);
    assert.equal(r.code, 0);
    assert.match(r.stdout, /Found on this computer: Cursor/);
  } finally {
    cleanup();
  }
});

test('bad options are explained', () => {
  const r = runCli(['--nope']);
  assert.equal(r.code, 2);
  assert.match(r.stderr, /unknown option --nope/);
  assert.deepEqual(parseArgs(['x', '--env', 'A=1', '--env=B=2=3', '--only', 'cursor, codex']), {
    positional: ['x'],
    env: { A: '1', B: '2=3' },
    only: ['cursor', 'codex'],
  });
  assert.match(/** @type {any} */ (parseArgs(['--env', 'novalue'])).error, /KEY=value/);
  assert.match(/** @type {any} */ (parseArgs(['--name'])).error, /needs a value/);
});

test('try: lists tools, runs one with name=value or positional arguments, or JSON', () => {
  const list = runCli(['try', join(FIX, 'js', 'tools.mjs')]);
  assert.equal(list.code, 0);
  assert.match(list.stdout, /add\(a: number, b: number\)/);
  assert.match(list.stdout, /weather\(city: string, units\?: "metric" \| "imperial"\)/);
  assert.equal(runCli(['try', join(FIX, 'js', 'tools.mjs'), 'add', 'a=2', 'b=40']).stdout.trim(), '42');
  assert.equal(runCli(['try', join(FIX, 'js', 'tools.mjs'), 'add', '1', '2']).stdout.trim(), '3');
  assert.match(runCli(['try', join(FIX, 'js', 'tools.mjs'), 'weather', '{"city":"Busan"}']).stdout, /"city": "Busan"/);
  const failed = runCli(['try', join(FIX, 'js', 'tools.mjs'), 'fails']);
  assert.equal(failed.code, 1);
  assert.match(failed.stdout, /this always fails/);
  const missing = runCli(['try', join(FIX, 'js', 'tools.mjs'), 'nope']);
  assert.match(missing.stderr, /no tool "nope"/);
});

test('connect: reads, starts, and adds to every app found; list and remove', () => {
  const { dir, cleanup } = tempDir();
  try {
    const { env, vars, support } = fakeHome(dir, ['claude-desktop', 'claude-code', 'codex', 'cursor']);
    const target = join(FIX, 'js', 'tools.mjs');
    const r = runCli([target, '--yes', '--name', 'my-tools'], vars);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /Read tools\.mjs\s+5 tools/);
    assert.match(r.out, /Started it\s+answered with 5 tools/);
    for (const label of ['Claude Desktop', 'Claude Code', 'Codex', 'Cursor']) assert.match(r.out, new RegExp(`✓ ${label}\\s+connected`));
    const desktop = JSON.parse(readFileSync(join(support, 'Claude', 'claude_desktop_config.json'), 'utf8'));
    assert.deepEqual(desktop.mcpServers['my-tools'].args.slice(-2), ['serve', target]);
    assert.equal(desktop.mcpServers['my-tools'].command, process.execPath);
    assert.ok(JSON.parse(readFileSync(join(dir, '.claude.json'), 'utf8')).mcpServers['my-tools']);
    assert.match(readFileSync(join(dir, '.codex', 'config.toml'), 'utf8'), /\[mcp_servers\.my-tools\]/);
    assert.ok(env);

    const again = runCli([target, '--yes', '--name', 'my-tools'], vars);
    assert.match(again.out, /Already connected/);

    const list = runCli(['list'], vars);
    assert.match(list.stdout, /my-tools\s+.*tools\.mjs/);
    assert.match(list.stdout, /Claude Desktop, Claude Code, Codex, Cursor/);

    const removed = runCli(['remove', 'my-tools'], vars);
    assert.equal(removed.code, 0);
    assert.match(removed.out, /removed "my-tools"/);
    assert.match(runCli(['list'], vars).stdout, /Nothing is plugged in yet/);
  } finally {
    cleanup();
  }
});

test('connect: --dry-run changes nothing; --only picks apps', () => {
  const { dir, cleanup } = tempDir();
  try {
    const { vars } = fakeHome(dir, ['claude-desktop', 'cursor']);
    const r = runCli([join(FIX, 'folder'), '--dry-run', '--only', 'cursor'], vars);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /Would add "folder" in:\n\s+Cursor/);
    assert.doesNotMatch(r.out, /Claude Desktop/);
    assert.equal(existsSync(join(dir, '.cursor', 'mcp.json')), false);
  } finally {
    cleanup();
  }
});

test('connect: a file that does not load is not added anywhere', () => {
  const { dir, cleanup } = tempDir();
  try {
    const { vars } = fakeHome(dir, ['cursor']);
    const r = runCli([join(FIX, 'js', 'broken.mjs'), '--yes'], vars);
    assert.equal(r.code, 1);
    assert.match(r.out, /✗ Read broken\.mjs/);
    assert.equal(existsSync(join(dir, '.cursor', 'mcp.json')), false);
  } finally {
    cleanup();
  }
});

test('connect: no apps found prints what to add by hand', () => {
  const { dir, cleanup } = tempDir();
  try {
    const { vars } = fakeHome(dir, []);
    const r = runCli([join(FIX, 'js', 'cjs-tools.cjs'), '--yes'], vars);
    assert.equal(r.code, 1);
    assert.match(r.out, /No supported AI app was found/);
    assert.match(r.out, /"cjs-tools": \{/);
  } finally {
    cleanup();
  }
});

test('check: reports working and broken servers', () => {
  const { dir, cleanup } = tempDir();
  try {
    const { vars } = fakeHome(dir, ['cursor']);
    write(
      join(dir, '.cursor', 'mcp.json'),
      JSON.stringify({ mcpServers: { ok: { command: process.execPath, args: [join(ROOT, 'bin', 'toolplug.js'), 'serve', join(FIX, 'js', 'cjs-tools.cjs')] }, broken: { command: process.execPath, args: ['-e', 'console.error("boom"); process.exit(2)'] } } }),
    );
    const r = runCli(['check'], vars);
    assert.equal(r.code, 1);
    assert.match(r.out, /✓ ok\s+1 tool ·/);
    assert.match(r.out, /✗ broken\s+it stopped right away \(exit code 2\)/);
    assert.match(r.out, /boom/);
    assert.match(r.out, /1 working, 1 broken/);
    const json = JSON.parse(runCli(['check', '--json'], vars).stdout);
    assert.equal(json[0].servers.find((/** @type {any} */ s) => s.name === 'broken').problem, 'exited');
  } finally {
    cleanup();
  }
});

test('share: the secret is random, long, kept per file, and renewable', () => {
  const { dir, cleanup } = tempDir();
  try {
    const a = secretFor('/x/a.js', dir);
    const b = secretFor('/x/b.js', dir);
    assert.ok(a.length >= 30);
    assert.notEqual(a, b);
    assert.equal(secretFor('/x/a.js', dir), a);
    assert.notEqual(secretFor('/x/a.js', dir, true), a);
  } finally {
    cleanup();
  }
});

test('share: reads the address a tunnel program prints', async () => {
  const { dir, cleanup } = tempDir();
  try {
    // A stand-in for cloudflared that prints its usual banner and stays running.
    const script = join(dir, 'fake-cloudflared.js');
    writeFileSync(script, 'console.error("INF |  https://quiet-river-1234.trycloudflare.com  |"); setInterval(() => {}, 1000);\n');
    let exe;
    if (process.platform === 'win32') {
      exe = join(dir, 'cloudflared.cmd');
      writeFileSync(exe, `@"${process.execPath}" "${script}" %*\r\n`);
    } else {
      exe = join(dir, 'cloudflared');
      writeFileSync(exe, `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`);
      chmodSync(exe, 0o755);
    }
    const oldPath = process.env.PATH;
    process.env.PATH = dir + (process.platform === 'win32' ? ';' : ':') + oldPath;
    try {
      const t = await openTunnel(12345, 'cloudflared');
      assert.equal(t.url, 'https://quiet-river-1234.trycloudflare.com');
      assert.equal(t.via, 'cloudflared');
      t.stop();
    } finally {
      process.env.PATH = oldPath;
    }
  } finally {
    cleanup();
  }
});

test('share --tunnel none: serves the tools on this computer at a secret address', async () => {
  const { dir, cleanup } = tempDir();
  const { vars } = fakeHome(dir, []);
  const child = startCli(['share', join(FIX, 'js', 'tools.mjs'), '--tunnel', 'none'], vars);
  try {
    let out = '';
    const url = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`no address:\n${out}`)), 15_000);
      child.stderr.on('data', (d) => {
        out += d;
        const m = /(http:\/\/127\.0\.0\.1:\d+\/[\w-]+\/mcp)/.exec(out);
        if (m) {
          clearTimeout(timer);
          resolve(m[1]);
        }
      });
    });
    const p = await probeHttp({ url: /** @type {string} */ (url) });
    assert.equal(p.ok, true);
    assert.ok(p.tools?.includes('weather'));
    const secret = JSON.parse(readFileSync(join(dir, '.toolplug', 'share.json'), 'utf8'));
    assert.ok(Object.values(secret).some((s) => String(url).includes(String(s))));
  } finally {
    child.kill();
    cleanup();
  }
});
