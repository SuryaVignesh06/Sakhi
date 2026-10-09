import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { chromium, _electron } from 'playwright';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs/promises';
import { screenActivityStream, whileOnScreen } from '../server/src/remote/screenActivity.ts';
import { screenFormDriver } from '../server/src/tools/screenTask.ts';
const title = `Sakhi quiz targeting QA ${Date.now()}`;
const server = createServer((req,res)=>res.end(`<!doctype html><title>${title}</title>
<style>body{background:#efecff;font:20px Arial;margin:0;padding:120px 15%}section{background:white;border:1px solid #ddd;border-radius:10px;padding:32px;margin:18px 0}.choice{display:flex;align-items:center;height:56px;cursor:pointer}.dot{border:3px solid #666;border-radius:50%;width:24px;height:24px;margin-right:20px}[aria-checked=true] .dot{background:#7650cc}input{border:0;border-bottom:1px solid #ccc;font:20px Arial;width:80%;padding:15px 0}</style>
<section><h3 id=q>If 5 machines manufacture 5 products in 5 minutes, how long will 100 machines take to manufacture 100 products?</h3><div role=radiogroup aria-labelledby=q>
${[5,20,100,500].map(n=>`<div role=radio aria-checked=false tabindex=0 class=choice onclick="document.querySelectorAll('[role=radio]').forEach(x=>x.setAttribute('aria-checked',String(x===this)))"><span class=dot aria-hidden=true></span><span>${n} minutes</span></div>`).join('')}</div></section>
<section><h3 id=seq>Find the next number: 2, 6, 12, 20, 30, ?</h3><input aria-labelledby=seq placeholder="Your answer"></section>
<section style="margin-top:900px"><label>Lower answer <input id=lower></label></section>`));
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const browser=await chromium.launch({headless:false,args:['--window-size=1200,1000','--window-position=30,30']});
const activity=createServer((req,res)=>req.url==='/api/screen/activity'?screenActivityStream(req,res):res.end('{"ok":true}'));
await new Promise(resolve=>activity.listen(4207,'127.0.0.1',resolve));
const profile=await fs.mkdtemp(path.join(os.tmpdir(),'sakhi-native-quiz-'));
const env={...process.env,PORT:'4207',FF_DEV:'0'};delete env.ELECTRON_RUN_AS_NODE;
const app=await _electron.launch({executablePath:path.resolve('node_modules/electron/dist/electron.exe'),args:[path.resolve('.'),`--user-data-dir=${profile}`],env});
await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().forEach(w=>w.hide()));
try {
 const page=await browser.newPage({viewport:null});await page.goto(`http://127.0.0.1:${server.address().port}`);
 let window;
 for(let attempt=0;attempt<5&&!window;attempt++) {
  const {stdout}=await promisify(execFile)('powershell.exe',['-NoProfile','-File','scripts/qa-browser-window.ps1',title],{windowsHide:true});window=stdout.trim();
 }
 assert.ok(window,'Owned fixture window has finished appearing');
 await page.bringToFront();
 const signal=AbortSignal.timeout(180000);
 const driver=await screenFormDriver(signal,[],{window},true);
 let snapshot=await driver.snapshot(signal);
 console.log('Controls',snapshot.controls.map(c=>({label:c.label,type:c.type,bounds:c.bounds})));
 const radio=snapshot.controls.find(c=>c.label==='5 minutes'&&c.type==='radiobutton');assert.ok(radio);
 const result=await whileOnScreen('acting','working',async()=>{
  const glow=app.windows().find(w=>w.url().includes('glow=1'));assert.ok(glow);
  await glow.locator('.sg-root[data-mode="acting"]').waitFor();
  return driver.act({action:'check',id:radio.id,checked:true},snapshot,signal,false);
 });
 assert.equal(result.ok,true,JSON.stringify(result));assert.equal(await page.getByRole('radio',{name:'5 minutes',exact:true}).getAttribute('aria-checked'),'true');
 snapshot=await driver.snapshot(signal);
 const field=snapshot.controls.find(c=>c.type==='edit');assert.ok(field);
 const typed=await driver.act({action:'fill',id:field.id,value:'42'},snapshot,signal,false);
 assert.equal(typed.ok,true,JSON.stringify(typed));assert.equal(await page.locator('input').first().inputValue(),'42');
 for(let attempt=0;attempt<6;attempt++) {
  snapshot=await driver.snapshot(signal);
  const lower=snapshot.controls.find(c=>c.type==='edit'&&c.label==='Lower answer');
  if(lower){const filled=await driver.act({action:'fill',id:lower.id,value:'60'},snapshot,signal,false);assert.equal(filled.ok,true,JSON.stringify(filled));break;}
  const scroller=snapshot.scrollTargets.find(c=>c.canScrollDown);assert.ok(scroller,'Application discovers scrolling without model instructions');
  const moved=await driver.act({action:'scroll',id:scroller.id,direction:'down',amount:0.75},snapshot,signal,false);assert.equal(moved.ok,true,JSON.stringify(moved));
 }
 assert.equal(await page.locator('#lower').inputValue(),'60');
 await page.evaluate(()=>scrollTo(0,0));
 await page.evaluate(()=>{const cover=document.createElement('div');cover.id='cover';Object.assign(cover.style,{position:'fixed',inset:0,zIndex:9999,background:'white'});document.body.append(cover);});
 snapshot=await driver.snapshot(signal);
 const denied=await driver.act({action:'check',id:radio.id,checked:false},snapshot,signal,false);
 assert.equal(denied.ok,false);assert.match(denied.error,/covered|offscreen/);
 console.log('PASS: native ARIA radio row with glow, underline input, scrolling to lower field; real cover refused');
} finally {await app.close();await browser.close();await new Promise(resolve=>server.close(resolve));activity.closeAllConnections();await new Promise(resolve=>activity.close(resolve));
 if(path.dirname(profile)===os.tmpdir()&&path.basename(profile).startsWith('sakhi-native-quiz-'))await fs.rm(profile,{recursive:true,force:true}).catch(()=>{});
}
