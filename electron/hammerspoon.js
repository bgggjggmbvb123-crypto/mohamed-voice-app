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
const { secretLikeName, cleanDisplay, cleanFront, classifyKey } =
  require('./safety-policy');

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
local function secretLikeName(name)
  local n = string.lower(name or "")
  if n:find("password", 1, true) or n:find("passwd", 1, true) or
     n:find("token", 1, true) or n:find("secret", 1, true) or
     n:find("api_key", 1, true) or n:find("api key", 1, true) or
     n:find("باسورد", 1, true) or n:find("كلمة سر", 1, true) or
     n:find("كلمة السر", 1, true) then return true end
  if n:find("%d%d%d%d%d%d") then return true end -- 6+ digit run
  for w in n:gmatch("[%w%-%_]+") do
    if #w >= 32 then return true end -- token-shaped word
  end
  return false
end
local function cleanName(v)
  if type(v) ~= "string" then return "" end
  local s = v:gsub("%c", " "):gsub("%s+", " ")
  s = s:match("^%s*(.-)%s*$") or ""
  if #s > 80 then
    s = s:sub(1, 80)
    while #s > 0 do
      local b = s:byte(#s)
      if b >= 128 and b < 192 then s = s:sub(1, #s - 1) else break end
    end
    local b = s:byte(#s)
    if b and b >= 192 then s = s:sub(1, #s - 1) end
  end
  return s
end
-- Front app/window get the element-name treatment: cleaned, capped,
-- dropped whole when secret-like (a window title can carry a token).
local function frontInfo()
  local app = hs.application.frontmostApplication()
  local win = app and app:focusedWindow()
  local appName = cleanName(app and app:name() or "")
  local winTitle = cleanName(win and win:title() or "")
  if secretLikeName(appName) then appName = "" end
  if secretLikeName(winTitle) then winTitle = "" end
  return {app = appName, window = winTitle}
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
-- v2.6.0: cursor borrow (Opensky-style touch design, reimplemented
-- here): save where Mohamed's cursor was, click, give it back — unless
-- he moved it himself meanwhile, then his move wins and we leave it.
local function restoreCursor(cursorOrigin, target, afterClick)
  if math.abs(afterClick.x - target.x) >= 3 or
     math.abs(afterClick.y - target.y) >= 3 then
    return false -- cursor is not where we clicked: he moved it, leave it
  end
  if math.abs(cursorOrigin.x - target.x) < 3 and
     math.abs(cursorOrigin.y - target.y) < 3 then
    return false -- already home, nothing to restore
  end
  moveMouse(cursorOrigin.x, cursorOrigin.y)
  return true
end
local function clickAt(x, y, button, count)
  local pt = {x = x, y = y}
  local cursorOrigin = cursor()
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
  local afterClick = cursor()
  local restored = restoreCursor(cursorOrigin, pt, afterClick)
  return {before = cursorOrigin, afterClick = afterClick,
          final = cursor(), restored = restored}
end
-- v2.6.0 Opensky-style semantic touch, reimplemented in Lua on
-- Hammerspoon's stable signed identity (design inspiration only, no
-- copied code; see THIRD_PARTY_NOTICES.md). Deliberately NO koffi or
-- any native dep in our ad-hoc-signed app: its TCC grants would die
-- every build — the exact pain Mohamed already lived. Hammerspoon's
-- grant persists, so the AX tree is read and pressed from here.
local AX_MAX_NODES = 256
local AX_MAX_ELEMENTS = 64
local AX_TREE_MAX = 48
local TYPE_CHUNK_GRAPHEMES = 60
local AX_ROLES = {AXButton = "button", AXLink = "link",
  AXCheckBox = "checkbox", AXTab = "tab", AXRadioButton = "radio",
  AXMenuItem = "menuitem", AXSwitch = "switch"}
local axTokens = {} -- token -> {el, pid, role, mapped, name, frame, expires}
local axCounter = 0
local stopTypingAt = 0
_G.mohamedVoiceAxTokens = axTokens
local function axAttr(el, name)
  local ok, v = pcall(function() return el:attributeValue(name) end)
  if ok then return v end
  return nil
end
local function numField(t, k)
  if t == nil then return nil end
  local ok, v = pcall(function() return t[k] end)
  if ok then return tonumber(v) end
  return nil
end
local function axFrame(el)
  local pos = axAttr(el, "AXPosition")
  local size = axAttr(el, "AXSize")
  local x, y = numField(pos, "x"), numField(pos, "y")
  local w, h = numField(size, "w"), numField(size, "h")
  if not x or not y or not w or not h or w <= 0 or h <= 0 then return nil end
  return {x = x, y = y, w = w, h = h}
end
local function axName(el)
  local name = cleanName(axAttr(el, "AXTitle"))
  if name == "" then name = cleanName(axAttr(el, "AXDescription")) end
  return name
end
local function axFocusedWindow()
  if not hs.axuielement then
    return nil, "ax_unavailable",
      "hs.axuielement مش متاح في نسخة Hammerspoon دي، فمش قادرين نقرأ عناصر النافذة دلاليًا."
  end
  local app = hs.application.frontmostApplication()
  if not app then
    return nil, "ax_no_front_app", "مفيش تطبيق في المقدمة نقرأ نافذته."
  end
  local winEl = nil
  if hs.axuielement.applicationElement then
    local ok, appEl = pcall(hs.axuielement.applicationElement, app)
    if ok and appEl then winEl = axAttr(appEl, "AXFocusedWindow") end
  end
  if not winEl and hs.axuielement.windowElement then
    local win = app:focusedWindow()
    if win then
      local ok, we = pcall(hs.axuielement.windowElement, win)
      if ok then winEl = we end
    end
  end
  if not winEl then
    return nil, "ax_no_focused_window", "مفيش نافذة مركزة نقرأ عناصرها."
  end
  local pid = nil
  pcall(function() pid = app:pid() end)
  return {el = winEl, app = app, pid = pid}
end
local function axFocusedElement()
  if not hs.axuielement or not hs.axuielement.applicationElement then
    return nil
  end
  local app = hs.application.frontmostApplication()
  if not app then return nil end
  local ok, appEl = pcall(hs.axuielement.applicationElement, app)
  if not ok or not appEl then return nil end
  return axAttr(appEl, "AXFocusedUIElement")
end
local function axNewToken()
  axCounter = axCounter + 1
  local hex = nil
  if hs.host and hs.host.uuid then
    local ok, u = pcall(hs.host.uuid)
    if ok and type(u) == "string" then
      hex = u:gsub("-", ""):lower():sub(1, 24)
    end
  end
  if not hex or #hex < 16 then
    hex = string.format("%08x%08x%08x",
      math.random(0, 2147483647),
      math.floor(os.time()) % 2147483647,
      (axCounter * 2654435761) % 2147483647)
  end
  return "ax_" .. hex
end
local function axSnapshot()
  if not hs.axuielement then
    return {ok = false, error = "ax_unavailable",
      detail = "hs.axuielement مش متاح في نسخة Hammerspoon دي، فمش قادرين نقرأ عناصر النافذة دلاليًا."}
  end
  local ctx, err, detail = axFocusedWindow()
  if not ctx then return {ok = false, error = err, detail = detail} end
  local screen = hs.screen.primaryScreen() or hs.screen.mainScreen()
  if not screen then
    return {ok = false, error = "ax_no_screen",
      detail = "مش لاقيين الشاشة الأساسية لحساب إحداثيات العناصر."}
  end
  local sf = screen:fullFrame()
  -- A fresh snapshot invalidates every earlier token: a stale press
  -- against a screen that already changed is impossible by design.
  for k in pairs(axTokens) do axTokens[k] = nil end
  local elements, visited = {}, 0
  local stack = {{el = ctx.el, depth = 0}}
  local expires = os.time() + 120
  while #stack > 0 and visited < AX_MAX_NODES and
        #elements < AX_MAX_ELEMENTS do
    local item = table.remove(stack)
    local el, depth = item.el, item.depth
    visited = visited + 1
    local role = axAttr(el, "AXRole")
    local subrole = axAttr(el, "AXSubrole")
    if role == "AXSecureTextField" or subrole == "AXSecureTextField" then
      -- Secure fields are never listed and never descended into.
    else
      local mapped = AX_ROLES[role]
      if subrole == "AXSwitch" then mapped = "switch" end
      if mapped and axAttr(el, "AXEnabled") ~= false then
        local frame = axFrame(el)
        local name = axName(el)
        if frame and not secretLikeName(name) then
          local cx = (frame.x + frame.w / 2 - sf.x) / sf.w
          local cy = (frame.y + frame.h / 2 - sf.y) / sf.h
          if cx >= 0 and cx <= 1 and cy >= 0 and cy <= 1 then
            local token = axNewToken()
            while axTokens[token] do token = axNewToken() end
            elements[#elements + 1] = {token = token, role = mapped,
              name = name,
              x = math.max(0, math.min(1, (frame.x - sf.x) / sf.w)),
              y = math.max(0, math.min(1, (frame.y - sf.y) / sf.h)),
              w = math.max(0, math.min(1, frame.w / sf.w)),
              h = math.max(0, math.min(1, frame.h / sf.h))}
            axTokens[token] = {el = el, pid = ctx.pid, role = role,
              mapped = mapped, name = name, frame = frame,
              expires = expires}
          end
        end
      end
      if depth < 14 then
        local children = axAttr(el, "AXChildren")
        if type(children) == "table" then
          for i = #children, 1, -1 do
            stack[#stack + 1] = {el = children[i], depth = depth + 1}
          end
        end
      end
    end
  end
  return {ok = true, elements = elements, visited = visited,
          front = frontInfo()}
end
local function axTreeText(snap)
  local f = frontInfo()
  local lines = {"Front app: " .. (f.app or "") .. " — " .. (f.window or "")}
  if not snap or not snap.ok then
    lines[#lines + 1] = "(AX tree unavailable: " ..
      tostring(snap and (snap.detail or snap.error) or "unknown") .. ")"
    return table.concat(lines, "\\n")
  end
  for i, e in ipairs(snap.elements) do
    if i > AX_TREE_MAX then break end
    lines[#lines + 1] = string.format("[%s] %s «%s» (%.3f,%.3f)",
      e.token, e.role, e.name, e.x + e.w / 2, e.y + e.h / 2)
  end
  return table.concat(lines, "\\n")
end
local function axPress(token)
  if type(token) ~= "string" or not axTokens[token] or
     os.time() > axTokens[token].expires then
    if type(token) == "string" then axTokens[token] = nil end
    return {ok = false, error = "ax_token_invalid",
      detail = "التوكن مش معروف أو انتهى؛ خد لقطة جديدة. ما دوستش على أي حاجة."}
  end
  local rec = axTokens[token]
  -- One-shot: consume every token before sending anything. No replay,
  -- and after a press is sent there is never a retry or a second path.
  for k in pairs(axTokens) do axTokens[k] = nil end
  local ctx, err, detail = axFocusedWindow()
  if not ctx then return {ok = false, error = err, detail = detail} end
  if rec.pid and ctx.pid and rec.pid ~= ctx.pid then
    return {ok = false, error = "ax_stale_element",
      detail = "التطبيق المركز اتغير من ساعة اللقطة؛ ما دوستش."}
  end
  local function methodOf(el, name)
    local ok, v = pcall(function() return el[name] end)
    if ok and type(v) == "function" then return v end
    return nil
  end
  local valid = true
  local isValidFn = methodOf(rec.el, "isValid")
  if isValidFn then
    local ok, v = pcall(isValidFn, rec.el)
    if ok and v == false then valid = false end
  end
  local roleNow = axAttr(rec.el, "AXRole")
  local frameNow = axFrame(rec.el)
  if not valid or roleNow ~= rec.role or not frameNow then
    return {ok = false, error = "ax_stale_element",
      detail = "العنصر ما بقاش موجود زي ما كان وقت اللقطة؛ ما دوستش."}
  end
  local nameNow = axName(rec.el)
  -- Strict match, empty name included: an element that gained or lost
  -- its name since the snapshot is not the element Mohamed saw.
  if nameNow ~= rec.name then
    return {ok = false, error = "ax_stale_element",
      detail = "اسم العنصر اتغير من ساعة اللقطة؛ ما دوستش."}
  end
  -- Frame must still be where the snapshot saw it (2pt tolerance for
  -- sub-pixel layout jitter; anything more is a different layout).
  if not rec.frame or
     math.abs(frameNow.x - rec.frame.x) > 2 or
     math.abs(frameNow.y - rec.frame.y) > 2 or
     math.abs(frameNow.w - rec.frame.w) > 2 or
     math.abs(frameNow.h - rec.frame.h) > 2 then
    return {ok = false, error = "ax_stale_element",
      detail = "مكان أو حجم العنصر اتغير من ساعة اللقطة؛ ما دوستش."}
  end
  local cx = frameNow.x + frameNow.w / 2
  local cy = frameNow.y + frameNow.h / 2
  local winFrame = axFrame(ctx.el)
  if winFrame and (cx < winFrame.x or cx > winFrame.x + winFrame.w or
                   cy < winFrame.y or cy > winFrame.y + winFrame.h) then
    return {ok = false, error = "ax_stale_element",
      detail = "العنصر برة النافذة المركزة دلوقتي؛ ما دوستش."}
  end
  local supportsPress, sawActionNames = false, false
  local actionNamesFn = methodOf(rec.el, "actionNames")
  if actionNamesFn then
    local ok, names = pcall(actionNamesFn, rec.el)
    if ok and type(names) == "table" then
      sawActionNames = true
      for _, n in ipairs(names) do
        if n == "AXPress" then supportsPress = true end
      end
    end
  end
  local pressFn = methodOf(rec.el, "performAction") or
                  methodOf(rec.el, "doAction")
  if pressFn and (supportsPress or not sawActionNames) then
    -- AXPress exactly once. If it fails we report it; we never retry
    -- and never follow it with a mouse click (that would double-send).
    local ok, res = pcall(pressFn, rec.el, "AXPress")
    if ok and res == true then
      return {ok = true, method = "ax_press", role = rec.mapped,
              name = rec.name, front = frontInfo()}
    end
    if ok and res == nil then
      -- nil is not proof: the press may have landed. Report it as
      -- unconfirmed, never as success, and never retry/fall back.
      return {ok = false, error = "ax_press_unconfirmed",
        outcome_unknown = true, verified = false, method = "ax_press",
        role = rec.mapped, name = rec.name,
        detail = "AXPress اتبعت وردها فاضي، فممكن تكون اتنفذت. بص على الشاشة؛ ما عيدتهاش ولا دوست بالماوس بعدها."}
    end
    return {ok = false, error = "ax_press_failed", method = "ax_press",
      outcome_unknown = true, verified = false,
      role = rec.mapped, name = rec.name,
      detail = "AXPress اتبعت مرة واحدة وردها (" .. tostring(res) ..
        ")، فممكن تكون اتنفذت. بص على الشاشة؛ ما عيدتهاش ولا دوست بالماوس بعدها."}
  end
  local c = clickAt(cx, cy, "left", 1)
  local landed = math.abs(c.afterClick.x - cx) < 3 and
                 math.abs(c.afterClick.y - cy) < 3
  if not landed then
    return {ok = false, error = "ax_mouse_not_landed", method = "mouse",
      outcome_unknown = true, verified = false,
      role = rec.mapped, name = rec.name, cursor = c.final,
      restored = c.restored, front = frontInfo(),
      detail = "الدوسة اتبعتت بس المؤشر ما كانش عند العنصر وقت التحقق، فممكن تكون اتنفذت. بص على الشاشة؛ ما عيدتهاش."}
  end
  return {ok = true, method = "mouse", role = rec.mapped, name = rec.name,
          cursor = c.final, restored = c.restored, front = frontInfo()}
end
local function isCombining(cp)
  return (cp >= 0x300 and cp <= 0x36F) or (cp >= 0x64B and cp <= 0x65F) or
    cp == 0x670 or (cp >= 0x6D6 and cp <= 0x6ED) or
    (cp >= 0x20D0 and cp <= 0x20FF) or (cp >= 0xFE00 and cp <= 0xFE0F) or
    (cp >= 0x1F3FB and cp <= 0x1F3FF)
end
local function graphemeChunks(text, maxG)
  local chunks = {}
  if utf8 and utf8.codes then
    local cur, count, prevZWJ = {}, 0, false
    local function flush()
      if #cur > 0 then
        chunks[#chunks + 1] = table.concat(cur); cur = {}; count = 0
      end
    end
    for _, cp in utf8.codes(text) do
      local joins = isCombining(cp) or cp == 0x200D or prevZWJ
      if not joins and count >= maxG then flush() end
      cur[#cur + 1] = utf8.char(cp)
      if not joins then count = count + 1 end
      prevZWJ = (cp == 0x200D)
    end
    flush()
    return chunks
  end
  -- Byte fallback: never split inside a UTF-8 sequence.
  local i = 1
  while i <= #text do
    local j = math.min(#text, i + maxG * 2)
    while j < #text do
      local b = text:byte(j + 1)
      if b >= 128 and b < 192 then j = j + 1 else break end
    end
    chunks[#chunks + 1] = text:sub(i, j)
    i = j + 1
  end
  return chunks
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
  -- v2.6.0: every capture also carries the real AX tree (bounded,
  -- secure fields excluded) so vision can click by element_token.
  -- AX failure never breaks the screenshot; it is named in the tree.
  local okSnap, snap = pcall(axSnapshot)
  if not okSnap then
    snap = {ok = false, error = "ax_unavailable", detail = tostring(snap)}
  end
  return {ok = true, base64 = best.base64, mime = "image/jpeg",
    screens = diag, screenName = best.name,
    screen = {x = frame.x, y = frame.y, w = frame.w, h = frame.h},
    accessibility = hs.accessibilityState(), front = frontInfo(),
    tree = axTreeText(snap),
    elements = (snap.ok and snap.elements or {}),
    axError = (snap.ok and nil or snap.error),
    axDetail = (snap.ok and nil or snap.detail)}
end
actions.ax_snapshot = function(a) return axSnapshot() end
actions.ax_press = function(a) return axPress(a.token) end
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
  local landed = math.abs(c.afterClick.x - a.x) < 3 and
                 math.abs(c.afterClick.y - a.y) < 3
  return {ok = landed, cursor = c.final, restored = c.restored,
    verified = true, front = frontInfo(),
    detail = (not landed) and
      "الدوسة اتبعتت بس المؤشر ما كانش عند الهدف وقت التحقق (ممكن تكون حركته بنفسك)." or nil}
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
  -- v2.6.0: Unicode typing in grapheme chunks of at most
  -- TYPE_CHUNK_GRAPHEMES (Arabic combining marks/ZWJ never split),
  -- with a stop check between chunks. Honest limit: hs.httpserver is
  -- serial on the main thread, so a stop_input request queued behind
  -- an in-flight type cannot interleave mid-type today; the flag
  -- covers stop-before-start, and the check is here the moment the
  -- server ever yields between requests.
  local text = a.text or ""
  -- Passwords are never typed: if the focused element is a secure
  -- text field, refuse before a single keystroke is sent.
  local focused = axFocusedElement()
  if focused then
    local fRole = axAttr(focused, "AXRole")
    local fSub = axAttr(focused, "AXSubrole")
    if fRole == "AXSecureTextField" or fSub == "AXSecureTextField" then
      return {ok = false, error = "password_field_refused", chunksDone = 0,
        detail = "الخانة المركزة خانة باسورد، فما كتبتش أي حاجة. اكتب الباسورد بنفسك."}
    end
  end
  if stopTypingAt > 0 and
     (hs.timer.secondsSinceEpoch() - stopTypingAt) < 1 then
    stopTypingAt = 0
    return {ok = false, error = "type_stopped", chunksDone = 0,
      detail = "الكتابة اتوقفت قبل ما تبدأ."}
  end
  stopTypingAt = 0
  local okChunks, chunks = pcall(graphemeChunks, text, TYPE_CHUNK_GRAPHEMES)
  if not okChunks or type(chunks) ~= "table" or #chunks == 0 then
    chunks = {text}
  end
  for i, chunk in ipairs(chunks) do
    if i > 1 and stopTypingAt > 0 then
      stopTypingAt = 0
      return {ok = false, error = "type_stopped", chunksDone = i - 1,
        totalChunks = #chunks,
        detail = "الكتابة وقفت بين الأجزاء بعد " .. (i - 1) ..
          " من " .. #chunks .. " جزء."}
    end
    hs.eventtap.keyStrokes(chunk)
    if i < #chunks then hs.timer.usleep(8000) end
  end
  return {ok = true, chunks = #chunks, chars = #text, front = frontInfo()}
end
actions.stop_input = function(a)
  stopTypingAt = hs.timer.secondsSinceEpoch()
  return {ok = true, stopped = true}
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

/* v2.6.0 semantic touch (Opensky-style design, reimplemented):
   element tokens are minted only by the Lua AX snapshot. The bridge
   validates token shape before anything is sent, re-filters element
   names defense-in-depth, and returns honest {ok,error,detail,pane}. */
const ELEMENT_TOKEN_RE = /^ax_[a-f0-9]{16,64}$/;
function cleanElements(list, cap = 64) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const e of list) {
    if (out.length >= cap) break;
    if (!e || !ELEMENT_TOKEN_RE.test(String(e.token || ''))) continue;
    const x = Number(e.x), y = Number(e.y), w = Number(e.w), h = Number(e.h);
    if (![x, y, w, h].every(Number.isFinite)) continue;
    if (x < 0 || x > 1 || y < 0 || y > 1 || w <= 0 || h <= 0 || w > 1 || h > 1) continue;
    const name = cleanDisplay(e.name, 80);
    if (secretLikeName(name)) continue;
    out.push({ token: e.token, role: cleanDisplay(e.role, 24), name, x, y, w, h });
  }
  return out;
}
/* Tree is always rebuilt from cleaned elements + cleaned front info.
   Lua's own tree string is never passed through verbatim: front
   app/window and names are screen data and get the same filtering
   here as everywhere else, whatever an older Lua module sent. */
function buildTree(elements, front, axNote) {
  const f = cleanFront(front) || { app: '', window: '' };
  const lines = [`Front app: ${f.app} — ${f.window}`];
  if (axNote) lines.push(`(AX tree unavailable: ${cleanDisplay(axNote, 160)})`);
  for (const e of elements.slice(0, 48))
    lines.push(`[${e.token}] ${e.role} «${e.name}» (${(e.x + e.w / 2).toFixed(3)},${(e.y + e.h / 2).toFixed(3)})`);
  return lines.join('\n');
}
/* Token-invariant snapshot hash: image + canonical element lines
   (role/name/rounded centre, sorted, NO tokens). Tokens are re-minted
   every snapshot, so hashing the tree text made every capture look
   changed and killed the unchanged-screen guard. */
function snapshotHash(base64, elements) {
  const lines = (elements || []).map(e =>
    `${e.role}|${e.name}|${Math.round((e.x + e.w / 2) * 1000) / 1000},` +
    `${Math.round((e.y + e.h / 2) * 1000) / 1000}`).sort();
  return crypto.createHash('sha1').update(String(base64 || ''))
    .update(lines.join('\n')).digest('hex');
}
function honest(r) {
  if (!r || typeof r !== 'object')
    return { ok: false, error: 'bridge_bad_reply', detail: 'رد مش مفهوم من Hammerspoon.', pane: null };
  const out = { ...r, ok: !!r.ok,
    error: r.ok ? (r.error || null) : (r.error || 'bridge_error'),
    detail: r.detail || null, pane: r.pane || null };
  if (r.front) out.front = cleanFront(r.front);
  return out;
}
/* Actions that change the screen: a transport timeout on one of these
   means it may already have executed and only the reply was lost. */
const MUTATING_ACTIONS = new Set(['click', 'ax_press', 'type', 'key', 'drag', 'scroll']);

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
      if (cause === 'timeout' && MUTATING_ACTIONS.has(action))
        return { ok: false, error: 'outcome_unknown', outcome_unknown: true,
          verified: false, action, pane: null,
          detail: `طلب ${action} عدّى الوقت من غير رد، فممكن تكون اتنفذت فعلًا. بص على الشاشة قبل أي محاولة تانية؛ ما عيدتهاش.` };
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
      const elements = cleanElements(r.elements);
      const front = cleanFront(r.front);
      const tree = buildTree(elements, front,
        r.axError ? (r.axDetail || r.axError) : null);
      const hash = snapshotHash(r.base64, elements);
      return { ok: true, base64: r.base64, mime: r.mime || 'image/png', hash,
               tree, elements, axError: r.axError || null,
               axDetail: r.axDetail || null, front };
    },
    async axSnapshot() {
      const r = await call('ax_snapshot', {}, 10000);
      if (!r.ok) return honest(r);
      const elements = cleanElements(r.elements);
      const front = cleanFront(r.front);
      return { ok: true, error: null, detail: null, pane: null,
               elements, tree: buildTree(elements, front), front };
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
      const token = opts && opts.elementToken;
      if (token != null) {
        /* Semantic press: coordinates are ignored entirely, and a
           malformed token is refused before anything is sent — it
           must never degrade into a coordinate click (least of all
           the old silent (0,0)). */
        if (typeof token !== 'string' || !ELEMENT_TOKEN_RE.test(token))
          return { ok: false, error: 'ax_token_invalid', pane: null,
            detail: 'التوكن شكله غلط، فما بعتش أي دوسة.' };
        return honest(await call('ax_press', { token }));
      }
      const p = toPx(x, y);
      return honest(await call('click', { ...p, button: (opts && opts.button) || 'left',
                             count: (opts && opts.count) || 1 }));
    },
    async drag(x, y, x2, y2) {
      const a = toPx(x, y), b = toPx(x2, y2);
      return honest(await call('drag', { x: a.x, y: a.y, x2: b.x, y2: b.y }));
    },
    async scroll(direction, amount) { return honest(await call('scroll', { direction, amount })); },
    async type(text) { return honest(await call('type', { text: String(text || '') })); },
    async stopInput() { return honest(await call('stop_input', {}, 3000)); },
    /* Fresh front app without a screenshot: capturing would
       invalidate every AX token, so approval binding checks this. */
    async front() {
      const r = honest(await call('cursor', {}, 5000));
      return { ...r, front: cleanFront(r.front) };
    },
    async key(combo) {
      /* Allowlist (safety-policy): unknown combos are refused before
         anything is sent. Destructive combos pass through here only
         because the agent/mac layer confirms them with Mohamed
         first — this bridge has no confirm channel and is never
         called directly by the model. */
      const classified = classifyKey(combo);
      if (classified.kind === 'unknown')
        return { ok: false, error: 'unsupported_key', combo,
                 detail: `المفتاح ${combo} مش في القايمة المسموحة، فما بعتش أي ضغطة.`,
                 pane: null };
      const key = KEYS[classified.key] || classified.key;
      const mods = classified.mods.map(m => MODS[m]).filter(Boolean);
      return honest(await call('key', { mods, key }));
    },
  };
}

module.exports = { createHammerspoonBridge, luaModule, PORT, MARKER,
                   ELEMENT_TOKEN_RE, buildTree, cleanElements, snapshotHash };
