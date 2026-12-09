'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { ENDPOINT, MODEL, askSupportAi, classifyApiFailure, reserveAiRequest, aiNotice } = require('../bot/support-ai.cjs');

const KEY = 'sk-' + 'S'.repeat(32);
function apiError(status, code, type = 'insufficient_quota') {
  return new Response(JSON.stringify({ error: {
    code, type, message: 'SECRET_ACCOUNT_DETAILS_MUST_NOT_LEAK'
  } }), { status, headers: { 'content-type': 'application/json' } });
}
async function request(code, status = 429, type) {
  return askSupportAi('How can I earn more coins?', { apiKey: KEY,
    fetchImpl: async (url, opts) => {
      assert.equal(url, ENDPOINT);
      assert.match(opts.headers.Authorization, /^Bearer sk-/);
      assert.equal(JSON.parse(opts.body).model, MODEL);
      assert.equal(JSON.parse(opts.body).store, false);
      return apiError(status, code, type);
    } });
}
test('real API 429 quota codes identify billable issues rather than a temporary rate limit', async () => {
  const cases = [
    ['credit_balance_exhausted', 'AI_CREDITS_EXHAUSTED'],
    ['insufficient_quota', 'AI_BILLING_ISSUE'],
    ['organization_spend_limit_exceeded', 'AI_ORGANIZATION_SPEND_LIMIT'],
    ['project_spend_limit_exceeded', 'AI_PROJECT_SPEND_LIMIT'],
    ['api_key_spend_limit_exceeded', 'AI_KEY_SPEND_LIMIT'],
    ['organization_usage_limit_exceeded', 'AI_ORGANIZATION_USAGE_LIMIT'],
  ];
  for (const [provider, expected] of cases) {
    const result = await request(provider);
    assert.deepEqual(result, { status: 'unavailable', code: expected }, provider);
    const notice = aiNotice(result);
    assert.ok(notice.length > 40);
    assert.doesNotMatch(notice, /SECRET_ACCOUNT_DETAILS_MUST_NOT_LEAK/);
    assert.doesNotMatch(notice, /temporarily limited/i);
  }
});
test('genuine OpenAI rate limits and local user cooldowns are distinct', async () => {
  assert.equal((await request('rate_limit_exceeded', 429, 'rate_limit_error')).code, 'AI_PROVIDER_RATE_LIMITED');
  assert.match(aiNotice({code:'AI_PROVIDER_RATE_LIMITED'}), /rate-limit/i);
  assert.match(aiNotice({code:'AI_MEMBER_COOLDOWN'}), /3 AI questions in 5 minutes/);
  assert.match(aiNotice({code:'AI_SERVER_BUSY'}), /busy/);
});
test('unknown HTTP 429 never pretends that the provider confirmed a rate limit', async () => {
  const noDetails = await askSupportAi('Question about pets', {
    apiKey: KEY,
    fetchImpl: async () => new Response('unrelated response', { status: 429 }),
  });
  assert.equal(noDetails.code, 'AI_429_UNCLASSIFIED');
  assert.match(aiNotice(noDetails), /rate or billing limit/);
});
test('authentication errors have actionable but privacy-safe notices', async () => {
  assert.equal((await request('anything', 401)).code, 'AI_INVALID_API_KEY');
  assert.equal((await request('anything', 403)).code, 'AI_API_ACCESS_DENIED');
  assert.doesNotMatch(aiNotice({code: 'AI_INVALID_API_KEY'}), /SECRET_ACCOUNT_DETAILS_MUST_NOT_LEAK/);
});
test('only an explicitly typed question is sent; no ticket, Discord ID, or attachments are transmitted', async () => {
  const result = await askSupportAi('  How do I hatch pets?  ', {
    apiKey: KEY,
    fetchImpl: async (url, init) => {
      assert.equal(url, ENDPOINT);
      const body = JSON.parse(init.body);
      assert.equal(body.store, false);
      assert.equal(body.input, 'How do I hatch pets?');
      assert.deepEqual(Object.keys(body).sort(), ['input','instructions','max_output_tokens','model','store'].sort());
      return new Response(JSON.stringify({ status: 'completed', output: [
        { type: 'message', content: [{ type: 'output_text', text: 'Pets will be available when the game launches.' }] },
      ] }), {status:200});
    },
  });
  assert.equal(result.status, 'complete');
  assert.match(aiNotice(result), /Automatic suggestion/);
});
test('real successful requests use three slots, but failed billing/config calls refund a reserved slot', () => {
  const user = '710000000000000001';
  const base = 1796811000000;
  for (let i=0;i<5;i++) {
    const r=reserveAiRequest(user,base+i*100);
    assert.equal(typeof r.release, 'function', JSON.stringify(r));
    assert.equal(reserveAiRequest(user,base+i*100).code, 'AI_MEMBER_BUSY');
    r.release({status:'unavailable',code:'AI_CREDITS_EXHAUSTED'});
    r.release({status:'complete'});
  }
  for(let i=0;i<3;i++) {
    const r=reserveAiRequest(user,base+1000+i*100);
    assert.equal(typeof r.release,'function');
    r.release({status:'complete'});
  }
  assert.equal(reserveAiRequest(user,base+1400).code,'AI_MEMBER_COOLDOWN');
  const r=reserveAiRequest(user,base+WINDOW_PLUS);
  assert.equal(typeof r.release,'function');
  r.release({status:'complete'});
});
const WINDOW_PLUS = 5 * 60_000 + 2500;
