import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { chromium } from 'playwright';
import { screenFormDriver, runScreenTask } from '../server/src/tools/screenTask.ts';
const exec = promisify(execFile);
const title = 'Sakhi native browser QA '+Date.now();
const server = createServer((req,res)=>res.end(`<!doctype html><title>${title}</title><style>body{padding:20px;font:16px sans-serif}label{display:block;margin:16px 0}input,textarea,select{font:inherit}fieldset{margin:20px 0}#lower{margin-top:900px}</style>
<form onsubmit="event.preventDefault();window.submitted=true">
<label>Full name <input id="name" oninput="window.receivedName=this.value"></label>
<label>Notes <textarea id="notes"></textarea></label>
<label>Country <select id="country" onchange="window.receivedCountry=this.value"><option>Choose</option><option>India</option><option>United Kingdom</option></select></label>
<label><input id="music" type="checkbox">Music</label>
<fieldset><legend>What is 2 + 2?</legend><label><input type="radio" name="math" value="3">3</label><label><input id="four" type="radio" name="math" value="4">4</label></fieldset>
<label id="lower">Lower answer <input id="last"></label><button>Submit</button></form>`));
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const browser = await chromium.launch({headless:false,args:['--window-size=950,900','--window-position=20,20']});
let page;
try {
 page=await browser.newPage({viewport:null});
 await page.goto('http://127.0.0.1:'+server.address().port);
 const {stdout}=await exec('powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File','scripts/qa-browser-window.ps1',title],{windowsHide:true});
 const window=stdout.trim();assert.ok(window,'Owned test browser window found');
 const signal=AbortSignal.timeout(240000);
 const driver=await screenFormDriver(signal,[],{window},true);
 const act=driver.act.bind(driver);driver.act=async (...args)=>{const result=await act(...args);if(args[0].action==='scroll')console.log('Scroll verification',result,'page offset',await page.evaluate(()=>scrollY));return result;};
 let first=await driver.snapshot(signal);
 assert.ok(first.image?.data,'Native reader captured the same form window');
 assert.equal(first.image.mimeType,'image/jpeg');
 assert.ok(first.controls.every(c=>!['Address and search bar','Search tabs'].includes(c.label)),'Browser chrome is excluded');
 console.log('Native page inputs:',first.controls.map(c=>[c.type,c.label,c.context,c.value]));
 const provider={id:'lmstudio',label:'Native QA',isLocal:true,async *stream(opts){
  const {screen,phase}=JSON.parse(opts.messages.at(-1).content);
  if(phase==='review') { yield {text:JSON.stringify({status:'ready',actions:[]})};return {}; }
  const values={'Full name':'Surya 漢字','Notes':'First line\nSecond line','Country':'India','Lower answer':'42'};
  const actions=[];
  for(const c of screen.controls) {
   if(c.type==='edit' && values[c.label]!==undefined && c.value!==values[c.label]) actions.push({action:'fill',id:c.id,value:values[c.label]});
   if(c.type==='combobox' && c.label==='Country' && c.value!=='India') actions.push({action:'select',id:c.id,value:'India'});
   if(['checkbox','radiobutton'].includes(c.type) && ['Music','4'].includes(c.label) && !c.checked) actions.push({action:'check',id:c.id,checked:true});
  }
  yield {text:JSON.stringify({status:actions.length?'continue':'done',actions})};return {};
 }};
 const result=await runScreenTask('Fill the form: Full name is Surya 漢字, Notes are First line\\nSecond line, Country is India, select Music, Lower answer is 42. Answer the quiz; do not submit.',{signal,progress(_p,msg){console.log(msg)},reasoner:{provider,model:'qa'}},driver);
 assert.equal(result.complete,true,JSON.stringify(result));
 assert.equal(await page.locator('#name').inputValue(),'Surya 漢字');
 assert.equal(await page.evaluate(()=>window.receivedName),'Surya 漢字','Input events reached the application');
 assert.equal(await page.locator('#notes').inputValue(),'First line\nSecond line');
 assert.equal(await page.locator('#country').inputValue(),'India');
 assert.equal(await page.evaluate(()=>window.receivedCountry),'India','Dropdown change event reached the application');
 assert.equal(await page.locator('#music').isChecked(),true);
 assert.equal(await page.locator('#four').isChecked(),true);
 assert.equal(await page.locator('#last').inputValue(),'42');
 assert.equal(await page.evaluate(()=>window.submitted),undefined);
 await page.screenshot({path:'apk/qa-native-browser-form.png',fullPage:true});
 await page.evaluate(()=>{scrollTo(0,0);const cover=document.createElement('div');cover.id='cover';Object.assign(cover.style,{position:'fixed',inset:'0',background:'white',zIndex:'9999'});cover.textContent='Test modal';document.body.append(cover);});
 const covered=await driver.snapshot(signal),name=covered.controls.find(c=>c.label==='Full name');
 const denied=await driver.act({action:'fill',id:name.id,value:'Wrong'},covered,signal,false);
 assert.equal(denied.ok,false);assert.match(denied.error,/covered|offscreen|field_not_focused/);assert.equal(await page.locator('#name').inputValue(),'Surya 漢字');
 await page.locator('#cover').evaluate(el=>el.remove());
 const old=await driver.snapshot(signal),oldName=old.controls.find(c=>c.label==='Full name');
 await page.goto(page.url()+'?changed=1');
 const changed=await driver.act({action:'fill',id:oldName.id,value:'Wrong'},old,signal,false);
 assert.equal(changed.ok,false);assert.match(changed.error,/active page changed/);assert.equal(await page.locator('#name').inputValue(),'');
 console.log('PASS: browser form filled through Windows UIA and physical mouse/keyboard without an extension; screenshot review, Unicode, multiline, dropdown, checkbox, radio and scrolling verified');
 console.log('PASS: native input rejects covered controls and page changes before sending text');
} catch(error) {
 console.log('QA browser still connected:',browser.isConnected(),'page closed:',page?.isClosed());
 const active=await exec('powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File','scripts/qa-browser-window.ps1',title],{windowsHide:true});
 console.log('Current QA main window:',active.stdout.trim());throw error;
} finally { await browser.close();await new Promise(resolve=>server.close(resolve)); }
