'use strict';
/* Localhost task bridge for Mohamed's Opensky fork (MIT upstream).
   She (the voice assistant) is the voice/brain/personality; this
   Opensky is the hands. The bridge accepts ONE task at a time from
   127.0.0.1 only, authenticated by a bearer token in
   <userData>/bridge-token (created mode 0600, never logged).
   Contract:
     GET  /health -> {ok, service, version, busy, configured}
     POST /task {instruction} -> waits for the task's terminal end:
          {ok, status: done|reply|note|notice|paused|missed|stopped|error,
           summary, needs_approval?}
          409 busy · 503 not_configured · 401 unauthorized ·
          400 empty/oversized instruction · 403 browser Origin
     POST /stop -> {ok, stopped} only when stopTask actually ran;
          if stopTask throws -> 500 {ok:false, error:"stop_failed"}
          and the waiting /task is NOT settled (no fake «stopped»).
   The bridge NEVER approves a review step: guard.approve waits
   INSIDE the task (review panel, ~24s) and only its terminal
   notice/paused end is reported as needs_approval; Mohamed decides
   in Opensky's bar. While that wait runs, /health says
   reviewing:true (main.js wires notifyReview from onVisible).
   No CORS headers are ever sent; any Origin header is rejected, so
   a web page cannot drive this even if it guesses the port. */
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const path = require('path');

const BRIDGE_HOST = '127.0.0.1';
const BRIDGE_PORT = 17654;
const MAX_INSTRUCTION = 2000;
const MAX_BODY = 16384;

function ensureToken(userDataDir) {
  fs.mkdirSync(userDataDir, { recursive: true });
  const tokenPath = path.join(userDataDir, 'bridge-token');
  try {
    const existing = fs.readFileSync(tokenPath, 'utf8').trim();
    if (existing.length >= 32) {
      try { fs.chmodSync(tokenPath, 0o600); } catch (e) { /* best effort */ }
      return { tokenPath, token: existing };
    }
  } catch (e) { /* missing: create below */ }
  const token = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(tokenPath, token + '\n', { mode: 0o600 });
  try { fs.chmodSync(tokenPath, 0o600); } catch (e) { /* best effort */ }
  return { tokenPath, token };
}

function createBridge(opts = {}) {
  const host = opts.host || BRIDGE_HOST;
  if (host !== BRIDGE_HOST)
    throw new Error('bridge binds 127.0.0.1 only');
  if (!opts.userDataDir) throw new Error('bridge needs userDataDir');
  if (typeof opts.dispatch !== 'function' ||
      typeof opts.stopTask !== 'function')
    throw new Error('bridge needs dispatch and stopTask');
  const port = opts.port === undefined ? BRIDGE_PORT : opts.port;
  const { tokenPath, token } = ensureToken(opts.userDataDir);
  const isBusy = opts.isBusy || (() => false);
  const isConfigured = opts.isConfigured || (() => true);
  /* Server-side backstop (M5): a task whose terminal end never
     arrives must not lock the bridge forever. Above the client's
     180s so the client's own stop normally wins first. */
  const taskTimeoutMs = opts.taskTimeoutMs || 240000;

  let pending = null; // {resolve, timer} of the one active /task
  let reviewing = false;

  function settle(result) {
    if (!pending) return false;
    const { resolve, timer } = pending;
    pending = null;
    reviewing = false;
    if (timer) clearTimeout(timer);
    resolve(result);
    return true;
  }

  /* Called by main.js from its terminal end(kind, data) — the same
     place the bar UI learns a request finished. First end wins.
     Attribution (M2): end() is global in main.js — Esc, bar stop,
     retry/carry, blocked notices and bar-only ends (numbers hidden)
     all pass through it. Ends that do NOT belong to the bridge task
     must be forwarded with {external:true} and never settle it;
     an Esc/bar-stop end that DOES end the bridge task is forwarded
     as kind 'stopped', never as an ok 'note'. See PATCH.md §2. */
  function notifyEnd(kind, data, meta) {
    if (!pending) return false;
    if (meta && meta.external) return false;
    let summary = '';
    if (typeof data === 'string') summary = data;
    else if (data && typeof data === 'object')
      summary = [data.title, data.text].filter(Boolean).join(' — ');
    const status = ['done', 'reply', 'note', 'notice', 'paused', 'missed',
      'stopped'].includes(kind) ? kind : 'error';
    const needsApproval = status === 'notice' || status === 'paused';
    return settle({
      ok: ['done', 'reply', 'note'].includes(status),
      status,
      summary: String(summary).slice(0, 2000),
      ...(needsApproval ? { needs_approval: true } : {}),
    });
  }

  function authorized(req) {
    const header = String(req.headers.authorization || '');
    if (!header.startsWith('Bearer ')) return false;
    const given = Buffer.from(header.slice(7));
    const expected = Buffer.from(token);
    return given.length === expected.length &&
      crypto.timingSafeEqual(given, expected);
  }

  function send(res, code, obj) {
    const body = JSON.stringify(obj);
    res.writeHead(code, {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(body),
      'Cache-Control': 'no-store',
      /* Deliberately no Access-Control-* headers: no CORS, ever. */
    });
    res.end(body);
  }

  function readBody(req) {
    return new Promise(resolve => {
      let size = 0;
      const chunks = [];
      req.on('data', c => {
        size += c.length;
        if (size > MAX_BODY) { req.destroy(); resolve(null); return; }
        chunks.push(c);
      });
      req.on('end', () => {
        try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
        catch (e) { resolve(null); }
      });
      req.on('error', () => resolve(null));
    });
  }

  const server = http.createServer(async (req, res) => {
    try {
      /* DNS-rebinding / browser guards, before anything else. */
      const hostHeader = String(req.headers.host || '');
      /* Exact match only (M5): startsWith let
         127.0.0.1.evil.example / localhost.evil.example through. */
      if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(hostHeader))
        return send(res, 403, { ok: false, error: 'forbidden_host' });
      if (req.headers.origin)
        return send(res, 403, { ok: false, error: 'forbidden_origin' });
      if (!authorized(req))
        return send(res, 401, { ok: false, error: 'unauthorized' });

      const route = String(req.url || '').split('?')[0];
      if (route === '/health') {
        if (req.method !== 'GET')
          return send(res, 405, { ok: false, error: 'method_not_allowed' });
        return send(res, 200, {
          ok: true, service: 'opensky-bridge', version: 1,
          busy: !!pending || !!isBusy(), configured: !!isConfigured(),
          reviewing,
        });
      }
      if (route === '/stop') {
        if (req.method !== 'POST')
          return send(res, 405, { ok: false, error: 'method_not_allowed' });
        req.resume(); // never wait on a body to stop the hands
        if (!pending) return send(res, 200, { ok: true, stopped: false });
        /* H1a: a throwing stopTask is a FAILED stop. Say so, and
           leave the waiting /task unsettled — settling it as
           'stopped' would tell Mohamed «وقفنا» while the hands
           may still be moving. He can retry /stop or quit Opensky. */
        try { opts.stopTask(); } catch (e) {
          return send(res, 500, { ok: false, error: 'stop_failed' });
        }
        settle({ ok: false, status: 'stopped', summary: '' });
        return send(res, 200, { ok: true, stopped: true });
      }
      if (route === '/task') {
        if (req.method !== 'POST')
          return send(res, 405, { ok: false, error: 'method_not_allowed' });
        const body = await readBody(req);
        const instruction = body && typeof body.instruction === 'string'
          ? body.instruction.trim() : '';
        if (!instruction || instruction.length > MAX_INSTRUCTION)
          return send(res, 400, { ok: false, error: 'bad_instruction' });
        if (pending || isBusy())
          return send(res, 409, { ok: false, error: 'busy' });
        if (!isConfigured())
          return send(res, 503, { ok: false, error: 'not_configured' });
        const result = await new Promise(resolve => {
          const mine = { resolve, timer: null };
          pending = mine;
          mine.timer = setTimeout(() => {
            if (pending !== mine) return;
            try { opts.stopTask(); } catch (e) { /* reported below */ }
            settle({ ok: false, status: 'error',
              summary: 'Opensky task timed out on the bridge; ' +
                'a stop was requested. Check the screen.' });
          }, taskTimeoutMs);
          if (mine.timer.unref) mine.timer.unref();
          /* Client vanished mid-task (M5): stop the hands and free
             the lock instead of staying busy forever. Only this
             task's own socket may do it. */
          res.on('close', () => {
            if (pending !== mine || res.writableEnded) return;
            try { opts.stopTask(); } catch (e) { /* caller is gone */ }
            settle({ ok: false, status: 'stopped', summary: '' });
          });
          Promise.resolve()
            .then(() => opts.dispatch(instruction))
            .catch(() => { if (pending === mine)
              settle({ ok: false, status: 'error',
                summary: 'Opensky could not start that task.' }); });
          /* Dispatch resolving is NOT completion: main.js reports
             the terminal end via notifyEnd(). */
        });
        if (!res.writableEnded && !res.destroyed)
          return send(res, 200, result);
        return undefined;
      }
      return send(res, 404, { ok: false, error: 'not_found' });
    } catch (e) {
      /* Fail closed, leak nothing. */
      try { send(res, 500, { ok: false, error: 'bridge_error' }); }
      catch (err) { /* socket already gone */ }
    }
  });

  return {
    tokenPath,
    notifyEnd,
    /* main.js wires guard.approve's onVisible here so /health can
       say reviewing:true while the panel waits for Mohamed. */
    notifyReview: on => { reviewing = !!on; },
    isTaskActive: () => !!pending,
    listen: () => new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, BRIDGE_HOST, () =>
        resolve({ port: server.address().port }));
    }),
    close: () => new Promise(resolve => {
      settle({ ok: false, status: 'stopped', summary: '' });
      server.close(() => resolve());
    }),
  };
}

module.exports = { createBridge, BRIDGE_HOST, BRIDGE_PORT, MAX_INSTRUCTION };
