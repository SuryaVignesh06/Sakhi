import test from 'node:test';
import assert from 'node:assert/strict';
import { ProseToolGate, parseXmlToolCalls } from '../planner/proseTools.js';
import { understand, keywordsOf } from '../research/query.js';
import { profileSource, isAvoided } from '../research/sources.js';
import { matchImageRequest } from '../agents/router.js';
import type { ToolSchema } from '../providers/types.js';

const schemas = [
  {
    type: 'function',
    function: {
      name: 'research',
      description: '',
      parameters: {
        type: 'object',
        properties: { action: { type: 'string', enum: ['search', 'read', 'deep'] }, url: { type: 'string' }, query: { type: 'string' } },
        required: ['action'],
      },
    },
  },
] as unknown as ToolSchema[];

/* The exact text a Qwen coder model printed instead of calling a tool. */
const LEAKED =
  '<tool_call> <function=terminal> <parameter=command> curl -s https://www.reuters.com/technology/ 2>&1 | head -100 </parameter> </function> </tool_call>';

test('an XML tool call printed after prose is hidden and run as research.read', () => {
  const g = new ProseToolGate(schemas);
  let shown = g.push('Let me check Reuters.\n');
  shown += g.push(LEAKED);
  const end = g.end();
  assert.equal(shown.includes('<tool_call>'), false, 'no markup reaches the user');
  assert.equal(end.calls.length, 1);
  assert.equal(end.calls[0].name, 'research');
  assert.deepEqual(end.calls[0].args, { action: 'read', url: 'https://www.reuters.com/technology/' });
});

test('an XML tool call opening the reply is parsed, not shown', () => {
  const g = new ProseToolGate(schemas);
  assert.equal(g.push(LEAKED), '');
  const end = g.end();
  assert.equal(end.text, '');
  assert.equal(end.calls[0]?.name, 'research');
});

test('Hermes-style JSON inside <tool_call> maps web_search onto research.deep', () => {
  const calls = parseXmlToolCalls('<tool_call>{"name":"web_search","arguments":{"query":"DPDP consent rules"}}</tool_call>', schemas);
  assert.deepEqual(calls.map((c) => [c.name, c.args]), [['research', { action: 'deep', query: 'DPDP consent rules' }]]);
});

test('a reply that merely starts with markup keeps streaming', () => {
  const g = new ProseToolGate(schemas);
  const shown = g.push('<think>short</think> The answer is 4, because two and two make four.');
  assert.ok((shown + g.end().text).includes('The answer is 4'));
});

test('query understanding finds jurisdiction, intent and primary-source targets', () => {
  const p = understand("What does India's DPDP Act require for consent?", { deep: false });
  assert.equal(p.jurisdiction, 'IN');
  assert.equal(p.intent, 'legal');
  assert.ok(p.queries.some((q) => q.q.startsWith('site:indiacode.nic.in')), 'searches India Code directly');
  assert.equal(keywordsOf(p.core), 'India DPDP Act require consent');
});

test('comparisons are split into their two sides', () => {
  const p = understand('Compare WebRTC vs WebSockets for a mobile-to-PC app', { deep: true });
  assert.equal(p.intent, 'comparison');
  assert.equal(p.subQuestions.length, 3);
  assert.match(p.subQuestions[0].question, /WebRTC/);
});

test('a subdomain does not inherit a journal publisher\'s authority', () => {
  assert.notEqual(profileSource('https://dictionary.cambridge.org/dictionary/english/require').type, 'peer_reviewed');
  assert.equal(profileSource('https://static.pib.gov.in/doc.pdf').type, 'government_primary');
  assert.equal(profileSource('https://www.indiacode.nic.in/handle/123').jurisdiction, 'IN');
  assert.equal(isAvoided('https://www.youtube.com/watch?v=x'), 'video');
});

test('image requests are recognised, code requests are not', () => {
  assert.equal(matchImageRequest('generate an image of a fox in snow')?.prompt, 'image of a fox in snow');
  assert.equal(matchImageRequest('create a wallpaper of mountains')?.aspect, 'wide');
  assert.equal(matchImageRequest('draw a cat wearing sunglasses')?.aspect, 'square');
  assert.equal(matchImageRequest('write code to draw a circle'), null);
  assert.equal(matchImageRequest('show me pictures from my trip'), null);
});

/* ─── The answer layer (research/compose.ts) ─── */
import { cleanAnswer, finalizeResearchAnswer, looksRaw } from '../research/compose.js';

const pkg = {
  plan: { core: 'tech news', trending: false, topic: 'tech' },
  mode: 'quick',
  sources: [
    { id: 'S1', url: 'https://a.com', title: 'A', domain: 'a.com', retrieval: 'direct', published: '2026-09-24' },
    { id: 'S2', url: 'https://b.com', title: 'B', domain: 'b.com', retrieval: 'direct' },
  ],
  evidence: [
    { id: 'E1', sourceId: 'S1', text: 'Meta launched new glasses on Tuesday at its developer conference in California.', score: 9, supports: [] },
    { id: 'E2', sourceId: 'S2', text: 'Qualcomm announced a cooler flagship phone chip for next year.', score: 7, supports: [] },
  ],
  coverage: [], conflicts: [], gaps: [],
} as any;

test('the research note echoed back is recognised as raw', () => {
  assert.equal(looksRaw('SOURCES:\n[S1] A — a.com · News · authority 4/5\nWHAT THE SOURCES SAY:\n[S1] (passage E1) text'), true);
  assert.equal(looksRaw('**Answer:** Meta launched glasses [S1].'), false);
});

test('cleaning drops labels, bad ids and passage tags, and maps passages to sources', () => {
  const out = cleanAnswer('Topics are unclear [coverage analysis]. See [S9] and [E2] (passage E1, 2026-09-24).', pkg);
  assert.equal(out, 'Topics are unclear. See and [S2].');
});

test('an echoed answer template is not an answer', () => {
  const echoed = '**Answer:** The provided sources do not offer a definitive answer to the question. [S1]\n\n### Key points\n- 3 to 6 bullets, each one concrete fact with its date when it matters, ending with its citation like [S2].\n\n### Caveat\n- one line, only if something is conflicting or not established.';
  assert.doesNotMatch(cleanAnswer(echoed, pkg), /3 to 6 bullets|one line, only if|### Key points|### Caveat/);
  assert.equal(finalizeResearchAnswer(echoed, pkg).composed, true);
});

test('a fact repeated as every bullet is kept once', () => {
  const rep = '### Key points\n- Paradise grossed ₹98.5 crore in two days [S1].\n- Paradise grossed ₹98.5 crore in two days [S2].\n- Paradise grossed ₹98.5 crore in two days.\n\n### Caveat\n- Paradise grossed ₹98.5 crore in two days [S1].';
  const out = cleanAnswer(rep, pkg);
  assert.equal(out.match(/98\.5/g)?.length, 1);
  assert.doesNotMatch(out, /### Caveat/);
});

test('an empty or raw reply is rebuilt from the package in a fixed structure', () => {
  const r = finalizeResearchAnswer('', pkg);
  assert.equal(r.composed, true);
  assert.match(r.text, /^### Overview\n\nMeta launched new glasses.*\[S1\]/);
  assert.match(r.text, /### Key Insights & Verified Findings\n\n- Qualcomm announced .*\[S2\]/);
});

test('a good model answer is kept and robotic prefixes are stripped', () => {
  const good = '**Answer:** Meta launched new glasses this week [S1].\n\n### Key points\n- Qualcomm announced a cooler flagship chip for next year, aimed at thinner phones [S2].\n- Both reflect a push toward on-device AI features in consumer hardware this season.';
  const r = finalizeResearchAnswer(good, pkg);
  assert.equal(r.composed, false);
  assert.doesNotMatch(r.text, /^\*\*Answer:\*\*/);
  assert.match(r.text, /^Meta launched new glasses/);
});

/* ─── Decisions with live data ─── */
test('"which market should I invest in" is a finance decision with live headlines', () => {
  const p = understand('in which market should i invest more right now and not to invest', { deep: false });
  assert.equal(p.intent, 'decision');
  assert.ok(p.sectors.includes('finance'));
  assert.equal(p.trending, true);
  assert.equal(p.topic, 'business');
});

test('a decision answer that ignores the data is rebuilt around it, with a disclaimer', () => {
  const dpkg = {
    ...pkg,
    plan: { core: 'where to invest', intent: 'decision', sectors: ['finance'], trending: true, topic: 'business' },
    sources: [...pkg.sources, { id: 'S3', url: 'https://finance.yahoo.com', title: 'Market snapshot', domain: 'finance.yahoo.com', retrieval: 'direct', typeLabel: 'Live market data' }],
    datasets: [{
      id: 'D1', title: 'Market snapshot', columns: ['Market', 'Group', 'Last', '1 day', '1 week', '1 month'],
      rows: [['Nifty 50', 'India', '₹23,063', '-1.6%', '-0.7%', '-4.8%'], ['Nifty Pharma', 'India', '₹27,029', '-0.5%', '+3.4%', '+2.6%'], ['Gold', 'Other', '$4,288', '-0.7%', '-2.5%', '-8.7%'], ['Bitcoin', 'Other', '$84,640', '+0.3%', '+4.2%', '+7.2%']],
      asOf: '2026-09-24T16:00:00Z', sourceName: 'Yahoo', sourceUrl: 'https://finance.yahoo.com', summary: 'Bitcoin led; gold lagged.',
    }],
  } as any;
  const r = finalizeResearchAnswer('**Answer:** The securities market is where you can invest [S1]. No specific market recommendation or current data provided [S1].', dpkg);
  assert.equal(r.composed, true);
  assert.match(r.text, /\*\*Bottom line:\*\*/);
  assert.match(r.text, /\| Nifty Pharma \|/);
  assert.match(r.text, /### Be careful with[\s\S]*\*\*Gold\*\* — down 8\.7%/);
  assert.match(r.text, /not personalised financial advice/);
});
