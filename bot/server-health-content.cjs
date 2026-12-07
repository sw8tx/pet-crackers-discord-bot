'use strict';

const { ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags, SeparatorBuilder, TextDisplayBuilder } = require('discord.js');
const { icon, emoji } = require('./community-theme.cjs');

const HEALTH_VERSION = 'pet-crackers-server-health-1';
const HEALTH_PREFIX = 'pc:health:refresh:';
const text = value => new TextDisplayBuilder().setContent(value);
function message(components) {
  const serialized = components.map(component => component.toJSON());
  if (serialized.reduce((sum, component) => sum + (component.content?.length || 0), 0) > 4000) throw new RangeError('Health dashboard exceeds Discord limits.');
  return { flags: MessageFlags.IsComponentsV2, components: serialized, allowedMentions: { parse: [], repliedUser: false } };
}
function duration(milliseconds) {
  if (!Number.isSafeInteger(milliseconds) || milliseconds < 0) return 'Unavailable';
  const minutes = Math.floor(milliseconds / 60000);
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);
  return days ? `${days}d ${hours % 24}h ${minutes % 60}m` : hours ? `${hours}h ${minutes % 60}m` : `${minutes}m`;
}
function date(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) || !Number.isFinite(Date.parse(value))) return 'Not reported';
  return value.slice(0, 19).replace('T', ' ') + ' UTC';
}
function featureLine(feature) {
  const labels = { ready: '✅ Ready', waiting: '🕓 Waiting', attention: '⚠️ Needs attention', unavailable: '❔ Unavailable', disconnected: '🔗 Not connected' };
  return `**${feature.label}** · ${labels[feature.phase] || labels.unavailable}\n`
    + (feature.help ? feature.help + '\n' : '')
    + `-# Checked: ${date(feature.checkedAt)}`;
}
function buildHealthDashboard({ snapshot, nonce, emojiIds = {} } = {}) {
  if (typeof nonce !== 'string' || !/^[a-f0-9]{24}$/.test(nonce) || !snapshot || !Array.isArray(snapshot.features)) throw new TypeError('Invalid health dashboard.');
  const version = typeof snapshot.runner?.version === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(snapshot.runner.version)
    ? '`' + snapshot.runner.version + '`' : 'Not reported for this instance';
  const runnerLabels = { online: 'Online', offline: 'Reconnecting', starting: 'Starting', preparing: 'Preparing an update',
    recovering: 'Recovering', restarting: 'Restarting', stopping: 'Stopping', stopped: 'Stopped', error: 'Needs attention' };
  const runtime = `**Discord:** ${snapshot.connected ? 'Connected' : 'Reconnecting'} · **Uptime:** ${duration(snapshot.uptime)}\n`
    + `**Gateway ping:** ${Number.isFinite(snapshot.ping) && snapshot.ping >= 0 ? Math.round(snapshot.ping) + ' ms' : 'Unavailable'}\n`
    + `**Running release:** ${version}\n**Launcher:** ${runnerLabels[snapshot.runner?.state] || 'No matching report'}\n`
    + `-# Launcher report: ${date(snapshot.runner?.updatedAt)} · Snapshot: ${date(snapshot.checkedAt)}`;
  const first = snapshot.features.slice(0, 7).map(featureLine).join('\n\n');
  const second = snapshot.features.slice(7, 14).map(featureLine).join('\n\n');
  return message([
    text(`## ${icon(emojiIds, 'pc_shield', '🛡️')} Server Health`), text(runtime),
    new SeparatorBuilder().setDivider(true), text('### Community setup\n' + first),
    new SeparatorBuilder().setDivider(true), text('### Live systems\n' + second),
    new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(HEALTH_PREFIX + nonce)
      .setLabel('Refresh Status').setStyle(ButtonStyle.Secondary).setEmoji(emoji(emojiIds, 'pc_refresh', '🔄'))),
    text('-# Administrator view · Only you can see this response. Feature checks are independent of the Discord connection. Refresh is available for 15 minutes; run /server-status for a new view.'),
  ]);
}
function buildHealthNotice(content) { return message([text('## 🛡️ Server Health'), text(content)]); }

module.exports = { HEALTH_VERSION, HEALTH_PREFIX, buildHealthDashboard, buildHealthNotice };
