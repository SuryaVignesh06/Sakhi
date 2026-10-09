import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createServer } from 'vite';
import { chromium } from 'playwright';
import { runScreenTask, screenFormDriver } from '../server/src/tools/screenTask.ts';
import { browserBridge } from '../server/src/browser/bridge.ts';

const server = await createServer({ server: { host: '127.0.0.1', port: 4203 }, logLevel: 'error' });
await server.listen();
const browser = await chromium.launch({ headless: true });
const source = fs.readFileSync('extensions/sakhi-youtube/page.js', 'utf8');
try {
  const page = await browser.newPage({ viewport: { width: 1100, height: 1000 } });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.goto('http://127.0.0.1:4203/scripts/forms-qa.html');
  await page.getByLabel('Full name').waitFor();
  await page.evaluate(source);
  const snapshot = () => page.evaluate(() => window.__sakhiPage.run('form_snapshot', {}));
  const driver = { snapshot, act: (action, before, signal, allowSubmit) => page.evaluate(({action, allowSubmit}) => window.__sakhiPage.run(action.action==='scroll'?'form_scroll':'form_act', {...action,allowSubmit}), {action,allowSubmit}) };
  const fill = (c,value) => ({ action:'fill',id:c.id,value });
  const check = (c,checked) => ({ action:'check',id:c.id,checked });
  let stage = 0;
  const provider = { id:'lmstudio', label:'Text-only QA', isLocal:true, supportsTools:false,
    async *stream(options) {
      assert.equal(options.tools, undefined);
      const {screen,phase} = JSON.parse(options.messages.at(-1).content);
      if(phase==='review'){yield {text:JSON.stringify({status:'ready',actions:[]})};return {};}
      const byLabel = label => screen.controls.find(c=>c.label===label);
      const qId = q => screen.questions?.find(item => item.text === q)?.id;
      const radio = (question,answer) => screen.controls.find(c=>c.type==='radio' && (c.context===question || (c.questionId && c.questionId === qId(question))) && c.label===answer);
      const sequence = [
        () => fill(byLabel('Full name'),'Surya'),
        () => fill(byLabel('Email'),'surya@example.test'),
        () => fill(byLabel('Notes'),'Line one\nLine TWO!'),
        () => ({action:'select',id:byLabel('Country').id,value:'India'}),
        () => ({action:'select',id:byLabel('Languages').id,value:['English','Hindi']}),
        () => check(byLabel('Music'),true),
        () => check(byLabel('Sports'),false),
        () => check(radio('What is 2 + 2?','4'),true),
        () => check(radio('What is 3 + 3?','6'),true),
        () => fill(byLabel('Team'),'Product'),
        () => ({action:'click',id:byLabel('City').id}),
        () => ({action:'click',id:byLabel('Hyderabad').id}),
      ];
      const next = sequence[stage++];
      let plan;
      if (next) plan = { status: 'continue', actions: [next()] };
      else plan = { status: 'done', actions: [], checks: [fill(byLabel('Full name'),'Surya'),check(byLabel('Music'),true),check(radio('What is 3 + 3?','6'),true)] };
      yield {text:JSON.stringify(plan)};return {};
    },
  };
  const ctx={signal:new AbortController().signal,progress(){},reasoner:{provider,model:'text-only'}};
  const result=await runScreenTask('Fill this form with Full name Surya, Email surya@example.test, Notes Line one\\nLine TWO!, Country India, Languages English and Hindi, Team Product, check Music, uncheck Sports and answer both math questions. Leave submission to me.',ctx,driver);
  assert.ok(result.complete || result.status === 'READY_FOR_SUBMISSION');
  assert.equal(await page.evaluate(()=>window.qaName),'Surya','React received its input event');
  assert.equal(await page.getByLabel('Email',{exact:true}).inputValue(),'surya@example.test');
  assert.equal(await page.getByLabel('Notes').inputValue(),'Line one\nLine TWO!');
  assert.equal(await page.getByLabel('Country').inputValue(),'IN');
  assert.deepEqual(await page.getByLabel('Languages').evaluate(el=>[...el.selectedOptions].map(o=>o.value)),['en','hi']);
  assert.equal(await page.getByLabel('Music',{exact:true}).isChecked(),true);
  assert.equal(await page.getByLabel('Sports',{exact:true}).isChecked(),false);
  assert.equal(await page.locator('input[name="math"][value="four"]').isChecked(),true);
  assert.equal(await page.locator('input[name="math2"][value="six"]').isChecked(),true);
  assert.equal(await page.locator('#combo').innerText(),'Hyderabad');
  assert.equal(await page.locator('#shadow input').inputValue(),'Product');
  assert.equal(await page.evaluate(()=>window.qaSubmitted||0),0);
  console.log('PASS: text-only controller fills React inputs, multiline text, dropdowns, multi-select, hidden native checkboxes, duplicate quiz options, custom dropdown and shadow DOM; no submission');
  await page.screenshot({path:'apk/qa-filled-form.png',fullPage:true});

  const s=await snapshot();
  const email=s.controls.find(c=>c.label==='Email');
  await page.evaluate(()=>{document.querySelector('input[name="email"]').addEventListener('input',e=>{e.target.value='rejected';});});
  const rejected=await driver.act(fill(email,'invalid'),s,ctx.signal,false);
  assert.equal(rejected.ok,false);
  assert.equal(rejected.error,'value_did_not_stick');
  const submit=s.controls.find(c=>c.type==='submit');
  assert.equal((await driver.act({action:'click',id:submit.id},s,ctx.signal,false)).error,'submission_not_requested');
  await page.getByLabel('Full name').evaluate(el=>el.replaceWith(el.cloneNode()));
  const stale=s.controls.find(c=>c.label==='Full name');
  assert.equal((await driver.act(fill(stale,'Wrong'),s,ctx.signal,false)).error,'stale_control');
  console.log('PASS: rejected inputs, stale controls and implicit submission are detected');
  // Exercise the extension's actual multi-frame host adapter and the server
  // transport. Only Chrome's scripting API is emulated by Playwright here.
  const background=fs.readFileSync('extensions/sakhi-youtube/background.js','utf8');
  const runInPageSource=background.slice(background.indexOf('async function runInPage('),background.indexOf('async function pageOp('));
  const chrome={scripting:{async executeScript(spec){
    const frames=page.frames();
    const indices=spec.target.allFrames?frames.map((_,i)=>i):spec.target.frameIds||[0];
    const results=[];
    for(const i of indices){
      if(spec.files) await frames[i].evaluate(source);
      const result=spec.func?await frames[i].evaluate(`(${spec.func.toString()})(...${JSON.stringify(spec.args||[])})`):undefined;
      results.push({frameId:i,result});
    }
    return results;
  }}};
  const runInPage=vm.runInNewContext(runInPageSource+';runInPage',{chrome, checkCancelled: () => {}});
  const originalConnected=browserBridge.connected;
  const originalCall=browserBridge.call;
  browserBridge.connected=()=>true;
  browserBridge.call=async (_op,payload)=>runInPage(1,payload.op,payload.args);
  try {
    const transported=await screenFormDriver(ctx.signal,[],undefined,false,'browser');
    const current=await transported.snapshot(ctx.signal);
    const department=current.controls.find(c=>c.label==='Department');
    assert.ok(department && department.id.startsWith('frame-1:'));
    assert.equal(current.controls.filter(c=>c.label==='Department').length,1,'Frame controls must not be duplicated');
    const applied=await transported.act(fill(department,'Engineering'),current,ctx.signal,false);
    assert.equal(applied.verified,true);
    assert.equal(applied.after.id,department.id,'Verified state keeps its transport frame ID');
    assert.equal(await page.frames()[1].getByLabel('Department').inputValue(),'Engineering');
    await page.evaluate(() => { const el = document.querySelector('input[name="email"]'); if (el) el.value = 'surya@example.com'; });
    const transportProvider={...provider,async *stream(opts){
      const {screen,phase}=JSON.parse(opts.messages.at(-1).content);
      if(phase==='review'){yield {text:JSON.stringify({status:'ready',actions:[]})};return {};}
      const name=screen.controls.find(c=>c.label==='Full name');
      const desired=fill(name,'Surya Transport');
      yield {text:JSON.stringify(name.value==='Surya Transport'?{status:'done',actions:[],checks:[desired]}:{status:'continue',actions:[desired]})};return {};
    }};
    const finalRes = await runScreenTask('Fill the Full name field with Surya Transport. Only this field.',{...ctx,reasoner:{provider:transportProvider,model:'text-only'}},transported);
    assert.ok(finalRes.complete || finalRes.status === 'READY_FOR_SUBMISSION','Completion works through the actual server/extension frame adapter');
    await page.evaluate(()=>{const spacer=document.createElement('div');spacer.style.height='1500px';document.body.append(spacer);});
    const beforeScroll=await transported.snapshot(ctx.signal);
    const scroll=beforeScroll.scrollTargets.find(t=>t.id.startsWith('frame-0:')&&t.canScrollDown);
    assert.ok(scroll);
    assert.equal((await transported.act({action:'scroll',id:scroll.id,direction:'down',amount:0.75},beforeScroll,ctx.signal,false)).verified,true,'Server and extension scroll the requested frame');
    await page.reload();await page.getByLabel('Full name').waitFor();
    assert.equal((await transported.act(fill(department,'Wrong page'),current,ctx.signal,false)).ok,false,'A document change blocks stale input');
    const fresh=await transported.snapshot(ctx.signal);
    assert.notEqual(fresh.controls.find(c=>c.label==='Department').id,department.id,'Control IDs are bound to a specific document');
    assert.equal((await runInPage(1,'form_act',fill(department,'Wrong page'))).error,'stale_control','A late operation cannot act on a new document after the precheck');
    console.log('PASS: server/extension transport reaches iframe controls and blocks changes after a page reload');
  } finally {browserBridge.connected=originalConnected;browserBridge.call=originalCall;}
  assert.deepEqual(errors,[]);
} finally { await browser.close(); await server.close(); }
