# Pet Crackers · Roblox chat code ↔ Discord linking

## What members do

1. In the **Pet Crackers Discord server**, run **`/link`** (no username and no profile-bio editing).
2. A private Discord response displays a **20-character one-time code**, valid for 15 minutes.
3. Join the **published Pet Crackers Roblox game**, open the native Roblox chat, and type `/link CODE`.
4. The Roblox **server** receives the chat command and securely POSTs the code and the real `TextSource.UserId` to the bot. Neither the client nor an arbitrary game RemoteEvent can assert a Discord identity or VIP status.
5. The bot consumes the code atomically, saves the verified Roblox ↔ Discord account pair, and queues role reconciliation.
6. The Roblox server separately performs a fresh purchased Gamepass ownership check. Only a **confirmed VIP event** may grant the configured VIP Discord role. A later confirmed revocation removes it.
7. Members can use **`/unlink`** in Discord to remove the link and queue role removal.

Roblox's `TextChatCommand` intercepts `/link CODE` before it is sent as a public chat message. For users unable to access chat, the **profile panel in the top-right** provides a code field that sends **only** the code through a server-side RemoteEvent: the server still derives the authenticated `Player.UserId` and verifies the code with the bot.

**Bio-based Discord `/verify` has been retired**; pending legacy bio codes do not authorize the new flow. Existing verified links remain stored. Do not delete the bot's `/data/roblox-vip.sqlite` database.

## Files and where they go in Roblox Studio

| GitHub source | Roblox Studio destination |
| --- | --- |
| `roblox/VIPPlayers.server.lua` | Replace **the one existing** `ServerScriptService > VIPPlayers` **Script**. Never run two VIP scripts. |
| `roblox/StarterPlayerScripts/PetCrackersProfile.client.lua` | Create a **LocalScript** at `StarterPlayer > StarterPlayerScripts > PetCrackersProfile`. |

The server script creates the `TextChatService > PetCrackersLinkCommand` with `PrimaryAlias = /link` automatically. Do not create a second conflicting TextChatCommand with the same alias. The script also creates the necessary `ReplicatedStorage > PetCrackersAccountLink` folder and two RemoteEvents (SubmitCode/Feedback). RemoteEvents do **not** set VIP status: code submission is only an account-ownership request.

The profile icon uses the player's Roblox headshot and opens a lightweight top-right panel showing **General Information** (username, Roblox ID, VIP status, Discord link status, standard game mode). **Custom Modes** says "Coming soon" and does not invent an unfinished gameplay system. Attributes `SPARKLE_IsVIP`, `SPARKLE_VIPSource` and `SPARKLE_DiscordLinked` are written only by the server.

### Roblox server configuration

At the top of `ServerScriptService.VIPPlayers` check:

```lua
local VIP_GAMEPASS_ID = 2117065315
local DISCORD_SYNC_URL = "https://pet-crackers-production.up.railway.app/roblox/vip-sync"
local DISCORD_SECRET_NAME = "VIP_DISCORD_BRIDGE_KEY"
local RECHECK_SECONDS = 300
```

The existing allowlist remains `7383597684`, `2004690946`, and `5806237807`.

In **Roblox Creator Dashboard → Pet Crackers → Secrets**, the experience secret named `VIP_DISCORD_BRIDGE_KEY` must have the **same value** as the Railway environment variable `ROBLOX_SYNC_SECRET`. Do not add a secret to Roblox code, GitHub, screenshots, chat or the client. Allowlist the single Railway domain `pet-crackers-production.up.railway.app`.

In Studio **File → Experience Settings → Security**, enable **Allow HTTP Requests**. Use **TextChatService** for in-game text chat. The script uses `TextChatCommand.Triggered` (not `Player.Chatted` or unfiltered general chat). Code submissions aren't broadcast to other players.

**Local Playtest vs live server:** Experience Secrets are normally unavailable in the ordinary local Studio Playtest; a "secret not found" message there does not prove that the published experience is broken. Use a published private test server with real secrets for end-to-end testing or configure Roblox Local Secrets separately for isolated testing. Merely saving a Studio place doesn't publish it. You must manually publish both scripts into the Roblox experience.

## Discord and Railway configuration

In Railway, the existing service `pet-crackers` already contains the bot process. Keep that service and its persistent `/data` volume. Do not start a second Discord client or delete existing data.

| Variable | Value or purpose |
| --- | --- |
| `DISCORD_BOT_TOKEN` | Existing secret token (never show or change unnecessarily). |
| `DISCORD_GUILD_ID` | Exact Pet Crackers Discord server ID. |
| `VIP_ROLE_ID` | Existing crown VIP role, `1580658079182364825`. |
| `DISCORD_LINKED_ROLE_ID` | **Optional:** ID of an existing, unprivileged "🔗 Discord Linked" role. The bot never creates it. If unset, the member still gets the in-game Linked badge and the verified link; no additional Discord role is added. |
| `VIP_GAMEPASS_ID` | `2117065315`. |
| `ROBLOX_UNIVERSE_ID` | `10780508953`. |
| `ROBLOX_SYNC_SECRET` | Shared random secret, at least 32 characters. Must equal Roblox `VIP_DISCORD_BRIDGE_KEY`. Never share its value. |
| `VIP_SYNC_PUBLIC_URL` | `https://pet-crackers-production.up.railway.app/roblox/vip-sync`. The bridge derives `/roblox/account-link` and `/roblox/link-status` on this same host. |
| `PORT` | `3000` for the Railway HTTPS domain mapping. |
| `PET_CRACKERS_DATA_DIR` | `/data` on Railway. |
| `PET_CRACKERS_VIP_MEMBERS_INTENT` | Optional `enabled`, **only after** enabling Server Members Intent in the Discord Developer Portal. |

The old `ROBLOX_OPEN_CLOUD_API_KEY` is **not required** for chat-code linking. It was used by the retired profile-bio `/verify` and can be removed from Railway later by the owner after confirming nothing else uses it.

The bot must have **Manage Roles** and its highest role must be **above** the existing VIP role and any optional Linked role. Both member roles must not have administrator, moderation or role-management permissions. The bot preserves existing role IDs and never invents or creates a new role.

### Private HTTP routes

All three require HTTPS from Railway, exact configured host, JSON, the same `x-api-key` server secret, size limits and per-user rate limiting:

- `POST /roblox/vip-sync`: existing separate trusted gamepass/allowlist status observations (with replay and timestamp checks).
- `POST /roblox/account-link`: consumes one-time Discord code, maps **actual Roblox server UserId** to Discord, with event-ID idempotence.
- `POST /roblox/link-status`: returns only a Boolean link state for the authenticated Roblox server's private profile HUD.

A code **does not grant VIP**. The account-link transaction discards any older VIP observation for that Roblox account; a fresh server ownership check must arrive before VIP is granted.

## Verification and release

- `npm run check` and `npm test` verify JavaScript code.
- Confirm in Discord that `/link` shows **no username option** and `/verify` is removed; that old command is updated/deleted only when it matches the bot's known previous command definitions.
- Test wrong, expired, repeated and stolen codes, mismatched Universe IDs, already-linked accounts, `/unlink` and server-confirmed VIP removal.
- Test the top-right profile on both desktop and mobile in a **published** game server; confirm that a private chat command does not display the code to bystanders.
- Test the optional "Discord Linked" role only if the existing role ID is configured.

This source branch is for review. **No Roblox place publish, GitHub merge or Railway deployment should happen without an explicit request.**
