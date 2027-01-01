'use strict';
/* Opensky bridge client — she is the voice/brain/personality, the
   real Opensky (Mohamed's fork, MIT) is the hands that see, click
   and type. This client talks ONLY to 127.0.0.1, with a bearer
   token read from a local file the fork creates (mode 0600):
     ~/Library/Application Support/Opensky/bridge-token
   (Opensky's Electron userData dir; productName "Opensky").
   Contract (fork side: opensky-fork-patch/app/bridge.js + PATCH.md):
     GET  /health -> {ok, service, version, busy, configured}
     POST /task {instruction} -> waits, then
          {ok, status: done|reply|note|notice|paused|missed|stopped,
           summary, needs_approval?}
          409 busy · 503 not_configured · 401 unauthorized
     POST /stop -> {ok, stopped} immediately
   The bridge never approves Opensky's own review questions: a
   notice/paused result means Mohamed decides in Opensky's bar.
   Errors are honest Arabic; the token is never logged or returned. */
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const BRIDGE_HOST = '127.0.0.1';
const BRIDGE_PORT = 17654;
const MAX_INSTRUCTION = 2000;

function defaultTokenPath(homeDir) {
  return path.join(homeDir || os.homedir(), 'Library',
    'Application Support', 'Opensky', 'bridge-token');
}

const ERRORS = {
  opensky_not_installed:
    'Opensky مش متثبت أو ما اتفتحش أول مرة لسه، فمفيش إيد تتحكم. ثبّته وافتحه مرة واحدة وبعدين جرّب تاني.',
  opensky_not_running:
    'Opensky مش شغال دلوقتي. افتحه من Applications وسيبه شغال، وبعدين قولّي تاني.',
  opensky_token_invalid:
    'توكن الربط مع Opensky مش مظبوط. اقفل Opensky وافتحه تاني، ولو فضلت كده امسح ملف bridge-token من مجلد Opensky وافتحه من جديد.',
  opensky_busy:
    'Opensky مشغول في مهمة تانية دلوقتي. استنى يخلص أو قول «وقفي التحكم».',
  opensky_not_configured:
    'Opensky شغال بس لسه ما اتحطش فيه مفتاح. افتح إعداداته وحط المفتاح بنفسك مرة واحدة.',
  opensky_timeout:
    'المهمة طوّلت عن المهلة فبعتنا وقف لـ Opensky واتأكدنا إنه وصل. بص على الشاشة: اللي بدأ ممكن يكون كمل، وقولّي أكمل ولا لأ.',
  stop_unconfirmed:
    'ما قدرتش أأكد الوقف، بص على الشاشة واقفل Opensky لو لسه بيتحرك.',
  stopped_by_mohamed:
    'وقفنا قبل أي خطوة جديدة. دوسة أو كتابة بدأت خلاص ممكن تكون كملت، بص على الشاشة.',
  empty_instruction: 'المهمة فاضية، قولّي أعمل إيه بالظبط.',
  instruction_too_long: 'المهمة طويلة زيادة عن اللزوم، قسّمها خطوات أصغر.',
  opensky_unreachable:
    'ما عرفتش أوصل لـ Opensky على الجهاز نفسه. اتأكد إنه شغال وجرّب تاني.',
};
const fail = error => ({ ok: false, error, detail: ERRORS[error] || error });

function createOpenskyBridge(opts = {}) {
  const host = opts.host || BRIDGE_HOST;
  if (host !== BRIDGE_HOST)
    throw new Error('opensky bridge is localhost only (127.0.0.1)');
  const port = opts.port || BRIDGE_PORT;
  const tokenPath = opts.tokenPath || defaultTokenPath(opts.homeDir);
  const taskTimeoutMs = opts.taskTimeoutMs || 180000;
  const healthTimeoutMs = opts.healthTimeoutMs || 3000;

  let running = false;
  let activeRequest = null;   // http.ClientRequest of the live /task
  let stopRequested = false;

  function readToken() {
    try {
      const token = fs.readFileSync(tokenPath, 'utf8').trim();
      return token.length >= 32 ? token : null;
    } catch (e) { return null; }
  }

  /* One JSON request. Resolves {status, body} or {netError: code}.
     Never rejects, never includes the token in what it returns. */
  function request(method, route, payload, timeoutMs) {
    return new Promise(resolve => {
      const token = readToken();
      if (!token) return resolve({ noToken: true });
      const data = payload ? JSON.stringify(payload) : null;
      const req = http.request({
        host: BRIDGE_HOST, port, path: route, method,
        headers: {
          Authorization: 'Bearer ' + token,
          ...(data ? { 'Content-Type': 'application/json',
                       'Content-Length': Buffer.byteLength(data) } : {}),
        },
      }, res => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', c => { if (text.length < 65536) text += c; });
        res.on('end', () => {
          let body = null;
          try { body = JSON.parse(text); } catch (e) { /* not JSON */ }
          resolve({ status: res.statusCode, body });
        });
      });
      req.on('error', e => resolve({ netError: e.code || 'error' }));
      req.setTimeout(timeoutMs, () => {
        req.destroy();
        resolve({ timedOut: true });
      });
      if (route === '/task') activeRequest = req;
      if (data) req.write(data);
      req.end();
    });
  }

  function mapFailure(r) {
    if (r.noToken) return fail('opensky_not_installed');
    if (r.timedOut) return fail('opensky_timeout');
    if (r.netError)
      return fail(r.netError === 'ECONNREFUSED'
        ? 'opensky_not_running' : 'opensky_unreachable');
    if (r.status === 401) return fail('opensky_token_invalid');
    if (r.status === 409) return fail('opensky_busy');
    if (r.status === 503) return fail('opensky_not_configured');
    return null;
  }

  /* Explicit state for setup/test legs (M4): not_installed /
     not_running / token_invalid / not_configured / ready. */
  const STATE_OF = { opensky_not_installed: 'not_installed',
    opensky_not_running: 'not_running',
    opensky_token_invalid: 'token_invalid',
    opensky_unreachable: 'not_running' };

  async function health() {
    const r = await request('GET', '/health', null, healthTimeoutMs);
    const bad = mapFailure(r);
    if (bad) return { ...bad, state: STATE_OF[bad.error] || 'not_running' };
    if (r.status !== 200 || !r.body || r.body.ok !== true)
      return { ...fail('opensky_unreachable'), state: 'not_running' };
    const configured = r.body.configured !== false;
    return { ok: configured, busy: !!r.body.busy, configured,
             reviewing: !!r.body.reviewing,
             state: configured ? 'ready' : 'not_configured',
             ...(configured ? {} : { error: 'opensky_not_configured',
               detail: ERRORS.opensky_not_configured }),
             version: r.body.version };
  }

  async function runTask(instruction) {
    const text = String(instruction || '').trim();
    if (!text) return fail('empty_instruction');
    if (text.length > MAX_INSTRUCTION) return fail('instruction_too_long');
    if (running) return fail('opensky_busy');
    running = true; stopRequested = false;
    try {
      const r = await request('POST', '/task', { instruction: text },
        taskTimeoutMs);
      if (stopRequested)
        return { ...fail('stopped_by_mohamed'), stopped: true };
      if (r.timedOut) {
        /* Far side may still be acting: try to stop, and only claim
           a stop was sent when the bridge confirmed it (H1). */
        const s = await stop();
        if (!s.ok) return { ...fail('stop_unconfirmed'),
          error: 'stop_unconfirmed', stopped: false };
        return fail('opensky_timeout');
      }
      const bad = mapFailure(r);
      if (bad) return bad;
      if (r.status !== 200 || !r.body) return fail('opensky_unreachable');
      const result = {
        ok: r.body.ok === true,
        status: r.body.status || (r.body.ok ? 'done' : 'reply'),
        summary: String(r.body.summary || '').slice(0, 2000),
        done: r.body.status === 'done',
      };
      if (r.body.needs_approval || result.status === 'notice' ||
          result.status === 'paused') {
        result.ok = false;
        result.needs_approval = true;
        result.detail =
          'Opensky وقف ومستني قرارك في الشريط بتاعه على الشاشة. ' +
          'أنا ما بوافقش مكانه — بص ووافق أو ارفض بنفسك، وبعدين قولّي.';
      }
      if (result.status === 'stopped') {
        result.ok = false; result.stopped = true;
        result.error = 'stopped_by_mohamed';
        result.detail = ERRORS.stopped_by_mohamed;
      }
      return result;
    } finally {
      running = false; activeRequest = null;
    }
  }

  /* Immediate, but honest (H1b): only a bridge-confirmed stop cuts
     our wait and reports «وقفنا». Token wiped / bridge silent while
     a task is running = stop_unconfirmed, the wait stays alive so
     the real outcome still arrives, and the caller must tell
     Mohamed to look at the screen / quit Opensky. With nothing
     running, not-installed/not-running truly means nothing of ours
     is moving, so that stop is ok. */
  async function stop() {
    const wasRunning = running;
    const r = await request('POST', '/stop', {}, 3000);
    const confirmed = r.status === 200 && r.body && r.body.ok === true;
    if (confirmed) {
      stopRequested = true;
      if (activeRequest) { try { activeRequest.destroy(); } catch (e) {} }
      return { ok: true, stopped: true };
    }
    if (!wasRunning) {
      const bad = mapFailure(r);
      if (!bad || bad.error === 'opensky_not_running' ||
          bad.error === 'opensky_not_installed')
        return { ok: true, stopped: true, nothing_running: true };
    }
    return { ok: false, stopped: false, error: 'stop_unconfirmed',
             detail: ERRORS.stop_unconfirmed };
  }

  return { health, runTask, stop, isRunning: () => running,
           tokenPath, port };
}

module.exports = { createOpenskyBridge, defaultTokenPath,
                   BRIDGE_HOST, BRIDGE_PORT, MAX_INSTRUCTION };
