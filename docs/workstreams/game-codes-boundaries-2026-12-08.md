# Game Code boundary corrections — 8 December 2026

- Recheck the exact public code channel after source-message reads, before private history disclosure, and immediately before rendering an accepted change.
- Recheck after the durable first-send marker. Proven unsent preflight failures retire only their own marker; unknown started sends remain pending. A code expiring during that last check is saved Expired and never posted as newly active.
- New Add and Withdraw decisions retain fresh administrator authority and synchronously invalidate it after later remote/local reads. The final public channel evidence also rejects known SDK cache deletion or replacement during local form reads.
- Exact code spelling, saved records, manual channel changes and accepted recovery remain intact. Lost final Add success replies cannot overwrite a durable success with a false pending response.
- Concrete regressions were red before the fixes: add/withdraw late-source changes, private-history disclosure after channel restriction, first-send privacy/expiry changes, administrator revocation and false pending response after accepted publication. Final local source replacement/removal matrix also passes.
- Root targeted Codes/History/Authority gate passed. Runtime independently reviewed and passed **72/72 Codes/Authority tests**; later four local-read source cases passed in the full targeted gate.
- Remaining UX edge: lost withdrawal/refresh-status reply can still trigger the generic outer response; saved closure is unchanged. This is separate from the tested published Add-reply fix.
