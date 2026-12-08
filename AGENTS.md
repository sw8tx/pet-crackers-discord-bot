# Pet Crackers Discord bot

## Latest moderation request (2026-12-08)

The owner has explicitly replaced the review-only honeypot with a DM followed by a ten-minute temporary server ban for eligible non-admin human posters in the saved trap channel. The ban itself disconnects them and prevents rejoining; never kick first and race a later ban. Preserve existing legacy review records, staff bans and messages. Persist every temporary-ban intent and fixed expiry before its single PUT. Recover the exact reason after a lost response and release only this case's matching ban even if the private log becomes unavailable. Retry expiry while the gateway is ready, normally every 15 seconds. Log action metadata and DM/ban/release outcomes to the existing validated private security log. `/purge amount` is administrator-only, bound to public channels of the saved guild, protects pinned posts and this bot's operational panels, and uses the Discord fourteen-day bulk-delete limit. Do not log message contents, private form fields or secrets. Preserve safe role checks and durable application decisions; slow application replies show progress and explicit failure codes, never claim an unconfirmed role assignment succeeded. The banner-free presentation request remains in effect.

## Latest presentation request (2026-12-08)

The owner now requests only removal of decorative panel banners, superseding all older banner and repost appearance requirements below. Preserve existing message IDs, text, controls, emoji assets, permissions, attachments and feature records. Do not send duplicate panels or delete messages to accomplish this request. The runtime banner cleanup is bounded to the saved guild's validated public channels and the bound public safety notice, edits only exact bot-owned Components V2 messages containing known project banner URLs, and persists its progress. Ordinary feature renderers and private replies no longer include decorative banners. Keep the 25 emoji artwork and historic banner files intact.

This is the user's NEW bot/update project. Do not edit unrelated old repositories.

## Runtime and credentials

- The Windows installer starts the launcher under the current Windows user.
- The Discord bot token stays DPAPI-encrypted in `%LOCALAPPDATA%\PetCrackersBot\secrets\discord-token.dpapi`.
- Credentials must never enter this public repository, release bundles, logs, network update requests, or npm's environment.
- Bot code is in `bot/`. The installed updater is independent of the versioned bot code.
- There is no remote terminal/control server and no inbound listening port.
- On bot-stop/SIGTERM, admit no new work and drain already tracked provisioning, interaction and message tasks before destroying the Discord client. Keep a hard five-second deadline below the installed launcher's seven-second grace period; preserve durable recovery for interrupted work. Contain shutdown errors without logging raw objects.
- Treat loss of the launcher's IPC connection as the same bounded shutdown. A launcher kill must not leave an orphaned bot accepting new work.
- The updater must observe a child's actual close before any replacement fork, rollback or lock release. A kill request, timeout or failed signal is not proof of termination. Preserve an unconfirmed child's PID and safe stop warning until its close; do not block an update bundle that never ran. Launcher changes are separate from automatic bot-package adoption.
- Use monotonic elapsed time for the connection watchdog and in-process log throttles. Wall-clock corrections must not cause premature or indefinitely delayed restarts; persisted deadlines and display timestamps still use wall time.
- `gateway-state.cjs` combines the SDK's initialized state with its public per-shard statuses. The pinned SDK can remain initialized while reconnecting; partial ShardReady/ShardResume must not clear the offline deadline or report full readiness. Health uses the same projection. Preserve one recovery IPC notification when the watchdog observes a missed recovery event.
- Polling of `latest.json` discovers published updates. A downloaded ZIP alone does not mean the user's installation is active.

## Publishing a requested bot change

1. Change the appropriate source under `bot/`.
2. Keep the bot's `bot-ready`, `bot-offline`, and `bot-stop` IPC protocol intact.
3. If dependencies changed, regenerate `bot/package-lock.json` with npm. Installation uses `npm ci --ignore-scripts`.
4. Validate syntax. Run lifecycle tests for updater/lifecycle changes; do not add redundant tests for simple text-only status edits.
5. Run `node scripts/build-release.cjs <new-unique-version>`, for example `2026.12.07.2`.
6. Run `npm run release:verify` against the stable release checkout. It must match every current bot source file, the immutable bundle, bootstrap and pointer before publication.
7. Publish the source changes, the NEW immutable `releases/<version>.json`, `bootstrap.json`, and `latest.json` together in one commit to `main`.
8. Verify the remote `latest.json` hash/version match the published bundle.

Never reuse a release ID for different contents. Never publish only bot source without updating the release pointer: clients would not receive it. A release must have a valid ready acknowledgement before replacing the local current version. Publishing a release confirms availability, not that an offline/unreachable PC installed it. Report that distinction honestly.

Updater/PowerShell changes require a launcher update/reinstallation; ordinary bot changes update automatically. Keep installation and credential state outside the code directory. Do not remove the user's saved token during reinstall or rollback.

## Discord channel layout

`bot/server-layout.cjs` provisions the requested 12-channel layout after `bot-ready`. It binds to one current guild and stores guild/category/channel IDs in the persistent data directory. Never apply the layout to every guild. Never reset unreadable state or a completed layout to force a rerun. Layout retries must not post messages, delete channels, replace existing permission overwrites, or expose private channels. A complete layout is left alone on future starts. Keep lifecycle/readiness independent from channel API operations. Before publishing changes to provisioning, run the focused fake-Discord idempotency, privacy, and recovery tests.

`bot/layout-state.cjs` owns the pure root-layout contract and unchanged specifications. Every direct reader must use it: known keys, globally unique category/channel IDs, coherent completed/pending markers and valid partial setup. Missing state is handled by the caller; malformed state is never downgraded into missing setup or silently replaced.

Final private-output checks must follow the last message/history read or durable first-send marker. Accepted records remain durable if privacy changes; do not reset an uncertain POST merely because a later privacy check fails. Role mutation guards return their fresh channel/bot snapshot so private callers can synchronously verify the source immediately before the role PUT without inserting another network gap.

After persisting an XP role intent, run the returned synchronous `assertCurrent()` immediately before dispatch. Current channel cache changes invalidate the earlier complete REST evidence; the cache never establishes completeness or authorizes a role by itself. Keep an older uncertain intent when a fresh definitely-unsent attempt is retired.

### Read-only setup diagnosis

`setup-diagnostics.cjs` reads only the root layout, Level Role and Emoji Import bindings. It performs at most four bounded fresh server reads within one six-second deadline and never creates, renames, repairs or writes resources. Return only fixed issue codes and bounded counts, never IDs, names, API errors or private ticket records. Unknown evidence is not a zero or confirmed deletion.

The explicit private Health **Setup Checks** page requires a valid actor/source view and current Administrator before and after the inspection. Cache only the safe result for 30 seconds; never cache the caller's authority. A missing/corrupt root layout may be diagnosed through an existing validated Health command/bot/server binding, with no initialization or fallback to another server. Preserve legacy short-lived refresh views. Restricted emojis with uncached role IDs must still use Unicode fallbacks.

Guard ownership validation must reject confirmed timeout stages without a saved attempt marker, and reject confirmed timeout fields on review/dismissed/unconfirmed stages. Preserve valid legacy completed decisions and uncertain-action recovery; no contradictory state may authorize clearing another moderator's timeout.

## Automatic emoji import

`bot/emoji-import.cjs` installs the requested icon pack after the bot is connected. Use the same guild binding as the channel layout. Preserve `rest.retries: 0`: blind SDK retries of a successful POST with a lost response can create duplicates. The importer reconciles authoritative server state before its next attempt; normal Discord rate-limit waiting still applies.

`bot/emoji-manifest.json` binds each name to its exact WebP file, byte count and SHA-256 hash. Files under `assets/emotes/pet-crackers-icons-1/` are immutable 128px upload exports of the user's 25 generated icons. Publish these assets and their manifest atomically with the release. Use a new versioned asset directory for changed artwork. Never send the bot token to the asset host. Never delete or overwrite unrelated emojis or silently take over an occupied name. Keep import state and status outside code versions; an already completed import must not undo later manual removals or renames.

## Level roles

The user explicitly listed seven requested roles: `Level 1`, `Level 5`, `Level 10`, `Level 25`, `Level 50`, `Level 75` and `Level 100`. `bot/level-roles.cjs` provisions exactly those roles in the guild already bound by `server-layout.json`. It must not guess a new guild or grant privileges. The later explicit request under Community extensions authorizes a separate XP/assignment module; keep provisioning and member assignment separate.

Create new roles with zero permissions, `mentionable: false`, `hoist: false`, and the configured single pastel colour. Create missing roles in descending level order without explicitly reordering existing roles. Reuse an existing role only when its exact name is unique, it is not managed and its permissions are zero. Do not edit unrelated roles or widen access. Preflight conflicts before creating any role. Persist binding and each resulting ID, preserve REST retries0, and fetch authoritative roles to reconcile uncertain sends before another creation attempt.

Keep `level-roles.json` and status outside code versions. Never discard corrupt or conflicting state, recreate missing saved roles, or undo manual changes after completion. Role provisioning must not delay bot-ready or panel delivery. Keep all seven levels in the English Level Perks card. The newly requested XP system is described as active; future game rewards must stay explicitly planned. Run the focused fake-Discord role provisioning tests before publishing changes to this module.

## Interactive community panel

The user explicitly requested one public English welcome/rules panel and button replies. `bot/community-panel.cjs` may publish that panel in the existing layout's saved `rules` channel. The layout provisioner's no-message rule still applies to that separate module. Never post this panel to every guild or choose a new channel based only on its name.

`bot/panel-content.cjs` contains pure Components V2 payload builders and all English information text. Keep the Visit Game response exactly `Game will be available soon.` until the user supplies a real game link through chat or the explicit administrator Connect Game form. Social URLs remain placeholders; launch rewards must not be presented as active before implemented. The user has specified Bug Reports, Tester/Content Creator applications and, in the later server-wide request below, general support and appeals.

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

The user's explicit request to implement the recommended Discord additions authorized Tester applications, Content Creator applications, real XP with the seven milestone roles, and public suggestions with voting and administrator statuses. The subsequent broader request below additionally authorizes the member hub, general support, honeypot, administrator-created giveaways, real public game statistics and server health. Unrelated game changes and private messages remain outside these implementations.

Use the existing saved `support` and `suggestions` channel IDs. `community-core.cjs` supplies bounded state reads, atomic writes, serialization, exact bot-owned message validation and public-panel recovery. The panel state files are `applications-panel.json` and `suggestions-panel.json`; feature indexes and records stay separate. Panels must remain flat English Components V2, update in place, respect manual deletion and reconcile unknown POST results. No new public-channel sprawl, no reset of corrupt state and no guessing a guild or role from incomplete evidence.

`applications.cjs` and `application-content.cjs` own the `pc:apply:` interactions. Tester and Creator forms open before any network-bound lock, have bounded fields, and bind their persisted nonce to actor, type, guild, source message and expiry. One pending application per person per type. Private application channels explicitly deny everyone and admit only the applicant and bot; administrators retain implicit access. Review actions require runtime administrator checks. Approved applicants receive only the exact validated, unique, unmanaged, zero-permission `Tester` or `Content Creator` role; do not reorder the global hierarchy or recreate a missing saved role. Persist decision and singular role-application intent before API mutations, reconcile lost responses, and archive decided application channels read-only. Do not fetch arbitrary submitted profile URLs or send DMs.

`leveling.cjs` implements metadata-only XP using the standard GuildMessages intent. Never add privileged MessageContent/GuildMembers intents. Award 15 XP at most once per 60 seconds only for fresh human messages in saved general/media; persist the event watermark even during cooldown before role writes. The threshold is 100 × level squared, capped at 100. Bind assignments to existing IDs in level-roles.json, validate names, zero permissions and current bot hierarchy, and grant the highest earned milestone. Remove only lower milestone roles that this module durably owns. Use singular idempotent role PUT/DELETE calls and reconcile uncertain results. Register only guild-scoped rank and leaderboard commands by exact configuration/ownership; never bulk-set commands. Keep XP, cooldowns and queued role work across updates; recurring provisioning must retry pending roles even after initial setup is complete.

`suggestions.cjs` and `suggestion-content.cjs` own `pc:suggest:` interactions. Native forms clearly announce that submissions are public. Persist unique idea identifiers before publishing. One vote per member, allowing toggle/switch; only administrators may set Under Review, Planned, Added or Declined. Added/Declined close voting. Enforce a ten-minute submission cooldown and at most three unresolved suggestions per person. Serialize durable vote/status mutations before editing the verified idea card. Do not resurrect manually deleted cards or mutate human messages.

Keep core binding/deduplication, real-SDK component and modal serialization, application privacy/review/recovery, XP/cooldown/role recovery and suggestions vote/status tests passing. All feature setup/retry work follows bot-ready and must not change the launcher, token persistence or lifecycle IPC protocol.

Public bot-message ownership continues to reject all webhook messages. Private interaction replies use `isOwnedInteractionReply`, which requires Ephemeral, the exact bot author and control IDs, and permits webhook/application identifiers only when they equal this bot. Actor, source, message, nonce and expiry bindings remain the caller's responsibility. Test real SDK Message objects with application-webhook fields; do not model every interaction reply as an ordinary channel message.

The seven-hour expansion adds `community-history.cjs` for bounded private navigation reached through the existing Giveaway, Codes and My Suggestions controls. Save view-control metadata only, never copies of feature records. Read each page from validated current records, preserve exact code case and persisted giveaway winners, and never redraw or mutate a feature while browsing. Reconcile uncertain edits without making a new message. Keep all existing public control IDs so saved panels remain owned and editable.

## Expanded server work: roles, protection, live data and V2 systems

The user explicitly requested one hour of work on the server, roles, honeypots, systems, V2, in-game live stats, UI and emojis. This authorizes implementation and normal automatic publication of the following systems within this same Pet Crackers project. Keep the existing launcher and saved token unchanged; publication still does not establish that the user's Windows instance received the release.

`community-theme.cjs` reuses the 25 already imported icons, validating the manifest, saved hashes, exact live names, guild and unrestricted availability. Use Unicode fallback when artwork is missing. Only controlled UI strings may use custom icons; do not expand arbitrary user text or change its length limits. Small native V2 thumbnail sections use the existing immutable transparent icon assets. Preserve the user's old main rules banner and flat layout.

### Member hub and role safety

`member-hub.cjs` and `member-hub-content.cjs` own `pc:member:` in the saved welcome channel. Create/reuse eight decorative zero-permission roles: Community Member; Game Updates, Giveaway Ping, Playtest Ping, Event Ping; PC Player, Mobile Player and Console Player. Names must be unique, roles unmanaged and below the bot. Before automatic assignment, also inspect authoritative channel overwrites: zero base permissions do not prove a role has no additional access. Do not assign roles with nonzero allow or deny overwrites as decorative rewards/preferences. Apply the same safety principle to application and level assignments.

Role selection is an explicit complete choice among the seven optional roles, with zero choices allowed. Never remove unrelated roles. Rule acknowledgement grants only the Community Member badge; it is not verification or an access gate. Persist a user's intended assignment before singular idempotent API writes, serialize per user, reject replayed/older choices and reconcile fresh membership. Saved role IDs, manual changes and removals are authoritative. Bound private picker forms to person, guild, channel, source, nonce and 15-minute expiry. Pending consented role changes must retry even if the public panel is manually deleted.

### General support

`support-desk.cjs` and `support-content.cjs` own `pc:support:` in the saved support channel alongside applications. Native selection opens a General Help, Player Report, Appeal or Partnership form directly. Form fields are subject, details and optional Roblox username; attachments are uploaded into the resulting private channel, not claimed as a modal feature. Use an owned private Support Tickets category and exact opener/bot/everyone overwrites. Only implicit server administrators also see tickets; never guess a team-role name.

Enforce one active general support ticket per person separately from bugs and applications. Persist active reservations, creation identifiers and intent before channel/message/permission writes. Reconcile uncertain results and preserve manual deletions. Only administrators may claim; only the assigned administrator may release. The opener or administrator can close and reopen the same channel, atomically reserving the active slot before restoring write access. Keep messages and attachments, no deletion or automatic chat export. Panel loss must not disable verified private ticket actions or recovery.

### Giveaways

`giveaways.cjs` and `giveaway-content.cjs` own `pc:giveaway:` in the saved giveaways channel. Only administrators may create, end early or cancel with a reason. Durations are 10 minutes–7 days, winners 1–10, at most ten active giveaways and a one-minute host cooldown. Native forms are actor/source/nonce/expiry bound. Use distinct Enter and Leave actions, one entry per human, closed deadline checks and no pings/DMs.

Use cryptographic random selection without replacement and persist winners once before rendering results. Retries or restarts must never redraw, extend deadlines or blindly duplicate public messages. Periodically finish bounded due giveaways independently from the hub panel. Deleted pending cards are not permission to republish. Staff handles eligibility and prize delivery; do not promise or automate unimplemented game rewards.

### Honeypot and native mention protection

Fresh reviewer authorization is required before a new moderation decision and again before the first timeout/clear write after a queued or recovered intent. Refresh guild ownership, role definitions and that single member. A definite loss of authorization cancels only an unattempted intent; a later role grant must not revive it. Previously attempted writes still reconcile their outcome without reapplying them. The safe status may expose only the fixed `permissionScope` values `setup` or `moderation`, never case contents or actor details.

`server-guard.cjs` and `guard-content.cjs` own `pc:guard:`. Create only the explicitly marked do-not-interact channel and private security-log under an owned Server Safety category. No deceptive rewards or verification bait. The trap uses a 60-second slowmode and prevents attachments, embeds, mass mentions and threads for normal members. Record only fresh human message metadata and links, never content or attachment URLs. Ignore bots/webhooks/system messages/owner/administrators and coalesce repeated member hits for a minute.

A hit is only a private review case. No automatic punishment. Runtime-authorized administrators may dismiss or explicitly request ten minutes of timeout after fresh permissions, target hierarchy and current moderation checks. Save the original absolute expiry and attempted intent before PATCH; do not extend on retry. Only reconcile matching expiry as owned if the bot already attempted the write. Clear only a still-identical timeout owned by that case. Existing staff moderation remains intact.

When Manage Guild is available, the optional native MentionSpam AutoMod rule blocks messages exceeding eight unique user/role mentions. It has no automatic timeout or content-forwarding action. Preserve preexisting rules and subsequent staff changes, disablement or deletion; reconcile uncertain creates against exact bot-owned configuration. Optional AutoMod failure must not block honeypot setup. No privileged gateway intent is added.

### Team-listed game codes

The user's prior explicit Game Codes request and current broad server/system expansion authorize `game-codes.cjs` and `game-code-content.cjs` in the saved codes channel, with `pc:codes:` IDs. Show an honest empty state until administrators explicitly publish real entries through Add Code. Use source/actor/nonce-bound native forms; code is ASCII letters/digits/underscore/hyphen, at most 40 characters. Preserve exact submitted case for redemption and use a separate case-insensitive key only to prevent duplicates. Reward description is at most 250 characters; optional duration is 1–365 days from creation. Permit at most 25 active and 1,000 retained entries. Do not fetch arbitrary submitted URLs.

Each bot-owned public card contains the team-listed code, reward description, author and optional absolute expiry. Use Listed, Expired and Withdrawn accurately; Listed is not proof of game validity. Only administrators may publish or withdraw, with a reason for withdrawal. Persist state and exact message identity before sending/editing, reconcile unknown writes and respect manual deletion. Expiration and pending delivery retry in bounded batches independently of the hub panel. No fabricated codes, external redemption, DMs, item grants or guarantees; users redeem inside the real game according to its instructions.

### Public Roblox statistics

`game-stats.cjs` and `game-stats-content.cjs` own `pc:stats:` in saved updates. An administrator's Connect Game form accepts only a public Roblox games URL or positive Place ID, validates it through the allowlisted official universe resolver and games API, then stores the exact verified binding. No Roblox cookies/keys, arbitrary URL fetching, redirects or mock live numbers. Preserve the current configuration when validation fails and reject stale configuration forms. Do not choose an unrelated game to populate an empty panel.

During this work the user explicitly confirmed that the Roblox link/Place ID does not exist yet. Keep the public unconfigured state as a clean Coming Soon announcement, with no error-like connection warning or invented metrics. The administrator control remains ready for the future actual game; do not ask for a presently nonexistent ID again.

Fetch playing, visits, favorite count and server capacity about every 120 seconds, with shared manual/automatic cache, bounded response/time and failure backoff. Preserve last successful values, clearly mark them stale and show Unavailable when a field is absent. Other gameplay counters require real Studio integration, which is not present. Read the verified saved configuration for Visit Game in existing rules/bug panels; leave the exact original placeholder when unconfigured. A surviving panel with missing data is not a blank new configuration.

### Private runtime health

The private view includes an explicit Permission Checks page. The default overview performs only its current-administrator authorization reads, with no bot-permission diagnostic probe. Check only reported permission failures through fresh roles, the bot's own member and deduplicated saved public channels; share diagnostic results for 30 seconds and stop further probe steps after the six-second deadline. Never cache the caller's administrator authority; recheck it after slow snapshot/probe work and before saving/releasing a new view. Unknown or inaccessible evidence means Unable to verify. Do not fetch private records, suggest Administrator, mutate permissions or claim that a public-panel check verifies private overwrites or target hierarchy.

`server-health.cjs` and `server-health-content.cjs` own only guild-scoped `/server-status` and `pc:health:`. Use exact registration/recovery without bulk-setting commands, preserve staff edits/deletion, and enforce administrator authorization at runtime. Render only allowlisted bounded feature status projections and a launcher report matching process.pid and process.ppid. Never display PIDs, file paths, raw errors, tokens, private form data or chat logs. Missing/corrupt states and timestamps stay explicit. A bound private Refresh updates the same view for 15 minutes.

All seven modules run after bot-ready and have independent recurring recovery. Store records, nonces, selections and status outside code versions. Test meaningful real-SDK UI constraints, privacy, authorization, duplicate events, uncertain responses and restart recovery before publication. Keep the three standard intents and `rest.retries: 0`.

## Follow-up workflows and current-authority boundaries

The existing broad server-expansion authorization includes the implemented Support follow-up and suggestion-review workflows. Preserve old public component IDs and the old transparent Rules banner. Public messages remain English and flat V2 surfaces.

`admin-authority.cjs` verifies current guild ownership, fresh roles and one fresh member after the initial interaction ACK. Use it for new administrator mutations and release of private staff-only data. A signed interaction's old permission snapshot is only an early filter. After the authority await, recheck the exact relevant private/public channel and original bot message before committing or releasing data. Do not put remote authority calls inside local native-modal form queues: forms must still open within Discord's initial-response deadline. Revalidate nonce, expiry and state immediately before the local commit. Already durable decisions recover their saved result; they are not new decisions. A private export or a new history page always requires current access, even if an earlier page was authorized.

Support uses additive `support-workflow.cjs` data with 100 immutable recorded events, 1,000-character notes and a 512 KiB record bound. Reserve the last history slot for Close; do not reopen a full archive into an unclosable state. Preserve original fields and existing chat/files. Request Info waits for the opener; the opener's Add Details returns it to the team. Ticket History is a private stable snapshot: full original form, then one complete saved event per page. Bind actor, exact original ticket/summary, bot/application, ephemeral response ID, view nonce, expiry and interaction watermark. Never infer the history viewer from another member's view. Migrate legacy four-control summaries in place with at most 30 local scans and three remote migration attempts per provision; accept only the two exact owned control sets, never arbitrary edited messages.

Suggestion status changes require a public reason of at most 400 characters. Bind each form to the current predecessor status interaction, reject stale concurrent reviews, retain the latest 50 actual decisions and preserve their total count. Save a decision before rendering. The durable decision's form nonce prevents a second decision after a lost form-consumption write. Review History is member-readable but privately paginated and only renders while the original public card is still available. Its typed entity is exactly `{type:'suggestion', id:<24-hex nonce>}`; verify the saved viewer/entity binding before resolving that record.

Giveaway cancellation reserves the original card queue before its ACK resolves, using only the verified original card's existing control IDs to find the queue. The stored form still supplies the final actor/source authorization. Recheck absolute deadlines after all remote reads: a due giveaway gets its one saved natural draw, never a late cancellation. Code withdrawal likewise respects a deadline crossed during authority reads. Exact entered code case remains unchanged.

The optional container path uses the same updater/bootstrap and a persistent `/data` volume, with only `updater.lock` in an explicitly configured ephemeral `PET_CRACKERS_LOCK_DIR`. Defaults preserve Windows paths. This is not a distributed lock and must not be used to bypass a live Windows process or another writer. The Docker/Railway preparation is not evidence of deployment; account access, a quiescent state import and an observed single-instance cutover are still required.

Optional installed-cache retention belongs to the launcher, not to an automatic bot package. The default remains disabled; the cloud image explicitly keeps three verified caches. Only prune after a successful update handover and durable current-version write, while protecting the running and previous confirmed releases. Keep the previous hash across restarts. A fresh opt-in installation records bounded ownership evidence before the bot can write there; legacy, changed, foreign or symlinked trees remain untouched. Remove only verified individual cache files and empty directories, never private feature data or unfinished staging directories. Cleanup errors must not roll back a healthy new bot. This is not a quota for total runtime data.

`.gitattributes` preserves source LF bytes and disables text conversion for immutable release/bootstrap packages. Keep the real Windows-style Git checkout regression. Do not rewrite an old immutable release to accommodate a checkout filter or weaken byte-for-byte package verification.

Shared public-panel provisioning rechecks the exact guild/channel/bot binding and public destination after history/message reads. A new POST is preceded by that check after its send marker is durable. A definitely unsent preflight failure may retire the marker; failed marker retirement remains conservatively uncertain. Existing-message and unchanged-panel paths must also reject a source that became private during the read. No check provides atomic protection against remote changes after the final validation.

## Readonly profile, uncertain moderation and game connection boundaries

My Profile reads only a validated own-member XP projection and current roles. It must never initialize missing XP state, award XP, retry pending assignments or repair manual role membership. A valid index without a member entry means zero XP; missing, damaged or foreign-bound state means Unavailable. Match roles by saved ID and display their observed names honestly. Keep pending requested changes separate from current Discord memberships.

Guard's pending action validator binds the exact actor, interaction, stage and original deadline. An unattempted timeout that reaches its deadline returns to review; an attempted but unknown result becomes `unconfirmed`, without inventing owned timeout fields or sending again. Confirmed timeout ownership and natural expiry remain separate. A clear request must use the already owned deadline. Preserve completed legacy decisions, and never rewrite corrupt action state to make it executable.

Connect Game retains its existing shared refresh/configuration queue but performs all Discord/Roblox work outside the per-user form queue. Check fresh administrator/source evidence before and after Roblox, then revalidate form actor/source/nonce/expiry/revision immediately before local commit. Save configuration/revision before form consumption. Persist the server-wide Connect attempt reservation before its first external request; keep its 120-second lane separate from the existing automatic/manual 120-second polling lane to avoid background starvation. Real HTTP 429 creates one persisted exponential backoff shared by both lanes, capped at fifteen minutes. Present invalid requestBudget metadata fails closed, while absent legacy metadata remains compatible. No real game is configured by this development work.

## Accepted preferences, role recovery and private return links

Member preferences store the accepted `consumedFormNonce` atomically with the requested role set before any role mutation. Keep it through completion and rules acknowledgement. Picker schema 2 requires a fresh menu after upgrade; legacy accepted pending requests still recover. A new interaction ID cannot revive consumed consent, and old recovery must not consume or overwrite a newer picker.

XP role intents must match actually earned milestones and module-owned removals. Preserve valid older earned grants interrupted while XP advanced, but reject default-role targets, future milestones and removals without ownership. A missing XP index cannot initialize while either owned rank command survives or command evidence is uncertain. Level-role provisioning persists one exact `pendingCreate` before POST; unknown responses wait for authoritative reconciliation, while definitive rejection remains retryable.

My Ticket, My Applications and My Report offer only the caller's validated saved record and exact current private destination. Verify category/channel/type/topic/overwrites and the original bot summary, then recheck the channel after the message read. Readonly discovery needs read access, not mutation permissions; it must not repair data or channels. Already-active entry paths defer before remote checks. Bug My Report prefers active then bounded recent metadata; optional old recent-pointer eviction never deletes records, attachments, decisions or active reservations. Missing Bug index with retained report files fails closed. Only an exact requested Bug message and definitive deletion response count as such.

## Setup recovery, record integrity and diagnostic freshness

Layout and icon creation save one exact pending creation before POST. Unknown responses stay pending until authoritative reconciliation; absent results do not authorize another POST. Definitive rejections may retire the unsent attempt. Refresh role definitions before the bot member: SDK permission getters use the role cache, so fetching only the member is insufficient. Check bounded complete role evidence and SDK cache parity, then current names/bindings before later creates. Validate response provenance and unique saved IDs before accepting success. Missing root layout with existing feature files/directories is an error; inspect existence only, never private record contents. Status/token files alone do not prove previous setup. Fresh emoji import waits for the root layout binding; malformed optional root pending metadata must be rejected by its reader too.

Giveaway and Code index metadata optionally carries `queued`, which must exactly match its active reservation when present. Save acceptance/release and this evidence atomically. Validate legacy and orphan bodies jointly in bounded batches of at most 25 bodies and 4 MiB, using coherent opened-file reads while holding only the local state queue. Do not acquire record queues or call Discord inside this audit. Pending migration blocks only genuinely new acceptance; already accepted work and saved draws continue. Inconsistent evidence fails closed instead of silently reactivating entries. Missing indexes with existing panel/record evidence cannot initialize over those records.

Application declines revalidate the exact form, expiry, record, active slot and latest pointer after remote authority/source checks, under the short local state queue. Save the decision before consuming its form. Bug Report writes respect the 4 MiB reader limit. Project the full close/reopen transition before new intents or permission writes; reopening and new notes/assignment changes must also reserve a subsequent close. Preserve already durable notes and intents rather than rejecting their recovery retroactively or truncating data.

Health distinguishes recurring reports older than five minutes and timestamps more than one minute in the future. Preserve fixed prior diagnoses without claiming current readiness. Successful layout, emoji and level-role setup are historical `Setup completed` evidence, because those provisioners intentionally stop after completion. Pending setup reports still become overdue. Accept only canonical UTC calendar dates. Entry-check progress may expose only the known bounded integer count, not record details or raw error text.


### Embedded running release identity

The release builder embeds canonical `release-info.json` with the actual immutable package version and includes it in source, bundle hashes and bootstrap. Prepare metadata in memory and reject invalid sources or a reused different release ID before writing it. `release-info.cjs` reads a bounded regular UTF-8 file and returns only a valid version or null. Health prioritizes this running package identity, while keeping matching-process launcher fallback for historical packages. A package containing the loader must also contain matching metadata; historical packages with neither remain valid.

### New consent and administrator continuity

`assertCurrentAdministrator` establishes authority with fresh guild, role and exact-member reads. Its non-enumerable synchronous `assertCurrent()` invalidates the prepared result on observed SDK owner, member, role or guild changes. Call it after later source/filesystem waits immediately before a new protected decision or private output. Caches only invalidate fresh evidence; they never grant authority. Do not retry an already committed decision as new or add REST loops to native modal opening queues.

New Member Hub selections and rules acknowledgements require the current exact public source after remote reads, with final local form expiry/binding validation. Already accepted pending consent does not depend on the hub still existing. XP role recovery proceeds independently of command reconciliation errors, except invalid or unwritable state; use the shared Level Role state validator.

### Application follow-ups and history

Application workflow metadata is additive and validated. Preserve old records and both original and new summary controls; migrate existing open/decided summaries in bounded batches without replacing their channels or messages. Claims belong to one administrator and only that reviewer releases them. Request Info is administrator-only; applicants and current administrators may add details and read the private history. Keep forms actor/source/nonce-bound and reserve final-decision capacity within the 100-event and bounded-record limits. Persist events before consuming forms or rendering. History views bind the actor, exact reply and immutable snapshot; confirm a page only after a successful edit so lost responses do not skip entries. Existing full histories must remain decidable. Recheck prepared authority and private source immediately before all new writes and disclosures.


Fresh Administrator evidence must match the pinned SDK role definitions semantically. The SDK complete-role fetch does not remove cached roles absent from its response; those stale definitions must never supply Administrator through a member getter. Preserve concurrent unchanged refreshes and avoid extra REST rounds or cache mutation.

Private source guards capture the channel-cache manager before awaiting source reads and require successfully fetched bound category/channel IDs to remain present. SDK deletion can leave old returned objects unchanged. All complete REST binding/privacy checks remain required.

Public community actions (Giveaways, Suggestions, Codes) recheck the exact saved source after final message reads and synchronously before new commits after local reads. Rendering accepted state and first sends recheck the destination immediately before API dispatch. Track whether POST actually began; retire only a proven unsent attempt, preserve unknown started sends. Check absolute Giveaway/Code expiry after the durable first-send marker. Persist draws/closure once and never redraw or repost accepted work because a reply was lost.

## Banner artwork and explicit cloud XP recovery

Use the real, generated Pet Crackers banner assets for feature headers through `brandedBanner` / `brandedPanelHeader`. The fixed allowlist covers `community-v3` and the existing Codes, Giveaways and Levels artwork. Keep native headings, instructions and controls readable if decorative media cannot load; preserve English copy, Unicode emoji fallbacks, flat public V2 surfaces and the original transparent Rules banner. Public panel updates use their existing payload hashes and saved messages, not new posts. Source prompts, dimensions and hashes live alongside the new assets.

The user's explicit activation without the unavailable Windows snapshot permits one narrowly scoped new XP start; it does not permit overwriting existing or corrupt state. Ordinary provisioning still fails closed when owned rank commands survive a missing XP index. Only an explicit `PET_CRACKERS_XP_RECOVERY_REQUEST` with a canonical expiry within 15 minutes and a 24-character lowercase hexadecimal request ID enables the operational helper. It binds the saved root layout, actual bot/application and freshly fetched exact owned commands, then checks a required synchronous wall/monotonic/shutdown guard before writes. Do not enable this on ordinary installations.

Recovery exclusively creates `leveling-recovery.json` before publishing a new index with a create-only hard link. Existing XP, roles and commands are never rewritten by this helper. Preserve the receipt in backups and root-layout evidence; any later missing index remains blocked, even under a different request ID. An interrupted or uncertain attempt cannot automatically re-arm. Reconcile only an exactly matching durable initial result; otherwise inspect and recover deliberately. Future Windows import must preserve both old and newly accepted cloud histories.


## Red-and-white information artwork (8 December, latest request)

The user explicitly superseded the former purple/violet banner design. All current public Pet Crackers information panels and the seven private main welcome-info replies now use the fixed `assets/panels/community-red-1/*.webp` red/white family. Each banner has its own `PET CRACKERS` header, matching label and relevant icon; these images are discrete, 1200×400 WebP files (22 verified assets). The main welcome remains flat native Components V2 with no filled Container. Information messages remain readable when the image host is unavailable. The rules-book artwork is red/white rather than the earlier v1 purple book; the explicit later instruction takes precedence. Do not remove historical graphic files, restore violet artwork automatically or use an unverified external image URL. Private ticket evidence and stored user data are never banner-cleanup targets. The prior user-authorized one-time channel repost is separate from changing banner URLs; do not duplicate or delete messages during ordinary image updates.


### New public channel graphic rollout (December 8)

The user asked for coherent, larger red/white illustrated banners in every public text channel and in the existing information embeds, after the smaller plain badge artwork looked wrong in Discord. The immutable 25-file `community-red-2` family (1200x480 WebP) replaces v1 *as a reference only*; never delete the historical assets. Keep separate images for all 22 previous topics plus General Chat, Media Gallery and Game Updates. Public panels update their saved verified messages in place, preserving Components V2, custom IDs, existing tickets, roles and private records. The one-time public introductory messages in welcome, rules, updates, general and media use the existing bounded repost receipt and verified saved channel bindings; do not post into private moderation or voice channels and do not duplicate on restart. The main welcome retains its flat background. Roblox remains Coming Soon.
