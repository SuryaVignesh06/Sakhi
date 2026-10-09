import assert from 'node:assert/strict';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { parseNativeFormResult } from '../server/src/tools/nativeFormJson.ts';
const exec = promisify(execFile);
const host = spawn('powershell.exe', ['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File','scripts/native-form-qa.ps1'], { windowsHide:true, stdio:['ignore','pipe','pipe'] });
let stderr='';host.stderr.on('data', data=>{stderr+=data;});
try {
  const window = await new Promise((resolve,reject)=>{
    const timeout=setTimeout(()=>reject(new Error('QA form did not open: '+stderr)),15000);
    let output='';host.stdout.on('data',data=>{output+=data;const line=output.split(/\r?\n/).find(x=>x.startsWith('{'));if(line){clearTimeout(timeout);resolve(JSON.parse(line).window);}});
    host.once('exit',()=>{clearTimeout(timeout);reject(new Error('QA host exited: '+stderr));});
  });
  const run = async args => {
    const payload=Buffer.from(JSON.stringify({window,...args})).toString('base64');
    const {stdout}=await exec('powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File','server/src/tools/screenForm.ps1',payload],{windowsHide:true,timeout:15000});
    const result=parseNativeFormResult(stdout);
    assert.notEqual(result.ok,false,JSON.stringify(result));return result;
  };
  let snapshot=await run({op:'snapshot'});
  assert.equal(snapshot.window,window,'The reader stays on the selected form');
  assert.equal(snapshot.title,'SAKHI AI form control QA');
  assert.equal(snapshot.controls.find(c=>c.label==='Full name').value,'x'.repeat(91448)+'\u0001\nUnicode 漢字','Large Windows strings preserve newlines, control characters and Unicode');
  for(const [label,action] of [['Full name',{action:'fill',value:'Surya'}],['Music',{action:'check',checked:true}],['Answer 4',{action:'check',checked:true}],['Country',{action:'select',value:'India'}],['Score',{action:'fill',value:'20.0'}],['Languages',{action:'select',value:['English','Hindi']}],['Languages',{action:'select',value:['French']}]]){
    const c=snapshot.controls.find(c=>c.label===label);assert.ok(c,label+' exposed by Windows UIA: '+JSON.stringify(snapshot));
    const result=await run({op:'act',id:c.id,...action,expected:{label:c.label,type:c.type}});
    assert.equal(result.verified,true,JSON.stringify(result));
    assert.ok(result.bounds.w>0 && result.bounds.h>0,'Native control reports actual desktop pixel bounds');
    snapshot=await run({op:'snapshot'});
  }
  assert.equal(snapshot.controls.find(c=>c.label==='Full name').value,'Surya');
  assert.equal(snapshot.controls.find(c=>c.label==='Music').checked,true);
  assert.equal(snapshot.controls.find(c=>c.label==='Answer 4').checked,true);
  assert.equal(snapshot.controls.find(c=>c.label==='Country').value,'India');
  assert.equal(snapshot.controls.find(c=>c.label==='Score').value,'20');
  assert.deepEqual(snapshot.controls.find(c=>c.type==='list'&&c.label==='Languages').options.filter(o=>o.selected).map(o=>o.label),['French']);
  const pane=snapshot.scrollTargets.find(t=>t.label==='Quiz questions');
  assert.ok(pane?.canScrollDown,JSON.stringify(snapshot.scrollTargets));
  let lower=snapshot.controls.find(c=>c.label==='Lower answer');
  for(let i=0;!lower&&i<6;i++){
    const result=await run({op:'scroll',id:pane.id,direction:'down'});assert.equal(result.verified,true);
    snapshot=await run({op:'snapshot'});lower=snapshot.controls.find(c=>c.label==='Lower answer');
  }
  assert.ok(lower,'Scrolling exposes the next native question');
  assert.equal((await run({op:'act',id:lower.id,action:'check',checked:true,expected:{type:lower.type,label:lower.label}})).verified,true);
  assert.equal((await run({op:'scroll',id:pane.id,direction:'top'})).verified,true);
  snapshot=await run({op:'snapshot'});
  console.log('PASS: native Windows UIA types, selects controls, reports target pixels, scrolls to another question, answers it and verifies changes');
  const close=snapshot.controls.find(c=>c.label==='Close test');
  await run({op:'act',id:close.id,action:'click'});
} finally { host.kill(); }
