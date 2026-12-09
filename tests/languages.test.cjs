'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { MessageFlags, MessageFlagsBitField } = require('../bot/node_modules/discord.js');
const { LANGUAGE_ROWS, languageMenu, OPEN_ID, SELECT_ID, getUserLocale,
  saveUserLocale, provisionLanguages, handleLanguageInteraction } = require('../bot/languages.cjs');
const GUILD='100000000000000001', BOT='200000000000000001', MEMBER='300000000000000001';
const CH='400000000000000001', MSG='500000000000000001', CMD='600000000000000001', OTHER='300000000000000003';
async function fixture(t) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pc-langs-'));
  t.after(() => fs.rm(dataDir, { recursive:true, force:true }));
  await fs.writeFile(path.join(dataDir,'server-layout.json'),JSON.stringify({
    schema:1,guildId:GUILD,completed:true,categoryIds:{},channelIds:{rules:CH}
  }));
  return dataDir;
}
test('exactly 14 stable languages and valid V2 private menu with emoji flags', () => {
  assert.equal(LANGUAGE_ROWS.length, 14);
  assert.equal(new Set(LANGUAGE_ROWS.map(item=>item[0])).size,14);
  const payload = languageMenu('de');
  assert.equal(payload.flags & MessageFlags.Ephemeral, MessageFlags.Ephemeral);
  assert.equal(payload.flags & MessageFlags.IsComponentsV2, MessageFlags.IsComponentsV2);
  assert.equal(payload.components.at(-1).components[0].custom_id, SELECT_ID);
  assert.equal(payload.components.at(-1).components[0].options.length, 14);
  assert.equal(payload.components.at(-1).components[0].options.filter(option=>option.default).length, 1);
  assert.ok(LANGUAGE_ROWS.every(([code,flag])=>payload.components.at(-1).components[0].options.some(option=>option.value===code && option.emoji?.name===flag)));
  assert.equal(OPEN_ID,'pc:lang:open');
});
test('language preferences are per member and survive a reload', async t=>{
  const dataDir=await fs.mkdtemp(path.join(os.tmpdir(),'pc-language-data-'));
  t.after(()=>fs.rm(dataDir,{recursive:true,force:true}));
  await saveUserLocale(GUILD,BOT,MEMBER,'ja',{dataDir});
  assert.equal(await getUserLocale(GUILD,MEMBER,{dataDir}),'ja');
  assert.equal(await getUserLocale(GUILD,'300000000000000002',{dataDir}),'en');
  await saveUserLocale(GUILD,BOT,MEMBER,'ar',{dataDir});
  assert.equal(await getUserLocale(GUILD,MEMBER,{dataDir}),'ar');
  await assert.rejects(saveUserLocale(GUILD,BOT,MEMBER,'invalid',{dataDir}));
});
test('a saved preference cannot silently cross guild bindings', async t=>{
  const dataDir=await fs.mkdtemp(path.join(os.tmpdir(),'pc-language-bound-'));
  t.after(()=>fs.rm(dataDir,{recursive:true,force:true}));
  await saveUserLocale(GUILD,BOT,MEMBER,'es',{dataDir});
  await assert.rejects(saveUserLocale('100000000000000002',BOT,MEMBER,'ru',{dataDir}));
});

test('private Components V2 dropdown acknowledges first, accepts the bot webhook and saves the selected language', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pc-language-interaction-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  await fs.writeFile(path.join(dataDir, 'server-layout.json'), JSON.stringify({
    schema: 1, guildId: GUILD, completedVersion: null, categoryIds: {}, channelIds: { rules: CH },
  }));
  await fs.writeFile(path.join(dataDir, 'community-panel.json'), JSON.stringify({
    schema: 1, guildId: GUILD, channelId: CH, messageId: MSG,
  }));
  const steps = [];
  const client = {
    user: { id: BOT },
    guilds: { cache: new Map([[GUILD, { id: GUILD, available: true }]]) },
  };
  const button = {
    client, guildId: GUILD, channelId: CH, user: { id: MEMBER, bot: false },
    message: { id: MSG, author: { id: BOT }, webhookId: null },
    customId: OPEN_ID, deferred: false, replied: false,
    isChatInputCommand: () => false, isButton: () => true,
    isStringSelectMenu: () => false,
    async deferReply(payload) {
      steps.push('deferReply');
      assert.ok(payload.flags & MessageFlags.Ephemeral);
    },
    async editReply(payload) {
      steps.push('editReply');
      assert.ok(payload.flags & MessageFlags.IsComponentsV2);
      assert.equal(Number(payload.flags) & MessageFlags.Ephemeral, 0);
      assert.equal(payload.content, undefined);
      assert.equal(payload.components.at(-1).components[0].custom_id, SELECT_ID);
    },
  };
  assert.equal(await handleLanguageInteraction(button, { dataDir }), true);
  assert.deepEqual(steps, ['deferReply', 'editReply']);
  const menu = languageMenu('en');
  const selectSteps = [];
  const select = {
    client, guildId: GUILD, channelId: CH, user: { id: MEMBER, bot: false },
    message: {
      id: '500000000000000002', author: { id: BOT }, webhookId: BOT, applicationId: BOT,
      flags: new MessageFlagsBitField(menu.flags), components: menu.components,
    },
    customId: SELECT_ID, values: ['de'], deferred: false, replied: false,
    isChatInputCommand: () => false, isButton: () => false,
    isStringSelectMenu: () => true,
    async deferUpdate() { selectSteps.push('deferUpdate'); },
    async editReply(payload) {
      selectSteps.push('editReply');
      assert.ok(payload.flags & MessageFlags.IsComponentsV2);
      assert.equal(Number(payload.flags) & MessageFlags.Ephemeral, 0);
      assert.match(payload.components[1].content, /Deutsch/);
    },
  };
  assert.equal(await handleLanguageInteraction(select, { dataDir }), true);
  assert.deepEqual(selectSteps, ['deferUpdate', 'editReply']);
  assert.equal(await getUserLocale(GUILD, MEMBER, { dataDir }), 'de');
});

test('foreign webhook and invalid selections are acknowledged privately without changing preferences', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pc-language-reject-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  await fs.writeFile(path.join(dataDir, 'server-layout.json'), JSON.stringify({
    schema: 1, guildId: GUILD, completedVersion: null, categoryIds: {}, channelIds: { rules: CH },
  }));
  const client = { user: { id: BOT },
    guilds: { cache: new Map([[GUILD, { id: GUILD, available: true }]]) } };
  const menu = languageMenu('en');
  for (const [webhook, values] of [[OTHER, ['fr']], [BOT, ['unlisted']]]) {
    let count = 0;
    const interaction = {
      client, guildId: GUILD, channelId: CH, user: { id: MEMBER, bot: false },
      message: { id: '500000000000000002', author: { id: BOT }, webhookId: webhook,
        applicationId: webhook, flags: new MessageFlagsBitField(menu.flags), components: menu.components },
      values, customId: SELECT_ID, deferred: false, replied: false,
      isStringSelectMenu: () => true,
      async deferUpdate() { count++; },
      async editReply(payload) {
        count++;
        assert.ok(payload.flags & MessageFlags.IsComponentsV2);
        assert.equal(payload.content, undefined);
        assert.match(payload.components[0].content, /Language settings/);
      },
    };
    assert.equal(await handleLanguageInteraction(interaction, { dataDir }), true);
    assert.equal(count, 2);
    assert.equal(await getUserLocale(GUILD, MEMBER, { dataDir }), 'en');
  }
});
