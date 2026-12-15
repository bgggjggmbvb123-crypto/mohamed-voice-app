const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('nativeDevice', {
  isNative: true,
  platform: 'macos',
  openApp: (app, query) => ipcRenderer.invoke('device:openApp', { app, query }),
  playMusic: (query, platform) => ipcRenderer.invoke('device:playMusic', { query, platform }),
  musicControl: (action, value) => ipcRenderer.invoke('device:musicControl', { action, value }),
  openSite: (site, query) => ipcRenderer.invoke('device:openSite', { site, query }),
  openFile: (path) => ipcRenderer.invoke('device:openFile', { path }),
});
