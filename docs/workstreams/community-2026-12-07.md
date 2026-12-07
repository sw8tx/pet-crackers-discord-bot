# Community systems workstream — 7 December 2026

## Scope and baseline

- Authorized work window: 2026-12-07 22:34:51 UTC to 2026-12-08 05:34:51 UTC.
- Baseline: release `2026.12.07.13`, commit `ed8af00499d6768a8339b0049f4b99bd572b3c26`.
- Owned systems: giveaways, team-listed game codes, and suggestions, including their pure content builders and focused tests.
- Root coordinates integration and publication. Local tests and a published release do not establish that the user's Windows process installed it.
- Preserve existing guild/channel/message ownership, persistent state, exact submitted code case, saved giveaway results, standard gateway intents, and the independent launcher.

## Initial review

1. **Uncertain interaction acknowledgement:** Suggestions and Giveaways can fall through to a second initial reply when `deferReply` or `showModal` rejects without a definitive response. Game Codes initially guards this only when local SDK flags remain false; the second batch also closes its flagged-but-unconfirmed case. Track attempted/confirmed acknowledgement and avoid both extra initial responses and mutations after uncertainty.
2. **History discovery:** Finished giveaways and expired/withdrawn codes are only available by finding their original public messages. My Suggestions permanently truncates to ten entries. Private paginated history can make the saved records accessible without new public channels, duplicate posts, or changing the existing public button sets.
3. **Suggestion review context:** Administrator status updates currently save the latest actor/time but no explanation or prior decisions. A bounded review workflow should record the team's reason, reject stale source forms, and preserve existing votes and status history.

## Planned batches

1. Repair uncertain initial acknowledgements in Suggestions and Giveaways; add focused failure regressions and keep all current behavior otherwise intact.
2. Add private, actor/source-bound navigable record views through existing hub buttons. Coordinate any shared helper before editing shared files. Views must be ephemeral, bounded, restart-safe, replay-safe, and read only with respect to public records.
3. Improve administrator suggestion review with a durable bounded explanation/history flow. Preserve old records and existing exact-owned public messages, and test competing decisions and interrupted rendering.

## Progress and review results

- 22:35 UTC: Read repository instructions and reviewed current runtime, builders, and test coverage for the three systems.
- Initial findings: Reported the concrete acknowledgement defect and history/review plan to the root coordinator. No launcher, credentials, or live Discord state accessed.
- 22:38 UTC reliability batch: Suggestions and Giveaways now distinguish an attempted initial acknowledgement from a confirmed one. An uncertain defer or native modal response ends handling without a second initial response or record mutation. Modal preparation remains local and does not wait behind remote work.
- No public custom IDs, exports, stored record schemas, or gateway intents changed in this batch.
- The coordinator captured this first batch in release `2026.12.07.14` with 352 integrated passing tests.

## Private history browser batch

- Added `community-history.cjs`, a shared private browser for giveaways, game codes, and the requesting member's suggestions. Existing public hub buttons now open five-item pages with Previous, Next, Refresh, and applicable filters. Public custom-ID sets remain unchanged.
- Giveaway views separate active/preparing draws from saved results. A deadline reached before the scheduler finishes stays visible as **Drawing pending** with entries closed. Results always use saved winners; browsing never draws or redraws.
- Game Code views separate current listings from expired/withdrawn listings and preserve exact entered letter case. A deadline reached before the expiry poll is labeled **Announced expiry reached** without changing the saved record or claiming that the game verified redemption.
- My Suggestions can browse every retained idea belonging to the viewer, rather than truncating at ten. It shows saved votes, status, and latest review actor/time.
- Each page verifies the current saved public channel and each original bot-owned card before rendering its content. Removed originals receive a neutral unavailable placeholder; their saved text is not republished through history. Existing private views can still navigate after the original hub is deleted, provided the saved binding and public channel remain valid.
- View state is small actor/guild/channel/source-bound metadata, stored separately from business records with a 15-minute expiry. It contains no suggestion text, code/reward content, entry lists, or result snapshots. Navigation uses fresh bounded indexes and at most five displayed records.
- Navigation reserves its per-user queue before waiting for a private ACK, persists an interaction watermark, and carries the source page/filter in each control. Lost edit responses do not skip a page, resend an initial response, create a new public message, or mutate business records.
- The coordinator independently reviewed the helper and added a strict core `isOwnedInteractionReply` validator for actual Discord application-webhook replies. The browser uses that validator, accepts only the own application webhook on an ephemeral message, and still rejects foreign/conflicting webhook/application IDs.
- Coordinator review also found the Game Codes ACK guard's local-flag exception and the temporary gap for overdue giveaways. Both are fixed and covered by focused regressions.
- Read-only independent review of the Support/Bugs/Apps recovery batch found no blocker. Exact private channel/category/topic/overwrites remain authoritative when a public source is removed; additive action/reopen watermarks and ACK/queue boundaries are coherent. The three feature suites passed 91/91; no support files were edited by this workstream.

### Interfaces and integration

- New helper exports: `historyControlIds`, `historyAction`, `openCommunityHistory`, and `handleCommunityHistoryInteraction`.
- The helper receives explicit feature/data directory/time, filter metadata, and read-only `bind`, `list`, and `render` callbacks. Supported features are the three existing community modules; state lives under `community-history/<feature>/<user-id>.json`.
- New pure builder exports: `buildGiveawayHistory`, `buildGameCodeHistory`, and `buildSuggestionHistory`. Existing builder exports stay available.
- Runtime entry points remain `provisionGiveaways` / `handleGiveawayInteraction`, `provisionGameCodes` / `handleGameCodeInteraction`, and `provisionSuggestions` / `handleSuggestionInteraction`. Their existing prefixes route all history controls internally. No new slash command, gateway intent, dependency, public message type, or game URL is introduced.

## Public suggestion review batch

- The coordinator isolated the previous browser batch before authorizing this follow-up. The review flow keeps the original suggestion card's custom-ID set: a team status selection now opens a native administrator-only modal requiring a public explanation of up to 400 characters. Opening the form performs local bounded reads/writes only and makes no decision.
- The form binds actor, guild, channel, original card, selected status, current status decision, one-use random nonce, and 15-minute expiry. Submission rechecks administrator authority, source ownership, public channel access, the original message, and the saved predecessor decision. A newer decision makes an older form stale. Votes arriving while the form is open remain valid and do not stale the review.
- Coordinator review identified that an interaction's administrator snapshot may become stale while waiting in the card queue. New decisions now call the shared `assertCurrentAdministrator` after ACK and the original source GET, immediately before the short local commit. It refreshes guild ownership, role definitions and only the submitting member. Definite revocation or uncertainty leaves the record/form uncommitted with a private explanation. Already saved decisions can repair their rendering without requesting new authority or changing the saved note.
- Status, reviewer, timestamp, interaction watermark, note and form nonce are committed atomically in the suggestion record before updating its existing public card. The record's form nonce prevents a duplicate decision even if the redundant form-consumption marker could not be written. Unknown edit results leave the saved decision intact for ordinary periodic repair.
- Records gain optional additive `reviews` and `reviewCount` fields. Existing records without these fields stay readable. The latest 50 public decisions are retained with a total count; older legacy statuses do not acquire invented explanations. Reopening or re-reviewing the same status remains an explicit new reviewed decision.
- The existing status select adds a read-only **View Review History** choice for all members. Five-note private pages show the recorded transitions, public explanations, author and date. The original source card and present public visibility are verified each time; a removed card's notes and title are not restored through this view.
- The private helper gains the single typed entity scope `suggestion-reviews` / `{type: 'suggestion', id: <24-hex nonce>}`. It persists only that identity with control metadata. Scoped navigation validates the saved actor, guild, channel, bot, view nonce and entity before any feature binding or record read; the binding must return the same entity and exact saved source card. Existing unscoped views keep their schema and control strings unchanged.
- New pure exports are `SUGGESTION_REVIEW_LIMITS`, `buildSuggestionReviewModal` and `buildSuggestionReviews`; runtime exports remain unchanged. `historyControlIds` accepts an optional final typed entity argument and `historyAction` returns that entity only for the new scoped feature. No new file, dependency, intent or public message is required.

## Validation

- Reliability batch: `node --test tests/suggestions.test.cjs tests/giveaways.test.cjs` — **48/48 passing**. Four added regressions cover unknown defer outcomes and native modal response loss, including cases where the SDK's local acknowledged flag was already set.
- Both changed runtime modules pass syntax checks.
- Private browser batch: `node --test tests/community-history.test.cjs tests/giveaways.test.cjs tests/game-codes.test.cjs tests/suggestions.test.cjs` — **99/99 passing**. This includes 16 isolated helper tests, real SDK component serialization, pagination beyond ten suggestions, saved-winner stability, exact code case, record/index immutability, deleted-content redaction, current visibility checks, expiry, replay, uncertain edits, own application webhooks, and both SDK ACK flag states.
- Frozen browser files for coordinator publication: `bot/community-history.cjs`, `bot/giveaways.cjs`, `bot/giveaway-content.cjs`, `bot/game-codes.cjs`, `bot/game-code-content.cjs`, `bot/suggestions.cjs`, `bot/suggestion-content.cjs`, their four focused test files, and this workstream note.
- Public suggestion review batch: the same four focused suites pass **113/113**, or **118/118** together with the shared administrator-authority suite. This includes 19 isolated helper tests and 37 suggestion tests. New coverage checks typed entity rejection before reads, native SDK modals and worst-case text, public-explanation consent/bounds, stale and competing decisions, immediate ACK ordering, votes during an open review, uncertain modal/defer responses, lost edit recovery, record-before-form crash recovery, exact-source privacy, restart navigation, additive legacy records and the 50-decision retention bound. It also reproduces administrator revocation while queued behind an in-flight vote and tests uncertain fresh permission reads without mutations.
- Frozen review files for coordinator review/publication: `bot/community-history.cjs`, `bot/suggestions.cjs`, `bot/suggestion-content.cjs`, `tests/community-history.test.cjs`, `tests/suggestions.test.cjs`, and this workstream note. Giveaways and game codes were not changed after the previous isolated snapshot.

No live activation is claimed by this document.
