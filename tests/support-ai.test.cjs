'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { ENDPOINT, MODEL, askSupportAi, classifyApiFailure, reserveAiRequest, aiNotice } = require('../bot/support-ai.cjs');

const KEY = 'AQ' + 'p'.repeat(38);
function providerError(status, code) {
  return new Response(JSON.stringify({ error: {
    code: status, status: code, message: 'SECRET_ACCOUNT_DETAILS_MUST_NOT_LEAK'
  } }), { status, headers: { 'content-type': 'application/json' } });
}
async function request(status) {
  return askSupportAi('How can I earn more coins?', { apiKey: KEY,
    fetchImpl: async (url, opts) => {
      assert.equal(url, ENDPOINT);
      assert.equal(opts.headers['x-goog-api-key'], KEY);
      assert.equal(opts.headers.Authorization, undefined);
      assert.equal(JSON.parse(opts.body).contents[0].parts[0].text, 'How can I earn more coins?');
      assert.equal(opts.credentials, 'omit');
      return providerError(status, 'RESOURCE_EXHAUSTED');
    } });
}
test('Gemini Flash-Lite free API is used with no OpenAI subscription, bearer token or paid fallback', async () => {
  assert.equal(MODEL, 'gemini-3.5-flash-lite');
  assert.equal(ENDPOINT, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent');
  assert.equal((await request(429)).code, 'AI_FREE_QUOTA_LIMIT');
  assert.doesNotMatch(aiNotice({code:'AI_FREE_QUOTA_LIMIT'}), /OpenAI|ChatGPT|API credits|spend limit/i);
});
test('Gemini API errors are classified without showing raw account information', async () => {
  const cases = [
    [400, 'AI_GEMINI_BAD_REQUEST'],
    [401, 'AI_INVALID_API_KEY'],
    [403, 'AI_GEMINI_ACCESS_DENIED'],
    [404, 'AI_GEMINI_MODEL_UNAVAILABLE'],
    [429, 'AI_FREE_QUOTA_LIMIT'],
    [503, 'AI_API_UNAVAILABLE'],
  ];
  for (const [status, code] of cases) {
    const result = await request(status);
    assert.deepEqual(result, { status: 'unavailable', code });
    assert.doesNotMatch(aiNotice(result), /SECRET_ACCOUNT_DETAILS_MUST_NOT_LEAK/);
  }
  assert.equal(await classifyApiFailure(null), 'AI_API_UNAVAILABLE');
});
test('Only the expressly typed question goes to Gemini; no ticket text, IDs, files or other messages', async () => {
  const result = await askSupportAi('  How do I hatch pets?  ', {
    apiKey: KEY,
    fetchImpl: async (url, init) => {
      assert.equal(url, ENDPOINT);
      assert.equal(init.redirect, 'error');
      assert.equal(init.headers['x-goog-api-key'], KEY);
      const body = JSON.parse(init.body);
      assert.deepEqual(Object.keys(body).sort(), ['systemInstruction','contents','generationConfig'].sort());
      assert.equal(body.contents.length, 1);
      assert.deepEqual(body.contents[0], { role:'user', parts:[{ text:'How do I hatch pets?' }] });
      assert.match(body.systemInstruction.parts[0].text, /Pet Crackers/);
      assert.equal(body.generationConfig.maxOutputTokens, 320);
      return new Response(JSON.stringify({
        candidates: [{ content: { parts: [{ text: 'Pets will be available when the game launches.' }] }, finishReason:'STOP' }]
      }), { status:200, headers:{'content-type':'application/json'} });
    }
  });
  assert.equal(result.status, 'complete');
  assert.match(aiNotice(result), /Support response/);
  assert.match(result.text, /Pets will be available/);
});
test('No key or invalid key returns a manual-support fallback; never falls back to OpenAI', async () => {
  assert.equal((await askSupportAi('How do I get pets?', {apiKey:''})).code, 'AI_NOT_CONFIGURED');
  assert.equal((await askSupportAi('How do I get pets?', {apiKey:'short'})).code, 'AI_NOT_CONFIGURED');
  assert.match(aiNotice({ code:'AI_NOT_CONFIGURED' }), /GEMINI_API_KEY/);
  assert.doesNotMatch(aiNotice({ code:'AI_NOT_CONFIGURED' }), /OpenAI/);
});
test('Free-tier provider quota does not trigger paid billing or incorrectly claim no credits', () => {
  const notice = aiNotice({code:'AI_FREE_QUOTA_LIMIT'});
  assert.match(notice, /AI responses are currently rate-limited/);
  assert.doesNotMatch(notice, /billing|credits|payment|purchase/);
});
test('Successful requests count against a three-in-five-minute cooldown; failed key/auth calls do not', () => {
  const user = '710000000000000001';
  const base = 1796811000000;
  for (let i=0;i<5;i++) {
    const r=reserveAiRequest(user,base+i*100);
    assert.equal(typeof r.release, 'function', JSON.stringify(r));
    assert.equal(reserveAiRequest(user,base+i*100).code,'AI_MEMBER_BUSY');
    r.release({status:'unavailable',code:'AI_INVALID_API_KEY'});
  }
  for(let i=0;i<3;i++) {
    const r=reserveAiRequest(user,base+1000+i*100);
    assert.equal(typeof r.release, 'function');
    r.release({status:'complete'});
  }
  assert.equal(reserveAiRequest(user,base+1400).code,'AI_MEMBER_COOLDOWN');
  const next=reserveAiRequest(user,base+5*60_000+2500);
  assert.equal(typeof next.release, 'function');
  next.release({status:'complete'});
});
test('A throttled free-tier attempt is counted, but an invalid or blocked answer does not consume allowance', () => {
  const user='710000000000000002', time=1796811000500;
  const r1=reserveAiRequest(user,time);
  r1.release({status:'unavailable',code:'AI_FREE_QUOTA_LIMIT'});
  const r2=reserveAiRequest(user,time+50);
  r2.release({status:'unavailable',code:'AI_SAFETY_BLOCKED'});
  const r3=reserveAiRequest(user,time+100);
  r3.release({status:'complete'});
  const r4=reserveAiRequest(user,time+150);
  assert.equal(typeof r4.release, 'function');
  r4.release({status:'complete'});
  assert.equal(reserveAiRequest(user,time+200).code, 'AI_MEMBER_COOLDOWN');
});
test('Malformed or safety-blocked responses never invent successful AI advice', async () => {
  const r=await askSupportAi('How to trade pets?', {apiKey:KEY,fetchImpl:async()=>new Response(JSON.stringify({
    candidates:[{finishReason:'SAFETY',content:{parts:[]}}]
  }),{status:200})});
  assert.equal(r.code,'AI_SAFETY_BLOCKED');
  assert.match(aiNotice(r), /contact staff/);
});
