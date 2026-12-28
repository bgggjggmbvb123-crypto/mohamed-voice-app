'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createHammerspoonBridge, luaModule } = require('./hammerspoon');
const { isScreenCommand } = require('./command-router');

function tmp() { return fs.mkdtempSync(path.join(os.tmpdir(), 'hs-test-')); }

test('lua module: localhost only, token required, all actions present', () => {
  const lua = luaModule('abc123');
  assert.match(lua, /setInterface\("localhost"\)/);
  assert.match(lua, /req\.token ~= TOKEN/);
  for (const a of ['ping', 'screenshot', 'move', 'click', 'drag', 'scroll', 'type', 'key', 'cursor'])
    assert.match(lua, new RegExp('actions\\.' + a));
  assert.match(lua, /hs\.accessibilityState\(\)/);
  assert.match(lua, /keyStrokes/);
});

test('installConfig merges, backs up, never clobbers', () => {
  const home = tmp(), ud = tmp();
  fs.mkdirSync(path.join(home, '.hammerspoon'), { recursive: true });
  fs.writeFileSync(path.join(home, '.hammerspoon', 'init.lua'), '-- his own config\n');
  const b = createHammerspoonBridge({ homeDir: home, userDataDir: ud });
  b.installConfig(); b.installConfig();
  const init = fs.readFileSync(path.join(home, '.hammerspoon', 'init.lua'), 'utf8');
  assert.match(init, /his own config/);
  assert.strictEqual((init.match(/require\("mohamed-voice"\)/g) || []).length, 1);
  assert.ok(fs.existsSync(path.join(home, '.hammerspoon', 'init.lua.bak-mohamed-voice')));
  const mod = fs.readFileSync(path.join(home, '.hammerspoon', 'mohamed-voice.lua'), 'utf8');
  assert.match(mod, /TOKEN = "[a-f0-9]{48}"/);
});

test('bridge call sends token to 127.0.0.1 only', async () => {
  const home = tmp(), ud = tmp();
  let seen = null;
  const b = createHammerspoonBridge({ homeDir: home, userDataDir: ud,
    screenSize: () => ({ x: 0, y: 0, width: 1000, height: 500 }),
    fetch: async (url, opts) => { seen = { url, body: JSON.parse(opts.body) };
      return { json: async () => ({ ok: true, cursor: { x: 500, y: 250 } }) }; } });
  const r = await b.click(0.5, 0.5);
  assert.ok(r.ok);
  assert.match(seen.url, /^http:\/\/127\.0\.0\.1:27391\//);
  assert.match(seen.body.token, /^[a-f0-9]{48}$/);
  assert.deepStrictEqual([seen.body.args.x, seen.body.args.y], [500, 250]);
});

test('not running = honest Arabic blocker, never silent ok', async () => {
  const b = createHammerspoonBridge({ homeDir: tmp(), userDataDir: tmp(),
    fetch: async () => { throw new Error('ECONNREFUSED'); } });
  const r = await b.type('يا هلا يا محمد');
  assert.strictEqual(r.ok, false);
  assert.match(r.detail, /ECONNREFUSED|طلب type/);
});

test('key combos map to Hammerspoon mods/keys', async () => {
  let body = null;
  const b = createHammerspoonBridge({ homeDir: tmp(), userDataDir: tmp(),
    fetch: async (u, o) => { body = JSON.parse(o.body);
      return { json: async () => ({ ok: true }) }; } });
  await b.key('cmd+s');
  assert.deepStrictEqual(body.args, { mods: ['cmd'], key: 's' });
  await b.key('enter');
  assert.deepStrictEqual(body.args, { mods: [], key: 'return' });
});

test('deterministic intercept: his phrasings route to control, chat does not', () => {
  for (const s of ['افتحي حاجه واعملي تاسك', 'افتحي النوتس واكتبي يا هلا يا محمد',
                   'دوسي على زرار البحث', 'روحي على المتصفح وابحثي عن الطقس',
                   'تحكمي في الشاشة واعملي اللي قولتلك عليه', 'اكتبي في الصفحة دي اسم محمد'])
    assert.ok(isScreenCommand(s), s);
  for (const s of ['ازيك عاملة ايه', 'شغلي أغنية هادية على مزاجك', 'فاكرة انا بحب ايه'])
    assert.ok(!isScreenCommand(s), s);
});

/* v2.5.0 regression: preflight names the exact missing leg */
function bridgeWith(handler) {
  return createHammerspoonBridge({ homeDir: tmp(), userDataDir: tmp(), installed: true,
    fetch: async (u, o) => ({ json: async () => handler(JSON.parse(o.body)) }) });
}
test('preflight: accessibility false = stale grant named, pane=accessibility', async () => {
  const b = bridgeWith(req => req.action === 'ping'
    ? { ok: true, accessibility: false }
    : { ok: true, base64: 'x'.repeat(9000) });
  // hammerspoonInstalled checks /Applications; stub via status path:
  const pf = await b.preflight();
  assert.strictEqual(pf.ok, false);
  assert.strictEqual(pf.missing, 'accessibility');
  assert.strictEqual(pf.pane, 'accessibility');
  assert.strictEqual(pf.staleGrant, true);
  assert.match(pf.detail, /Accessibility/);
});
test('preflight: tiny screenshot is not Screen Recording proof', async () => {
  const b = bridgeWith(req => req.action === 'ping'
    ? { ok: true, accessibility: true }
    : { ok: true, base64: 'tiny' });
  const pf = await b.preflight();
  assert.strictEqual(pf.ok, false);
  assert.strictEqual(pf.missing, 'screen');
  assert.match(pf.detail, /Screen & System Audio Recording/);
});
test('preflight: all legs real = ok', async () => {
  const b = bridgeWith(req => req.action === 'ping'
    ? { ok: true, accessibility: true }
    : { ok: true, base64: 'x'.repeat(9000) });
  const pf = await b.preflight();
  assert.strictEqual(pf.ok, true);
  assert.strictEqual(pf.missing, null);
});

/* v2.5.1 regression: permission ON but screenshot leg failed (SideScreen) */
test('lua screenshot tries every screen, JPEG, diagnostics', () => {
  const lua = luaModule('abc123');
  assert.match(lua, /primaryScreen\(\)/);
  assert.match(lua, /allScreens\(\)/);
  assert.match(lua, /bitmapRepresentation/);
  assert.match(lua, /encodeAsURLString\(false, "JPEG"\)/);
  assert.match(lua, /screens = diag/);
  assert.doesNotMatch(lua, /local screen = hs\.screen\.mainScreen\(\)\n  local img/);
});
test('lua move retries and reports target vs cursor', () => {
  const lua = luaModule('abc123');
  assert.match(lua, /for attempt = 1, 3/);
  assert.match(lua, /المؤشر ما وصلش/);
});
test('preflight surfaces exact lua screenshot error, not permission claim', async () => {
  const b = bridgeWith(req => req.action === 'ping'
    ? { ok: true, accessibility: true }
    : { ok: false, error: 'screenshot_failed',
        detail: 'تصوير الشاشة فشل على كل الشاشات (SideScreen: snapshot رجع فاضي)',
        screens: [{ name: 'SideScreen', bytes: 0, error: 'snapshot رجع فاضي' }] });
  const pf = await b.preflight();
  assert.strictEqual(pf.missing, 'screen');
  assert.match(pf.shotDetail, /SideScreen/);
  assert.match(pf.detail, /السبب بالظبط/);
  assert.match(pf.detail, /ما تعيدش الإذن/);
});
test('preflight tiny image reports byte count and screen diag', async () => {
  const b = bridgeWith(req => req.action === 'ping'
    ? { ok: true, accessibility: true }
    : { ok: true, base64: 'x'.repeat(900), screenName: 'SideScreen',
        screens: [{ name: 'SideScreen', w: 1024, h: 768, bytes: 900 }] });
  const pf = await b.preflight();
  assert.strictEqual(pf.screenRecording, false);
  assert.match(pf.shotDetail, /900 حرف/);
  assert.match(pf.shotDetail, /SideScreen 1024×768/);
});

/* v2.5.2 regression: screenshot ok, move leg generic «مش شغال» */
test('lua move uses canonical setter with fallback + exact lua error', () => {
  const lua = luaModule('abc123');
  assert.match(lua, /hs\.mouse\.setAbsolutePosition/);
  assert.match(lua, /غلط Lua/);
  assert.match(lua, /cursor_not_moved/);
});
test('transport failure names action + cause, never generic', async () => {
  const b = createHammerspoonBridge({ homeDir: tmp(), userDataDir: tmp(),
    fetch: async () => { const e = new Error('fetch failed');
      e.cause = { code: 'ECONNRESET' }; throw e; } });
  const r = await b.type('يا هلا');
  assert.strictEqual(r.error, 'bridge_transport');
  assert.match(r.detail, /طلب type ما وصلش/);
  assert.match(r.detail, /ECONNRESET/);
  assert.doesNotMatch(r.detail, /مش شغال أو إعداد التحكم مش متثبت/);
});
test('move retries transport failure then succeeds', async () => {
  let n = 0;
  const b = createHammerspoonBridge({ homeDir: tmp(), userDataDir: tmp(),
    screenSize: () => ({ x: 0, y: 0, width: 1000, height: 500 }),
    fetch: async () => { n++; if (n < 3) throw new Error('ECONNRESET');
      return { json: async () => ({ ok: true, cursor: { x: 500, y: 250 } }) }; } });
  const r = await b.move(0.5, 0.5);
  assert.ok(r.ok); assert.strictEqual(n, 3);
});

/* v2.5.3 regression: bridge died after huge screenshot, move ECONNREFUSED */
test('lua server retained in global, old instance stopped, start retried', () => {
  const lua = luaModule('abc123');
  assert.match(lua, /_G\.mohamedVoiceServer = server/);
  assert.match(lua, /_G\.mohamedVoiceServer:stop\(\)/);
  assert.match(lua, /startServer\(\)/);
  assert.match(lua, /hs\.timer\.doAfter\(0\.5, startServer\)/);
  assert.match(lua, /server:isRunning\(\)/);
});
test('lua screenshot default 640 capped 1280, body capped ~120k', () => {
  const lua = luaModule('abc123');
  assert.match(lua, /math\.min\(1280, tonumber\(a\.width\) or 640\)/);
  assert.match(lua, /#b64 > 120000/);
});
test('capture defaults 1024 and caps requested width at 1280', async () => {
  const widths = [];
  const b = createHammerspoonBridge({ homeDir: tmp(), userDataDir: tmp(), installed: true,
    fetch: async (u, o) => { widths.push(JSON.parse(o.body).args.width);
      return { json: async () => ({ ok: true, base64: 'x'.repeat(9000) }) }; } });
  await b.capture(); await b.capture(4000); await b.capture(640);
  assert.deepStrictEqual(widths, [1024, 1280, 640]);
});
test('move survives ECONNREFUSED window: succeeds on 5th attempt', async () => {
  let n = 0;
  const b = createHammerspoonBridge({ homeDir: tmp(), userDataDir: tmp(),
    screenSize: () => ({ x: 0, y: 0, width: 1000, height: 500 }),
    fetch: async () => { n++; if (n < 5) { const e = new Error('fetch failed');
        e.cause = { code: 'ECONNREFUSED' }; throw e; }
      return { json: async () => ({ ok: true, cursor: { x: 500, y: 250 } }) }; } });
  const r = await b.move(0.5, 0.5);
  assert.ok(r.ok); assert.strictEqual(n, 5); assert.strictEqual(r.attempts, 5);
});
test('move still names ECONNREFUSED exactly after all retries', async () => {
  let n = 0;
  const b = createHammerspoonBridge({ homeDir: tmp(), userDataDir: tmp(),
    screenSize: () => ({ x: 0, y: 0, width: 1000, height: 500 }),
    fetch: async () => { n++; const e = new Error('fetch failed');
      e.cause = { code: 'ECONNREFUSED' }; throw e; } });
  const r = await b.move(0.5, 0.5);
  assert.strictEqual(r.ok, false); assert.strictEqual(n, 5);
  assert.match(r.detail, /طلب move ما وصلش Hammerspoon \(ECONNREFUSED\)/);
  assert.doesNotMatch(r.detail, /إذن|مش مفعّل/);
});
