import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs/promises';
import { setTimeout as pause } from 'node:timers/promises';
import { _electron } from 'playwright';

const root=path.resolve('.');
const profile=await fs.mkdtemp(path.join(os.tmpdir(),'sakhi-glow-qa-'));
const clients=new Set();
let state={mode:'reading',label:'reading',at:Date.now()};
const server=http.createServer((req,res)=>{
  if(req.url==='/api/screen/activity'){
    res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache'});
    clients.add(res);res.write(`data: ${JSON.stringify(state)}\n\n`);req.on('close',()=>clients.delete(res));
  }else{res.writeHead(200,{'Content-Type':'application/json'});res.end('{"ok":true}');}
});
await new Promise(resolve=>server.listen(4207,'127.0.0.1',resolve));
const emit=(mode,label)=>{state={mode,label:label||(mode==='acting'?'scrolling':'reading'),at:Date.now()};for(const res of clients)res.write(`data: ${JSON.stringify(state)}\n\n`);};
let app;
const sampleLight=page=>page.evaluate(()=>{
  const canvas=document.querySelector('.sg-gradient');
  const {width,height}=canvas;
  const data=canvas.getContext('2d').getImageData(0,0,width,height).data;
  const pixel=(x,y)=>{
    const px=Math.min(width-1,Math.max(0,Math.floor(x/innerWidth*width)));
    const py=Math.min(height-1,Math.max(0,Math.floor(y/innerHeight*height)));
    const index=(py*width+px)*4;
    return Array.from(data.slice(index,index+4));
  };
  const at={top:(s,d)=>pixel(s,d),right:(s,d)=>pixel(innerWidth-d,s),
    bottom:(s,d)=>pixel(s,innerHeight-d),left:(s,d)=>pixel(d,s)};
  const edges={};
  for(const [edge,sample] of Object.entries(at)){
    const length=edge==='top'||edge==='bottom'?innerWidth:innerHeight;
    const positions=Array.from({length:80},(_,i)=>80+(length-160)*i/79);
    const depths=positions.map(s=>sample(s,40)[3]);
    const crest=positions[depths.indexOf(Math.max(...depths))];
    edges[edge]={range:Math.max(...depths)-Math.min(...depths),
      profile:[2,12,24,40,65,120].map(d=>sample(crest,d)[3]),
      colors:positions.filter((_,i)=>i%5===0).map(s=>sample(s,15))};
  }
  return {edges,center:pixel(innerWidth/2,innerHeight/2),width,height};
});
try{
  const env={...process.env,PORT:'4207',FF_DEV:'0'};delete env.ELECTRON_RUN_AS_NODE;
  app=await _electron.launch({executablePath:path.join(root,'node_modules/electron/dist/electron.exe'),args:[root,`--user-data-dir=${profile}`,'--disable-webgl'],env,timeout:30000});
  const deadline=Date.now()+20000;let glow;
  while(!glow&&Date.now()<deadline){glow=app.windows().find(w=>w.url().includes('glow=1'));if(!glow)await pause(100);}
  assert.ok(glow,'Electron glow window created');
  const errors=[];glow.on('pageerror',e=>errors.push(e.message));
  await app.evaluate(({BrowserWindow})=>{for(const w of BrowserWindow.getAllWindows())if(!w.webContents.getURL().includes('glow=1'))w.hide();});
  await glow.locator('.sg-root[data-mode="reading"]').waitFor();
  await glow.waitForFunction(()=>getComputedStyle(document.querySelector('.sg-gradient')).opacity==='1');
  let visible=false;
  for(let i=0;i<30&&!visible;i++){visible=await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().includes('glow=1')).isVisible());if(!visible)await pause(100);}
  assert.equal(visible,true,'A mounted glow renderer must actually show its desktop window');
  await pause(600);
  const light=await sampleLight(glow);
  assert.equal(light.center[3],0,'Desktop center stays fully transparent');
  for(const [edge,{range,profile,colors}] of Object.entries(light.edges)){
    assert.ok(range>25,`${edge} has varying gradient depth along the edge: ${range}`);
    assert.ok(profile[0]>profile[1]&&profile[1]>profile[2]&&profile[2]>profile[3]&&profile[3]>profile[4],`${edge} light fades smoothly inward: ${profile}`);
    assert.ok(profile[3]>25,`${edge} has broad light at 40px, not a thin stroke`);
    assert.equal(profile[5],0,`${edge} light fades completely by 120px`);
    assert.ok(new Set(colors.map(c=>c.slice(0,3).join(','))).size>5,`${edge} contains a colour gradient`);
  }
  assert.ok(light.width<=1080,'Gradient buffer is capped for smooth desktop rendering');
  await pause(250);
  assert.notDeepEqual((await sampleLight(glow)).edges,light.edges,'Gradient colour and depth animate continuously');
  assert.equal(await glow.locator('.sg-root svg').count(),0,'No outline stroke remains');
  assert.equal(await glow.locator('.sg-root').evaluate(el=>getComputedStyle(el).pointerEvents),'none','Wave does not capture clicks');
  await glow.screenshot({path:'apk/qa-screen-glow.png',omitBackground:true});
  // Composite the same rendered effect on a light background so the visual
  // review shows the real fade, rather than unassociated transparent RGB.
  await glow.evaluate(()=>document.documentElement.style.setProperty('background','#f7f7fa','important'));
  await glow.screenshot({path:'apk/qa-screen-glow-preview.png'});
  await glow.evaluate(()=>document.documentElement.style.removeProperty('background'));
  emit('acting');await glow.locator('.sg-root[data-mode="acting"]').waitFor();
  await pause(200);
  const actingLight=await sampleLight(glow);
  await pause(150);
  assert.notDeepEqual((await sampleLight(glow)).edges,actingLight.edges,'Gradient waves continue during screen actions');
  // The renderer re-subscribes after did-finish-load. Its state replay must
  // restore the gradient even when no new activity event is sent.
  await glow.reload();await glow.locator('.sg-root[data-mode="acting"]').waitFor();
  await glow.waitForFunction(()=>getComputedStyle(document.querySelector('.sg-gradient')).opacity==='1');
  await pause(500);
  assert.ok((await sampleLight(glow)).edges.top.profile[0]>50,'Gradient returns after reload');
  emit('idle');await glow.locator('.sg-root[data-mode="idle"]').waitFor();
  await pause(1300);
  assert.equal(await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().includes('glow=1')).isVisible()),false);
  await app.evaluate(({BrowserWindow})=>{const main=BrowserWindow.getAllWindows().find(w=>!w.webContents.getURL().includes('glow=1'));main.show();});
  emit('reading','form-reading');await glow.locator('.sg-root[data-mode="reading"]').waitFor();
  await pause(200);
  assert.equal(await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().find(w=>!/[?&](?:glow|widget)=1/.test(w.webContents.getURL())).isMinimized()),true,'The chat steps aside while the form is being used');
  assert.deepEqual(errors,[]);
  console.log('PASS: Broad colour-gradient waves fade smoothly inward on all four edges, animate without strokes or WebGL, keep the center transparent, survive reload, stay click-through, hide on idle, and reveal form targets');
}finally{
  await app?.close();for(const client of clients)client.end();await new Promise(resolve=>server.close(resolve));
  const resolved=path.resolve(profile),base=path.resolve(os.tmpdir())+path.sep;
  if(resolved.startsWith(base)&&path.basename(resolved).startsWith('sakhi-glow-qa-'))await fs.rm(resolved,{recursive:true,force:true}).catch(()=>{});
}
