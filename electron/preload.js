const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('nativeDevice', {
  isNative: true,
  platform: 'macos',
  openApp: (app, query) => ipcRenderer.invoke('device:openApp', { app, query }),
  playMusic: (query, platform) => ipcRenderer.invoke('device:playMusic', { query, platform }),
  musicControl: (action, value) => ipcRenderer.invoke('device:musicControl', { action, value }),
  openSite: (site, query) => ipcRenderer.invoke('device:openSite', { site, query }),
  openFile: (path) => ipcRenderer.invoke('device:openFile', { path }),
  duck: (on) => ipcRenderer.invoke('device:duck', { on }),
  notify: (title, body) => ipcRenderer.invoke('device:notify', { title, body }),
  setAutoLaunch: (on) => ipcRenderer.invoke('device:setAutoLaunch', { on }),
  checkUpdate: () => ipcRenderer.invoke('update:check'),
  installUpdate: () => ipcRenderer.invoke('update:install'),
  onUpdate: (cb) => ipcRenderer.on('update:status', (e,info) => { try{cb(info);}catch(err){} }),
  onWake: (cb) => ipcRenderer.on('device:wake', () => { try{cb();}catch(e){} }),
});
