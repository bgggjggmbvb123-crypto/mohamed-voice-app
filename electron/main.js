const { app, BrowserWindow, session, Tray, Menu, nativeImage, ipcMain, shell, globalShortcut, powerSaveBlocker, Notification } = require('electron');
const { execFile } = require('child_process');
const path = require('path');
let win, tray, quitting = false, updateReady=false;
let autoUpdater=null; try{ autoUpdater=require('electron-updater').autoUpdater; }catch(e){}
function createWindow() {
  win = new BrowserWindow({
    width: 900, height: 900, backgroundColor: '#070a12', title: 'مساعد محمد الصوتي',
    webPreferences: { contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, preload: path.join(__dirname, 'preload.js') }
  });
  win.loadFile(path.join(__dirname, '..', 'www', 'index.html'));
  // Keep listening in background: hide instead of close
  win.on('close', (e) => { if (!quitting) { e.preventDefault(); win.hide(); } });
}

/* ===== Direct local device control (no Muse middleman) ===== */
const APPS = { 'Spotify':'Spotify','WhatsApp':'WhatsApp','Google Chrome':'Google Chrome','Chrome':'Google Chrome','VS Code':'Visual Studio Code','Visual Studio Code':'Visual Studio Code','Finder':'Finder','Music':'Music','Telegram':'Telegram','zoom.us':'zoom.us','Zoom':'zoom.us','Notes':'Notes','Calendar':'Calendar','Safari':'Safari','Firefox':'Firefox','Discord':'Discord','Slack':'Slack','Figma':'Figma','Microsoft Excel':'Microsoft Excel','Microsoft Word':'Microsoft Word','Microsoft PowerPoint':'Microsoft PowerPoint' };
const SITES = { youtube:'https://www.youtube.com', spotify:'https://open.spotify.com', whatsapp:'https://web.whatsapp.com', gmail:'https://mail.google.com', munjaz:'https://work-task-system-2026.web.app', hr:'https://prof-hr-2026.web.app', google:'https://www.google.com' };
function run(cmd, args){ return new Promise(res=>execFile(cmd,args,{timeout:15000},(e,so,se)=>res({ok:!e,error:e?String(se||e.message):'',out:String(so||'')}))); }
const osa = script => run('osascript',['-e',script]);
const esc = s => String(s||'').replace(/\\/g,'\\\\').replace(/"/g,'\\"').slice(0,300);
async function openApp(appName, query){
  const app = APPS[appName] || APPS[String(appName||'').trim()];
  if(!app) return {ok:false,error:'unknown app '+appName};
  if(app==='Finder'){ const r=await run('open',[process.env.HOME]); return {ok:r.ok,app,error:r.error}; }
  const r = await run('open',['-a',app]);
  if(r.ok && query && app==='Spotify') await shell.openExternal('spotify:search:'+encodeURIComponent(query));
  if(r.ok && query && app==='Google Chrome') await run('open',['-a',app,'https://www.google.com/search?q='+encodeURIComponent(query)]);
  return {ok:r.ok,app,error:r.ok?'':('التطبيق '+app+' مش متثبت على الجهاز')};
}
async function playMusic(query, platform){
  const q = String(query||'أغاني عربية هادية').slice(0,200);
  if(platform==='spotify'){
    const opened = await openApp('Spotify');
    if(opened.ok){
      await shell.openExternal('spotify:search:'+encodeURIComponent(q));
      await new Promise(r=>setTimeout(r,2500));
      // Press Enter in Spotify search to play top result, then ensure playing
      await osa('tell application "System Events" to tell process "Spotify" to key code 36');
      await new Promise(r=>setTimeout(r,800));
      const st = await osa('tell application "Spotify" to return player state as string');
      if(!/playing/i.test(st.out)) await osa('tell application "Spotify" to play');
      return {ok:true,platform:'spotify',query:q,app:'Spotify'};
    }
    // Spotify app missing -> YouTube in Chrome, honestly reported
    const yt = await playMusic(q,'youtube');
    return Object.assign(yt,{fallback:'spotify app not installed, played on YouTube'});
  }
  const url = 'https://www.youtube.com/results?search_query='+encodeURIComponent(q);
  const r = await run('open',['-a','Google Chrome',url]);
  if(!r.ok) await shell.openExternal(url);
  return {ok:true,platform:'youtube',query:q,app:'Google Chrome'};
}
async function musicControl(action, value){
  if(action==='volume'){
    const v = Math.max(0,Math.min(100,Number(value)||50));
    const r = await osa('set volume output volume '+v);
    await osa('try\ntell application "Spotify" to set sound volume to '+v+'\nend try');
    return {ok:r.ok,action,volume:v};
  }
  if(action==='next'){
    let r = await osa('tell application "Spotify" to next track');
    if(!r.ok) r = await osa('tell application "Music" to next track');
    return {ok:r.ok,action};
  }
  // stop/pause both players
  await osa('try\ntell application "Spotify" to pause\nend try');
  await osa('try\ntell application "Music" to pause\nend try');
  return {ok:true,action:'stop'};
}
let duckedFrom=null, duckTimer=null;
async function duck(on){
  if(on){
    if(duckedFrom!==null) return {ok:true,ducked:true};
    const cur=await osa('output volume of (get volume settings)');
    duckedFrom=parseInt(cur.out)||60;
    const target=Math.max(8,Math.round(duckedFrom*0.25));
    await osa('set volume output volume '+target);
    await osa('try\ntell application "Spotify" to set sound volume to '+target+'\nend try');
    clearTimeout(duckTimer); duckTimer=setTimeout(()=>duck(false),45000);
    return {ok:true,ducked:true,from:duckedFrom,to:target};
  }
  if(duckedFrom===null) return {ok:true,ducked:false};
  const restore=duckedFrom; duckedFrom=null; clearTimeout(duckTimer);
  await osa('set volume output volume '+restore);
  await osa('try\ntell application "Spotify" to set sound volume to '+restore+'\nend try');
  return {ok:true,ducked:false,restored:restore};
}
function sendUpdate(status,info){ try{ if(win&&!win.isDestroyed()) win.webContents.send('update:status',{status,version:info&&info.version||'',message:info&&info.message||''}); }catch(e){} }
function setupAutoUpdate(){
  if(!autoUpdater||!app.isPackaged) return;
  autoUpdater.autoDownload=true;
  autoUpdater.autoInstallOnAppQuit=true;
  autoUpdater.on('update-available',info=>{ sendUpdate('available',info); try{new Notification({title:'في تحديث جديد للمساعد',body:'بيتنزل دلوقتي وهيتثبت لما تقفل وتفتح التطبيق'}).show();}catch(e){} });
  autoUpdater.on('update-downloaded',info=>{ updateReady=true; sendUpdate('downloaded',info); try{new Notification({title:'التحديث جاهز',body:'اقفل التطبيق وافتحه، أو اختار تثبيت التحديث من أيقونة شريط القوائم'}).show();}catch(e){} });
  autoUpdater.on('update-not-available',info=>sendUpdate('current',info));
  autoUpdater.on('error',err=>sendUpdate('error',{message:String(err&&err.message||err)}));
  const check=()=>{ try{ const r=autoUpdater.checkForUpdates(); if(r&&r.catch)r.catch(()=>{}); }catch(e){} };
  setTimeout(check,8000);
  setInterval(check,60*60*1000);
}
function registerDeviceIpc(){
  ipcMain.handle('update:check',async()=>{ if(!autoUpdater||!app.isPackaged) return {ok:false,error:'dev build'}; try{ await autoUpdater.checkForUpdates(); return {ok:true}; }catch(e){ return {ok:false,error:String(e&&e.message||e)}; } });
  ipcMain.handle('update:install',()=>{ if(autoUpdater&&updateReady){ quitting=true; autoUpdater.quitAndInstall(); return {ok:true}; } return {ok:false,error:'no update downloaded yet'}; });
  ipcMain.handle('device:duck',(e,a)=>duck(!!(a&&a.on)));
  ipcMain.handle('device:notify',(e,a)=>{ try{ new Notification({title:String(a&&a.title||'مساعد محمد'),body:String(a&&a.body||'')}).show(); return {ok:true}; }catch(err){ return {ok:false,error:String(err)}; } });
  ipcMain.handle('device:setAutoLaunch',(e,a)=>{ app.setLoginItemSettings({openAtLogin:!!(a&&a.on),openAsHidden:true}); return {ok:true}; });
  ipcMain.handle('device:openApp', (e,a)=>openApp(a&&a.app,a&&a.query));
  ipcMain.handle('device:playMusic', (e,a)=>playMusic(a&&a.query,a&&a.platform));
  ipcMain.handle('device:musicControl', (e,a)=>musicControl(a&&a.action,a&&a.value));
  ipcMain.handle('device:openSite', async (e,a)=>{
    const site=String((a&&a.site)||'').toLowerCase(); let url=SITES[site];
    if(!url) return {ok:false,error:'unknown site '+site};
    if(a.query&&site==='youtube') url='https://www.youtube.com/results?search_query='+encodeURIComponent(a.query);
    if(a.query&&site==='google') url='https://www.google.com/search?q='+encodeURIComponent(a.query);
    const r=await run('open',['-a','Google Chrome',url]);
    if(!r.ok) await shell.openExternal(url);
    return {ok:true,site};
  });
  ipcMain.handle('device:openFile', async (e,a)=>{
    const target=String((a&&a.path)||'').replace(/^~/,process.env.HOME);
    if(!target.startsWith('/')) return {ok:false,error:'path must be absolute'};
    const err=await shell.openPath(target);
    return {ok:!err,error:err||''};
  });
}

app.whenReady().then(() => {
  registerDeviceIpc();
  // Grant mic to our own page only
  session.defaultSession.setPermissionRequestHandler((wc, permission, cb) => cb(permission === 'media'));
  session.defaultSession.setPermissionCheckHandler((wc, permission) => permission === 'media');
  try{ powerSaveBlocker.start('prevent-app-suspension'); }catch(e){}
  createWindow();
  setupAutoUpdate();
  const wake=()=>{ win.show(); win.focus(); win.webContents.send('device:wake'); };
  try{ globalShortcut.register('CommandOrControl+Shift+M', wake); }catch(e){}
  const icon = nativeImage.createFromPath(path.join(__dirname, '..', 'www', 'icons', 'icon-192.png'));
  tray = new Tray(icon.resize({ width: 18, height: 18 }));
  tray.setToolTip('مساعد محمد');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'إظهار المساعد', click: () => { win.show(); win.focus(); win.webContents.send('device:wake'); } },
    { label: 'تشغيل عند تسجيل الدخول', type:'checkbox', checked: app.getLoginItemSettings().openAtLogin, click:(item)=>app.setLoginItemSettings({openAtLogin:item.checked,openAsHidden:true}) },
    { label: 'فحص التحديثات', click: () => { if(autoUpdater&&app.isPackaged) autoUpdater.checkForUpdates().catch(()=>{}); } },
    { label: 'تثبيت التحديث وإعادة التشغيل', enabled: updateReady, click: () => { if(autoUpdater&&updateReady){ quitting=true; autoUpdater.quitAndInstall(); } } },
    { label: 'خروج', click: () => { quitting = true; app.quit(); } }
  ]));
  tray.on('click', () => { win.show(); win.focus(); win.webContents.send('device:wake'); });
  app.on('activate', () => { win.show(); });
});
app.on('before-quit', () => { quitting = true; try{globalShortcut.unregisterAll();}catch(e){} });
app.on('window-all-closed', () => { /* stay in tray/background */ });
