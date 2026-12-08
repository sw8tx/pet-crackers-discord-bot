'use strict';

// Temporary bans, scoped to the saved guild. An exact durable case reason
// is the ownership proof for automatic release, never a user's ID alone.
const path = require('node:path');
const crypto = require('node:crypto');
const { ApplicationCommandType, ApplicationCommandOptionType, MessageFlags, MessageType,
  PermissionFlagsBits: P } = require('discord.js');
const { dataDirectory, loadLayout, getPublicChannel, readJson, writeJson, lock,
  problem, snowflake, nonce, object, now } = require('./community-core.cjs');
const { getGuardModerationContext } = require('./server-guard.cjs');
const { assertCurrentAdministrator } = require('./admin-authority.cjs');
const TEN_MINUTES = 600000, STALE = 120000, FOURTEEN_DAYS = 14 * 86400000, MAX_CASES = 1000;
const COMMAND = Object.freeze({ name: 'purge', type: ApplicationCommandType.ChatInput,
  description: 'Delete recent unpinned messages in this channel.',
  defaultMemberPermissions: P.Administrator, nsfw: false,
  options: [{ name: 'amount', description: 'Number of messages to delete (1-100).',
    type: ApplicationCommandOptionType.Integer, required: true, minValue: 1, maxValue: 100 }] });
const ACTIVE = new Set(['queued','attempted','active','releasing']);
const FINAL = new Set(['released','failed','external','cancelled']);
const DMS = new Set(['pending','attempted','sent','failed','unknown']);
const mentions = { parse: [], repliedUser: false };
const statePath = dir => path.join(dir,'moderation-state.json');
const time = t => Number.isSafeInteger(t) && t >= 0 && t <= 8640000000000000;
const nullableId = id => id === null || snowflake(id);
const caseReason = r => 'Pet Crackers automatic honeypot case ' + r.nonce;
const rejected = e => [400,401,403,404,405,413,415,422,429].includes(e?.status);
function code(e) {
  if (Number(e?.code) === 50013 || e?.status === 403) return 'MISSING_PERMISSIONS';
  return typeof e?.code === 'string' && /^[A-Z_]{1,60}$/.test(e.code) ? e.code : 'MODERATION_PENDING';
}
function validateState(s, ctx) {
  if (!object(s) || s.schema !== 1 || s.guildId !== ctx.guild.id || s.botId !== ctx.botId ||
      !nullableId(s.commandId) || !object(s.cases) || Object.keys(s.cases).length > MAX_CASES)
    throw problem('MODERATION_STATE_INVALID');
  for (const [id,r] of Object.entries(s.cases)) {
    if (!snowflake(id) || !object(r) || r.userId !== id || !nonce(r.nonce) || !snowflake(r.trapId) ||
        !snowflake(r.messageId) || !time(r.createdAt) || (!ACTIVE.has(r.stage) && !FINAL.has(r.stage)) ||
        !DMS.has(r.dm) || (r.checkedAt !== null && !time(r.checkedAt)) || (r.until !== null && (!time(r.until) || r.until < r.createdAt ||
          r.until > r.createdAt + STALE + TEN_MINUTES + 5000)) ||
        (['attempted','active','releasing','released'].includes(r.stage) && r.until === null) ||
        (r.stage === 'queued' && r.until !== null) || !nullableId(r.logId) ||
        typeof r.logAttempted !== 'boolean' || (r.logId && !r.logAttempted) ||
        (r.logKey !== null && (typeof r.logKey !== 'string' || r.logKey.length > 200)) ||
        (r.error !== null && (typeof r.error !== 'string' || !/^[A-Z_]{1,60}$/.test(r.error))))
      throw problem('MODERATION_STATE_INVALID');
  }
  return s;
}
async function loadState(dir,ctx,create=true) {
  let s=await readJson(statePath(dir),2*1024*1024);
  if (!s && create) {
    s={schema:1,guildId:ctx.guild.id,botId:ctx.botId,commandId:null,cases:{}};
    await writeJson(statePath(dir),s);
  }
  return s ? validateState(s,ctx) : null;
}
async function currentBan(guild,id) {
  try {
    const b=await guild.bans.fetch({user:id,force:true,cache:false});
    if (!b || b.user?.id !== id) throw problem('BAN_STATE_UNCERTAIN');
    return b;
  } catch(e) {
    if (Number(e?.code)===10026 && (e.status===undefined || e.status===404)) return null;
    throw e;
  }
}
async function fetchHuman(guild,id) {
  let m;
  try { m=await guild.members.fetch({user:id,force:true,cache:false}); }
  catch(e) { if(Number(e?.code)===10007) throw problem('MEMBER_NOT_PRESENT'); throw e; }
  if (!m || m.id!==id || m.guild?.id!==guild.id || m.user?.id!==id ||
      m.user.bot!==false || typeof m.permissions?.has!=='function') throw problem('MEMBER_STATE_UNCERTAIN');
  return m;
}
async function eligibleMember(guild,botId,id) {
  // Refresh role definitions before using the member's permission getter.
  const roles=await guild.roles.fetch();
  if(!roles||typeof roles.has!=='function'||!roles.has(guild.id))throw problem('ROLE_STATE_UNCERTAIN');
  const m=await fetchHuman(guild,id);
  if(id===guild.ownerId || id===botId || m.permissions.has(P.Administrator)) throw problem('MEMBER_EXEMPT');
  const bot=await guild.members.fetchMe({force:true});
  if(bot?.id!==botId || !bot.permissions?.has(P.BanMembers)) throw problem('MISSING_PERMISSIONS');
  if(m.bannable!==true || !bot.roles?.highest || !m.roles?.highest ||
     bot.roles.highest.comparePositionTo(m.roles.highest)<=0) throw problem('ROLE_HIERARCHY');
  return m;
}
function makeRecord(message,at) {
  return {nonce:crypto.randomBytes(12).toString('hex'),userId:message.author.id,messageId:message.id,
    trapId:message.channelId,createdAt:at,until:null,stage:'queued',dm:'pending',logId:null,
    logAttempted:false,logKey:null,error:null,checkedAt:null};
}
const logKey=r=>[r.stage,r.dm,r.until,r.error].join('|');
function caseText(ctx,r) {
  const stages={queued:'Checking eligibility',attempted:'Ban requested; confirmation pending',
    active:'Removed from server; temporary ban confirmed',releasing:'Expiry reached; release pending',
    released:'Ban no longer present; rejoin permitted by this case',failed:'No confirmed ban from this case',
    external:'Different ban exists; left unchanged',cancelled:'No new ban applied'};
  const dms={pending:'Not yet attempted',attempted:'Delivery unconfirmed',sent:'Sent',
    failed:'Could not deliver (for example, DMs disabled)',unknown:'Delivery could not be confirmed'};
  return '## 🛡️ Honeypot · Automatic Safety Action\n**Member:** <@'+r.userId+'>\n**Status:** '+stages[r.stage]+
    '\n**DM:** '+dms[r.dm]+'\n**Detected:** <t:'+Math.floor(r.createdAt/1000)+':f>\n'+
    (r.until===null?'':'**Scheduled release:** <t:'+Math.ceil(r.until/1000)+':f>\n')+
    (r.error?'**Last check:** '+r.error+'\n':'')+
    '[Original post](https://discord.com/channels/'+ctx.guild.id+'/'+r.trapId+'/'+r.messageId+')\n'+
    '-# Case: '+r.nonce+' · Metadata only; original message text is not copied.';
}
function ownedLog(m,ctx,log,marker) {
  return m && snowflake(m.id) && m.author?.id===ctx.botId && m.guildId===ctx.guild.id &&
    m.channelId===log.id && !m.webhookId && typeof m.content==='string' && m.content.includes(marker);
}
async function updateCaseLog(client,dir,ctx,r,save) {
  if(r.logId && r.logKey===logKey(r)) return;
  let guard=await getGuardModerationContext(client,{dataDir:dir});
  if(guard.guild.id!==ctx.guild.id || guard.botId!==ctx.botId || guard.trap.id!==r.trapId)
    throw problem('GUILD_BINDING_CONFLICT');
  const log=guard.log, marker='Case: '+r.nonce+' ·', content=caseText(ctx,r);
  if(!r.logId && r.logAttempted) {
    const recent=await log.messages.fetch({limit:100,cache:false});
    const matches=[...recent.values()].filter(m=>ownedLog(m,ctx,log,marker));
    if(matches.length!==1) throw problem('AUDIT_DELIVERY_UNCERTAIN');
    r.logId=matches[0].id; await save();
  }
  if(!r.logId) {
    r.logAttempted=true; await save();
    let began=false;
    try {
      guard=await getGuardModerationContext(client,{dataDir:dir});
      if(guard.log.id!==log.id || guard.trap.id!==r.trapId || guard.guild.id!==ctx.guild.id)
        throw problem('GUILD_BINDING_CONFLICT');
      began=true;
      const m=await guard.log.send({content,allowedMentions:mentions,nonce:r.nonce,enforceNonce:true});
      if(!ownedLog(m,ctx,log,marker)) throw problem('AUDIT_DELIVERY_UNCERTAIN');
      r.logId=m.id; r.logKey=logKey(r); await save(); return;
    } catch(e) {
      if(!began || rejected(e)) {r.logAttempted=false;await save();}
      throw e;
    }
  }
  const m=await log.messages.fetch({message:r.logId,force:true,cache:false});
  if(!ownedLog(m,ctx,log,marker) || m.id!==r.logId) throw problem('AUDIT_DELIVERY_UNCERTAIN');
  guard=await getGuardModerationContext(client,{dataDir:dir});
  if(guard.log.id!==log.id || guard.guild.id!==ctx.guild.id) throw problem('GUILD_BINDING_CONFLICT');
  if(m.content!==content) {
    const edited=await m.edit({content,allowedMentions:mentions});
    if(!ownedLog(edited,ctx,log,marker)||edited.id!==r.logId) throw problem('AUDIT_DELIVERY_UNCERTAIN');
  }
  r.logKey=logKey(r); await save();
}
// A failed log edit must never prevent an already-owned ban from expiring.
async function reconcileCase(guild,r,save,clock=Date.now) {
  if(!['attempted','active','releasing'].includes(r.stage))return;
  let b=await currentBan(guild,r.userId);
  if(!b) {
    if(r.stage==='active'||r.stage==='releasing'){r.stage='released';r.error=null;await save();}
    else if(clock()>=r.until){r.stage='failed';r.error='BAN_NOT_CONFIRMED';await save();}
    return;
  }
  if(b.reason!==caseReason(r)){r.stage='external';r.error=null;await save();return;}
  if(r.stage==='attempted'){r.stage='active';r.error=null;await save();}
  if(clock()<r.until)return;
  r.stage='releasing';await save();
  b=await currentBan(guild,r.userId);
  if(!b){r.stage='released';r.error=null;await save();return;}
  if(b.reason!==caseReason(r)){r.stage='external';r.error=null;await save();return;}
  let failure;
  try{await guild.bans.remove(r.userId,'Pet Crackers: scheduled 10-minute honeypot ban expired');}
  catch(e){failure=e;}
  b=await currentBan(guild,r.userId);
  if(!b){r.stage='released';r.error=null;await save();return;}
  if(b.reason!==caseReason(r)){r.stage='external';r.error=null;await save();return;}
  throw failure||problem('BAN_RELEASE_PENDING');
}
async function startCase(guild,botId,r,{save,verifySource,clock=Date.now}) {
  if(r.stage!=='queued')return;
  const expired=()=>clock()>r.createdAt+STALE;
  if(expired()){r.stage='cancelled';r.error='REQUEST_EXPIRED';await save();return;}
  const m=await eligibleMember(guild,botId,r.userId);
  if(await currentBan(guild,r.userId)){r.stage='external';await save();return;}
  if(r.dm==='pending'){
    r.dm='attempted';await save();
    try{
      await m.send({content:'You posted in the clearly marked **#do-not-interact** channel on Pet Crackers. You are being removed from the server and cannot rejoin for 10 minutes. After the temporary restriction expires, you may join again using a valid invite. Please use the regular community channels next time.',allowedMentions:mentions});
      r.dm='sent';
    }catch{r.dm='failed';}
    await save();
  }else if(r.dm==='attempted'){r.dm='unknown';await save();}
  await verifySource();
  await eligibleMember(guild,botId,r.userId);
  if(await currentBan(guild,r.userId)){r.stage='external';await save();return;}
  if(expired()){r.stage='cancelled';r.error='REQUEST_EXPIRED';await save();return;}
  r.until=clock()+TEN_MINUTES;r.stage='attempted';await save();
  try{
    await verifySource();await eligibleMember(guild,botId,r.userId);
    if(await currentBan(guild,r.userId)){r.stage='external';await save();return;}
  }catch(e){r.stage='failed';r.error=code(e);await save();return;}
  if(expired()){r.stage='cancelled';r.error='REQUEST_EXPIRED';await save();return;}
  try{await guild.bans.create(r.userId,{reason:caseReason(r),deleteMessageSeconds:0});}
  catch(e){
    if(rejected(e)){
      const b=await currentBan(guild,r.userId);
      if(!b){r.stage='failed';r.error=code(e);await save();return;}
      if(b.reason!==caseReason(r)){r.stage='external';await save();return;}
    }else{r.error=code(e);await save();}
  }
  await reconcileCase(guild,r,save,clock);
}
async function checkCase(client,dir,ctx,s,r,options){
  const save=()=>writeJson(statePath(dir),s),clock=()=>now(options);
  let ok=true;
  try{
    if(r.stage==='queued'){
      if(clock()>r.createdAt+STALE){r.stage='cancelled';r.error='REQUEST_EXPIRED';await save();}
      else{
        await updateCaseLog(client,dir,ctx,r,save);
        await startCase(ctx.guild,ctx.botId,r,{save,clock,verifySource:async()=>{
          const g=await getGuardModerationContext(client,{dataDir:dir});
          if(g.guild.id!==ctx.guild.id||g.botId!==ctx.botId||g.trap.id!==r.trapId)
            throw problem('GUILD_BINDING_CONFLICT');
        }});
      }
    }else if(ACTIVE.has(r.stage))await reconcileCase(ctx.guild,r,save,clock);
  }catch(e){
    const c=code(e);
    if(r.stage==='queued'&&(['MEMBER_EXEMPT','MEMBER_NOT_PRESENT','ROLE_HIERARCHY','MISSING_PERMISSIONS'].includes(c)||
       clock()>r.createdAt+STALE))r.stage='cancelled';
    r.error=c;await save();ok=false;
  }
  // Save the last check before the optional audit edit. This also rotates
  // cases that keep failing, so an unavailable log cannot starve expiry work.
  r.checkedAt=clock();await save();
  try{await updateCaseLog(client,dir,ctx,r,save);}catch{ok=false;}
  return ok;
}
async function handleAutomaticHoneypot(message,options={}){
  if(!message||!snowflake(message.id)||!snowflake(message.guildId)||!snowflake(message.channelId)||
     !snowflake(message.author?.id)||message.author.bot!==false||message.webhookId||message.system||
     message.partial||![MessageType.Default,MessageType.Reply].includes(message.type))return false;
  const at=now(options),dir=dataDirectory(options);
  if(!time(message.createdTimestamp)||message.createdTimestamp<at-STALE||message.createdTimestamp>at+5000)return false;
  try{
    const guard=await readJson(path.join(dir,'server-guard.json'),8*1024*1024);
    if(!guard||message.guildId!==guard.guildId||message.channelId!==guard.channels?.trap||
       !time(guard.activatedAt)||message.createdTimestamp<guard.activatedAt)return false;
    return await lock(dir+':automatic-moderation',async()=>{
      const ctx=await getGuardModerationContext(message.client,{dataDir:dir});
      if(ctx.guild.id!==message.guildId||ctx.trap.id!==message.channelId)return false;
      const s=await loadState(dir,ctx),previous=s.cases[message.author.id];
      if(previous&&(ACTIVE.has(previous.stage)||BigInt(message.id)<=BigInt(previous.messageId)))return{handled:true};
      const member=await fetchHuman(ctx.guild,message.author.id);
      if(member.id===ctx.guild.ownerId||member.id===ctx.botId||member.permissions.has(P.Administrator))return false;
      if(previous&&previous.logKey!==logKey(previous))
        await updateCaseLog(message.client,dir,ctx,previous,()=>writeJson(statePath(dir),s));
      if(!previous&&Object.keys(s.cases).length>=MAX_CASES){
        const oldest=Object.values(s.cases).filter(r=>FINAL.has(r.stage)&&r.logId&&r.logKey===logKey(r))
          .sort((a,b)=>a.createdAt-b.createdAt)[0];
        if(!oldest)throw problem('MODERATION_CAPACITY');
        delete s.cases[oldest.userId];
      }
      const r=makeRecord(message,at);s.cases[r.userId]=r;await writeJson(statePath(dir),s);
      const ok=await checkCase(message.client,dir,ctx,s,r,options);
      return{handled:true,logged:!!r.logId,...(ok?{}:{code:r.error||'AUDIT_PENDING'})};
    });
  }catch(e){return{handled:true,logged:false,code:code(e)};}
}
function commandMatches(c,ctx){
  const o=c?.options?.[0];
  return snowflake(c?.id)&&c.applicationId===ctx.botId&&c.guildId===ctx.guild.id&&c.name===COMMAND.name&&
    c.type===COMMAND.type&&c.description===COMMAND.description&&c.defaultMemberPermissions?.bitfield===P.Administrator&&
    (c.nsfw??false)===false&&c.options.length===1&&o?.name==='amount'&&o.type===ApplicationCommandOptionType.Integer&&
    o.required===true&&o.minValue===1&&o.maxValue===100;
}
async function registerPurge(ctx,s,save){
  if(s.commandId)return;
  const all=await ctx.guild.commands.fetch();
  if(!all||typeof all.values!=='function')throw problem('COMMAND_STATE_UNCERTAIN');
  const matches=[...all.values()].filter(c=>c.name===COMMAND.name);
  if(matches.length>1||(matches.length&&!commandMatches(matches[0],ctx)))throw problem('COMMAND_NAME_CONFLICT');
  const c=matches[0]||await ctx.guild.commands.create(COMMAND);
  if(!commandMatches(c,ctx))throw problem('COMMAND_STATE_UNCERTAIN');
  s.commandId=c.id;await save();
}
async function provisionModeration(client,options={}){
  const dir=dataDirectory(options);
  return lock(dir+':automatic-moderation',async()=>{
    const result={status:'pending'};
    try{
      const ctx=await loadLayout(client,dir),s=await loadState(dir,ctx),at=now(options);
      const priority=r=>r.stage==='releasing'||(['active','attempted'].includes(r.stage)&&r.until<=at)?0:
        r.stage==='attempted'?1:r.stage==='queued'?2:3;
      const work=Object.values(s.cases).filter(r=>r.stage==='queued'||r.stage==='attempted'||r.stage==='releasing'||
        (r.stage==='active'&&r.until<=at)||r.logKey!==logKey(r))
        .sort((a,b)=>priority(a)-priority(b)||(a.checkedAt??0)-(b.checkedAt??0)||
          (a.until??a.createdAt)-(b.until??b.createdAt)).slice(0,10);
      // Recover expiry even when the log or trap is unavailable.
      for(const r of work)if(!await checkCase(client,dir,ctx,s,r,options))result.code||=r.error||'AUDIT_PENDING';
      try{await registerPurge(ctx,s,()=>writeJson(statePath(dir),s));}catch(e){result.code||=code(e);}
      if(!result.code)result.status='complete';
    }catch(e){result.code=code(e);}
    return result;
  });
}
function selectPurgeCandidates(messages,amount,botId,at){
  if(!Number.isInteger(amount)||amount<1||amount>100)throw problem('INVALID_AMOUNT');
  return [...messages].filter(m=>snowflake(m?.id)&&m.author?.id&&m.author.id!==botId&&!m.pinned&&!m.system&&
    m.deletable!==false&&time(m.createdTimestamp)&&m.createdTimestamp>at-FOURTEEN_DAYS+5000&&m.createdTimestamp<=at+5000)
    .sort((a,b)=>BigInt(a.id)>BigInt(b.id)?-1:BigInt(a.id)<BigInt(b.id)?1:0).slice(0,amount);
}
async function purgeChannel(interaction,dir,ctx){
  const key=Object.keys(ctx.layout.channelIds).find(k=>ctx.layout.channelIds[k]===interaction.channelId);
  if(key){
    const current=await getPublicChannel(interaction.client,dir,key,{requiredPermissions:[P.ManageMessages]});
    if(current.guild.id!==ctx.guild.id||current.botId!==ctx.botId)throw problem('GUILD_BINDING_CONFLICT');
    return current.channel;
  }
  const g=await getGuardModerationContext(interaction.client,{dataDir:dir});
  if(g.guild.id!==ctx.guild.id||g.trap.id!==interaction.channelId||
    !g.trap.permissionsFor(g.guild.members.me)?.has(P.ManageMessages))throw problem('PURGE_PUBLIC_CHANNEL_ONLY');
  return g.trap;
}
async function sendAudit(interaction,dir,content){
  const g=await getGuardModerationContext(interaction.client,{dataDir:dir});
  if(g.guild.id!==interaction.guildId)throw problem('GUILD_BINDING_CONFLICT');
  return g.log.send({content,allowedMentions:mentions,nonce:interaction.id,enforceNonce:true});
}
async function handlePurgeInteraction(interaction,options={}){
  if(!interaction?.isChatInputCommand?.()||interaction.commandName!=='purge'||interaction.replied||
    interaction.deferred||interaction.user?.bot)return false;
  try{await interaction.deferReply({flags:MessageFlags.Ephemeral});}catch{return true;}
  const dir=dataDirectory(options),answer=content=>interaction.editReply({content,allowedMentions:mentions});
  let audit,auditText,dispatched=false,completed=false;
  try{
    const ctx=await loadLayout(interaction.client,dir),s=await loadState(dir,ctx,false);
    if(!s?.commandId||interaction.commandId!==s.commandId||interaction.guildId!==ctx.guild.id||
      !snowflake(interaction.id)||!snowflake(interaction.user?.id))throw problem('PURGE_SOURCE_INVALID');
    const amount=interaction.options.getInteger('amount',true);
    if(!Number.isInteger(amount)||amount<1||amount>100)throw problem('INVALID_AMOUNT');
    const authority=await assertCurrentAdministrator(ctx.guild,interaction.user.id);
    let channel=await purgeChannel(interaction,dir,ctx);
    const history=await channel.messages.fetch({limit:100,cache:false});
    const candidates=selectPurgeCandidates(history.values(),amount,ctx.botId,now(options));
    if(!candidates.length){await answer('No eligible recent messages. Pinned messages, Pet Crackers panels and messages older than 14 days are protected.');return true;}
    auditText='## 🧹 Purge · Staff Action\n**Administrator:** <@'+interaction.user.id+'>\n**Channel:** <#'+channel.id+
      '>\n**Requested:** '+amount+'\n**Selected:** '+candidates.length;
    audit=await sendAudit(interaction,dir,auditText+'\n**Status:** Requested');
    if(!snowflake(audit?.id)||audit.author?.id!==ctx.botId||audit.guildId!==ctx.guild.id||
       audit.webhookId||audit.channelId===channel.id)throw problem('AUDIT_DELIVERY_UNCERTAIN');
    channel=await purgeChannel(interaction,dir,ctx);
    if(channel.id!==interaction.channelId)throw problem('GUILD_BINDING_CONFLICT');
    // A pin or manual deletion during the audit write must remain protected.
    const selected=new Set(candidates.map(m=>m.id));
    const fresh=await channel.messages.fetch({limit:100,cache:false});
    const current=selectPurgeCandidates(fresh.values(),100,ctx.botId,now(options)).filter(m=>selected.has(m.id));
    channel=await purgeChannel(interaction,dir,ctx);
    if(channel.id!==interaction.channelId)throw problem('GUILD_BINDING_CONFLICT');
    authority.assertCurrent();
    let count=0;
    if(current.length===1){dispatched=true;await channel.messages.delete(current[0].id);count=1;}
    else if(current.length>1){
      dispatched=true;const deleted=await channel.bulkDelete(current.map(m=>m.id),true);count=deleted?.size;
      if(!Number.isInteger(count)||count<0||count>current.length)throw problem('PURGE_RESULT_UNCERTAIN');
    }
    completed=true;
    const g=await getGuardModerationContext(interaction.client,{dataDir:dir});
    if(g.log.id===audit.channelId&&g.guild.id===ctx.guild.id)
      await audit.edit({content:auditText+'\n**Status:** Completed · '+count+' messages deleted',allowedMentions:mentions}).catch(()=>{});
    await answer('Deleted **'+count+'** message(s). Pinned posts, Pet Crackers bot messages and messages older than 14 days were skipped.');
  }catch(e){
    if(audit&&!completed)try{
      const g=await getGuardModerationContext(interaction.client,{dataDir:dir});
      if(g.log.id===audit.channelId&&g.guild.id===interaction.guildId)
        await audit.edit({content:auditText+'\n**Status:** '+(dispatched?'Outcome unconfirmed':'Not dispatched')+' · '+code(e),allowedMentions:mentions});
    }catch{}
    await answer(completed?'The deletion completed, but its final log or reply could not be confirmed.':
      dispatched?'Discord did not confirm the complete purge outcome. Check the channel before trying again.':
      'No messages were deleted. Purge requires a current administrator, a supported public channel and a writable private security log. ('+code(e)+')').catch(()=>{});
  }
  return true;
}
const AUDITED=Object.freeze({
  apply:['submit','approve','decline','claim','release','info','details'],
  bugs:['submit','close','claim','release','reopen','action_submit'],support:['submit','claim','release','close','reopen','note'],
  suggest:['form','review-form'],giveaway:['form','end','cancel'],codes:['addform','withdrawform'],
  guard:['dismiss','timeout','clear'],stats:['form']
});
async function auditInteraction(interaction,details={},options={}){
  if(!snowflake(interaction?.id)||!snowflake(interaction.guildId)||!snowflake(interaction.user?.id)||
    !snowflake(interaction.channelId)||interaction.user.bot)return false;
  const match=/^pc:([a-z]+):([a-z_-]+)(?::|$)/.exec(interaction.customId||'');
  if(!match||!AUDITED[match[1]]?.includes(match[2])||(!interaction.deferred&&!interaction.replied))return false;
  const status=typeof details.code==='string'&&/^[A-Z_]{1,60}$/.test(details.code)?details.code:'REQUEST_PROCESSED';
  try{
    await sendAudit(interaction,dataDirectory(options),
      '## 📋 Bot Activity\n**Actor:** <@'+interaction.user.id+'>\n**Action:** '+match[1]+' / '+match[2]+
      '\n**Channel:** <#'+interaction.channelId+'>\n**Result:** '+status+'\n**Time:** <t:'+Math.floor(now(options)/1000)+
      ':f>\n-# Request metadata only; the original ticket or response contains the authoritative result.');
    return true;
  }catch{return false;}
}
module.exports={provisionModeration,handleAutomaticHoneypot,handlePurgeInteraction,auditInteraction,
  startCase,reconcileCase,makeRecord,caseReason,selectPurgeCandidates,COMMAND,TEN_MINUTES};
