# Statistics and private server health workstream

## Scope and baseline

Work began on 7 December 2026 against release `2026.12.07.13`. Pet Crackers has no public Roblox page or Place ID yet. Its public game panel stays **Coming Soon**; no sample game is connected and no player, visit, hatch or currency counts are fabricated.

This workstream owns the game statistics and private administrator health modules. It does not change the Windows launcher, stored token, gateway intents, hosting, or publication process.

## Batch 1: interaction and clock recovery

- An uncertain initial modal or deferred response no longer triggers another initial Discord acknowledgement. A failed defer does not consume the connection form or begin Roblox requests.
- A backward system-clock correction rebases the shared statistics polling deadline once. Preserved snapshots do not bypass failure backoff repeatedly.
- A saved snapshot dated ahead of the current clock is shown as **Last known values**, without a misleading future successful-check timestamp. Real saved metrics remain visible.
- Interaction IDs now receive the same snowflake validation as the existing actor and source identifiers.

Validation: the three new regression cases failed against the baseline. After the fixes, all **23 game statistics tests** pass, including the native Discord SDK components, exact game binding, connection authorization, network bounds, cache sharing and panel recovery cases. These are isolated tests; they do not prove installation on a remote Windows computer or a live server mutation.

## Research sources

Official documentation was retrieved through Firecrawl on 7 December 2026:

- [Discord permissions](https://docs.discord.com/developers/topics/permissions): guild permissions, channel overwrites and role hierarchy must be evaluated separately. An administrator bypasses channel overwrites; diagnostics should report required capabilities instead of recommending unrestricted Administrator access.
- [Roblox games API reference](https://create.roblox.com/docs/cloud/reference/domains/games): public games metadata remains separate from custom in-game telemetry. The existing connection uses only allowlisted public API requests and no Roblox authentication material.

## Batch 2: private permission diagnostics

The existing `/server-status` overview now opens a **Permission Checks** page in the same private message. The overview keeps its fast, local-only status projection. Permission reads happen only after an administrator deliberately opens the second page and only for features reporting known permission failures.

- Refresh and Back controls retain the actor, guild, channel, message, nonce and 15-minute view binding. Old refresh-only views remain usable during their existing lifetime.
- A check fetches current role definitions and the bot's own member, then only the relevant saved public panel channels. Shared Support targets are deduplicated. There is no member-list fetch, private ticket/category scan, or permission mutation.
- A shared 30-second cache and six-second response deadline bound repeated checks. Late responses cannot start later stages after the deadline. The maximum all-features diagnostic is ten read requests: roles, bot member and eight distinct public sources.
- Output contains only fixed feature/scope labels and capability names. Unavailable, private, mismatched or failed sources say **Unable to verify** instead of claiming particular rights are missing. No credentials, actor IDs, role/channel names, raw records or arbitrary error strings enter the projection.
- Guard status can identify setup or moderation permission failures through its safe `permissionScope` enum. A moderation failure checks only Moderate Members; older reports without a proven scope explicitly show a partial setup check.
- Private health replies use the core private-interaction ownership validator. Actual Discord application-webhook replies remain refreshable; foreign application/webhook identities are rejected. Public message ownership rules are unchanged.
- Uncertain initial health acknowledgements no longer cause a second reply or change saved view state.

Validation: **26 health tests** pass, including native Discord `Message` objects with application/webhook IDs, old-view compatibility, authorization before reads, cache/deduplication, bounded deadlines, unknown/private-source handling, guard scope and worst-case Components V2 size. The acknowledgement and own-application-webhook regressions both failed before their fixes.

These are source and isolated-runtime checks. They do not establish that a remote installation has received the release or that a live server has applied a change.
