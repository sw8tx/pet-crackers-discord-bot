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

## Interactive community panel

The user explicitly requested one public English welcome/rules panel and button replies. `bot/community-panel.cjs` may publish that panel in the existing layout's saved `rules` channel. The layout provisioner's no-message rule still applies to that separate module. Never post this panel to every guild or choose a new channel based only on its name.

`bot/panel-content.cjs` contains pure Components V2 payload builders and all English information text. Keep the Visit Game response exactly `Game will be available soon.` until the user supplies a real game link. Social URLs remain placeholders; levels, launch rewards and ticket applications must not be presented as active systems before those systems are implemented. The user will define the ticket workflow later.

Keep the top-right button accessory, banner, channel references and 3+4 button rows. Components V2 messages need `IsComponentsV2` and must not mix in legacy content or embeds. Private replies are deferred ephemerally; edit replies must not attempt to change the Ephemeral flag. Use a persistent InteractionCreate handler so buttons survive process restarts.

The panel stores its guild/channel/message IDs, stable nonce and render hash outside code versions. Persist binding before sending, preserve REST retries0, use enforceNonce and reconcile authoritative history after uncertain sends. Update only a verified bot-owned panel. Never overwrite another author's messages, infer absence from incomplete history, reset corrupt state, or silently recreate a manually deleted completed panel. Provisioning must not delay bot-ready or depend on a slow emoji import. Serialize panel jobs and recheck pending or newly available emoji content without spamming messages.

Publish the immutable `assets/panels/community-v1/banner.webp` with its referencing release. Keep real SDK serialization and fake-Discord binding, recovery, idempotency and interaction tests passing before publication.
