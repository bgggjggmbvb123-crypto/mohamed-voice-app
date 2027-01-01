'use strict';
/* Skydive-style hands on Mohamed's Mac — direct layer.
   Fast native actions she chooses herself (model is the brain; this
   module only executes + verifies). Visual in-app work goes to the
   real Opensky (Mohamed's fork) through opensky-bridge.js — she is
   the voice/brain, Opensky sees/clicks/types; one brain only, no
   page intercept and no home-grown screen agent in this path.
   Safety: destructive/send/pay/password
   actions need explicit confirmation via the injected confirm()
   dialog; passwords are never typed. Every action is audit-logged.
   All OS calls go through injected deps so unit tests run anywhere. */
const fs = require('fs');
const path = require('path');

const { SENSITIVE, PASSWORD_LIKE, classifyKey, cleanDisplay } =
  require('./safety-policy');

function createMacControl(deps) {
  const {
    run,            // (cmd,args)=>Promise<{ok,out,error}>
    osa,            // (script)=>Promise<{ok,out,error}>
    shell,          // {openExternal, openPath}
    clipboard,      // {readText, writeText}
    openskyBridge,  // {runTask(instruction), stop(), isRunning(), health()}
    confirm,        // (message)=>Promise<boolean>
    overlay,        // {show(label), hide(), highlight(x,y,label)}
    auditPath,      // file path or null
    homeDir,
    playMusic,      // existing verified music player from main
    musicControl,   // existing music control from main
    screenSize,     // ()=>{width,height}
    input,          // native CGEvent input (native-input.js) — verified
  } = deps;

  const esc = s => String(s || '').replace(/\\/g, '\\\\').replace(/"/g, '\\"').slice(0, 2000);
  let controlling = false;
  let stopped = false;
  /* Generation guard: every control run (and every stop) bumps the
     generation, so a stale run finishing late can never clear the
     controlling flag of a newer run or report success after a stop. */
  let controlGeneration = 0;

  /* Audit args are evidence, not a transcript: credentials are
     dropped, a control_screen task is redacted + truncated to 80
     chars, and typed/note/clipboard text is recorded as length only
     (it can be a message or a password the regex never saw). */
  function auditArgs(action, args) {
    const safe = { ...(args || {}) };
    delete safe.api_key; delete safe.apiKey;
    delete safe.token; delete safe.password;
    if (typeof safe.text === 'string') {
      if (action === 'control_screen') {
        const original = safe.text;
        safe.text = cleanDisplay(original, 400)
          .replace(/(password|passwd|token|secret|api[_ ]?key|باسورد|كلمة السر)\s*[:=]?\s*\S+/gi, '$1 [redacted]')
          .replace(/\d{6,}/g, '[redacted]')
          .replace(/[A-Za-z0-9_-]{32,}/g, '[redacted]')
          .slice(0, 80) + (original.length > 80 ? '…' : '');
      } else {
        safe.text = `[${safe.text.length} chars]`;
      }
    }
    if (typeof safe.query === 'string') safe.query = cleanDisplay(safe.query, 120);
    return safe;
  }

  function audit(action, args, result) {
    if (!auditPath) return;
    try {
      fs.mkdirSync(path.dirname(auditPath), { recursive: true });
      const safe = auditArgs(action, args);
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
      if (!confirm) return { ok: false, error: 'not_confirmed' };
      const approved = await confirm(
        `هي هتقفل تطبيق «${app}» خالص (ممكن يضيع شغل مش محفوظ).\n\nتوافق؟`);
      if (!approved) return { ok: false, error: 'not_confirmed' };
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
      /* A newline in typed text is an Enter: in a chat/mail field
         that sends. Direct typing has no task/front context here,
         so it always confirms, showing the exact text. */
      if (/\r|\n/.test(text)) {
        if (!confirm) return { ok: false, error: 'not_confirmed' };
        const approved = await confirm(
          `هي هتكتب النص ده وفيه Enter (إرسال محتمل):\n\n«${text.slice(0, 1000)}»\n\nتوافق؟`);
        if (!approved) return { ok: false, error: 'not_confirmed' };
      } else if (!(await guardSensitive(text, 'تكتب نص ممكن يكون حساس'))) return { ok: false, error: 'not_confirmed' };
      if (input) { const r = await input.type(text);
        return { ok: r.ok, text, verified: r.ok && !r.outcome_unknown,
                 outcome_unknown: !!r.outcome_unknown,
                 error: r.ok ? undefined : (r.detail || r.error) }; }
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
        return { ok: r.ok, verified: !!r.verified && !r.outcome_unknown,
                 outcome_unknown: !!r.outcome_unknown, x: r.x, y: r.y,
                 error: r.ok ? undefined : (r.detail || r.error), pane: r.pane }; }
      const r = await osa(`tell application "System Events" to click at {${x}, ${y}}`);
      return { ok: r.ok, x, y, error: r.ok ? undefined : 'محتاجة إذن Accessibility من الإعدادات' };
    },
    async key_press(a) {
      const classified = classifyKey(a.text || '');
      const combo = classified.combo;
      if (classified.kind === 'unknown')
        return { ok: false, error: 'unsupported_key', combo: String(a.text || ''),
                 detail: 'المفتاح ده مش في القايمة المسموحة، فما بعتش أي ضغطة.' };
      if (classified.kind === 'destructive') {
        if (!confirm) return { ok: false, error: 'not_confirmed', combo };
        const approved = await confirm(
          `هي هتدوس ${combo} (مفتاح مدمر: قفل/حذف/خروج).\n\nتوافق؟`);
        if (!approved) return { ok: false, error: 'not_confirmed', combo };
      }
      if (input) { const r = await input.key(combo);
        return { ok: r.ok, combo, outcome_unknown: !!r.outcome_unknown,
                 error: r.ok ? undefined : (r.detail || r.error) }; }
      const mods = { cmd: 'command down', command: 'command down', ctrl: 'control down',
                     alt: 'option down', option: 'option down', shift: 'shift down' };
      const keys = { enter: 36, return: 36, esc: 53, escape: 53, tab: 48, space: 49,
                     delete: 51, left: 123, right: 124, down: 125, up: 126,
                     home: 115, end: 119, pageup: 116, pagedown: 121,
                     f1: 122, f2: 120, f3: 99, f4: 118, f5: 96, f6: 97,
                     f7: 98, f8: 100, f9: 101, f10: 109, f11: 103, f12: 111 };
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
    /* Visual work: the real Opensky via the localhost bridge.
       Opensky owns its own eyes, permissions and review questions —
       the bridge never approves a step for Mohamed; a notice/paused
       result comes back as needs_approval for him to decide in
       Opensky's bar. No API key passes through here: Mohamed enters
       his key inside Opensky itself. */
    async control_screen(a) {
      const instruction = String(a.text || '').trim().slice(0, 2000);
      if (!instruction) return { ok: false, error: 'empty_instruction' };
      if (!openskyBridge) return { ok: false,
        error: 'opensky_bridge_unavailable',
        detail: 'جسر Opensky مش مربوط في التطبيق، فالتحكم البصري واقف.' };
      /* Claim the flag before any await so a second call is refused
         instead of racing the first into the bridge. */
      if (controlling || (openskyBridge.isRunning && openskyBridge.isRunning()))
        return { ok: false, error: 'already_controlling',
                 detail: 'هي بتتحكم في الشاشة دلوقتي. قول «وقفي» الأول أو استنى تخلص.' };
      const generation = ++controlGeneration;
      stopped = false; controlling = true;
      try {
        const result = await openskyBridge.runTask(instruction);
        if (generation !== controlGeneration || stopped ||
            (result && result.stopped))
          return { ok: false, stopped: true, error: 'stopped_by_mohamed',
                   detail: 'وقفنا قبل أي خطوة جديدة. دوسة أو كتابة بدأت خلاص ممكن تكون كملت، بص على الشاشة.' };
        return result;
      } finally {
        /* Only the current generation owns the flag: a stale run
           finishing after a stop + new run must not clear it. */
        if (generation === controlGeneration) controlling = false;
      }
    },
    async stop_control() {
      const r = openskyBridge ? await openskyBridge.stop()
        : { ok: false, stopped: false, error: 'opensky_bridge_unavailable',
            detail: 'ما قدرتش أأكد الوقف، بص على الشاشة واقفل Opensky لو لسه بيتحرك.' };
      /* H1c: an unconfirmed stop is NOT ok. Keep controlling (and
         the generation) so no new run starts over a task that may
         still be moving, and its real outcome is not masked. */
      if (!r || r.ok !== true) {
        return { ok: false, stopped: false, stop_requested: true,
                 error: (r && r.error) || 'stop_unconfirmed', bridge: r,
                 detail: (r && r.detail) ||
                   'ما قدرتش أأكد الوقف، بص على الشاشة واقفل Opensky لو لسه بيتحرك.' };
      }
      stopped = true;
      controlGeneration++; // invalidate the in-flight run's claim
      controlling = false;
      if (overlay) overlay.hide();
      return { ok: true, stopped: true, stop_requested: true,
               in_flight_may_complete: true, bridge: r,
               detail: 'طلبنا الوقف من Opensky واتأكدنا إنه وصل: خطوات جديدة مش هتبدأ، بس دوسة أو كتابة بدأت خلاص ممكن تكمل. بص على الشاشة.' };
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
