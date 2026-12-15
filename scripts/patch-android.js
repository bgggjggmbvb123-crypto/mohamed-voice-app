// Adds mic + foreground-service permissions to the Capacitor-generated Android project.
const fs = require('fs');
const p = 'android/app/src/main/AndroidManifest.xml';
let x = fs.readFileSync(p, 'utf8');
const perms = [
  'android.permission.RECORD_AUDIO',
  'android.permission.MODIFY_AUDIO_SETTINGS',
  'android.permission.FOREGROUND_SERVICE',
  'android.permission.FOREGROUND_SERVICE_MICROPHONE',
  'android.permission.POST_NOTIFICATIONS',
  'android.permission.WAKE_LOCK',
  'android.permission.INTERNET'
];
for (const perm of perms) {
  if (!x.includes(perm)) x = x.replace('</manifest>', `    <uses-permission android:name="${perm}" />\n</manifest>`);
}
// Keep screen/mic session alive; activity stays single-top
x = x.replace('android:launchMode="singleTask"', 'android:launchMode="singleTask" android:keepScreenOn="true"');
fs.writeFileSync(p, x);
console.log('AndroidManifest patched: mic + foreground service permissions');
