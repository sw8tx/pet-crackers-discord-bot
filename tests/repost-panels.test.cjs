'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { Collection, ChannelType, MessageFlags } = require('../bot/node_modules/discord.js');
const { repostPanels, REQUEST } = require('../bot/repost-panels.cjs');
const { componentIds } = require('../bot/community-core.cjs');
const { buildWelcomePanel } = require('../bot/panel-content.cjs');
const { buildMemberHub } = require('../bot/member-hub-content.cjs');
const { buildBugReportPanel } = require('../bot/bug-report-content.cjs');
const { buildSupportPanel } = require('../bot/support-content.cjs');
const { buildApplicationPanel } = require('../bot/application-content.cjs');
const { buildSuggestionPanel } = require('../bot/suggestion-content.cjs');
const { buildGiveawayPanel } = require('../bot/giveaway-content.cjs');
const { buildGameCodePanel } = require('../bot/game-code-content.cjs');
const { buildGameStatsPanel } = require('../bot/game-stats-content.cjs');
const { buildGuardPanel } = require('../bot/guard-content.cjs');

const GUILD = '100000000000000001', BOT = '300000000000000001';
const specs = [
  ['rules','rules','community-panel.json',false],
  ['member-hub','welcome','member-hub-panel.json',false],
  ['bug-reports','bug-reports','bug-reports.json',true],
  ['support','support','support-desk-panel.json',false],
  ['applications','support','applications-panel.json',false],
  ['suggestions','suggestions','suggestions-panel.json',false],
  ['giveaways','giveaways','giveaways-panel.json',false],
  ['codes','codes','game-codes-panel.json',false],
  ['game-status','updates','game-stats-panel.json',false],
  ['server-safety','trap','server-guard.json',true],
  ['announcements','announcements',null,false],
  ['welcome-intro','welcome',null,false],
  ['rules-intro','rules',null,false],
  ['updates-intro','updates',null,false],
  ['general-intro','general',null,false],
  ['media-intro','media',null,false],
];
let idCounter = 200000000000000000n;
const id = () => (++idCounter).toString();
async function env(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pc-repost-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const channels = new Map(), messages = new Map(), sends = [];
  const control = { loseResponseOnce: false };
  const guild = { id: GUILD, available: true, roles: { everyone: { id: GUILD } },
    members: { me: { id: BOT } } };
  const client = { user: { id: BOT }, guilds: { cache: new Map([[GUILD,guild]]) } };
  guild.client = client;
  const ids = {};
  for (const key of ['rules','welcome','bug-reports','support','suggestions','giveaways','codes','updates','announcements','trap','general','media','hangout']) {
    ids[key] = id();
    const cache = new Map();
    const channel = { id: ids[key], guildId: GUILD, type: ChannelType.GuildText, viewable: true,
      flags: { bitfield: 0n }, permissionsFor: () => ({ has: () => true }),
      messages: {
        cache,
        fetch: async query => {
          if (query?.message) {
            const found = cache.get(query.message);
            if (!found) throw Object.assign(new Error('Unknown Message'), { code: 10008, status: 404 });
            return found;
          }
          return new Collection([...cache].sort((a,b)=>BigInt(a[0])>BigInt(b[0])?-1:1).slice(0,100));
        },
      },
      send: async payload => {
        assert.equal(payload.enforceNonce, true);
        assert.equal(Number(payload.flags) & MessageFlags.IsComponentsV2, MessageFlags.IsComponentsV2);
        const msg = makeMessage(id(), payload.components, payload.nonce);
        cache.set(msg.id, msg); sends.push({ channel:key, message:msg });
        if (key === 'giveaways' && control.loseResponseOnce) {
          control.loseResponseOnce = false;
          throw Object.assign(new Error('Lost success response'), { code: 'ECONNRESET' });
        }
        return msg;
      },
    };
    channels.set(channel.id, channel);
    function makeMessage(messageId, components, nonce) {
      return { id: messageId, guildId: GUILD, channelId: channel.id, author: { id: BOT },
        webhookId: null, nonce, components, async edit(payload) {
          this.components = payload.components;
          this.edited = true;
          return this;
        } };
    }
    channel.makeMessage = makeMessage;
    messages.set(key, cache);
  }
  guild.channels = { fetch: async channelId => channels.get(channelId) || null };
  const layout = { schema:1,guildId:GUILD,categoryIds:{},channelIds:{
    rules:ids.rules,welcome:ids.welcome,'bug-reports':ids['bug-reports'],support:ids.support,
    suggestions:ids.suggestions,giveaways:ids.giveaways,codes:ids.codes,updates:ids.updates,
    announcements:ids.announcements,general:ids.general,media:ids.media,hangout:ids.hangout
  },completedVersion:null,pendingCreate:null };
  await fs.writeFile(path.join(dir,'server-layout.json'),JSON.stringify(layout));
  await fs.writeFile(path.join(dir,'game-codes.json'),JSON.stringify({active:{},records:{}}));
  const rendered = {
    rules: buildWelcomePanel({channels:layout.channelIds}), 
    'member-hub':buildMemberHub({channels:layout.channelIds}),
    'bug-reports':buildBugReportPanel({channels:layout.channelIds}),
    support:buildSupportPanel(),applications:buildApplicationPanel(),
    suggestions:buildSuggestionPanel(),giveaways:buildGiveawayPanel(),
    codes:buildGameCodePanel(), 'game-status':buildGameStatsPanel(),
    'server-safety':buildGuardPanel({generalId:ids.rules})
  };
  const originals = {};
  for (const [name,key,file,nested] of specs) {
    if (!file) continue;
    const channel = channels.get(ids[key]);
    const old = channel.makeMessage(id(),rendered[name].components,'1'.repeat(24));
    channel.messages.cache.set(old.id,old);
    originals[name]=old;
    const panel = {messageId:old.id,nonce:'1'.repeat(24),sendAttempted:true,version:null,renderHash:null};
    const state = nested ? {schema:1,guildId:GUILD,channelId:channel.id,botId:BOT,
      panel: name==='server-safety' ? { messageId:old.id,nonce:'1'.repeat(24),attempted:true,hash:null } : panel,
      channels:{trap:ids.trap},active:{KEEP:'private-value'},userData:'keep'} : {schema:1,guildId:GUILD,
      channelId:channel.id,...panel};
    await fs.writeFile(path.join(dir,file),JSON.stringify(state));
  }
  for(const [name,file] of [['support','support-desk.json'],['applications','applications.json']]){
    await fs.writeFile(path.join(dir,file),JSON.stringify({schema:1,guildId:GUILD,
      channelId:ids.support,messageId:originals[name].id,active:{private:'keep'},other:'untouched'}));
  }
  return {dir,client,ids,originals,sends,channels,layout,control};
}
test('explicit one-time repost publishes sixteen native panels across all public text areas, binds new sources and does not reset private records',async t=>{
  const e=await env(t);
  assert.equal(REQUEST,'repost-2026-12-08-1');
  const first=await repostPanels(e.client,{dataDir:e.dir});
  const receipt=JSON.parse(await fs.readFile(path.join(e.dir,'repost-panels.json'),'utf8'));
  const missed=specs.filter(row=>!receipt.items[row[0]]?.done).map(row=>row[0]);
  assert.deepEqual({status:first.status,completed:first.completed,newlySent:first.newlySent},
    {status:'complete',completed:16,newlySent:16}, 'Missing panel: '+missed.join(','));
  assert.equal(e.sends.length,16);
  for(const [name,key,file,nested] of specs){
    const hits=e.sends.filter(row=>row.channel===key);
    assert.equal(hits.length,specs.filter(row=>row[1]===key).length,key);
    if(!file) continue;
    const state=JSON.parse(await fs.readFile(path.join(e.dir,file),'utf8'));
    const panel=nested?state.panel:state;
    assert.notEqual(panel.messageId,e.originals[name].id,name);
    assert.equal(e.originals[name].edited,true,name);
    assert.ok(e.sends.some(row=>row.message.id===panel.messageId),name);
    if(name==='support'||name==='applications'){
      const root=JSON.parse(await fs.readFile(path.join(e.dir,name==='support'?'support-desk.json':'applications.json'),'utf8'));
      assert.equal(root.messageId,panel.messageId);
      assert.deepEqual(root.active,{private:'keep'});
      assert.equal(root.other,'untouched');
    }
    if(nested) assert.equal(state.userData,'keep');
  }
  const again=await repostPanels(e.client,{dataDir:e.dir});
  assert.deepEqual({status:again.status,newlySent:again.newlySent}, {status:'complete',newlySent:0});
  assert.equal(e.sends.length,16);
});
test('a successfully posted panel with a lost network response is recovered once by exact nonce',async t=>{
  const e=await env(t);
  e.control.loseResponseOnce=true;
  const first=await repostPanels(e.client,{dataDir:e.dir});
  assert.equal(first.status,'pending');
  const receipt=JSON.parse(await fs.readFile(path.join(e.dir,'repost-panels.json'),'utf8'));
  const missed=specs.filter(row=>!receipt.items[row[0]]?.done).map(row=>row[0]);
  assert.equal(first.pending,1,'Missing panels: '+missed.join(','));
  assert.equal(e.sends.length,16);
  const next=await repostPanels(e.client,{dataDir:e.dir});
  assert.equal(next.status,'complete');
  assert.equal(next.completed,16);
  assert.equal(e.sends.length,16,'Never repeat the unknown initial send');
});
test('missing root layout never creates a receipt or public message',async t=>{
  const e=await env(t);
  await fs.unlink(path.join(e.dir,'server-layout.json'));
  await assert.rejects(repostPanels(e.client,{dataDir:e.dir}));
  await assert.rejects(fs.stat(path.join(e.dir,'repost-panels.json')),{code:'ENOENT'});
  assert.equal(e.sends.length,0);
});

test('an existing owned Coming Soon announcement has its old banner removed in place, never a duplicate post', async t => {
  const e=await env(t);
  const first=await repostPanels(e.client,{dataDir:e.dir});
  assert.equal(first.status,'complete');
  const announcement=e.sends.find(row=>row.channel==='announcements').message;
  assert.ok(announcement);
  assert.equal(announcement.components.length,2);
  announcement.components.splice(1,0,{type:12,items:[{media:{url:
    'https://raw.githubusercontent.com/sw8tx/pet-crackers-discord-bot/main/assets/panels/community-v3/game-status.webp'}}]});
  const again=await repostPanels(e.client,{dataDir:e.dir});
  assert.equal(again.status,'complete');
  assert.equal(again.newlySent,0);
  assert.equal(announcement.edited,true);
  assert.equal(announcement.components.length,2);
  assert.equal(announcement.components.some(component=>component.type===12),false);
  assert.equal(e.sends.length,16);
  const afterRestart=await repostPanels(e.client,{dataDir:e.dir});
  assert.equal(afterRestart.status,'complete');
  assert.equal(afterRestart.newlySent,0);
  assert.equal(e.sends.length,16);
});

test('manually changed announcements are preserved, not rebranded or reposted', async t => {
  const e=await env(t);
  await repostPanels(e.client,{dataDir:e.dir});
  const announcement=e.sends.find(row=>row.channel==='announcements').message;
  announcement.components[0].content='Custom staff announcement';
  announcement.components.splice(1,0,{type:12,items:[{media:{url:
    'https://raw.githubusercontent.com/sw8tx/pet-crackers-discord-bot/main/assets/panels/community-v3/game-status.webp'}}]});
  const again=await repostPanels(e.client,{dataDir:e.dir});
  assert.equal(again.status,'pending');
  assert.equal(again.pending,1);
  assert.equal(announcement.edited,undefined);
  assert.equal(announcement.components[0].content,'Custom staff announcement');
  assert.equal(e.sends.length,16);
});
