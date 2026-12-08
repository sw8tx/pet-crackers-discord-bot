# Private workflows — 8 December 2026

## Scope and baseline

- Parent session: 2026-12-08 05:57:56–12:57:56 UTC.
- Baseline: release `2026.12.08.3`, commit `a22c440` (test-only correction after the release commit).
- Owned modules: Applications, Bug Reports and Support Desk, their content/export/workflow helpers and focused tests.
- Root owns integration, project-wide instructions, publication and live-access verification.
- Preserve existing private records, decisions, saved IDs, attachments, active reservations, English V2 controls, launcher and token state.

## Priorities

1. Reproduce private-surface changes during the final summary read, then close any demonstrated privacy gap before new decisions, content release or rendering.
2. Audit concurrent acceptance, recovery and private lifecycle boundaries against the current implementation.
3. Add structured application questions and applicant updates, with bounded recorded history, only after the safety batch is independently reviewed.

## Batch A — final private-surface checks

Implemented and frozen for independent review. The three runtime modules and
their existing test files are this batch's only code changes.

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

## Next separate batches

- Integrate Root's shared `layout-state.cjs` contract into the Bug Reports reader
  with a corrupt-root regression, separately from Batch A.
- Current Applications have approve/decline only. Structured questions,
  applicant updates and a bounded private activity history are the next useful
  feature batch. `application-workflow.cjs` and its test file are reserved to this
  workstream; preserve old stored records and exact legacy control sets.
