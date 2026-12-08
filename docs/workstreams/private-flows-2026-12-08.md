# Private workflows — 8 December 2026

## Scope and baseline

- Original parent session target: 2026-12-08 05:57:56–12:57:56 UTC. The user
  subsequently shortened the deadline to **07:20 UTC / 08:20 CET** on the same
  day; root owns the final actual start/end and duration report.
- Baseline: release `2026.12.08.3`, commit `a22c440` (test-only correction after the release commit).
- Owned modules: Applications, Bug Reports and Support Desk, their content/export/workflow helpers and focused tests.
- Root owns integration, project-wide instructions, publication and live-access verification.
- Preserve existing private records, decisions, saved IDs, attachments, active reservations, English V2 controls, launcher and token state.

## Priorities

1. Reproduce private-surface changes during the final summary read, then close any demonstrated privacy gap before new decisions, content release or rendering.
2. Audit concurrent acceptance, recovery and private lifecycle boundaries against the current implementation.
3. Add structured application questions and applicant updates, with bounded recorded history, only after the safety batch is independently reviewed.

## Batch A — final private-surface checks

Implemented and independently reviewed by the Roles workstream. The three
runtime modules and their existing test files are this batch's only code changes.

Six regressions first failed against the baseline. A channel permission change
during the final summary/history read could allow a new application form or a
saved Support/Bug note to be posted into the now-exposed destination. The same
gap allowed an application decision to commit, a Bug export to be released, or
a Support history view to be saved after that final read.

- Every new private action now checks its exact destination after the last
  message read, including the read following a staff-authority refresh.
- Initial summary POSTs check privacy again after their durable send marker.
  A definitely unsent failed preflight retires only that marker; a failed
  retirement leaves the saved uncertain state intact.
- Existing private summary edits check the current category, exact channel ID,
  parent/topic and complete permission overwrites after reading the message.
- Application approval recovery and Support close/reopen recovery recheck the
  surface after their summary reads before role/permission changes.
- Accepted notes, original form fields, attachments, decisions and active
  reservations remain saved. Once staff repair privacy, normal bounded recovery
  renders the accepted content once without new channels, lost files or duplicate
  history.

No check claims atomic protection against a remote change after the final read.
The bot does not repair or overwrite the manual permission change itself.

## Validation and release

- Baseline: 152/152 private runtime tests passed.
- Reproduction: six targeted privacy tests failed before the fix and passed
  afterwards.
- Final focused gate: **185/185** runtime, real-SDK content, workflow/export and
  shared-authority tests passed, with no skips or TODOs. Includes three additional
  first-send/recovery tests for durable markers, preserved staged files and an
  already accepted approval.
- Syntax checks and scoped `git diff --check` passed.
- Root owns independent review and publication. No live Discord mutation or
  installed-Windows adoption is claimed by this workstream.

## Batch B — shared root binding and final application role source

- Bug Reports now uses Root's pure shared layout-state validator before reading
  its own saved bug-reports key. Valid partial layouts remain supported; duplicate
  channel/category IDs, unknown keys/versions, incomplete completed layouts and
  malformed pending-create data fail closed without resetting private reports.
  The Bug Reports runtime gate passes **63/63** tests.
- Independent Batch-A review identified a later application-role gap after the
  private-summary check: a target-member or final role-guard channel lookup could
  outlive a permission change. The new race regression failed first, showing a
  role PUT despite the exposed source.
- The shared role guard now returns its already validated channel snapshot
  (owned by the Roles workstream). Applications checks the exact private
  category/channel/topic/overwrites synchronously from that snapshot immediately
  before the singular role PUT. No new awaited read separates the final role
  checks from the private-source check. Existing durable approval decisions and
  active reservations remain queued until the source is repaired.
- Combined Applications/shared Role Safety gate: **48/48** tests passed.
- Batch B requires the shared layout-state module and role-guard return value in
  the same release. It is separate from the isolated Batch-A snapshot.

## Batch C — complete application follow-up workflow

Implemented and frozen for independent review. Root copied Batches A/B into its
separate release candidate before this batch began. Batch C consists only of
`applications.cjs`, `application-content.cjs`, the new pure
`application-workflow.cjs`, and their three corresponding test files.

### Member and team behavior

- Native **Request Info** and **Add Details** forms record private questions and
  applicant replies. The applicant's own reply changes the waiting state back
  to the team; another administrator's note cannot pretend that the applicant
  answered. Original form fields remain unchanged.
- **Claim** and **Release** show the current reviewer. Only the assigned current
  administrator may release a claim. A competing claim, revoked authority or
  replayed older action cannot take over an assignment.
- Existing summaries gain concise form/note previews and a private
  **Application History** view. The complete original form, every recorded note,
  assignment and actual final decision remain available through in-place
  pagination. Ordinary channel chat and files are explicitly outside this
  recorded history and stay in the same private channel.
- A history view is an actor-bound, 15-minute stable snapshot. Only its bounded
  navigation metadata is stored in the index; private record text is not copied
  there. Applicants can read their own history with only the bot's read
  permissions. Every non-applicant page needs current administrator authority
  and every page rechecks the exact original private source and summary.

### Persistence, safety and compatibility

- Existing storage version and exact legacy two-button summaries remain valid.
  Both old and new exact control sets participate in one bounded authoritative
  reconciliation scan, so an old successful POST with a lost response cannot
  create a new summary. Ambiguous copies fail closed.
- Activity is additive, validated and bounded at 100 immutable events of at
  most 1,000 characters per note. The stage and assignee are derived from that
  entire retained history, with exact consumed-form deduplication. No historical
  action or assignment is invented for older records.
- Accepted activity is durable before modal consumption or rendering. A failed
  index write, lost edit response, privacy change or restart retains the exact
  event and attachments, then renders it after the condition is resolved.
- Modal receipts bind actor, action, application, source message/channel/guild
  and expiry. Modal opening performs local work only. Final short local state
  checks follow the remote authority/source reads. Per-application ordering is
  reserved before independent assignment ACKs can overtake one another.
- History navigation saves its target page before editing. A lost edit response
  leaves that page awaiting confirmation; the next click repairs it in place
  instead of skipping another page. An unknown first-reply identity requires a
  fresh view and never causes a second blind response.
- Older open and closed summaries migrate in place. Closed migration reads at
  most 30 record bodies and attempts at most three remote migrations per pass.
  Removed channels/messages stay removed; saved decisions and files are kept.
- Every event preflights the full UTF-8 record budget with space reserved for a
  worst-case final decision. Even at 100 saved events, administrators can still
  approve or decline without dropping content. Contradictory pending/decision
  or declined/role-granted state is rejected without reset.
- This batch changes no launcher, credentials, intents, public channels or role
  delivery policy. It relies on Batch B's shared final role-source check.

### Verification checkpoint

- The final focused integration gate passed **99/99** tests (Applications,
  native content, pure workflow, shared administrator authority and role safety),
  with no skips or TODOs. Source syntax and scoped diff whitespace checks passed.
- Independent review reproduced an administrator revocation during a later
  source read. The correction retains the new shared authority guard and a
  private-source guard through the last local reads and view writes, then checks
  both synchronously before a new accepted action or private output. Known SDK
  member/role/owner changes and private channel/category removals, replacements
  or privacy changes invalidate the earlier REST evidence. Cache data never
  establishes missing authority. The additional adversarial regressions pass.
- Batch C now requires the additive `admin-authority.cjs` guard from the Roles
  workstream in the same release; existing authority projections are unchanged.
- Critical cases include full original-form/note serialization with the real
  pinned Discord SDK, concurrent claims, slow/unconfirmed ACKs, lost responses,
  failed local writes, fresh authority, changed privacy/source bindings,
  snapshot identity, restart recovery, old-summary migration and full capacity.
- Root owns independent review and publication. No live Discord adoption is
  claimed here.

## Batch D — Support history and shared private authority

- Reproduced three Support History failures: a lost successful edit triggered
  another blind error edit; a next click could skip the unconfirmed page; a
  legacy view had no confirmation marker. All three are fixed with an optional
  additive `renderedPage` marker and no blind retry. Old views repair their
  current page once, in place, before normal navigation resumes.
- The focused Support runtime/content/workflow gate passed **73/73** after that
  correction. It is separate from the six frozen Application files.
- A further adversarial Support test reproduced known administrator revocation
  during the final private summary read. Claim, close/reopen, notes and history
  now retain the shared authority guard through acceptance and output. A local
  private-source guard also invalidates known channel/category changes during
  the later metadata writes, before any private content is released.
- Own Ticket History now needs only the bot's read access, preserving access
  during unavailable administrator-role services without enabling mutations.
- Final Support runtime/content/workflow gate: **76/76**; syntax and scoped diff
  checks passed. The two files `support-desk.cjs` and its runtime test are frozen
  for independent review and root snapshot. No other Support source changed.

## Batch E — Bug Report shared-authority consumer

- The corresponding Bug Report final-summary-read revocation regression failed
  before the correction. Claim/release, close/reopen, questions, details and
  private exports now retain the shared authority evidence through the final
  private read and any local acceptance writes.
- A local guard revalidates the captured category after the final channel read
  and invalidates known later channel/category cache removal, replacement or
  privacy changes. The accepted-note recovery path continues an already saved
  note without requiring a new review decision; a new note requires fresh
  authority and source evidence after its final saved-form read.
- Combined Bug/Support runtime, native content, exports/workflow and shared
  authority gate: **164/164**, no skips or TODOs. Bug source syntax and scoped
  whitespace checks pass. Adversarial coverage includes final-summary privilege
  revocation, late saved-form authority/privacy changes, and changed category or
  replaced channel snapshots before a private export.
- Separate from frozen Application C and Support D. `bug-reports.cjs` and its
  runtime test are frozen for independent review and root snapshot.

## C/D/E source-cache review correction

Independent E review found a missing invalidation boundary shared by all three
private source guards: a `ChannelDelete` can remove a category while another
channel read finishes, without mutating the previously returned category
object. Capturing cache presence only after that final read could miss the
already known removal. Three targeted application/support/report regressions
failed first and passed after the correction.

- Capture the channel cache manager before the remote reads and reject a later
  manager replacement.
- The pinned SDK's normal and forced guild-channel reads use `cache: true` and
  populate their returned channels. A missing source ID in that same cache
  after a successful read invalidates its REST evidence, including a deletion
  before the awaited continuation. Cache content does not authorize a source.
- Validate both original REST source objects and any later known replacement
  objects for the exact saved category/channel IDs and privacy contract.
- No further network round trip, state schema or product behavior is added.
- Final complete private subsystem/authority/role-safety gate: **251/251**,
  without skips or TODOs; all three runtime syntax and scoped diff checks pass.
- Root must refresh the two Application and two Support source/test candidate
  files; E's two files remain a separately reviewed consumer batch. All six
  corrected runtime/test files are frozen until root snapshot confirmation.
- Independent Roles review accepted E and the C/D correction after its own
  **244/244** focused gate and the originally failing isolated category-deletion
  reproduction. No remaining blocker was identified; root owns final package
  integration and publication.

## Next concrete work after Batch C review

- Root requested a separate new-application consent audit: a stale public form
  must not create a new application after its saved public hub/message was
  manually removed or changed. Existing accepted private recovery must remain
  independent of that public hub. Do not mix this follow-on into frozen C/D/E.
- Audit application index/record integrity when a structurally valid index
  loses an active/latest pointer while a retained pending record remains.
  Preserve legitimate unaccepted preparing-record recovery and expired forms;
  never reconstruct accepted state from an unverified orphan.
- Continue bounded concurrency/recovery audit of private Support/Bug workflows
  against meaningful demonstrated failure cases; no broad refactor is planned.

## Batch F prepared in isolation — current source for new Applications

To preserve root's C/D/E release snapshot, this batch is frozen only in
`/tmp/pc-app-consent-work/bot/applications.cjs` and
`/tmp/pc-app-consent-work/tests/applications.test.cjs` for now. Their `*-before.cjs`
files in that directory hold the exact baseline; dependencies are symlinks into
this project. No F changes have been copied to the shared bot working tree.
The complete source/test diff is now durably preserved in
`docs/workstreams/pending-application-consent.patch`; `git apply --check` passes
against the reviewed C/D/E source. This patch is a pending follow-up, not part of
the installed bot package.

- Reproduced that an old native form could reserve a new active application
  after its public hub/channel was deleted; deletion of only the public summary
  could still create a private application channel.
- New submission acceptance now verifies the exact current public channel and
  bot-owned source message. Source REST runs after the ACK and outside the local
  form/state queue. A replaced or expired form is rechecked at final acceptance.
- The forced source message read is cached intentionally, allowing a later
  known SDK MessageDelete to invalidate the consent during local record writes.
  Channel/message IDs, guild, bot ownership, exact public controls, visibility
  and required source access remain checked before the active reservation.
- A source change or expiry during the pre-index record write preserves that
  unaccepted record and form without a slot or Discord mutation. Existing
  accepted private recovery does not repeat the new-consent source check and
  never recreates a removed public message.
- Added clear private English feedback that the submission was not accepted
  and the original panel should be checked. Invalid/corrupt state is preserved.
- The first independent review identified stale Everyone/bot permission
  definitions in the existing `getPublicChannel` helper. The isolated correction
  now fetches complete role definitions, checks semantic SDK cache parity, then
  refreshes the bot member before source reads. Final guards retain those role
  and member signatures through local writes. Consent requires source access,
  without adding a management-permission requirement.
- Final isolated Application runtime/content/workflow + Authority/RoleSafety
  gate: **108/108**; source/test syntax and the original review reproduction
  passed. Six focused cases cover seven source
  failures, slow reads with responsive modals, replacement/expiry, late source
  changes, fresh permission/cache evidence and accepted recovery.
- **Not independently approved after the final permission correction.** Root
  froze release `2026.12.08.7` with its existing **877/877** project gate and
  explicitly excluded F because of the shortened user deadline. Do not copy or
  publish this patch as already approved work. A follow-up must independently
  review the final role/member/source evidence, rerun the focused gate, then use
  a new atomic release version after the user's next request.

## Explicit remaining private-flow findings at the shortened deadline

- Application F is preserved as the complete pending patch above. Its final
  independent review and publication remain outstanding; production C/D/E do
  not contain its new-consent source changes.
- Equivalent old-form/public-summary deletion cases are also reproduced in
  Support Desk and Bug Reports: a form opened before the public summary is
  removed can still accept a new private ticket/report. The two isolated red
  reproductions are `/tmp/support-desk-public-consent-review.test.cjs` and
  `/tmp/bug-reports-public-consent-review.test.cjs`. No fixes for those admission
  paths were added after root's deadline freeze. Retained private records,
  privilege checks and private-source safety remain the separate reviewed work.
- The earlier proposed index/record integrity audit (a missing active/latest
  pointer in otherwise parseable state) remains a documented future audit, not
  a claimed completed fix. No index rebuilding or orphan resurrection was added.
- Root's `.6` candidate was withheld; `.7` is the final planned published
  package including reviewed C/D/E plus their cache-deletion correction. Root
  must confirm actual publication, remote hashes and CI; this child claims no
  live Discord adoption and no installed Windows update observation.
