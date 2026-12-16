#!/usr/bin/env node
/* Mohamed voice bridge — office-server edition.
   Replaces Firestore voice_bridge (free quota 429) with a tiny local
   service on the office server, exposed via Cloudflare Tunnel.
   No dependencies. Node >= 16.

   Auth: header  X-Bridge-Channel: <channel code from page Settings>
   The channel code is the secret; only its SHA-256 is stored on disk.
   Messages only — never put API keys in bridge data.

   API:
     GET    /health                 -> {ok,service,version} (no auth, no data)
     GET    /messages               -> {ok,messages:[...]}        (auth)
     POST   /messages               -> {ok,id} create (dedupe by id)
     PATCH  /messages/:id           -> {ok,id} merge fields (status/answer/...)
     POST   /messages/:id/ack       -> {ok,id} status=done

   Env: PORT (8090), HOST (127.0.0.1 — tunnel connects locally),
        DATA_FILE (./data/messages.json next to this file) */
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = parseInt(process.env.PORT || '8090', 10);
const HOST = process.env.HOST || '127.0.0.1';
const DATA_FILE = process.env.DATA_FILE || path.join(__dirname, 'data', 'messages.json');
const MAX_BODY = 64 * 1024;
const MAX_PER_CHANNEL = 500;
const CHANNEL_RE = /^[A-Za-z0-9_-]{24,128}$/;

let store = { channels: {} };
try {
  const raw = fs.readFileSync(DATA_FILE, 'utf8');
  const parsed = JSON.parse(raw);
  if (parsed && typeof parsed === 'object' && parsed.channels) store = parsed;
} catch (e) { /* first run: empty store */ }

function save() {
  fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
  const tmp = DATA_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(store));
  fs.renameSync(tmp, DATA_FILE); // atomic replace
}
function channelKey(code) {
  return crypto.createHash('sha256').update(String(code)).digest('hex');
}
function messagesFor(code) {
  const key = channelKey(code);
  if (!store.channels[key]) store.channels[key] = [];
  return store.channels[key];
}
function send(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type, X-Bridge-Channel',
    'Access-Control-Allow-Methods': 'GET, POST, PATCH, OPTIONS',
    'Cache-Control': 'no-store'
  });
  res.end(body);
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', c => {
      size += c.length;
      if (size > MAX_BODY) { reject(new Error('body too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch (e) { reject(new Error('invalid JSON')); }
    });
    req.on('error', reject);
  });
}
function cleanFields(o) {
  const out = {};
  for (const [k, v] of Object.entries(o || {})) {
    if (!/^[A-Za-z][A-Za-z0-9_]{0,40}$/.test(k)) continue;
    if (typeof v === 'string') out[k] = v.slice(0, 8000);
    else if (typeof v === 'number' && Number.isFinite(v)) out[k] = v;
    else if (typeof v === 'boolean') out[k] = v;
  }
  return out;
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    const pathname = url.pathname.replace(/\/+$/, '') || '/';
    if (req.method === 'OPTIONS') return send(res, 204, {});
    if (pathname === '/health' && req.method === 'GET') {
      return send(res, 200, { ok: true, service: 'mohamed-voice-bridge', version: 1 });
    }
    const code = String(req.headers['x-bridge-channel'] || '');
    if (!CHANNEL_RE.test(code)) return send(res, 401, { ok: false, error: 'missing or invalid X-Bridge-Channel header' });
    const msgs = messagesFor(code);

    if (pathname === '/messages' && req.method === 'GET') {
      return send(res, 200, { ok: true, messages: msgs.slice().sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0)) });
    }
    if (pathname === '/messages' && req.method === 'POST') {
      const fields = cleanFields(await readBody(req));
      const id = String(fields.id || ('m' + Date.now().toString(36) + crypto.randomBytes(3).toString('hex')));
      const existing = msgs.find(m => m.id === id);
      if (existing) return send(res, 200, { ok: true, id, deduped: true });
      const msg = Object.assign({}, fields, { id, createdAt: fields.createdAt || Date.now() });
      msgs.push(msg);
      if (msgs.length > MAX_PER_CHANNEL) msgs.splice(0, msgs.length - MAX_PER_CHANNEL);
      save();
      return send(res, 201, { ok: true, id });
    }
    const m = pathname.match(/^\/messages\/([A-Za-z0-9_-]{1,80})(\/ack)?$/);
    if (m && (req.method === 'PATCH' || (req.method === 'POST' && m[2]))) {
      const msg = msgs.find(x => x.id === m[1]);
      if (!msg) return send(res, 404, { ok: false, error: 'message not found' });
      const fields = m[2] ? { status: 'done' } : cleanFields(await readBody(req));
      delete fields.id; delete fields.createdAt;
      Object.assign(msg, fields);
      save();
      return send(res, 200, { ok: true, id: msg.id });
    }
    return send(res, 404, { ok: false, error: 'not found' });
  } catch (e) {
    return send(res, 400, { ok: false, error: String(e && e.message || e) });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`mohamed-voice-bridge listening on http://${HOST}:${PORT} data=${DATA_FILE}`);
});
for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, () => { try { save(); } catch (e) {} process.exit(0); });
}
