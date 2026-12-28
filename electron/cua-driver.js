'use strict';
/* Cua Driver (trycua/cua, MIT) embedded as HER HANDS only.
   She stays the brain (Pipecat/Gemini). The pinned cua-driver binary is
   bundled inside this app and spawned DIRECTLY from Electron main in
   embedded mode (CUA_DRIVER_EMBEDDED=1), so macOS TCC attributes
   Accessibility/Screen Recording to THIS app (Mohamed Voice Assistant,
   com.mohamed.voiceassistant) — the grant Mohamed already gave — not to
   a stray helper identity. That identity mismatch is what killed the
   previous Swift helper. No Freefall, no Cua Spaces/cloud, no AGPL
   perception extension. Telemetry forced off via env on every spawn. */
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

const CUA_VERSION = '0.87.0';
const CUA_ASSET = 'cua-driver-rs-0.87.0-darwin-arm64-binary.tar.gz';
const CUA_SHA256 = '83cd50380a000016da3e90df7fb8a4c69337634d8572573c60f4ae667858dc59';
const HOST_BUNDLE_ID = 'com.mohamed.voiceassistant';

function cuaEnv(base) {
  return Object.assign({}, base || process.env, {
    CUA_DRIVER_EMBEDDED: '1',
    CUA_DRIVER_HOST_BUNDLE_ID: HOST_BUNDLE_ID,
    CUA_DRIVER_PERMISSION_MODE: 'standard',
    CUA_DRIVER_RS_TELEMETRY_ENABLED: 'false',
    CUA_DRIVER_TELEMETRY_ENABLED: 'false',
    CUA_TELEMETRY: '0',
    DO_NOT_TRACK: '1',
  });
}

function parseToolResult(result) {
  if (!result || typeof result !== 'object') return { ok: false, error: 'empty_driver_result' };
  const structured = result.structuredContent || null;
  const content = Array.isArray(result.content) ? result.content : [];
  const text = content.filter(c => c && c.type === 'text').map(c => c.text || '').join('\n');
  const image = content.find(c => c && c.type === 'image' && c.data) || null;
  if (result.isError) return { ok: false, error: 'driver_error', detail: text.slice(0, 600), structured };
  return { ok: true, structured, text, image };
}

function createCuaDriver(deps) {
  deps = deps || {};
  const spawnFn = deps.spawn || spawn;
  const binaryPath = deps.binaryPath;
  const socketPath = deps.socketPath ||
    path.join(os.tmpdir(), 'mohamed-voice-cua-' + process.pid + '.sock');
  const log = deps.log || (() => {});
  let daemon = null, proxy = null, nextId = 1, buffer = '';
  const pending = new Map();
  let starting = null, lastShot = null;

  function binaryExists() { try { return !!binaryPath && fs.existsSync(binaryPath); } catch (e) { return false; } }

  function onData(chunk) {
    buffer += chunk.toString('utf8');
    let i;
    while ((i = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, i).trim(); buffer = buffer.slice(i + 1);
      if (!line) continue;
      let msg; try { msg = JSON.parse(line); } catch (e) { continue; }
      if (msg.id != null && pending.has(msg.id)) {
        const p = pending.get(msg.id); pending.delete(msg.id);
        if (msg.error) p.reject(new Error('cua rpc: ' + JSON.stringify(msg.error).slice(0, 300)));
        else p.resolve(msg.result);
      }
    }
  }
  function send(obj) { proxy.stdin.write(JSON.stringify(obj) + '\n'); }
  function rpc(method, params, timeoutMs) {
    return new Promise((resolve, reject) => {
      const id = nextId++;
      const t = setTimeout(() => { pending.delete(id); reject(new Error('cua timeout ' + method)); }, timeoutMs || 30000);
      pending.set(id, { resolve: v => { clearTimeout(t); resolve(v); },
                        reject: e => { clearTimeout(t); reject(e); } });
      try { send({ jsonrpc: '2.0', id, method, params: params || {} }); }
      catch (e) { pending.delete(id); clearTimeout(t); reject(e); }
    });
  }

  async function start() {
    if (proxy && !proxy.killed) return { ok: true };
    if (starting) return starting;
    starting = (async () => {
      if (!binaryExists())
        return { ok: false, error: 'cua_binary_missing',
          detail: 'أداة التحكم (Cua Driver) مش موجودة جوّه التطبيق.' };
      try { fs.unlinkSync(socketPath); } catch (e) {}
      const env = cuaEnv();
      daemon = spawnFn(binaryPath, ['serve', '--embedded', '--socket', socketPath],
        { env, stdio: ['ignore', 'pipe', 'pipe'] });
      daemon.stderr.on('data', d => log('[cua-daemon] ' + String(d).slice(0, 300)));
      daemon.on('exit', () => { daemon = null; });
      const deadline = Date.now() + 15000;
      while (!fs.existsSync(socketPath)) {
        if (Date.now() > deadline) return { ok: false, error: 'cua_daemon_timeout' };
        await new Promise(r => setTimeout(r, 120));
      }
      proxy = spawnFn(binaryPath,
        ['mcp', '--embedded', '--legacy-mcp', '--socket', socketPath],
        { env, stdio: ['pipe', 'pipe', 'pipe'] });
      proxy.stdout.on('data', onData);
      proxy.stderr.on('data', d => log('[cua-mcp] ' + String(d).slice(0, 300)));
      proxy.on('exit', () => {
        for (const p of pending.values()) p.reject(new Error('cua driver exited'));
        pending.clear(); proxy = null;
      });
      await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {},
        clientInfo: { name: 'mohamed-voice-assistant', version: '2.3.0' } }, 15000);
      send({ jsonrpc: '2.0', method: 'notifications/initialized' });
      return { ok: true };
    })();
    try { return await starting; } finally { starting = null; }
  }

  async function callTool(name, args, timeoutMs) {
    const s = await start();
    if (!s.ok) return s;
    try {
      const result = await rpc('tools/call', { name, arguments: args || {} }, timeoutMs || 30000);
      return parseToolResult(result);
    } catch (e) {
      return { ok: false, error: 'cua_call_failed', detail: String((e && e.message) || e) };
    }
  }

  async function checkPermissions() {
    const r = await callTool('check_permissions', {});
    if (!r.ok) return r;
    const st = r.structured || {};
    return { ok: true, accessibility: !!st.accessibility,
      screenRecording: !!st.screen_recording,
      source: st.source || {},
      identity: (st.source && (st.source.responsible_bundle_id || st.source.host_bundle_id)) || HOST_BUNDLE_ID,
      attribution: (st.source && st.source.attribution) || 'unknown', raw: st };
  }

  /* Screenshot + (best effort) front window AX tree for element actions. */
  async function capture() {
    const r = await callTool('get_desktop_state', { max_image_dimension: 1280 }, 30000);
    if (!r.ok || !r.image)
      return { ok: false, error: (r && (r.detail || r.error)) ||
        'محتاجة إذن Screen Recording لـ Mohamed Voice Assistant من الإعدادات' };
    const buf = Buffer.from(r.image.data, 'base64');
    const st = r.structured || {};
    lastShot = { width: st.screenshot_width || st.width || 1280,
                 height: st.screenshot_height || st.height || 800,
                 captureId: st.capture_id || null };
    let tree = '';
    try {
      const lw = await callTool('list_windows', {}, 10000);
      const wins = (lw.structured && (lw.structured.windows || lw.structured)) || [];
      const front = (Array.isArray(wins) ? wins : [])
        .filter(w => w && w.pid && (w.window_id != null))
        .sort((a, b) => ((b.width || 0) * (b.height || 0)) - ((a.width || 0) * (a.height || 0)))[0];
      if (front) {
        const ws = await callTool('get_window_state',
          { pid: front.pid, window_id: front.window_id, include_screenshot: false,
            tree_format: 'elements' }, 15000);
        if (ws.ok) tree = JSON.stringify(ws.structured || {}).slice(0, 6000);
      }
    } catch (e) { /* tree is best-effort; screenshot still grounds her */ }
    return { ok: true, mime: r.image.mimeType || 'image/png',
      base64: r.image.data, tree,
      hash: crypto.createHash('sha1').update(buf).digest('hex') };
  }

  function px(x, y) {
    const w = (lastShot && lastShot.width) || 1280;
    const h = (lastShot && lastShot.height) || 800;
    return { x: Math.round(Math.max(0, Math.min(1, x)) * w),
             y: Math.round(Math.max(0, Math.min(1, y)) * h),
             coordinate_space: { width: w, height: h } };
  }
  const desktop = { kind: 'desktop', display_id: 'primary' };

  async function click(x, y, opts) {
    opts = opts || {};
    if (opts.elementToken) {
      const r = await callTool('click', { element_token: opts.elementToken });
      return r.ok ? { ok: true, via: 'ax' } : r;
    }
    const p = px(x, y);
    /* Foreground delivery: Mohamed watches her work on his screen; the
       background rung refuses over background apps. Foreground moves the
       real pointer (Skydive feel) and restores prior frontmost app. */
    const r = await callTool('click', Object.assign(
      { target: desktop, delivery_mode: 'foreground' }, p));
    return r.ok ? { ok: true, via: 'cua' } : r;
  }
  async function move(x, y) {
    const p = px(x, y);
    const r = await callTool('hover', Object.assign(
      { target: desktop, delivery_mode: 'foreground', scope: 'desktop' }, p));
    return r.ok ? { ok: true } : r;
  }
  async function type(text) {
    const r = await callTool('type_text',
      { text: String(text || ''), target: desktop, delivery_mode: 'foreground' }, 60000);
    return r.ok ? { ok: true } : r;
  }
  async function key(combo) {
    const parts = String(combo || '').toLowerCase().split('+').map(s => s.trim()).filter(Boolean);
    if (!parts.length) return { ok: false, error: 'empty_key' };
    const mods = parts.slice(0, -1).map(m => ({ command: 'cmd', control: 'ctrl', alt: 'option' }[m] || m));
    const keyName = { enter: 'return', esc: 'escape', del: 'delete' }[parts[parts.length - 1]] || parts[parts.length - 1];
    const r = mods.length
      ? await callTool('hotkey', { keys: mods.concat([keyName]), target: desktop, delivery_mode: 'foreground' })
      : await callTool('press_key', { key: keyName, target: desktop, delivery_mode: 'foreground' });
    if (r.ok) return { ok: true };
    /* Older/other builds may only expose press_key with modifiers. */
    const r2 = await callTool('press_key',
      { key: keyName, modifiers: mods, target: desktop, delivery_mode: 'foreground' });
    return r2.ok ? { ok: true } : r;
  }
  async function scroll(direction, amount) {
    const r = await callTool('scroll', { target: desktop, delivery_mode: 'foreground',
      direction: direction === 'up' ? 'up' : 'down',
      amount: Math.max(1, Math.min(10, Number(amount) || 3)) });
    return r.ok ? { ok: true } : r;
  }
  async function drag(x1, y1, x2, y2) {
    const a = px(x1, y1), b = px(x2, y2);
    const r = await callTool('drag', { target: desktop, delivery_mode: 'foreground',
      from_x: a.x, from_y: a.y, to_x: b.x, to_y: b.y,
      coordinate_space: a.coordinate_space });
    return r.ok ? { ok: true } : r;
  }
  async function status() {
    if (!binaryExists()) return { ok: false, error: 'cua_binary_missing' };
    const p = await checkPermissions();
    return p.ok ? { ok: true, permissions: p } : p;
  }
  function stop() {
    try { if (proxy) proxy.kill(); } catch (e) {}
    try { if (daemon) daemon.kill(); } catch (e) {}
    proxy = null; daemon = null;
    return { ok: true };
  }
  /* After a grant change TCC answers are cached per process: restart. */
  async function restart() { stop(); await new Promise(r => setTimeout(r, 300)); return start(); }

  return { start, stop, restart, callTool, checkPermissions, capture,
           click, move, type, key, scroll, drag, status,
           version: CUA_VERSION };
}

module.exports = { createCuaDriver, cuaEnv, parseToolResult,
                   CUA_VERSION, CUA_ASSET, CUA_SHA256, HOST_BUNDLE_ID };
