import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { chromium } from 'playwright';
import { screenFormDriver, runScreenTask } from '../server/src/tools/screenTask.ts';
import { withVisualControls } from '../server/src/tools/visualForm.ts';
const exec=promisify(execFile), title='Sakhi canvas form QA '+Date.now();
const server=createServer((req,res)=>res.end(`<!doctype html><title>${title}</title><style>body{margin:20px}canvas{outline:none}</style><canvas tabindex="0" width="700" height="400"></canvas><script>
 const canvas=document.querySelector('canvas'),g=canvas.getContext('2d');window.answers={name:'',music:false,math:false};let editing=false;
 function draw(){g.clearRect(0,0,700,400);g.font='20px sans-serif';g.fillStyle='black';g.fillText('Full name',20,25);g.strokeRect(20,40,320,40);g.fillText(answers.name,30,67);
 g.fillText('Interests',20,120);g.strokeRect(20,140,24,24);if(answers.music)g.fillText('✓',22,160);g.fillText('Music',55,160);
 g.fillText('What is 2 + 2?',20,220);g.beginPath();g.arc(32,257,12,0,7);g.stroke();if(answers.math){g.beginPath();g.arc(32,257,6,0,7);g.fill();}g.fillText('4',55,264);}
 canvas.addEventListener('click',e=>{const b=canvas.getBoundingClientRect(),x=e.clientX-b.x,y=e.clientY-b.y;editing=x>=20&&x<=340&&y>=40&&y<=80;
 if(x>=20&&x<=44&&y>=140&&y<=164)answers.music=!answers.music;if(x>=20&&x<=44&&y>=245&&y<=269)answers.math=true;draw();});
 canvas.addEventListener('keydown',e=>{if(editing&&e.ctrlKey&&e.key.toLowerCase()==='a'){e.preventDefault();answers.name='';draw();}});
 canvas.addEventListener('keypress',e=>{if(editing&&!e.ctrlKey&&e.key.length===1){e.preventDefault();answers.name+=e.key;draw();}});draw();
 </script>`));
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const browser=await chromium.launch({headless:false,args:['--window-size=950,750','--window-position=30,30']});
try {
 const page=await browser.newPage({viewport:null});await page.goto('http://127.0.0.1:'+server.address().port);
 const {stdout}=await exec('powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File','scripts/qa-browser-window.ps1',title],{windowsHide:true});
 const signal=AbortSignal.timeout(240000);let sawImage=0;
 const provider={id:'lmstudio',label:'Scripted screenshot perception QA',isLocal:true,async *stream(opts){
  const message=opts.messages.at(-1),data=JSON.parse(message.content);
  if(data.imageWidth){
   assert.equal(message.images.length,1);sawImage++;
   // Perception is scripted; actual pointer/keyboard input and verification
   // are exercised through the production native controller.
   const state=await page.evaluate(()=>({answers,rect:document.querySelector('canvas').getBoundingClientRect().toJSON(),w:innerWidth,h:innerHeight}));
   const box=(x,y,w,h)=>({x:(state.rect.x+x)/state.w*data.imageWidth,y:(state.rect.y+y)/state.h*data.imageHeight,w:w/state.w*data.imageWidth,h:h/state.h*data.imageHeight});
   yield {text:JSON.stringify({text:'Full name. Interests. What is 2 + 2?',controls:[
    {type:'edit',label:'Full name',context:'Full name',value:state.answers.name,bounds:box(20,40,320,40)},
    {type:'checkbox',label:'Music',context:'Interests',checked:state.answers.music,bounds:box(20,140,24,24)},
    {type:'radiobutton',label:'4',context:'What is 2 + 2?',checked:state.answers.math,bounds:box(20,245,24,24)},
   ],scroll:{canScrollUp:false,canScrollDown:false}})};return {};
  }
  const {screen,phase}=data;
  if(phase==='review'){yield {text:JSON.stringify({status:'ready',actions:[],questions:screen.controls.filter(c=>c.source==='vision').map(c=>({label:c.context,ids:[c.id]}))})};return {};}
  const actions=screen.controls.filter(c=>c.source==='vision').flatMap(c=>c.type==='edit'?c.value==='Surya'?[]:[{action:'fill',id:c.id,value:'Surya'}]:c.checked?[]:[{action:'check',id:c.id,checked:true}]);
  yield {text:JSON.stringify({status:actions.length?'continue':'done',actions})};return {};
 }};
 const ctx={signal,progress(_p,m){console.log(m)},reasoner:{provider,model:'qa'}};
 const raw=await screenFormDriver(signal,[],{window:stdout.trim()},true);
 const initial=await raw.snapshot(signal);assert.ok(!initial.controls.some(c=>['edit','checkbox','radiobutton'].includes(c.type)),'Canvas has no accessible form inputs');
 const result=await runScreenTask('Fill this form with Full name Surya, select Music and answer the math quiz. Do not submit.',ctx,withVisualControls(raw,ctx));
 assert.equal(result.complete,true,JSON.stringify(result));assert.deepEqual(await page.evaluate(()=>answers),{name:'Surya',music:true,math:true});
 assert.ok(sawImage>=7,'Screenshots were re-read before and after visual mutations');
 await page.screenshot({path:'apk/qa-visual-form.png'});
 console.log('PASS: canvas-only form receives actual native typing, checkbox/radio pointer input and screenshot-based readback with scripted perception');
}finally{await browser.close();await new Promise(r=>server.close(r));}
