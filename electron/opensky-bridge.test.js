'use strict';
/* Client tests against a fake local bridge server implementing the
   documented contract (see opensky-fork-patch/PATCH.md). No Opensky
   code runs here; the fake is written from the contract only. */
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createOpenskyBridge, defaultTokenPath, BRIDGE_PORT } =
  require('./opensky-bridge');

const TOKEN = 'a'.repeat(64);

function tokenFile(content = TOKEN) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'osb-'));
  const p = path.join(dir, 'bridge-token');
  if (content !== null) fs.writeFileSync(p, content, { mode: 0o600 });
  return p;
}

/* Fake bridge: handler(req,res,body) decides each route. */
async function fakeBridge(handler) {
  const seen = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', c => { body += c; });
    req.on('end', () => {
      seen.push({ method: req.method, url: req.url,
                  auth: req.headers.authorization, body });
      handler(req, res, body);
    });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  return { server, seen, port: server.address().port,
           close: () => new Promise(r => server.close(r)) };
}
const json = (res, code, obj) => {
  res.writeHead(code, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(obj));
};

test('default token path is Opensky userData on macOS; port documented', () => {
  assert.equal(defaultTokenPath('/Users/mohamed'),
    '/Users/mohamed/Library/Application Support/Opensky/bridge-token');
  assert.equal(BRIDGE_PORT, 17654);
});

test('non-localhost host is refused at construction', () => {
  assert.throws(() => createOpenskyBridge({ host: '0.0.0.0' }),
    /localhost/);
  assert.throws(() => createOpenskyBridge({ host: '192.168.1.5' }),
    /localhost/);
  assert.throws(() => createOpenskyBridge({ host: 'example.com' }),
    /localhost/);
});

test('health + task success: token sent as Bearer, result mapped', async () => {
  const fake = await fakeBridge((req, res) => {
    if (req.headers.authorization !== 'Bearer ' + TOKEN)
      return json(res, 401, { ok: false, error: 'unauthorized' });
    if (req.url === '/health')
      return json(res, 200, { ok: true, service: 'opensky-bridge',
                              version: 1, busy: false, configured: true });
    if (req.url === '/task')
      return json(res, 200, { ok: true, status: 'done',
                              summary: 'Opened Notes and wrote it.' });
    return json(res, 404, { ok: false, error: 'not_found' });
  });
  try {
    const b = createOpenskyBridge({ tokenPath: tokenFile(), port: fake.port });
    const h = await b.health();
    assert.equal(h.ok, true); assert.equal(h.configured, true);
    const r = await b.runTask('افتحي النوتس واكتبي اجتماع بكرة');
    assert.equal(r.ok, true); assert.equal(r.status, 'done');
    assert.match(r.summary, /Notes/);
    assert.equal(b.isRunning(), false);
    const task = fake.seen.find(s => s.url === '/task');
    assert.equal(JSON.parse(task.body).instruction,
      'افتحي النوتس واكتبي اجتماع بكرة');
  } finally { await fake.close(); }
});

test('missing token file = not installed (Arabic, honest), no request sent', async () => {
  const b = createOpenskyBridge({ tokenPath: tokenFile(null), port: 1 });
  const r = await b.runTask('اعملي حاجة');
  assert.equal(r.ok, false);
  assert.equal(r.error, 'opensky_not_installed');
  assert.match(r.detail, /مش متثبت|ما اتفتحش/);
});

test('connection refused = not running (Arabic)', async () => {
  const fake = await fakeBridge((req, res) => json(res, 200, { ok: true }));
  const port = fake.port;
  await fake.close();
  const b = createOpenskyBridge({ tokenPath: tokenFile(), port });
  const r = await b.runTask('اعملي حاجة');
  assert.equal(r.error, 'opensky_not_running');
  assert.match(r.detail, /مش شغال/);
});

test('401 = token wrong (Arabic), token never in result', async () => {
  const fake = await fakeBridge((req, res) =>
    json(res, 401, { ok: false, error: 'unauthorized' }));
  try {
    const b = createOpenskyBridge({ tokenPath: tokenFile(), port: fake.port });
    const r = await b.runTask('اعملي حاجة');
    assert.equal(r.error, 'opensky_token_invalid');
    assert.match(r.detail, /توكن/);
    assert.ok(!JSON.stringify(r).includes(TOKEN));
  } finally { await fake.close(); }
});

test('409 = busy (Arabic); 503 = no key configured in Opensky', async () => {
  let code = 409;
  const fake = await fakeBridge((req, res) =>
    json(res, code, { ok: false,
      error: code === 409 ? 'busy' : 'not_configured' }));
  try {
    const b = createOpenskyBridge({ tokenPath: tokenFile(), port: fake.port });
    const busy = await b.runTask('مهمة');
    assert.equal(busy.error, 'opensky_busy');
    assert.match(busy.detail, /مشغول/);
    code = 503;
    const nc = await b.runTask('مهمة');
    assert.equal(nc.error, 'opensky_not_configured');
    assert.match(nc.detail, /مفتاح/);
  } finally { await fake.close(); }
});

test('stop during task: POST /stop sent, task resolves stopped fast', async () => {
  const fake = await fakeBridge((req, res) => {
    if (req.url === '/task') return; // never answers
    if (req.url === '/stop') return json(res, 200, { ok: true, stopped: true });
    return json(res, 404, { ok: false });
  });
  try {
    const b = createOpenskyBridge({ tokenPath: tokenFile(), port: fake.port,
                                    taskTimeoutMs: 30000 });
    const started = Date.now();
    const p = b.runTask('مهمة طويلة');
    await new Promise(r => setTimeout(r, 30));
    assert.equal(b.isRunning(), true);
    const s = await b.stop();
    assert.equal(s.ok, true);
    const r = await p;
    assert.equal(r.stopped, true);
    assert.equal(r.error, 'stopped_by_mohamed');
    assert.ok(Date.now() - started < 5000, 'stop is immediate, not timeout');
    assert.ok(fake.seen.some(x => x.url === '/stop'));
    assert.equal(b.isRunning(), false);
  } finally { await fake.close(); }
});

test('timeout: honest Arabic error and best-effort stop sent', async () => {
  const fake = await fakeBridge((req, res) => {
    if (req.url === '/task') return; // hangs
    if (req.url === '/stop') return json(res, 200, { ok: true, stopped: true });
    return json(res, 404, { ok: false });
  });
  try {
    const b = createOpenskyBridge({ tokenPath: tokenFile(), port: fake.port,
                                    taskTimeoutMs: 120 });
    const r = await b.runTask('مهمة معلقة');
    assert.equal(r.error, 'opensky_timeout');
    assert.match(r.detail, /طوّلت|مهلة/);
    assert.ok(fake.seen.some(x => x.url === '/stop'),
      'timeout must try to stop the far side');
  } finally { await fake.close(); }
});

test('empty / oversized instruction refused locally, nothing sent', async () => {
  const fake = await fakeBridge((req, res) => json(res, 200, { ok: true }));
  try {
    const b = createOpenskyBridge({ tokenPath: tokenFile(), port: fake.port });
    assert.equal((await b.runTask('   ')).error, 'empty_instruction');
    assert.equal((await b.runTask('x'.repeat(2001))).error,
      'instruction_too_long');
    assert.equal(fake.seen.length, 0);
  } finally { await fake.close(); }
});

test('notice/paused result passes through as needs_approval, never ok', async () => {
  const fake = await fakeBridge((req, res) =>
    json(res, 200, { ok: false, status: 'notice', needs_approval: true,
                     summary: 'Paused — approve in Opensky?' }));
  try {
    const b = createOpenskyBridge({ tokenPath: tokenFile(), port: fake.port });
    const r = await b.runTask('ابعت الرسالة');
    assert.equal(r.ok, false);
    assert.equal(r.needs_approval, true);
    assert.match(r.detail, /Opensky|أوبن سكاي/);
  } finally { await fake.close(); }
});

/* ---- review fixes 2027-01-01: H1b, M4 health states ---- */
test('H1b token deleted mid-task: stop unconfirmed, wait NOT destroyed', async () => {
  let releaseTask;
  const fake = await fakeBridge((req, res) => {
    if (req.url === '/task')
      return new Promise(r => { releaseTask = () =>
        { json(res, 200, { ok: true, status: 'done', summary: 'finished' }); r(); }; });
    if (req.url === '/stop') return json(res, 200, { ok: true, stopped: true });
    return json(res, 404, { ok: false });
  });
  try {
    const tp = tokenFile();
    const b = createOpenskyBridge({ tokenPath: tp, port: fake.port });
    let taskSettled = false;
    const p = b.runTask('مهمة طويلة').then(r => { taskSettled = true; return r; });
    await new Promise(r => setTimeout(r, 40));
    fs.unlinkSync(tp); /* token wiped: stop cannot reach the bridge */
    const s = await b.stop();
    assert.equal(s.ok, false);
    assert.equal(s.stopped, false);
    assert.equal(s.error, 'stop_unconfirmed');
    assert.match(s.detail, /ما قدرتش أأكد الوقف/);
    assert.equal(fake.seen.filter(x => x.url === '/stop').length, 0);
    await new Promise(r => setTimeout(r, 40));
    assert.equal(taskSettled, false, 'wait must survive unconfirmed stop');
    releaseTask();
    const r = await p;
    assert.equal(r.status, 'done', 'real outcome, not a fake stopped');
  } finally { await fake.close(); }
});

test('H1b bridge not answering mid-task: stop unconfirmed, not ok', async () => {
  const fake = await fakeBridge((req, res) => {
    if (req.url === '/task') return; /* hang */
    if (req.url === '/stop') return json(res, 500,
      { ok: false, error: 'stop_failed' });
    return json(res, 404, { ok: false });
  });
  try {
    const b = createOpenskyBridge({ tokenPath: tokenFile(), port: fake.port,
      taskTimeoutMs: 400 });
    const p = b.runTask('مهمة');
    await new Promise(r => setTimeout(r, 40));
    const s = await b.stop();
    assert.equal(s.ok, false);
    assert.equal(s.error, 'stop_unconfirmed');
    const r = await p; /* client timeout fires; its stop also fails */
    assert.equal(r.ok, false);
    assert.doesNotMatch(r.detail || '', /بعتنا وقف/,
      'timeout text must not claim a stop was sent when it failed');
    assert.match(r.detail || '', /ما قدرتش أأكد الوقف/);
  } finally { await fake.close(); }
});

test('H1b confirmed stop still cuts the wait and reports stopped', async () => {
  const fake = await fakeBridge((req, res) => {
    if (req.url === '/task') return; /* hang until destroyed */
    if (req.url === '/stop') return json(res, 200, { ok: true, stopped: true });
    return json(res, 404, { ok: false });
  });
  try {
    const b = createOpenskyBridge({ tokenPath: tokenFile(), port: fake.port });
    const p = b.runTask('مهمة');
    await new Promise(r => setTimeout(r, 40));
    const s = await b.stop();
    assert.equal(s.ok, true); assert.equal(s.stopped, true);
    const r = await p;
    assert.equal(r.stopped, true);
  } finally { await fake.close(); }
});

test('M4 health states explicit: not_installed/not_running/not_configured/ready', async () => {
  const noTok = createOpenskyBridge({ tokenPath: tokenFile(null), port: 1 });
  assert.equal((await noTok.health()).state, 'not_installed');
  const down = createOpenskyBridge({ tokenPath: tokenFile(), port: 1 });
  const hd = await down.health();
  assert.equal(hd.ok, false); assert.equal(hd.state, 'not_running');
  const fake = await fakeBridge((req, res) => {
    if (req.url === '/health') return json(res, 200,
      { ok: true, busy: false, configured: false, version: 1 });
    return json(res, 404, { ok: false });
  });
  try {
    const b = createOpenskyBridge({ tokenPath: tokenFile(), port: fake.port });
    const h = await b.health();
    assert.equal(h.state, 'not_configured');
  } finally { await fake.close(); }
  const fake2 = await fakeBridge((req, res) => {
    if (req.url === '/health') return json(res, 200,
      { ok: true, busy: false, configured: true, version: 1, reviewing: true });
    return json(res, 404, { ok: false });
  });
  try {
    const b = createOpenskyBridge({ tokenPath: tokenFile(), port: fake2.port });
    const h = await b.health();
    assert.equal(h.ok, true); assert.equal(h.state, 'ready');
    assert.equal(h.reviewing, true);
  } finally { await fake2.close(); }
});
