import { test } from 'node:test';
import assert from 'node:assert/strict';
import { OpenAICompatibleProvider } from '../providers/openaiCompatible.js';
import { GeminiProvider } from '../providers/gemini.js';
import { AnthropicProvider } from '../providers/anthropic.js';
import { OllamaProvider } from '../providers/ollama.js';
import type { Provider, ChatMessage } from '../providers/types.js';

test('screenshots reach each provider as image inputs while text and prior turns survive', async () => {
 const original = globalThis.fetch;
 let request: any;
 globalThis.fetch = (async (_url: unknown, init: RequestInit) => {
   request = JSON.parse(String(init.body));
   return new Response('data: [DONE]\n\n', { status: 200 });
 }) as typeof fetch;
 const messages: ChatMessage[] = [{ role:'system',content:'Read the form' }, { role:'user',content:'Name: Surya' },
   { role:'user',content:'Analyze questions',images:[{mimeType:'image/jpeg',data:'test-image'}]}];
 const consume = async (provider: Provider) => { for await (const _ of provider.stream({model:'selected-model',messages})) {} };
 try {
   await consume(new OpenAICompatibleProvider('openai','OpenAI',{baseUrl:'http://test',getKey:()=> 'FAKE-API-SECRET-IMAGES-TEST-92831'}));
   assert.equal(request.model,'selected-model');
   assert.deepEqual(request.messages[2].content,[{type:'text',text:'Analyze questions'},{type:'image_url',image_url:{url:'data:image/jpeg;base64,test-image',detail:'high'}}]);
   assert.equal(request.messages[1].content,'Name: Surya');
   await consume(new GeminiProvider(()=> 'FAKE-API-SECRET-IMAGES-TEST-92831'));
   assert.equal(request.contents[0].parts[0].text,'Name: Surya');
   assert.deepEqual(request.contents[0].parts[2],{inlineData:{mimeType:'image/jpeg',data:'test-image'}});
   await consume(new AnthropicProvider(()=> 'FAKE-API-SECRET-IMAGES-TEST-92831'));
   assert.deepEqual(request.messages[0].content,[{type:'text',text:'Name: Surya'},{type:'image',source:{type:'base64',media_type:'image/jpeg',data:'test-image'}},{type:'text',text:'Analyze questions'}]);
   // Ollama consumes NDJSON, so supply a complete native response.
   globalThis.fetch = (async (_url: unknown, init: RequestInit) => {
     request=JSON.parse(String(init.body));return new Response('{"done":true,"message":{"content":"ready"}}\n');
   }) as typeof fetch;
   await consume(new OllamaProvider('http://test'));
   assert.deepEqual(request.messages[2].images,['test-image']);
   assert.equal(request.messages[2].content,'Analyze questions');
 } finally { globalThis.fetch=original; }
});

test('Ollama vision detection uses actual per-model capabilities, including text-only models', async () => {
 const original=globalThis.fetch;let calls=0;
 globalThis.fetch=(async (_url: unknown, init: RequestInit) => {
   calls++;const {model}=JSON.parse(String(init.body));
   return Response.json({capabilities:model==='vision-model'?['completion','vision']:['completion']});
 }) as typeof fetch;
 try {
   const provider=new OllamaProvider('http://test');
   assert.equal(await provider.modelSupportsVision('vision-model'),true);
   assert.equal(await provider.modelSupportsVision('text-model'),false);
   assert.equal(await provider.modelSupportsVision('vision-model'),true);
   assert.equal(calls,2);
 } finally { globalThis.fetch=original; }
});
test('LM Studio recognizes a loaded vision instance through native capability metadata', async () => {
 const original=globalThis.fetch;
 globalThis.fetch=(async (url: unknown)=>{
  assert.equal(String(url),'http://test/api/v1/models');
  return Response.json({models:[{key:'downloaded-model',loaded_instances:[{id:'loaded-instance'}],capabilities:{vision:true}},{key:'text-model',capabilities:{vision:false}}]});
 }) as typeof fetch;
 try {
  const provider=new OpenAICompatibleProvider('lmstudio','LM Studio',{baseUrl:'http://test/v1',isLocal:true});
  assert.equal(await provider.modelSupportsVision('loaded-instance'),true);
  assert.equal(await provider.modelSupportsVision('text-model'),false);
 } finally {globalThis.fetch=original;}
});
