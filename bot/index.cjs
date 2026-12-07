'use strict';

// Official bot login; channel layout is provisioned without posting messages.
const token = (process.env.DISCORD_BOT_TOKEN || '').trim();
if (!token || /\s/.test(token)) {
  console.error('DISCORD_BOT_TOKEN fehlt oder ist ungueltig.');
  process.exit(78);
}

const { Client, Events, GatewayIntentBits, ActivityType } = require('discord.js');
const { provisionServerLayout } = require('./server-layout.cjs');
const { provisionEmojis } = require('./emoji-import.cjs');
const client = new Client({
  intents: [GatewayIntentBits.Guilds],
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
let offlineSince = Date.now();
let stopping = false;
let layoutBusy = false;
let layoutComplete = false;
let emojisBusy = false;
let emojisComplete = false;

async function setupEmojis() {
  if (stopping || emojisBusy || emojisComplete || !client.isReady()) return;
  emojisBusy = true;
  try {
    const result = await provisionEmojis(client);
    emojisComplete = result.status === 'complete';
    log(emojisComplete ? 'Pet-Crackers-Emojis importiert.' : 'Emoji-Import wartet: ' + result.code);
  } catch {
    log('Emoji-Import wird spaeter erneut versucht.');
  } finally { emojisBusy = false; }
}

async function setupLayout() {
  if (stopping || layoutBusy || layoutComplete || !client.isReady()) return;
  layoutBusy = true;
  try {
    const result = await provisionServerLayout(client);
    layoutComplete = result.status === 'complete';
    log(layoutComplete ? 'Server-Kanaele eingerichtet.' : 'Server-Einrichtung wartet: ' + result.code);
  } catch {
    log('Server-Einrichtung wird spaeter erneut versucht.');
  } finally { layoutBusy = false; }
}

function online() { offlineSince = null; }
function report(type) {
  if (process.send && process.connected) {
    try { process.send({ type }, () => {}); } catch { /* Launcher already stopped. */ }
  }
}
function offline() {
  if (offlineSince === null) {
    offlineSince = Date.now();
    report('bot-offline');
  }
}
function log(message) { console.log(`[${new Date().toISOString()}] ${message}`); }
function stop(code) {
  if (stopping) return;
  stopping = true;
  clearInterval(watchdog);
  clearInterval(layoutRetry);
  clearInterval(emojiRetry);
  const deadline = setTimeout(() => process.exit(code), 5000);
  deadline.unref();
  Promise.resolve().then(() => client.destroy()).finally(() => process.exit(code));
}
client.on(Events.ClientReady, readyClient => {
  online();
  report('bot-ready');
  log(`ONLINE: ${readyClient.user.tag} | Server: ${readyClient.guilds.cache.size}`);
  // Readiness is independent of permission checks and potentially slow channel creation.
  void setupLayout().then(() => setupEmojis());
});
client.on(Events.ShardReady, online);
client.on(Events.ShardResume, () => {
  online();
  if (client.isReady()) report('bot-ready');
  log('Discord-Verbindung wiederhergestellt.');
});
client.on(Events.ShardDisconnect, () => { offline(); log('Discord-Verbindung getrennt; Reconnect laeuft.'); });
client.on(Events.ShardReconnecting, offline);
client.on(Events.Error, () => { log('Discord-Clientfehler; Verbindung wird ueberwacht.'); });
client.on(Events.ShardError, () => { log('Gateway-Fehler; Verbindung wird ueberwacht.'); });

// discord.js versucht Reconnects selbst. Der Watchdog greift nur ein,
// wenn der Client ueber mehrere Minuten nicht wieder bereit wird.
const watchdog = setInterval(() => {
  if (!client.isReady()) offline();
  if (offlineSince !== null && Date.now() - offlineSince > 180000) {
    log('Seit ueber 3 Minuten offline. Automatischer Prozessneustart.');
    stop(1);
  }
}, 15000);
const layoutRetry = setInterval(() => { void setupLayout(); }, 60000);
const emojiRetry = setInterval(() => { void setupEmojis(); }, 60000);
process.on('SIGINT', () => stop(0));
process.on('SIGTERM', () => stop(0));
process.on('message', message => {
  if (message && message.type === 'bot-stop') stop(0);
});

client.login(token).catch(error => {
  // Fehlerobjekte nicht ausgeben, um Zugangsdaten nicht zu protokollieren.
  const invalid = error?.code === 'TokenInvalid' || error?.code === 4004 || error?.status === 401;
  log(invalid ? 'Bot-Token ungueltig. Bitte im Developer Portal pruefen.' : 'Login fehlgeschlagen. Neustart mit Wartezeit.');
  stop(invalid ? 78 : 1);
});
