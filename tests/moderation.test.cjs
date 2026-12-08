'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {PermissionFlagsBits:P}=require('../bot/node_modules/discord.js');
const {makeRecord,startCase,reconcileCase,selectPurgeCandidates,TEN_MINUTES,COMMAND}=require('../bot/moderation.cjs');
const guildId='900000000000000001',botId='900000000000000002',userId='900000000000000003';
const ownerId='900000000000000004',trapId='900000000000000005';
function fixture({administrator=false,dmFails=false,lostBan=false,existing=null}={}){
  let at=1800000000000,ban=existing,saved=[];
  const calls=[],r=makeRecord({author:{id:userId},id:'900000000000000006',channelId:trapId},at);
  const guild={id:guildId,ownerId,roles:{fetch:async()=>new Map([[guildId,{}]])}};
  const m={id:userId,guild,user:{id:userId,bot:false},permissions:{has:()=>administrator},roles:{highest:{}},
    bannable:true,send:async()=>{calls.push('dm');if(dmFails)throw Error('DM blocked');}};
  guild.members={fetch:async()=>m,fetchMe:async()=>({id:botId,permissions:{has:bit=>bit===P.BanMembers},
    roles:{highest:{comparePositionTo:()=>1}}})};
  guild.bans={async fetch(){if(!ban)throw Object.assign(Error('unknown'),{code:10026,status:404});return ban;},
    async create(id,opts){calls.push('ban');assert.equal(id,userId);assert.equal(opts.deleteMessageSeconds,0);
      assert.equal(saved.at(-1).stage,'attempted');ban={user:{id},reason:opts.reason};if(lostBan)throw Error('lost response');},
    async remove(id){assert.equal(id,userId);assert.equal(saved.at(-1).stage,'releasing');calls.push('unban');ban=null;}};
  const save=async()=>saved.push(structuredClone(r)),options={save,clock:()=>at,verifySource:async()=>{}};
  return {guild,r,options,calls,saved,advance:ms=>{at+=ms;},replaceBan:reason=>{ban={user:{id:userId},reason};}};
}
test('DM precedes temporary ban, durable intent precedes PUT, and expiry survives recovery',async()=>{
  const e=fixture({lostBan:true});await startCase(e.guild,botId,e.r,e.options);
  assert.deepEqual(e.calls,['dm','ban']);assert.equal(e.r.stage,'active');assert.equal(e.r.dm,'sent');
  assert.equal(e.r.until-e.r.createdAt,TEN_MINUTES);
  e.advance(TEN_MINUTES-1);await reconcileCase(e.guild,e.r,e.options.save,e.options.clock);
  assert.deepEqual(e.calls,['dm','ban']);e.advance(1);
  await reconcileCase(e.guild,e.r,e.options.save,e.options.clock);
  assert.deepEqual(e.calls,['dm','ban','unban']);assert.equal(e.r.stage,'released');
  await reconcileCase(e.guild,e.r,e.options.save,e.options.clock);assert.equal(e.calls.length,3);
});
test('blocked DMs are recorded without preventing temporary ban',async()=>{
  const e=fixture({dmFails:true});await startCase(e.guild,botId,e.r,e.options);
  assert.equal(e.r.dm,'failed');assert.equal(e.r.stage,'active');assert.deepEqual(e.calls,['dm','ban']);
});
test('never ban administrators or remove a different staff ban',async()=>{
  const a=fixture({administrator:true});
  await assert.rejects(startCase(a.guild,botId,a.r,a.options),{code:'MEMBER_EXEMPT'});assert.deepEqual(a.calls,[]);
  const b=fixture({existing:{user:{id:userId},reason:'Permanent staff ban'}});
  await startCase(b.guild,botId,b.r,b.options);assert.equal(b.r.stage,'external');assert.deepEqual(b.calls,[]);
  const e=fixture();await startCase(e.guild,botId,e.r,e.options);e.replaceBan('Permanent staff ban');e.advance(TEN_MINUTES);
  await reconcileCase(e.guild,e.r,e.options.save,e.options.clock);
  assert.equal(e.r.stage,'external');assert.deepEqual(e.calls,['dm','ban']);
});
test('uncertain ban is not repeated or falsely confirmed',async()=>{
  const e=fixture();e.r.stage='attempted';e.r.until=e.r.createdAt+TEN_MINUTES;
  await reconcileCase(e.guild,e.r,e.options.save,e.options.clock);assert.equal(e.r.stage,'attempted');
  e.advance(TEN_MINUTES);await reconcileCase(e.guild,e.r,e.options.save,e.options.clock);
  assert.equal(e.r.stage,'failed');assert.deepEqual(e.calls,[]);
});
test('purge protects pinned posts, own bot panels and old posts, limits amount',()=>{
  const at=1800000000000;
  const msg=(n,opts={})=>({id:String(900000000000000000n+BigInt(n)),author:{id:userId},createdTimestamp:at-1000,...opts});
  const a=msg(10),b=msg(11),own=msg(12,{author:{id:botId}}),pinned=msg(13,{pinned:true}),old=msg(14,{createdTimestamp:at-15*86400000});
  assert.deepEqual(selectPurgeCandidates([a,b,own,pinned,old],2,botId,at),[b,a]);
  assert.deepEqual(selectPurgeCandidates([a,b],1,botId,at),[b]);
  assert.throws(()=>selectPurgeCandidates([a],101,botId,at),{code:'INVALID_AMOUNT'});
  assert.equal(COMMAND.defaultMemberPermissions,P.Administrator);assert.equal(COMMAND.options[0].maxValue,100);
});
