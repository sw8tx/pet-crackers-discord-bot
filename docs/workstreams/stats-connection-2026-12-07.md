# Roblox connection transaction and request budget

## Scope and findings

This work extends the existing game-statistics module. The real Pet Crackers game
still has no published link or Place ID. No runtime game binding has been created;
the unconfigured public panel remains Coming Soon.

The previous connection flow consumed its form before the Roblox lookup and
checked only the configuration revision after the lookup. Administrator access,
public source availability, form replacement and expiry could change while the
lookup was pending. Fresh connection forms also avoided the ordinary statistics
polling cooldown, allowing repeated resolver/game requests.

## Changes

- Confirm the initial private ACK before any protected work.
- Verify current administrator authority and the actual saved public channel and
  bot-owned panel before sending a Roblox request. Repeat those scoped authority
  and source checks after Roblox returns, then revalidate the form actor, source,
  nonce, expiry and configuration revision under a short local queue.
- Keep all Discord/Roblox network work outside the per-user modal queue. A newer
  same-user form can open while the previous submission is waiting and invalidates
  that earlier submission before its next durable boundary.
- Persist the verified configuration/revision before consuming the form. A failed
  secondary form write cannot turn a successful durable connection into an error;
  its older revision already prevents replay. A failed configuration write leaves
  the preceding game and snapshot unchanged.
- Add validated, bounded `requestBudget` metadata to `game-stats.json`. Older
  states without this additive field remain readable; malformed present metadata
  fails closed and is never silently replaced.
- Reserve one connection validation per server per 120 seconds before its first
  request. All actors and new forms share the saved reservation, including after a
  restart. Failed network or Roblox validation attempts spend that reservation.
  Invalid local input and rejected permission/source/form preflight send no
  request and do not spend an external attempt.
- Keep automatic and manual statistics polling on their existing shared
  120-second lane. The separate bounded connection lane avoids normal background
  polling starving an administrator's legitimate connection. Both lanes use the
  existing global refresh/configuration queue. At most one one-GET statistics
  poll and one two-GET connection validation can start in their respective
  120-second windows.
- A real Roblox HTTP 429 in either lane saves a shared exponential backoff from
  two minutes to fifteen minutes. Neither a new form nor a different actor can
  bypass it. Successful verified data clears that shared error streak. A backward
  clock correction rebases the gates once while retaining a bounded delay.
- About Stats and private errors explain both cooldowns and retention of the
  existing game/last known values. No raw URLs, exception text, credentials or
  proposed-but-uncommitted game configuration enters the budget metadata.

## Verification

`node --test tests/game-stats.test.cjs tests/admin-authority.test.cjs` passes
**41 tests** (36 statistics tests plus five current-authority tests), with no skips
or TODOs. New cases cover:

- Revoked/departed/inaccessible administrator, private/deleted source and no
  external requests after failed preflight.
- Revocation, failed authority reads, private/deleted/edited source, expired or
  replaced forms and changed configuration revision during Roblox resolution.
- Source changes during the final authority lookup.
- Same-actor native modal opening during a blocked authority request.
- Concurrent actors/new forms, retained server-wide cooldown and a fresh client.
- Failed network/game validation, independent bounded poll/connect lanes, shared
  cross-lane 429 backoff, exponential cap and clock correction.
- Corrupt budget preservation, reservation-write failure before any request,
  failed configuration commit and failed form-consumption write after commit.

The earlier real-SDK V2/modal, initial-ACK ambiguity, no-secret/allowlisted network,
bounded timeout/response, stale values, exact game-binding, manual panel deletion
and public edit recovery tests remain passing. Scoped `git diff --check` passes.

## Integration boundary

Owned files: `bot/game-stats.cjs`, `bot/game-stats-content.cjs`,
`tests/game-stats.test.cjs`, and this note. The batch is ready for independent
review and a root-managed full release gate. No commit or publication was made
by this workstream. No live Discord/Roblox account or game was accessed.
