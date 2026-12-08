'use strict';

const { ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags, SeparatorBuilder, TextDisplayBuilder } = require('discord.js');
const { icon, emoji, brandedBanner } = require('./community-theme.cjs');
const { SETUP_ISSUE_TEXT } = require('./setup-diagnostics.cjs');

const HEALTH_VERSION = 'pet-crackers-server-health-1';
const HEALTH_PREFIX = 'pc:health:refresh:';
const HEALTH_PERMISSIONS_PREFIX = 'pc:health:permissions:';
const HEALTH_OVERVIEW_PREFIX = 'pc:health:overview:';
const HEALTH_SETUP_PREFIX = 'pc:health:setup:';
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
  const labels = { ready: '✅ Ready', configured: '✅ Setup completed', waiting: '🕓 Waiting', attention: '⚠️ Needs attention', unavailable: '❔ Unavailable', disconnected: '🔗 Not connected', stale: '🕓 Check overdue' };
  const phase = feature.freshness === 'future' ? '🕓 Clock mismatch' : labels[feature.phase] || labels.unavailable;
  return `**${feature.label}** · ${phase}\n`
    + (feature.help ? feature.help + '\n' : '')
    + `-# ${feature.phase === 'configured' ? 'Recorded' : 'Checked'}: ${date(feature.checkedAt)}`;
}
function controls(nonce, page, emojiIds) {
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(HEALTH_PREFIX + nonce).setLabel('Refresh Status')
      .setStyle(ButtonStyle.Secondary).setEmoji(emoji(emojiIds, 'pc_refresh', '🔄')),
  );
  for (const [key, prefix, label, name, fallback] of [
    ['overview', HEALTH_OVERVIEW_PREFIX, 'Back to Overview', 'pc_book', '📖'],
    ['permissions', HEALTH_PERMISSIONS_PREFIX, 'Permission Checks', 'pc_key', '🔑'],
    ['setup', HEALTH_SETUP_PREFIX, 'Setup Checks', 'pc_check', '✅'],
  ]) if (key !== page) row.addComponents(new ButtonBuilder().setCustomId(prefix + nonce).setLabel(label)
    .setStyle(ButtonStyle.Secondary).setEmoji(emoji(emojiIds, name, fallback)));
  return row;
}
function buildPermissionDashboard({ snapshot, nonce, emojiIds }) {
  const checks = snapshot.permissions;
  const sections = [text(`## ${icon(emojiIds, 'pc_key', '🔑')} Permission Checks`), brandedBanner('server-health')];
  if (!checks || checks.state === 'not_needed') {
    sections.push(text('No permission failures are currently reported. Return to Overview for each system’s last check.'));
  } else {
    sections.push(text('**Reported by:** ' + checks.features.join(' · ')));
    const guild = checks.guild;
    if (guild.state !== 'not_needed') sections.push(text('### Bot role permissions\n'
      + (guild.state === 'verified'
        ? guild.missing.length ? '⚠️ **Missing:** ' + guild.missing.join(', ') : '✅ The required bot role permissions are currently available.'
        : '❔ **Unable to verify.** Try Refresh Status shortly.')));
    if (checks.channels.length) sections.push(text('### Saved public panels\n' + checks.channels.map(channel =>
      `**${channel.label}** · ` + (channel.state === 'verified'
        ? channel.missing.length ? '⚠️ Missing: ' + channel.missing.join(', ') : '✅ Required channel permissions available'
        : '❔ Unable to verify')).join('\n\n')));
    if (checks.state === 'unavailable' && guild.state === 'not_needed' && !checks.channels.length) {
      sections.push(text('❔ **Unable to verify.** Try Refresh Status shortly.'));
    }
    if (checks.incompleteScope) sections.push(text('⚠️ **Guard check is partial.** Its report does not identify the blocked action. Setup permissions are shown; a pending timeout may also need Moderate Members.'));
    sections.push(text('-# Checked: ' + date(checks.checkedAt) + (checks.cached ? ' · Shared result from the last 30 seconds.' : '')));
  }
  sections.push(new SeparatorBuilder().setDivider(true),
    text('Checks cover the bot role and saved public panels for systems reporting a permission problem. Target member hierarchy and private ticket overrides need separate review. This page changes no permissions.'),
    controls(nonce, 'permissions', emojiIds),
    text('-# Administrator view · Only you can see this response. Refresh is available for 15 minutes; run /server-status for a new view.'));
  return message(sections);
}
function setupSection(label, row, expected) {
  const states = { verified: '✅ Verified', incomplete: '🕓 Incomplete', attention: '⚠️ Needs attention', unavailable: '❔ Unable to verify' };
  const state = typeof row?.state === 'string' && Object.hasOwn(states, row.state) ? row.state : 'unavailable';
  const validCount = value => Number.isSafeInteger(value) && value >= 0 && value <= expected;
  const count = value => validCount(value) ? String(value) : 'Unknown';
  const lines = [`### ${label} · ${states[state]}`,
    `**Saved:** ${count(row?.saved)}/${expected} · **Present:** ${count(row?.present)} · **Checks passed:** ${count(row?.ready)}`];
  const issues = Array.isArray(row?.issues) ? [...new Map(row.issues.filter(item => item &&
    typeof item.code === 'string' && Object.hasOwn(SETUP_ISSUE_TEXT, item.code)).map(item => [item.code, item])).values()] : [];
  if (!row || !Object.hasOwn(states, row.state) || (row.state === 'unavailable' && !issues.length)) {
    lines.push('Current setup evidence is unavailable. Try Refresh Status shortly.');
  }
  for (const item of issues.slice(0, 8)) lines.push('• ' + SETUP_ISSUE_TEXT[item.code]
    + (validCount(item.count) && item.count > 0 ? ` (${item.count})` : ''));
  if (issues.length > 8) lines.push(`• ${issues.length - 8} further checks need attention. Resolve the listed issues, then refresh.`);
  return text(lines.join('\n'));
}
function buildSetupDashboard({ snapshot, nonce, emojiIds }) {
  const checks = snapshot.setup;
  return message([
    text(`## ${icon(emojiIds, 'pc_check', '✅')} Setup Checks`),
    brandedBanner('server-health'),
    text('Review the saved channel layout, seven level roles and 25 Pet Crackers icons against Discord’s current response.'),
    setupSection('Channels & categories', checks?.layout, 16),
    setupSection('Level roles', checks?.roles, 7),
    setupSection('Custom emoji pack', checks?.emojis, 25),
    text('-# Checked: ' + date(checks?.checkedAt) + (checks?.cached ? ' · Shared result from the last 30 seconds.' : '')),
    new SeparatorBuilder().setDivider(true),
    text('These checks preserve saved IDs and manual changes. They do not create, rename or repair resources. Role checks include hierarchy and channel overrides; no member roles are changed.'),
    controls(nonce, 'setup', emojiIds),
    text('-# Administrator view · Only you can see this response. Refresh is available for 15 minutes; run /server-status for a new view.'),
  ]);
}
function buildHealthDashboard({ snapshot, nonce, emojiIds = {}, page = 'overview' } = {}) {
  if (typeof nonce !== 'string' || !/^[a-f0-9]{24}$/.test(nonce) || !snapshot || !Array.isArray(snapshot.features)) throw new TypeError('Invalid health dashboard.');
  if (page === 'permissions') return buildPermissionDashboard({ snapshot, nonce, emojiIds });
  if (page === 'setup') return buildSetupDashboard({ snapshot, nonce, emojiIds });
  const validVersion = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(value);
  const buildVersion = validVersion(snapshot.buildVersion) ? snapshot.buildVersion : null;
  const runnerVersion = validVersion(snapshot.runner?.version) ? snapshot.runner.version : null;
  const runningVersion = buildVersion || runnerVersion;
  const version = runningVersion ? '`' + runningVersion + '`' : 'Not reported for this instance';
  const versionSource = buildVersion ? 'Version from this bot package.' : runnerVersion ? 'Version from the matching launcher report.' : 'Version evidence unavailable.';
  const versionMismatch = buildVersion && runnerVersion && buildVersion !== runnerVersion
    ? ' The launcher reports a different release; the package version above identifies this running code.' : '';
  const runnerLabels = { online: 'Online', offline: 'Reconnecting', starting: 'Starting', preparing: 'Preparing an update',
    recovering: 'Recovering', restarting: 'Restarting', rollback: 'Restoring the previous release', stopping: 'Stopping', stopped: 'Stopped', error: 'Needs attention' };
  const runtime = `**Discord:** ${snapshot.connected ? 'Connected' : 'Reconnecting'} · **Uptime:** ${duration(snapshot.uptime)}\n`
    + `**Gateway ping:** ${Number.isFinite(snapshot.ping) && snapshot.ping >= 0 ? Math.round(snapshot.ping) + ' ms' : 'Unavailable'}\n`
    + `**Running release:** ${version}\n-# ${versionSource}${versionMismatch}\n**Launcher:** ${runnerLabels[snapshot.runner?.state] || 'No matching report'}\n`
    + `-# Launcher report: ${date(snapshot.runner?.updatedAt)} · Snapshot: ${date(snapshot.checkedAt)}`;
  const first = snapshot.features.slice(0, 7).map(featureLine).join('\n\n');
  const second = snapshot.features.slice(7, 14).map(featureLine).join('\n\n');
  const freshness = [
    snapshot.features.some(feature => feature.freshness === 'overdue')
      ? 'Overdue reports describe an earlier check, over 5 minutes ago. Current readiness is unverified; automatic checks continue.' : '',
    snapshot.features.some(feature => feature.freshness === 'future')
      ? 'Future report times cannot confirm readiness. Check the bot computer’s clock; wait for the next automatic check.' : '',
  ].filter(Boolean).join('\n');
  return message([
    text(`## ${icon(emojiIds, 'pc_shield', '🛡️')} Server Health`), brandedBanner('server-health'), text(runtime),
    new SeparatorBuilder().setDivider(true), text('### Community setup\n' + first),
    new SeparatorBuilder().setDivider(true), text('### Live systems\n' + second),
    ...(freshness ? [text(freshness)] : []),
    controls(nonce, 'overview', emojiIds),
    text('-# Administrator view · Only you can see this response. Feature checks are independent of the Discord connection. Refresh is available for 15 minutes; run /server-status for a new view.'),
  ]);
}
function buildHealthNotice(content) { return message([text('## 🛡️ Server Health'), text(content)]); }

module.exports = { HEALTH_VERSION, HEALTH_PREFIX, HEALTH_PERMISSIONS_PREFIX, HEALTH_OVERVIEW_PREFIX, HEALTH_SETUP_PREFIX, buildHealthDashboard, buildHealthNotice };
