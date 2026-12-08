# Honest status freshness and bounded recovery progress

## Scope

Private `/server-status` continues to read only its existing fixed status-file
allowlist. No private records, forms, raw error strings or additional remote
diagnostic probes are read by this change.

Recurring feature reports older than five minutes are labelled **Check overdue**.
Reports more than one minute in the future are labelled **Clock mismatch**. The
last fixed actionable diagnosis and its checked time remain visible; neither
case claims current readiness. A fresh subsequent report restores its normal
phase without modifying the feature's state.

Independent review caught an important distinction: successful channel layout,
emoji import and level-role setup stop running after completion. These three
reports now show historical **Setup completed** evidence with a **Recorded**
timestamp. Their successful reports do not become overdue merely through age.
Pending/error setup still expires, and future timestamps remain questionable.

Canonical UTC date validation rejects impossible dates instead of accepting
JavaScript's automatic calendar normalization. The optional no-millisecond
format stays compatible.

Giveaway/Code integrity recovery shows its bounded numeric remaining count only
for the exact known status code and integers from zero to 1,000. Record contents
and arbitrary status fields never enter the response. A disconnected-game flag
does not replace a real storage or permission diagnosis. New fixed help text
explains uncertain channel/emoji creation and preserved Bug Report capacity.

## Verification

- Four initial regressions reproduced misleading old/future readiness,
  impossible calendar-date normalization and opaque integrity progress.
- Final focused gate: **35/35 Health tests**, no skipped or TODO cases.
- Independent review verified one-time versus recurring entrypoint behavior,
  the corrected setup classification, date compatibility and safe counter bounds.
- An additional worst-case fourteen-row view, dual Guard diagnosis, both time
  notices, maximum release text and full custom emoji IDs rendered through the
  actual Discord builders: 3,162 content characters, largest section 1,260 and
  nine components.
- Existing caller authorization, private view binding, permission-probe cache
  and actual gateway readiness tests continue to pass.

No publication or observed live Discord change is asserted by this note.
