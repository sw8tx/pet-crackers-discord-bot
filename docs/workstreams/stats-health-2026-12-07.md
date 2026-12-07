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

## Next batch

Review private health status clarity, optional AutoMod states and narrowly scoped read-only permission diagnostics. Do not copy raw private records, identifiers, credentials or arbitrary API error text into health output or this document.
