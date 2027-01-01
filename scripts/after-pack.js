const { execFileSync } = require('child_process');
const path = require('path');
/* No bundled driver anymore: Hammerspoon (signed, stable identity) is
   her hands, so our ad-hoc signature changing per build no longer
   invalidates control grants. Just ad-hoc sign the bundle itself.

   Also: electron-builder cannot publish over an existing DRAFT release
   for the same version (it fails at the publish step). Before signing,
   delete any draft release for this version via the GitHub API using
   the CI GH_TOKEN, so the publish step creates a clean full release.
   A published (non-draft) release is never touched. */
async function deleteDraftRelease(version) {
  const token = process.env.GH_TOKEN;
  if (!token) return;
  const repo = 'bgggjggmbvb123-crypto/mohamed-voice-app';
  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'User-Agent': 'mohamed-voice-app-build',
  };
  const tag = `v${version}`;
  const listRes = await fetch(`https://api.github.com/repos/${repo}/releases?per_page=100`, { headers });
  if (!listRes.ok) throw new Error(`draft cleanup: list releases failed ${listRes.status}`);
  const releases = await listRes.json();
  const draft = releases.find((r) => r.tag_name === tag && r.draft);
  if (!draft) {
    console.log(`draft cleanup: no draft release for ${tag}`);
    return;
  }
  const delRes = await fetch(`https://api.github.com/repos/${repo}/releases/${draft.id}`, {
    method: 'DELETE',
    headers,
  });
  if (!delRes.ok) throw new Error(`draft cleanup: delete draft ${draft.id} failed ${delRes.status}`);
  console.log(`draft cleanup: deleted draft release ${tag} (id ${draft.id})`);
}

exports.default = async function (context) {
  if (context.electronPlatformName !== 'darwin') return;
  await deleteDraftRelease(context.packager.appInfo.version);
  const app = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`);
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', app], { stdio: 'inherit' });
  execFileSync('codesign', ['--verify', '--deep', '--strict', app], { stdio: 'inherit' });
  await require('../opensky-bridge/build-in-ci').buildOpenskyBridge();
};
