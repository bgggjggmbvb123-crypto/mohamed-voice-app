const { app, BrowserWindow, session, Tray, Menu, nativeImage } = require('electron');
const path = require('path');
let win, tray, quitting = false;
function createWindow() {
  win = new BrowserWindow({
    width: 900, height: 900, backgroundColor: '#070a12', title: 'مساعد محمد الصوتي',
    webPreferences: { contextIsolation: true, nodeIntegration: false }
  });
  win.loadFile(path.join(__dirname, '..', 'www', 'index.html'));
  // Keep listening in background: hide instead of close
  win.on('close', (e) => { if (!quitting) { e.preventDefault(); win.hide(); } });
}
app.whenReady().then(() => {
  // Grant mic to our own page only
  session.defaultSession.setPermissionRequestHandler((wc, permission, cb) => cb(permission === 'media'));
  session.defaultSession.setPermissionCheckHandler((wc, permission) => permission === 'media');
  createWindow();
  const icon = nativeImage.createFromPath(path.join(__dirname, '..', 'www', 'icons', 'icon-192.png'));
  tray = new Tray(icon.resize({ width: 18, height: 18 }));
  tray.setToolTip('مساعد محمد');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'إظهار المساعد', click: () => { win.show(); win.focus(); } },
    { label: 'خروج', click: () => { quitting = true; app.quit(); } }
  ]));
  tray.on('click', () => { win.show(); win.focus(); });
  app.on('activate', () => { win.show(); });
});
app.on('before-quit', () => { quitting = true; });
app.on('window-all-closed', () => { /* stay in tray/background */ });
