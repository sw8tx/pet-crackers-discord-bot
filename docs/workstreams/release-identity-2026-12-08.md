# Embedded running-release identity — 8 December 2026

## Scope

- Runtime owns `bot/release-info.cjs`, generated `bot/release-info.json`, the release builder/verifier and their focused tests.
- Root owns Health integration and publication. No release was built in the shared project by this workstream; all build regressions use isolated temporary fixtures.
- Ordinary packaged metadata/loader changes travel through the existing automatic bot-update path and do not require a launcher update or another token entry.

## Implemented

- `readReleaseVersion()` returns the exact validated embedded version or `null`. Its default path is relative to the running loader, never the current directory, launcher report, PID, environment or npm version. It reads at most 1,025 bytes, rejects metadata above 1 KiB, symlinks, invalid UTF-8/JSON/schema/unknown fields and files changing during its read. It never logs raw errors or accesses Discord/network/private state.
- `scripts/build-release.cjs <version>` creates canonical `{schema:1,version}` metadata in memory, includes those exact bytes and their SHA-256 in the bundle, and validates all sources/dependencies/bundle plus immutable destination before changing source metadata. A published ID with different bytes is rejected. New immutable bundles use exclusive creation, including a final check if another build created the destination.
- A successful build writes identical metadata to `bot/release-info.json`, the immutable package and bootstrap before updating the pointer. No placeholder metadata has been created in the development checkout; the actual release build will generate its honest ID.
- `verify-release.cjs` accepts historical packages lacking metadata. Present metadata must be valid, bounded and match `bundle.version`, which already must match the pointer. Failures use only `RELEASE_METADATA_INVALID` or `RELEASE_METADATA_MISMATCH`. The exact-source verifier does not execute the packaged loader or bot source.

## Validation

Syntax checks plus **29 release-package/identity tests passed**. New regressions cover real successful and repeated builds, old package byte preservation, absent/existing prior metadata after syntax/dependency/immutable-ID failures, mismatched metadata with otherwise correct hashes, invalid/oversized metadata, bounded coherent loader reads, runtime-directory independence and symlink rejection. Existing exact-source, Windows-style Git checkout, safe CLI error, hash and dependency verification tests remain green.

Owner batch is ready for independent Root review. Root decides whether it ships in `.5` or the next unique release and integrates the displayed version source.

Root review found one verifier gap: a new package could retain its loader while omitting metadata from both bundle and source. A focused regression first passed verification incorrectly. The verifier now requires valid metadata whenever the package contains `release-info.cjs`; historical packages without either file remain compatible. The fixture uses a throwing loader to prove that verification still does not execute packaged source. Final release-identity/package gate: **30/30 tests passed**. Root plans this batch for `.6`.
