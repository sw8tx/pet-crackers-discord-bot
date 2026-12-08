# Pet Crackers 2026.12.08.9 — real banner artwork

## Changes

Seven individually generated 1200 × 400 WebP banners extend the existing Pet Crackers visual style to Member Hub, Support Desk, Applications, Suggestions, Game Status, Server Health and Server Safety. Total image size is 265054 bytes. The exact artwork prompts, dimensions and checksums are recorded under `assets/panels/community-v3/`.

Public panels use full-width native Discord Components V2 media galleries. Profiles, Server Guide, health detail pages, rank and leaderboard also display matching artwork. Codes, Giveaways and Levels reuse the existing banner set. Native English headings, descriptions and controls remain usable independently of decorative images. The original transparent Rules banner and existing control identities are preserved. Existing public panel messages update in place through their saved render hashes.

This release also adds a narrowly scoped recovery path for an XP setup blocked by a missing index with surviving owned rank commands. Ordinary startup remains fail-closed. The explicit recovery verifies saved ownership and current command definitions, exclusively creates fresh state only when absent, and permanently records the attempt. Existing or corrupt XP files are never replaced. It does not import historical progress or modify existing roles. Recovery and actual XP readiness must be verified separately.

## Verification

- Syntax checks passed.
- Full local suite: **956 tests passed, zero failures or skips**.
- New theme/banner gate: **19/19**, including real SDK serialization, component limits, retained native instructions and actual WebP files.
- Independent operational recovery/root-evidence review: **28/28** relevant cases; no blocking finding.
- All seven final images decoded successfully and were visually inspected by the asset owner and integrating reviewer.
- Exact source/package/bootstrap/pointer verification passed: **44 source files**, **887195-byte** package, SHA-256 `caa4c1212450aef26249fa88a7729797f73aedec8a2e235a2dc26db6e4752d73`.

## Published result

- Published at **11:35:30 UTC / 12:35:30 CET** in commit [49d8a67bb6ee2dd69e9ab3c3939aeadf83bbbf29](https://github.com/sw8tx/pet-crackers-discord-bot/commit/49d8a67bb6ee2dd69e9ab3c3939aeadf83bbbf29). Source, artwork, immutable package, bootstrap and update pointer were published together.
- The fetched remote tree, all 35 changed paths, actual update-pointer endpoint, package endpoint and raw package download match the tested bytes. Bootstrap is identical to the release package. The public asset listing matches all seven images and both provenance files.
- [Hosted CI 48051246474](https://github.com/sw8tx/pet-crackers-discord-bot/actions/runs/48051246474) passed **956/956 tests on both Ubuntu and Windows**, exact release verification, the real Docker/tokenless-start checks and the Windows script/token migration-and-reuse checks.
- The running launcher reported **2026.12.08.9 connected at 11:37:50 UTC / 12:37:50 CET** through the existing automatic update path. No new launcher installation was needed.
- The explicit one-time XP activation was subsequently applied. A fresh **2026.12.08.9 gateway-ready connection at 11:39:45 UTC / 12:39:45 CET** confirms the new process started successfully. Actual XP readiness remains a separate verification step; the launcher does not expose child feature-status logs. A fresh in-Discord status result was requested. Unavailable historical XP has not been imported.
