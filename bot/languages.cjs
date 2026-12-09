'use strict';

// Personal, private language preferences for the existing saved Discord guild.
// Persist outside versioned code so Railway/Windows restarts do not reset them.
const path = require('node:path');
const {
  ActionRowBuilder, ApplicationCommandType, MessageFlags,
  StringSelectMenuBuilder, StringSelectMenuOptionBuilder, TextDisplayBuilder,
} = require('discord.js');
const { dataDirectory, loadLayout, readJson, writeJson, lock, snowflake, problem,
  isOwnedInteractionReply } = require('./community-core.cjs');

const OPEN_ID = 'pc:lang:open';
const SELECT_ID = 'pc:lang:select';
const COMMAND = Object.freeze({
  name: 'language-set',
  description: 'Choose your private Pet Crackers bot language.',
  type: ApplicationCommandType.ChatInput,
  options: [],
  nsfw: false,
});
const LANGUAGE_ROWS = Object.freeze([
  ['en', '🇬🇧', 'English'],
  ['de', '🇩🇪', 'Deutsch'],
  ['es', '🇪🇸', 'Español'],
  ['fr', '🇫🇷', 'Français'],
  ['pt', '🇧🇷', 'Português'],
  ['it', '🇮🇹', 'Italiano'],
  ['nl', '🇳🇱', 'Nederlands'],
  ['pl', '🇵🇱', 'Polski'],
  ['tr', '🇹🇷', 'Türkçe'],
  ['ru', '🇷🇺', 'Русский'],
  ['ar', '🇸🇦', 'العربية'],
  ['hi', '🇮🇳', 'हिन्दी'],
  ['id', '🇮🇩', 'Bahasa Indonesia'],
  ['ja', '🇯🇵', '日本語'],
]);
const LANGUAGES = Object.freeze(Object.fromEntries(LANGUAGE_ROWS.map(([code, flag, name]) =>
  [code, Object.freeze({ code, flag, name })])));
const TRANSLATIONS = Object.freeze({
  en: ['Choose your language', 'Only you can see this menu. Your choice is saved for future replies.', 'Language changed to'],
  de: ['Wähle deine Sprache', 'Nur du kannst dieses Menü sehen. Deine Auswahl wird für zukünftige Antworten gespeichert.', 'Sprache geändert zu'],
  es: ['Elige tu idioma', 'Solo tú puedes ver este menú. Tu elección se guarda para futuras respuestas.', 'Idioma cambiado a'],
  fr: ['Choisis ta langue', 'Toi seul peux voir ce menu. Ton choix est enregistré pour les prochaines réponses.', 'Langue définie sur'],
  pt: ['Escolha seu idioma', 'Só você pode ver este menu. Sua escolha será salva para as próximas respostas.', 'Idioma alterado para'],
  it: ['Scegli la lingua', 'Solo tu puoi vedere questo menu. La scelta viene salvata per le risposte future.', 'Lingua impostata su'],
  nl: ['Kies je taal', 'Alleen jij kunt dit menu zien. Je keuze wordt opgeslagen voor toekomstige antwoorden.', 'Taal gewijzigd naar'],
  pl: ['Wybierz język', 'Tylko Ty widzisz to menu. Twój wybór zostanie zapisany na przyszłość.', 'Zmieniono język na'],
  tr: ['Dilini seç', 'Bu menüyü sadece sen görebilirsin. Seçimin sonraki yanıtlar için kaydedilir.', 'Dil değiştirildi:'],
  ru: ['Выберите язык', 'Это меню видно только вам. Выбор сохраняется для следующих ответов.', 'Язык изменён на'],
  ar: ['اختر لغتك', 'هذه القائمة مرئية لك فقط. سيُحفظ اختيارك للردود القادمة.', 'تم تغيير اللغة إلى'],
  hi: ['अपनी भाषा चुनें', 'यह मेनू केवल आपको दिखाई देता है। आपकी पसंद आगे के जवाबों के लिए सेव होगी।', 'भाषा बदल दी गई:'],
  id: ['Pilih bahasa Anda', 'Hanya Anda yang dapat melihat menu ini. Pilihan disimpan untuk balasan berikutnya.', 'Bahasa diubah menjadi'],
  ja: ['言語を選択', 'このメニューはあなただけに表示されます。選択は次回以降の返信に保存されます。', '言語を変更しました:'],
});
const statePath = dir => path.join(dir, 'member-languages.json');
const lockKey = dir => dir + ':member-languages';

function validateState(state, guildId, botId) {
  if (!state || state.schema !== 1 || state.guildId !== guildId || state.botId !== botId ||
      !snowflake(guildId) || !snowflake(botId) ||
      (state.commandId !== null && !snowflake(state.commandId)) ||
      !state.members || typeof state.members !== 'object' || Array.isArray(state.members) ||
      Object.keys(state.members).length > 10000 ||
      Object.entries(state.members).some(([id, code]) => !snowflake(id) || !Object.hasOwn(LANGUAGES, code))) {
    throw problem('STATE_INVALID');
  }
  return state;
}
async function loadState(dir, guildId, botId) {
  const saved = await readJson(statePath(dir), 512 * 1024);
  return saved ? validateState(saved, guildId, botId)
    : { schema: 1, guildId, botId, commandId: null, members: {} };
}
async function getUserLocale(guildId, userId, options = {}) {
  if (!snowflake(guildId) || !snowflake(userId)) return 'en';
  const dir = dataDirectory(options);
  const state = await readJson(statePath(dir), 512 * 1024);
  if (!state) return 'en';
  if (state.schema !== 1 || state.guildId !== guildId || !snowflake(state.botId) ||
      !state.members || typeof state.members !== 'object' || Array.isArray(state.members) ||
      Object.keys(state.members).length > 10000 ||
      (state.commandId !== null && !snowflake(state.commandId))) throw problem('STATE_INVALID');
  const code = state.members[userId];
  if (code !== undefined && !Object.hasOwn(LANGUAGES, code)) throw problem('STATE_INVALID');
  return code || 'en';
}
async function saveUserLocale(guildId, botId, userId, code, options = {}) {
  if (!snowflake(guildId) || !snowflake(botId) || !snowflake(userId) || !Object.hasOwn(LANGUAGES, code))
    throw problem('STATE_INVALID');
  const dir = dataDirectory(options);
  return lock(lockKey(dir), async () => {
    const state = await loadState(dir, guildId, botId);
    if (!Object.hasOwn(state.members, userId) && Object.keys(state.members).length >= 10000)
      throw problem('LANGUAGE_CAPACITY');
    state.members[userId] = code;
    await writeJson(statePath(dir), state);
    return code;
  });
}
function languageMenu(current = 'en', saved = false) {
  const code = Object.hasOwn(LANGUAGES, current) ? current : 'en';
  const [heading, description, confirmation] = TRANSLATIONS[code];
  const options = LANGUAGE_ROWS.map(([key, flag, name]) =>
    new StringSelectMenuOptionBuilder().setValue(key).setLabel(name)
      .setEmoji({ name: flag }).setDefault(key === code));
  const select = new StringSelectMenuBuilder().setCustomId(SELECT_ID)
    .setPlaceholder('🌐 Change Language / Sprache ändern')
    .setMinValues(1).setMaxValues(1).addOptions(options);
  return {
    flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
    allowedMentions: { parse: [], repliedUser: false },
    components: [
      new TextDisplayBuilder().setContent('## 🌐 ' + heading).toJSON(),
      new TextDisplayBuilder().setContent(
        (saved ? '✅ **' + confirmation + ' ' + LANGUAGES[code].flag + ' ' + LANGUAGES[code].name + '**\n\n' : '') +
        description).toJSON(),
      new ActionRowBuilder().addComponents(select).toJSON(),
    ],
  };
}
async function provisionLanguages(client, options = {}) {
  try {
    const dir = dataDirectory(options);
    const context = await loadLayout(client, dir);
    return lock(lockKey(dir), async () => {
      const state = await loadState(dir, context.guild.id, context.botId);
      const all = await context.guild.commands.fetch();
      if (!all || typeof all.values !== 'function') throw problem('COMMAND_STATE_UNCERTAIN');
      const matches = [...all.values()].filter(command => command.name === COMMAND.name);
      if (matches.length > 1 || matches.some(command =>
        command.applicationId !== context.botId || command.guildId !== context.guild.id ||
        command.type !== COMMAND.type ||
        (state.commandId && command.id !== state.commandId))) throw problem('COMMAND_NAME_CONFLICT');
      if (state.commandId && matches.length === 0) throw problem('SAVED_COMMAND_UNAVAILABLE');
      let command = matches[0];
      if (!command) command = await context.guild.commands.create(COMMAND);
      if (!snowflake(command?.id) || command.applicationId !== context.botId ||
          command.guildId !== context.guild.id || command.name !== COMMAND.name)
        throw problem('COMMAND_STATE_UNCERTAIN');
      if (state.commandId !== command.id) {
        state.commandId = command.id;
        await writeJson(statePath(dir), state);
      }
      return { status: 'complete' };
    });
  } catch (error) {
    return { status: 'pending', code: /^[A-Z_]{1,60}$/.test(error?.code || '') ? error.code : 'LANGUAGE_RETRY_PENDING' };
  }
}
function isPrivateMenu(interaction, botId) {
  // Ephemeral Discord interaction messages are authored by the bot but
  // delivered through the bot's own application webhook. Reject foreign
  // webhooks rather than rejecting every legitimate private menu.
  return isOwnedInteractionReply(interaction.message, botId, [SELECT_ID]);
}
function editLanguageMenu(locale, saved = false) {
  const { flags, ...payload } = languageMenu(locale, saved);
  // A deferred reply/update is already ephemeral. The edit only adds V2.
  return { ...payload, flags: MessageFlags.IsComponentsV2 };
}
function languageError(message) {
  // Existing Components V2 messages cannot be edited into legacy content.
  return {
    flags: MessageFlags.IsComponentsV2,
    components: [new TextDisplayBuilder().setContent('⚠️ ' + message).toJSON()],
    allowedMentions: { parse: [], repliedUser: false },
  };
}
async function handleLanguageInteraction(interaction, options = {}) {
  const command = interaction?.isChatInputCommand?.() && interaction.commandName === COMMAND.name;
  const opening = interaction?.isButton?.() && interaction.customId === OPEN_ID;
  const selecting = interaction?.isStringSelectMenu?.() && interaction.customId === SELECT_ID;
  if (!(command || opening || selecting) || interaction.deferred || interaction.replied ||
      !snowflake(interaction.guildId) || !snowflake(interaction.user?.id) || interaction.user.bot)
    return false;

  // Acknowledge before disk, Discord guild lookups or validation, always
  // inside Discord's initial interaction deadline.
  try {
    if (selecting) await interaction.deferUpdate();
    else await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  } catch {
    // A lost initial ACK may already have reached Discord. Never retry it.
    return true;
  }
  try {
    const dir = dataDirectory(options);
    const context = await loadLayout(interaction.client, dir);
    if (context.guild.id !== interaction.guildId) throw problem('GUILD_BINDING_CONFLICT');
    const state = await loadState(dir, context.guild.id, context.botId);
    if (command && (!snowflake(state.commandId) || state.commandId !== interaction.commandId))
      throw problem('COMMAND_STATE_UNCERTAIN');
    if (opening) {
      // Only the saved, bot-owned welcome panel may start a menu.
      const panel = await readJson(path.join(dir, 'community-panel.json'), 32768);
      if (panel?.guildId !== context.guild.id || panel?.channelId !== interaction.channelId ||
          panel?.messageId !== interaction.message?.id || interaction.message?.author?.id !== context.botId ||
          interaction.message?.webhookId || interaction.message?.webhook_id)
        throw problem('PANEL_MESSAGE_CONFLICT');
    }
    if (selecting) {
      if (!isPrivateMenu(interaction, context.botId)) throw problem('MENU_NOT_OWNED');
      const value = interaction.values?.[0];
      if (interaction.values?.length !== 1 || !Object.hasOwn(LANGUAGES, value))
        throw problem('INVALID_LANGUAGE');
      await saveUserLocale(context.guild.id, context.botId, interaction.user.id, value, options);
      await interaction.editReply(editLanguageMenu(value, true));
    } else {
      const current = await getUserLocale(context.guild.id, interaction.user.id, options);
      await interaction.editReply(editLanguageMenu(current));
    }
  } catch {
    // Never leave an acknowledged interaction hanging or leak private state.
    await interaction.editReply(languageError('Language settings could not be updated. Please open /language-set again.'))
      .catch(() => {});
  }
  return true;
}
module.exports = {
  LANGUAGES, LANGUAGE_ROWS, OPEN_ID, SELECT_ID, COMMAND, languageMenu,
  getUserLocale, saveUserLocale, provisionLanguages, handleLanguageInteraction,
};
