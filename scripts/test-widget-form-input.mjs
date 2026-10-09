import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs/promises';
import { setTimeout as pause } from 'node:timers/promises';
import { chromium, _electron } from 'playwright';
import { runScreenTask } from '../server/src/tools/screenTask.ts';
import { formFollowup, clearForm } from '../server/src/tools/formFollowup.ts';
import { formUploadFiles, selectedFormFiles, readFormSources } from '../server/src/tools/formInputs.ts';

const root=path.resolve('.'), profile=await fs.mkdtemp(path.join(os.tmpdir(),'sakhi-form-widget-qa-'));
const resume=path.join(profile,'resume.pdf');
// A real one-page PDF fixture with a valid cross-reference table.
const content='BT /F1 14 Tf 40 740 Td (Candidate: Priya Rao) Tj 0 -25 Td (Email: priya@example.test) Tj ET';
const objects=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R] /Count 1 >>','<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>','<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',`<< /Length ${content.length} >>\nstream\n${content}\nendstream`];
let pdf='%PDF-1.4\n';const offsets=[0];for(let i=0;i<objects.length;i++){offsets.push(Buffer.byteLength(pdf));pdf+=`${i+1} 0 obj\n${objects[i]}\nendobj\n`;}
const xref=Buffer.byteLength(pdf);pdf+=`xref\n0 6\n0000000000 65535 f \n${offsets.slice(1).map(n=>String(n).padStart(10,'0')+' 00000 n \n').join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
await fs.writeFile(resume,pdf);
const clients=new Set(),requests=[],results=[],errors=[];let seq=0,page,app;
const emit=(type,payload)=>{const event={id:`qa-${++seq}`,timestamp:Date.now(),type,payload,channel:'main'};for(const res of clients)res.write(`data: ${JSON.stringify(event)}\n\n`);};
const portal='<!doctype html><html><head><title>Job application QA</title><style>body{font:16px system-ui;padding:30px}label{display:block;margin:30px}input{display:block;padding:8px}.spacer{height:1000px}</style></head><body><h1>Job application</h1><form onsubmit="event.preventDefault();window.qaSubmitted++"><label>Full name<input name="name" required></label><div class="spacer"></div><label>Email<input name="email" type="email" required></label><label>Notice period<input name="notice" required></label><label>Resume<input name="resume" type="file" accept=".pdf,.docx" required></label><button>Submit application</button></form><script>window.qaSubmitted=0</script></body></html>';
const server=http.createServer(async(req,res)=>{
  if(req.url==='/portal-qa'){res.writeHead(200,{'Content-Type':'text/html'});res.end(portal);return;}
  if(req.url?.startsWith('/api/events')){res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache'});clients.add(res);res.write(': ready\n\n');req.on('close',()=>clients.delete(res));return;}
  if(req.url==='/api/screen/activity'){res.writeHead(200,{'Content-Type':'text/event-stream'});res.write('data: {"mode":"idle"}\n\n');req.on('close',()=>res.end());return;}
  if(req.url==='/api/chat'&&req.method==='POST'){
    let raw='';for await(const chunk of req)raw+=chunk;const body=JSON.parse(raw);requests.push(body);
    res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({requestId:`turn-${requests.length}`}));
    setTimeout(async()=>{
      try{
        emit('conversation.started',{conversationId:'widget-form-qa',provider:'ollama',model:'text-only-qa'});
        emit('tool.started',{tool:'desktop',title:'Form review'});
        const files=selectedFormFiles(body.attachments),signal=new AbortController().signal;
        const goal=formFollowup('widget-form-qa',body.message)||body.message;
        const driver={snapshot:()=>page.evaluate(()=>window.__sakhiPage.run('form_snapshot',{})),
          async act(action,before,s,allowSubmit){const uploads=action.action==='upload'?await formUploadFiles(action.fileIds,files,s):undefined;return page.evaluate(args=>window.__sakhiPage.run(args.action==='scroll'?'form_scroll':'form_act',args),{...action,files:uploads,allowSubmit});}};
        const provider={id:'ollama',label:'Text-only QA',isLocal:true,supportsTools:false,async *stream(opts){
          const input=JSON.parse(opts.messages.at(-1).content);let plan;
          if(input.phase==='review'){
            assert.deepEqual(input.screen.controls.filter(c=>!['submit','button'].includes(c.type)).map(c=>c.label).sort(),['Email','Full name','Notice period','Resume'],'The complete form is read before asking');
            if(!input.files.length||!input.goal.includes('30 days'))plan={status:'need_input',actions:[],message:'Please upload your resume and enter your notice period.',missingFields:['Resume','Notice period']};
            else{assert.match(input.files[0].text,/Priya Rao/);assert.match(input.files[0].text,/priya@example.test/);plan={status:'ready',actions:[]};}
          }else{
            const actions=[];for(const c of input.screen.controls){const value=c.label==='Full name'?'Priya Rao':c.label==='Email'?'priya@example.test':c.label==='Notice period'?'30 days':null;
              if(value&&c.value!==value)actions.push({action:'fill',id:c.id,value});
              if(c.type==='file'&&!c.files.length)actions.push({action:'upload',id:c.id,fileIds:[input.files[0].id]});}
            plan={status:actions.length?'continue':'done',actions,checks:input.screen.controls.filter(c=>c.label==='Notice period').map(c=>({action:'fill',id:c.id,value:'30 days'}))};
          }
          yield{text:JSON.stringify(plan)};return{};
        }};
        const result=await runScreenTask(goal,{conversationId:'widget-form-qa',signal,progress:(progress,message)=>emit('tool.progress',{tool:'desktop',progress,message}),reasoner:{provider,model:'text-only-qa',attachments:files}},driver);
        results.push(result);if(result.needsInput)emit('clarify.required',result.asked);
        emit('response.chunk',{text:result.reply||result.error});emit('tool.completed',{tool:'desktop',duration:1});emit('response.completed',{});
      }catch(error){errors.push(error.stack);emit('response.chunk',{text:error.message});emit('response.completed',{});}
    },250);return;
  }
  res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({ok:true,items:[],projects:[],agents:[],providers:[],models:[],memories:[],conversations:[],events:[],devices:[],connections:[],tools:[],profile:{name:'QA'},settings:{}}));
});
let browser;
try{
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(3007,'127.0.0.1',resolve);});
  browser=await chromium.launch({headless:true});page=await browser.newPage({viewport:{width:1000,height:650}});
  await page.goto('http://127.0.0.1:3007/portal-qa');await page.evaluate(await fs.readFile('extensions/sakhi-youtube/page.js','utf8'));
  const sources=await readFormSources([{id:'pdf',name:'resume.pdf',path:resume}],new AbortController().signal);assert.match(sources[0].text,/Priya Rao/,'PDF resume text is extracted');
  const env={...process.env,PORT:'3007',FF_DEV:'0'};delete env.ELECTRON_RUN_AS_NODE;
  app=await _electron.launch({executablePath:path.join(root,'node_modules/electron/dist/electron.exe'),args:[root,`--user-data-dir=${profile}`],env,timeout:30000});
  let widget;for(let i=0;i<200&&!widget;i++){widget=app.windows().find(w=>w.url().includes('widget=1'));if(!widget)await pause(100);}
  assert.ok(widget);widget.on('pageerror',error=>errors.push(error.message));
  await widget.locator('.di-island').waitFor();await pause(1500);
  await widget.evaluate(()=>window.sakhi.widgetChat('Fill the job application form on my screen. Do not submit.'));
  await widget.getByRole('button',{name:'Upload resume',exact:true}).waitFor({timeout:20000});
  assert.equal(await page.getByLabel('Full name').inputValue(),'','No field is changed before missing data is provided');
  assert.equal(results[0].needsInput,true);assert.equal(await widget.locator('.di-question').innerText(),'Please upload your resume and enter your notice period.');
  await widget.screenshot({path:'apk/qa-widget-form-input.png'});
  const chooserPromise=widget.waitForEvent('filechooser');await widget.getByRole('button',{name:'Upload resume',exact:true}).click();
  const chooser=await chooserPromise;await chooser.setFiles(resume);
  await widget.getByRole('button',{name:'Remove resume.pdf',exact:true}).waitFor();
  await widget.getByRole('textbox',{name:'Message Sakhi'}).fill('Notice period: 30 days.');await widget.getByRole('button',{name:'Send',exact:true}).click();
  const deadline=Date.now()+20000;while(results.length<2&&!errors.length&&Date.now()<deadline)await pause(100);
  assert.deepEqual(errors,[]);assert.equal(requests.length,2);assert.equal(requests[1].attachments[0].path,resume,'Native file selection crosses widget IPC and reaches the form request');
  assert.equal(results[1].complete,true,JSON.stringify(results[1]));
  assert.equal(await page.getByLabel('Full name').inputValue(),'Priya Rao');assert.equal(await page.getByLabel('Email').inputValue(),'priya@example.test');assert.equal(await page.getByLabel('Notice period').inputValue(),'30 days');
  assert.equal(await page.getByLabel('Resume').evaluate(el=>el.files[0].name),'resume.pdf');assert.equal(await page.evaluate(()=>window.qaSubmitted),0);
  console.log('PASS: Electron widget asks for a resume and missing details after a full scan, opens the file picker, forwards the real file, reads PDF text, resumes the same form, fills fields and attaches the resume without submitting');
}finally{
  clearForm('widget-form-qa');await app?.close();await browser?.close();for(const client of clients)client.end();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));
  if(path.resolve(profile).startsWith(path.resolve(os.tmpdir())+path.sep)&&path.basename(profile).startsWith('sakhi-form-widget-qa-'))await fs.rm(profile,{recursive:true,force:true}).catch(()=>{});
}
