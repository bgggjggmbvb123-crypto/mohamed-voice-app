'use strict';
/* Skydive-style hands on Mohamed's Mac — direct layer.
   Fast native actions she chooses herself (model is the brain; this
   module only executes + verifies). Visual in-app work goes to HER
   OWN screen agent (screen-agent.js — no Freefall, Mohamed rejected
   it as slow). Safety: destructive/send/pay/password
   actions need explicit confirmation via the injected confirm()
   dialog; passwords are never typed. Every action is audit-logged.
   All OS calls go through injected deps so unit tests run anywhere. */
const fs = require('fs');
const path = require('path');

const SENSITIVE = /(send|ارسال|ابعت|delete|احذف|امسح|pay|ادفع|دفع|password|كلمة سر|باسورد|transfer|حوّل|حول فلوس|purchase|اشتري)/i;
const PASSWORD_LIKE = /(password|passwd|كلمة السر|الباسورد)/i;

function createMacControl(deps) {
  const {
    run,            // (cmd,args)=>Promise<{ok,out,error}>
    osa,            // (script)=>Promise<{ok,out,error}>
    shell,          // {openExternal, openPath}
    clipboard,      // {readText, writeText}
    screenAgent,    // {run(instruction, apiKey), stop, isRunning}
    confirm,        // (message)=>Promise<boolean>
    overlay,        // {show(label), hide(), highlight(x,y,label)}
    auditPath,      // file path or null
    homeDir,
    playMusic,      // existing verified music player from main
    musicControl,   // existing music control from main
    screenSize,     // ()=>{width,height}
    input,          // native CGEvent input (native-input.js) — verified
    permissions,    // ()=>({accessibility, screenRecording, microphone})
    cuaPermissions, // async ()=>driver check_permissions (TCC identity truth)
    openPermission, // (which)=>void opens exact Settings pane
  } = deps;

  const esc = s => String(s || '').replace(/\\/g, '\\\\').replace(/"/g, '\\"').slice(0, 2000);
  let controlling = false;
  let stopped = false;

  function audit(action, args, result) {
    if (!auditPath) return;
    try {
      fs.mkdirSync(path.dirname(auditPath), { recursive: true });
      const safe = { ...args }; delete safe.api_key;
      if (safe.text && PASSWORD_LIKE.test(String(safe.text))) safe.text = '[redacted]';
      fs.appendFileSync(auditPath, JSON.stringify({
        at: new Date().toISOString(), action, args: safe,
        ok: !!(result && result.ok),
        error: result && result.error ? String(result.error).slice(0, 200) : undefined,
      }) + '\n');
    } catch (e) { /* audit must never break control */ }
  }

  async function guardSensitive(text, what) {
    if (!SENSITIVE.test(String(text || ''))) return true;
    if (!confirm) return false;
    return confirm(`هي عايزة تعمل: ${what}\n\n«${String(text).slice(0, 300)}»\n\nتوافق؟`);
  }

  const actions = {
    async open_app(a) {
      const app = String(a.app || a.text || '').trim().slice(0, 80);
      if (!app || /[;|&$`]/.test(app)) return { ok: false, error: 'bad_app_name' };
      const r = await run('open', ['-a', app]);
      return { ok: r.ok, app, error: r.ok ? undefined : `التطبيق ${app} مش متثبت أو اسمه غلط` };
    },
    async quit_app(a) {
      const app = String(a.app || a.text || '').trim().slice(0, 80);
      if (!app || /[";]/.test(app)) return { ok: false, error: 'bad_app_name' };
      const r = await osa(`tell application "${esc(app)}" to quit`);
      return { ok: r.ok, app, error: r.ok ? undefined : r.error };
    },
    async write_note(a) {
      const text = String(a.text || '').slice(0, 2000);
      if (!text.trim()) return { ok: false, error: 'empty_text' };
      const script = 'tell application "Notes" to activate\n' +
        `tell application "Notes" to make new note with properties {body:"${esc(text).replace(/\n/g, '<br>')}"}`;
      const r = await osa(script);
      return { ok: r.ok, app: 'Notes', text, verified: r.ok, error: r.ok ? undefined : r.error };
    },
    async type_text(a) {
      const text = String(a.text || '').slice(0, 2000);
      if (!text) return { ok: false, error: 'empty_text' };
      if (PASSWORD_LIKE.test(text)) return { ok: false, error: 'password_refused', detail: 'Never type passwords.' };
      if (!(await guardSensitive(text, 'تكتب نص ممكن يكون حساس'))) return { ok: false, error: 'not_confirmed' };
      if (input) { const r = await input.type(text);
        return { ok: r.ok, text, verified: r.ok, error: r.ok ? undefined : (r.detail || r.error) }; }
      const r = await osa(`tell application "System Events" to keystroke "${esc(text)}"`);
      return { ok: r.ok, text, error: r.ok ? undefined : 'محتاجة إذن Accessibility من الإعدادات' };
    },
    async play_music(a) {
      const r = await playMusic(a.query || a.text || '', a.platform === 'spotify' ? 'spotify' : 'youtube');
      return { ...r };
    },
    async music_control(a) {
      return musicControl(String(a.text || 'pause'), a.value);
    },
    async set_volume(a) {
      const v = Math.max(0, Math.min(100, Math.round(Number(a.value) || 0)));
      const r = await osa(`set volume output volume ${v}`);
      const check = await osa('output volume of (get volume settings)');
      const actual = parseInt(String(check.out || '').trim(), 10);
      return { ok: r.ok && actual === v, volume: actual, verified: actual === v };
    },
    async open_url(a) {
      const url = String(a.text || a.query || '').trim();
      if (!/^https?:\/\//.test(url)) return { ok: false, error: 'bad_url' };
      await shell.openExternal(url);
      return { ok: true, url };
    },
    async open_file(a) {
      const target = String(a.text || '').replace(/^~/, homeDir || '');
      if (!target.startsWith('/')) return { ok: false, error: 'path_must_be_absolute' };
      if (!(await guardSensitive(target, 'تفتح ملف'))) return { ok: false, error: 'not_confirmed' };
      const err = await shell.openPath(target);
      return { ok: !err, path: target, error: err || undefined };
    },
    async clipboard_write(a) {
      clipboard.writeText(String(a.text || ''));
      return { ok: clipboard.readText() === String(a.text || ''), verified: true };
    },
    async clipboard_read() {
      return { ok: true, text: clipboard.readText().slice(0, 2000) };
    },
    async screenshot() {
      const dir = path.join(homeDir || '/tmp', 'Pictures', 'MohamedVoice');
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, `screen-${Date.now()}.png`);
      const r = await run('screencapture', ['-x', file]);
      const exists = r.ok && fs.existsSync(file) && fs.statSync(file).size > 0;
      return { ok: exists, path: file, verified: exists,
               error: exists ? undefined : 'محتاجة إذن Screen Recording من الإعدادات' };
    },
    async highlight(a) {
      const x = Math.max(0, Math.min(1, Number(a.value) || 0));
      const y = Math.max(0, Math.min(1, Number(a.extra) || 0));
      if (overlay) overlay.highlight(x, y, String(a.text || ''));
      return { ok: true, x, y };
    },
    async click_point(a) {
      const size = screenSize ? screenSize() : { width: 1440, height: 900 };
      const x = Math.round(Math.max(0, Math.min(1, Number(a.value) || 0)) * size.width);
      const y = Math.round(Math.max(0, Math.min(1, Number(a.extra) || 0)) * size.height);
      if (overlay) overlay.highlight(x / size.width, y / size.height, '');
      if (input) { const r = await input.click(Number(a.value) || 0, Number(a.extra) || 0);
        return { ok: r.ok, verified: !!r.verified, x: r.x, y: r.y,
                 error: r.ok ? undefined : (r.detail || r.error), pane: r.pane }; }
      const r = await osa(`tell application "System Events" to click at {${x}, ${y}}`);
      return { ok: r.ok, x, y, error: r.ok ? undefined : 'محتاجة إذن Accessibility من الإعدادات' };
    },
    async key_press(a) {
      const combo = String(a.text || '').toLowerCase().trim();
      if (input) { const r = await input.key(combo);
        return { ok: r.ok, combo, error: r.ok ? undefined : (r.detail || r.error) }; }
      const mods = { cmd: 'command down', command: 'command down', ctrl: 'control down',
                     alt: 'option down', option: 'option down', shift: 'shift down' };
      const keys = { enter: 36, return: 36, esc: 53, escape: 53, tab: 48, space: 49,
                     delete: 51, left: 123, right: 124, down: 125, up: 126 };
      const parts = combo.split('+').map(p => p.trim()).filter(Boolean);
      const key = parts[parts.length - 1];
      const using = parts.slice(0, -1).map(p => mods[p]).filter(Boolean);
      let script;
      if (keys[key] != null) {
        script = `tell application "System Events" to key code ${keys[key]}` +
          (using.length ? ` using {${using.join(', ')}}` : '');
      } else if (/^[a-z0-9]$/.test(key)) {
        script = `tell application "System Events" to keystroke "${key}"` +
          (using.length ? ` using {${using.join(', ')}}` : '');
      } else return { ok: false, error: 'unsupported_key', combo };
      const r = await osa(script);
      return { ok: r.ok, combo, error: r.ok ? undefined : 'محتاجة إذن Accessibility من الإعدادات' };
    },
    /* Visual screen agent: HER OWN eyes+hands (screen-agent.js).
       Screenshot -> vision model -> ring -> click/type -> verify.
       No Freefall. She stays the voice; he can steer/stop anytime. */
    async control_screen(a) {
      const instruction = String(a.text || '').trim().slice(0, 2000);
      if (!instruction) return { ok: false, error: 'empty_instruction' };
      if (!screenAgent) return { ok: false, error: 'screen_agent_unavailable' };
      if (!a.api_key) return { ok: false, error: 'no_api_key',
        detail: 'محتاجة مفتاح Gemini في إعدادات التطبيق عشان تشوف الشاشة.' };
      if (cuaPermissions) {
        const cp = await cuaPermissions().catch(() => null);
        if (cp && cp.ok && (!cp.accessibility || !cp.screenRecording)) {
          if (openPermission) openPermission(cp.accessibility ? 'screen' : 'accessibility');
          return { ok: false, error: 'permission_missing',
            detail: 'التحكم مش واصل: Accessibility=' + cp.accessibility +
              ' ScreenRecording=' + cp.screenRecording +
              '، والهوية اللي الماك شايفها: ' + (cp.identity || '') +
              ' (' + (cp.attribution || '') + '). فعّل الإذن لـ «Mohamed Voice Assistant» نفسه، ولو موجود شيله وارجع ضيفه، وبعدين «اختبار التحكم».' };
        }
      } else if (permissions) {
        const st = permissions();
        if (st && st.accessibility === false) {
          if (openPermission) openPermission('accessibility');
          return { ok: false, error: 'permission_missing_accessibility',
            detail: 'إذن Accessibility مش مفعّل لـ «Mohamed Voice Assistant». فتحتلك صفحة الإعدادات: فعّله، ولو موجود ومفعّل شيله وارجع ضيفه، وبعدين جرّب «اختبار التحكم» من التراي.' };
        }
        if (st && st.screenRecording && st.screenRecording !== 'granted') {
          if (openPermission) openPermission('screen');
          return { ok: false, error: 'permission_missing_screen',
            detail: 'إذن Screen Recording مش مفعّل لـ «Mohamed Voice Assistant»، فهي مش شايفة الشاشة. فتحتلك صفحة الإعدادات عشان تفعّله.' };
        }
      }
      stopped = false; controlling = true;
      try {
        const result = await screenAgent.run(instruction, a.api_key);
        if (stopped || (result && result.stopped))
          return { ok: false, stopped: true, error: 'stopped_by_mohamed' };
        return result;
      } finally { controlling = false; }
    },
    async stop_control() {
      stopped = true;
      const r = screenAgent ? screenAgent.stop() : { ok: true };
      controlling = false;
      if (overlay) overlay.hide();
      return { ok: true, stopped: true, agent: r };
    },
  };

  async function execute(action, args = {}) {
    const fn = actions[action];
    if (!fn) return { ok: false, error: 'unknown_action', action };
    let result;
    try { result = await fn(args || {}); }
    catch (e) { result = { ok: false, error: String((e && e.message) || e) }; }
    audit(action, args || {}, result);
    return result;
  }

  return { execute, isControlling: () => controlling, SENSITIVE };
}

module.exports = { createMacControl };
