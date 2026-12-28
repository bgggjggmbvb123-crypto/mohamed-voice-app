const { execFileSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const https = require('https');
const path = require('path');

/* Bundle pinned Cua Driver (trycua/cua, MIT) as her hands.
   Exact version + SHA256 verified at build time; never "latest".
   The bare arm64 binary goes in Contents/Resources/cua-driver and is
   spawned directly by Electron main in embedded mode, so TCC grants
   attach to Mohamed Voice Assistant itself. Ad-hoc sign whole bundle. */
const CUA_VERSION = '0.87.0';
const CUA_ASSET = 'cua-driver-rs-0.87.0-darwin-arm64-binary.tar.gz';
const CUA_SHA256 = '83cd50380a000016da3e90df7fb8a4c69337634d8572573c60f4ae667858dc59';
const CUA_URL = 'https://github.com/trycua/cua/releases/download/cua-driver-rs-v' +
  CUA_VERSION + '/' + CUA_ASSET;

function download(url, dest, redirects) {
  return new Promise((resolve, reject) => {
    https.get(url, { headers: { 'User-Agent': 'mohamed-voice-build' } }, res => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location &&
          (redirects || 0) < 5) {
        res.resume();
        return resolve(download(res.headers.location, dest, (redirects || 0) + 1));
      }
      if (res.statusCode !== 200) return reject(new Error('cua download http ' + res.statusCode));
      const out = fs.createWriteStream(dest);
      res.pipe(out);
      out.on('finish', () => out.close(resolve));
      out.on('error', reject);
    }).on('error', reject);
  });
}

exports.default = async function (context) {
  if (context.electronPlatformName !== 'darwin') return;
  const app = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`);
  const resources = path.join(app, 'Contents', 'Resources');
  fs.mkdirSync(resources, { recursive: true });
  const tarball = path.join(context.appOutDir, CUA_ASSET);
  await download(CUA_URL, tarball);
  const hash = crypto.createHash('sha256').update(fs.readFileSync(tarball)).digest('hex');
  if (hash !== CUA_SHA256)
    throw new Error('Cua Driver SHA256 mismatch: ' + hash + ' != ' + CUA_SHA256);
  const extractDir = path.join(context.appOutDir, 'cua-extract');
  fs.mkdirSync(extractDir, { recursive: true });
  execFileSync('tar', ['-xzf', tarball, '-C', extractDir], { stdio: 'inherit' });
  const found = [];
  (function walk(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name === 'cua-driver') found.push(p);
    }
  })(extractDir);
  if (!found.length) throw new Error('cua-driver binary not found in ' + CUA_ASSET);
  const dest = path.join(resources, 'cua-driver');
  fs.copyFileSync(found[0], dest);
  fs.chmodSync(dest, 0o755);
  console.log('Bundled Cua Driver ' + CUA_VERSION + ' (' +
    fs.statSync(dest).size + ' bytes) sha256 verified');
  fs.rmSync(tarball, { force: true });
  fs.rmSync(extractDir, { recursive: true, force: true });
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', app], { stdio: 'inherit' });
  execFileSync('codesign', ['--verify', '--deep', '--strict', app], { stdio: 'inherit' });
};
