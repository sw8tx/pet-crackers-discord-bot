'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const { MessageFlags, MessagePayload, Client, ComponentType }=require('../bot/node_modules/discord.js');
const { LOCALES, TOPIC_NAMES, infoLocale, buildLocalizedInfo, ui }=require('../bot/localized-content.cjs');
const { DATA, term }=require('../bot/ui-terms.cjs');
const { buildInfoReply }=require('../bot/panel-content.cjs');
const { buildSupportHelp, buildSupportModal, buildSupportAiModal }=require('../bot/support-content.cjs');
const { buildServerGuide, buildRolePicker, buildMemberProfile }=require('../bot/member-hub-content.cjs');
const { OFFICIAL_KNOWLEDGE, classifySupportQuestion, handbookReply, handoffReply }=require('../bot/support-knowledge.cjs');
const { askSupportAi, aiNotice }=require('../bot/support-ai.cjs');

const channels={ rules:'200000000000000001',general:'200000000000000002',media:'200000000000000003',
 support:'200000000000000004',codes:'200000000000000005',giveaways:'200000000000000006',
 welcome:'200000000000000007','bug-reports':'200000000000000008',announcements:'200000000000000009'};
const client=new Client({intents:[]});
function text(payload){const all=[];function visit(c){if(c.content)all.push(c.content);for(const x of c.components||[])visit(x); if(c.accessory)visit(c.accessory);}for(const c of payload.components||[])visit(c);return all.join('\n');}
function verifyV2(payload){
 assert.ok(Number(payload.flags)&MessageFlags.IsComponentsV2);
 assert.ok(Number(payload.flags)&MessageFlags.Ephemeral);
 const str=JSON.stringify(payload);assert.ok(str.length<20000);
 const raw=MessagePayload.create({client},JSON.parse(str)).resolveBody().body;
 assert.equal(raw.content,undefined);assert.equal(raw.embeds,undefined);
 assert.ok(raw.components.length>0);
 return raw;
}
test('all 14 languages expose exactly nine informational pages with verified dynamic channel tokens',()=>{
 assert.equal(LOCALES.length,14);
 assert.equal(new Set(LOCALES).size,14);
 assert.equal(TOPIC_NAMES.length,9);
 for(const locale of LOCALES)for(const topic of TOPIC_NAMES){
  const payload=buildLocalizedInfo(topic,{locale,channels});
  const raw=verifyV2(payload);
  const prose=text(raw);
  assert.ok(prose.length>80,locale+'/'+topic);
  assert.doesNotMatch(prose,/\{(?:rules|support|game|codes|welcome|general|media|giveaways|announcements|bug-reports)\}/);
 }
});
test('private welcome, support and member guide use selected locale while English remains backward-compatible',()=>{
 const german=buildInfoReply('rules',{locale:'de',channels});
 assert.match(text(german),/Serverregeln/);
 assert.doesNotMatch(text(german),/No harassment/);
 verifyV2(german);
 const english=buildInfoReply('rules',{channels});
 assert.match(text(english),/Server Rules/);
 assert.match(text(buildSupportHelp({locale:'de',channels})),/Support-Hilfe/);
 assert.match(text(buildServerGuide({locale:'ja',channels})),/サーバー案内/);
 const rolePicker=buildRolePicker({nonce:'a'.repeat(24),locale:'de'});
 assert.match(text(rolePicker),/Rollenauswahl/);
 verifyV2(rolePicker);
});
test('modal field labels and privacy disclosures exist for every language',()=>{
 for(const locale of LOCALES){
  const modal=buildSupportModal({nonce:'a'.repeat(24),kind:'general',locale}).toJSON();
  assert.ok(modal.components.length===3);
  assert.equal(modal.components[0].label,term(locale,'subject'));
  const ai=buildSupportAiModal('a'.repeat(24),locale).toJSON();
  assert.ok(ai.components.length===1);
  assert.ok(ai.components[0].description?.length<=100);
  assert.ok(ai.components[0].description?.includes('Gemini'),locale);
  for(const key of Object.keys(DATA)) assert.notEqual(term(locale,key),key);
 }
});
test('official knowledge is curated and no sensitive ticket fields are copied automatically',()=>{
 assert.match(OFFICIAL_KNOWLEDGE,/15 XP/);
 assert.match(OFFICIAL_KNOWLEDGE,/not yet publicly launched/);
 assert.match(OFFICIAL_KNOWLEDGE,/manually|manual/);
 assert.equal(classifySupportQuestion('How do I hatch pets?').type,'general');
 assert.deepEqual(classifySupportQuestion('When does Pet Crackers launch?'),{type:'faq',category:'launch'});
 assert.deepEqual(classifySupportQuestion('I was banned. Can you unban me?'),{type:'handoff',category:'moderation'});
 assert.match(handbookReply('de','rules'),/Serverregeln/);
 assert.match(handoffReply('de','account'),/Team/);
});
test('FAQ stays in local public copy; account and moderation decisions route to a person without Gemini call',async()=>{
 let calls=0;
 const options={apiKey:'A'.repeat(40),locale:'de',fetchImpl:async()=>{calls++;throw Error('must never send');}};
 const faq=await askSupportAi('Wann startet das Spiel?',options);
 assert.equal(faq.status,'complete');assert.match(faq.text,/Offizielle Links/);
 const handoff=await askSupportAi('I was banned and need an appeal',options);
 assert.equal(handoff.status,'handoff');assert.match(aiNotice(handoff),/Staff review/);
 assert.equal(calls,0);
});
