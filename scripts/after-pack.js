const { execFileSync } = require('child_process');
const path = require('path');
/* No bundled driver anymore: Hammerspoon (signed, stable identity) is
   her hands, so our ad-hoc signature changing per build no longer
   invalidates control grants. Just ad-hoc sign the bundle itself. */
exports.default = async function (context) {
  if (context.electronPlatformName !== 'darwin') return;
  const app = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`);
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', app], { stdio: 'inherit' });
  execFileSync('codesign', ['--verify', '--deep', '--strict', app], { stdio: 'inherit' });
};
