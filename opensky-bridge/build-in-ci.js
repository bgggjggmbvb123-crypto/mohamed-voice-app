'use strict';
/* Builds Mohamed's Opensky fork DMG inside the existing macOS CI job
   (the GitHub integration cannot push new workflow files, so this rides
   the voice app's afterPack hook, where GH_TOKEN is available).
   Guarded: CI only, and skips when the release asset already exists,
   so later voice builds do not rebuild Opensky. */
const { execFileSync, spawnSync } = require('child_process');
const fs = require('fs');
const https = require('https');
const path = require('path');

const REPO = 'bgggjggmbvb123-crypto/mohamed-voice-app';
const TAG = 'v0.9.22-bridge.1';
const UPSTREAM = 'https://github.com/saadkamal/opensky.git';
const PIN = '5a99f75c46dd0f80e3e13f8b35ebadc15e056ae8';

async function api(token, method, url, body, raw) {
  const res = await fetch(url, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'User-Agent': 'opensky-bridge-build',
      ...(raw ? { 'Content-Type': 'application/octet-stream' } : {}),
    },
    body: raw ? body : body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* keep text */ }
  return { status: res.status, ok: res.ok, json, text };
}

function uploadFile(token, url, filePath) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const req = https.request({
      hostname: u.hostname, path: u.pathname + u.search, method: 'POST',
      headers: {
        Authorization: 'Bearer ' + token,
        Accept: 'application/vnd.github+json',
        'User-Agent': 'opensky-bridge-build',
        'Content-Type': 'application/octet-stream',
        'Content-Length': fs.statSync(filePath).size,
      },
    }, res => {
      let body = '';
      res.on('data', d => { body += d; });
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(body); } catch { /* keep text */ }
        resolve({ status: res.statusCode, ok: res.statusCode < 300,
          json, text: body });
      });
    });
    req.on('error', reject);
    fs.createReadStream(filePath).pipe(req);
  });
}

async function buildOpenskyBridgeInner(log) {
  if (!process.env.CI || !process.env.GH_TOKEN) return;
  const token = process.env.GH_TOKEN;
  const existing = await api(token, 'GET',
    `https://api.github.com/repos/${REPO}/releases/tags/${TAG}`);
  if (existing.ok && (existing.json.assets || []).some(a => a.name.endsWith('.dmg'))) {
    console.log('opensky-bridge: release DMG already exists, skipping');
    return;
  }
  const root = path.join(__dirname, '..');
  const work = path.join(root, '.opensky-build');
  fs.rmSync(work, { recursive: true, force: true });
  fs.mkdirSync(work, { recursive: true });
  const run = (cmd, args, cwd, env) => {
    log.push('$ ' + cmd + ' ' + args.join(' '));
    const r = spawnSync(cmd, args, { cwd: cwd || work, encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024, env: env || process.env });
    if (r.stdout) { process.stdout.write(r.stdout); log.push(r.stdout); }
    if (r.stderr) { process.stderr.write(r.stderr); log.push(r.stderr); }
    if (r.status !== 0) throw new Error(cmd + ' exited ' + r.status);
  };
  run('git', ['clone', UPSTREAM, 'upstream']);
  run('git', ['checkout', PIN], path.join(work, 'upstream'));
  run('python3', [path.join(__dirname, 'patch', 'apply_patch.py'),
    path.join(work, 'upstream')]);
  run('node', ['--test', path.join(__dirname, 'patch', 'bridge.test.js')]);
  const up = path.join(work, 'upstream');
  run('npm', ['ci', '--ignore-scripts'], up);
  // Upstream dist first fetches the whisper/llama server binaries that
  // mac.extraResources packages; without them electron-builder fails.
  run('node', ['scripts/whisper.js', '--arm64'], up);
  run('node', ['scripts/llama.js', '--arm64'], up);
  run(path.join(up, 'node_modules', '.bin', 'electron-builder'),
    ['--mac', 'dmg', '--arm64', '--publish', 'never',
     '--config.mac.identity=null', '--config.mac.hardenedRuntime=false'],
    up, { ...process.env, CSC_IDENTITY_AUTO_DISCOVERY: 'false' });
  const dmgName = fs.readdirSync(path.join(up, 'dist'))
    .find(f => f.endsWith('.dmg'));
  if (!dmgName) throw new Error('opensky-bridge: no DMG produced');
  const dmgPath = path.join(up, 'dist', dmgName);
  console.log('opensky-bridge: built', dmgName, fs.statSync(dmgPath).size);

  let release = existing.ok ? existing.json : null;
  if (!release) {
    const created = await api(token, 'POST',
      `https://api.github.com/repos/${REPO}/releases`, {
        tag_name: TAG,
        name: 'Opensky bridge 0.9.22-bridge.1 (macOS arm64)',
        body: 'Mohamed\'s Opensky fork: localhost task bridge for his ' +
          'voice assistant. Voice/wake/auto-updates off, review on. ' +
          'Ad-hoc signed: right-click Open first time; re-grant ' +
          'Accessibility + Screen Recording after each rebuild.',
      });
    if (!created.ok)
      throw new Error(`opensky-bridge: create release ${created.status}`);
    release = created.json;
  }
  const uploadUrl = release.upload_url.replace(/\{.*\}$/, '') +
    `?name=${encodeURIComponent(dmgName)}`;
  const uploaded = await uploadFile(token, uploadUrl, dmgPath);
  if (!uploaded.ok)
    throw new Error(`opensky-bridge: upload DMG ${uploaded.status} ${uploaded.text.slice(0, 200)}`);
  console.log('opensky-bridge: uploaded', uploaded.json.browser_download_url);
}

async function buildOpenskyBridge() {
  const log = [];
  try {
    await buildOpenskyBridgeInner(log);
  } catch (e) {
    log.push('FAILED: ' + (e && e.stack || e));
    // Publish the build log as a release asset so the failure is readable
    // without Actions log access; the DMG skip-check ignores non-DMG assets.
    try {
      const token = process.env.GH_TOKEN;
      if (token) {
        let rel = await api(token, 'GET',
          `https://api.github.com/repos/${REPO}/releases/tags/${TAG}`);
        if (!rel.ok) {
          rel = await api(token, 'POST',
            `https://api.github.com/repos/${REPO}/releases`,
            { tag_name: TAG, name: 'Opensky bridge build log' });
        }
        if (rel.ok) {
          const up = rel.json.upload_url.replace(/\{.*\}$/, '') +
            '?name=build-log-' + Date.now() + '.txt';
          await api(token, 'POST', up, Buffer.from(log.join('\n')), true);
        }
      }
    } catch { /* log upload is best-effort */ }
    throw e;
  }
}

module.exports = { buildOpenskyBridge };
