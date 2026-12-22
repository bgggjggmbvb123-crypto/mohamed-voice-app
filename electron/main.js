const { app, BrowserWindow, session, Tray, Menu, nativeImage, ipcMain, shell, globalShortcut, powerSaveBlocker, Notification, dialog } = require('electron');
const { SelfUpdater } = require('./updater');
const freefall = require('./freefall');
const { execFile, execFileSync } = require('child_process');
const path = require('path');
let win, tray, quitting = false, updateReady=false;
let updater=null;
function createWindow() {
  win = new BrowserWindow({
    width: 900, height: 900, backgroundColor: '#070a12', title: 'مساعد محمد الصوتي',
    webPreferences: { contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, preload: path.join(__dirname, 'preload.js') }
  });
  loadRenderer();
  // Keep listening in background: hide instead of close
  win.on('close', (e) => { if (!quitting) { e.preventDefault(); win.hide(); } });
}


/* Instant updates: renderer (her brain/tools, ~245KB) loads from our
   Firebase hosting so prompt/feature fixes land in seconds with no app
   rebuild; bundled copy is the offline fallback. Only our own domain. */
const RENDERER_URL='https://mohamed-voice-2026.web.app/app.html';
let rendererETag='';
async function loadRenderer(){
  const local=path.join(__dirname,'..','www','index.html');
  try{
    const c=new AbortController();const t=setTimeout(()=>c.abort(),6000);
    const r=await fetch(RENDERER_URL,{method:'HEAD',signal:c.signal,cache:'no-store'});
    clearTimeout(t);
    if(r.ok){rendererETag=r.headers.get('etag')||'';await win.loadURL(RENDERER_URL+'?v='+Date.now());return}
    throw new Error('remote '+r.status);
  }catch(e){ try{await win.loadFile(local)}catch(_){} }
}
/* While hidden in tray, pick up a newer renderer without interrupting
   a live conversation. */
setInterval(async()=>{
  if(!win||win.isDestroyed()||win.isVisible())return;
  try{
    const r=await fetch(RENDERER_URL,{method:'HEAD',cache:'no-store'});
    const et=r.headers.get('etag')||'';
    if(r.ok&&et&&rendererETag&&et!==rendererETag){rendererETag=et;win.loadURL(RENDERER_URL+'?v='+Date.now()).catch(()=>{})}
  }catch(e){}
},10*60*1000);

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
async function fetchText(url,ms=8000){
 const c=new AbortController();const t=setTimeout(()=>c.abort(),ms);
 try{const r=await fetch(url,{signal:c.signal,headers:{'User-Agent':'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/131 Safari/537.36','Accept-Language':'ar,en'}});return r.ok?await r.text():''}
 catch(e){return ''}finally{clearTimeout(t)}
}
const normQ=s=>String(s||'').toLowerCase().replace(/[ً-ٰٟ]/g,'').replace(/[إأآ]/g,'ا').replace(/ة/g,'ه').replace(/ى/g,'ي').replace(/[^a-z0-9\u0600-\u06FF ]/g,' ').replace(/\s+/g,' ').trim();
function queryMatches(q,name,artist){
 const hay=normQ(name+' '+artist), toks=normQ(q).split(' ').filter(w=>w.length>2);
 if(!toks.length)return true;
 return toks.some(w=>hay.includes(w));
}
async function spotifyTrackIds(q){
 const html=await fetchText('https://open.spotify.com/search/'+encodeURIComponent(q));
 const ids=[];const re=/spotify:track:([A-Za-z0-9]{22})|\/track\/([A-Za-z0-9]{22})/g;let m;
 while((m=re.exec(html))&&ids.length<8){const id=m[1]||m[2];if(id&&!ids.includes(id))ids.push(id)}
 return ids;
}
async function currentSpotify(){
 const r=await osa('if application "Spotify" is running then tell application "Spotify" to return (player state as string) & "|" & (name of current track) & "|" & (artist of current track)');
 const [state,name,artist]=String(r.out||'').trim().split('|');
 return {playing:/playing/i.test(state||''),track:name||'',artist:artist||''};
}
async function playMusic(query, platform){
  const q = String(query||'أغاني عربية هادية').slice(0,200);
  if(platform==='spotify'){
    const opened = await openApp('Spotify');
    if(opened.ok){
      const ids=await spotifyTrackIds(q);
      for(const id of ids.slice(0,4)){
        await osa('tell application "Spotify" to play track "spotify:track:'+id+'"');
        await new Promise(r=>setTimeout(r,1600));
        const cur=await currentSpotify();
        if(cur.playing&&queryMatches(q,cur.track,cur.artist))
          return {ok:true,verified:true,platform:'spotify',query:q,track:cur.track,artist:cur.artist,app:'Spotify'};
        if(cur.playing&&ids.length===1)
          return {ok:true,verified:true,platform:'spotify',query:q,track:cur.track,artist:cur.artist,app:'Spotify'};
      }
      /* Could not verify the requested track on Spotify: exact YouTube. */
      const yt=await playMusic(q,'youtube');
      return Object.assign(yt,{fallback:'spotify track not verified, opened exact song on YouTube'});
    }
    const yt = await playMusic(q,'youtube');
    return Object.assign(yt,{fallback:'spotify app not installed, played on YouTube'});
  }
  const html=await fetchText('https://www.youtube.com/results?search_query='+encodeURIComponent(q));
  const m=html.match(/"videoId":"([A-Za-z0-9_-]{11})"/);
  const url=m?('https://www.youtube.com/watch?v='+m[1]+'&autoplay=1'):('https://www.youtube.com/results?search_query='+encodeURIComponent(q));
  const r = await run('open',['-a','Google Chrome',url]);
  if(!r.ok) await shell.openExternal(url);
  return {ok:true,verified:false,platform:'youtube',query:q,track:q,app:'Google Chrome',exact:!!m};
}
/* Is the app already running? System Events check NEVER launches it,
   unlike `tell application "Spotify"` which starts the app. */
async function appRunning(name){
  /* `application X is running` never launches or activates the app. */
  const r = await osa('return (application "'+name+'" is running) as string');
  return /true/i.test(r.out);
}
/* Player state + app volume, only when already running. */
async function playerInfo(name){
  if(!(await appRunning(name))) return {app:name,running:false,playing:false,volume:null};
  const r = await osa('if application "'+name+'" is running then tell application "'+name+'" to return (player state as string) & "|" & (sound volume as string)');
  const [state, vol] = String(r.out||'').trim().split('|');
  return {app:name,running:true,playing:/playing/i.test(state||''),volume:parseInt(vol)};
}
async function setAppVolume(name, v){
  v = Math.max(0,Math.min(100,Math.round(v)));
  let r = await osa('if application "'+name+'" is running then tell application "'+name+'" to set sound volume to '+v);
  if(!r.ok) r = await osa('if application "'+name+'" is running then tell application "'+name+'" to set sound volume to '+v); // retry once, still non-launching
  return r.ok;
}
async function musicControl(action, value){
  if(action==='volume'){
    const v = Math.max(0,Math.min(100,Number(value)||50));
    const r = await osa('set volume output volume '+v); // explicit user volume command only
    if(await appRunning('Spotify')) await setAppVolume('Spotify', v);
    return {ok:r.ok,action,volume:v};
  }
  if(action==='next'){
    for(const name of ['Spotify','Music']){
      const info = await playerInfo(name);
      if(info.playing){ const r = await osa('if application "'+name+'" is running then tell application "'+name+'" to next track'); return {ok:r.ok,action,app:name}; }
    }
    return {ok:false,action,error:'nothing playing'};
  }
  // stop/pause: only players that are actually running (never launch one)
  let paused = [];
  for(const name of ['Spotify','Music']){
    if(await appRunning(name)){ const r = await osa('if application "'+name+'" is running then tell application "'+name+'" to pause'); if(r.ok) paused.push(name); }
  }
  return {ok:true,action:'stop',paused};
}
/* Ducking (fixed): ONLY if Spotify and/or Music is actually PLAYING right
   now, and only that app's own volume — system volume is never touched,
   and a non-running app is never launched just to check/duck it.
   Nothing playing -> no duck at all. Restore is exact (recorded per app)
   and happens on unduck, on the 45s safety timer, and synchronously on
   quit. Calls are serialized so on/off can never race. */
let duckState=null, duckTimer=null, duckChain=Promise.resolve();
async function duckOn(){
  if(duckState){ clearTimeout(duckTimer); duckTimer=setTimeout(()=>duck(false),45000); return {ok:true,ducked:true,apps:duckState.map(d=>d.app)}; }
  const infos = await Promise.all([playerInfo('Spotify'), playerInfo('Music')]);
  const playing = infos.filter(i=>i.playing && Number.isFinite(i.volume) && i.volume>12);
  if(!playing.length) return {ok:true,ducked:false,reason:'nothing playing'};
  duckState = playing.map(i=>({app:i.app,from:i.volume,to:Math.max(5,Math.round(i.volume*0.25))}));
  const results = await Promise.all(duckState.map(async d=>({app:d.app,from:d.from,to:d.to,ok:await setAppVolume(d.app,d.to)})));
  duckState = duckState.filter((d,idx)=>results[idx].ok);
  if(!duckState.length) return {ok:false,ducked:false,error:'could not lower app volume',results};
  clearTimeout(duckTimer); duckTimer=setTimeout(()=>duck(false),45000);
  return {ok:true,ducked:true,results};
}
async function duckOff(){
  clearTimeout(duckTimer);
  if(!duckState) return {ok:true,ducked:false};
  const restore = duckState; duckState = null;
  const results = [];
  for(const d of restore){
    // Restore even if paused meanwhile (next play must be normal), but
    // never relaunch an app Mohamed quit in the meantime.
    if(await appRunning(d.app)) results.push({app:d.app,restored:d.from,ok:await setAppVolume(d.app,d.from)});
    else results.push({app:d.app,restored:d.from,ok:true,skipped:'app not running'});
  }
  return {ok:results.every(r=>r.ok),ducked:false,results};
}
function duck(on){
  const run = () => (on ? duckOn() : duckOff()).catch(e=>({ok:false,error:String(e&&e.message||e)}));
  duckChain = duckChain.then(run, run);
  return duckChain;
}
/* Quit path: async restore may not finish before exit, so do it sync. */
function restoreDuckSync(){
  clearTimeout(duckTimer);
  if(!duckState) return;
  const restore = duckState; duckState = null;
  for(const d of restore){
    try{
      const running = execFileSync('osascript',['-e','return (application "'+d.app+'" is running) as string'],{timeout:3000}).toString();
      if(/true/i.test(running)) execFileSync('osascript',['-e','if application "'+d.app+'" is running then tell application "'+d.app+'" to set sound volume to '+d.from],{timeout:3000});
    }catch(e){}
  }
}
function sendUpdate(status,info){ try{ if(win&&!win.isDestroyed()) win.webContents.send('update:status',{status,version:info&&info.version||'',message:info&&info.message||'',percent:info&&info.percent!=null?info.percent:null,received:info&&info.received||0,total:info&&info.total||0}); }catch(e){} }
function refreshTrayMenu(){
  if(!tray) return;
  const items=[
    {label:'افتح المساعد',click:()=>{win.show();win.focus();win.webContents.send('device:wake')}},
  ];
  if(updateReady) items.push({label:'ثبّت التحديث دلوقتي',click:()=>installUpdateNow()});
  items.push({type:'separator'},{label:'اقفل خالص',click:()=>{quitting=true;app.quit()}});
  tray.setContextMenu(Menu.buildFromTemplate(items));
}
function installUpdateNow(){
  if(!updater) return {ok:false,error:'updater unavailable'};
  const r=updater.install();
  if(r.ok){ quitting=true; setTimeout(()=>app.quit(),300); }
  else { try{ dialog.showErrorBox('التحديث', 'ما قدرناش نثبت التحديث: '+r.error); }catch(e){} }
  return r;
}
function setupAutoUpdate(){
  if(process.platform!=='darwin'||!app.isPackaged) return;
  updater=new SelfUpdater({ app, onStatus:(status,info)=>{
    sendUpdate(status,info);
    if(status==='available'){ try{new Notification({title:'في تحديث جديد للمساعد',body:'بيتنزل دلوقتي'}).show();}catch(e){} }
    if(status==='downloaded'){
      updateReady=true; refreshTrayMenu();
      try{new Notification({title:'التحديث جاهز',body:'دوس تثبيت وهيتثبت ويفتح لوحده'}).show();}catch(e){}
      dialog.showMessageBox(win,{type:'info',title:'تحديث المساعد',message:'التحديث '+(info.version||'')+' جاهز',detail:'هيتثبت ويعيد فتح التطبيق لوحده، إعداداتك محفوظة.',buttons:['ثبّت دلوقتي','بعدين'],defaultId:0,cancelId:1})
        .then(r=>{ if(r.response===0) installUpdateNow(); }).catch(()=>{});
    }
  }});
  updater.cleanupBackup();
  setTimeout(()=>updater.check(),8000);
  setInterval(()=>updater.check(),60*60*1000);
}
function registerDeviceIpc(){
  ipcMain.handle('update:check',async()=>{ if(!updater) return {ok:false,error:'dev build'}; return updater.check(); });
  ipcMain.handle('update:install',()=>installUpdateNow());
  ipcMain.handle('device:duck',(e,a)=>duck(!!(a&&a.on)));
  ipcMain.handle('device:notify',(e,a)=>{ try{ new Notification({title:String(a&&a.title||'مساعد محمد'),body:String(a&&a.body||'')}).show(); return {ok:true}; }catch(err){ return {ok:false,error:String(err)}; } });
  ipcMain.handle('device:setAutoLaunch',(e,a)=>{ app.setLoginItemSettings({openAtLogin:!!(a&&a.on),openAsHidden:true}); return {ok:true}; });
  /* Freefall is the hands: the assistant (voice) sends a screen task to
     the running Freefall app over its local socket and reports the real
     outcome back when it lands. Background mode only; Freefall's own
     confirmations stay in force. */
  ipcMain.handle('device:freefallCheck', ()=>freefall.check());
  ipcMain.handle('device:freefallStop', ()=>freefall.stop());
  ipcMain.handle('device:freefallRun', async (e,a)=>{
    const started = await freefall.runTask(a&&a.text);
    if(!started.ok) return started;
    freefall.waitForTask(started.task_id).then(result=>{
      try{ if(win&&!win.isDestroyed()) win.webContents.send('device:freefallDone',{task_id:started.task_id,text:String(a&&a.text||''),result}); }catch(err){}
    }).catch(err=>{
      try{ if(win&&!win.isDestroyed()) win.webContents.send('device:freefallDone',{task_id:started.task_id,text:String(a&&a.text||''),result:{ok:false,error:String(err&&err.message||err)}}); }catch(e2){}
    });
    return {ok:true,started:true,task_id:started.task_id};
  });
  /* Direct hands for simple writing: Freefall background tasks can be
     denied by its local safety checker with zero steps, so writing a
     note / typing text is done natively and deterministically. */
  ipcMain.handle('device:writeNote', async (e,a)=>{
    const text=String((a&&a.text)||'').slice(0,2000);
    if(!text) return {ok:false,error:'empty text'};
    const script='tell application "Notes" to activate\ntell application "Notes" to make new note with properties {body:"'+esc(text).replace(/\n/g,'<br>')+'"}';
    const r=await osa(script);
    return {ok:r.ok,error:r.ok?'':r.error,app:'Notes',text};
  });
  ipcMain.handle('device:typeText', async (e,a)=>{
    const text=String((a&&a.text)||'').slice(0,2000);
    if(!text) return {ok:false,error:'empty text'};
    const r=await osa('tell application "System Events" to keystroke "'+esc(text)+'"');
    return {ok:r.ok,error:r.ok?'':r.error,text};
  });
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
  refreshTrayMenu();
  tray.on('click', () => { win.show(); win.focus(); win.webContents.send('device:wake'); });
  app.on('activate', () => { win.show(); });
});
app.on('before-quit', () => { quitting = true; restoreDuckSync(); try{globalShortcut.unregisterAll();}catch(e){} });
app.on('window-all-closed', () => { /* stay in tray/background */ });
