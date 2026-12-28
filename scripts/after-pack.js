const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
exports.default = async function (context) {
  if (context.electronPlatformName !== 'darwin') return;
  const app = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`);
  /* Compile the native control helper INTO the bundle (Resources/native)
     so the Accessibility/Screen Recording grant for the app covers it
     (same bundle, responsible process = the app), then ad-hoc sign the
     whole bundle including the helper. swiftc exists on macOS runners. */
  const src = path.join(process.cwd(), 'electron', 'native', 'mohamed-control-helper.swift');
  const destDir = path.join(app, 'Contents', 'Resources', 'native');
  const dest = path.join(destDir, 'mohamed-control-helper');
  fs.mkdirSync(destDir, { recursive: true });
  execFileSync('swiftc', ['-O', '-o', dest, src], { stdio: 'inherit' });
  fs.chmodSync(dest, 0o755);
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', app], { stdio: 'inherit' });
  execFileSync('codesign', ['--verify', '--deep', '--strict', app], { stdio: 'inherit' });
};
