import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withVisualControls } from '../tools/visualForm.js';
import type { FormDriver } from '../tools/screenTask.js';
import type { ToolContext } from '../tools/registry.js';
import type { Provider } from '../providers/types.js';
import { runScreenTask } from '../tools/screenTask.js';

function fixture(transform=(c:any)=>c) {
 let value='',calls=0,reads=0,snapshots=0;
 const image={mimeType:'image/jpeg' as const,data:'captured-form-image',width:800,height:400,bounds:{x:100,y:50,w:1600,h:800}};
 const raw:FormDriver={async snapshot(){return {ok:true,window:'test-window',controls:[],image:{...image,data:image.data+ ++snapshots}};},async act(a){calls++;value=String(a.value);return {ok:true,verified:false};}};
 const provider:Provider={id:'lmstudio',label:'test',isLocal:true,async isConfigured(){return true},async listModels(){return []},async *stream(opts){
   reads++;assert.ok(opts.messages.at(-1)?.images?.[0].data.startsWith(image.data));assert.ok(!opts.messages.at(-1)!.content.includes(image.data));
   const control=transform({type:'edit',label:'Name',context:'Applicant',value,bounds:{x:20,y:30,w:100,h:20},read:reads,confidence:0.95});
   yield {text:JSON.stringify({controls:Array.isArray(control)?control:[control],scroll:{canScrollUp:false,canScrollDown:false}})};return {};
 }};
 const ctx:ToolContext={signal:new AbortController().signal,progress(){},reasoner:{provider,model:'test'}};
 return {driver:withVisualControls(raw,ctx),ctx,calls:()=>calls};
}
test('visual controls map image pixels to desktop bounds and verify the actual readback',async()=>{
 const f=fixture(),before=await f.driver.snapshot(f.ctx.signal);const c=before.controls[0];
 assert.deepEqual(c.bounds,{x:140,y:110,w:200,h:40});
 const result=await f.driver.act({action:'fill',id:c.id,value:'Surya'},before,f.ctx.signal,false);
 assert.equal(result.verified,true);assert.equal(f.calls(),1);assert.equal(result.after?.value,'Surya');
});
test('vision cannot send input to an invented off-image position',async()=>{
 const f=fixture(c=>({...c,bounds:{x:799,y:30,w:100,h:20}}));
 await assert.rejects(f.driver.snapshot(f.ctx.signal),/outside the captured form/);assert.equal(f.calls(),0);
});
test('moving or disabling a visual control stops input before clicking',async()=>{
 for(const transform of [(c:any)=>({...c,bounds:{...c.bounds,x:c.read>1?40:20}}),(c:any)=>({...c,disabled:c.read>1})]){
  const f=fixture(transform),before=await f.driver.snapshot(f.ctx.signal);
  const result=await f.driver.act({action:'fill',id:before.controls[0].id,value:'Wrong'},before,f.ctx.signal,false);
  assert.equal(result.ok,false);assert.equal(f.calls(),0);
 }
});
test('two indistinguishable visual fields cannot be assigned ambiguous action IDs',async()=>{
 const f=fixture(c=>[c,{...c,bounds:{...c.bounds,y:100}}]);
 await assert.rejects(f.driver.snapshot(f.ctx.signal),/identical labels and question context/);assert.equal(f.calls(),0);
});

test('covered semantic row gets a grounded checkbox target without replacing unrelated accessible inputs', async () => {
 let checked = false, inputs = 0, reads = 0;
 const raw: FormDriver = {
  async snapshot() { return { ok: true, window: 'form-window',
   image: { mimeType: 'image/jpeg', data: `frame-${checked}`, width: 800, height: 400, bounds: { x: 100, y: 50, w: 800, h: 400 } },
   controls: [
    { id: 'cpp', type: 'checkbox', label: 'C++', context: 'Languages', checked, bounds: { x: 110, y: 70, w: 400, h: 40 } },
    { id: 'name', type: 'text', label: 'Name', value: 'Surya', bounds: { x: 120, y: 150, w: 180, h: 30 } },
   ] }; },
  async act(a, before) { inputs++; assert.ok(a.id.startsWith('vision:'));
   assert.deepEqual(before.controls.find(c => c.id === a.id)?.bounds, { x: 120, y: 80, w: 20, h: 20 });
   checked = a.checked!; return { ok: true, verified: false }; },
 };
 const provider: Provider = { id: 'lmstudio', label: 'selected', isLocal: true,
  async isConfigured() { return true; }, async listModels() { return []; }, async *stream(opts) {
   reads++; assert.equal(opts.model, 'chosen-image-model');
   const request = JSON.parse(opts.messages.at(-1)!.content);
   assert.deepEqual(request.accessibleControls.map((c: any) => c.id), ['name']);
   yield { text: JSON.stringify({ controls: [
    ['checkbox', 'C++', 'Languages', null, checked, [20, 30, 20, 20], '', 0.95],
    ['edit', 'Name', '', 'Surya', null, [20, 100, 180, 30], '', 0.95],
   ] }) }; return {};
  } };
 const ctx: ToolContext = { signal: new AbortController().signal, progress() {}, reasoner: { provider, model: 'chosen-image-model' } };
 const driver = withVisualControls(raw, ctx, undefined, () => true, () => new Set(['cpp']));
 const before = await driver.snapshot(ctx.signal);
 assert.deepEqual(before.controls.map(c => c.id), ['name', 'vision:1']);
 const result = await driver.act({ action: 'check', id: 'vision:1', checked: true }, before, ctx.signal, false);
 assert.equal(result.verified, true); assert.equal(result.after?.checked, true);
 assert.equal(inputs, 1); assert.equal(reads, 2, 'Only identical frame/state observations may reuse the reader');
});

test('a missing visual replacement cannot erase a blocked unanswered checkbox', async () => {
 const raw: FormDriver = { async snapshot() { return { ok: true, window: 'form-window',
  controls: [{ id: 'cpp', type: 'checkbox', label: 'C++', checked: false }],
  image: { mimeType: 'image/jpeg', data: 'covered', width: 800, height: 400, bounds: { x: 0, y: 0, w: 800, h: 400 } } }; },
  async act() { assert.fail('No input can be sent without a visible target'); } };
 const provider: Provider = { id: 'lmstudio', label: 'selected', isLocal: true,
  async isConfigured() { return true; }, async listModels() { return []; }, async *stream() {
   yield { text: JSON.stringify({ controls: [] }) }; return {};
  } };
 const ctx: ToolContext = { signal: new AbortController().signal, progress() {}, reasoner: { provider, model: 'selected' } };
 const driver = withVisualControls(raw, ctx, undefined, () => true, () => new Set(['cpp']));
 await assert.rejects(driver.snapshot(ctx.signal), /No usable action target.*C\+\+/);
});

test('local screenshot observations and reasoning answers produce application-selected pixel input', async () => {
  let checked = false, inputs = 0, imageReads = 0;
  const raw: FormDriver = {
    async snapshot() { return { ok: true, window: 'canvas', controls: [],
      image: { mimeType: 'image/jpeg', data: `frame-${checked}`, width: 800, height: 400, bounds: { x: 100, y: 50, w: 1600, h: 800 } } }; },
    async act(action, snapshot) {
      inputs++; assert.equal(action.action, 'check'); assert.equal(action.checked, true);
      const target = snapshot.controls.find(c => c.id === action.id)!;
      assert.equal(target.source, 'vision');
      assert.deepEqual(target.bounds, { x: 140, y: 110, w: 40, h: 40 });
      checked = true; return { ok: true, verified: false };
    },
  };
  const provider: Provider = { id: 'ollama', label: 'vision reasoning', isLocal: true, supportsTools: false,
    async isConfigured() { return true; }, async listModels() { return []; }, async modelSupportsVision() { return true; },
    async *stream(opts) {
      assert.equal(opts.model, 'chosen-local-vision'); assert.equal(opts.tools, undefined);
      assert.ok(opts.messages.at(-1)!.images?.length, 'No action-model round trip is needed'); imageReads++;
      const observeOnly = opts.messages[0].content.includes('This is observation only');
      yield { text: JSON.stringify({ controls: [['radiobutton', '4', 'What is 2 + 2?', null, checked, [20, 30, 20, 20], '', 0.98]],
        ...(observeOnly ? {} : { answers: [{ question: 'What is 2 + 2?', answer: '4' }] }) }) }; return {};
    },
  };
  const ctx: ToolContext = { signal: new AbortController().signal, progress() {}, reasoner: { provider, model: 'chosen-local-vision' } };
  const result = await runScreenTask('Answer the questions on the screen.', ctx, raw);
  assert.equal(result.complete, true, JSON.stringify(result)); assert.equal(checked, true);
  assert.equal(inputs, 1); assert.equal(imageReads, 2, 'Initial perception and actual post-input readback');
});

test('an empty screenshot plan is discarded and cannot be replayed from the observation cache', async () => {
  const image = { mimeType: 'image/jpeg' as const, data: 'same-frame', width: 800, height: 400, bounds: { x: 0, y: 0, w: 800, h: 400 } };
  let reads = 0;
  const provider: Provider = { id: 'lmstudio', label: 'local', isLocal: true, async isConfigured() { return true; }, async listModels() { return []; },
    async *stream() { reads++; yield { text: JSON.stringify({ controls: [['edit', 'Name', '', '', null, [20, 30, 100, 20], '', 0.95]], plan: { status: 'continue', actions: [] } }) }; return {}; } };
  const ctx: ToolContext = { signal: new AbortController().signal, progress() {}, reasoner: { provider, model: 'local' } };
  const driver = withVisualControls({ async snapshot() { return { controls: [], image }; }, async act() { assert.fail('Observation sends no input'); } }, ctx,
    { goal: 'Fill Name Surya', data: {}, history: [] });
  assert.equal((await driver.snapshot(ctx.signal)).plan, undefined);
  assert.equal((await driver.snapshot(ctx.signal)).plan, undefined); assert.equal(reads, 1);
});
