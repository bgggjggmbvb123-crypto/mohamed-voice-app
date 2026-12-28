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
  assert.match(r.detail, /تجهيز التحكم/);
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
