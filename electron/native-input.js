'use strict';
/* Client for the bundled native control helper (Swift, CGEvents).
   Replaces System Events/osascript input, which silently failed on
   Mohamed's Mac despite Accessibility being granted (Automation TCC /
   identity mismatch) — v2.2.0. Every click/move is verified by cursor
   readback from the helper; if input is blocked we return
   input_blocked with the exact permission to fix, never loop silently.
   Coordinate space: global logical POINTS. Screenshot/vision coords are
   normalized 0-1 over the captured display's bounds (points), so Retina
   scaleFactor never enters the math; display origin handles
   multi-display offsets. */
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');

/* normalized (0-1 over display bounds) -> global points */
function normalizedToGlobal(nx, ny, bounds) {
  return {
    x: Math.round(bounds.x + Math.max(0, Math.min(1, nx)) * bounds.width),
    y: Math.round(bounds.y + Math.max(0, Math.min(1, ny)) * bounds.height),
  };
}
/* screenshot pixels -> global points (Retina: px = points * scale) */
function screenshotPxToGlobal(px, py, shot, bounds) {
  return normalizedToGlobal(px / shot.width, py / shot.height, bounds);
}
function globalToNormalized(gx, gy, bounds) {
  return { x: (gx - bounds.x) / bounds.width, y: (gy - bounds.y) / bounds.height };
}

const KEY_CODES = {
  enter: 36, return: 36, tab: 48, space: 49, delete: 51, backspace: 51,
  esc: 53, escape: 53, left: 123, right: 124, down: 125, up: 126,
  home: 115, end: 119, pageup: 116, pagedown: 121,
  a: 0, s: 1, d: 2, f: 3, h: 4, g: 5, z: 6, x: 7, c: 8, v: 9, b: 11,
  q: 12, w: 13, e: 14, r: 15, y: 16, t: 17, o: 31, u: 32, i: 34, p: 35,
  l: 37, j: 38, k: 40, n: 45, m: 46,
  '1': 18, '2': 19, '3': 20, '4': 21, '5': 23, '6': 22, '7': 26, '8': 28,
  '9': 25, '0': 29, '-': 27, '=': 24, '[': 33, ']': 30, ';': 41, "'": 39,
  ',': 43, '.': 47, '/': 44, '\\': 42, '`': 50,
};
const FLAG = { cmd: 1 << 20, command: 1 << 20, shift: 1 << 17,
               alt: 1 << 19, option: 1 << 19, ctrl: 1 << 18, control: 1 << 18 };
function parseCombo(combo) {
  const parts = String(combo || '').toLowerCase().split('+').map(p => p.trim()).filter(Boolean);
  if (!parts.length) return null;
  const key = parts[parts.length - 1];
  if (KEY_CODES[key] == null) return null;
  let flags = 0;
  for (const mod of parts.slice(0, -1)) {
    if (FLAG[mod] == null) return null;
    flags |= FLAG[mod];
  }
  return { keyCode: KEY_CODES[key], flags };
}

/* Which permission is actually missing, in plain Arabic + exact pane. */
function permissionDiagnosis(status) {
  if (!status) return null;
  if (status.accessibility === false)
    return { missing: 'accessibility', pane: 'Privacy_Accessibility',
      detail: 'إذن Accessibility مش مفعّل للتطبيق. افتح الإعدادات وفعّل «Mohamed Voice Assistant»، ولو موجود ومفعّل شيله وارجع ضيفه (نسخة قديمة ممكن تكون سايبة مدخل بايظ).' };
  if (status.screenRecording && status.screenRecording !== 'granted')
    return { missing: 'screen', pane: 'Privacy_ScreenCapture',
      detail: 'إذن Screen Recording مش مفعّل للتطبيق، فهي مش شايفة الشاشة أصلًا.' };
  return null;
}

function helperPath(app) {
  const candidates = [];
  if (process.resourcesPath)
    candidates.push(path.join(process.resourcesPath, 'native', 'mohamed-control-helper'));
  candidates.push(path.join(__dirname, 'native', 'mohamed-control-helper'));
  if (app && app.getAppPath)
    candidates.push(path.join(app.getAppPath(), 'electron', 'native', 'mohamed-control-helper'));
  return candidates.find(p => { try { return fs.existsSync(p); } catch (e) { return false; } }) || candidates[0];
}

function createNativeInput(deps = {}) {
  const spawnFn = deps.spawn || spawn;
  const binPath = deps.binPath || helperPath(deps.app);
  const getBounds = deps.getBounds || (() => ({ x: 0, y: 0, width: 1440, height: 900 }));
  let proc = null, buf = '', nextId = 1;
  const pending = new Map();

  function ensure() {
    if (proc && !proc.killed) return proc;
    proc = spawnFn(binPath, [], { stdio: ['pipe', 'pipe', 'pipe'] });
    buf = '';
    proc.stdout.on('data', d => {
      buf += d.toString();
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        try {
          const msg = JSON.parse(line);
          const p = pending.get(msg.id);
          if (p) { pending.delete(msg.id); p(msg); }
        } catch (e) { /* ignore non-JSON */ }
      }
    });
    proc.on('exit', () => {
      for (const p of pending.values()) p({ ok: false, error: 'helper_exited' });
      pending.clear(); proc = null;
    });
    proc.on('error', () => {
      for (const p of pending.values()) p({ ok: false, error: 'helper_missing' });
      pending.clear(); proc = null;
    });
    return proc;
  }

  function send(cmd, args = {}, timeoutMs = 8000) {
    return new Promise(resolve => {
      let p;
      try { p = ensure(); } catch (e) { return resolve({ ok: false, error: 'helper_missing' }); }
      const id = nextId++;
      const timer = setTimeout(() => {
        if (pending.delete(id)) resolve({ ok: false, error: 'helper_timeout' });
      }, timeoutMs);
      pending.set(id, msg => { clearTimeout(timer); resolve(msg); });
      try { p.stdin.write(JSON.stringify({ id, cmd, ...args }) + '\n'); }
      catch (e) { pending.delete(id); clearTimeout(timer); resolve({ ok: false, error: 'helper_missing' }); }
    });
  }

  const blocked = r => ({
    ok: false, verified: false, error: 'input_blocked',
    detail: 'الدوسة ما وصلتش للشاشة رغم المحاولة. غالبًا إذن Accessibility للتطبيق مش واصل فعليًا: افتح «أذونات التحكم»، شيل «Mohamed Voice Assistant» من Accessibility وارجع ضيفه وفعّله، وبعدين جرّب «اختبار التحكم» من أيقونة التراي.',
    pane: 'Privacy_Accessibility', helper: r,
  });

  return {
    binPath,
    async status() {
      const r = await send('status');
      if (!r.ok) return { ok: false, error: r.error || 'helper_missing',
        detail: 'أداة التحكم الداخلية مش موجودة في النسخة دي.' };
      return { ok: true, accessibilityTrusted: !!r.accessibilityTrusted,
               screenCapture: !!r.screenCapture, cursor: r.cursor };
    },
    async move(nx, ny) {
      const g = normalizedToGlobal(nx, ny, getBounds());
      const r = await send('move', g);
      if (!r.ok || r.verified === false) return blocked(r);
      return { ok: true, verified: true, ...g, cursor: r.cursor };
    },
    async click(nx, ny, opts = {}) {
      const g = normalizedToGlobal(nx, ny, getBounds());
      const r = await send('click', { ...g, button: opts.button || 'left', count: opts.count || 1 });
      if (!r.ok || r.verified === false) return blocked(r);
      return { ok: true, verified: true, ...g, cursor: r.cursor };
    },
    async drag(nx, ny, nx2, ny2) {
      const a = normalizedToGlobal(nx, ny, getBounds());
      const b = normalizedToGlobal(nx2, ny2, getBounds());
      const r = await send('drag', { x: a.x, y: a.y, x2: b.x, y2: b.y }, 12000);
      if (!r.ok || r.verified === false) return blocked(r);
      return { ok: true, verified: true };
    },
    async type(text) {
      const r = await send('type', { text: String(text).slice(0, 2000) }, 15000);
      if (!r.ok) return blocked(r);
      return { ok: true, chars: r.chars };
    },
    async key(combo) {
      const parsed = parseCombo(combo);
      if (!parsed) return { ok: false, error: 'unsupported_key', combo };
      const r = await send('key', parsed);
      if (!r.ok) return blocked(r);
      return { ok: true, combo };
    },
    async scroll(direction, amount) {
      const dy = (direction === 'up' ? 1 : -1) * Math.max(1, Math.min(10, amount || 3)) * 120;
      const r = await send('scroll', { dy, dx: 0 });
      return { ok: !!r.ok, error: r.ok ? undefined : 'scroll_failed' };
    },
    async cursor() {
      const r = await send('cursor');
      return r.ok ? { ok: true, cursor: r.cursor } : { ok: false, error: r.error };
    },
    stop() { try { if (proc) proc.kill(); } catch (e) {} proc = null; },
  };
}

module.exports = { createNativeInput, normalizedToGlobal, screenshotPxToGlobal,
                   globalToNormalized, parseCombo, permissionDiagnosis, helperPath };
