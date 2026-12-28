'use strict';
/* HER OWN Skydive-style screen agent (Mohamed, 2026-12-28: «اعمل اداه
   تكون نفس اسكاي دايف م نربطه ب فري بول... انا عاوزاها هي الي تعمل»).
   No Freefall anywhere: screenshot -> fast vision model picks ONE next
   action as JSON -> pointing ring moves to the target -> native input
   executes -> re-screenshot verifies -> loop. All OS/model calls are
   injected deps so the loop is unit-testable anywhere.
   Safety: send/delete/pay actions need Mohamed's explicit on-screen
   confirmation; passwords are never typed; stop is instant. */

const SENSITIVE = /(send|ارسال|ابعت|delete|احذف|امسح|pay|ادفع|دفع|password|كلمة سر|باسورد|transfer|حوّل|purchase|اشتري|confirm order|place order)/i;
const PASSWORD_LIKE = /(password|passwd|كلمة السر|الباسورد)/i;

const VISION_PROMPT = `You are the eyes and hands of Mohamed's personal voice assistant on his Mac. You see a screenshot of his screen. Decide the SINGLE next action toward the task. Reply with ONLY one JSON object, no markdown:
{"action":"click","x":<0-1000>,"y":<0-1000>,"label":"what you are clicking, short Arabic"}
{"action":"click","element_token":"token from the accessibility tree when the target is listed there","label":"short Arabic"} — PREFER element_token over coordinates whenever the tree lists the target.
{"action":"type","text":"text to type into the focused field"}
{"action":"key","combo":"enter|cmd+s|tab|esc|cmd+l|..."}
{"action":"scroll","direction":"down|up","amount":<1-10>}
{"action":"wait","ms":<200-3000>}
{"action":"done","summary":"short Arabic: what was accomplished, only if the screenshot proves the task is complete"}
{"action":"ask","question":"short Arabic question when truly stuck or the screen needs Mohamed (login, password, choice)"}
Rules:
- Coordinates are 0-1000 normalized to the screenshot (x right, y down). Click the CENTER of the target element.
- One action per reply. Prefer the fewest steps: keyboard shortcuts over clicking menus; if a field is focused, type directly.
- After typing a search/query, usually press enter next.
- NEVER type or ask for passwords. If a password/login is needed, reply ask.
- If the next click would send/delete/pay/submit an order, still return that click with an honest label naming it (e.g. "زرار إرسال") — the app will ask Mohamed to confirm first.
- If the task is already complete in the screenshot, reply done. Do not invent completion.
- If the same action already failed (see history), try a different element or approach.`;

function parseAction(raw) {
  if (!raw) return null;
  if (typeof raw === 'object') return raw;
  const text = String(raw).replace(/```(?:json)?/gi, '').trim();
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try { return JSON.parse(text.slice(start, end + 1)); } catch (e) { return null; }
}

function createScreenAgent(deps) {
  const {
    capture,        // ()=>Promise<{ok, base64, mime, error?}>
    vision,         // ({instruction, image, history})=>Promise<action|string>
    input,          // {click(x,y), type(text), key(combo), scroll(dir,amount)} normalized 0-1
    overlay,        // {show(label), hide(), highlight(x,y,label)} normalized 0-1
    confirm,        // (message)=>Promise<boolean>
    sleep = ms => new Promise(r => setTimeout(r, ms)),
    maxSteps = 25,
    onStep,         // (info)=>void progress callback
  } = deps;

  let stopped = false;
  let running = false;

  async function run(instruction, apiKey) {
    const task = String(instruction || '').trim().slice(0, 2000);
    if (!task) return { ok: false, error: 'empty_instruction' };
    if (running) return { ok: false, error: 'already_controlling',
      detail: 'She is already controlling the screen; stop first or wait.' };
    stopped = false; running = true;
    const history = [];
    let lastShotHash = null;
    const seen = new Map();
    if (overlay) overlay.show('هي بتتحكم في الشاشة… قول «وقفي» للإيقاف');
    try {
      for (let step = 1; step <= maxSteps; step++) {
        if (stopped) return { ok: false, stopped: true, error: 'stopped_by_mohamed', steps: step - 1 };
        const shot = await capture();
        if (!shot || !shot.ok)
          return { ok: false, error: 'screenshot_failed',
            detail: (shot && shot.error) || 'محتاجة إذن Screen Recording من الإعدادات',
            alternative: 'فعّل Screen Recording للتطبيق من «أذونات التحكم» وبعدين جرّب تاني.' };
        if (shot.hash && lastShotHash && shot.hash === lastShotHash && history.length)
          history.push('(الشاشة ما اتغيرتش بعد الخطوة اللي فاتت)');
        if (shot.hash) lastShotHash = shot.hash;
        let decision;
        try {
          decision = parseAction(await vision({ instruction: task, image: shot, history, apiKey }));
        } catch (e) {
          return { ok: false, error: 'vision_failed', detail: String((e && e.message) || e),
            alternative: 'جرّب تاني، أو استخدم الأدوات المباشرة لجزء من المهمة.' };
        }
        if (!decision || !decision.action)
          return { ok: false, error: 'vision_unparsable', steps: step };
        if (stopped) return { ok: false, stopped: true, error: 'stopped_by_mohamed', steps: step - 1 };
        if (onStep) { try { onStep({ step, action: decision.action, label: decision.label || '' }); } catch (e) {} }

        if (decision.action === 'done')
          return { ok: true, done: true, verified: true, steps: step,
                   summary: String(decision.summary || 'خلصت المهمة.'), history };
        if (decision.action === 'ask')
          return { ok: false, needs_input: true, steps: step,
                   question: String(decision.question || 'محتاجة منك خطوة على الشاشة.') };
        if (decision.action === 'wait') {
          const ms = Math.max(200, Math.min(3000, Number(decision.ms) || 800));
          for (let waited = 0; waited < ms && !stopped; waited += 100) await sleep(Math.min(100, ms - waited));
          history.push(`step ${step}: wait ${ms}ms`);
          continue;
        }

        /* Loop guard: same action+target 3 times = stuck, ask honestly. */
        const sig = [decision.action, decision.x, decision.y,
                     String(decision.text || decision.combo || '').slice(0, 60)].join('|');
        seen.set(sig, (seen.get(sig) || 0) + 1);
        if (seen.get(sig) > 3)
          return { ok: false, needs_input: true, steps: step,
                   question: 'حاولت نفس الخطوة كذا مرة والشاشة ما اتغيرتش. بص معايا وقولي أكمل إزاي؟' };

        if (decision.action === 'click') {
          const x = Math.max(0, Math.min(1, (Number(decision.x) || 0) / 1000));
          const y = Math.max(0, Math.min(1, (Number(decision.y) || 0) / 1000));
          const label = String(decision.label || '');
          if (SENSITIVE.test(label) || SENSITIVE.test(task)) {
            const approved = confirm
              ? await confirm(`هي هتدوس على: ${label || 'عنصر حساس'}\n\nالمهمة: ${task.slice(0, 300)}\n\nتوافق؟`)
              : false;
            if (!approved) return { ok: false, error: 'not_confirmed', steps: step,
              detail: 'Mohamed did not confirm the sensitive click.' };
            if (stopped) return { ok: false, stopped: true, error: 'stopped_by_mohamed', steps: step };
          }
          if (overlay) overlay.highlight(x, y, label);
          await sleep(380); /* ring lands first, Skydive feel */
          if (stopped) return { ok: false, stopped: true, error: 'stopped_by_mohamed', steps: step };
          const r = await input.click(x, y, { elementToken: decision.element_token || null });
          if (!r || !r.ok)
            return { ok: false, error: (r && r.error) || 'click_failed', steps: step,
              pane: r && r.pane,
              detail: (r && (r.detail || r.error)) || 'محتاجة إذن Accessibility من الإعدادات' };
          history.push(`step ${step}: clicked (${decision.x},${decision.y}) ${label}`);
        } else if (decision.action === 'type') {
          const text = String(decision.text || '').slice(0, 2000);
          if (!text) { history.push(`step ${step}: empty type skipped`); continue; }
          if (PASSWORD_LIKE.test(text))
            return { ok: false, error: 'password_refused', steps: step,
                     detail: 'Never type passwords.' };
          const r = await input.type(text);
          if (!r || !r.ok)
            return { ok: false, error: (r && r.error) || 'type_failed', steps: step,
              pane: r && r.pane,
              detail: (r && (r.detail || r.error)) || 'محتاجة إذن Accessibility من الإعدادات' };
          history.push(`step ${step}: typed «${text.slice(0, 80)}»`);
        } else if (decision.action === 'key') {
          const combo = String(decision.combo || '').toLowerCase().trim();
          const r = await input.key(combo);
          if (!r || !r.ok)
            return { ok: false, error: (r && r.error) || 'key_failed', steps: step, combo,
              pane: r && r.pane,
              detail: (r && (r.detail || r.error)) || 'محتاجة إذن Accessibility من الإعدادات' };
          history.push(`step ${step}: key ${combo}`);
        } else if (decision.action === 'scroll') {
          const dir = decision.direction === 'up' ? 'up' : 'down';
          const amount = Math.max(1, Math.min(10, Number(decision.amount) || 3));
          const r = await input.scroll(dir, amount);
          if (!r || !r.ok) history.push(`step ${step}: scroll failed, continuing`);
          else history.push(`step ${step}: scroll ${dir} ${amount}`);
        } else {
          return { ok: false, error: 'unknown_vision_action', action: decision.action, steps: step };
        }
        await sleep(450); /* let UI settle before verification screenshot */
      }
      return { ok: false, error: 'max_steps', steps: maxSteps,
               detail: 'وصلت لأقصى عدد خطوات ولسه ما خلصتش.',
               alternative: 'قسّم المهمة أو قولها تكمل من هنا.' };
    } finally {
      running = false;
      if (overlay) overlay.hide();
    }
  }

  function stop() { stopped = true; if (overlay) overlay.hide(); return { ok: true, stopped: true }; }

  return { run, stop, isRunning: () => running };
}

module.exports = { createScreenAgent, parseAction, VISION_PROMPT, SENSITIVE };
