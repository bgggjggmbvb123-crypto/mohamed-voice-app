'use strict';
/* Standalone tests for the fork bridge server (our code, no Opensky
   code runs). Run: node --test bridge.test.js */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createBridge } = require('./bridge');

function tmpDir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'osbf-')); }

async function start(over = {}) {
  const calls = [];
  const bridge = createBridge({
    userDataDir: tmpDir(), port: 0,
    dispatch: async text => { calls.push(['dispatch', text]); },
    stopTask: () => calls.push(['stop']),
    isBusy: () => false, isConfigured: () => true,
    ...over,
  });
  const { port } = await bridge.listen();
  const token = fs.readFileSync(bridge.tokenPath, 'utf8').trim();
  const req = (method, route, body, headers = {}) =>
    fetch(`http://127.0.0.1:${port}${route}`, {
      method,
      headers: { Authorization: 'Bearer ' + token,
                 'Content-Type': 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  return { bridge, calls, port, token, req };
}

test('token file created in userData with mode 0600, reused on restart', async () => {
  const dir = tmpDir();
  const b1 = createBridge({ userDataDir: dir, port: 0,
    dispatch: async () => {}, stopTask: () => {} });
  await b1.listen();
  assert.equal(path.basename(b1.tokenPath), 'bridge-token');
  assert.equal(fs.statSync(b1.tokenPath).mode & 0o777, 0o600);
  const t1 = fs.readFileSync(b1.tokenPath, 'utf8').trim();
  assert.ok(t1.length >= 64);
  await b1.close();
  const b2 = createBridge({ userDataDir: dir, port: 0,
    dispatch: async () => {}, stopTask: () => {} });
  await b2.listen();
  assert.equal(fs.readFileSync(b2.tokenPath, 'utf8').trim(), t1);
  await b2.close();
});

test('non-localhost host refused', () => {
  assert.throws(() => createBridge({ userDataDir: tmpDir(), host: '0.0.0.0',
    dispatch: async () => {}, stopTask: () => {} }), /127\.0\.0\.1/);
});

test('health requires token, reports busy/configured, no CORS header', async () => {
  const { bridge, req, port } = await start();
  try {
    const noAuth = await fetch(`http://127.0.0.1:${port}/health`);
    assert.equal(noAuth.status, 401);
    const bad = await req('GET', '/health', undefined,
      { Authorization: 'Bearer ' + 'b'.repeat(64) });
    assert.equal(bad.status, 401);
    const ok = await req('GET', '/health');
    assert.equal(ok.status, 200);
    const body = await ok.json();
    assert.equal(body.service, 'opensky-bridge');
    assert.equal(body.busy, false);
    assert.equal(body.configured, true);
    assert.equal(ok.headers.get('access-control-allow-origin'), null);
  } finally { await bridge.close(); }
});

test('browser Origin header rejected even with token (CSRF guard)', async () => {
  const { bridge, req } = await start();
  try {
    const r = await req('POST', '/task', { instruction: 'x' },
      { Origin: 'https://evil.example' });
    assert.equal(r.status, 403);
  } finally { await bridge.close(); }
});

test('task waits for notifyEnd(done) and returns summary', async () => {
  const { bridge, req, calls } = await start();
  try {
    const p = req('POST', '/task', { instruction: 'افتح النوتس' });
    await new Promise(r => setTimeout(r, 30));
    assert.deepEqual(calls, [['dispatch', 'افتح النوتس']]);
    bridge.notifyEnd('done', 'Wrote the note.');
    const r = await p;
    assert.equal(r.status, 200);
    const body = await r.json();
    assert.equal(body.ok, true);
    assert.equal(body.status, 'done');
    assert.equal(body.summary, 'Wrote the note.');
  } finally { await bridge.close(); }
});

test('second task while one active = 409; busy flag also 409', async () => {
  const { bridge, req } = await start();
  try {
    const p = req('POST', '/task', { instruction: 'first' });
    await new Promise(r => setTimeout(r, 30));
    const second = await req('POST', '/task', { instruction: 'second' });
    assert.equal(second.status, 409);
    assert.equal((await second.json()).error, 'busy');
    bridge.notifyEnd('done', 'ok');
    await p;
  } finally { await bridge.close(); }

  const busy = await start({ isBusy: () => true });
  try {
    const r = await busy.req('POST', '/task', { instruction: 'x' });
    assert.equal(r.status, 409);
  } finally { await busy.bridge.close(); }
});

test('not configured = 503, dispatch never called', async () => {
  const { bridge, req, calls } = await start({ isConfigured: () => false });
  try {
    const r = await req('POST', '/task', { instruction: 'x' });
    assert.equal(r.status, 503);
    assert.equal((await r.json()).error, 'not_configured');
    assert.equal(calls.length, 0);
  } finally { await bridge.close(); }
});

test('stop resolves pending task as stopped and calls stopTask', async () => {
  const { bridge, req, calls } = await start();
  try {
    const p = req('POST', '/task', { instruction: 'long' });
    await new Promise(r => setTimeout(r, 30));
    const s = await req('POST', '/stop', {});
    assert.equal(s.status, 200);
    const body = await (await p).json();
    assert.equal(body.status, 'stopped');
    assert.equal(body.ok, false);
    assert.ok(calls.some(c => c[0] === 'stop'));
  } finally { await bridge.close(); }
});

test('notice end = needs_approval with title+text summary, never ok', async () => {
  const { bridge, req } = await start();
  try {
    const p = req('POST', '/task', { instruction: 'send it' });
    await new Promise(r => setTimeout(r, 30));
    bridge.notifyEnd('notice', { title: 'Paused', text: 'Send this?' });
    const body = await (await p).json();
    assert.equal(body.ok, false);
    assert.equal(body.needs_approval, true);
    assert.match(body.summary, /Paused/);
    assert.match(body.summary, /Send this/);
  } finally { await bridge.close(); }
});

test('instruction caps: empty 400, >2000 chars 400, dispatch untouched', async () => {
  const { bridge, req, calls } = await start();
  try {
    assert.equal((await req('POST', '/task', { instruction: '  ' })).status, 400);
    assert.equal((await req('POST', '/task',
      { instruction: 'x'.repeat(2001) })).status, 400);
    assert.equal(calls.length, 0);
  } finally { await bridge.close(); }
});

test('dispatch throwing resolves task as error, no internals leaked', async () => {
  const { bridge, req } = await start({
    dispatch: async () => { throw new Error('secret path /Users/x/key'); } });
  try {
    const r = await req('POST', '/task', { instruction: 'x' });
    const body = await r.json();
    assert.equal(body.status, 'error');
    assert.ok(!JSON.stringify(body).includes('secret'));
  } finally { await bridge.close(); }
});

test('unknown route 404, wrong method 405', async () => {
  const { bridge, req } = await start();
  try {
    assert.equal((await req('GET', '/nope')).status, 404);
    assert.equal((await req('GET', '/task')).status, 405);
  } finally { await bridge.close(); }
});

/* ---- review fixes 2027-01-01: H1a, M5, M1/M2 ---- */
test('H1a stopTask throwing = 500 stop_failed, pending NOT settled', async () => {
  let failStop = true;
  const { bridge, req } = await start({
    stopTask: () => { if (failStop) throw new Error('boom'); } });
  try {
    let settled = false;
    const p = req('POST', '/task', { instruction: 'long' })
      .then(r => { settled = true; return r; });
    await new Promise(r => setTimeout(r, 30));
    const s = await req('POST', '/stop', {});
    assert.equal(s.status, 500);
    assert.equal((await s.json()).error, 'stop_failed');
    await new Promise(r => setTimeout(r, 30));
    assert.equal(settled, false, 'pending must survive a failed stop');
    assert.equal(bridge.isTaskActive(), true);
    failStop = false;
    const s2 = await req('POST', '/stop', {});
    assert.equal(s2.status, 200);
    assert.equal((await (await p).json()).status, 'stopped');
  } finally { await bridge.close(); }
});

test('M5 Host exact match: 127.0.0.1.evil.example and localhost.evil rejected', async () => {
  const http = require('http');
  const { bridge, port, token } = await start();
  const raw = host => new Promise(resolve => {
    const r = http.request({ host: '127.0.0.1', port, path: '/health',
      headers: { Authorization: 'Bearer ' + token, Host: host } },
      res => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
    r.on('error', () => resolve(0)); r.end();
  });
  try {
    assert.equal(await raw('127.0.0.1.evil.example'), 403);
    assert.equal(await raw('localhost.evil.example'), 403);
    assert.equal(await raw('127.0.0.1:' + port), 200);
    assert.equal(await raw('localhost:' + port), 200);
    assert.equal(await raw('127.0.0.1'), 200);
  } finally { await bridge.close(); }
});

test('M5 pending task times out server-side and frees the lock', async () => {
  const { bridge, req, calls } = await start({ taskTimeoutMs: 120 });
  try {
    const r = await req('POST', '/task', { instruction: 'hangs forever' });
    const body = await r.json();
    assert.equal(body.ok, false);
    assert.equal(body.status, 'error');
    assert.equal(bridge.isTaskActive(), false);
    assert.ok(calls.some(c => c[0] === 'stop'), 'timeout stops the hands');
    const p2 = req('POST', '/task', { instruction: 'next' });
    await new Promise(r2 => setTimeout(r2, 30));
    bridge.notifyEnd('done', 'ok');
    assert.equal((await (await p2).json()).status, 'done');
  } finally { await bridge.close(); }
});

test('M5 client disconnect stops task and frees the lock (no permanent busy)', async () => {
  const { bridge, req, port, token, calls } = await start();
  try {
    const ac = new AbortController();
    const p = fetch(`http://127.0.0.1:${port}/task`, { method: 'POST',
      headers: { Authorization: 'Bearer ' + token,
                 'Content-Type': 'application/json' },
      body: JSON.stringify({ instruction: 'long' }), signal: ac.signal })
      .catch(() => null);
    await new Promise(r => setTimeout(r, 40));
    assert.equal(bridge.isTaskActive(), true);
    ac.abort(); await p;
    await new Promise(r => setTimeout(r, 60));
    assert.equal(bridge.isTaskActive(), false);
    assert.ok(calls.some(c => c[0] === 'stop'), 'disconnect stops the hands');
    const p2 = req('POST', '/task', { instruction: 'next' });
    await new Promise(r => setTimeout(r, 30));
    bridge.notifyEnd('done', 'ok');
    assert.equal((await (await p2).json()).status, 'done');
  } finally { await bridge.close(); }
});

test('M1/M2 external end does not settle; stopped kind settles as stopped; reviewing in health', async () => {
  const { bridge, req } = await start();
  try {
    let settled = false;
    const p = req('POST', '/task', { instruction: 'long' })
      .then(r => { settled = true; return r; });
    await new Promise(r => setTimeout(r, 30));
    /* Numbers-hidden / bar-only ends are external: must not settle. */
    assert.equal(bridge.notifyEnd('note', 'Numbers hidden.',
      { external: true }), false);
    await new Promise(r => setTimeout(r, 20));
    assert.equal(settled, false);
    bridge.notifyReview(true);
    const h = await (await req('GET', '/health')).json();
    assert.equal(h.reviewing, true);
    bridge.notifyReview(false);
    /* Esc / bar stop attributable end: stopped, never ok-note. */
    assert.equal(bridge.notifyEnd('stopped', 'Stopped.'), true);
    const body = await (await p).json();
    assert.equal(body.status, 'stopped');
    assert.equal(body.ok, false);
  } finally { await bridge.close(); }
});
