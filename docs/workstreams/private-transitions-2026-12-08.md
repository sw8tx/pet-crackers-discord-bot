# Private transition safety — 2026-12-08

## Scope and status

Implemented and frozen for independent review. No publication or live Discord
verification was performed by this workstream.

Owned files: `bot/applications.cjs`, `bot/bug-reports.cjs`, their two test files,
and this note. Existing application forms, report schemas, stored IDs,
attachments, decisions, launcher and credentials are preserved.

## Application decline commit

Reproduced an old decline committing after its form expired or a newer form
replaced it during the administrator lookup. Also reproduced a decline saving
an intent without its active reservation, then becoming stuck in recovery.

The decline now checks its type and application binding before remote work.
After the current administrator and original private surface checks, one short
local state lock reloads the record and revalidates the form nonce, actor,
source, expiry, application type, exact active slot and latest pointer before
saving the decision. Remote calls remain outside that state lock, so a newer
native modal can open while a previous submission awaits Discord.

The decision is durable before form consumption. A failed consumption write
preserves that one decision and its active reservation; normal recovery
archives it without creating a second decision or granting a role.

## Bug Report record and transition budgets

Reproduced a previously accepted 4,194,224-byte record with retained additive
metadata becoming a 4,194,469-byte closed record. The 4,194,304-byte reader could
no longer read it after the active slot was released.

Every report write now checks the same serialized byte format and 4 MiB limit
as the reader. Summary rendering checks the prospective saved render metadata
before editing Discord.

Close and reopen project the complete intermediate rendered record on a copy,
including their history event, UI revision, actor and interaction metadata.
They retain 1 KiB of byte headroom. Reopen also projects a subsequent close
with a distinct event and maximum-length actor/interaction IDs, avoiding an
archive that can reopen but cannot later close.

Independent review also reproduced a new 1,000-character note consuming the
remaining close reserve of an otherwise closable large record. New questions,
details, claims and releases now project that eventual close before saving the
update. Rejection leaves the original record and any note form unchanged, and
the existing report can still close. Already durable notes and assignments are
not retroactively rejected by this new acceptance check.

New close actions check before recording intent. New reopen actions check
before reserving the active slot and intent. Recovery checks before updating
an index-only intent's record and again before permission writes. Capacity
failure preserves the saved record, the original pending intent and active
reservation; it does not remove extra fields, truncate history, clear an
action or change channel permissions.

The bounded `REPORT_RECORD_CAPACITY` code and private English response explain
that stored data needs administrator attention. Ordinary maximum-size history
remains supported, including accepted legacy UTF-16 text whose JSON escaping
uses six bytes per code unit.

## Verification

`node --test tests/applications.test.cjs tests/bug-reports.test.cjs tests/bug-report-export.test.cjs tests/admin-authority.test.cjs`

- 103 tests passed; no failures, skips or TODOs.
- Syntax checks passed for both changed runtime modules.
- Scoped `git diff --check` passed.
- Test log: `/workspace/scratch/private-transition-tests.log`.

Focused regressions cover late expiry, form replacement while authority waits,
changed form kind/application/source, active/latest binding loss, failed form
consumption, fresh and recovered near-limit transitions, index-only reopen
intent, oversized follow-up writes, preservation of files and additive
metadata, and maximum existing UTF-16 history with its final close event.
Additional regressions cover the new-note close reserve, claim/release byte
boundaries, successful close after a refused update, and recovery of an already
accepted note whose form had not yet been consumed.

## Remaining separate work

Structured application questions, applicant updates and private activity
history remain a proposed later feature batch. This safety change adds no
notifications, game rewards, new role grants or automatic channel recovery.
