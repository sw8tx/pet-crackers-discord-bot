# Read-only Setup Checks — 8 December 2026

## Ownership

- Runtime workstream owns `bot/setup-diagnostics.cjs` and `tests/setup-diagnostics.test.cjs`.
- Root owns the private `/server-status` page, current-administrator checks, view binding and 30-second shared cache.
- Existing Layout, Level Role and Emoji Import validators are reused through pure exports; no independent state schema is introduced.

## Implemented contract

`inspectSetup(client, dir, context, options)` returns `{state, checkedAt, layout, roles, emojis}`. `context` supplies the exact current cached guild and bot ID. The optional clock is `options.now`; the total diagnostic deadline is capped at 6,000 ms, including local setup reads. No additional remote request starts after the deadline.

Each section returns `{state, expected, saved, present, ready, issues}`:

- `expected`: 16 layout resources (4 categories + 12 channels), 7 level roles, or 25 icon emojis.
- `saved`: validated saved bindings; `present`: IDs found in a fresh bounded response; `ready`: resources passing the scope's checks. Missing evidence is `null`, never a fabricated zero.
- Section states are `verified`, `incomplete`, `attention`, `unavailable`.
- Overall `complete` means the inspection completed, including observed manual differences; it does not mean every item is unchanged. `partial`/`unavailable` reflect unavailable sections.
- `issues` contains only fixed codes and optional bounded counts. `SETUP_ISSUE_TEXT` exports the fixed English explanations for Root's UI. No resource IDs, private channel/server names, error messages or payloads are returned.

## Boundaries

- Read exactly the three setup files: `server-layout.json`, `level-roles.json`, `emoji-import.json`. No file/directory writes, private record reads, member listing, resource creation or repair.
- At most four fresh REST reads: all roles, the bot's own member, all guild channels, all emojis. Reads not needed by saved bindings are skipped.
- Actual SDK role permissions/hierarchy and channel overwrites are checked. Nonzero allow or deny overrides make decorative level roles unsafe. Existing manual changes remain unchanged.
- Saved resource absence from a successful full response differs from an unavailable/malformed request. No absence is called a confirmed manual deletion.
- The helper itself does not authorize a human viewer. The calling private Health flow must verify current administrator access before and after the snapshot.
- Fresh raw emoji role IDs are checked because the SDK's `emoji.roles.cache` can be empty while a restriction points to an uncached role. Nullable availability/type metadata remains unverified.

## Validation

**13 focused tests passed**, using real SDK Guild, Role, Member, Channel and Emoji objects. Coverage includes complete/partial setup, preserved manual changes, missing/corrupt/foreign bindings, private channel and role-override conflicts, current role-cache disagreement, read failures, malformed/oversized snapshots, bounded deadline with ignored late response, hidden emoji restrictions, fixed safe output, and a filesystem spy rejecting all writes/private reads.

Syntax check passed. The helper is frozen for independent review and Root UI integration; it has not been published yet.

Root integrated the explicit private Setup Checks page with current-administrator checks on both sides of inspection and a shared 30-second cache. Runtime independently reviewed its view/source binding, read-only fallback for damaged root state, unknown-value rendering and V2 limits. **60 combined Health/Setup/authority tests passed.** Root coordinates publication.
