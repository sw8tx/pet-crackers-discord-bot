'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {
  ApplicationCommand, ApplicationCommandManager, ChannelType, Collection, MessageFlags,
  MessageType, OverwriteType, PermissionsBitField, PermissionFlagsBits: P,
} = require('../bot/node_modules/discord.js');
const { LEVEL_ROLES_VERSION, LEVEL_ROLES } = require('../bot/level-roles.cjs');
const {
  LEVELING_VERSION, COMMANDS, levelForXp, xpForLevel, milestoneForLevel,
  buildRank, buildLeaderboard, provisionLeveling, handleXpMessage, handleLevelInteraction, readMemberProgress,
  initializeFreshXpAfterCloudMove,
} = require('../bot/leveling.cjs');

const GUILD_ID = '100000000000000001';
const OTHER_GUILD_ID = '100000000000000002';
const BOT_ID = '300000000000000001';
const USER_ID = '500000000000000001';
const USER_2 = '500000000000000002';
const GENERAL_ID = '200000000000000001';
const MEDIA_ID = '200000000000000002';
const TIME = Date.parse('2026-12-07T18:00:00Z');
const options = env => ({ dataDir: env.dataDir, now: () => env.clock });
const statePath = env => path.join(env.dataDir, 'leveling.json');
const readState = env => fs.readFile(statePath(env), 'utf8').then(JSON.parse);
const writeState = (env, value) => fs.writeFile(statePath(env), JSON.stringify(value));
const run = env => provisionLeveling(env.client, options(env));
const xp = (env, message) => handleXpMessage(message, options(env));
function snowflake(timestamp, sequence) { return (((BigInt(timestamp) - 1420070400000n) << 22n) + BigInt(sequence)).toString(); }

async function environment(t, { provision = true } = {}) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pet-crackers-leveling-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const env = { dataDir, clock: TIME, sequence: 0, mutations: [], roleFetches: 0, memberFetches: 0, commandMutations: [] };
  const guild = { id: GUILD_ID, available: true };
  const client = { user: { id: BOT_ID }, application: { id: BOT_ID }, guilds: { cache: new Collection([[GUILD_ID, guild]]) } };
  guild.client = client;
  env.guild = guild;
  env.client = client;
  const roles = new Collection();
  const roleIds = {};
  const addRole = (id, name, position, permissions = 0n) => {
    const role = { id, name, position, managed: false, permissions: new PermissionsBitField(permissions), guild };
    roles.set(id, role);
    return role;
  };
  addRole(GUILD_ID, '@everyone', 0);
  LEVEL_ROLES.forEach((spec, index) => {
    const id = (400000000000000001n + BigInt(index)).toString();
    roleIds[spec.level] = id;
    addRole(id, spec.name, index + 1);
  });
  env.roleIds = roleIds;
  env.roles = roles;
  env.manualRole = addRole('400000000000000099', 'Moderator', 20, P.ManageMessages);
  env.me = { id: BOT_ID, permissions: new PermissionsBitField([P.ManageRoles]), roles: { highest: { comparePositionTo: role => 100 - role.position } } };
  const members = new Map([[USER_ID, new Set([GUILD_ID])], [USER_2, new Set([GUILD_ID])]]);
  env.members = members;
  guild.roles = {
    cache: roles, everyone: roles.get(GUILD_ID),
    async fetch() { env.roleFetches++; if (env.rolesError) throw env.rolesError; return env.rolesResult ?? new Collection(roles); },
    create() { assert.fail('XP must not create roles.'); }, edit() { assert.fail('XP must not edit roles.'); },
    setPositions() { assert.fail('XP must not reorder roles.'); },
  };
  guild.members = {
    me: env.me,
    async fetchMe(fetchOptions) { assert.equal(fetchOptions.force, true); return env.me; },
    async fetch(fetchOptions) {
      assert.equal(typeof fetchOptions.user, 'string', 'Only individual member REST fetch is permitted.');
      assert.equal(fetchOptions.force, true);
      assert.equal(fetchOptions.cache, false);
      env.memberFetches++;
      if (env.memberError) throw env.memberError;
      const authoritative = members.get(fetchOptions.user);
      if (!authoritative) throw Object.assign(new Error('Unknown member'), { code: 10007, status: 404 });
      const mutate = async (kind, id) => {
        assert.equal(typeof id, 'string', 'Singular role PUT/DELETE only.');
        assert.ok(Object.values(roleIds).includes(id), 'Only exact saved milestone role IDs can be changed.');
        await env.beforeRoleMutation?.(kind, id);
        env.mutations.push({ kind, id, userId: fetchOptions.user });
        if (env.rejectRoleOnce?.kind === kind) {
          const error = env.rejectRoleOnce.error;
          env.rejectRoleOnce = null;
          throw error;
        }
        if (kind === 'add') authoritative.add(id);
        else authoritative.delete(id);
        if (env.loseRoleResponseOnce === kind) {
          env.loseRoleResponseOnce = null;
          throw Object.assign(new Error('Lost response after successful role mutation'), { code: 'ECONNRESET' });
        }
      };
      return {
        id: fetchOptions.user, guild, user: { id: fetchOptions.user, bot: false },
        roles: {
          cache: new Collection([...authoritative].map(id => [id, roles.get(id)])),
          add: id => mutate('add', id), remove: id => mutate('remove', id),
          set() { assert.fail('XP must preserve unrelated/manual roles; roles.set is forbidden.'); },
        },
      };
    },
  };
  const channels = new Collection([GENERAL_ID, MEDIA_ID].map(id => [id, {
    id, guildId: GUILD_ID, type: ChannelType.GuildText, permissionOverwrites: { cache: new Collection() },
  }]));
  env.channels = channels;
  env.channelFetches = 0;
  guild.channels = {
    cache: new Collection(channels),
    async fetch() {
      env.channelFetches++;
      await env.beforeChannelFetch?.();
      if (env.channelError) throw env.channelError;
      return env.channelResult ?? new Collection(channels);
    },
  };
  const commands = new Collection();
  env.commands = commands;
  let commandCounter = 600000000000000000n;
  env.addCommand = (data, id = (++commandCounter).toString()) => {
    const raw = ApplicationCommandManager.transformCommand(data);
    if (env.apiDefaultFields) {
      raw.name_localizations = null;
      raw.description_localizations = null;
      raw.default_member_permissions = null;
      raw.options = raw.options?.map(option => {
        const normalized = { ...option, name_localizations: null, description_localizations: null };
        delete normalized.required;
        delete normalized.autocomplete;
        return normalized;
      });
    }
    const command = new ApplicationCommand(client, {
      ...JSON.parse(JSON.stringify(raw)), id, application_id: BOT_ID, guild_id: GUILD_ID,
    }, guild);
    commands.set(id, command);
    return command;
  };
  guild.commands = {
    cache: commands,
    async fetch() { if (env.commandFetchError) throw env.commandFetchError; return new Collection(commands); },
    async create(data) {
      env.commandMutations.push({ kind: 'create', name: data.name });
      assert.ok(['rank', 'leaderboard'].includes(data.name));
      const command = env.addCommand(data);
      if (env.loseCommandResponseOnce) {
        env.loseCommandResponseOnce = false;
        throw Object.assign(new Error('Lost command response'), { code: 'ECONNRESET' });
      }
      return command;
    },
    async edit(id, data) { env.commandMutations.push({ kind: 'edit', name: data.name, id }); return env.addCommand(data, id); },
    set() { assert.fail('Bulk command registration is forbidden.'); },
    delete() { assert.fail('Other commands must remain untouched.'); },
  };
  await fs.writeFile(path.join(dataDir, 'server-layout.json'), JSON.stringify({
    schema: 1, guildId: GUILD_ID, categoryIds: {}, channelIds: { general: GENERAL_ID, media: MEDIA_ID }, completedVersion: null,
  }));
  await fs.writeFile(path.join(dataDir, 'level-roles.json'), JSON.stringify({
    schema: 1, version: LEVEL_ROLES_VERSION, guildId: GUILD_ID, roleIds, completedVersion: LEVEL_ROLES_VERSION,
  }));
  if (provision) assert.equal((await run(env)).status, 'complete');
  return env;
}
function message(env, changes = {}) {
  return {
    id: snowflake(env.clock, ++env.sequence), guildId: GUILD_ID, channelId: GENERAL_ID, client: env.client,
    createdTimestamp: env.clock, type: MessageType.Default, system: false, partial: false,
    author: { id: USER_ID, bot: false }, webhookId: null, ...changes,
  };
}
async function seedXp(env, amount, changes = {}, userId = USER_ID) {
  const state = await readState(env);
  state.members[userId] = {
    xp: amount, lastMessageId: null, lastAwardAt: 0, ownedRoleIds: [], roleAttempt: null,
    roleWork: false, nextRoleRetryAt: 0, roleFailures: 0, ...changes,
  };
  await writeState(env, state);
}
function allText(payload) { return payload.components.filter(component => component.type === 10).map(component => component.content).join('\n'); }

test('cumulative curve, all seven milestones, cap and clean SDK Components V2 rank/leaderboard payloads', () => {
  for (const level of [0, 1, 5, 10, 25, 50, 75, 100]) {
    assert.equal(xpForLevel(level), 100 * level ** 2);
    assert.equal(levelForXp(xpForLevel(level)), level);
    if (level > 0) assert.equal(levelForXp(xpForLevel(level) - 1), level - 1);
  }
  assert.equal(levelForXp(1_000_001), 100);
  assert.equal(milestoneForLevel(0), null);
  assert.equal(milestoneForLevel(24), 10);
  assert.equal(milestoneForLevel(75), 75);
  assert.throws(() => levelForXp(-1), TypeError);
  assert.throws(() => xpForLevel(101), TypeError);
  const rank = buildRank(USER_ID, 105, { general: GENERAL_ID, media: MEDIA_ID });
  assert.equal(rank.flags, MessageFlags.IsComponentsV2);
  assert.deepEqual(rank.allowedMentions, { parse: [], repliedUser: false });
  assert.equal(rank.content, undefined);
  assert.equal(rank.embeds, undefined);
  assert.ok(rank.components.every(component => [10, 12, 14].includes(component.type)), 'Use flat native text, gallery and separators without a filled card.');
  for (const [payload, asset, description] of [
    [rank, 'levels', 'Pet Crackers Level Perks'],
    [buildLeaderboard({}), 'leaderboard', 'Pet Crackers Leaderboard'],
  ]) {
    assert.equal(payload.components[0].type, 10, 'Keep the heading readable independently of the artwork.');
    const galleries = payload.components.filter(component => component.type === 12);
    assert.equal(galleries.length, 1);
    assert.equal(galleries[0].items[0].media.url,
      'https://raw.githubusercontent.com/sw8tx/pet-crackers-discord-bot/main/assets/panels/community-red-1/' + asset + '.webp');
    assert.equal(galleries[0].items[0].description, description);
  }
  assert.match(allText(rank), /Level 1.*105 XP/);
  assert.match(allText(rank), /295 XP until Level 2/);
  assert.match(allText(rank), /Level 5 · 2,395 XP/);
  assert.match(allText(buildRank(USER_ID, 1_000_000)), /Maximum level reached/);
  const members = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [(BigInt(USER_ID) + BigInt(i)).toString(), { xp: i * 100 }]));
  const leaderboard = allText(buildLeaderboard(members));
  assert.equal((leaderboard.match(/<@/g) || []).length, 10);
  assert.ok(leaderboard.indexOf('<@500000000000000012>') < leaderboard.indexOf('<@500000000000000011>'));
  assert.match(allText(buildLeaderboard({})), /first page/);
});

test('registers exactly two guild commands once and preserves every unrelated command', async t => {
  const env = await environment(t, { provision: false });
  const foreign = env.addCommand({ name: 'help', type: 1, description: 'An existing unrelated feature.' });
  assert.equal((await run(env)).status, 'complete');
  assert.deepEqual(env.commandMutations.map(item => item.name), ['rank', 'leaderboard']);
  const state = await readState(env);
  assert.equal(state.version, LEVELING_VERSION);
  assert.equal(state.guildId, GUILD_ID);
  assert.equal(state.botId, BOT_ID);
  assert.equal(state.activatedAt, TIME);
  assert.equal((await run(env)).status, 'complete');
  assert.equal(env.commandMutations.length, 2);
  assert.equal(env.commands.get(foreign.id), foreign);
  assert.equal(env.mutations.length, 0);
});

test('command-name conflicts fail closed before any create; known manual edits and deletions remain untouched', async t => {
  for (const change of [
    { description: 'An unrelated rank feature.' },
    { defaultMemberPermissions: P.Administrator },
    { options: [] },
    { type: 2, description: '' },
  ]) {
    const env = await environment(t, { provision: false });
    const command = env.addCommand({ ...COMMANDS[0], ...change });
    const result = await run(env);
    assert.equal(result.code, 'COMMAND_NAME_CONFLICT');
    assert.equal(env.commandMutations.length, 0);
    assert.equal(env.commands.get(command.id), command);
  }
  const env = await environment(t);
  const state = await readState(env);
  const command = env.commands.get(state.commands.rank.id);
  command.description = 'Manually changed by the owner.';
  assert.equal((await run(env)).code, 'COMMAND_NAME_CONFLICT');
  assert.equal(command.description, 'Manually changed by the owner.');
  env.commands.delete(command.id);
  assert.equal((await run(env)).code, 'SAVED_COMMAND_UNAVAILABLE');
  assert.equal(env.commandMutations.length, 2);
});

test('a deleted, changed or unavailable rank command does not block already earned level-role recovery', async t => {
  for (const kind of ['deleted', 'changed', 'unavailable']) {
    const env = await environment(t);
    await seedXp(env, 105, { roleWork: true });
    const before = await readState(env);
    const command = env.commands.get(before.commands.rank.id);
    if (kind === 'deleted') env.commands.delete(command.id);
    if (kind === 'changed') command.description = 'A deliberate manual command change.';
    if (kind === 'unavailable') env.commandFetchError = Object.assign(new Error('Command service unavailable'), { code: 'ECONNRESET' });
    const result = await run(env);
    assert.equal(result.status, 'pending', 'An unresolved command problem must remain visible.');
    assert.equal(result.code, { deleted: 'SAVED_COMMAND_UNAVAILABLE', changed: 'COMMAND_NAME_CONFLICT', unavailable: 'LEVELING_RETRY_PENDING' }[kind]);
    assert.equal(result.reconciled, 1, kind);
    assert.equal(result.pendingRoles, 0, kind);
    const saved = await readState(env);
    assert.equal(saved.members[USER_ID].xp, 105);
    assert.equal(saved.members[USER_ID].roleWork, false);
    assert.ok(env.members.get(USER_ID).has(env.roleIds[1]));
    assert.deepEqual(saved.commands, before.commands, 'Command ownership/configuration is not repaired or reset.');
    assert.equal(env.commandMutations.length, 2);
    assert.equal(env.mutations.length, 1);
    assert.equal((await run(env)).status, 'pending');
    assert.equal(env.mutations.length, 1, 'A subsequent pass cannot repeat a finished role grant.');
    if (kind === 'deleted') assert.equal(env.commands.has(command.id), false);
    if (kind === 'changed') assert.equal(command.description, 'A deliberate manual command change.');
  }
});

test('lost command POST response recovers the exact command without duplication or changing other commands', async t => {
  const env = await environment(t, { provision: false });
  env.loseCommandResponseOnce = true;
  assert.equal((await run(env)).status, 'pending');
  const first = [...env.commands.values()][0];
  assert.equal(first.name, 'rank');
  assert.equal((await readState(env)).commands.rank, undefined);
  assert.equal((await run(env)).status, 'complete');
  assert.equal((await readState(env)).commands.rank.id, first.id);
  assert.equal(env.commandMutations.length, 2);
  assert.equal(env.commands.size, 2);
});

test('a missing XP index with surviving owned commands cannot initialize empty progress', async t => {
  for (const retained of ['both', 'rank', 'leaderboard']) {
    const env = await environment(t);
    await seedXp(env, 12345, { roleWork: true });
    if (retained !== 'both') for (const [id, command] of env.commands) if (command.name !== retained) env.commands.delete(id);
    await fs.unlink(statePath(env));
    const commandMutations = env.commandMutations.length;
    assert.equal((await run(env)).code, 'STATE_INVALID', retained);
    await assert.rejects(fs.stat(statePath(env)), { code: 'ENOENT' });
    assert.equal(env.commandMutations.length, commandMutations, retained);
    assert.equal(env.mutations.length, 0, retained);
  }
});

test('uncertain first-install command lookup leaves the missing XP index untouched', async t => {
  const env = await environment(t, { provision: false });
  env.commandFetchError = Object.assign(new Error('Lookup unavailable'), { code: 'ECONNRESET' });
  assert.equal((await run(env)).status, 'pending');
  await assert.rejects(fs.stat(statePath(env)), { code: 'ENOENT' });
  assert.equal(env.commandMutations.length, 0);
  env.commandFetchError = null;
  const fetchCommands = env.guild.commands.fetch;
  env.guild.commands.fetch = async () => new Collection([['600000000000000001', null]]);
  assert.equal((await run(env)).code, 'COMMAND_STATE_UNCERTAIN');
  await assert.rejects(fs.stat(statePath(env)), { code: 'ENOENT' });
  env.guild.commands.fetch = fetchCommands;
  assert.equal((await run(env)).status, 'complete');
});

const RECOVERY_ID = '0123456789abcdef01234567';
const receiptPath = env => path.join(env.dataDir, 'leveling-recovery.json');
const recoveryOptions = (env, more = {}) => ({ ...options(env), recoveryId: RECOVERY_ID, assertCanCommit() {}, ...more });
const recover = (env, more = {}) => initializeFreshXpAfterCloudMove(env.client, recoveryOptions(env, more));
async function recoveryEnvironment(t) {
  const env = await environment(t, { provision: false });
  env.guild.fetch = async () => env.guild;
  for (const spec of COMMANDS) env.addCommand(spec);
  return env;
}
async function assertRecoveryAbsent(env) {
  await assert.rejects(fs.lstat(statePath(env)), { code: 'ENOENT' });
  await assert.rejects(fs.lstat(receiptPath(env)), { code: 'ENOENT' });
  assert.equal(env.commandMutations.length, 0);
  assert.equal(env.mutations.length, 0);
}

test('authorized cloud XP recovery binds existing SDK commands once and preserves every current role', async t => {
  const env = await recoveryEnvironment(t);
  env.members.get(USER_ID).add(env.roleIds[50]);
  env.members.get(USER_ID).add(env.manualRole.id);
  const memberships = [...env.members.get(USER_ID)];
  const commandIds = [...env.commands.keys()];
  assert.equal((await run(env)).code, 'STATE_INVALID', 'The live missing-index failure is reproduced before recovery.');
  let guards = 0;
  assert.deepEqual(await recover(env, { assertCanCommit() { guards++; } }), { status: 'initialized' });
  assert.equal(guards, 2);
  const saved = await readState(env);
  assert.equal(saved.recoveryId, RECOVERY_ID);
  assert.equal(saved.activatedAt, TIME);
  assert.deepEqual(saved.members, {});
  assert.deepEqual(Object.values(saved.commands).map(command => command.id), commandIds);
  assert.deepEqual([...env.members.get(USER_ID)], memberships);
  assert.equal(env.roleFetches, 0); assert.equal(env.memberFetches, 0);
  assert.equal(env.mutations.length, 0); assert.equal(env.commandMutations.length, 0);
  assert.equal((await run(env)).status, 'complete');
  await xp(env, message(env));
  assert.equal((await readState(env)).members[USER_ID].xp, 15);
  assert.deepEqual([...env.members.get(USER_ID)], memberships, 'New XP never removes unknown ownership of old roles.');
});

test('authorized cloud XP recovery preserves valid state and refuses corrupt or foreign state unchanged', async t => {
  const env = await environment(t);
  await seedXp(env, 1234);
  const bytes = await fs.readFile(statePath(env), 'utf8');
  assert.deepEqual(await recover(env), { status: 'existing-state-preserved' });
  assert.equal(await fs.readFile(statePath(env), 'utf8'), bytes);
  await assert.rejects(fs.lstat(receiptPath(env)), { code: 'ENOENT' });
  for (const invalid of ['{', '{}', JSON.stringify({ ...JSON.parse(bytes), guildId: OTHER_GUILD_ID }),
    JSON.stringify({ ...JSON.parse(bytes), botId: USER_ID }), JSON.stringify({ ...JSON.parse(bytes), recoveryId: 'bad' })]) {
    await fs.writeFile(statePath(env), invalid);
    await assert.rejects(recover(env));
    assert.equal(await fs.readFile(statePath(env), 'utf8'), invalid);
    await assert.rejects(fs.lstat(receiptPath(env)), { code: 'ENOENT' });
  }
  assert.equal(env.commandMutations.length, 2); assert.equal(env.mutations.length, 0);
});

test('authorized cloud XP recovery requires exact fresh guild, bot and authoritative command evidence', async t => {
  for (const kind of ['wrong-guild', 'wrong-application', 'expected-guild', 'expected-bot', 'unavailable',
    'malformed', 'foreign-command', 'wrong-command-guild', 'changed-command', 'duplicate-command', 'bad-command-key']) {
    await t.test(kind, async t => {
      const env = await recoveryEnvironment(t);
      let extra = {};
      if (kind === 'wrong-guild') env.guild.fetch = async () => ({ ...env.guild, id: OTHER_GUILD_ID });
      if (kind === 'wrong-application') env.client.application.id = USER_ID;
      if (kind === 'expected-guild') extra.expectedGuildId = OTHER_GUILD_ID;
      if (kind === 'expected-bot') extra.expectedBotId = USER_ID;
      if (kind === 'unavailable') env.commandFetchError = Object.assign(new Error('Unavailable'), { code: 'ECONNRESET' });
      if (kind === 'malformed') env.guild.commands.fetch = async () => new Collection([['600000000000000001', null]]);
      const rank = [...env.commands.values()].find(command => command.name === 'rank');
      if (kind === 'foreign-command') rank.applicationId = USER_ID;
      if (kind === 'wrong-command-guild') rank.guildId = OTHER_GUILD_ID;
      if (kind === 'changed-command') rank.description = 'A deliberate staff edit.';
      if (kind === 'duplicate-command') env.addCommand(COMMANDS[0]);
      if (kind === 'bad-command-key') { env.commands.delete(rank.id); env.commands.set('600000000000000099', rank); }
      await assert.rejects(recover(env, extra));
      await assertRecoveryAbsent(env);
    });
  }
});

test('authorized cloud XP recovery rejects a changed saved binding after its remote reads', async t => {
  const env = await recoveryEnvironment(t);
  const fetchCommands = env.guild.commands.fetch;
  env.guild.commands.fetch = async () => {
    const result = await fetchCommands();
    const file = path.join(env.dataDir, 'server-layout.json');
    const layout = JSON.parse(await fs.readFile(file, 'utf8'));
    layout.channelIds.general = '200000000000000099';
    await fs.writeFile(file, JSON.stringify(layout));
    return result;
  };
  await assert.rejects(recover(env), { code: 'GUILD_BINDING_CONFLICT' });
  await assertRecoveryAbsent(env);
});

test('authorized cloud XP recovery leaves ordinary first installation to normal provisioning', async t => {
  const env = await recoveryEnvironment(t);
  env.commands.clear();
  assert.deepEqual(await recover(env), { status: 'not-required' });
  await assertRecoveryAbsent(env);
  assert.equal((await run(env)).status, 'complete');
  assert.equal((await readState(env)).recoveryId, undefined);
});

test('authorized cloud XP recovery requires a request nonce and a synchronous commit guard', async t => {
  for (const extra of [{ recoveryId: '' }, { recoveryId: 'not-an-accepted-request' }, { assertCanCommit: undefined },
    { assertCanCommit: true }, { assertCanCommit: () => false }, { assertCanCommit: async () => true },
    { assertCanCommit: async () => { throw new Error('Rejected asynchronous guard'); } }]) {
    const env = await recoveryEnvironment(t);
    await assert.rejects(recover(env, extra), { code: 'STATE_INVALID' });
    await assertRecoveryAbsent(env);
  }
});

test('authorized cloud XP recovery accepts either one surviving exact rank command without deleting it', async t => {
  for (const retained of ['rank', 'leaderboard']) {
    const env = await recoveryEnvironment(t);
    for (const [id, command] of env.commands) if (command.name !== retained) env.commands.delete(id);
    const retainedId = [...env.commands.keys()][0];
    assert.deepEqual(await recover(env), { status: 'initialized' });
    assert.equal((await readState(env)).commands[retained].id, retainedId);
    assert.equal(env.commandMutations.length, 0);
    assert.equal((await run(env)).status, 'complete');
    assert.equal(env.commandMutations.length, 1, 'Only the other absent command is registered normally.');
    assert.equal(env.commands.get(retainedId).name, retained);
  }
});

test('authorized cloud XP recovery is serialized and a restarted helper preserves newer XP', async t => {
  const env = await recoveryEnvironment(t);
  const results = await Promise.all([recover(env), recover(env)]);
  assert.deepEqual(results.map(result => result.status), ['initialized', 'already-initialized']);
  await seedXp(env, 999);
  const before = await fs.readFile(statePath(env), 'utf8');
  const modulePath = require.resolve('../bot/leveling.cjs');
  const cached = require.cache[modulePath];
  delete require.cache[modulePath];
  const restarted = require(modulePath);
  require.cache[modulePath] = cached;
  assert.deepEqual(await restarted.initializeFreshXpAfterCloudMove(env.client, recoveryOptions(env)), { status: 'already-initialized' });
  assert.equal(await fs.readFile(statePath(env), 'utf8'), before);
  assert.equal(env.commandMutations.length, 0); assert.equal(env.mutations.length, 0);
});

test('authorized cloud XP recovery receipt prevents later missing-index resets even after all commands disappear', async t => {
  const env = await recoveryEnvironment(t);
  await recover(env);
  const receipt = await fs.readFile(receiptPath(env), 'utf8');
  await fs.unlink(statePath(env));
  env.commands.clear();
  await assert.rejects(recover(env), { code: 'XP_RECOVERY_ALREADY_ATTEMPTED' });
  await assert.rejects(recover(env, { recoveryId: 'fedcba9876543210fedcba98' }), { code: 'STATE_INVALID' });
  assert.equal((await run(env)).code, 'STATE_INVALID');
  await assert.rejects(fs.lstat(statePath(env)), { code: 'ENOENT' });
  assert.equal(await fs.readFile(receiptPath(env), 'utf8'), receipt);
  assert.equal(env.commandMutations.length, 0); assert.equal(env.mutations.length, 0);
});

test('authorized cloud XP recovery reconciles an exact successful publication whose response was lost', async t => {
  const env = await recoveryEnvironment(t);
  const link = fs.link;
  let attempts = 0;
  t.mock.method(fs, 'link', async (source, destination) => {
    attempts++;
    await link(source, destination);
    throw Object.assign(new Error('Lost local result'), { code: 'EIO' });
  });
  assert.deepEqual(await recover(env), { status: 'initialized', recoveredWrite: true });
  assert.deepEqual(await recover(env), { status: 'already-initialized' });
  assert.equal(attempts, 1);
  assert.equal((await run(env)).status, 'complete');
});

test('authorized cloud XP recovery never repeats an uncertain absent publication', async t => {
  const env = await recoveryEnvironment(t);
  let attempts = 0;
  t.mock.method(fs, 'link', async () => { attempts++; throw Object.assign(new Error('Uncertain write'), { code: 'EIO' }); });
  await assert.rejects(recover(env), { code: 'XP_RECOVERY_WRITE_UNCERTAIN' });
  await assert.rejects(recover(env), { code: 'XP_RECOVERY_ALREADY_ATTEMPTED' });
  assert.equal(attempts, 1);
  await assert.rejects(fs.lstat(statePath(env)), { code: 'ENOENT' });
  assert.equal((await run(env)).code, 'STATE_INVALID');
});

test('authorized cloud XP recovery preserves an index that appears at the final publish boundary', async t => {
  const env = await recoveryEnvironment(t);
  const link = fs.link;
  let appeared;
  t.mock.method(fs, 'link', async (source, destination) => {
    const state = JSON.parse(await fs.readFile(source, 'utf8'));
    delete state.recoveryId;
    state.activatedAt--;
    appeared = JSON.stringify(state);
    await fs.writeFile(destination, appeared);
    return link(source, destination);
  });
  await assert.rejects(recover(env), { code: 'XP_RECOVERY_WRITE_UNCERTAIN' });
  assert.equal(await fs.readFile(statePath(env), 'utf8'), appeared);
  assert.equal(env.commandMutations.length, 0); assert.equal(env.mutations.length, 0);
});

test('authorized cloud XP recovery checks its synchronous stop/deadline guard at both commit boundaries', async t => {
  for (const failureAt of [1, 2]) await t.test('guard ' + failureAt, async t => {
    const env = await recoveryEnvironment(t);
    let checks = 0;
    await assert.rejects(recover(env, { assertCanCommit() {
      if (++checks === failureAt) throw Object.assign(new Error('Request expired or stopping'), { code: 'OPERATION_ABORTED' });
    } }), { code: failureAt === 1 ? 'OPERATION_ABORTED' : 'XP_RECOVERY_WRITE_UNCERTAIN' });
    assert.equal(checks, failureAt);
    await assert.rejects(fs.lstat(statePath(env)), { code: 'ENOENT' });
    if (failureAt === 1) await assert.rejects(fs.lstat(receiptPath(env)), { code: 'ENOENT' });
    else await assert.rejects(recover(env), { code: 'XP_RECOVERY_ALREADY_ATTEMPTED' });
    assert.equal(env.commandMutations.length, 0); assert.equal(env.mutations.length, 0);
  });
});

test('authorized cloud XP recovery preserves a partial receipt and rejects damaged or foreign receipts', async t => {
  const env = await recoveryEnvironment(t);
  const open = fs.open;
  const mocked = t.mock.method(fs, 'open', async (file, ...args) => {
    const handle = await open(file, ...args);
    if (file !== receiptPath(env)) return handle;
    return {
      async writeFile() { await handle.writeFile('{'); throw Object.assign(new Error('Lost receipt write'), { code: 'EIO' }); },
      sync: () => handle.sync(), close: () => handle.close(),
    };
  });
  await assert.rejects(recover(env), { code: 'STATE_WRITE_FAILED' });
  mocked.mock.restore();
  assert.equal(await fs.readFile(receiptPath(env), 'utf8'), '{');
  await assert.rejects(recover(env), { code: 'STATE_INVALID' });
  await assert.rejects(fs.lstat(statePath(env)), { code: 'ENOENT' });
  for (const receipt of [{}, { schema: 1, kind: 'cloud-xp-fresh-start', recoveryId: RECOVERY_ID,
    guildId: OTHER_GUILD_ID, botId: BOT_ID, activatedAt: TIME, initialStateSha256: 'a'.repeat(64) }]) {
    const bytes = JSON.stringify(receipt);
    await fs.writeFile(receiptPath(env), bytes);
    await assert.rejects(recover(env), { code: 'STATE_INVALID' });
    assert.equal(await fs.readFile(receiptPath(env), 'utf8'), bytes);
    await assert.rejects(fs.lstat(statePath(env)), { code: 'ENOENT' });
  }
});

test('real SDK commands normalize API null localizations and omitted optional defaults without accepting changed options', async t => {
  const env = await environment(t, { provision: false });
  env.apiDefaultFields = true;
  assert.equal((await run(env)).status, 'complete');
  assert.equal((await run(env)).status, 'complete');
  assert.equal(env.commandMutations.length, 2);
  const state = await readState(env);
  const rank = env.commands.get(state.commands.rank.id);
  assert.ok(rank instanceof ApplicationCommand);
  assert.equal(rank.options[0].nameLocalizations, null);
  assert.equal(rank.options[0].required, false);
  rank.options[0].required = true;
  assert.equal((await run(env)).code, 'COMMAND_NAME_CONFLICT');
  assert.equal(env.commandMutations.length, 2);
});

test('XP accepts metadata-only human messages and replies solely in the saved general/media channels', async t => {
  const env = await environment(t);
  const contentless = message(env);
  Object.defineProperty(contentless, 'content', { get() { assert.fail('XP must never read message content.'); } });
  assert.equal((await xp(env, contentless)).awarded, 15);
  env.clock += 60_000;
  assert.equal((await xp(env, message(env, { channelId: MEDIA_ID, type: MessageType.Reply }))).awarded, 15);
  const skipped = [
    { guildId: null }, { guildId: OTHER_GUILD_ID }, { channelId: '200000000000000099' },
    { author: { id: BOT_ID, bot: true } }, { author: { id: USER_ID, bot: true } },
    { webhookId: '700000000000000001' }, { system: true }, { partial: true },
    { type: MessageType.ChannelPinnedMessage }, { createdTimestamp: env.clock - 120_001 },
    { createdTimestamp: env.clock + 5_001 }, { createdTimestamp: TIME - 1 },
  ];
  for (const changes of skipped) assert.equal(await xp(env, message(env, changes)), false, JSON.stringify(changes));
  assert.equal((await readState(env)).members[USER_ID].xp, 30);
  assert.equal(env.memberFetches, 0, 'No member fetch is needed below the first milestone.');
});

test('cooldown watermarks survive restart/replay; concurrent events award once and out-of-order events never award', async t => {
  const env = await environment(t);
  const first = message(env);
  assert.equal((await xp(env, first)).awarded, 15);
  env.clock += 1_000;
  const duringCooldown = message(env);
  assert.equal((await xp(env, duringCooldown)).awarded, 0);
  assert.equal((await readState(env)).members[USER_ID].lastMessageId, duringCooldown.id);
  env.clock += 60_000;
  assert.equal((await run(env)).status, 'complete', 'Provisioning after a process restart must retain cooldown/watermarks.');
  assert.equal(await xp(env, first), false);
  assert.equal(await xp(env, duringCooldown), false);
  const events = Array.from({ length: 20 }, () => message(env));
  const results = await Promise.all(events.map(event => xp(env, event)));
  assert.equal(results.reduce((total, result) => total + (result.awarded || 0), 0), 15);
  assert.equal((await readState(env)).members[USER_ID].xp, 30);
  env.clock += 60_000;
  assert.equal(await xp(env, events[0]), false);
  assert.equal((await xp(env, message(env))).awarded, 15);
  assert.equal((await readState(env)).members[USER_ID].xp, 45);
});

test('XP and the role intent are durable before the first single-role PUT; unrelated roles survive', async t => {
  const env = await environment(t);
  env.members.get(USER_ID).add(env.manualRole.id);
  let expectedMessage;
  env.beforeRoleMutation = async (kind, roleId) => {
    const state = await readState(env);
    const record = state.members[USER_ID];
    assert.equal(record.xp, 105);
    assert.equal(record.lastMessageId, expectedMessage.id);
    assert.deepEqual(record.roleAttempt, { kind, roleId, issuedAt: env.clock });
    assert.equal(record.roleWork, true);
  };
  for (let count = 0; count < 7; count++) {
    expectedMessage = message(env);
    assert.equal((await xp(env, expectedMessage)).awarded, 15);
    env.clock += 60_000;
  }
  assert.deepEqual(env.mutations, [{ kind: 'add', id: env.roleIds[1], userId: USER_ID }]);
  assert.ok(env.members.get(USER_ID).has(env.manualRole.id));
  const record = (await readState(env)).members[USER_ID];
  assert.deepEqual(record.ownedRoleIds, [env.roleIds[1]]);
  assert.equal(record.roleWork, false);
});

test('promotes only to the highest earned milestone and removes only lower roles assigned by this module', async t => {
  const env = await environment(t);
  const held = env.members.get(USER_ID);
  held.add(env.manualRole.id);
  held.add(env.roleIds[1]);
  held.add(env.roleIds[5]);
  held.add(env.roleIds[100]);
  await seedXp(env, 9990, { ownedRoleIds: [env.roleIds[1]] });
  assert.equal((await xp(env, message(env))).awarded, 15);
  assert.deepEqual(env.mutations.map(({ kind, id }) => ({ kind, id })), [
    { kind: 'add', id: env.roleIds[10] }, { kind: 'remove', id: env.roleIds[1] },
  ]);
  assert.ok(held.has(env.roleIds[5]), 'A manual lower milestone must not be removed.');
  assert.ok(held.has(env.roleIds[100]), 'A manual higher milestone must not be removed.');
  assert.ok(held.has(env.manualRole.id));
  assert.deepEqual((await readState(env)).members[USER_ID].ownedRoleIds, [env.roleIds[10]]);
});

test('a pre-existing manual target role never becomes owned and survives the next promotion', async t => {
  const env = await environment(t);
  env.members.get(USER_ID).add(env.roleIds[1]);
  await seedXp(env, 90);
  await xp(env, message(env));
  assert.deepEqual((await readState(env)).members[USER_ID].ownedRoleIds, []);
  assert.equal(env.mutations.length, 0);
  await seedXp(env, 2490);
  env.clock += 60_000;
  await xp(env, message(env));
  assert.deepEqual(env.mutations.map(item => item.kind), ['add']);
  assert.ok(env.members.get(USER_ID).has(env.roleIds[1]));
  assert.ok(env.members.get(USER_ID).has(env.roleIds[5]));
});

test('fresh permission/hierarchy and exact unique unmanaged zero-permission role validation blocks every unsafe assignment', async t => {
  for (const kind of ['permission', 'hierarchy', 'renamed', 'missing', 'duplicate', 'managed', 'privileged', 'guild-binding', 'duplicate-id']) {
    const env = await environment(t);
    await seedXp(env, 90);
    const role = env.roles.get(env.roleIds[1]);
    if (kind === 'permission') env.me.permissions = new PermissionsBitField(0n);
    if (kind === 'hierarchy') role.position = 101;
    if (kind === 'renamed') role.name = 'Edited by owner';
    if (kind === 'missing') env.roles.delete(role.id);
    if (kind === 'duplicate') env.roles.set('400000000000000111', { ...role, id: '400000000000000111' });
    if (kind === 'managed') role.managed = true;
    if (kind === 'privileged') role.permissions = new PermissionsBitField(P.Administrator);
    if (kind === 'guild-binding' || kind === 'duplicate-id') {
      const file = path.join(env.dataDir, 'level-roles.json');
      const saved = JSON.parse(await fs.readFile(file, 'utf8'));
      if (kind === 'guild-binding') saved.guildId = OTHER_GUILD_ID;
      else saved.roleIds[5] = saved.roleIds[1];
      await fs.writeFile(file, JSON.stringify(saved));
    }
    const result = await xp(env, message(env));
    assert.equal(result.awarded, 15, kind + ': XP persists while role delivery waits.');
    assert.ok(result.code, kind);
    assert.equal(env.mutations.length, 0, kind);
    const record = (await readState(env)).members[USER_ID];
    assert.equal(record.xp, 105);
    assert.equal(record.roleWork, true);
  }
});

test('XP role delivery uses the provisioner contract for damaged creation markers and false completed bindings', async t => {
  for (const damage of [saved => { saved.pendingCreate = '1'; }, saved => { saved.pendingCreate = true; },
    saved => { delete saved.roleIds[100]; }]) {
    const env = await environment(t); await seedXp(env, 90);
    const filename = path.join(env.dataDir, 'level-roles.json');
    const saved = JSON.parse(await fs.readFile(filename, 'utf8')); damage(saved);
    const bytes = JSON.stringify(saved); await fs.writeFile(filename, bytes);
    const result = await xp(env, message(env));
    assert.equal(result.awarded, 15, 'Earned XP is independent of delayed role delivery.');
    assert.equal(result.code, 'STATE_INVALID');
    assert.equal(env.mutations.length, 0);
    assert.equal((await readState(env)).members[USER_ID].xp, 105);
    assert.equal((await readState(env)).members[USER_ID].roleWork, true);
    assert.equal(await fs.readFile(filename, 'utf8'), bytes, 'Damaged role setup is never replaced or reset.');
  }
  const env = await environment(t); await seedXp(env, 90);
  const filename = path.join(env.dataDir, 'level-roles.json');
  const saved = JSON.parse(await fs.readFile(filename, 'utf8'));
  saved.completedVersion = null; delete saved.roleIds[100]; saved.pendingCreate = '100';
  await fs.writeFile(filename, JSON.stringify(saved));
  assert.equal((await xp(env, message(env))).code, 'LEVEL_ROLES_PENDING', 'A coherent partial setup remains pending.');
  assert.equal(env.mutations.length, 0);
});

test('level roles with allow or deny overwrites in fresh uncached channels cannot be assigned; XP and manual roles survive', async t => {
  for (const direction of ['allow', 'deny']) {
    const env = await environment(t);
    const held = env.members.get(USER_ID);
    held.add(env.manualRole.id);
    await seedXp(env, 90);
    const id = '200000000000000099';
    const channel = { id, guildId: GUILD_ID, type: ChannelType.GuildText,
      permissionOverwrites: { cache: new Collection([
        [GUILD_ID, { id: GUILD_ID, type: OverwriteType.Role, allow: new PermissionsBitField(), deny: new PermissionsBitField(P.ViewChannel) }],
        [env.manualRole.id, { id: env.manualRole.id, type: OverwriteType.Role, allow: new PermissionsBitField(P.ViewChannel), deny: new PermissionsBitField() }],
        [env.roleIds[1], { id: env.roleIds[1], type: OverwriteType.Role,
          allow: new PermissionsBitField(direction === 'allow' ? P.ViewChannel : 0n),
          deny: new PermissionsBitField(direction === 'deny' ? P.SendMessages : 0n) }],
      ]) } };
    env.channels.set(id, channel);
    assert.equal(env.guild.channels.cache.has(id), false, 'The dangerous overwrite is absent from gateway cache.');
    const result = await xp(env, message(env));
    assert.equal(result.code, 'ROLE_ACCESS_CONFLICT');
    assert.equal(result.awarded, 15);
    assert.equal(env.mutations.length, 0);
    assert.ok(held.has(env.manualRole.id));
    assert.equal(held.has(env.roleIds[1]), false);
    const pending = (await readState(env)).members[USER_ID];
    assert.equal(pending.xp, 105);
    assert.equal(pending.roleWork, true);
    assert.deepEqual(pending.ownedRoleIds, []);
    channel.permissionOverwrites.cache.set(env.roleIds[1], { id: env.roleIds[1], type: OverwriteType.Role,
      allow: new PermissionsBitField(), deny: new PermissionsBitField() });
    env.clock += 30000;
    assert.equal((await run(env)).status, 'complete');
    assert.equal(env.mutations.length, 1);
    assert.ok(held.has(env.roleIds[1]));
    assert.ok(held.has(env.manualRole.id));
    assert.equal((await readState(env)).members[USER_ID].xp, 105);
    assert.equal(channel.permissionOverwrites.cache.get(env.manualRole.id).allow.bitfield, P.ViewChannel);
  }
});

test('missing, cross-guild, malformed or unavailable authoritative channel data leaves level work pending', async t => {
  for (const invalid of ['missing-source', 'cross-guild', 'missing-cache', 'invalid-bits', 'wrong-type', 'unavailable']) {
    const env = await environment(t);
    await seedXp(env, 90);
    const channel = env.channels.get(GENERAL_ID);
    if (invalid === 'missing-source') env.channels.delete(GENERAL_ID);
    if (invalid === 'cross-guild') channel.guildId = OTHER_GUILD_ID;
    if (invalid === 'missing-cache') channel.permissionOverwrites = {};
    if (invalid === 'unavailable') env.channelError = Object.assign(new Error('Forbidden'), { status: 403, code: 50013 });
    if (invalid === 'invalid-bits' || invalid === 'wrong-type') channel.permissionOverwrites.cache.set(env.roleIds[1], {
      id: env.roleIds[1], type: invalid === 'wrong-type' ? OverwriteType.Member : OverwriteType.Role,
      allow: invalid === 'invalid-bits' ? { bitfield: 0 } : new PermissionsBitField(), deny: new PermissionsBitField(),
    });
    const result = await xp(env, message(env));
    assert.equal(result.awarded, 15);
    assert.ok(result.code, invalid);
    assert.equal(env.mutations.length, 0, invalid);
    assert.equal((await readState(env)).members[USER_ID].roleWork, true);
  }
});

test('promotion rechecks channel denies before removing a lower owned role and resumes only when safe', async t => {
  const env = await environment(t);
  const held = env.members.get(USER_ID);
  held.add(env.roleIds[1]);
  held.add(env.manualRole.id);
  await seedXp(env, 2490, { ownedRoleIds: [env.roleIds[1]] });
  const channel = env.channels.get(GENERAL_ID);
  env.beforeRoleMutation = async (kind, id) => {
    if (kind === 'add' && id === env.roleIds[5]) channel.permissionOverwrites.cache.set(env.roleIds[1], {
      id: env.roleIds[1], type: OverwriteType.Role, allow: new PermissionsBitField(), deny: new PermissionsBitField(P.ViewChannel),
    });
  };
  const result = await xp(env, message(env));
  assert.equal(result.code, 'ROLE_ACCESS_CONFLICT');
  assert.deepEqual(env.mutations.map(({ kind, id }) => ({ kind, id })), [{ kind: 'add', id: env.roleIds[5] }]);
  assert.ok(held.has(env.roleIds[1]), 'Removing this new deny would bypass the channel restriction.');
  assert.ok(held.has(env.roleIds[5]));
  assert.ok(held.has(env.manualRole.id));
  const pending = (await readState(env)).members[USER_ID];
  assert.equal(pending.roleAttempt, null, 'No unsafe DELETE was dispatched or claimed.');
  assert.equal(pending.roleWork, true);
  env.beforeRoleMutation = null;
  channel.permissionOverwrites.cache.clear();
  env.clock = pending.nextRoleRetryAt;
  assert.equal((await run(env)).status, 'complete');
  assert.deepEqual(env.mutations.map(({ kind, id }) => ({ kind, id })), [
    { kind: 'add', id: env.roleIds[5] }, { kind: 'remove', id: env.roleIds[1] },
  ]);
  assert.ok(held.has(env.manualRole.id));
});

test('fresh guild permission and hierarchy checks after member lookup prevent unsafe XP role grants and preserve earned XP', async t => {
  for (const change of ['privilege', 'hierarchy']) {
    const env = await environment(t); await seedXp(env, 90);
    const target = env.roles.get(env.roleIds[1]); const position = target.position;
    const fetchMember = env.guild.members.fetch;
    env.guild.members.fetch = async options => {
      const member = await fetchMember(options);
      if (change === 'privilege') target.permissions.add(P.Administrator); else target.position = 101;
      return member;
    };
    const result = await xp(env, message(env));
    assert.equal(result.awarded, 15); assert.equal(result.code, change === 'privilege' ? 'ROLE_NAME_CONFLICT' : 'ROLE_HIERARCHY');
    assert.equal(env.mutations.length, 0);
    const pending = (await readState(env)).members[USER_ID]; assert.equal(pending.xp, 105); assert.equal(pending.roleWork, true); assert.equal(pending.roleAttempt, null);
    env.guild.members.fetch = fetchMember; target.permissions = new PermissionsBitField(); target.position = position;
    env.clock = pending.nextRoleRetryAt;
    assert.equal((await run(env)).status, 'complete');
    assert.deepEqual(env.mutations.map(({ kind, id }) => ({ kind, id })), [{ kind: 'add', id: target.id }]);
    const done = (await readState(env)).members[USER_ID]; assert.equal(done.xp, 105); assert.equal(done.roleWork, false);
  }
});

test('a role privilege change while saving the XP grant intent stops its unsent PUT and retains the earned XP', async t => {
  const env = await environment(t); await seedXp(env, 90);
  const target = env.roles.get(env.roleIds[1]);
  const rename = fs.rename; let changed = false;
  t.mock.method(fs, 'rename', async (from, to) => {
    const result = await rename(from, to);
    if (!changed && to === statePath(env)) {
      const saved = (await readState(env)).members[USER_ID];
      if (saved?.roleAttempt?.kind === 'add') { target.permissions.add(P.Administrator); changed = true; }
    }
    return result;
  });
  const result = await xp(env, message(env));
  assert.equal(changed, true);
  assert.equal(result.awarded, 15);
  assert.equal(result.code, 'ROLE_NAME_CONFLICT');
  assert.equal(env.mutations.length, 0, 'No role PUT may use the permissions from before intent persistence.');
  const pending = (await readState(env)).members[USER_ID];
  assert.equal(pending.xp, 105); assert.equal(pending.roleWork, true); assert.equal(pending.roleAttempt, null);
  target.permissions.remove(P.Administrator); env.clock = pending.nextRoleRetryAt;
  assert.equal((await run(env)).status, 'complete');
  assert.deepEqual(env.mutations.map(({ kind, id }) => ({ kind, id })), [{ kind: 'add', id: target.id }]);
});

test('a channel deny observed while saving lower-role cleanup stops its DELETE and preserves owned recovery', async t => {
  const env = await environment(t); await seedXp(env, 2490);
  env.members.get(USER_ID).add(env.roleIds[1]);
  const saved = await readState(env); saved.members[USER_ID].ownedRoleIds = [env.roleIds[1]]; await writeState(env, saved);
  const channel = env.channels.get(GENERAL_ID); const rename = fs.rename; let changed = false;
  t.mock.method(fs, 'rename', async (from, to) => {
    const result = await rename(from, to);
    if (!changed && to === statePath(env)) {
      const record = (await readState(env)).members[USER_ID];
      if (record?.roleAttempt?.kind === 'remove') {
        channel.permissionOverwrites.cache.set(env.roleIds[1], { id: env.roleIds[1], type: OverwriteType.Role,
          allow: new PermissionsBitField(), deny: new PermissionsBitField(P.ViewChannel) });
        changed = true;
      }
    }
    return result;
  });
  const result = await xp(env, message(env));
  assert.equal(changed, true); assert.equal(result.code, 'ROLE_ACCESS_CONFLICT');
  assert.deepEqual(env.mutations.map(({ kind, id }) => ({ kind, id })), [{ kind: 'add', id: env.roleIds[5] }]);
  const pending = (await readState(env)).members[USER_ID];
  assert.equal(pending.roleAttempt, null); assert.equal(pending.roleWork, true);
  assert.deepEqual(pending.ownedRoleIds, [env.roleIds[1], env.roleIds[5]]);
  channel.permissionOverwrites.cache.clear(); env.clock = pending.nextRoleRetryAt;
  assert.equal((await run(env)).status, 'complete');
  assert.deepEqual(env.mutations.map(({ kind, id }) => ({ kind, id })), [
    { kind: 'add', id: env.roleIds[5] }, { kind: 'remove', id: env.roleIds[1] },
  ]);
});

test('a stopped unsent retry preserves the exact older uncertain XP-role attempt', async t => {
  const env = await environment(t); await seedXp(env, 105);
  const prior = { kind: 'add', roleId: env.roleIds[1], issuedAt: env.clock - 60_000 };
  const state = await readState(env);
  Object.assign(state.members[USER_ID], { roleWork: true, roleAttempt: prior });
  await writeState(env, state);
  const target = env.roles.get(prior.roleId); const rename = fs.rename; let changed = false;
  t.mock.method(fs, 'rename', async (from, to) => {
    const result = await rename(from, to);
    if (!changed && to === statePath(env)) {
      const current = (await readState(env)).members[USER_ID].roleAttempt;
      if (current?.issuedAt === env.clock) { target.permissions.add(P.Administrator); changed = true; }
    }
    return result;
  });
  assert.equal((await run(env)).code, 'ROLE_NAME_CONFLICT');
  assert.equal(changed, true); assert.equal(env.mutations.length, 0);
  assert.deepEqual((await readState(env)).members[USER_ID].roleAttempt, prior,
    'No new REST call was sent, but earlier uncertain ownership evidence must remain recoverable.');
});

test('a newly observed private-access channel during XP intent persistence invalidates the old complete snapshot', async t => {
  const env = await environment(t); await seedXp(env, 90);
  const id = '200000000000000099'; let created = false; const rename = fs.rename;
  const channel = { id, guildId: GUILD_ID, type: ChannelType.GuildText,
    permissionOverwrites: { cache: new Collection([[env.roleIds[1], { id: env.roleIds[1], type: OverwriteType.Role,
      allow: new PermissionsBitField(P.ViewChannel), deny: new PermissionsBitField() }]]) } };
  t.mock.method(fs, 'rename', async (from, to) => {
    const result = await rename(from, to);
    if (!created && to === statePath(env) && (await readState(env)).members[USER_ID]?.roleAttempt?.kind === 'add') {
      created = true; env.channels.set(id, channel); env.guild.channels.cache.set(id, channel);
    }
    return result;
  });
  const result = await xp(env, message(env));
  assert.equal(created, true); assert.equal(result.code, 'ROLE_STATE_UNCERTAIN');
  assert.equal(env.mutations.length, 0);
  const pending = (await readState(env)).members[USER_ID];
  assert.equal(pending.roleAttempt, null); assert.equal(pending.xp, 105); assert.equal(pending.roleWork, true);
  channel.permissionOverwrites.cache.clear(); env.clock = pending.nextRoleRetryAt;
  assert.equal((await run(env)).status, 'complete');
  assert.equal(env.mutations.length, 1);
});

test('uncertain successful PUT recovers from fresh member state after restart without duplicate XP or role mutation', async t => {
  const env = await environment(t);
  await seedXp(env, 90);
  env.loseRoleResponseOnce = 'add';
  const event = message(env);
  const result = await xp(env, event);
  assert.equal(result.awarded, 15);
  assert.ok(result.code);
  assert.ok(env.members.get(USER_ID).has(env.roleIds[1]));
  let record = (await readState(env)).members[USER_ID];
  assert.equal(record.roleAttempt.kind, 'add');
  assert.deepEqual(record.ownedRoleIds, []);
  env.clock += 30_000;
  assert.equal((await run(env)).status, 'complete');
  record = (await readState(env)).members[USER_ID];
  assert.deepEqual(record.ownedRoleIds, [env.roleIds[1]]);
  assert.equal(record.roleAttempt, null);
  assert.equal(record.xp, 105);
  assert.equal(await xp(env, event), false);
  assert.equal(env.mutations.length, 1);
});

test('partial promotion with a lost DELETE response preserves the new role and finishes cleanup on retry', async t => {
  const env = await environment(t);
  env.members.get(USER_ID).add(env.roleIds[1]);
  env.members.get(USER_ID).add(env.manualRole.id);
  await seedXp(env, 2490, { ownedRoleIds: [env.roleIds[1]] });
  env.loseRoleResponseOnce = 'remove';
  assert.equal((await xp(env, message(env))).awarded, 15);
  let record = (await readState(env)).members[USER_ID];
  assert.equal(record.roleAttempt.kind, 'remove');
  assert.ok(env.members.get(USER_ID).has(env.roleIds[5]));
  assert.ok(!env.members.get(USER_ID).has(env.roleIds[1]));
  env.clock += 30_000;
  assert.equal((await run(env)).status, 'complete');
  record = (await readState(env)).members[USER_ID];
  assert.deepEqual(record.ownedRoleIds, [env.roleIds[5]]);
  assert.equal(record.roleAttempt, null);
  assert.equal(env.mutations.length, 2);
  assert.ok(env.members.get(USER_ID).has(env.manualRole.id));
});

test('a definitely rejected PUT cannot later claim a manual role; retry work is bounded and backs off', async t => {
  const env = await environment(t);
  await seedXp(env, 90);
  env.rejectRoleOnce = { kind: 'add', error: Object.assign(new Error('Forbidden'), { status: 403, code: 50013 }) };
  await xp(env, message(env));
  let record = (await readState(env)).members[USER_ID];
  assert.equal(record.roleAttempt, null);
  assert.equal(record.nextRoleRetryAt, env.clock + 30_000);
  env.members.get(USER_ID).add(env.roleIds[1]);
  const fetched = env.memberFetches;
  assert.equal((await run(env)).status, 'pending');
  assert.equal(env.memberFetches, fetched, 'Do not retry before the backoff expires.');
  env.clock += 30_000;
  assert.equal((await run(env)).status, 'complete');
  record = (await readState(env)).members[USER_ID];
  assert.deepEqual(record.ownedRoleIds, [], 'The role was manually added after a definitive rejection.');
  for (let index = 0; index < 7; index++) {
    const id = (BigInt(USER_ID) + 10n + BigInt(index)).toString();
    env.members.set(id, new Set([GUILD_ID]));
    await seedXp(env, 105, { roleWork: true }, id);
  }
  const start = env.memberFetches;
  const batch = await run(env);
  assert.equal(batch.reconciled, 5);
  assert.equal(batch.pendingRoles, 2);
  assert.equal(env.memberFetches - start, 5);
  assert.equal((await run(env)).status, 'complete');
});

test('rate-limited or invalid role PUTs cannot claim a later manual milestone', async t => {
  for (const status of [422, 429]) {
    const env = await environment(t);
    await seedXp(env, 90);
    env.rejectRoleOnce = { kind: 'add', error: Object.assign(new Error('Rejected'), { status }) };
    await xp(env, message(env));
    let record = (await readState(env)).members[USER_ID];
    assert.equal(record.roleAttempt, null, String(status));
    env.members.get(USER_ID).add(env.roleIds[1]);
    env.clock = record.nextRoleRetryAt;
    assert.equal((await run(env)).status, 'complete');
    record = (await readState(env)).members[USER_ID];
    assert.deepEqual(record.ownedRoleIds, [], String(status));
    await seedXp(env, 2500, { roleWork: true });
    assert.equal((await run(env)).status, 'complete');
    assert.equal(env.members.get(USER_ID).has(env.roleIds[1]), true, String(status));
    assert.equal(env.members.get(USER_ID).has(env.roleIds[5]), true, String(status));
  }
});

test('malformed/cross-bound state never resets XP, registers commands or changes roles', async t => {
  for (const source of ['{broken', 'null', '[]']) {
    const env = await environment(t);
    await fs.writeFile(statePath(env), source);
    const result = await run(env);
    assert.equal(result.code, 'STATE_INVALID');
    assert.equal((await xp(env, message(env))).code, 'STATE_INVALID');
    assert.equal(await fs.readFile(statePath(env), 'utf8'), source);
    assert.equal(env.commandMutations.length, 2);
    assert.equal(env.mutations.length, 0);
  }
  for (const field of ['guildId', 'botId']) {
    const env = await environment(t);
    const state = await readState(env);
    state[field] = OTHER_GUILD_ID;
    await writeState(env, state);
    assert.equal((await run(env)).code, field === 'guildId' ? 'GUILD_BINDING_CONFLICT' : 'BOT_BINDING_CONFLICT');
    assert.deepEqual(await readState(env), state);
    assert.equal(env.mutations.length, 0);
  }
});

test('max XP remains capped, while independent users earn on independent cooldowns', async t => {
  const env = await environment(t);
  await seedXp(env, 999_995);
  assert.equal((await xp(env, message(env))).awarded, 5);
  assert.equal((await readState(env)).members[USER_ID].xp, 1_000_000);
  assert.equal((await xp(env, message(env, { author: { id: USER_2, bot: false } }))).awarded, 15);
  env.clock += 60_000;
  assert.equal((await xp(env, message(env))).awarded, 0);
  assert.equal((await readState(env)).members[USER_ID].xp, 1_000_000);
});

test('damaged role attempts cannot remove manual milestones or grant unearned ones', async t => {
  for (const scenario of ['remove-unowned', 'remove-current', 'remove-higher', 'add-unearned', 'add-owned', 'default-role']) {
    const env = await environment(t);
    const roleId = scenario === 'add-unearned' || scenario === 'remove-higher' ? env.roleIds[100]
      : scenario === 'remove-current' ? env.roleIds[5] : scenario === 'default-role' ? GUILD_ID : env.roleIds[1];
    const remove = scenario.startsWith('remove');
    const ownedRoleIds = ['remove-current', 'remove-higher', 'add-owned'].includes(scenario) ? [roleId] : [];
    if (remove) env.members.get(USER_ID).add(roleId);
    await seedXp(env, 2500, { ownedRoleIds, roleWork: true,
      roleAttempt: { kind: remove ? 'remove' : 'add', roleId, issuedAt: TIME } });
    const bytes = await fs.readFile(statePath(env), 'utf8');
    const mutations = env.commandMutations.length;
    assert.equal((await run(env)).code, 'STATE_INVALID', scenario);
    assert.equal(env.mutations.length, 0, scenario);
    assert.equal(env.commandMutations.length, mutations, scenario);
    assert.equal(await fs.readFile(statePath(env), 'utf8'), bytes, scenario);
    const event = message(env);
    assert.equal((await xp(env, event)).code, 'STATE_INVALID', scenario + ' message');
    assert.equal(env.mutations.length, 0, scenario + ' message');
    assert.equal(await fs.readFile(statePath(env), 'utf8'), bytes, scenario + ' message');
  }
});

test('a valid interrupted lower milestone grant still reconciles after XP advances', async t => {
  const env = await environment(t);
  await seedXp(env, 2500, { roleWork: true,
    roleAttempt: { kind: 'add', roleId: env.roleIds[1], issuedAt: TIME - 60000 } });
  assert.equal((await run(env)).status, 'complete');
  const record = (await readState(env)).members[USER_ID];
  assert.equal(record.roleAttempt, null);
  assert.deepEqual(record.ownedRoleIds, [env.roleIds[5]]);
  assert.equal(env.members.get(USER_ID).has(env.roleIds[1]), false);
  assert.equal(env.members.get(USER_ID).has(env.roleIds[5]), true);
});

test('slash commands acknowledge ephemerally before I/O, bind exact command/guild IDs and support another member', async t => {
  const env = await environment(t);
  await seedXp(env, 2600);
  await seedXp(env, 125, {}, USER_2);
  const state = await readState(env);
  function interaction(name, changes = {}) {
    const trace = [];
    return {
      trace, client: env.client, guildId: GUILD_ID, commandName: name, commandId: state.commands[name]?.id,
      user: { id: USER_ID, bot: false }, isChatInputCommand: () => true,
      options: { getUser: () => ({ id: USER_2, bot: false }) },
      async deferReply(payload) { trace.push(['defer', payload]); },
      async editReply(payload) { trace.push(['edit', payload]); }, ...changes,
    };
  }
  const rank = interaction('rank');
  assert.equal(await handleLevelInteraction(rank, options(env)), true);
  assert.deepEqual(rank.trace[0], ['defer', { flags: MessageFlags.Ephemeral }]);
  assert.equal(rank.trace[1][1].flags, MessageFlags.IsComponentsV2);
  assert.match(allText(rank.trace[1][1]), /500000000000000002/);
  assert.match(allText(rank.trace[1][1]), /125 XP/);
  const board = interaction('leaderboard');
  await handleLevelInteraction(board, options(env));
  assert.match(allText(board.trace[1][1]), /Community Leaderboard/);
  const foreign = interaction('rank', { commandId: '600000000000000099' });
  await handleLevelInteraction(foreign, options(env));
  assert.match(allText(foreign.trace[1][1]), /not ready/);
  const elsewhere = interaction('rank', { guildId: OTHER_GUILD_ID });
  await handleLevelInteraction(elsewhere, options(env));
  assert.match(allText(elsewhere.trace[1][1]), /Use this command in the Pet Crackers server/);
  assert.equal(await handleLevelInteraction(interaction('help'), options(env)), false);
});

test('member progress exposes only one saved XP projection with exact next levels, milestones and cap', async t => {
  const env = await environment(t); await seedXp(env, 105); await seedXp(env, 9999, {}, USER_2);
  const progress = await readMemberProgress(env.client, { ...options(env), userId: USER_ID });
  assert.deepEqual(progress, { guildId: GUILD_ID, userId: USER_ID, xp: 105, level: 1, levelStartXp: 100,
    nextLevel: 2, nextLevelXp: 400, xpToNextLevel: 295, levelProgressPercent: 1,
    earnedMilestone: 1, nextMilestone: 5, xpToNextMilestone: 2395, roleUpdatePending: false });
  assert.equal(Object.isFrozen(progress), true);
  assert.equal(JSON.stringify(progress).includes(USER_2), false);
  assert.equal(progress.lastMessageId, undefined); assert.equal(progress.ownedRoleIds, undefined);

  const newcomer = await readMemberProgress(env.client, { ...options(env), userId: '500000000000000099' });
  assert.equal(newcomer.xp, 0); assert.equal(newcomer.level, 0); assert.equal(newcomer.xpToNextLevel, 100);
  assert.equal(newcomer.earnedMilestone, null); assert.equal(newcomer.nextMilestone, 1);
  await seedXp(env, 1_000_000);
  const maximum = await readMemberProgress(env.client, { ...options(env), userId: USER_ID });
  assert.equal(maximum.level, 100); assert.equal(maximum.levelProgressPercent, 100);
  assert.equal(maximum.earnedMilestone, 100); assert.equal(maximum.nextMilestone, null);
  assert.equal(maximum.nextLevel, null); assert.equal(maximum.nextLevelXp, null);
  assert.equal(maximum.xpToNextLevel, null); assert.equal(maximum.xpToNextMilestone, null);
});

test('member progress never creates, repairs or resets missing, corrupt or foreign-bound XP data', async t => {
  const env = await environment(t); await seedXp(env, 105); const valid = await readState(env);
  const cases = [
    { saved: null, code: 'LAYOUT_PENDING' },
    { saved: '{broken', code: 'STATE_INVALID' },
    { saved: JSON.stringify({ ...valid, guildId: OTHER_GUILD_ID }), code: 'GUILD_BINDING_CONFLICT' },
    { saved: JSON.stringify({ ...valid, botId: USER_2 }), code: 'BOT_BINDING_CONFLICT' },
    { saved: JSON.stringify({ ...valid, members: { [USER_ID]: { ...valid.members[USER_ID], xp: -1 } } }), code: 'STATE_INVALID' },
  ];
  const commands = env.commandMutations.length; const mutations = env.mutations.length;
  for (const item of cases) {
    if (item.saved === null) await fs.unlink(statePath(env)); else await fs.writeFile(statePath(env), item.saved);
    await assert.rejects(() => readMemberProgress(env.client, { ...options(env), userId: USER_ID }), { code: item.code });
    if (item.saved === null) await assert.rejects(() => fs.stat(statePath(env)), { code: 'ENOENT' });
    else assert.equal(await fs.readFile(statePath(env), 'utf8'), item.saved);
  }
  for (const userId of [undefined, '../someone', BOT_ID]) {
    await assert.rejects(() => readMemberProgress(env.client, { ...options(env), userId }), { code: 'STATE_INVALID' });
  }
  assert.equal(env.commandMutations.length, commands); assert.equal(env.mutations.length, mutations);
});

test('reading pending member progress performs no writes, Discord requests or role recovery', async t => {
  const env = await environment(t);
  await seedXp(env, 105, { roleWork: true, roleAttempt: { kind: 'add', roleId: env.roleIds[1], issuedAt: TIME },
    nextRoleRetryAt: 0, roleFailures: 1 });
  const before = await fs.readFile(statePath(env), 'utf8'); const roleFetches = env.roleFetches; const memberFetches = env.memberFetches;
  const commandMutations = env.commandMutations.length; const channelFetches = env.channelFetches;
  let writes = 0;
  t.mock.method(fs, 'writeFile', async () => { writes++; throw new Error('A progress read cannot write.'); });
  env.rolesError = new Error('No Discord reads are needed.'); env.memberError = env.rolesError; env.commandFetchError = env.rolesError;
  const progress = await readMemberProgress(env.client, { ...options(env), userId: USER_ID });
  assert.equal(progress.xp, 105); assert.equal(progress.roleUpdatePending, true);
  assert.equal(writes, 0); assert.equal(await fs.readFile(statePath(env), 'utf8'), before);
  assert.equal(env.roleFetches, roleFetches); assert.equal(env.memberFetches, memberFetches);
  assert.equal(env.channelFetches, channelFetches); assert.equal(env.commandMutations.length, commandMutations);
  assert.deepEqual(env.mutations, []);
});

test('member progress reads the saved XP while its role grant is waiting without joining the mutation queue', async t => {
  const env = await environment(t); await seedXp(env, 90);
  let release; let entered;
  const started = new Promise(resolve => { entered = resolve; });
  const held = new Promise(resolve => { release = resolve; });
  env.beforeRoleMutation = async () => { entered(); await held; };
  const earning = xp(env, message(env)); await started;
  let deadline;
  try {
    const progress = await Promise.race([
      readMemberProgress(env.client, { ...options(env), userId: USER_ID }),
      new Promise((_, reject) => { deadline = setTimeout(() => reject(new Error('The saved projection waited behind role I/O.')), 1000); }),
    ]);
    assert.equal(progress.xp, 105); assert.equal(progress.roleUpdatePending, true);
    assert.equal(env.mutations.length, 0);
  } finally { clearTimeout(deadline); release(); await earning; }
  assert.equal(env.mutations.length, 1);
});
