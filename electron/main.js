const { app, BrowserWindow, session, Tray, Menu, nativeImage, ipcMain, shell, globalShortcut, powerSaveBlocker, Notification, dialog, clipboard, screen, systemPreferences, desktopCapturer } = require('electron');
const { createMacControl } = require('./mac-control');
const { SelfUpdater } = require('./updater');
const { createOpenskyBridge } = require('./opensky-bridge');
const { createHammerspoonBridge } = require('./hammerspoon');
const crypto = require('crypto');
const { execFile, execFileSync } = require('child_process');
const path = require('path');
let win, tray, quitting = false, updateReady=false;
let updater=null;
function createWindow() {
  win = new BrowserWindow({
    width: 900, height: 900, backgroundColor: '#f4eee5', title: 'مساعد محمد الصوتي',
    webPreferences: { contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, preload: path.join(__dirname, 'preload.js') }
  });
  /* «الصفحة مش متجاوبة»: renderer hang must self-heal, never freeze her.
     Root suspects were the Cua daemon spawn + heavy page; Cua is gone
     (Hammerspoon hands now) and this watchdog reloads a hung renderer. */
  let unresponsiveReloads=0;
  win.webContents.on('unresponsive',()=>{
    if(unresponsiveReloads<3){unresponsiveReloads++;try{win.webContents.reload();}catch(e){}}
    else { try{new Notification({title:'المساعد',body:'الصفحة علّقت، اقفل التطبيق وافتحه تاني'}).show();}catch(e){} }
  });
  win.webContents.on('responsive',()=>{unresponsiveReloads=0;});
  loadRenderer();
  // Keep listening in background: hide instead of close
  win.on('close', (e) => { if (!quitting) { e.preventDefault(); win.hide(); } });
}


/* Instant updates: renderer (her brain/tools, ~245KB) loads from our
   Firebase hosting so prompt/feature fixes land in seconds with no app
   rebuild; bundled copy is the offline fallback. Only our own domain. */
const RENDERER_URL='https://pipecat.divmo.dpdns.org/';
let rendererETag='';
async function loadRenderer(){
  const local=path.join(__dirname,'..','www','index.html');
  try{
    const c=new AbortController();const t=setTimeout(()=>c.abort(),6000);
    const r=await fetch(RENDERER_URL,{signal:c.signal,cache:'no-store'});
    clearTimeout(t);
    if(r.ok){await win.loadURL(RENDERER_URL);return}
    throw new Error('remote '+r.status);
  }catch(e){
    /* Brain unreachable: honest retry page, never the old assistant. */
    await win.loadURL('data:text/html;charset=utf-8,'+encodeURIComponent(
      '<body style="background:#f4eee5;color:#1a1510;font-family:-apple-system;display:grid;place-items:center;height:100vh;margin:0;text-align:center"><div><h2>مش عارفة أوصل لعقلها على السيرفر</h2><p>اتأكد إن النت شغال ودوس تاني</p><button onclick="location.href=\''+RENDERER_URL+'\'" style="padding:12px 28px;border-radius:999px;font-size:16px;background:#17120d;color:#f7ead2;border:0;cursor:pointer">حاول تاني</button></div></body>')).catch(()=>{});
  }
}
/* Brain updates instantly from the server page itself; no reload loop. */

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

/* ===== Song = PLAY, not search (Mohamed, 2026-12-28) =====
   Her own mini player window: Electron allows autoplay with no user
   gesture, and the YouTube IFrame API reports the REAL player state,
   so she only confirms when state === PLAYING. */
let playerWin=null;
function ensurePlayer(){
  if(playerWin&&!playerWin.isDestroyed()) return playerWin;
  const d=screen.getPrimaryDisplay().workArea;
  playerWin=new BrowserWindow({width:440,height:300,x:d.x+d.width-460,y:d.y+d.height-320,
    title:'الأغنية',backgroundColor:'#17120d',alwaysOnTop:true,skipTaskbar:true,
    webPreferences:{contextIsolation:true,nodeIntegration:false,autoplayPolicy:'no-user-gesture-required'}});
  playerWin.on('closed',()=>{playerWin=null;});
  return playerWin;
}
const PLAYER_URL='https://pipecat.divmo.dpdns.org/player';
async function playYouTubeVerified(videoId,title,query){
  const w=ensurePlayer();
  /* Hosted https page with a real origin: the old data: URL embed had
     no origin -> YouTube Error 153 full-screen (Mohamed, 2026-12-28). */
  try{ await w.loadURL(PLAYER_URL+'?v='+encodeURIComponent(videoId)); }
  catch(e){ return {ok:false,verified:false,playing:false,platform:'youtube',query,videoId,
    track:title||query,error:'player_page_failed',
    detail:'صفحة المشغّل ما فتحتش.'}; }
  w.showInactive();
  for(let i=0;i<24;i++){
    await new Promise(r=>setTimeout(r,500));
    if(!playerWin||playerWin.isDestroyed()) break;
    try{
      const st=await w.webContents.executeJavaScript('({state:window.__state,title:window.__title,error:window.__error})');
      if(st&&st.state===1)
        return {ok:true,verified:true,playing:true,platform:'youtube',query,videoId,
                track:st.title||title||query,app:'مشغّلها على الماك'};
      if(st&&st.error) break;
    }catch(e){}
  }
  return {ok:false,verified:false,playing:false,platform:'youtube',query,videoId,
          track:title||query,error:'youtube_not_playing',
          detail:'فتحت الأغنية بس ما اشتغلتش فعليًا خلال ١٢ ثانية.'};
}
async function playerState(){
  if(!playerWin||playerWin.isDestroyed()) return {playing:false};
  try{const st=await playerWin.webContents.executeJavaScript('({state:window.__state,title:window.__title})');
    return {playing:st&&st.state===1,track:(st&&st.title)||''};}catch(e){return {playing:false};}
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
  if(!m) return {ok:false,verified:false,platform:'youtube',query:q,
                 error:'song_not_found',detail:'ما لقيتش الأغنية دي على يوتيوب.'};
  const tm=html.slice(m.index,m.index+2000).match(/"title":\{"runs":\[\{"text":"([^"]+)"/);
  const played=await playYouTubeVerified(m[1],tm?tm[1]:'',q);
  if(played.ok) return played;
  /* Player window failed: last resort Chrome watch page with autoplay,
     honestly unverified so she never claims it is playing. */
  const url='https://www.youtube.com/watch?v='+m[1]+'&autoplay=1';
  const r = await run('open',['-a','Google Chrome',url]);
  if(!r.ok) await shell.openExternal(url);
  return {ok:true,verified:false,playing:false,platform:'youtube',query:q,
          track:(tm&&tm[1])||q,app:'Google Chrome',exact:true,
          note:'opened in Chrome with autoplay; playback not verified'};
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
  // stop/pause: her own player first, then running apps (never launch)
  let paused = [];
  if(playerWin&&!playerWin.isDestroyed()){
    try{await playerWin.webContents.executeJavaScript('window.__pause&&window.__pause()');paused.push('player');}catch(e){}
  }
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
  if(playerWin&&!playerWin.isDestroyed()){try{await playerWin.webContents.executeJavaScript('window.__vol&&window.__vol(15)');}catch(e){}}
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
  if(playerWin&&!playerWin.isDestroyed()){try{await playerWin.webContents.executeJavaScript('window.__vol&&window.__vol(90)');}catch(e){}}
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
/* «اختبار التحكم»: he SEES control work — cursor draws a small circle,
   then she types into a test field and we read the value back. */
/* M4: Opensky health leg with an explicit state — the visual hands
   are Opensky, so setup/test must say so, not only Hammerspoon. */
async function openskyHealthLeg(){
  let h;
  try{ h=await getOpenskyBridge().health(); }
  catch(e){ h={ok:false,state:'not_running'}; }
  const note={not_installed:'Opensky مش مثبت أو ما اتفتحش أول مرة لسه — ثبّته وافتحه مرة واحدة',
    not_running:'Opensky مش شغال — افتحه من Applications وسيبه شغال',
    token_invalid:'توكن ربط Opensky مش مظبوط — اقفله وافتحه تاني',
    not_configured:'Opensky شغال بس مش مهيأ — حط مفتاحك في إعداداته بنفسك',
    ready:'Opensky جاهز'+(h.reviewing?' (مستني موافقتك في الشريط دلوقتي)':'')}[h.state]
    ||'حالة Opensky مش معروفة';
  return {name:'Opensky — إيد التحكم البصري',ok:h.state==='ready',note,state:h.state};
}
async function controlSelfTest(){
  const input=getHands();
  const legs=[];
  const leg=(name,ok,note)=>legs.push({name,ok:!!ok,note:note||''});
  const osLeg=await openskyHealthLeg(); leg(osLeg.name,osLeg.ok,osLeg.note);
  const pf=await input.preflight();
  leg('Hammerspoon واصل', pf.bridge, pf.bridge?'':'دوس «تجهيز التحكم» الأول');
  leg('إذن Accessibility واصل فعليًا', pf.accessibility,
      pf.accessibility?'':'الإذن مش واصل حتى لو الزرار شكله مفعّل');
  leg('تصوير الشاشة شغال (Screen Recording)', pf.screenRecording,
      pf.screenRecording?('من شاشة '+(pf.screenName||'')+'، '+pf.shotBytes+' حرف')
        :(pf.shotDetail||'هي مش شايفة الشاشة'));
  let moved=false, clicked=false, typed=false, typedValue='';
  if(pf.bridge){
    const b=screen.getPrimaryDisplay().bounds;
    moved=true;
    let moveNote='';
    for(let i=0;i<=12;i++){
      const a=(i/12)*Math.PI*2;
      const res=await input.move(0.5+Math.cos(a)*0.06, 0.5+Math.sin(a)*0.06*(b.width/b.height));
      if(!res.ok){ moved=false;
        moveNote=res.detail||res.error||'المؤشر ما اتحركش'; break; }
      await new Promise(r=>setTimeout(r,60));
    }
    leg('المؤشر بيتحرك قدامك', moved, moveNote);
    if(moved){
      const tw=new BrowserWindow({width:420,height:200,title:'اختبار التحكم',
        webPreferences:{contextIsolation:true,nodeIntegration:false}});
      await tw.loadURL('data:text/html;charset=utf-8,'+encodeURIComponent(
        '<body style="font-family:-apple-system;background:#f4eee5;padding:24px;text-align:center">'
        +'<p>هي هتدوس وتكتب هنا بنفسها…</p><input id="t" style="font-size:20px;padding:10px;width:90%;text-align:center"></body>'));
      tw.show(); tw.focus();
      await new Promise(r=>setTimeout(r,600));
      const bounds=tw.getBounds(), disp=screen.getPrimaryDisplay().bounds;
      const cx=(bounds.x+bounds.width/2-disp.x)/disp.width;
      const cy=(bounds.y+120-disp.y)/disp.height;
      const clickRes=await input.click(cx,cy);
      clicked=!!clickRes.ok;
      leg('الدوسة بتوصل', clicked);
      await input.type('يا هلا يا محمد');
      await new Promise(r=>setTimeout(r,400));
      typedValue=await tw.webContents.executeJavaScript('document.getElementById("t").value').catch(()=>'');
      typed=typedValue.includes('يا هلا');
      leg('الكتابة العربية وصلت واتقرت تاني', typed, typedValue);
      setTimeout(()=>{ try{tw.close();}catch(e){} },3000);
    }
  }
  const ok=legs.every(l=>l.ok);
  const detail=legs.map(l=>(l.ok?'✓ ':'✗ ')+l.name+(l.note?' — '+l.note:'')).join('\n')
    +(ok?'\n\nالسلسلة كلها شغالة: شايفة الشاشة وبتدوس وبتكتب.'
        :'\n\nاللي ناقص مكتوب فوق باسمه. دوس «تجهيز التحكم» وهنصلحه خطوة خطوة.');
  const res=await dialog.showMessageBox(win,{type:ok?'info':'warning',
    title:'اختبار التحكم',message:ok?'التحكم شغال بالكامل':'التحكم ناقصه خطوة',
    detail,buttons:ok?['تمام']:['تجهيز التحكم','تمام'],
    defaultId:0,cancelId:ok?0:1});
  if(!ok&&res.response===0) setupControl();
  return {ok,legs,detail,moved,clicked,typed};
}
function refreshTrayMenu(){
  if(!tray) return;
  const items=[
    {label:'افتح المساعد',click:()=>{win.show();win.focus();win.webContents.send('device:wake')}},
  ];
  if(updateReady) items.push({label:'ثبّت التحديث دلوقتي',click:()=>installUpdateNow()});
  const notify=(body)=>{ try{new Notification({title:'مساعد محمد',body}).show();}catch(e){} };
  items.push({label:'وقفي التحكم',click:async()=>{const r=await getMacControl().execute('stop_control',{});notify((r&&r.detail)||'ما قدرتش أأكد الوقف، بص على الشاشة واقفل Opensky لو لسه بيتحرك.');if(r&&r.ok&&win&&!win.isDestroyed())win.webContents.send('device:controlStopped');}},
    {label:'تجهيز التحكم',click:()=>{notify('بنجهز التحكم…');setupControl();}},
    {label:'اختبار التحكم',click:()=>{notify('بنختبر التحكم قدامك…');controlSelfTest();}},
    {label:'إذن Accessibility',click:()=>{notify('فتحنا صفحة Accessibility: فعّل Hammerspoon هناك.');shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility');}},
    {label:'إذن Screen Recording',click:()=>{notify('فتحنا صفحة Screen Recording: فعّل Hammerspoon هناك.');shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture');}},
    {type:'separator'},{label:'اقفل خالص',click:()=>{quitting=true;app.quit()}});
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
/* ===== Skydive overlay: visible frame while she controls the Mac ===== */
let overlayWin=null;
function ensureOverlay(){
  if(overlayWin&&!overlayWin.isDestroyed()) return overlayWin;
  const {width,height}=screen.getPrimaryDisplay().bounds;
  overlayWin=new BrowserWindow({x:0,y:0,width,height,transparent:true,frame:false,
    alwaysOnTop:true,skipTaskbar:true,focusable:false,resizable:false,
    webPreferences:{contextIsolation:true,nodeIntegration:false}});
  overlayWin.setIgnoreMouseEvents(true);
  overlayWin.setAlwaysOnTop(true,'screen-saver');
  overlayWin.loadURL('data:text/html;charset=utf-8,'+encodeURIComponent(`<!doctype html><body style="margin:0;font-family:-apple-system">
    <div id="frame" style="position:fixed;inset:6px;border:2px solid rgba(230,201,140,.85);border-radius:22px;box-shadow:inset 0 0 60px rgba(201,168,106,.18);display:none"></div>
    <div id="label" style="position:fixed;top:18px;left:50%;transform:translateX(-50%);background:rgba(20,16,8,.78);color:#ffe9bd;border:1px solid rgba(230,201,140,.7);padding:8px 20px;border-radius:999px;font-size:15px;display:none;backdrop-filter:blur(10px)"></div>
    <div id="ring" style="position:fixed;width:54px;height:54px;border:3px solid #9fd8e8;border-radius:999px;box-shadow:0 0 24px rgba(159,216,232,.8);display:none;transform:translate(-50%,-50%);transition:left .35s,top .35s"></div>
    <script>
      window.__show=(label)=>{document.getElementById('frame').style.display='block';
        const l=document.getElementById('label');l.textContent=label;l.style.display='block';};
      window.__hide=()=>{for(const id of['frame','label','ring'])document.getElementById(id).style.display='none';};
      window.__highlight=(x,y,label)=>{window.__show(label||'هي بتتحكم في الشاشة… قول «وقفي» للإيقاف');
        const r=document.getElementById('ring');r.style.display='block';
        r.style.left=(x*100)+'vw';r.style.top=(y*100)+'vh';
        setTimeout(()=>{r.style.display='none';},2600);};
    </`+`/script></body>`));
  return overlayWin;
}
const overlay={
  show(label){ try{const w=ensureOverlay();w.showInactive();
    w.webContents.executeJavaScript(`window.__show(${JSON.stringify(String(label||''))})`).catch(()=>{});}catch(e){} },
  hide(){ try{if(overlayWin&&!overlayWin.isDestroyed())
    overlayWin.webContents.executeJavaScript('window.__hide()').catch(()=>{});}catch(e){} },
  highlight(x,y,label){ try{const w=ensureOverlay();w.showInactive();
    w.webContents.executeJavaScript(`window.__highlight(${Number(x)||0},${Number(y)||0},${JSON.stringify(String(label||''))})`).catch(()=>{});}catch(e){} },
};

/* ===== Visual hands: the real Opensky (Mohamed's fork) =====
   She is the voice/brain/personality; Opensky sees/clicks/types.
   Localhost bridge only, token file in Opensky's userData, his key
   lives inside Opensky itself — never here. The old home-grown
   screen agent is unwired: one brain, one pair of hands. */
/* Hammerspoon hands: stable signed identity, grant once, survives our
   updates. Cua Driver removed — its spawn/identity fight is over. */
let hands=null;
function getHands(){
  if(hands) return hands;
  hands=createHammerspoonBridge({
    homeDir:process.env.HOME,
    userDataDir:app.getPath('userData'),
    screenSize:()=>screen.getPrimaryDisplay().bounds,
  });
  return hands;
}
/* One-click «تجهيز التحكم»: install config, launch Hammerspoon, open
   exact grant panes for Hammerspoon, then prove it with the self test.
   Every result also carries the Opensky leg (M4). */
async function setupControl(){
  const r=await setupControlInner();
  const osLeg=await openskyHealthLeg();
  return {...r,opensky:osLeg,
    detail:((r&&r.detail)||'')+'\n'+(osLeg.ok?'✓ ':'✗ ')+osLeg.name+': '+osLeg.note};
}
async function setupControlInner(){
  const h=getHands();
  if(!h.hammerspoonInstalled()){
    const r=await dialog.showMessageBox(win,{type:'info',title:'تجهيز التحكم',
      message:'محتاجين Hammerspoon مرة واحدة',
      detail:'ده برنامج مجاني رسمي هيبقى إيدها على الجهاز. هتديه إذن Accessibility و Screen Recording مرة واحدة بس، وبعدها التحكم يفضل شغال مهما التطبيق اتحدّث. هنفتح صفحة تنزيله الرسمية، ثبّته في Applications وافتحه، وبعدين دوس «تجهيز التحكم» تاني.',
      buttons:['افتح صفحة التنزيل الرسمية','تمام'],defaultId:0,cancelId:1});
    if(r.response===0) shell.openExternal('https://github.com/Hammerspoon/hammerspoon/releases/latest');
    return {ok:false,error:'hammerspoon_missing',detail:'Hammerspoon مش متثبت. فتحنا صفحة تنزيله الرسمية: ثبّته في Applications وافتحه، وبعدين دوس «تجهيز التحكم» تاني.'};
  }
  const inst=h.installConfig();
  await run('open',['-a','Hammerspoon']);
  await new Promise(r=>setTimeout(r,2500));
  const st=await h.status();
  if(!st.ok){
    await dialog.showMessageBox(win,{type:'info',title:'تجهيز التحكم',
      message:'ركّبنا إعداد التحكم',
      detail:'لو Hammerspoon طلب Reload Config دوس Reload، وبعدين دوس «تجهيز التحكم» تاني. الإعداد محفوظ في ~/.hammerspoon ومش لمسنا إعداداتك القديمة (في نسخة احتياطية).',
      buttons:['تمام']});
    return {ok:false,error:st.error,installed:inst,detail:'ركّبنا إعداد التحكم. لو Hammerspoon طلب Reload Config دوس Reload، وبعدين دوس «تجهيز التحكم» تاني.'};
  }
  const perm=await h.preflight();
  if(!perm.ok){
    if(perm.staleGrant){
      /* Toggle looks on but hs.accessibilityState() is false: stale
         grant. Automate what we can: quit Hammerspoon fully, open the
         exact pane for the off/on toggle, relaunch, re-test. */
      const r=await dialog.showMessageBox(win,{type:'warning',title:'تجهيز التحكم',
        message:'إذن Accessibility شكله مفعّل بس مش واصل',
        detail:'هنقفل Hammerspoon خالص دلوقتي ونفتحلك صفحة Accessibility. هناك: طفّي زرار Hammerspoon وشغّله تاني، وبعدين ارجع دوس «تجهيز التحكم» وهنفتحه ونختبر على طول.',
        buttons:['اقفل Hammerspoon وافتح الصفحة','تمام'],defaultId:0,cancelId:1});
      if(r.response===0){
        await osa('tell application "Hammerspoon" to quit').catch(()=>{});
        await new Promise(r2=>setTimeout(r2,1200));
        shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility');
      }
      return {ok:false,error:'stale_grant',detail:perm.detail,perm};
    }
    const r=await dialog.showMessageBox(win,{type:'warning',title:'تجهيز التحكم',
      message:'ناقص إذن واحد بالاسم',
      detail:perm.detail,
      buttons:['افتح صفحة الإذن الناقص','تمام'],defaultId:0,cancelId:1});
    if(r.response===0&&perm.pane)
      shell.openExternal('x-apple.systempreferences:com.apple.preference.security?'+
        (perm.pane==='screen'?'Privacy_ScreenCapture':'Privacy_Accessibility'));
    return {ok:false,error:'permission_missing',detail:perm.detail,perm};
  }
  return controlSelfTest();
}
let openskyBridge=null;
function getOpenskyBridge(){
  if(openskyBridge) return openskyBridge;
  openskyBridge=createOpenskyBridge({ homeDir:process.env.HOME });
  return openskyBridge;
}

let macControl=null;
function getMacControl(){
  if(macControl) return macControl;
  macControl=createMacControl({
    run, osa, shell, clipboard, openskyBridge:getOpenskyBridge(), overlay,
    confirm: async (message)=>{
      const r=await dialog.showMessageBox(win,{type:'warning',title:'تأكيد منك',
        message:'هي عايزة تعمل حاجة حساسة',detail:message,
        buttons:['موافق، نفذي','لأ، وقفي'],defaultId:1,cancelId:1});
      return r.response===0;
    },
    auditPath:path.join(app.getPath('userData'),'control-audit.log'),
    homeDir:process.env.HOME,
    playMusic, musicControl, input:getHands(),
    screenSize:()=>screen.getPrimaryDisplay().bounds,
  });
  return macControl;
}
function permissionsStatus(){
  let accessibility=false,screenRec='unknown',mic='unknown';
  try{accessibility=systemPreferences.isTrustedAccessibilityClient(false);}catch(e){}
  try{screenRec=systemPreferences.getMediaAccessStatus('screen');}catch(e){}
  try{mic=systemPreferences.getMediaAccessStatus('microphone');}catch(e){}
  return {accessibility,screenRecording:screenRec,microphone:mic};
}
function registerDeviceIpc(){
  ipcMain.handle('update:check',async()=>{ if(!updater) return {ok:false,error:'dev build'}; return updater.check(); });
  ipcMain.handle('update:install',()=>installUpdateNow());
  ipcMain.handle('device:duck',(e,a)=>duck(!!(a&&a.on)));
  ipcMain.handle('device:notify',(e,a)=>{ try{ new Notification({title:String(a&&a.title||'مساعد محمد'),body:String(a&&a.body||'')}).show(); return {ok:true}; }catch(err){ return {ok:false,error:String(err)}; } });
  ipcMain.handle('device:setAutoLaunch',(e,a)=>{ app.setLoginItemSettings({openAtLogin:!!(a&&a.on),openAsHidden:true}); return {ok:true}; });
  /* Direct hands for simple writing: done natively and deterministically. */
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
    const r=await getHands().type(text);
    return {ok:r.ok,error:r.ok?'':(r.detail||r.error),text};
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
  ipcMain.handle('device:macAction', (e,a)=>getMacControl().execute(a&&a.action,a&&a.args));
  ipcMain.handle('device:stopControl', async ()=>{
    const r=await getMacControl().execute('stop_control',{});
    return {...r}; /* detail from stop_control is the honest wording */ });
  ipcMain.handle('device:setupControl', ()=>setupControl());
  ipcMain.handle('device:testControl', ()=>controlSelfTest());
  ipcMain.handle('device:permissions', ()=>permissionsStatus());
  ipcMain.handle('device:openPermission', async (e,a)=>{
    const pane={accessibility:'Privacy_Accessibility',screen:'Privacy_ScreenCapture',
      microphone:'Privacy_Microphone'}[a&&a.which]||'Privacy';
    await shell.openExternal('x-apple.systempreferences:com.apple.preference.security?'+pane);
    return {ok:true};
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
/* H2: quitting stops the hands first. Hold the quit once (max ~3s)
   for a confirmed stop; an unconfirmed one is notified, never
   swallowed, and the quit then proceeds (he can quit Opensky). */
let quitStopDone=false;
app.on('before-quit', (event) => {
  quitting = true; restoreDuckSync();
  try{globalShortcut.unregisterAll();}catch(e){}
  if(quitStopDone||!macControl||!macControl.isControlling()) return;
  event.preventDefault();
  const done=()=>{ quitStopDone=true; app.quit(); };
  const timer=setTimeout(done,3000);
  getMacControl().execute('stop_control',{}).then(r=>{
    clearTimeout(timer);
    if(!r||!r.ok){ try{ new Notification({title:'مساعد محمد',
      body:(r&&r.detail)||'ما قدرتش أأكد الوقف، بص على الشاشة واقفل Opensky لو لسه بيتحرك.'}).show(); }catch(e){} }
    done();
  }).catch(()=>{ clearTimeout(timer); done(); });
});
app.on('window-all-closed', () => { /* stay in tray/background */ });
