# Private ticket and application discovery

## Confirmed problems

Read-only fixture reproductions confirmed three user-facing gaps:

- My Ticket continued to show Waiting for team and a channel mention after the
  saved private support channel had been deleted.
- My Applications similarly showed Pending review and an unusable channel link.
- Closing a bug report removed its only My Report lookup, even though its
  archived channel, export and Reopen Report control remained available.

The underlying private mutation paths already preserved records and refused
unsafe channels. This batch gives the entry points equally careful verification
and clearer recovery information; it does not recreate deleted resources.

## Changes

### Exact private destinations

My Ticket, My Applications and My Report now load the caller's own saved record
under its existing workflow queue, fetch its exact saved category and channel,
validate the original private overwrites/parent/topic, and fetch its exact
bot-owned summary. A second channel read after the summary check detects changed
privacy or bindings before the destination is offered.

Read-only discovery requires View Channel and Read Message History, without
requiring unrelated role-management permissions. The strict existing checks for
ticket mutations remain unchanged. These views do not grant roles, edit channel
permissions, recreate messages, write records or release active reservations.

Missing channels/categories, missing summaries, changed privacy or ownership and
uncertain API responses each produce fixed English guidance without a stale
channel mention, private form contents or raw exceptions. A problem with one
application does not hide the caller's other verified application. Invalid or
dangling saved references direct the user to a server administrator, instead of
asking them to repeat the same failing shortcut indefinitely.

The already-active paths reached through a support-area selection, Apply button
or Report a Bug now confirm an early private defer before checking Discord. A new
native form still opens after only local bounded work. An uncertain initial
defer stops the lookup without a second initial response.

### Recent Bug Report return

The existing schema gains optional `latest` discovery metadata. Each user maps
to a validated `{nonce, order}` pair. My Report always prefers the active report,
then this recent-return pointer. Owner, guild and source bindings are checked
again before any private destination is shown.

Order is the later of the confirmed report channel snowflake and the report's
saved action watermark. This preserves the most recently reopened/closed report
even when its original channel is older, wall time is corrected, creation times
tie, or random record filenames are scanned in another order. No timestamp is
invented for legacy records.

The existing migration pass seeds older open/closed records while retaining its
100-record local scan and five-remote-migration limits. Only tiny discovery
projections are retained from that scan. No additional unbounded record scan was
introduced.

The index is bounded by 10,000 recent pointers and a one-MiB total serialized
index. Oldest optional pointers are evicted deterministically, prioritizing
inactive users. Active users remain reachable through the authoritative active
map even if their optional recent pointer ever needs removal. This evicts only
navigation metadata: original records, messages, files, channels, decisions and
active reservations remain intact. New reports are not blocked by the optional
discovery capacity. Older states without `latest` remain valid; a malformed
present map fails closed.

### Related saved-source checks

The central Bug Reports saved-message helper now requires the exact requested
message ID, treats a null response as uncertain, and recognizes Unknown Message
as definitive only with absent or HTTP 404 status. A contradictory transport
response cannot authorize editing another message or claim a definite deletion.

A missing Bug Reports index with retained report files now fails closed after a
bounded directory check. It cannot start a replacement setup or lose old active
ownership. Corrupt and missing state is preserved for administrator repair.

## Verification

`node --test tests/support-desk.test.cjs tests/applications.test.cjs tests/bug-reports.test.cjs tests/admin-authority.test.cjs`
passes **145 tests**: 140 feature tests plus five authority tests, no skips/TODOs.

New regressions cover exact IDs, deleted category/channel/summary, changed
privacy/topic/author, API uncertainty, post-summary privacy changes, read-only
views without Manage Roles, no state/message mutation during discovery, early and
uncertain existing-ticket ACKs, closed-report return after restart, active-first
selection, recent ordering/migration, byte/count capacity and preservation of
archives, foreign/dangling/corrupt pointers, missing-index refusal and the shared
saved-message helper's null/wrong-ID/contradictory-error paths. Scoped
`git diff --check` passes.

## Integration boundary

Owned source files are `bot/support-desk.cjs`, `bot/applications.cjs` and
`bot/bug-reports.cjs`, with their three existing test files and this note. Existing
content builders, artwork and public control IDs were not changed. No external
Discord or Windows instance was accessed. This batch awaits independent review
and the root-managed release gate; this workstream made no commit or publication.
