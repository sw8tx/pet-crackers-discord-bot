'use strict';

// Official bot login and the requested community setup.
const token = (process.env.DISCORD_BOT_TOKEN || '').trim();
if (!token || /\s/.test(token)) {
  console.error('DISCORD_BOT_TOKEN fehlt oder ist ungueltig.');
  process.exit(78);
}

// A cloud move may connect before the private Windows records can be imported.
// Only this explicit mode permits that connection; a typo must never silently
// enable a fresh server setup. Switching mode requires a controlled restart.
const migrationMode = process.env.PET_CRACKERS_MIGRATION_MODE || '';
if (migrationMode !== '' && migrationMode !== 'pending') {
  console.error('MIGRATION_MODE_INVALID: use pending or leave the setting empty.');
  process.exit(78);
}
const migrationPending = migrationMode === 'pending';

const { Client, Events, GatewayIntentBits, ActivityType } = require('discord.js');
const { performance } = require('node:perf_hooks');
const { isGatewayReady } = require('./gateway-state.cjs');
// The latest owner request supersedes the earlier one-time repost. Keep
// all existing message IDs and remove only decorative artwork in place.
const { cleanupPanelBanners } = migrationPending ? {} : require('./banner-cleanup.cjs');
let bannerCleanupBusy = false;
let bannerCleanupFinished = false;
let moderationInitialized = false;
// An operator may authorize one missing-XP initialization after a cloud move.
// This short-lived request never weakens normal state validation. The feature
// owns the durable create-only receipt and refuses any later missing index.
function readXpRecoveryRequest(raw) {
  if (typeof raw !== 'string' || raw.length > 512) return null;
  try {
    const request = JSON.parse(raw);
    if (!request || Array.isArray(request) || typeof request !== 'object' ||
        Object.keys(request).sort().join(',') !== 'expiresAt,id' ||
        typeof request.id !== 'string' || !/^[a-f0-9]{24}$/.test(request.id) ||
        typeof request.expiresAt !== 'string') return null;
    const expiresAt = Date.parse(request.expiresAt);
    const remaining = expiresAt - Date.now();
    if (!Number.isFinite(expiresAt) || new Date(expiresAt).toISOString() !== request.expiresAt ||
        remaining <= 0 || remaining > 15 * 60_000) return null;
    return Object.freeze({ id: request.id, expiresAt, monotonicDeadline: performance.now() + remaining });
  } catch { return null; }
}
const xpRecoveryRequest = migrationPending ? null : readXpRecoveryRequest(process.env.PET_CRACKERS_XP_RECOVERY_REQUEST);
// Do not even initialize a feature module while its saved state is missing.
const loadFeature = name => migrationPending ? {} : require(name);
const { provisionServerLayout } = loadFeature('./server-layout.cjs');
const { provisionEmojis } = loadFeature('./emoji-import.cjs');
const { refreshVerifiedEmoji } = loadFeature('./verified-refresh.cjs');
const { provisionLevelRoles } = loadFeature('./level-roles.cjs');
const { provisionCommunityPanel, handlePanelInteraction } = loadFeature('./community-panel.cjs');
const { provisionLanguages, handleLanguageInteraction } = loadFeature('./languages.cjs');
const { provisionBugReports, handleBugReportInteraction } = loadFeature('./bug-reports.cjs');
const { provisionApplications, handleApplicationInteraction } = loadFeature('./applications.cjs');
const { repostSupportPortal } = loadFeature('./repost-support-portal.cjs');
const { rescueSupportPanel } = loadFeature('./support-panel-rescue.cjs');
const { startPresenceRotation, stopPresenceRotation } = loadFeature('./presence-rotation.cjs');
const { provisionSuggestions, handleSuggestionInteraction } = loadFeature('./suggestions.cjs');
const { provisionLeveling, handleXpMessage, handleLevelInteraction, initializeFreshXpAfterCloudMove } = loadFeature('./leveling.cjs');
const { provisionMemberHub, handleMemberHubInteraction } = loadFeature('./member-hub.cjs');
const { provisionGameStats, handleGameStatsInteraction } = loadFeature('./game-stats.cjs');
const { provisionGiveaways, handleGiveawayInteraction } = loadFeature('./giveaways.cjs');
const { provisionServerGuard, handleGuardMessage, handleGuardInteraction } = loadFeature('./server-guard.cjs');
const { provisionSupportDesk, handleSupportInteraction, handleSupportAiMention } = loadFeature('./support-desk.cjs');
const { provisionServerHealth, handleServerHealthInteraction } = loadFeature('./server-health.cjs');
const { provisionGameCodes, handleGameCodeInteraction } = loadFeature('./game-codes.cjs');
const { provisionModeration, handlePurgeInteraction, auditInteraction } = loadFeature('./moderation.cjs');
const { createRobloxVipBridge } = loadFeature('./roblox-vip.cjs');
const client = new Client({
  // Do not request a privileged intent until it is explicitly enabled in the
  // Discord Developer Portal. An unapproved GuildMembers intent closes the
  // entire gateway with 4014, which would take unrelated bot systems offline.
  // Role grants on verified link and Roblox status events work without it.
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildExpressions, GatewayIntentBits.GuildMessages,
    ...(process.env.PET_CRACKERS_VIP_MEMBERS_INTENT === 'enabled' ? [GatewayIntentBits.GuildMembers] : [])],
  // A lost POST response is reconciled from Discord before our next attempt.
  rest: { retries: 0 },
  presence: {
    status: 'online',
    activities: [{
      name: 'Custom Status',
      type: ActivityType.Custom,
      state: '🐾 Playing Pet Crackers',
    }],
  },
});
const robloxVip = createRobloxVipBridge?.(client) || null;
const handleMigrationInteraction = migrationPending ? require('./migration-mode.cjs').createMigrationHandler(client) : null;
// Reconnect deadlines measure elapsed time. Windows clock synchronisation
// must neither trigger an immediate restart nor postpone one indefinitely.
let offlineSince = performance.now();
let stopping = false;
// Every admitted task stays visible until its persisted work has completed.
// Stop admits no new jobs, then drains these within the launcher's grace period.
const activeWork = new Set();
async function trackWork(work) {
  // Invoke immediately so modal ACKs and per-record queue reservations keep
  // the event order; the async boundary still contains synchronous failures.
  const task = (async () => work())();
  activeWork.add(task);
  try { return await task; }
  finally { activeWork.delete(task); }
}
let layoutBusy = false;
let layoutComplete = false;
let emojisBusy = false;
let emojisComplete = false;
let rolesBusy = false;
let rolesComplete = false;
let rolesStatus = null;
let panelBusy = false;
let panelStatus = null;
let bugsBusy = false;
let bugsStatus = null;
const communityJobs = new Map();
let lastXpErrorAt = -Infinity;
let lastGuardErrorAt = -Infinity;
let xpRecoveryFinished = false;
let xpRecoveryWaitingReported = false;

function assertXpRecoveryCurrent() {
  if (!xpRecoveryRequest || stopping || !isGatewayReady(client) ||
      Date.now() >= xpRecoveryRequest.expiresAt || performance.now() >= xpRecoveryRequest.monotonicDeadline) {
    throw new Error('XP_RECOVERY_NOT_ACTIVE');
  }
}
async function provisionLevelingWithRecovery() {
  if (xpRecoveryRequest && !xpRecoveryFinished) {
    try {
      assertXpRecoveryCurrent();
      const result = await initializeFreshXpAfterCloudMove(client, {
        recoveryId: xpRecoveryRequest.id, assertCanCommit: assertXpRecoveryCurrent,
      });
      if (!['initialized', 'already-initialized', 'existing-state-preserved', 'not-required'].includes(result?.status)) {
        throw new Error('XP_RECOVERY_RESULT_INVALID');
      }
      xpRecoveryFinished = true;
      log('Einmalige XP-Startpruefung abgeschlossen; vorhandene Daten bleiben erhalten.');
    } catch {
      if (Date.now() >= xpRecoveryRequest.expiresAt || performance.now() >= xpRecoveryRequest.monotonicDeadline) {
        xpRecoveryFinished = true;
        log('Einmalige XP-Startanfrage abgelaufen; normale Datenpruefung bleibt aktiv.');
      } else if (!xpRecoveryWaitingReported) {
        xpRecoveryWaitingReported = true;
        log('Einmalige XP-Startpruefung wartet auf eine sichere Wiederherstellung.');
      }
    }
  }
  if (stopping) return { status: 'pending', code: 'LEVELING_RETRY_PENDING' };
  return provisionLeveling(client);
}

async function setupCommunityFeature(key, label, provision) {
  if (migrationPending || stopping || communityJobs.get(key)?.busy || !client.isReady()) return;
  const job = communityJobs.get(key) || { busy: false, status: null };
  communityJobs.set(key, job);
  job.busy = true;
  try {
    const result = await trackWork(() => provision(client));
    const status = result.status === 'complete' ? 'complete' : result.code || 'pending';
    if (status !== job.status || result.created || result.updated) {
      log(status === 'complete' ? label + ' bereit.' : label + ' wartet: ' + status);
      job.status = status;
    }
  } catch {
    if (job.status !== 'retry') log(label + ' wird spaeter erneut versucht.');
    job.status = 'retry';
  } finally { job.busy = false; }
}
// The older application-panel repost is superseded by the explicitly
// requested support-only recovery. Do not send competing public panels.
const setupApplications = () => setupCommunityFeature('applications', 'Tester- und Creator-Bewerbungen', provisionApplications);
const setupSuggestions = () => setupCommunityFeature('suggestions', 'Vorschlaege und Abstimmungen', provisionSuggestions);
const setupLeveling = () => setupCommunityFeature('leveling', 'XP und Level-Rollen', provisionLevelingWithRecovery);
const setupMemberHub = () => setupCommunityFeature('member-hub', 'Willkommen und Rollenwahl', provisionMemberHub);
const setupGameStats = () => setupCommunityFeature('game-stats', 'Roblox-Spielstatistiken', provisionGameStats);
const setupGiveaways = () => setupCommunityFeature('giveaways', 'Giveaway-System', provisionGiveaways);
const setupGuard = () => setupCommunityFeature('server-guard', 'Honeypot und Server-Schutz', provisionServerGuard);
const setupSupport = () => setupCommunityFeature('support-desk', 'Private Support-Tickets', provisionSupportDesk);
const setupSupportAndRescue = async () => {
  await setupSupport();
  await setupCommunityFeature('support-panel-restoration', 'Support-Panel mit 3 Dropdowns', rescueSupportPanel);
};
const setupHealth = () => setupCommunityFeature('server-health', 'Server-Diagnose', provisionServerHealth);
const setupCodes = () => setupCommunityFeature('game-codes', 'Spielcode-Verwaltung', provisionGameCodes);
const setupModeration = () => setupCommunityFeature('moderation', 'Automatische Moderation und Purge', provisionModeration);

async function setupBugReports() {
  if (migrationPending || stopping || bugsBusy || !client.isReady()) return;
  bugsBusy = true;
  try {
    const result = await trackWork(() => provisionBugReports(client));
    const status = result.status === 'complete' ? 'complete' : result.code;
    if (status !== bugsStatus || result.created || result.updated) {
      log(status === 'complete' ? 'Bug-Report-Panel und Tickets bereit.' : 'Bug-Reports warten: ' + status);
      bugsStatus = status;
    }
  } catch {
    if (bugsStatus !== 'retry') log('Bug-Reports werden spaeter erneut versucht.');
    bugsStatus = 'retry';
  } finally { bugsBusy = false; }
}

async function setupLevelRoles() {
  if (migrationPending || stopping || rolesBusy || rolesComplete || !client.isReady()) return;
  rolesBusy = true;
  try {
    const result = await trackWork(() => provisionLevelRoles(client));
    rolesComplete = result.status === 'complete';
    const status = rolesComplete ? 'complete' : result.code;
    if (status !== rolesStatus) {
      log(rolesComplete ? 'Sieben Level-Rollen bereit.' : 'Level-Rollen warten: ' + status);
      rolesStatus = status;
    }
  } catch {
    if (rolesStatus !== 'retry') log('Level-Rollen werden spaeter erneut versucht.');
    rolesStatus = 'retry';
  } finally { rolesBusy = false; }
}

async function setupPanel() {
  if (migrationPending || stopping || panelBusy || !client.isReady()) return;
  panelBusy = true;
  try {
    const result = await trackWork(() => provisionCommunityPanel(client));
    const status = result.status === 'complete' ? 'complete' : result.code;
    if (status !== panelStatus || result.created || result.updated) {
      log(status === 'complete' ? 'Community-Panel bereit.' : 'Community-Panel wartet: ' + status);
      panelStatus = status;
    }
  } catch {
    if (panelStatus !== 'retry') log('Community-Panel wird spaeter erneut versucht.');
    panelStatus = 'retry';
  } finally { panelBusy = false; }
}

async function setupEmojis() {
  if (migrationPending || stopping || emojisBusy || emojisComplete || !client.isReady()) return;
  emojisBusy = true;
  try {
    const presencePack = await trackWork(() => provisionEmojis(client, { pack: 'presence' }));
    const legacy = await trackWork(() => provisionEmojis(client));
    const extra = await trackWork(() => provisionEmojis(client, { pack: 'extra' }));
    const refresh = extra.status === 'complete'
      ? await trackWork(() => refreshVerifiedEmoji(client))
      : { status: 'pending', code: 'EMOJI_PACK_PENDING' };
    emojisComplete = presencePack.status === 'complete' && legacy.status === 'complete' &&
      extra.status === 'complete' && refresh.status === 'complete';
    log(emojisComplete ? 'Pet-Crackers-Emojis (36) bereit, Discord Invite Icon installiert.' :
      'Emoji-Import wartet: ' + (presencePack.status !== 'complete' ? presencePack.code :
        legacy.status !== 'complete' ? legacy.code : extra.status !== 'complete' ? extra.code : refresh.code));
  } catch {
    log('Emoji-Import wird spaeter erneut versucht.');
  } finally {
    emojisBusy = false;
    if (!stopping) void setupPanel();
  }
}

async function cleanOldBanners() {
  if (migrationPending || stopping || bannerCleanupBusy || bannerCleanupFinished || !isGatewayReady(client)) return;
  bannerCleanupBusy = true;
  try {
    const result = await trackWork(() => cleanupPanelBanners(client, {
      assertCanEdit() {
        if (stopping || !isGatewayReady(client)) throw new Error('BANNER_CLEANUP_NOT_READY');
      },
    }));
    bannerCleanupFinished = result.status === 'complete';
    log('BANNER_CLEANUP: ' + result.completed + '/' + result.total + ' channels; ' + result.edited + ' edited; ' + result.status);
  } catch {
    log('BANNER_CLEANUP: pending; will retry the saved guild.');
  } finally { bannerCleanupBusy = false; }
}

async function setupLayout() {
  if (migrationPending || stopping || layoutBusy || layoutComplete || !client.isReady()) return;
  layoutBusy = true;
  try {
    const result = await trackWork(() => provisionServerLayout(client));
    layoutComplete = result.status === 'complete';
    log(layoutComplete ? 'Server-Kanaele eingerichtet.' : 'Server-Einrichtung wartet: ' + result.code);
  } catch {
    log('Server-Einrichtung wird spaeter erneut versucht.');
  } finally { layoutBusy = false; }
}

function online() {
  if (stopping || !isGatewayReady(client)) return false;
  const recovered = offlineSince !== null;
  offlineSince = null;
  return recovered;
}
function report(type) {
  if (process.send && process.connected) {
    try { process.send({ type }, () => {}); } catch { /* Launcher already stopped. */ }
  }
}
function offline() {
  if (stopping) return;
  if (offlineSince === null) {
    offlineSince = performance.now();
    report('bot-offline');
  }
}
function log(message) { console.log(`[${new Date().toISOString()}] ${message}`); }
function stop(code) {
  if (stopping) return;
  stopping = true;
  stopPresenceRotation?.(client);
  const vipQuiescing = robloxVip?.quiesce();
  clearInterval(watchdog);
  for (const timer of [layoutRetry, emojiRetry, rolesRetry, panelRetry, bugsRetry,
    applicationsRetry, suggestionsRetry, levelingRetry, communityRetry]) {
    if (timer) clearInterval(timer);
  }
  // The installed launcher allows seven seconds. Keep a five-second upper
  // bound even if Discord I/O never settles, while allowing normal writes
  // and acknowledged interactions to finish before disconnecting.
  let exited = false;
  const exit = () => {
    if (exited) return;
    exited = true;
    process.exit(code);
  };
  const deadline = setTimeout(exit, 5000);
  deadline.unref();
  Promise.allSettled([...activeWork])
    .then(async () => {
      await vipQuiescing;
      await robloxVip?.stop();
      await client.destroy();
    })
    .catch(() => { /* Do not expose raw shutdown errors. */ })
    .finally(() => { clearTimeout(deadline); exit(); });
}
client.on(Events.ClientReady, readyClient => {
  if (stopping) return;
  online();
  report('bot-ready');
  startPresenceRotation?.(client);
  log(`ONLINE: ${readyClient.user.tag} | Server: ${readyClient.guilds.cache.size}`);
  if (migrationPending) {
    log('MIGRATION_PENDING: Discord connected; community features await the existing server data.');
    return;
  }
  moderationInitialized = true;
  if (robloxVip) {
    void trackWork(() => robloxVip.start()).then(result => {
      if (!stopping) log(result?.httpEnabled
        ? 'Roblox VIP bridge ready; role synchronization is active.'
        : 'Roblox VIP linking is ready; automatic status sync awaits its secure configuration.');
    }).catch(() => {
      if (!stopping) log('Roblox VIP bridge setup is waiting for valid configuration or service availability.');
    });
  }
  // Readiness stays independent of provisioning and Discord's emoji rate limits.
  void setupLayout().then(() => {
    const jobs = [
      setupPanel(), setupBugReports(), setupLevelRoles(), setupEmojis(),
      setupApplications(), setupSuggestions(), setupLeveling(), setupMemberHub(),
      setupGameStats(), setupGiveaways(), setupGuard(), setupSupportAndRescue(),
      setupHealth(), setupCodes(), setupModeration(),
      setupCommunityFeature('languages', 'Private language selector', provisionLanguages),
    ];
    // Let normal bound panels refresh first; then clean old/static cards.
    void Promise.allSettled(jobs).then(() => {
      if (!stopping) void cleanOldBanners();
    });
  });
});
client.on(Events.InteractionCreate, interaction => {
  if (stopping) return;
  void trackWork(async () => {
    if (migrationPending) {
      await handleMigrationInteraction(interaction);
      return;
    }
    if (robloxVip && await robloxVip.handleInteraction(interaction)) {
      // The private VIP commands are handled separately from public panels.
    } else if ((interaction.isChatInputCommand?.() && interaction.commandName === 'language-set') ||
        (typeof interaction.customId === 'string' && interaction.customId.startsWith('pc:lang:'))) {
      await handleLanguageInteraction(interaction);
    } else if (typeof interaction.customId === 'string' && interaction.customId.startsWith('pc:bugs:')) {
      await handleBugReportInteraction(interaction);
    } else if (typeof interaction.customId === 'string' && interaction.customId.startsWith('pc:apply:')) {
      await handleApplicationInteraction(interaction, { audit: details => auditInteraction(interaction, details) });
    } else if (typeof interaction.customId === 'string' && interaction.customId.startsWith('pc:suggest:')) {
      await handleSuggestionInteraction(interaction);
    } else if (typeof interaction.customId === 'string' && interaction.customId.startsWith('pc:member:')) {
      await handleMemberHubInteraction(interaction);
    } else if (typeof interaction.customId === 'string' && interaction.customId.startsWith('pc:stats:')) {
      await handleGameStatsInteraction(interaction);
    } else if (typeof interaction.customId === 'string' && interaction.customId.startsWith('pc:giveaway:')) {
      await handleGiveawayInteraction(interaction);
    } else if (typeof interaction.customId === 'string' && interaction.customId.startsWith('pc:guard:')) {
      await handleGuardInteraction(interaction);
    } else if (typeof interaction.customId === 'string' && interaction.customId.startsWith('pc:support:')) {
      await handleSupportInteraction(interaction);
    } else if (typeof interaction.customId === 'string' && interaction.customId.startsWith('pc:codes:')) {
      await handleGameCodeInteraction(interaction);
    } else if (interaction.isChatInputCommand?.() && interaction.commandName === 'purge') {
      await handlePurgeInteraction(interaction);
    } else if ((typeof interaction.customId === 'string' && interaction.customId.startsWith('pc:health:')) ||
        (interaction.isChatInputCommand?.() && interaction.commandName === 'server-status')) {
      await handleServerHealthInteraction(interaction);
    } else if (interaction.isChatInputCommand?.() && ['rank', 'leaderboard'].includes(interaction.commandName)) {
      await handleLevelInteraction(interaction);
    } else {
      await handlePanelInteraction(interaction);
    }
    if (interaction.guildId && interaction.user?.id && interaction.id &&
        typeof interaction.customId === 'string' && !interaction.customId.startsWith('pc:apply:')) {
      await auditInteraction(interaction);
    }
  }).catch(() => {
    log('Interaktion konnte nicht verarbeitet werden.');
  });
});
client.on(Events.GuildMemberAdd, member => {
  if (!robloxVip || migrationPending || stopping) return;
  void trackWork(() => robloxVip.memberJoined(member)).catch(() => {
    if (!stopping) log('VIP role restoration is queued for retry.');
  });
});
client.on(Events.MessageCreate, message => {
  if (migrationPending || stopping || !client.isReady()) return;
  void trackWork(async () => {
    const result = await handleGuardMessage(message, { autoModeration: true });
    if (result?.code && performance.now() - lastGuardErrorAt > 60000) {
      log('Server-Schutz meldet: ' + result.code);
      lastGuardErrorAt = performance.now();
    }
  }).catch(() => {
    if (performance.now() - lastGuardErrorAt > 60000) {
      log('Server-Schutz prueft gespeicherte Ereignisse beim naechsten Durchlauf.');
      lastGuardErrorAt = performance.now();
    }
  });
  // Direct @mentions inside private tickets opt in to an automatic AI answer.
  // Never inspect message content or call the API for unmentioned messages.
  if (message?.mentions?.users?.has?.(client.user?.id)) {
    void trackWork(() => handleSupportAiMention(message)).catch(() => {
      // Keep user text, credential-bearing errors and private chat out of logs.
    });
  }
  void trackWork(() => handleXpMessage(message)).catch(() => {
    // Never log message text, member data, or raw Discord error objects.
    if (performance.now() - lastXpErrorAt > 60000) {
      log('XP-Verarbeitung wartet; gespeicherte Rollen-Aktionen werden erneut geprueft.');
      lastXpErrorAt = performance.now();
    }
  });
});
client.on(Events.ShardReady, () => {
  if (online()) report('bot-ready');
});
client.on(Events.ShardResume, () => {
  if (stopping) return;
  if (online()) {
    report('bot-ready');
    log('Discord-Verbindung wiederhergestellt.');
  }
});
client.on(Events.ShardDisconnect, () => { offline(); log('Discord-Verbindung getrennt; Reconnect laeuft.'); });
client.on(Events.ShardReconnecting, offline);
client.on(Events.Error, () => { log('Discord-Clientfehler; Verbindung wird ueberwacht.'); });
client.on(Events.ShardError, () => { log('Gateway-Fehler; Verbindung wird ueberwacht.'); });

// discord.js versucht Reconnects selbst. Der Watchdog greift nur ein,
// wenn der Client ueber mehrere Minuten nicht wieder bereit wird.
const watchdog = setInterval(() => {
  if (isGatewayReady(client)) {
    if (online()) report('bot-ready');
    if (moderationInitialized && !migrationPending && !stopping) void setupModeration();
    return;
  }
  offline();
  if (offlineSince !== null && performance.now() - offlineSince > 180000) {
    log('Seit ueber 3 Minuten offline. Automatischer Prozessneustart.');
    stop(1);
  }
}, 15000);
const featureRetry = work => migrationPending ? null : setInterval(work, 60000);
const layoutRetry = featureRetry(() => { void setupLayout(); });
const emojiRetry = featureRetry(() => { void setupEmojis(); });
const rolesRetry = featureRetry(() => { void setupLevelRoles(); });
const panelRetry = featureRetry(() => { void setupPanel(); });
const bugsRetry = featureRetry(() => { void setupBugReports(); });
const applicationsRetry = featureRetry(() => { void setupApplications(); });
const suggestionsRetry = featureRetry(() => { void setupSuggestions(); });
// Completed provisioning still reconciles interrupted role assignments.
const levelingRetry = featureRetry(() => { void setupLeveling(); });
const communityRetry = featureRetry(() => {
  void setupMemberHub();
  void setupGameStats();
  void setupGiveaways();
  void setupGuard();
  void setupSupportAndRescue();
  void setupHealth();
  void setupCodes();
  void setupModeration();
  void setupCommunityFeature('languages', 'Private language selector', provisionLanguages);
  if (!bannerCleanupFinished) void cleanOldBanners();
});
process.on('SIGINT', () => stop(0));
process.on('SIGTERM', () => stop(0));
// An abruptly terminated launcher closes its IPC channel without sending
// bot-stop. Do not leave an orphan connected while a restarted launcher
// prepares the next child; retain the same bounded durable-work drain.
process.on('disconnect', () => stop(0));
process.on('message', message => {
  if (message && message.type === 'bot-stop') stop(0);
});

client.login(token).catch(error => {
  // Fehlerobjekte nicht ausgeben, um Zugangsdaten nicht zu protokollieren.
  const invalid = error?.code === 'TokenInvalid' || error?.code === 4004 || error?.status === 401;
  log(invalid ? 'Bot-Token ungueltig. Bitte im Developer Portal pruefen.' : 'Login fehlgeschlagen. Neustart mit Wartezeit.');
  stop(invalid ? 78 : 1);
});
