'use strict';
/* Shared safety policy for the touch layer (screen-agent, mac-control,
   Hammerspoon bridge). One copy so the three layers can never drift:
   sensitive classification, send context, and the key-combo allowlist
   are identical everywhere an action can be executed. */

/* Direct send/delete/pay/publish/submit/order-completion wording.
   Arabic variants include the feminine imperative forms Mohamed
   actually uses («أرسلي», «انشري», «كملي الطلب») — the old regex only
   had the noun forms («إرسال») and let those straight through. */
const SENSITIVE = new RegExp([
  'send', 'إرسال', 'ارسال', 'أرسل', 'ارسل', 'أرسلي', 'ارسلي', 'ابعت', 'ابعتي',
  'delete', 'حذف', 'احذف', 'احذفي', 'امسح', 'امسحي',
  'pay', 'ادفع', 'ادفعي', 'دفع', 'checkout', 'submit',
  'password', 'كلمة سر', 'باسورد',
  'transfer', 'حوّل', 'حولي', 'حول فلوس',
  'purchase', 'اشتري', 'شراء',
  'confirm order', 'place order', 'تأكيد الطلب', 'تاكيد الطلب',
  'كملي الطلب', 'أكمل الطلب', 'اكمل الطلب', 'إتمام الطلب', 'اتمام الطلب',
  'إتمام الشراء', 'اتمام الشراء',
  'انشري', 'انشر', 'publish',
].join('|'), 'i');

/* Wider "this task is about sending a message" context. Kept separate
   from SENSITIVE on purpose: a reply task must gate the SEND moment
   (newline / Enter after typing) without confirming every innocent
   click on the way (compose box, contact row). */
const SEND_CONTEXT = new RegExp(
  SENSITIVE.source + '|' + [
    'ردي', 'ردّي', 'رد على', 'أجب', 'اجب', 'reply', 'respond',
    'رسالة', 'رساله', 'message', 'محادثة',
    'واتساب', 'whatsapp', 'تيليجرام', 'telegram',
    'إيميل', 'ايميل', 'email', 'e-mail',
  ].join('|'), 'i');

/* Front app / window title that means Enter probably sends. Checked
   against the cleaned front info of the current capture. */
const MESSAGING_FRONT =
  /(whatsapp|telegram|signal|messenger|slack|discord|messages|mail|gmail|outlook|واتساب|تيليجرام|الرسائل|البريد)/i;

const PASSWORD_LIKE = /(password|passwd|كلمة السر|الباسورد)/i;
const SECRET_NAME_RE = /(password|passwd|token|secret|api[_ ]?key|باسورد|كلمة سر|كلمة السر)/i;

function secretLikeName(name) {
  const n = String(name || '');
  return SECRET_NAME_RE.test(n) || /\d{6,}/.test(n) ||
    /[A-Za-z0-9_-]{32,}/.test(n);
}

/* Display cleaning for names/labels/front info that reach a confirm
   dialog, history, the vision prompt, or the audit log: strip control
   characters, collapse whitespace, cap length. */
function cleanDisplay(v, cap = 80) {
  return String(v == null ? '' : v)
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ').trim().slice(0, cap);
}

/* Front app/window get exactly the element-name treatment: cleaned,
   capped, and dropped whole when secret-like (a window title can carry
   a token; half-redacting it still leaks the rest). */
function cleanFront(front) {
  if (!front || typeof front !== 'object') return null;
  /* First line only: a newline in a title is an injection attempt
     into the prompt/tree, not part of a real app or window name. */
  const firstLine = v => cleanDisplay(
    String(v == null ? '' : v).split(/[\u0000-\u001f\u007f]/)[0], 80);
  const app = firstLine(front.app);
  const window = firstLine(front.window);
  return {
    app: secretLikeName(app) ? '' : app,
    window: secretLikeName(window) ? '' : window,
  };
}

function isMessagingFront(front) {
  if (!front) return false;
  return MESSAGING_FRONT.test(`${front.app || ''} ${front.window || ''}`);
}

/* ---- Key combos: allowlist + destructive subset ----
   Anything not listed is refused before it is sent. Destructive combos
   are listed separately: the agent/mac layer must confirm them with
   Mohamed first; the bridge (no confirm channel) only refuses the
   unknown, trusting that upstream gate — it is an internal transport,
   never called directly by the model.
   Trade-off, deliberate: an unlisted-but-harmless shortcut (e.g.
   cmd+shift+4 screenshot) is refused and vision must pick another
   step. Refusing is recoverable; an unconfirmed cmd+q / cmd+delete
   is not. */
const MOD_ALIASES = { cmd: 'cmd', command: 'cmd', ctrl: 'ctrl',
  control: 'ctrl', alt: 'alt', option: 'alt', shift: 'shift', fn: 'fn' };
const KEY_ALIASES = { return: 'enter', escape: 'esc', backspace: 'delete' };

function normalizeCombo(combo) {
  const parts = String(combo || '').toLowerCase().split('+')
    .map(s => s.trim()).filter(Boolean);
  if (!parts.length) return null;
  const keyRaw = parts[parts.length - 1];
  if (MOD_ALIASES[keyRaw]) return null; // modifier alone is not a combo
  const key = KEY_ALIASES[keyRaw] || keyRaw;
  const mods = [];
  for (const p of parts.slice(0, -1)) {
    const m = MOD_ALIASES[p];
    if (!m) return null; // unknown modifier = unknown combo
    if (!mods.includes(m)) mods.push(m);
  }
  const order = ['ctrl', 'alt', 'shift', 'cmd', 'fn'];
  mods.sort((a, b) => order.indexOf(a) - order.indexOf(b));
  return { mods, key, combo: [...mods, key].join('+') };
}

const SAFE_KEYS = new Set([
  // no modifier: navigation / editing basics
  'enter', 'tab', 'esc', 'space', 'delete',
  'left', 'right', 'up', 'down', 'home', 'end', 'pageup', 'pagedown',
  'f1', 'f2', 'f3', 'f4', 'f5', 'f6', 'f7', 'f8', 'f9', 'f10', 'f11', 'f12',
  // shift: newline, reverse tab, selection
  'shift+enter', 'shift+tab', 'shift+left', 'shift+right', 'shift+up',
  'shift+down', 'shift+home', 'shift+end', 'shift+space',
  // cmd: save/find/address-bar/tab/editing/formatting basics
  'cmd+s', 'cmd+f', 'cmd+l', 'cmd+t', 'cmd+r', 'cmd+n', 'cmd+o', 'cmd+k',
  'cmd+a', 'cmd+c', 'cmd+v', 'cmd+x', 'cmd+z',
  'cmd+b', 'cmd+i', 'cmd+u',
  'cmd+left', 'cmd+right', 'cmd+up', 'cmd+down', 'cmd+home', 'cmd+end',
  'cmd+[', 'cmd+]', 'cmd+=', 'cmd+-', 'cmd+0',
  'cmd+1', 'cmd+2', 'cmd+3', 'cmd+4', 'cmd+5', 'cmd+6', 'cmd+7', 'cmd+8', 'cmd+9',
  // cmd+shift: redo, reopen tab, selection to line edges, tab switch
  'cmd+shift+z', 'cmd+shift+t', 'cmd+shift+[', 'cmd+shift+]',
  'shift+cmd+left', 'shift+cmd+right', 'shift+cmd+up', 'shift+cmd+down',
  // alt: word navigation
  'alt+left', 'alt+right',
  // ctrl: line start/end, tab switch, space switch
  'ctrl+a', 'ctrl+e', 'ctrl+tab', 'ctrl+left', 'ctrl+right',
  'ctrl+shift+tab',
  // send keys: allowed combos, gated by the send-context confirm
  'cmd+enter', 'ctrl+enter',
]);
/* Normalize the set through the same canonicalisation as input so the
   modifier order in the literals above can never drift from runtime. */
const SAFE_COMBOS = new Set([...SAFE_KEYS].map(c => {
  const n = normalizeCombo(c);
  return n ? n.combo : c;
}));

const DESTRUCTIVE_COMBOS = new Set([
  'cmd+q',            // quit app
  'cmd+w',            // close window/tab (can lose a draft)
  'cmd+delete',       // delete to line start / move to trash in Finder
  'alt+delete',       // delete word
  'cmd+p',            // print (leaves the machine)
  'shift+cmd+q',      // log out
  'shift+cmd+w',      // close all windows
  'shift+cmd+delete', // empty trash
  'alt+cmd+esc',      // force quit dialog
  'alt+cmd+delete',   // force quit selected app
  'ctrl+cmd+q',       // lock screen
  'ctrl+d',           // EOF / delete char in terminal
].map(c => normalizeCombo(c).combo));

/* -> {kind:'safe'|'destructive'|'unknown', combo, mods, key} */
function classifyKey(combo) {
  const n = normalizeCombo(combo);
  if (!n) return { kind: 'unknown', combo: String(combo || ''), mods: [], key: '' };
  if (DESTRUCTIVE_COMBOS.has(n.combo)) return { kind: 'destructive', ...n };
  if (SAFE_COMBOS.has(n.combo)) return { kind: 'safe', ...n };
  return { kind: 'unknown', ...n };
}

/* Enter/return is a send key in chat/mail/search alike; shift+enter
   alone is a newline, not a send. cmd/ctrl+enter always sends. */
function isSendKey(combo) {
  const n = normalizeCombo(combo);
  if (!n || n.key !== 'enter') return false;
  if (n.mods.length === 1 && n.mods[0] === 'shift') return false;
  return true;
}

module.exports = { SENSITIVE, SEND_CONTEXT, MESSAGING_FRONT, PASSWORD_LIKE,
  SECRET_NAME_RE, secretLikeName, cleanDisplay, cleanFront,
  isMessagingFront, normalizeCombo, classifyKey, isSendKey };
