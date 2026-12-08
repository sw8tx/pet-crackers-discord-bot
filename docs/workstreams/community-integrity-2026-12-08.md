# Giveaway and Game Code queue integrity

## Reproduced failure

Both systems trusted the `active` map without comparing it with their retained
records. Removing only an existing nonce from that map left a published giveaway
open or a code listed indefinitely, even after its deadline. Periodic provision
reported complete and capacity appeared free. The giveaway also continued to
accept entries through its existing card. Two targeted regressions failed before
the implementation and now pass.

## Durable queue evidence

Each newly indexed record now has an additive `queued` boolean. It describes the
processing reservation, not whether the public result is terminal. It must agree
exactly with membership in `active` whenever present. New record acceptance saves
`queued: true` with its reservation; release saves `queued: false` and removes the
reservation in the same atomic index update.

Legacy records without this field remain readable. Any direct read of an
existing indexed, available open giveaway or listed code requires its active
reservation. A contradictory index is an error; it is never repaired by inventing
an active entry. Unavailable records and already durable terminal results remain
valid, including terminal results still waiting for their public card edit and
terminal records that expired before publication.

## Bounded recovery and audit

Each provision pass checks at most 25 record bodies and four MiB in total for
orphan recovery and index validation together. One file handle provides both size
and contents, retaining a coherent version if a normal writer atomically replaces
the pathname. Orphans and unchecked legacy records take priority. A persisted
`integrityAfter` cursor continues periodic inspection of already checked archives,
so later missing or corrupt files do not remain permanently invisible.

The local pass holds the feature's state queue. It never acquires a record queue
and never calls Discord. Concurrent record-first terminal writes can therefore
finish before their reservation is released without creating a lock cycle or a
false corruption finding. The entire selected batch must pass before its index
changes are saved. Invalid metadata, corrupt/missing bodies, mismatching code
keys and inconsistent queue membership preserve the original index and records.

Directory enumeration stops after 2,000 entries, with a retained-record maximum
of 1,000. Only canonical record files and the existing atomic writer's exact
temporary filename pattern are accepted; unexpected entries fail closed. Known
temporary files count against the enumeration bound but do not become accepted
records. A missing main index cannot initialize over retained records or a saved
public panel, including a panel with no remaining record files.

Ordinary interactions do not scan all archived bodies. A new submission checks
the lightweight index and bounded filenames, and waits while older evidence is
unchecked. An already accepted record whose index write failed can still resume
from its exact existing form record while unrelated legacy work remains. Only
that own record is reconciled during the submission. Existing active work keeps
its normal bounded expiry, draw and publishing recovery while migration proceeds.

## Status and compatibility

Incomplete checking returns and saves:

- `status: pending`
- `code: INTEGRITY_CHECK_PENDING` unless a more specific operational error exists
- `integrityRemaining`, the count of not-yet-indexed and unchecked legacy records

The status cannot claim complete while this initial evidence remains incomplete.
The root-owned Server Health batch maps the safe fixed code and numeric remaining
count to administrator guidance. Public content is unchanged except for a private,
fixed English explanation when a new submission must wait. No source text,
private payload or exception is copied into status.

State schema/version, record schema, exact code capitalization, stored giveaway
winners, prior host decisions, public message IDs and control IDs are preserved.
The migration adds only index evidence/cursor metadata; it does not rewrite the
retained records. No launcher, token, live Roblox data or auto-update protocol was
changed by this workstream.

## Verification

Targeted suites: `tests/giveaways.test.cjs` and `tests/game-codes.test.cjs`.
The combined run passes **88/88 tests**, with no skips or TODOs. Both changed
source files pass `node --check`, and the scoped `git diff --check` is clean.

New coverage includes the original two inactive-record failures, invalid queued
metadata, bounded count/byte batches, joint orphan and legacy progress, restart,
new-creation gating, existing deadline recovery during migration, accepted
record-first/index-second recovery, missing/corrupt archives, code-key
contradictions, malformed directory entries, missing-index panel evidence, whole
batch failure without partial index rewrite, and a concurrent terminal write
while the audit reads the previous file version. Existing tests continue to
cover lost POST/PATCH responses, finalized results, cancellation, unavailable
messages, deadline recovery and real Discord component construction.

This batch is limited to `bot/giveaways.cjs`, `bot/game-codes.cjs`, their two test
files and this note. It requires independent review and root-managed release
validation. No live Discord instance was accessed; no commit or publication was
made by this workstream.
