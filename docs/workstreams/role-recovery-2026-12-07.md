# Level-role recovery audit and corrections

## Scope

This batch follows the isolated `.17` release snapshot. It changes only
`bot/leveling.cjs`, `bot/level-roles.cjs`, their two focused test suites and this
note. Member Hub, shared role-permission checks, profile presentation, launcher
and credentials are outside this implementation ownership.

## Reproduced defects

Read-only reproductions used the existing fake Discord environments before
implementation:

1. A saved pending removal referencing a manually held Level 1 role, absent from
   `ownedRoleIds`, deleted that role during recovery and reported completion.
2. A saved pending add for Level 100 at only 100 XP granted the unearned role,
   then Level 1, and reported completion.
3. A missing `leveling.json` with the existing owned rank/leaderboard commands
   still present initialized an empty XP index and reported completion.
4. A role-create connection failure with no role yet visible was followed by a
   second POST for the same Level 100 name on the next provision attempt.

The first three regression groups failed before their corrections. A valid
older interrupted milestone add was retained as a positive compatibility case.
The role-create regression also failed before its new durable marker existed.

## Implemented behavior

### Saved XP-role intents

Pending removals must refer to a role explicitly owned by this XP module.
Pending adds cannot already claim that role as owned. Neither kind can target
the guild's default role. Both retain the existing requirement for saved role
work and a valid timestamp.

Before XP writes or command reconciliation, pending intents are checked against
the exact stored level-role bindings. A pending add may reference an older
earned milestone because XP can advance during recovery; it cannot reference a
future reward. A pending removal must be strictly below the current earned
milestone. Invalid intents stop the operation with `STATE_INVALID`, without
changing XP/state bytes, commands or membership. The same check is repeated at
the mutation boundary against the role bindings actually used for that attempt.

The existing current-role, hierarchy and full non-thread channel-overwrite
checks remain in place for each singular PUT/DELETE. Manual roles are not
adopted or removed. Definitively rejected PUTs, including HTTP 422/429, discard
their unfulfilled ownership intent; a later manual grant therefore remains
manual through subsequent promotion. Lost successful responses still reconcile
from fresh membership and preserve valid ownership.

### Missing XP index

First-install initialization now obtains a fresh command list before writing an
empty index. Either surviving owned expected command proves that an earlier
feature installation existed; missing XP remains an error instead of becoming
invented zero. Conflicting reserved commands retain their conflict error.
Unavailable or malformed command lists cannot authorize initialization. A real
fresh install with no reserved commands still registers exactly the two existing
commands. Read-only profile projections never initialize data.

### Unknown role creation

Level-role setup saves the exact next milestone in an additive `pendingCreate`
field before its POST. On recovery, a unique exact safe role in the authoritative
role list resolves that intent. If it is not yet visible, setup reports
`ROLE_CREATE_UNCERTAIN` and sends no second POST or a different role creation.
A later authoritative appearance resumes the remaining setup normally.

A definitive client rejection clears the intent durably and allows a later
explicit retry by the normal provisioner. Network ambiguity, malformed success
and server-side HTTP 503 retain the marker. One old partial-setup test treated
503 as a definite rejection; its retry fixture now correctly uses 403, with a
separate 503 regression requiring no repeated POST.

Current bot membership permissions are refreshed before new creates. Existing
saved IDs, names and manual settings remain authoritative. Completed legacy
setup remains untouched; old partial state without the additive marker is still
accepted and preserves its IDs. The new marker cannot retroactively prove the
outcome of a request from an older version that never saved an intent.

## Verification

`node --test tests/leveling.test.cjs tests/level-roles.test.cjs`
passes **48/48** tests with no skipped cases. Both changed source modules pass
syntax checks and the owned diff passes whitespace validation.

The gate includes lost successful role PUT/DELETE and create responses,
manual-role preservation, current privilege/hierarchy/overwrite checks,
malformed state preservation, unknown/late role creation, definitive rejection,
legacy state compatibility, exact XP thresholds and read-only Member Profile
projections. No live role changes, deployment or installation were performed by
this workstream. Publication and independent review remain with the root agent.
