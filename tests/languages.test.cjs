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
const CH='400000000000000001', MSG='500000000000000001', CMD='600000000000000001';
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
