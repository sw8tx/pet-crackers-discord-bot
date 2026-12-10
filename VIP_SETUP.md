# Pet Crackers Roblox VIP ↔ Discord

This feature is integrated into the existing bot client. It creates no second bot and uses the existing persistent data directory. The bot assigns the existing VIP role only after the player proves Roblox account ownership and a Roblox game server confirms permanent game-pass ownership.

## Discord setup

1. Use the existing VIP role and its uploaded crown icon. Set its ID as `VIP_ROLE_ID`; the bot does not create or rename roles.
2. The existing bot needs **Manage Roles**, and its highest role must sit above the VIP role. Keep the VIP role free of Administrator, Manage Roles, Manage Server, Manage Channels, Ban Members, and Kick Members permissions; the bot refuses to grant a role with those dangerous permissions.
3. **Server Members Intent is optional for initial linking, purchases and role changes.** If you want immediate role restoration when a member rejoins, first enable **Server Members Intent** in the Discord Developer Portal, *then* set `PET_CRACKERS_VIP_MEMBERS_INTENT=enabled` in Railway. Do not set it first: Discord disconnects bots requesting an unapproved privileged intent (4014). Without it, linked users regain VIP when their next confirmed Roblox event arrives.
4. Configure the existing bot's variables. Keep the current bot token in the existing credential store; never put it in this repository or the Roblox place.

## Environment variables

| Variable | Purpose |
| --- | --- |
| `DISCORD_BOT_TOKEN` | Existing bot token, supplied by the existing runtime. |
| `DISCORD_GUILD_ID` | One Discord server where the existing VIP role and link commands are used. If unset, `/link`, `/verify` and `/unlink` use only the bot's *validated saved* `server-layout.json` guild binding; explicit invalid IDs fail closed. Set this ID explicitly for reliable configuration. |
| `VIP_ROLE_ID` | ID of the existing crown VIP role; grants/removals remain disabled until set. |
| `VIP_GAMEPASS_ID` | Actual Roblox VIP game-pass ID, not a developer-product ID. |
| `ROBLOX_UNIVERSE_ID` | Roblox experience universe ID. |
| `ROBLOX_SYNC_SECRET` | Random secret of at least 32 characters, shared with the Roblox Experience Secret. |
| `ROBLOX_OPEN_CLOUD_API_KEY` | Roblox Open Cloud API key used only to read a user's visible profile bio during `/verify`. Store it in the runtime secret manager; never commit it. Grant the key the minimum read permission required for `GET /cloud/v2/users/{user_id}`. Until this key exists, `/link` privately reports that setup is pending and never issues an unusable code. |
| `PET_CRACKERS_VIP_MEMBERS_INTENT` | Optional: set exactly `enabled` **only after** enabling Server Members Intent for this bot in the Discord Developer Portal; otherwise leave unset for safe gateway login. |
| `VIP_SYNC_PUBLIC_URL` | Public HTTPS endpoint, exactly `https://<Railway-domain>/roblox/vip-sync`. |
| `PORT` | Existing Railway service port for the bot's HTTP bridge. Railway terminates public TLS; the endpoint accepts only HTTPS-forwarded requests for the configured host. |
| `PET_CRACKERS_DATA_DIR` | Existing persistent directory; on Railway mount the volume at `/data` and set this to `/data`. SQLite uses `roblox-vip.sqlite` there. |

The code can be published with missing VIP configuration without granting roles or exposing an HTTP bridge. However, the commands cannot verify accounts until the Open Cloud key is set, and no role is assigned without `VIP_ROLE_ID` plus a confirmed Roblox server observation. Review the bot role position and public HTTPS domain before enabling the live bridge.

## Roblox Studio setup

Replace the existing `ServerScriptService.VIPPlayers` script with the supplied `VIPPlayers.server.lua` reference (do not run two VIP scripts). Set:

- `VIP_GAMEPASS_ID` to the pass ID.
- `DISCORD_SYNC_URL` to the configured endpoint URL.
- Create the Roblox Experience Secret `VIP_DISCORD_BRIDGE_KEY` with the exact same value as `ROBLOX_SYNC_SECRET`.
- Enable HTTP Requests for the experience and allowlist only the bot's Railway host.

The server checks `MarketplaceService:GetPassOwnershipAsync(player, passId).Owned`, so an active free trial is not treated as a paid VIP purchase. It sends `source`, `gamepassId`, `universeId`, an increasing observation timestamp and a unique event ID. It preserves the three allowlisted IDs already present in the saved Studio script: `7383597684`, `2004690946`, and `5806237807`. Until the pass, URL and secret are configured, network sync stays disabled and existing game behavior remains available.

## Player flow

1. Run `/link username` in the configured Discord server.
2. Add the private one-time code to the Roblox profile bio.
3. Run `/verify code` within 15 minutes. The bot resolves the exact Roblox username, then uses the authenticated Roblox Open Cloud `GET /cloud/v2/users/{user_id}` endpoint to check the visible `about` bio before it consumes the code and stores the unique account pair. Configure `ROBLOX_OPEN_CLOUD_API_KEY` before enabling `/verify`.
4. Roblox profile visibility settings can hide the bio from this API. If `about` is absent or does not contain the code, verification fails safely: no account link is created and the one-time code remains available until it expires. The bot does not fall back to an unauthenticated legacy endpoint or bypass Roblox privacy settings. Make the bio visible and retry, or use another official ownership proof flow.
5. Remove the code from the profile bio after verification.
6. `/unlink` removes the link and queues removal of the VIP role. If Discord is temporarily unavailable, the persistent role outbox retries; the unlinked Roblox account cannot re-grant the role.

The Roblox endpoint requires HTTPS at the Railway edge, exact configured host, JSON with a strict schema, matching `x-api-key`, bounded request size, rate limits and recent monotonically increasing observations. Duplicate event IDs are idempotent. Stale or out-of-order status messages cannot revert newer VIP state. It records link verification, VIP observations, event receipts and pending role reconciliation in SQLite transactions with unique constraints.

## Verification

Run the bot source checks and repository tests from the repository root:

```powershell
npm run check
npm test
```

The tests use temporary databases and fake Discord/Roblox clients. They do not connect to a real Discord server, change a real role, or deploy the Railway service. A live test still needs the actual pass ID, server/role IDs, HTTP host and matching secrets.

