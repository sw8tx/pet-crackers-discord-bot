# Pet Crackers Discord bot

This is the user's NEW bot/update project. Do not edit unrelated old repositories.

## Runtime and credentials

- The Windows installer starts the launcher under the current Windows user.
- The Discord bot token stays DPAPI-encrypted in `%LOCALAPPDATA%\PetCrackersBot\secrets\discord-token.dpapi`.
- Credentials must never enter this public repository, release bundles, logs, network update requests, or npm's environment.
- Bot code is in `bot/`. The installed updater is independent of the versioned bot code.
- There is no remote terminal/control server and no inbound listening port.
- Polling of `latest.json` discovers published updates. A downloaded ZIP alone does not mean the user's installation is active.

## Publishing a requested bot change

1. Change the appropriate source under `bot/`.
2. Keep the bot's `bot-ready`, `bot-offline`, and `bot-stop` IPC protocol intact.
3. If dependencies changed, regenerate `bot/package-lock.json` with npm. Installation uses `npm ci --ignore-scripts`.
4. Validate syntax. Run lifecycle tests for updater/lifecycle changes; do not add redundant tests for simple text-only status edits.
5. Run `node scripts/build-release.cjs <new-unique-version>`, for example `2026.12.07.2`.
6. Publish the source changes, the NEW immutable `releases/<version>.json`, `bootstrap.json`, and `latest.json` together in one commit to `main`.
7. Verify the remote `latest.json` hash/version match the published bundle.

Never reuse a release ID for different contents. Never publish only bot source without updating the release pointer: clients would not receive it. A release must have a valid ready acknowledgement before replacing the local current version. Publishing a release confirms availability, not that an offline/unreachable PC installed it. Report that distinction honestly.

Updater/PowerShell changes require a launcher update/reinstallation; ordinary bot changes update automatically. Keep installation and credential state outside the code directory. Do not remove the user's saved token during reinstall or rollback.

## Discord channel layout

`bot/server-layout.cjs` provisions the requested 12-channel layout after `bot-ready`. It binds to one current guild and stores guild/category/channel IDs in the persistent data directory. Never apply the layout to every guild. Never reset unreadable state or a completed layout to force a rerun. Layout retries must not post messages, delete channels, replace existing permission overwrites, or expose private channels. A complete layout is left alone on future starts. Keep lifecycle/readiness independent from channel API operations. Before publishing changes to provisioning, run the focused fake-Discord idempotency, privacy, and recovery tests.

## Automatic emoji import

`bot/emoji-import.cjs` installs the requested icon pack after the bot is connected. Use the same guild binding as the channel layout. Preserve `rest.retries: 0`: blind SDK retries of a successful POST with a lost response can create duplicates. The importer reconciles authoritative server state before its next attempt; normal Discord rate-limit waiting still applies.

`bot/emoji-manifest.json` binds each name to its exact WebP file, byte count and SHA-256 hash. Files under `assets/emotes/pet-crackers-icons-1/` are immutable 128px upload exports of the user's 25 generated icons. Publish these assets and their manifest atomically with the release. Use a new versioned asset directory for changed artwork. Never send the bot token to the asset host. Never delete or overwrite unrelated emojis or silently take over an occupied name. Keep import state and status outside code versions; an already completed import must not undo later manual removals or renames.

## Level roles

The user explicitly listed seven requested roles: `Level 1`, `Level 5`, `Level 10`, `Level 25`, `Level 50`, `Level 75` and `Level 100`. `bot/level-roles.cjs` provisions exactly those roles in the guild already bound by `server-layout.json`. It must not guess a new guild or grant privileges. The later explicit request under Community extensions authorizes a separate XP/assignment module; keep provisioning and member assignment separate.

Create new roles with zero permissions, `mentionable: false`, `hoist: false`, and the configured single pastel colour. Create missing roles in descending level order without explicitly reordering existing roles. Reuse an existing role only when its exact name is unique, it is not managed and its permissions are zero. Do not edit unrelated roles or widen access. Preflight conflicts before creating any role. Persist binding and each resulting ID, preserve REST retries0, and fetch authoritative roles to reconcile uncertain sends before another creation attempt.

Keep `level-roles.json` and status outside code versions. Never discard corrupt or conflicting state, recreate missing saved roles, or undo manual changes after completion. Role provisioning must not delay bot-ready or panel delivery. Keep all seven levels in the English Level Perks card. The newly requested XP system is described as active; future game rewards must stay explicitly planned. Run the focused fake-Discord role provisioning tests before publishing changes to this module.

## Interactive community panel

The user explicitly requested one public English welcome/rules panel and button replies. `bot/community-panel.cjs` may publish that panel in the existing layout's saved `rules` channel. The layout provisioner's no-message rule still applies to that separate module. Never post this panel to every guild or choose a new channel based only on its name.

`bot/panel-content.cjs` contains pure Components V2 payload builders and all English information text. Keep the Visit Game response exactly `Game will be available soon.` until the user supplies a real game link. Social URLs remain placeholders; levels, launch rewards and ticket applications must not be presented as active systems before those systems are implemented. The user has specified the Bug Reports workflow and, subsequently, Tester and Content Creator applications below. General support and account appeals remain separate future workflows.

Keep the top-right button accessory, banner, channel references and 3+4 button rows. Components V2 messages need `IsComponentsV2` and must not mix in legacy content or embeds. Private replies are deferred ephemerally; edit replies must not attempt to change the Ephemeral flag. Use a persistent InteractionCreate handler so buttons survive process restarts.

The user's latest appearance preference removes the main welcome message's filled Container and violet accent stripe. Render that main message as top-level V2 components and use the original transparent `assets/panels/community-v1/banner.webp` rules-book/paw artwork. The seven private info cards retain their v2 headers and existing styling. Do not restore the cat/rabbit main banner or card background without another request.

The panel stores its guild/channel/message IDs, stable nonce and render hash outside code versions. Persist binding before sending, preserve REST retries0, use enforceNonce and reconcile authoritative history after uncertain sends. Update only a verified bot-owned panel. Never overwrite another author's messages, infer absence from incomplete history, reset corrupt state, or silently recreate a manually deleted completed panel. Provisioning must not delay bot-ready or depend on a slow emoji import. Serialize panel jobs and recheck pending or newly available emoji content without spamming messages.

For `pet-crackers-panel-2`, the user explicitly requested a redesigned panel to be posted in the channel again. This request permits one restoration if Discord definitively reports the saved old message as `10008 / Unknown Message`. Reconcile authoritative history first, persist the consumed `repostRevision` and a fresh nonce before sending, and recover uncertain sends normally. Applying this revision to an existing panel also consumes the request. A later manual deletion must not cause another post; future versions do not inherit restoration permission automatically.

The subsequent explicit request to send the corrected panel authorizes one new restoration for `pet-crackers-panel-3`. Accept a saved v2 `repostRevision` for migration, but consume v3 before any new send. The same definitive-deletion, authoritative-history and deduplication rules apply. An existing verified panel is updated in place; later deletion of the v3 panel must not trigger another post automatically.

A valid saved rules-channel ID is sufficient even if unrelated layout steps remain pending. Always validate that channel's server, type, public visibility and permissions. Never guess a target when the saved rules binding is missing. Request the standard `GuildExpressions` intent alongside `Guilds` so deleted, renamed or unavailable custom emojis fall back cleanly.

Publish all eight immutable `assets/panels/community-v2/*.webp` images with their referencing release. Do not overwrite the old v1 artwork. Keep real SDK serialization, asset checks and fake-Discord binding, recovery, idempotency and interaction tests passing before publication.

## Bug reports and private report channels

The user explicitly requested a Bug Reports panel with a native modal, file attachments and private tickets. `bot/bug-reports.cjs` is bound only to the guild and `bug-reports` channel saved by the layout. `bot/bug-report-content.cjs` owns pure English Components V2 payloads with `pc:bugs:` IDs. Keep the public panel flat and use the immutable transparent `assets/panels/bug-reports-v1/banner.webp` asset. Publish the asset with its referencing release.

Use the SDK's Label and File Upload components in a real modal. Report opens the modal directly within Discord's initial response deadline. Defer submissions and other potentially slow actions privately before network operations. Bind each persisted modal nonce to its user, guild, source channel and expiry; reject stale, replayed or mismatched submissions. Validate all text, file counts and the 8 MiB aggregate limit before creating a private report channel.

Create private categories/channels with explicit overwrites: deny ViewChannel to everyone and allow only the opener and bot. Server administrators retain Discord's implicit access. Do not guess support-role names or grant access to unrelated roles. One active report per member must survive retries and restarts. Serialize state mutations and reconcile uncertain REST responses using durable exact identifiers. Never blindly repeat channel creation after an uncertain success. Verify saved private-channel binding and privacy before uploading report content.

Only download actual Discord-resolved modal attachments from allowlisted HTTPS Discord CDN hosts, without authorization headers or redirects. Bound time, bytes and file count, sanitize names and reupload actual bytes. Components V2 must explicitly display uploaded attachments through `attachment://` file components. Keep temporary attachments and report data outside code versions; remove expiring source URLs after successful delivery. Never log private report text, attachment URLs or tokens.

The opener or an administrator can close a report. Closing makes the channel read-only and archives it without deleting messages or files. Release the member's active slot only after closure is durably complete. Preserve ownership checks on bot messages and close interactions. Do not add a generic support, appeal or creator workflow without a new request. Keep bot-ready independent of report provisioning. Run meaningful fake-Discord tests for native modal serialization, attachment validation, privacy, ownership, deduplication, restart recovery and closure before publishing changes to this system.

### Expanded report workflow

The user's subsequent request to expand and improve the system authorizes claim/release, administrator follow-up questions, opener/admin detail submissions, report export, and reopening existing reports. Preserve the existing storage version and old records; use an additive validated workflow object and a separate ticket UI revision. Recognize old close-only and new ticket control sets so existing bot-owned messages can be updated in place. Migrate both open and closed records in bounded batches. Never recreate a manually deleted ticket or summary during migration.

Only administrators can claim a report or request information. A claim belongs to one administrator and may only be released by that administrator; do not silently take over another person's claim. The opener or administrators may add details, download, close and reopen. Bind follow-up modal nonces to actor, action, report, guild, channel, source message and expiry; acknowledge without waiting behind slow network work. Store mutations and workflow events durably before rendering them. Preserve every existing attachment when editing a summary.

Reopening uses the same private channel and reserves the opener's active slot atomically before granting write access. It must not bypass the one-active-report limit, including concurrent new submissions or a restart during reopening. Close and reopen permission updates must explicitly use the member overwrite type, work without a cached opener, and reconcile their persisted intent after uncertain responses.

`bot/bug-report-export.cjs` builds a bounded, static HTML download from whitelisted persisted fields and workflow history. Escape all user content, allow no scripts or external resources, and omit temporary attachment URLs and unknown record properties. Only form content, original attachment metadata and actions recorded through the ticket buttons are included. Label this scope clearly; never call it a full channel chat transcript. The download is ephemeral and requires the same report ownership, source and privacy checks as other private actions. Do not add a privileged Message Content or Guild Members intent, change the launcher, or require another token entry for this workflow.


## Community extensions: applications, XP and suggestions

The user's explicit request to implement the recommended Discord additions authorizes Tester applications, Content Creator applications, real XP with the seven milestone roles, and public suggestions with voting and administrator statuses. This scope does not include unrelated game work, generic support/account appeals, private messages, or automatically hosted giveaways.

Use the existing saved `support` and `suggestions` channel IDs. `community-core.cjs` supplies bounded state reads, atomic writes, serialization, exact bot-owned message validation and public-panel recovery. The panel state files are `applications-panel.json` and `suggestions-panel.json`; feature indexes and records stay separate. Panels must remain flat English Components V2, update in place, respect manual deletion and reconcile unknown POST results. No new public-channel sprawl, no reset of corrupt state and no guessing a guild or role from incomplete evidence.

`applications.cjs` and `application-content.cjs` own the `pc:apply:` interactions. Tester and Creator forms open before any network-bound lock, have bounded fields, and bind their persisted nonce to actor, type, guild, source message and expiry. One pending application per person per type. Private application channels explicitly deny everyone and admit only the applicant and bot; administrators retain implicit access. Review actions require runtime administrator checks. Approved applicants receive only the exact validated, unique, unmanaged, zero-permission `Tester` or `Content Creator` role; do not reorder the global hierarchy or recreate a missing saved role. Persist decision and singular role-application intent before API mutations, reconcile lost responses, and archive decided application channels read-only. Do not fetch arbitrary submitted profile URLs or send DMs.

`leveling.cjs` implements metadata-only XP using the standard GuildMessages intent. Never add privileged MessageContent/GuildMembers intents. Award 15 XP at most once per 60 seconds only for fresh human messages in saved general/media; persist the event watermark even during cooldown before role writes. The threshold is 100 × level squared, capped at 100. Bind assignments to existing IDs in level-roles.json, validate names, zero permissions and current bot hierarchy, and grant the highest earned milestone. Remove only lower milestone roles that this module durably owns. Use singular idempotent role PUT/DELETE calls and reconcile uncertain results. Register only guild-scoped rank and leaderboard commands by exact configuration/ownership; never bulk-set commands. Keep XP, cooldowns and queued role work across updates; recurring provisioning must retry pending roles even after initial setup is complete.

`suggestions.cjs` and `suggestion-content.cjs` own `pc:suggest:` interactions. Native forms clearly announce that submissions are public. Persist unique idea identifiers before publishing. One vote per member, allowing toggle/switch; only administrators may set Under Review, Planned, Added or Declined. Added/Declined close voting. Enforce a ten-minute submission cooldown and at most three unresolved suggestions per person. Serialize durable vote/status mutations before editing the verified idea card. Do not resurrect manually deleted cards or mutate human messages.

Keep core binding/deduplication, real-SDK component and modal serialization, application privacy/review/recovery, XP/cooldown/role recovery and suggestions vote/status tests passing. All feature setup/retry work follows bot-ready and must not change the launcher, token persistence or lifecycle IPC protocol.
