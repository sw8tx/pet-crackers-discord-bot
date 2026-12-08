'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { MessageFlags } = require('../bot/node_modules/discord.js');
const { stripPanelBanners, cleanChannelPage } = require('../bot/banner-cleanup.cjs');
const artwork = 'https://raw.githubusercontent.com/sw8tx/pet-crackers-discord-bot/main/assets/panels/community-red-2/welcome.webp';
const item = url => ({ media: { url }, description: 'image' });
const gallery = (...urls) => ({ type: 12, items: urls.map(item) });
const heading = { type: 10, content: '## Welcome <a:pet:123456789012345678>' };
const button = { type: 1, components: [{ type: 2, style: 2, custom_id: 'pc:panel:rules', label: 'Rules' }] };
const file = { type: 13, file: { url: 'attachment://report.png' } };
test('removes only known Pet Crackers banners, including nested and mixed galleries, without mutating input', () => {
  const userImage = 'https://cdn.discordapp.com/attachments/1/2/pet.png';
  const unknown = 'https://example.com/assets/panels/community-red-2/welcome.webp';
  const original = [heading, gallery(artwork), button,
    { type: 17, components: [gallery(artwork, userImage), gallery(unknown), file] }];
  const expected = [heading, button, { type: 17, components: [gallery(userImage), gallery(unknown), file] }];
  const copy = JSON.stringify(original);
  assert.deepEqual(stripPanelBanners(original), { changed: true, components: expected });
  assert.equal(JSON.stringify(original), copy);
  assert.deepEqual(stripPanelBanners(expected), { changed: false, components: expected });
});
test('existing public messages are edited in place only for the exact owning bot; member and webhook media stay untouched', async () => {
  const botId = '900000000000000001', channelId = '900000000000000002', guildId = '900000000000000003';
  let edits = 0;
  function message(id, author, webhookId) {
    return { id, author: { id: author }, webhookId, channelId, guildId,
      flags: { bitfield: MessageFlags.IsComponentsV2 }, components: [heading, gallery(artwork), button],
      async edit(payload) {
        assert.equal(payload.attachments, undefined);
        assert.equal(payload.flags, undefined);
        assert.deepEqual(payload.allowedMentions.parse, []);
        this.components = payload.components;
        edits++;
        return this;
      } };
  }
  const own = message('900000000000000010', botId);
  const member = message('900000000000000011', '900000000000000004');
  const hook = message('900000000000000012', botId, '900000000000000005');
  const byId = new Map([own, member, hook].map(m => [m.id, m]));
  const channel = { id: channelId, guildId, messages: { fetch: async options => options.message ? byId.get(options.message) : byId } };
  const page = await cleanChannelPage(channel, botId);
  assert.equal(page.edited, 1);
  assert.equal(page.done, true);
  assert.deepEqual(own.components, [heading, button]);
  assert.equal(member.components.length, 3);
  assert.equal(hook.components.length, 3);
  assert.equal((await cleanChannelPage(channel, botId)).edited, 0);
  assert.equal(edits, 1);
});
