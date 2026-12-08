# Channel and emoji setup recovery — 2026-12-08

## Scope and state

Implementation is complete and frozen for independent review. Ownership is limited to `bot/server-layout.cjs`, `bot/emoji-import.cjs` and their focused tests. The shared public-panel privacy finding was handed to the parent agent for a separate change in `community-core.cjs`.

No Discord, Windows or Roblox live access was used. This work changes bot modules only; it does not change the launcher, saved token, artwork, manifest, channel plan or completed manual server choices. Publication is coordinated by the parent agent.

## Reproduced defects

1. An emoji POST with an unknown result and no visible object was repeated on the next pass: 26 attempted uploads for the 25-icon pack.
2. A foreign same-name emoji appearing during asset downloads was missed by the initial snapshot, allowing a duplicate upload.
3. Malformed emoji create responses could bind unrelated or repeated IDs and report completion before the next state read detected damage.
4. An absent channel/category after an unknown create result was blindly created again on the next pass.
5. A matching channel appearing during earlier category work was missed by the stale initial plan and duplicated.
6. A current completed-layout marker with empty ID maps was accepted as a complete setup.
7. Missing layout state with surviving feature binding could select a different sole visible guild and set up a new server.

## Implemented behavior

Both provisioners serialize starts per persistent data directory. Each non-idempotent create records one exact pending intent before the POST. Only a definitive rejected HTTP response clears that intent for retry. An unknown result, server error or malformed success retains it; absence on a later list is not proof that the POST failed. A later exact authoritative match recovers the same object and resumes remaining work. Existing valid records without the additive pending field remain compatible.

Channel setup validates known keys, unique IDs, the current version and full 4-category/12-channel coverage for completed maps. Pending create metadata must match the writer's exact category/channel key and saved parent. Fresh authoritative snapshots verify IDs, guild provenance, types, overwrite structure, public visibility and bot permissions before later operations. Found IDs are saved before edits or moves. Existing permission overwrites are preserved. Completed layouts are left alone, including later manual renames or removals.

Independent review found that the emoji reader initially omitted the layout's new pending-create invariants. That reader now applies the same kind/key/parent/unbound-target/completed-state checks before initializing emoji state or downloading assets. Valid interrupted layout intents and legacy absent fields remain compatible; malformed root layout state cannot authorize an icon import.

The reviewer also reproduced stale SDK role-cache permissions: forcing a member read refreshes membership IDs but not changed role definitions. Both setup paths now use one shared bounded role/member evidence helper before their preflights. It fetches current guild roles, then the bot member, validates `@everyone` and every declared bot role, and requires the SDK role cache used by channel/member permission getters to match those definitions. A real SDK regression revokes `@everyone` visibility while the gateway cache still grants it and confirms zero channel mutations. Another revokes Create Expressions during asset downloads and confirms zero emoji uploads after the fresh preflight.

A missing layout is a state error when known feature indexes, panel files or feature directories survive. This is an existence-only allowlist check: it does not read private payloads, list private records, infer a guild from their contents or regard ordinary status/runner/token files as completed binding evidence. Emoji import now waits for the layout's durable guild binding, so concurrent first-start work cannot create independent evidence before the layout initializes.

Emoji import rechecks current creator permissions, the full emoji list, name ownership and static capacity after asset downloads and before every upload. A newly occupied name is reused only when it is the exact eligible bot-owned emoji; foreign or ambiguous names stop the pass. Create responses require exact requested name, new valid ID, guild and bot author, and unrestricted static-emoji shape. Saved renamed icons retain their IDs; missing saved icons are not recreated. All 25 immutable assets still pass their byte-size, WebP and SHA-256 checks before the first upload, and downloads receive no Discord credential.

The pinned SDK maps omitted optional `managed`, `animated` and `available` values to `null`. The validator accepts the documented nullable boolean representation for the first two fields and still rejects malformed/provenance-free objects. A real `GuildEmoji` test covers this compatibility. Discord's primary emoji API documentation is at https://docs.discord.com/developers/resources/emoji .

## Diagnostics and operational limits

New bounded status codes are `CHANNEL_CREATE_UNCERTAIN`, `CHANNEL_STATE_UNCERTAIN`, `EMOJI_CREATE_UNCERTAIN` and `EMOJI_STATE_UNCERTAIN`. Incomplete authoritative role evidence uses the existing `ROLE_STATE_UNCERTAIN` code. The parent agent was notified so the diagnostic guidance can be updated separately. An unbound emoji import uses the existing `LAYOUT_PENDING` status.

An unknown create which never appears remains pending for operator investigation; it is deliberately not treated as a definite failure. Releases predating these intent markers cannot retroactively prove whether an old absent request was sent. Per-process queues complement the existing single running launcher instance; this does not add a distributed locking service. Fresh snapshots narrow concurrent manual-change races but do not claim Discord offers an atomic conditional channel-create API.

## Verification

`node --test tests/emoji-import.test.cjs tests/server-layout.test.cjs`: **44/44 passing** after the independent-review fixes. The focused cases cover original successful setup/reuse, saved IDs and manual edits, concurrent starts, malformed snapshots and create responses, unknown and late-appearing results, definitive rejection versus 503, fresh permission/privacy conflicts, interrupted legacy state, corrupt pending metadata, missing layout evidence, actual SDK emoji objects, cross-module pending-layout validation and actual SDK stale-role-cache regressions.

Syntax and whitespace checks are recorded with the final freeze report. The parent agent owns the integrated full-suite gate, independent review and publication verification. No live uptake is claimed.
