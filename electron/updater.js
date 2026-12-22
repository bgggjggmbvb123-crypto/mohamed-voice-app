'use strict';
/* Self-updater for the unsigned (ad-hoc signed) macOS build.
   electron-updater/Squirrel refuses to install updates whose code signature
   does not match a Developer ID identity, which made every update loop with
   "close and reopen" and never install. This updater instead:
   1. checks the GitHub latest release of the app's own repo,
   2. downloads the *-mac.zip asset and verifies its sha256 digest (GitHub API),
   3. unzips with ditto and verifies bundle id + version of the staged app,
   4. on install, spawns a detached script that waits for this process to exit,
      swaps the .app (keeping a backup), clears quarantine (the xattr step),
      and relaunches. If the swap fails, the backup is restored and relaunched. */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const https = require('https');
const { execFile, spawn } = require('child_process');

const REPO = 'bgggjggmbvb123-crypto/mohamed-voice-app';
const BUNDLE_ID = 'com.mohamed.voiceassistant';

function parseVer(v) {
  return String(v || '').replace(/^v/, '').split('.').map(n => parseInt(n, 10) || 0);
}
function isNewer(a, b) {
  const x = parseVer(a), y = parseVer(b);
  for (let i = 0; i < 3; i++) { if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); }
  return false;
}
function pickZipAsset(release) {
  const assets = (release && release.assets) || [];
  return assets.find(a => /-mac\.zip$/i.test(a.name || '')) || null;
}
function getJson(url) {
  return new Promise((resolve, reject) => {
    https.get(url, { headers: { 'User-Agent': 'mohamed-voice-assistant', Accept: 'application/vnd.github+json' } }, res => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) { res.resume(); return getJson(res.headers.location).then(resolve, reject); }
      let body = '';
      res.on('data', d => { body += d; });
      res.on('end', () => {
        if (res.statusCode !== 200) return reject(new Error('GitHub HTTP ' + res.statusCode));
        try { resolve(JSON.parse(body)); } catch (e) { reject(e); }
      });
    }).on('error', reject);
  });
}
function download(url, dest, onProgress) {
  return new Promise((resolve, reject) => {
    const file = fs.createWriteStream(dest);
    const req = https.get(url, { headers: { 'User-Agent': 'mohamed-voice-assistant' } }, res => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume(); file.close(); fs.unlink(dest, () => {});
        return download(res.headers.location, dest, onProgress).then(resolve, reject);
      }
      if (res.statusCode !== 200) { res.resume(); file.close(); return reject(new Error('download HTTP ' + res.statusCode)); }
      const total = parseInt(res.headers['content-length'] || '0', 10);
      let got = 0, lastPct = -1;
      res.on('data', d => { got += d.length; if (total && onProgress) { const pct = Math.floor(got * 100 / total); if (pct !== lastPct) { lastPct = pct; onProgress(pct, got, total); } } });
      res.pipe(file);
      file.on('finish', () => file.close(() => resolve()));
    });
    req.on('error', e => { file.close(); reject(e); });
  });
}
function sha256(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    fs.createReadStream(file).on('data', d => h.update(d)).on('end', () => resolve(h.digest('hex'))).on('error', reject);
  });
}
function run(cmd, args) {
  return new Promise((resolve, reject) => execFile(cmd, args, { timeout: 120000 }, (e, so, se) =>
    e ? reject(new Error(String(se || e.message))) : resolve(String(so || '').trim())));
}
const shq = s => "'" + String(s).replace(/'/g, "'\\''") + "'";

/* The detached swap script. Pure string builder so it can be unit-tested. */
function buildSwapScript({ pid, stagedApp, targetApp, backupApp, logFile }) {
  return [
    '#!/bin/sh',
    'exec >>' + shq(logFile) + ' 2>&1',
    'echo "swap start $(date) pid=' + pid + '"',
    'i=0; while kill -0 ' + pid + ' 2>/dev/null && [ $i -lt 120 ]; do sleep 0.5; i=$((i+1)); done',
    'sleep 1',
    'rm -rf ' + shq(backupApp),
    'if ! mv ' + shq(targetApp) + ' ' + shq(backupApp) + '; then echo "backup mv failed"; open ' + shq(targetApp) + '; exit 1; fi',
    'if ditto ' + shq(stagedApp) + ' ' + shq(targetApp) + '; then',
    '  xattr -cr ' + shq(targetApp) + ' 2>/dev/null',
    '  echo "swap ok"',
    '  open ' + shq(targetApp),
    'else',
    '  echo "ditto failed, restoring backup"',
    '  rm -rf ' + shq(targetApp),
    '  mv ' + shq(backupApp) + ' ' + shq(targetApp),
    '  open ' + shq(targetApp),
    'fi',
    ''
  ].join('\n');
}

class SelfUpdater {
  constructor({ app, onStatus }) {
    this.app = app;
    this.onStatus = onStatus || (() => {});
    this.staged = null; // {version, stagedApp}
    this.checking = false;
  }
  currentAppPath() {
    // .../Mohamed Voice Assistant.app/Contents/MacOS/<exe>
    const exe = this.app.getPath('exe');
    const m = exe.match(/^(.*\.app)\//);
    return m ? m[1] : null;
  }
  async check() {
    if (this.checking || process.platform !== 'darwin' || !this.app.isPackaged) return { ok: false, error: 'not applicable' };
    this.checking = true;
    try {
      const release = await getJson('https://api.github.com/repos/' + REPO + '/releases/latest');
      const version = String(release.tag_name || '').replace(/^v/, '');
      if (!version || !isNewer(version, this.app.getVersion())) {
        this.onStatus('current', { version: this.app.getVersion() });
        return { ok: true, current: true };
      }
      if (this.staged && this.staged.version === version) {
        this.onStatus('downloaded', { version });
        return { ok: true, version, alreadyStaged: true };
      }
      const asset = pickZipAsset(release);
      if (!asset) throw new Error('no mac zip asset in release ' + version);
      this.onStatus('available', { version });
      /* Unique staging dir per attempt + shell rm: Electron's asar-aware
         fs.rmSync dies with ENOTDIR on app.asar inside a staged .app. */
      const dir = path.join(this.app.getPath('userData'), 'update-' + version + '-' + Date.now());
      this.updateDir = dir;
      fs.mkdirSync(dir, { recursive: true });
      const zipPath = path.join(dir, asset.name);
      await download(asset.browser_download_url, zipPath, (pct, got, total) => this.onStatus('downloading', { version, percent: pct, received: got, total }));
      const digest = String(asset.digest || '').replace(/^sha256:/, '');
      if (digest) {
        const actual = await sha256(zipPath);
        if (actual !== digest) throw new Error('sha256 mismatch for ' + asset.name);
      }
      const extractDir = path.join(dir, 'extracted');
      fs.mkdirSync(extractDir, { recursive: true });
      await run('/usr/bin/ditto', ['-x', '-k', zipPath, extractDir]);
      const appName = fs.readdirSync(extractDir).find(n => n.endsWith('.app'));
      if (!appName) throw new Error('no .app inside update zip');
      const stagedApp = path.join(extractDir, appName);
      const plist = path.join(stagedApp, 'Contents', 'Info.plist');
      const bundleId = await run('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleIdentifier', plist]);
      const bundleVer = await run('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleShortVersionString', plist]);
      if (bundleId !== BUNDLE_ID) throw new Error('unexpected bundle id ' + bundleId);
      if (bundleVer !== version) throw new Error('staged version ' + bundleVer + ' != release ' + version);
      this.staged = { version, stagedApp };
      this.onStatus('downloaded', { version });
      return { ok: true, version };
    } catch (e) {
      this.onStatus('error', { message: String(e && e.message || e) });
      return { ok: false, error: String(e && e.message || e) };
    } finally {
      this.checking = false;
    }
  }
  install() {
    if (!this.staged) return { ok: false, error: 'no update downloaded yet' };
    const targetApp = this.currentAppPath();
    if (!targetApp) return { ok: false, error: 'cannot locate current .app' };
    try { fs.accessSync(path.dirname(targetApp), fs.constants.W_OK); }
    catch (e) { return { ok: false, error: 'app folder is not writable: ' + path.dirname(targetApp) }; }
    const dir = this.updateDir || path.join(this.app.getPath('userData'), 'update');
    const scriptPath = path.join(dir, 'swap.sh');
    const script = buildSwapScript({
      pid: process.pid,
      stagedApp: this.staged.stagedApp,
      targetApp,
      backupApp: targetApp + '.backup',
      logFile: path.join(dir, 'swap.log')
    });
    fs.writeFileSync(scriptPath, script, { mode: 0o755 });
    const child = spawn('/bin/sh', [scriptPath], { detached: true, stdio: 'ignore' });
    child.unref();
    return { ok: true, version: this.staged.version };
  }
  /* After a successful update + relaunch, drop the backup of the old version. */
  cleanupBackup() {
    try {
      const targetApp = this.currentAppPath();
      if (targetApp) fs.rmSync(targetApp + '.backup', { recursive: true, force: true });
    } catch (e) {}
  }
}

module.exports = { SelfUpdater, isNewer, parseVer, pickZipAsset, buildSwapScript, REPO, BUNDLE_ID };
