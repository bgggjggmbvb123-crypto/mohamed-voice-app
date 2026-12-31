'use strict';
/* v2.6.0 Opensky-style semantic touch layer, reimplemented on
   Hammerspoon's stable identity. Written test-first: token clicks,
   sensitive type/key gates, abortable vision, task deadline,
   unchanged-screen guard, Lua AX snapshot/press contract, capture
   tree. No real Mac, no secrets, all deps mocked. */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createScreenAgent } = require('./screen-agent');
const { createHammerspoonBridge, luaModule } = require('./hammerspoon');

const TOKEN = 'ax_0123456789abcdef0123';
const ELEMENT = { token: TOKEN, role: 'button', name: 'بحث',
                  x: 0.4, y: 0.2, w: 0.2, h: 0.1 };

function make(decisions, over = {}) {
  const calls = [];
  const confirms = [];
  let i = 0;
  const agent = createScreenAgent({
    capture: async () => ({ ok: true, mime: 'image/jpeg', base64: 'x',
                            elements: [ELEMENT], tree: `[${TOKEN}] button «بحث» (0.500,0.250)` }),
    vision: async () => decisions[Math.min(i++, decisions.length - 1)],
    input: {
      click: async (x, y, opts) => { calls.push(['click', x, y, opts]); return { ok: true }; },
      type: async t => { calls.push(['type', t]); return { ok: true }; },
      key: async c => { calls.push(['key', c]); return { ok: true }; },
      scroll: async (d, a) => { calls.push(['scroll', d, a]); return { ok: true }; },
    },
    overlay: { show: () => {}, hide: () => {},
               highlight: (x, y, l) => calls.push(['ring', x, y, l]) },
    confirm: async msg => { confirms.push(msg); return over.confirm !== false; },
    sleep: async () => {},
    ...over.deps,
  });
  return { agent, calls, confirms };
}
const clicks = calls => calls.filter(c => c[0] === 'click');
const keys = calls => calls.filter(c => c[0] === 'key');
const types = calls => calls.filter(c => c[0] === 'type');

/* ---- element_token click: semantic target, never (0,0) ---- */
test('token click executes by token at element center, never (0,0)', async () => {
  const { agent, calls } = make([
    { action: 'click', element_token: TOKEN, label: 'زرار البحث' },
    { action: 'done', summary: 'دوست بحث' },
  ]);
  const r = await agent.run('دوسي بحث', 'k');
  assert.equal(r.ok, true);
  assert.equal(clicks(calls).length, 1);
  const [, x, y, opts] = clicks(calls)[0];
  assert.deepEqual([x, y], [0.5, 0.25], 'center from snapshot, not 0,0');
  assert.equal(opts.elementToken, TOKEN);
  const ring = calls.find(c => c[0] === 'ring');
  assert.deepEqual([ring[1], ring[2]], [0.5, 0.25], 'ring on element, not corner');
  assert.ok(r.history.some(h => h.includes(TOKEN)), 'token visible in history');
});

test('malformed element_token: refused with zero clicks, agent can recover', async () => {
  const { agent, calls } = make([
    { action: 'click', element_token: 'not-a-token!!', label: 'زرار' },
    { action: 'click', element_token: 'ax_ZZZ', label: 'زرار' },
    { action: 'done', summary: 'تمام' },
  ]);
  const r = await agent.run('دوسي الزرار', 'k');
  assert.equal(r.ok, true);
  assert.equal(clicks(calls).length, 0, 'bad token must never become a click');
});

test('click with neither token nor coordinates never clicks (0,0)', async () => {
  const { agent, calls } = make([
    { action: 'click', label: 'زرار مجهول' },
    { action: 'done', summary: 'تمام' },
  ]);
  const r = await agent.run('دوسي الزرار', 'k');
  assert.equal(r.ok, true);
  assert.equal(clicks(calls).length, 0);
});

test('stale/invalid token at press time: explicit refusal, agent recovers, no press', async () => {
  let attempts = 0;
  const { agent } = make([
    { action: 'click', element_token: TOKEN, label: 'زرار البحث' },
    { action: 'done', summary: 'تمام من غير دوسة' },
  ], { deps: { input: {
    click: async () => { attempts++;
      return { ok: false, error: 'ax_token_invalid', detail: 'التوكن انتهى' }; },
    type: async () => ({ ok: true }), key: async () => ({ ok: true }),
    scroll: async () => ({ ok: true }) } } });
  const r = await agent.run('دوسي بحث', 'k');
  assert.equal(r.ok, true, 'fresh screenshot lets vision re-decide');
  assert.equal(attempts, 1);
  assert.ok(r.history.some(h => h.includes('ax_token_invalid')));
});

test('sensitive element name gates token click even with innocent label', async () => {
  const sendEl = { ...ELEMENT, name: 'إرسال' };
  const { agent, calls, confirms } = make([
    { action: 'click', element_token: TOKEN, label: 'الزرار الأزرق' },
  ], { confirm: false, deps: {
    capture: async () => ({ ok: true, mime: 'image/jpeg', base64: 'x', elements: [sendEl] }),
  } });
  const r = await agent.run('خلصي اللي قدامك', 'k');
  assert.equal(r.error, 'not_confirmed');
  assert.equal(confirms.length, 1);
  assert.equal(clicks(calls).length, 0);
});

/* ---- sensitive type/key: the send moment needs Mohamed ---- */
test('enter after typing in a sensitive task needs confirmation; refused = no key', async () => {
  const { agent, calls, confirms } = make([
    { action: 'type', text: 'رسالة مهمة للعميل' },
    { action: 'key', combo: 'enter' },
    { action: 'done', summary: 'اتبعتت' },
  ], { confirm: false });
  const r = await agent.run('ابعت الرسالة دي للعميل', 'k');
  assert.equal(r.error, 'not_confirmed');
  assert.equal(types(calls).length, 1, 'draft typing itself is reversible');
  assert.equal(keys(calls).length, 0, 'send key never sent without approval');
  assert.equal(confirms.length, 1);
});

test('cmd+enter in sensitive context confirms first, then sends when approved', async () => {
  const { agent, calls, confirms } = make([
    { action: 'key', combo: 'cmd+enter' },
    { action: 'done', summary: 'اتبعتت' },
  ], { confirm: true });
  const r = await agent.run('ابعت الإيميل اللي مكتوب', 'k');
  assert.equal(r.ok, true);
  assert.equal(confirms.length, 1);
  assert.deepEqual(keys(calls).map(c => c[1]), ['cmd+enter']);
});

test('type containing newline in sensitive task is a fused send: confirm first', async () => {
  const { agent, calls } = make([
    { action: 'type', text: 'سطر أخير\n' },
  ], { confirm: false });
  const r = await agent.run('ابعت الرسالة دي', 'k');
  assert.equal(r.error, 'not_confirmed');
  assert.equal(types(calls).length, 0);
});

test('search enter in a non-sensitive task needs no confirmation (no friction)', async () => {
  const { agent, calls, confirms } = make([
    { action: 'type', text: 'الطقس بكرة' },
    { action: 'key', combo: 'enter' },
    { action: 'done', summary: 'بحثت' },
  ], { confirm: false });
  const r = await agent.run('ابحثي عن الطقس', 'k');
  assert.equal(r.ok, true);
  assert.equal(confirms.length, 0);
  assert.deepEqual(keys(calls).map(c => c[1]), ['enter']);
});

test('shift+enter (newline) in sensitive task is not a send key', async () => {
  const { agent, calls, confirms } = make([
    { action: 'type', text: 'سطر أول' },
    { action: 'key', combo: 'shift+enter' },
    { action: 'done', summary: 'كتبت' },
  ], { confirm: false });
  const r = await agent.run('اكتبي مسودة وابعتها بعدين', 'k');
  assert.equal(r.ok, true);
  assert.equal(confirms.length, 0);
  assert.deepEqual(keys(calls).map(c => c[1]), ['shift+enter']);
});

/* ---- stop actually aborts vision; total task deadline ---- */
test('stop() aborts the in-flight vision call via signal', async () => {
  let seenSignal = null;
  const { agent } = make([], { deps: {
    vision: ({ signal }) => new Promise((_, rej) => {
      seenSignal = signal;
      signal.addEventListener('abort', () =>
        rej(Object.assign(new Error('aborted'), { name: 'AbortError' })));
    }),
  } });
  const p = agent.run('اعملي حاجة طويلة', 'k');
  await new Promise(r => setTimeout(r, 10));
  agent.stop();
  const r = await p;
  assert.equal(r.stopped, true);
  assert.equal(r.error, 'stopped_by_mohamed');
  assert.ok(seenSignal && seenSignal.aborted, 'signal reached vision and fired');
});

test('stop() cuts even a vision dep that ignores its signal', async () => {
  const { agent } = make([], { deps: { vision: () => new Promise(() => {}) } });
  const p = agent.run('اعملي حاجة', 'k');
  await new Promise(r => setTimeout(r, 10));
  agent.stop();
  const r = await p;
  assert.equal(r.stopped, true);
});

test('total task deadline aborts vision and reports task_timeout', async () => {
  const { agent } = make([], { deps: {
    taskTimeoutMs: 40,
    vision: ({ signal }) => new Promise((_, rej) => {
      signal.addEventListener('abort', () =>
        rej(Object.assign(new Error('aborted'), { name: 'AbortError' })));
    }),
  } });
  const r = await agent.run('مهمة ما بتخلصش', 'k');
  assert.equal(r.ok, false);
  assert.equal(r.error, 'task_timeout');
});

/* ---- verify after action: unchanged twice = stop and ask ---- */
test('screen unchanged after same click twice: asks instead of third blind click', async () => {
  const { agent, calls } = make([
    { action: 'click', x: 500, y: 500, label: 'زرار' },
  ], { deps: {
    capture: async () => ({ ok: true, mime: 'image/jpeg', base64: 'x', hash: 'same-hash' }),
  } });
  const r = await agent.run('دوسي الزرار', 'k');
  assert.equal(r.needs_input, true);
  assert.equal(r.error, 'screen_unchanged');
  assert.equal(clicks(calls).length, 2, 'two attempts max, then ask');
});

/* ---- bridge: token routing + validation before any send ---- */
function tmp() { return fs.mkdtempSync(path.join(os.tmpdir(), 'touch-test-')); }
function bridge(handler) {
  const sent = [];
  const b = createHammerspoonBridge({ homeDir: tmp(), userDataDir: tmp(), installed: true,
    screenSize: () => ({ x: 0, y: 0, width: 1000, height: 500 }),
    fetch: async (u, o) => { const body = JSON.parse(o.body); sent.push(body);
      return { json: async () => handler(body) }; } });
  return { b, sent };
}

test('bridge click with valid token routes to ax_press, no coordinates sent', async () => {
  const { b, sent } = bridge(() => ({ ok: true, method: 'ax_press', role: 'button', name: 'بحث' }));
  const r = await b.click(0, 0, { elementToken: TOKEN });
  assert.equal(r.ok, true);
  assert.equal(r.method, 'ax_press');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].action, 'ax_press');
  assert.deepEqual(sent[0].args, { token: TOKEN });
  assert.equal(r.pane, null);
});

test('bridge click with malformed token is refused before any send', async () => {
  const { b, sent } = bridge(() => ({ ok: true }));
  for (const bad of ['nope', 'ax_../etc', 'ax_ABCDEF0123456789', '', 42, {}]) {
    const r = await b.click(0.5, 0.5, { elementToken: bad });
    assert.equal(r.ok, false, String(bad));
    assert.equal(r.error, 'ax_token_invalid');
  }
  assert.equal(sent.length, 0, 'nothing reached Hammerspoon');
});

test('bridge capture passes real AX tree and elements through', async () => {
  const tree = `Front app: Notes — Untitled\n[${TOKEN}] button «بحث» (0.500,0.250)`;
  const { b } = bridge(() => ({ ok: true, base64: 'x'.repeat(9000),
    mime: 'image/jpeg', tree, elements: [ELEMENT],
    front: { app: 'Notes', window: 'Untitled' } }));
  const shot = await b.capture();
  assert.equal(shot.ok, true);
  assert.equal(shot.tree, tree);
  assert.deepEqual(shot.elements, [ELEMENT]);
});

test('bridge capture builds tree from elements: format, 48 cap, secret names dropped', async () => {
  const many = Array.from({ length: 60 }, (_, i) => ({
    token: 'ax_' + String(i).padStart(16, '0'), role: 'button',
    name: 'زرار ' + i, x: 0.1, y: 0.1, w: 0.1, h: 0.1 }));
  many[3] = { ...many[3], name: 'password token 123456789012' };
  const { b } = bridge(() => ({ ok: true, base64: 'x'.repeat(9000),
    mime: 'image/jpeg', elements: many,
    front: { app: 'Notes', window: 'Untitled' } }));
  const shot = await b.capture();
  const lines = shot.tree.split('\n').filter(l => l.startsWith('[ax_'));
  assert.equal(lines.length, 48, 'tree capped at 48 elements');
  assert.match(lines[0], /^\[ax_0{16}\] button «زرار 0» \(0\.150,0\.150\)$/);
  assert.doesNotMatch(shot.tree, /password|123456789012/);
  assert.ok(shot.elements.every(e => !/password/i.test(e.name)));
});

test('bridge axSnapshot validates shape and filters secret-like names', async () => {
  const { b, sent } = bridge(() => ({ ok: true, elements: [
    ELEMENT,
    { token: 'bad token', role: 'button', name: 'x', x: 0, y: 0, w: 0.1, h: 0.1 },
    { token: 'ax_aaaaaaaaaaaaaaaa', role: 'link', name: 'api_key abcdefghijklmnop',
      x: 0, y: 0, w: 0.1, h: 0.1 },
    { token: 'ax_bbbbbbbbbbbbbbbb', role: 'button', name: 'برة الشاشة',
      x: 2, y: 0, w: 0.1, h: 0.1 },
  ] }));
  const r = await b.axSnapshot();
  assert.equal(sent[0].action, 'ax_snapshot');
  assert.equal(r.ok, true);
  assert.deepEqual(r.elements, [ELEMENT]);
});

/* ---- Lua contract (static, same style as existing lua tests) ---- */
test('lua: ax_snapshot bounded, role allowlist, secure fields excluded', () => {
  const lua = luaModule('abc123');
  assert.match(lua, /actions\.ax_snapshot/);
  assert.match(lua, /actions\.ax_press/);
  assert.match(lua, /hs\.axuielement/);
  assert.match(lua, /AXSecureTextField/);
  assert.match(lua, /AX_MAX_NODES = 256/);
  assert.match(lua, /AX_MAX_ELEMENTS = 64/);
  assert.match(lua, /AX_TREE_MAX = 48/);
  for (const role of ['AXButton', 'AXLink', 'AXCheckBox', 'AXRadioButton', 'AXMenuItem'])
    assert.match(lua, new RegExp(role), role);
  assert.match(lua, /ax_unavailable/, 'explicit reason when hs.axuielement missing');
});

test('lua: ax_press verifies, AXPress once, no retry, bad token = no click', () => {
  const lua = luaModule('abc123');
  assert.match(lua, /AXPress/);
  assert.match(lua, /ax_token_invalid/);
  assert.match(lua, /ax_stale_element/);
});

test('lua: click borrows cursor and returns it; type chunks at 60 with stop check', () => {
  const lua = luaModule('abc123');
  assert.match(lua, /cursorOrigin/);
  assert.match(lua, /restoreCursor/);
  assert.match(lua, /TYPE_CHUNK_GRAPHEMES = 60/);
  assert.match(lua, /actions\.stop_input/);
  assert.match(lua, /type_stopped/);
});

test('lua: screenshot carries tree + elements, size cap kept', () => {
  const lua = luaModule('abc123');
  assert.match(lua, /tree = /);
  assert.match(lua, /elements = /);
  assert.match(lua, /#b64 > 120000/);
});

/* ---- main/preload wiring (static) ---- */
test('main visionDecide forwards abort signal to fetch; preload exposes onControlStopped', () => {
  const main = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8');
  const vd = main.slice(main.indexOf('async function visionDecide'),
                        main.indexOf('async function visionDecide') + 1600);
  assert.match(vd, /signal/);
  assert.match(main, /device:controlStopped/);
  const preload = fs.readFileSync(path.join(__dirname, 'preload.js'), 'utf8');
  assert.match(preload, /onControlStopped/);
  assert.match(preload, /device:controlStopped/);
});

test('version 2.6.0, honest description, third-party attribution present', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
  assert.equal(pkg.version, '2.6.0');
  assert.match(pkg.description, /Opensky/);
  assert.match(pkg.description, /Hammerspoon/);
  const notices = fs.readFileSync(
    path.join(__dirname, '..', 'THIRD_PARTY_NOTICES.md'), 'utf8');
  assert.match(notices, /Opensky/);
  assert.match(notices, /MIT/);
  assert.match(notices, /Saad Kamal/);
});
