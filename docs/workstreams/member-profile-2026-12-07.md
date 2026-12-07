# Member Profile workstream — 2026-12-07

## Scope and ownership

The parent approved this batch after isolating release snapshot `.16`. It changes only `bot/member-hub.cjs`, `bot/member-hub-content.cjs`, `bot/leveling.cjs`, their two test suites, and this workstream note. Existing public buttons, guides, role IDs and storage schemas are retained. The Support batch stays frozen.

## Implemented behavior

**My Profile** in the existing welcome hub now opens one private, flat Components V2 view containing:

- The caller's actual saved Discord community XP, current level, progress through the current level, XP until the next level, earned milestone and next role milestone. Level 100 has an explicit completed state.
- A separate Community Member badge and saved rules acknowledgement, followed by current notification and platform roles.
- A separately labelled pending preference or rule-acknowledgement request when that intent already exists. The displayed live roles are not presented as if the pending selection had already succeeded.
- A saved level-role-work hint when XP is already durable but its existing assignment work remains pending.

The view uses the existing icon pack with Unicode fallback. Current role names are escaped and bounded before display. The maximum tested combination of names, icons and pending choices remains within the real SDK's V2 constraints and the 4,000-character message limit. No new public controls or images are introduced.

## Read-only XP projection

`leveling.cjs` exports `readMemberProgress(client, { dataDir, userId })`. It reads and validates the existing guild/bot-bound XP index and returns a frozen projection with only:

`guildId`, `userId`, `xp`, `level`, `levelStartXp`, `nextLevel`, `nextLevelXp`, `xpToNextLevel`, `levelProgressPercent`, `earnedMilestone`, `nextMilestone`, `xpToNextMilestone`, `roleUpdatePending`.

The current XP file is monolithic. The bounded existing index is therefore read and validated, but no other member data, message watermark, role ownership, retry details, private ticket, application or security record enters the projection. The profile always requests `interaction.user.id` and verifies the returned user/guild binding before rendering.

The reader never initializes state, registers commands, awards XP, writes a status file or retries a role mutation. It reads an atomic saved snapshot without joining a network-bound XP mutation queue. Its progress calculation is shared with the existing `/rank` renderer to keep thresholds consistent.

A valid index with no entry for the caller means an actual new-member value of 0 XP. Missing, corrupt or cross-bound data remains unavailable; it is never reset or displayed as invented zero. A failed XP read degrades only the XP section.

## Current-role projection

The profile obtains a fresh authoritative role list and one individual member response. It resolves only the role IDs already saved by Member Hub. It does not need Manage Roles, fetch all members, inspect private feature records or run assignment preflights.

Manual membership is shown as currently observed. A renamed role uses its current escaped name and notes the old expected name. A missing saved role remains unavailable even if a different role now has the original name. Known permission/managed/name conflicts are labelled as configuration changes; no replacement role is adopted, created, modified, assigned or removed by viewing a profile. Failure or malformed remote data makes current roles unavailable without hiding valid saved XP.

## Verification

The focused Member Hub and Leveling suites pass **52/52** tests: the 41 previous tests plus 11 new regressions. All three source files pass syntax checks.

New coverage includes the exact 105 XP → Level 1 → 295 XP until Level 2 → 2,395 XP until milestone 5 mapping; true zero and maximum level; no disclosure of a second member's saved values; frozen minimal projection; missing/corrupt/foreign state preservation; intercepted filesystem writes; no Discord writes or pending-work retry from reading; a live XP grant blocked on role I/O while the saved projection still returns; manual renamed/deleted/replaced roles; degraded independent sections; early and uncertain ACKs; foreign source rejection; and real SDK serialization with worst-case displayed names/icons.

This batch is frozen for independent review. Publication and live installation verification remain the parent agent's responsibility.

## Continuation review

A fresh continuation review re-read the XP validation/projection, source binding, fresh-role/member reads, profile rendering and interaction ACK paths. The focused suites passed again at **52/52**, with no skipped cases; `git diff --check` found no whitespace errors. No blocking privacy, mutation or recovery issue was found in this batch, and no additional implementation changes were needed. The files remain frozen for the parent's release gate.
