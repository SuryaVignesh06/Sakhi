import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createServer } from 'vite';
import { chromium } from 'playwright';
import { runScreenTask } from '../server/src/tools/screenTask.ts';
import { currentScreenActivity } from '../server/src/remote/screenActivity.ts';

const server=await createServer({server:{host:'127.0.0.1',port:4206},logLevel:'error'});await server.listen();
const browser=await chromium.launch({headless:true});
try{
  const page=await browser.newPage({viewport:{width:1000,height:650}});
  await page.goto('http://127.0.0.1:4206/scripts/scroll-quiz-qa.html');
  await page.evaluate(fs.readFileSync('extensions/sakhi-youtube/page.js','utf8'));
  const events=[],points=[];
  const driver={
    async snapshot(){assert.equal(currentScreenActivity().mode,'reading');return page.evaluate(()=>window.__sakhiPage.run('form_snapshot',{}));},
    async act(action){
      assert.equal(currentScreenActivity().mode,'acting');events.push(action);
      const result=await page.evaluate(a=>window.__sakhiPage.run(a.action==='scroll'?'form_scroll':'form_act',a),action);
      if(action.action!=='scroll'){
        assert.ok(result.bounds?.w>0 && result.bounds.h>0,JSON.stringify(result));
        assert.ok(result.point.x>=0 && result.point.x<=1000 && result.point.y>=0 && result.point.y<=650);
        points.push(result.point);
      }
      return result;
    },
  };
  const provider={id:'ollama',label:'Text-only QA',isLocal:true,supportsTools:false,
    async *stream(opts){
      assert.equal(currentScreenActivity().mode,'reading','Outline stays on while the model reasons');
      const {screen,phase}=JSON.parse(opts.messages.at(-1).content);
      if(phase==='review'){
        assert.equal(events.filter(e=>e.action!=='scroll').length,0,'All questions are read before any answer is entered');
        const questions=new Set(screen.controls.filter(c=>c.type==='radio').map(c=>c.context || screen.questions?.find(q => q.id === c.questionId)?.text));
        assert.equal(questions.size,12,'Review includes all lazy-loaded and nested questions');
        yield {text:JSON.stringify({status:'ready',actions:[]})};return {};
      }
      assert.equal(screen.allControls,undefined,'Questions below the viewport are read after scrolling');
      const actions=screen.controls.filter(c=>c.type==='radio'&&!c.checked).filter(c=>{
        const qText = c.context || screen.questions?.find(q => q.id === c.questionId)?.text || '';
        const match=qText.match(/What is (\d+) \+ (\d+)/);return match && Number(c.label)===Number(match[1])+Number(match[2]);
      }).map(c=>({action:'check',id:c.id,checked:true}));
      let plan={status:actions.length?'continue':'done',actions,checks:screen.controls.filter(c=>c.type==='radio'&&c.checked).map(c=>({action:'check',id:c.id,checked:true}))};
      // Exercise model-selected scrolling as well as automatic continuation.
      if(!actions.length && events.filter(e=>e.action==='scroll').length%2===0){const target=screen.scrollTargets.find(t=>t.canScrollDown);if(target)plan={status:'continue',actions:[{action:'scroll',id:target.id,direction:'down',amount:0.75}]};}
      yield {text:JSON.stringify(plan)};return {};
    }};
  const result=await runScreenTask('Answer all the quiz questions on screen, scrolling to read the remaining questions. Do not submit.',{signal:new AbortController().signal,progress(){},reasoner:{provider,model:'text-only'}},driver);
  assert.ok(result.complete || result.status === 'READY_FOR_SUBMISSION',JSON.stringify(result));
  assert.deepEqual(await page.locator('input:checked').evaluateAll(items=>items.map(el=>Number(el.value)).sort((a,b)=>a-b)),[2,4,6,8,10,12,14,16,202,204,206,208]);
  assert.equal(await page.evaluate(()=>window.qaSubmitted),0);
  assert.ok(events.some(e=>e.action==='scroll'&&e.id===undefined)===false);
  assert.ok(events.filter(e=>e.action==='scroll').length>5);
  assert.equal(points.length,12);
  await page.screenshot({path:'apk/qa-scroll-quiz.png'});
  console.log('PASS: visible questions answered across page and nested-panel scrolling, including lazy-loaded questions; actual target pixels checked; reading/acting activity emitted; submission untouched');
  // A covering modal must prevent interaction with the element underneath.
  await page.evaluate(()=>{document.scrollingElement.scrollTop=0;const modal=document.createElement('div');modal.id='cover';modal.style.cssText='position:fixed;inset:0;background:#fff;z-index:2147483646';document.body.append(modal);});
  const snapshot=await page.evaluate(()=>window.__sakhiPage.run('form_snapshot',{}));
  const radio=snapshot.controls.find(c=>c.type==='radio');
  const blocked=await page.evaluate(a=>window.__sakhiPage.run('form_act',a),{action:'check',id:radio.id,checked:true});
  assert.equal(blocked.error,'control_obscured');
  console.log('PASS: covered controls are rejected instead of clicking through the modal');
}finally{await browser.close();await server.close();}
