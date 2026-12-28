'use strict';
/* Hammerspoon bridge — STABLE TCC IDENTITY (Mohamed exhausted 2026-12-28:
   «تعبت بردو بتقولي الصفحه م متجاوبه وساعات بطلب منها حاجه تقول ماشي و
   م بتعملها»). Root cause of the whole saga: this app is ad-hoc signed,
   its cdhash changes every build, so Accessibility/Screen Recording
   grants keep invalidating and spawned helpers get a different identity.
   Hammerspoon is a signed/notarized stable app: Mohamed grants it ONCE,
   the grant persists across every update of our app. Our app only sends
   actions over localhost HTTP with a per-install token. Hammerspoon is
   her hands; she stays the brain. No external exposure: server binds
   localhost only and rejects any request without the token. */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = 27391;
const MARKER = '-- mohamed-voice-bridge (managed by Mohamed Voice Assistant)';

function luaModule(token) {
  return MARKER + '\n' +
`local TOKEN = ${JSON.stringify(token)}
local PORT = ${PORT}
-- v2.5.3 ROOT CAUSE (live evidence twice on his Mac): ping ok, screenshot
-- ok (226-231k chars), then move = ECONNREFUSED, even after quit/reopen.
-- The server lived in a module-local that nothing referenced after
-- require() returned, so Lua GC collected it — the huge screenshot
-- allocation triggered collection, the listening socket closed, and
-- every later request was refused. Fix: stop any previous global
-- instance (reload: old one may still hold the port), and RETAIN the
-- new server in a global so GC can never collect it.
if _G.mohamedVoiceServer then
  pcall(function() _G.mohamedVoiceServer:stop() end)
  _G.mohamedVoiceServer = nil
end
local server = hs.httpserver.new(false, false)
local function reply(tbl, code)
  return hs.json.encode(tbl), code or 200, {["Content-Type"] = "application/json"}
end
local function cursor()
  local p = hs.mouse.absolutePosition()
  return {x = p.x, y = p.y}
end
local function frontInfo()
  local app = hs.application.frontmostApplication()
  local win = app and app:focusedWindow()
  return {app = app and app:name() or "", window = win and win:title() or ""}
end
-- v2.5.2: canonical setter hs.mouse.setAbsolutePosition(point) first,
-- absolutePosition(point) fallback; both pcall'd, errors surfaced exact.
local function moveMouse(x, y)
  local pt = {x = x, y = y}
  local errs = {}
  if hs.mouse.setAbsolutePosition then
    local ok, err = pcall(hs.mouse.setAbsolutePosition, pt)
    if ok then return true, "setAbsolutePosition" end
    errs[#errs + 1] = "setAbsolutePosition: " .. tostring(err)
  end
  local ok2, err2 = pcall(hs.mouse.absolutePosition, pt)
  if ok2 then return true, "absolutePosition" end
  errs[#errs + 1] = "absolutePosition: " .. tostring(err2)
  return false, table.concat(errs, "؛ ")
end
local function clickAt(x, y, button, count)
  local pt = {x = x, y = y}
  moveMouse(x, y)
  hs.timer.usleep(60000)
  local downT = button == "right" and hs.eventtap.event.types.rightMouseDown
    or hs.eventtap.event.types.leftMouseDown
  local upT = button == "right" and hs.eventtap.event.types.rightMouseUp
    or hs.eventtap.event.types.leftMouseUp
  for i = 1, (count or 1) do
    local d = hs.eventtap.event.newMouseEvent(downT, pt)
    d:setProperty(hs.eventtap.event.properties.mouseEventClickState, i)
    d:post()
    hs.timer.usleep(40000)
    local u = hs.eventtap.event.newMouseEvent(upT, pt)
    u:setProperty(hs.eventtap.event.properties.mouseEventClickState, i)
    u:post()
    hs.timer.usleep(60000)
  end
  return cursor()
end
local actions = {}
actions.ping = function(a)
  return {ok = true, bridge = "hammerspoon", accessibility = hs.accessibilityState(),
    cursor = cursor(), front = frontInfo()}
end
actions.status = actions.ping
-- v2.5.1: permission was ON (verified toggle=1.0) yet the screenshot leg
-- failed. Old code shot ONLY hs.screen.mainScreen() — with a Sidecar/
-- SideScreen display that can be the iPad screen (black/tiny/nil) — and
-- PNG-encoded a full Retina bitmap, slow enough to wedge the serial
-- httpserver queue so the cursor-move leg behind it failed too. Now:
-- try EVERY screen (primary first), render a real bitmap at target size,
-- JPEG-encode (small+fast), pick the largest result, and report exact
-- per-screen diagnostics instead of blaming the permission.
local function shotOne(screen, w)
  local frame = screen:fullFrame()
  local img = screen:snapshot()
  if not img then return nil, "snapshot رجع فاضي" end
  local tw = math.min(w, math.floor(frame.w))
  local th = math.max(1, math.floor(frame.h * tw / frame.w))
  local function encodeAt(cw)
    local ch = math.max(1, math.floor(frame.h * cw / frame.w))
    local im = img
    local okBmp, bmp = pcall(function()
      return im:bitmapRepresentation({w = cw, h = ch}) end)
    if okBmp and bmp then im = bmp
    else im = im:setSize({w = cw, h = ch}) end
    local url = im:encodeAsURLString(false, "JPEG")
    if not url then return nil end
    local comma = url:find(",", 1, true)
    local b = comma and url:sub(comma + 1) or ""
    return (b:gsub("%s", ""))
  end
  local b64 = encodeAt(tw)
  if not b64 then return nil, "encode رجع فاضي" end
  -- v2.5.3: cap response size. A 640px detailed JPEG still returned
  -- 226-231k base64 chars live; halve until under ~120k so the serial
  -- httpserver never chokes on one huge body.
  local cw = tw
  while #b64 > 120000 and cw > 320 do
    cw = math.floor(cw / 2)
    local smaller = encodeAt(cw)
    if not smaller or #smaller == 0 then break end
    b64 = smaller
  end
  if #b64 == 0 then return nil, "base64 فاضي" end
  return {base64 = b64, frame = frame}
end
actions.screenshot = function(a)
  -- v2.5.3: default 640 (test/preflight), hard cap 1280 for agent loop.
  local w = math.max(320, math.min(1280, tonumber(a.width) or 640))
  local screens, seen = {}, {}
  local function add(s)
    if not s then return end
    local okId, id = pcall(function() return s:id() end)
    local key = okId and tostring(id) or tostring(s)
    if seen[key] then return end
    seen[key] = true
    screens[#screens + 1] = s
  end
  add(hs.screen.primaryScreen())
  add(hs.screen.mainScreen())
  for _, s in ipairs(hs.screen.allScreens() or {}) do add(s) end
  local best, diag = nil, {}
  for _, s in ipairs(screens) do
    local okName, name = pcall(function() return s:name() end)
    name = (okName and name) or "شاشة"
    local ok, res, err = pcall(shotOne, s, w)
    if ok and res then
      diag[#diag + 1] = {name = name, w = math.floor(res.frame.w),
        h = math.floor(res.frame.h), bytes = #res.base64}
      if not best or #res.base64 > #best.base64 then
        best = res; best.name = name end
    else
      diag[#diag + 1] = {name = name, bytes = 0,
        error = tostring(ok and err or res)}
    end
  end
  if not best then
    local parts = {}
    for _, d in ipairs(diag) do
      parts[#parts + 1] = d.name .. ": " .. (d.error or "فاضي") end
    return {ok = false, error = "screenshot_failed", screens = diag,
      detail = "تصوير الشاشة فشل على كل الشاشات (" ..
        table.concat(parts, "؛ ") ..
        "). ده مش بالضرورة إذن: لو Hammerspoon مفعّل في Screen Recording يبقى العطل في التصوير نفسه."}
  end
  local frame = best.frame
  return {ok = true, base64 = best.base64, mime = "image/jpeg",
    screens = diag, screenName = best.name,
    screen = {x = frame.x, y = frame.y, w = frame.w, h = frame.h},
    accessibility = hs.accessibilityState(), front = frontInfo()}
end
actions.move = function(a)
  -- Retry with a settle delay: a single 50ms readback right after a heavy
  -- screenshot request failed the leg even though Accessibility was real.
  local c, lastErr = cursor(), ""
  for attempt = 1, 3 do
    local okMove, how = moveMouse(a.x, a.y)
    if not okMove then lastErr = how end
    hs.timer.usleep(120000)
    c = cursor()
    if math.abs(c.x - a.x) < 8 and math.abs(c.y - a.y) < 8 then
      return {ok = true, cursor = c, target = {x = a.x, y = a.y},
        attempts = attempt, verified = true, method = how}
    end
  end
  return {ok = false, error = "cursor_not_moved", cursor = c,
    target = {x = a.x, y = a.y}, attempts = 3, verified = true,
    detail = "المؤشر ما وصلش للنقطة المطلوبة: طلبنا (" ..
      tostring(a.x) .. "," .. tostring(a.y) .. ") وهو عند (" ..
      tostring(math.floor(c.x)) .. "," .. tostring(math.floor(c.y)) .. ")" ..
      (lastErr ~= "" and (" — غلط Lua: " .. lastErr) or
        " — من غير غلط Lua، يعني التحريك اتنفذ والمؤشر ما استجابش")}
end
actions.click = function(a)
  local c = clickAt(a.x, a.y, a.button or "left", a.count or 1)
  return {ok = math.abs(c.x - a.x) < 3 and math.abs(c.y - a.y) < 3,
    cursor = c, verified = true, front = frontInfo()}
end
actions.drag = function(a)
  local from = {x = a.x, y = a.y}
  local to = {x = a.x2, y = a.y2}
  moveMouse(from.x, from.y)
  hs.timer.usleep(60000)
  hs.eventtap.event.newMouseEvent(hs.eventtap.event.types.leftMouseDown, from):post()
  for i = 1, 12 do
    local p = {x = from.x + (to.x - from.x) * i / 12,
               y = from.y + (to.y - from.y) * i / 12}
    moveMouse(p.x, p.y)
    hs.eventtap.event.newMouseEvent(hs.eventtap.event.types.leftMouseDragged, p):post()
    hs.timer.usleep(30000)
  end
  hs.eventtap.event.newMouseEvent(hs.eventtap.event.types.leftMouseUp, to):post()
  return {ok = true, cursor = cursor(), verified = true}
end
actions.scroll = function(a)
  local amt = tonumber(a.amount) or 3
  if a.direction == "up" then amt = -amt end
  hs.eventtap.scrollWheel({0, -amt}, {}, "line")
  return {ok = true, cursor = cursor()}
end
actions.type = function(a)
  hs.eventtap.keyStrokes(a.text or "")
  return {ok = true, typed = a.text or "", front = frontInfo()}
end
actions.key = function(a)
  hs.eventtap.keyStroke(a.mods or {}, a.key or "return")
  return {ok = true, key = a.key, mods = a.mods}
end
actions.cursor = function(a) return {ok = true, cursor = cursor(), front = frontInfo()} end
server:setInterface("localhost")
server:setPort(PORT)
server:setCallback(function(method, path_, headers, body)
  if method ~= "POST" then return reply({ok = false, error = "post_only"}, 405) end
  local ok, req = pcall(hs.json.decode, body or "{}")
  if not ok or type(req) ~= "table" then
    return reply({ok = false, error = "bad_json"}, 400) end
  if req.token ~= TOKEN then
    return reply({ok = false, error = "bad_token"}, 403) end
  local fn = actions[req.action or ""]
  if not fn then return reply({ok = false, error = "unknown_action"}, 400) end
  local ok2, res = pcall(fn, req.args or {})
  if not ok2 then return reply({ok = false, error = "lua_error",
    detail = tostring(res)}, 500) end
  return reply(res, 200)
end)
-- v2.5.3: retain globally (GC must never collect the listener) and
-- retry start if the port is still bound by the previous instance
-- during a config reload.
_G.mohamedVoiceServer = server
local startTries = 0
local function startServer()
  startTries = startTries + 1
  local okStart, errStart = pcall(function() server:start() end)
  local running = false
  pcall(function() running = server:isRunning() end)
  if okStart and running then
    print("[mohamed-voice] bridge listening on localhost:" .. PORT)
    return
  end
  print("[mohamed-voice] bridge start try " .. startTries ..
    " failed: " .. tostring(errStart) .. " running=" .. tostring(running))
  if startTries < 10 then
    _G.mohamedVoiceStartTimer = hs.timer.doAfter(0.5, startServer)
  end
end
startServer()
`;
}

function createHammerspoonBridge(deps) {
  deps = deps || {};
  const homeDir = deps.homeDir || process.env.HOME || '';
  const userDataDir = deps.userDataDir || path.join(homeDir, '.mohamed-voice');
  const fetchFn = deps.fetch || fetch;
  const screenSize = deps.screenSize || (() => ({ x: 0, y: 0, width: 1440, height: 900 }));
  const fsx = deps.fs || fs;

  function tokenPath() { return path.join(userDataDir, 'hammerspoon-token'); }
  function ensureToken() {
    try {
      const t = fsx.readFileSync(tokenPath(), 'utf8').trim();
      if (/^[a-f0-9]{32,}$/.test(t)) return t;
    } catch (e) {}
    const t = crypto.randomBytes(24).toString('hex');
    fsx.mkdirSync(userDataDir, { recursive: true });
    fsx.writeFileSync(tokenPath(), t, { mode: 0o600 });
    return t;
  }
  function hammerspoonInstalled() {
    if (deps.installed != null) return !!deps.installed;
    return fsx.existsSync('/Applications/Hammerspoon.app') ||
      fsx.existsSync(path.join(homeDir, 'Applications', 'Hammerspoon.app'));
  }
  /* Install/refresh our module + one require line in init.lua.
     Never clobbers his config: backup first, merge by marker. */
  function installConfig() {
    const dir = path.join(homeDir, '.hammerspoon');
    fsx.mkdirSync(dir, { recursive: true });
    const token = ensureToken();
    const modulePath = path.join(dir, 'mohamed-voice.lua');
    fsx.writeFileSync(modulePath, luaModule(token), { mode: 0o600 });
    const initPath = path.join(dir, 'init.lua');
    let init = '';
    try { init = fsx.readFileSync(initPath, 'utf8'); } catch (e) {}
    if (!init.includes('mohamed-voice')) {
      if (init) fsx.writeFileSync(initPath + '.bak-mohamed-voice', init);
      const line = '\n' + MARKER + '\nrequire("mohamed-voice")\n';
      fsx.writeFileSync(initPath, init + line);
    }
    return { ok: true, modulePath, initPath };
  }
  async function call(action, args, timeoutMs) {
    const token = ensureToken();
    const c = new AbortController();
    const t = setTimeout(() => c.abort(), timeoutMs || 15000);
    try {
      const r = await fetchFn(`http://127.0.0.1:${PORT}/action`, {
        method: 'POST', signal: c.signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, action, args: args || {} }),
      });
      const j = await r.json().catch(() => null);
      if (!j) return { ok: false, error: 'bridge_bad_reply', status: r.status };
      return j;
    } catch (e) {
      /* v2.5.2: exact transport reason, never generic "مش شغال" — the
         screenshot leg had just succeeded over this same bridge while
         move failed with that generic line, hiding the real cause. */
      const cause = (e && e.cause && (e.cause.code || e.cause.message)) ||
        (e && e.name === 'AbortError' ? 'timeout' : (e && e.message) || String(e));
      return { ok: false, error: 'bridge_transport', action,
        detail: `طلب ${action} ما وصلش Hammerspoon (${cause})` +
          (cause === 'timeout' ? ` بعد ${(timeoutMs || 15000) / 1000} ثانية` : '') +
          '. لو التصوير اشتغل قبلها يبقى Hammerspoon شغال، ابعتلنا النص ده.' };
    } finally { clearTimeout(t); }
  }
  function toPx(x, y) {
    const b = screenSize();
    return { x: Math.round((b.x || 0) + Math.max(0, Math.min(1, x)) * b.width),
             y: Math.round((b.y || 0) + Math.max(0, Math.min(1, y)) * b.height) };
  }
  const MODS = { cmd: 'cmd', command: 'cmd', ctrl: 'ctrl', control: 'ctrl',
    alt: 'alt', option: 'alt', shift: 'shift' };
  const KEYS = { enter: 'return', return: 'return', esc: 'escape', escape: 'escape',
    tab: 'tab', space: 'space', delete: 'delete', backspace: 'delete',
    left: 'left', right: 'right', up: 'up', down: 'down', home: 'home', end: 'end' };

  return {
    PORT, ensureToken, installConfig, hammerspoonInstalled, call,
    async status() {
      if (!hammerspoonInstalled())
        return { ok: false, installed: false, error: 'hammerspoon_missing',
          detail: 'Hammerspoon مش متثبت. دوس «تجهيز التحكم» وهيفتحلك صفحة تنزيله الرسمية.' };
      const r = await call('ping', {}, 5000);
      return { ...r, installed: true, identity: 'Hammerspoon' };
    },
    /* Full preflight before ANY control task (v2.5.0 radical fix):
       bridge alive + hs.accessibilityState() true + a real screenshot
       with real bytes. Each missing leg is named exactly; the agent
       never starts on a half-proven chain. A screenshot that returns
       a tiny/empty image is NOT proof of Screen Recording. */
    async preflight() {
      const st = await this.status();
      if (!st.ok) return { ok: false, installed: st.installed,
        bridge: false, accessibility: false, screenRecording: false,
        identity: 'Hammerspoon', missing: 'bridge',
        pane: null,
        detail: st.detail || 'Hammerspoon مش شغال. دوس «تجهيز التحكم».' };
      const shot = await call('screenshot', { width: 640 }, 20000);
      const shotBytes = shot && shot.base64 ? shot.base64.length : 0;
      const screenRecording = !!(shot && shot.ok && shotBytes > 4000);
      const accessibility = !!st.accessibility;
      const missing = !accessibility ? 'accessibility'
        : (!screenRecording ? 'screen' : null);
      /* v2.5.1: never claim "permission missing" when the toggle may be
         ON — carry the exact Lua/screen diagnostics to the dialog. */
      const screens = (shot && shot.screens) || null;
      const diagText = screens
        ? screens.map(s => `${s.name} ${s.w || '?'}×${s.h || '?'}: ` +
            (s.error ? s.error : s.bytes + ' حرف')).join('؛ ')
        : '';
      const shotDetail = screenRecording ? ''
        : ((shot && shot.detail) ||
           (shot && shot.ok
             ? `الصورة رجعت صغيرة (${shotBytes} حرف) فمش دليل إنها شايفة الشاشة.`
             : 'تصوير الشاشة فشل من غير تفاصيل.')) +
          (diagText ? ` [${diagText}]` : '');
      return { ok: !missing, installed: true, bridge: true,
        accessibility, screenRecording, shotBytes,
        shotError: (shot && shot.error) || null, shotDetail, screens,
        screenName: (shot && shot.screenName) || null,
        identity: 'Hammerspoon', missing,
        pane: missing,
        staleGrant: !accessibility && screenRecording,
        detail: missing === 'accessibility'
          ? 'إذن Accessibility مش واصل لـ Hammerspoon فعليًا (حتى لو الزرار شكله مفعّل، الإذن ممكن يكون قديم). دوس «تجهيز التحكم» وهنمشي معاك: نقفل Hammerspoon خالص، تطفي الإذن وتشغله، ونعيد الاختبار.'
          : missing === 'screen'
          ? 'هي مش شايفة الشاشة. السبب بالظبط: ' + shotDetail +
            ' لو Hammerspoon مفعّل أصلًا في Screen & System Audio Recording ما تعيدش الإذن، ابعتلنا النص ده.'
          : 'التحكم جاهز: Hammerspoon واصل، Accessibility شغال، وتصوير الشاشة شغال.' };
    },
    async checkPermissions() { return this.preflight(); },
    async capture(width) {
      /* v2.5.3: agent loop default 1024, hard cap 1280 — never the
         huge bodies that wedged/killed the bridge after screenshot. */
      const w = Math.max(320, Math.min(1280, width || 1024));
      const r = await call('screenshot', { width: w }, 20000);
      if (!r.ok || !r.base64)
        return { ok: false, error: r.error || 'screenshot_failed',
          detail: r.detail || 'Hammerspoon مش قادر يصور الشاشة: فعّل له Screen Recording من «تجهيز التحكم».' };
      const hash = crypto.createHash('sha1').update(r.base64.slice(0, 4096)).digest('hex');
      return { ok: true, base64: r.base64, mime: r.mime || 'image/png', hash,
               tree: r.front ? `Front app: ${r.front.app} — ${r.front.window}` : '' };
    },
    async move(x, y) {
      const p = toPx(x, y);
      /* v2.5.3: ECONNREFUSED right after screenshot = bridge restart/
         reload window. 5 attempts over ~4s of backoff before naming
         the exact transport failure. */
      let r = await call('move', p, 8000);
      const delays = [400, 800, 1200, 1600];
      let attempts = 1;
      for (const d of delays) {
        if (r.error !== 'bridge_transport') break;
        await new Promise(res => setTimeout(res, d));
        r = await call('move', p, 8000);
        attempts++;
      }
      r.attempts = attempts;
      if (!r.ok && !r.detail)
        r.detail = `تحريك المؤشر لـ(${p.x},${p.y}) فشل: ${r.error || 'من غير سبب'}`;
      return r;
    },
    async click(x, y, opts) {
      const p = toPx(x, y);
      return call('click', { ...p, button: (opts && opts.button) || 'left',
                             count: (opts && opts.count) || 1 });
    },
    async drag(x, y, x2, y2) {
      const a = toPx(x, y), b = toPx(x2, y2);
      return call('drag', { x: a.x, y: a.y, x2: b.x, y2: b.y });
    },
    async scroll(direction, amount) { return call('scroll', { direction, amount }); },
    async type(text) { return call('type', { text: String(text || '') }); },
    async key(combo) {
      const parts = String(combo || '').toLowerCase().split('+').map(s => s.trim()).filter(Boolean);
      const key = KEYS[parts[parts.length - 1]] || parts[parts.length - 1];
      const mods = parts.slice(0, -1).map(p => MODS[p]).filter(Boolean);
      if (!key) return { ok: false, error: 'unsupported_key', combo };
      return call('key', { mods, key });
    },
  };
}

module.exports = { createHammerspoonBridge, luaModule, PORT, MARKER };
