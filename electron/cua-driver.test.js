'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const { createCuaDriver, cuaEnv, parseToolResult } = require('./cua-driver');

function fakeSpawn(calls) {
  return (bin, args, opts) => {
    calls.push({ bin, args, env: opts.env });
    const p = new EventEmitter();
    p.killed = false; p.kill = () => { p.killed = true; p.emit('exit'); };
    p.stderr = new EventEmitter();
    if (args[0] === 'serve') {
      const sock = args[args.indexOf('--socket') + 1];
      fs.writeFileSync(sock, '');
      p.stdout = new EventEmitter();
      return p;
    }
    p.stdout = new EventEmitter();
    p.stdin = { write: line => {
      const msg = JSON.parse(line);
      if (msg.method === 'initialize')
        setImmediate(() => p.stdout.emit('data',
          Buffer.from(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {} }) + '\n')));
      if (msg.method === 'tools/call') {
        const name = msg.params.name;
        let result = { structuredContent: { ok: true }, content: [{ type: 'text', text: 'done' }] };
        if (name === 'check_permissions') result = { structuredContent: {
          accessibility: true, screen_recording: true,
          source: { attribution: 'host', responsible_bundle_id: 'com.mohamed.voiceassistant' } },
          content: [] };
        if (name === 'get_desktop_state') result = { structuredContent:
          { screenshot_width: 1280, screenshot_height: 800 },
          content: [{ type: 'image', mimeType: 'image/png',
                      data: Buffer.from('png').toString('base64') }] };
        if (name === 'list_windows') result = { structuredContent: { windows: [] }, content: [] };
        setImmediate(() => p.stdout.emit('data',
          Buffer.from(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }) + '\n')));
      }
    } };
    return p;
  };
}
function makeDriver(calls) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cua-test-'));
  const bin = path.join(dir, 'cua-driver'); fs.writeFileSync(bin, 'x');
  return createCuaDriver({ binaryPath: bin,
    socketPath: path.join(dir, 'd.sock'), spawn: fakeSpawn(calls) });
}

test('env: embedded host identity + telemetry off', () => {
  const e = cuaEnv({});
  assert.equal(e.CUA_DRIVER_EMBEDDED, '1');
  assert.equal(e.CUA_DRIVER_HOST_BUNDLE_ID, 'com.mohamed.voiceassistant');
  assert.equal(e.CUA_DRIVER_RS_TELEMETRY_ENABLED, 'false');
  assert.equal(e.DO_NOT_TRACK, '1');
});
test('parseToolResult: image/structured/error', () => {
  assert.equal(parseToolResult({ isError: true, content: [{ type: 'text', text: 'no' }] }).ok, false);
  const r = parseToolResult({ structuredContent: { a: 1 },
    content: [{ type: 'image', data: 'AA==' }] });
  assert.equal(r.ok, true); assert.equal(r.image.data, 'AA==');
});
test('embedded spawn + permissions identity is host app', async () => {
  const calls = []; const d = makeDriver(calls);
  const p = await d.checkPermissions();
  assert.equal(p.ok, true); assert.equal(p.accessibility, true);
  assert.equal(p.identity, 'com.mohamed.voiceassistant');
  assert.equal(p.attribution, 'host');
  assert.deepEqual(calls[0].args.slice(0, 2), ['serve', '--embedded']);
  assert.ok(calls[1].args.includes('--legacy-mcp'));
  d.stop();
});
test('capture + click/type/key/scroll via driver tools', async () => {
  const calls = []; const d = makeDriver(calls);
  const shot = await d.capture(); assert.equal(shot.ok, true);
  assert.equal((await d.click(0.5, 0.5)).ok, true);
  assert.equal((await d.click(0, 0, { elementToken: 'tok1' })).via, 'ax');
  assert.equal((await d.type('يا هلا يا محمد')).ok, true);
  assert.equal((await d.key('cmd+l')).ok, true);
  assert.equal((await d.scroll('down', 3)).ok, true);
  assert.equal((await d.move(0.2, 0.2)).ok, true);
  d.stop();
});
test('missing binary is honest, never silent', async () => {
  const d = createCuaDriver({ binaryPath: '/nonexistent/cua-driver' });
  const s = await d.start();
  assert.equal(s.ok, false); assert.equal(s.error, 'cua_binary_missing');
});
