# Roblox statistics reliability — 8 December 2026

## Scope and baseline

- Runtime owns `bot/game-stats.cjs`, `bot/game-stats-content.cjs` and their tests for this pass. Root coordinates review and publication.
- Read the existing statistics/connection workstreams and current project contract before editing. The original **36 statistics tests passed**.
- Pet Crackers still has no real Roblox game URL or Place ID. This work creates no runtime game configuration and preserves the public Coming Soon panel, the exact future Visit Game placeholder and separate future gameplay integration.

## Reproduced and corrected

1. Connect Game checked channel privacy before its exact bot-panel fetch, leaving that final network wait unchecked. Four new regressions first failed: when the channel became private or disappeared during the preflight message fetch, both Roblox requests still started; when it changed during the final fetch, a new configuration and snapshot were committed. The source helper now refreshes and verifies the same public guild/channel/bot binding after the message fetch, before the attempt reservation or configuration commit. Failed preflight leaves the request budget untouched; a failed final check retains the already spent attempt and all preceding configuration/snapshot/form data.
2. After a successful durable connection, loss of the success reply's HTTP response propagated into the generic failure path. The regression observed a second PATCH replacing the accepted success with a false connection-failure notice. The final success reply now contains its transport failure after the durable commit, without reporting the connection itself failed. The saved revision/used form prevents replay, the public panel has already rendered or retains its normal recovery path, and no new Roblox requests are made for the repeated old form.

## Verification

Syntax and **47 statistics/current-authority tests passed** (including four source-change subtests). Existing shared manual/automatic polling, persisted connection reservation, independent connect lane, cross-lane exponential 429 backoff, restart/clock correction, stale snapshots, failed state writes, acknowledgement ambiguity, form replacement/expiry and exact current-authority tests remain green.

Only the two reproduced defects were changed. No request-limit schema, API origins, credential handling, game configuration or public artwork changed. This batch is frozen for independent Root review; no live game, Discord server or user device was accessed.
