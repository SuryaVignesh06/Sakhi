const { app, BrowserWindow, nativeTheme, desktopCapturer, screen, ipcMain } = require('electron');
const { applyWindowMaterial, windowMaterialOptions } = require('../electron/glassMaterial.cjs');
const { attachWindowShape, roundedWindowRects } = require('../electron/windowShape.cjs');
const fs = require('node:fs');
const path = require('node:path');
app.setPath('userData', path.join(__dirname, '..', '.test-temp', 'native-glass-profile'));
app.whenReady().then(async () => {
 let back, front;
 try {
  const widgetMode=process.argv.includes('--widget');
  const alphaMode=process.argv.includes('--app');
  const appMode=process.argv.includes('--app') || widgetMode;
  const width=appMode?1100:840, height=appMode?760:540;
  const d=screen.getPrimaryDisplay(), area=d.workArea;
  back=new BrowserWindow({x:area.x+40,y:area.y+50,width,height,frame:false,show:false,backgroundColor:'#19365b'});
  await back.loadURL('data:text/html,'+encodeURIComponent('<style>body{margin:0;height:100vh;background:repeating-linear-gradient(90deg,#204d82 0 90px,#b2cce4 90px 180px)}</style>'));
  back.show();
  back.show(); back.setAlwaysOnTop(true); back.moveTop();
  const testDir=path.join(__dirname,'..','.test-temp');
  fs.mkdirSync(testDir,{recursive:true});
  const preload=path.join(testDir,'glass-preview-preload.cjs');
  fs.writeFileSync(preload, "const { contextBridge,ipcRenderer }=require('electron'); localStorage.setItem('eva.theme.v1','glass'); const subscribe=fn=>{const h=(_e,b)=>fn(b);ipcRenderer.on('test:backdrop',h);return()=>ipcRenderer.removeListener('test:backdrop',h)};contextBridge.exposeInMainWorld('sakhi',{setWindowTheme:theme=>ipcRenderer.invoke('window:theme',theme),refreshWindowBackdrop:()=>ipcRenderer.send('test:capture'),refreshWidgetBackdrop:()=>ipcRenderer.send('test:capture'),onWindowBackdrop:subscribe,onWidgetBackdrop:subscribe});");
  front=new BrowserWindow({x:area.x+(appMode?80:160),y:area.y+(appMode?90:140),width:appMode?1020:560,height:appMode?680:340,maximizable:true,titleBarStyle:'hidden',titleBarOverlay:false,show:false,...(widgetMode?{frame:false,transparent:true,backgroundColor:'#00000000'}:windowMaterialOptions({rounded:alphaMode})),webPreferences:{preload,contextIsolation:true}});
  ipcMain.handle('window:theme',(_event,theme)=>widgetMode?{}:applyWindowMaterial(front,theme,nativeTheme,{rounded:alphaMode}));
  if (!widgetMode) attachWindowShape(front);
  let capturing=false, freezeCapture=false;
  ipcMain.on('test:capture',async()=>{
    if(freezeCapture || capturing || !front || front.isDestroyed()) return;
    capturing=true;
    try {
      front.setContentProtection(true);
      await new Promise(r=>setTimeout(r,100));
      const sources=await desktopCapturer.getSources({types:['screen'],thumbnailSize:{width:Math.round(d.size.width/2),height:Math.round(d.size.height/2)}});
      const src=sources.find(s=>String(s.display_id)===String(d.id));
      if(src && !front.isDestroyed()) front.webContents.send('test:backdrop',{url:'data:image/jpeg;base64,'+src.thumbnail.toJPEG(80).toString('base64'),...d.bounds});
    }finally{ if(front && !front.isDestroyed()) front.setContentProtection(false); capturing=false; }
  });
  if(!widgetMode && !alphaMode) applyWindowMaterial(front,'dark',nativeTheme);
  const result=(widgetMode || alphaMode)?{nativeGlass:true}:applyWindowMaterial(front,'glass',nativeTheme);
  if(!result.nativeGlass) throw new Error('Native acrylic is unavailable on this host');
  if(appMode) await front.loadFile(path.join(__dirname,'..','dist','index.html'),widgetMode?{query:{widget:'1'}}:undefined);
  else await front.loadURL('data:text/html,'+encodeURIComponent('<style>html,body{margin:0;background:transparent;height:100%;font:22px Segoe UI;color:white}body{background:#05102018;display:grid;place-items:center}section{padding:24px;border:1px solid #ffffff50;border-radius:24px;background:#ffffff08;backdrop-filter:blur(28px)}</style><section>Sakhi native glass check</section>'));
  front.show(); front.setAlwaysOnTop(true); front.moveTop(); front.focus();
  await new Promise(r=>setTimeout(r,1800));
  if(widgetMode) {
    for(let i=0;i<80;i++) {
      if(await front.webContents.executeJavaScript(`Boolean(document.querySelector('[aria-label="Open the Sakhi menu (double-click opens the app)"]'))`)) break;
      await new Promise(r=>setTimeout(r,150));
    }
    await front.webContents.executeJavaScript(`const button=document.querySelector('[aria-label="Open the Sakhi menu (double-click opens the app)"]'); button.focus(); button.click();`);
    await new Promise(r=>setTimeout(r,2200));
  }
  freezeCapture=true;
  for(let i=0;capturing && i<100;i++) await new Promise(r=>setTimeout(r,50));
  front.setContentProtection(false);
  if (!widgetMode) front.setShape(roundedWindowRects(...front.getSize()));
  front.moveTop();
  await new Promise(r=>setTimeout(r,250));
  const sources=await desktopCapturer.getSources({types:['screen'],thumbnailSize:{width:d.size.width,height:d.size.height}});
  const shot=sources.find(s=>String(s.display_id)===String(d.id))?.thumbnail;
  if(!shot || shot.isEmpty()) throw new Error('Could not capture the native compositor');
  const ratio=shot.getSize().width/d.bounds.width;
  const crop=shot.crop({x:Math.round((area.x+40-d.bounds.x)*ratio),y:Math.round((area.y+50-d.bounds.y)*ratio),width:Math.round(width*ratio),height:Math.round(height*ratio)});
  fs.mkdirSync(path.join(__dirname,'..','.test-temp'),{recursive:true});
  fs.writeFileSync(path.join(testDir,widgetMode?'native-glass-widget.png':appMode?'native-glass-app.png':'native-glass.png'),crop.toPNG());
  if (alphaMode) {
    const [oldX, oldY] = front.getPosition();
    front.setPosition(oldX + 50, oldY + 30);
    await new Promise(r=>setTimeout(r,100));
    const aligned = await front.webContents.executeJavaScript(`(() => { const image=document.querySelector('.app-glass-backdrop img'); if(!image) return false; const matrix=new DOMMatrix(getComputedStyle(image).transform); return Math.abs(matrix.m41 + window.screenX - ${d.bounds.x}) < 2 && Math.abs(matrix.m42 + window.screenY - ${d.bounds.y}) < 2; })()`);
    if (!aligned) throw new Error('Cached glass did not follow native window movement');
    console.log('PASS: Native movement aligns cached background without a fresh capture.');
    front.maximize(); await new Promise(r=>setTimeout(r,200));
    if (!front.isMaximized()) throw new Error('Rounded window could not maximize');
    front.unmaximize(); await new Promise(r=>setTimeout(r,200));
    if (front.isMaximized()) throw new Error('Rounded window could not restore');
  }
  if(!widgetMode && !alphaMode) applyWindowMaterial(front,'dark',nativeTheme);
  console.log('Native material API cycle completed. Inspect .test-temp/native-glass.png to verify compositor blur; API acceptance alone is insufficient.');
 } catch(error) { console.error(error); process.exitCode=1; }
 finally { front?.destroy(); back?.destroy(); app.quit(); }
});

