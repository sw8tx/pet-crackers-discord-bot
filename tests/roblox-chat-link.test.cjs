'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  CHAT_CODE_TTL_MS, installChatSchema, issueChatCode,
  normalizeChatLinkPayload, normalizeLinkStatusPayload, linkedRoblox, redeemChatCode,
} = require('../bot/roblox-chat-link.cjs');
const { openVipDatabase } = require('../bot/roblox-vip.cjs');

const DISCORD_A='123456789012345679';
const DISCORD_B='123456789012345680';
const GAME='80001';
const USER='987654321';
const NOW=Date.parse('2026-12-10T18:00:00Z');
const EVENT_1='11111111-2222-4333-8444-555555555555';
const EVENT_2='22222222-2222-4333-8444-555555555555';
function dbForTest(t) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'pet-crackers-chat-test-'));
  const db=openVipDatabase(path.join(dir,'bridge.sqlite'));
  t.after(()=>{ db.close(); fs.rmSync(dir,{recursive:true,force:true}); });
  return db;
}
function claim(code, overrides={}) {
  return {userId:Number(USER),username:'Sparkle',universeId:Number(GAME),
    code, observedAt:NOW,eventId:EVENT_1,...overrides};
}
function normalized(code, overrides={}) {
  return normalizeChatLinkPayload(claim(code,overrides),GAME,NOW);
}
function queue(db,discordId,at){
  db.prepare('INSERT INTO vip_role_outbox(discord_user_id,revision,queued_at) VALUES(?,1,?)').run(discordId,at);
}
test('legacy SQLite schema remains readable and new chat link schema is additive',t=>{
  const db=dbForTest(t);
  installChatSchema(db);
  assert.ok(db.prepare("SELECT name FROM sqlite_master WHERE name='link_codes'").get());
  assert.ok(db.prepare("SELECT name FROM sqlite_master WHERE name='chat_link_codes'").get());
  assert.ok(db.prepare("SELECT name FROM sqlite_master WHERE name='chat_link_receipts'").get());
});
test('code is unpredictable-length 80-bit hex, one-time and 15 minutes',t=>{
  const db=dbForTest(t);
  const a=issueChatCode(db,DISCORD_A,NOW,()=>Buffer.alloc(10,0x2a));
  assert.equal(a.code,'2A'.repeat(10));
  assert.equal(a.expiresAt,NOW+CHAT_CODE_TTL_MS);
  assert.equal(db.prepare('SELECT code_hash FROM chat_link_codes').get().code_hash.length,64);
  const b=issueChatCode(db,DISCORD_A,NOW+1000,()=>Buffer.alloc(10,0x7f));
  assert.notEqual(a.code,b.code);
  assert.equal(db.prepare('SELECT count(*) n FROM chat_link_codes').get().n,1);
  assert.throws(()=>redeemChatCode(db,normalized(a.code),NOW+2000,queue),e=>e.code==='LINK_CODE_INVALID');
});
test('chat requests reject client VIP claims, foreign universe, malformed username, user or events',()=>{
  const valid='AB'.repeat(10);
  assert.equal(normalized(valid).code,valid);
  for(const overrides of [
    {isVip:true},{universeId:9999},{userId:0},{username:'Bad Name'},
    {observedAt:NOW-3600001},{eventId:'not-a-guid'},{code:'invalid'},
  ])assert.throws(()=>normalized(valid,overrides),e=>e.code==='LINK_PAYLOAD_INVALID');
  assert.equal(normalizeLinkStatusPayload({userId:Number(USER),universeId:Number(GAME)},GAME),USER);
  assert.throws(()=>normalizeLinkStatusPayload({userId:Number(USER),universeId:Number(GAME),isVip:true},GAME));
});
test('only authenticated Roblox identity can consume matching unexpired Discord code',t=>{
  const db=dbForTest(t);
  const code=issueChatCode(db,DISCORD_A,NOW,()=>Buffer.alloc(10,0xaa)).code;
  const before=normalized(code);
  const saved=redeemChatCode(db,before,NOW+1000,queue);
  assert.deepEqual(saved,{status:'linked',discordId:DISCORD_A});
  assert.equal(linkedRoblox(db,USER),true);
  assert.equal(db.prepare('SELECT roblox_username FROM roblox_links WHERE discord_user_id=?').get(DISCORD_A).roblox_username,'Sparkle');
  assert.equal(db.prepare('SELECT count(*) n FROM chat_link_codes').get().n,0);
  assert.equal(db.prepare('SELECT count(*) n FROM vip_role_outbox').get().n,1);
  assert.deepEqual(redeemChatCode(db,before,NOW+2000,queue),{status:'duplicate',discordId:DISCORD_A});
  assert.throws(()=>redeemChatCode(db,{...before,eventId:EVENT_2},NOW+2000,queue),e=>e.code==='LINK_CODE_INVALID');
});
test('expiry, replay tampering and unlink never grant or recreate a link',t=>{
  const db=dbForTest(t);
  const code=issueChatCode(db,DISCORD_A,NOW,()=>Buffer.alloc(10,0xab)).code;
  assert.throws(()=>redeemChatCode(db,normalized(code),NOW+CHAT_CODE_TTL_MS,queue),e=>e.code==='LINK_CODE_INVALID');
  const later=issueChatCode(db,DISCORD_A,NOW,()=>Buffer.alloc(10,0xbc)).code;
  const request=normalized(later);
  redeemChatCode(db,request,NOW+1,queue);
  assert.throws(()=>redeemChatCode(db,{...request,username:'DifferentName'},NOW+2,queue),e=>e.code==='LINK_EVENT_REPLAY');
  db.prepare('DELETE FROM roblox_links WHERE discord_user_id=?').run(DISCORD_A);
  assert.throws(()=>redeemChatCode(db,request,NOW+3,queue),e=>e.code==='LINK_REVOKED');
  assert.equal(linkedRoblox(db,USER),false);
});
test('Roblox account and Discord account remain one-to-one, even with separate valid codes',t=>{
  const db=dbForTest(t);
  const first=issueChatCode(db,DISCORD_A,NOW,()=>Buffer.alloc(10,0x51)).code;
  const second=issueChatCode(db,DISCORD_B,NOW,()=>Buffer.alloc(10,0x52)).code;
  redeemChatCode(db,normalized(first),NOW+100,queue);
  assert.throws(()=>redeemChatCode(db,normalized(second,{eventId:EVENT_2}),NOW+200,queue),
    e=>e.code==='LINK_ALREADY_CONNECTED');
  assert.equal(db.prepare('SELECT count(*) n FROM roblox_links').get().n,1);
});
test('old gamepass observation is cleared on new chat link: link code is never VIP proof',t=>{
  const db=dbForTest(t);
  db.prepare("INSERT INTO vip_status(roblox_user_id,is_vip,source,gamepass_id,universe_id,observed_at,event_id,received_at) VALUES(?,1,'gamepass','90001',?,?,?,?)")
    .run(USER,GAME,NOW-1000,EVENT_2,NOW-1000);
  const code=issueChatCode(db,DISCORD_A,NOW,()=>Buffer.alloc(10,0x71)).code;
  redeemChatCode(db,normalized(code),NOW+1,queue);
  assert.equal(db.prepare('SELECT count(*) n FROM vip_status WHERE roblox_user_id=?').get(USER).n,0);
});
