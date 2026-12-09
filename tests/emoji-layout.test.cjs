'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {Client,MessageFlags,MessagePayload}=require('../bot/node_modules/discord.js');
const {LOCALES,TOPIC_NAMES,TOPIC_LINE_EMOJI,decorateTopicBody,buildLocalizedInfo}=require('../bot/localized-content.cjs');
const {TOPICS,buildInfoReply}=require('../bot/panel-content.cjs');
const {CODE_IDS,buildGameCodeGuide,buildGameCodeHistory,buildActiveGameCodes,buildGameCodeCard}=require('../bot/game-code-content.cjs');
const {buildGiveawayHistory}=require('../bot/giveaway-content.cjs');
const {buildMySuggestions}=require('../bot/suggestion-content.cjs');
const {buildServerGuide}=require('../bot/member-hub-content.cjs');

const channels={rules:'200000000000000001',general:'200000000000000002',media:'200000000000000003',support:'200000000000000004',
welcome:'200000000000000005',announcements:'200000000000000006',codes:'200000000000000007',
giveaways:'200000000000000008','bug-reports':'200000000000000009'};
const client=new Client({intents:[]});
function contents(payload){
 const lines=[];function visit(c){if(typeof c?.content==='string')lines.push(c.content);
 for(const child of c?.components||[])visit(child);if(c?.accessory)visit(c.accessory);}
 for(const c of payload?.components||[])visit(c);return lines.join('\n');
}
function validate(payload,ephemeral=true){
 assert.ok(Number(payload.flags)&MessageFlags.IsComponentsV2);
 if(ephemeral)assert.ok(Number(payload.flags)&MessageFlags.Ephemeral);
 assert.equal(payload.content,undefined);assert.equal(payload.embeds,undefined);
 const body=MessagePayload.create({client},JSON.parse(JSON.stringify(payload))).resolveBody().body;
 assert.ok(body.components.length>0);assert.equal(body.content,undefined);assert.equal(body.embeds,undefined);
}
test('all 14 languages show topic-specific emoji on nine official pages',()=>{
 assert.equal(LOCALES.length,14);assert.equal(TOPIC_NAMES.length,9);assert.equal(TOPIC_LINE_EMOJI.length,9);
 for(const locale of LOCALES)for(let i=0;i<TOPIC_NAMES.length;i++){
  const topic=TOPIC_NAMES[i];const payload=buildLocalizedInfo(topic,{locale,channels});
  validate(payload);const body=contents(payload);
  for(const emoji of TOPIC_LINE_EMOJI[i])assert.ok(body.includes(emoji),locale+'/'+topic+' missing '+emoji);
  assert.doesNotMatch(body,/\{(?:rules|general|media|welcome|codes|support|giveaways|announcements|bug-reports|game)\}/);
 }
});
test('static emoji decoration rejects unknown topics and preserves reference prose',()=>{
 const decorated=decorateTopicBody('codes','One\nTwo\nThree');
 assert.match(decorated,/🎟️  One/);assert.match(decorated,/⏳  Two/);assert.match(decorated,/🎮  Three/);
 assert.throws(()=>decorateTopicBody('invalid','data'));
 assert.throws(()=>decorateTopicBody('codes',null));
});
test('English rules, boosters, levels, creator, codes and giveaways remain V2 with icons',()=>{
 for(const topic of ['rules','boosters','levels','creator','codes','giveaways']){
  const payload=buildInfoReply(topic,{channels});validate(payload);
  assert.ok(/[🎁⭐👑💜📖🎟️]/u.test(contents(payload)),topic);
 }
 assert.ok(TOPICS.includes('visit_game'));
});
test('game code archive, listing and guide show icons without altering code case',()=>{
 const archived=buildGameCodeHistory({records:[],filter:'archive'});
 validate(archived);assert.match(contents(archived),/📦 No archived code listings/);
 const active=buildGameCodeHistory({records:[],filter:'active'});
 validate(active);assert.match(contents(active),/📭 No active codes/);
 const record={code:'Gift_Code-1',nonce:'a'.repeat(24),hostId:'300000000000000001',
  guildId:'100000000000000001',channelId:'200000000000000001',messageId:'400000000000000001',
  createdAt:Date.now(),expiresAt:null,reward:'Only published by staff',
  status:'withdrawn',withdrawReason:'Code retired',historyAvailability:'visible',historyExpired:false};
 const page=buildGameCodeHistory({records:[record],filter:'archive'});
 validate(page);assert.ok(contents(page).includes('🎟️ '+String.fromCharCode(96)+'Gift_Code-1'+String.fromCharCode(96)));
 assert.match(contents(page),/🎁 Only published by staff/);
 assert.match(contents(page),/🔗 \[Open original listing\]/);
 const card=buildGameCodeCard({code:record});validate(card,false);
 assert.match(contents(card),/🎁 \*\*Reward:\*\*/);
 assert.match(contents(card),/📝 \*\*Withdrawal reason:\*\*/);
 validate(buildGameCodeGuide());validate(buildActiveGameCodes([]));
 assert.equal(CODE_IDS.active,'pc:codes:active');
 assert.equal(CODE_IDS.help,'pc:codes:help');
});
test('empty reward/suggestion states and numbered member guide have icons',()=>{
 const rewards=buildGiveawayHistory({records:[],filter:'results'});validate(rewards);
 assert.match(contents(rewards),/🏆 No completed giveaways/);
 assert.match(contents(buildMySuggestions([])),/💭 You have not submitted an idea/);
 const guide=buildServerGuide({channels});validate(guide);
 const body=contents(guide);
 assert.match(body,/📖 1\. Read/);assert.match(body,/✅ 2\. In/);
 assert.match(body,/🎛️ 3\. Use/);assert.match(body,/🏆 4\. Open/);
});
