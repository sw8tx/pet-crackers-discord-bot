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

## Validation

- Reliability batch: `node --test tests/suggestions.test.cjs tests/giveaways.test.cjs` — **48/48 passing**. Four added regressions cover unknown defer outcomes and native modal response loss, including cases where the SDK's local acknowledged flag was already set.
- Both changed runtime modules pass syntax checks.
- Private browser batch: `node --test tests/community-history.test.cjs tests/giveaways.test.cjs tests/game-codes.test.cjs tests/suggestions.test.cjs` — **99/99 passing**. This includes 16 isolated helper tests, real SDK component serialization, pagination beyond ten suggestions, saved-winner stability, exact code case, record/index immutability, deleted-content redaction, current visibility checks, expiry, replay, uncertain edits, own application webhooks, and both SDK ACK flag states.
- Frozen browser files for coordinator publication: `bot/community-history.cjs`, `bot/giveaways.cjs`, `bot/giveaway-content.cjs`, `bot/game-codes.cjs`, `bot/game-code-content.cjs`, `bot/suggestions.cjs`, `bot/suggestion-content.cjs`, their four focused test files, and this workstream note.

No live activation is claimed by this document.
