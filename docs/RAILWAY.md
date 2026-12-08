# Railway deployment and operations

**Live status: version 2026.12.08.8 is connected to Discord on Railway in normal mode.** After being told that the Windows data was unavailable, the user explicitly requested activation anyway: **"Ja egal dann schalt alles frei das es schickt"**. This supersedes the earlier requirement to wait for an import before activation. It does not establish that the old XP, tickets, decisions or bindings were transferred.

The reviewed patch `4f22d3e9-05f7-4712-b113-d60ccadf3bd2` set `PET_CRACKERS_MIGRATION_MODE` to an empty string and restored `node updater.cjs`; Serverless remained enabled. Deployment `f7efcbdf-451d-4d43-83da-93a5fd26e9ed`, created **11:07:24.297 UTC / 12:07:24.297 CET on 8 December 2026**, reached **SUCCESS**. A fresh gateway-ready message at **11:07:39.490 UTC / 12:07:39.490 CET** confirms the new process connected. Read-back confirmed one running replica, zero crashed replicas, no pending changes or issues, and the normal start command. Source remains pinned to `b2c7c5d70ea6a95e7d87533e17bfd316237a6b8b`, using the same user-entered token and volume `43b669c5-59b0-45dc-b0c6-04f20e095a94` mounted at `/data`. No token value was retrieved.

Normal feature handlers, provisioning and automatic release polling are now enabled by configuration. **Actual button replies and form submissions have not yet been observed.** A `/server-status` screenshot was requested; no signed-in Discord browser was available for an independent interaction test. Existing unique bot-owned public panels can be adopted by the current code, but surviving rank commands may block a missing XP index, and existing unbound private categories or safety channels may block their corresponding workflows. Inspect the reported feature statuses and a real submission before declaring every function operational. Old private controls still require their old records.

## Historical connection mode before activation

Release **2026.12.08.8** adds the explicit `PET_CRACKERS_MIGRATION_MODE=pending` option. It connects the existing bot to Discord with the requested presence and retains the gateway watchdog, reconnect handling, launcher readiness protocol and bounded shutdown. It does not import feature modules, start provisioning or recurring feature jobs, handle XP/honeypot messages, register commands, or read/write feature records. Recognized controls receive only a fixed English ephemeral notice that their action was not processed. Submitted fields and attachments are not inspected or stored; existing messages are not edited. This is a connected, restricted bot, not a completed migration.

An absent/empty setting selects normal operation. Any other nonempty value fails closed before client creation. The mode cannot be switched off by a missing/corrupt state file; it requires an explicit configuration change and controlled restart. That change was subsequently authorized and completed as recorded above.

The first connected cloud start must use an image already containing the reviewed `.8` bootstrap. **Never start `.7` normally and wait for an update:** the launcher starts its current/bootstrap package before polling the update pointer, and `.7` does not understand this mode. Keep the existing `.7` cache intact. A temporary reviewed start wrapper verifies the exact new bootstrap checksum, requires the pending setting, refuses an invalid or different existing `current.json`, and starts the existing updater with `watch: false`. Its normal crash recovery and stop handling remain active. Update polling is paused during this restricted interval because a stale/rolled-back older pointer could select a package without the safety mode. Keep the source image pinned and the restart policy On Failure / ten retries.

The former restricted command is preserved in [the reviewed start-wrapper snapshot](workstreams/cloud-migration-start-2026-12-08.cjs); it ran through `node -e` with `/app` as its working directory. It is no longer the active start command. Independent review covered 16 state/bootstrap fault cases and six real-updater lifecycle probes. The final wrapper also cleans up a stop that finished during initial lock acquisition, before `start()` later created its resources.

Actual runtime evidence reports `migration-connected`, `.8`, the expected package SHA-256, `discordConnected: true`, `communityFeaturesPaused: true` and `updatePolling: false`. Read-back at **10:23:37 UTC / 11:23:37 CET** confirmed one running replica, no pending changes and no failure/warning/critical notification. The accepted restart configuration is On Failure / ten retries; Railway omits these defaults in its serialized live config. Source/package/bootstrap/pointer verification and [Windows/Linux CI 48026620885](https://github.com/sw8tx/pet-crackers-discord-bot/actions/runs/48026620885) passed, with **910/910 tests on each platform**.

The first optional live restart request was **rejected by automatic approval review** because a service with an attached persistent volume requires explicit authorization for that interruption. No restart occurred from that rejected request. The user subsequently explicitly approved: **"Ja Neustart testen"**. One in-place restart of the same deployment was then requested at **10:40:10 UTC / 11:40:10 CET**, accepted by Railway, and followed by a **new gateway-ready connection at 10:40:32.533 UTC / 11:40:32.533 CET**. Fresh logs confirm the same `.8` hash, `migration-connected`, `discordConnected: true`, paused community features and disabled update polling. At 10:40:36 UTC the service again had one running replica, no crashed replicas and no warnings/failures. Full configuration, variable names, source pin, volume and deployment ID are unchanged. The roughly 23 seconds from request to new readiness are not a precise measurement of user-visible downtime. This proves one successful live restart and token reuse, not a private-state migration or unlimited future uptime.

The former import-first handoff is superseded by the user's normal-mode activation request. Any later Windows recovery must now preserve and reconcile **both** runtime histories; do not overwrite newly created cloud records with an old Windows snapshot. Windows shutdown and autostart disabling have not been independently observed. Before bringing the old PC online, account for its Startup shortcut so it does not become a second active bot process.

### Observed preparation deployments before connection mode

- Deployment `2d9b3881-213a-46fe-84df-783748c24a74`, pinned source `d74374690a9c234e8d9a4bc19e35ae52290a56b3`, completed successfully on **8 December 2026 at 08:42:49 UTC / 09:42:49 CET**. This source passed [Windows/Linux CI 48014982444](https://github.com/sw8tx/pet-crackers-discord-bot/actions/runs/48014982444): **893/893 tests on each platform**, package verification, real Docker build and tokenless-start gate, plus Windows token checks.
- The temporary service start command performs only `acquireLock`, `stageBundle`, `verifyInstalled` and `releaseLock` with an explicitly empty token. It checks the initially empty volume and refuses unknown data, symlinks or an invalid existing target. It never calls the bot's `start`, `activate` or `stop` paths.
- Railway's actual runtime log confirmed `state: code-prepared`, **43 source files**, version `.7`, SHA-256 `a50784ec16a73fd5e0ab79fca3242bcfbeb9a36f9a18e04f5a0cc2d76bd02a25`, **413863936 free bytes**, `discordConnected: false` and `existingWindowsStateImported: false`.
- The preparation process has exited. Railway may label the deployment `SUCCESS`/Online while showing **zero running replicas**; this is not evidence that the Discord bot is online. No token, feature state, `current.json` or `runner-status.json` was created by this command.
- At this historical preparation checkpoint the restart policy was `NEVER` and the service had the temporary preparation command. Adding a token alone did not start Discord. The restricted connection and later normal-mode activation were separate rollouts; the active settings are recorded at the top of this document.
- After the user's token entry, deployment `1f9b3910-f97a-4ea7-9302-6701f84888ed` completed the same preparation command at **08:52:12 UTC / 09:52:12 CET**. It again reported `.7`, the matching checksum, 43 files and 413863936 free bytes, with `discordConnected: false` and `existingWindowsStateImported: false`. Read-back confirmed the variable name is applied, no staged changes, the preparation command, restart `NEVER` and zero running replicas. This verifies the saved configuration and prepared code only, not the token's validity or a bot login.

The user selected **free hosting only on 8 December 2026**. The target below is Railway **Free, $0**, without a credit card or a paid upgrade. Current plan, sleep and restart documentation was checked on that date; the container base was checked on 7 December. This is a migration plan for the current project, not a second Discord application or a new server. The game is still unpublished; its public statistics stay **Coming Soon**.

## Free plan and its limits

Railway increased its recurring Free allowance to **$5 of resource usage per month on 4 December 2026**. This is distinct from the one-time 30-day trial grant. The allowance covers all resource usage together; unused credit does not carry over. When it runs out, services stop and stored volume data remains. Do not select Hobby, add a payment method, or enable paid extras to avoid that stop. After connecting the account, verify its actual plan and any trial transition before starting this worker. [Dated announcement](https://railway.com/changelog/2026-12-04-free-plan-5-dollars) · [Current Free plan](https://docs.railway.com/pricing/free-plan)

Use one worker, at most **0.5 GB RAM and 1 vCPU**, with the single **0.5 GB persistent volume**. Do not add a separate database or a second bot instance. This is a candidate for inexpensive continuous operation, not a promise of unlimited 24/7 availability. Measure actual memory, CPU, network and storage use during normal operation. [Current pricing and limits](https://railway.com/pricing)

Free services use Serverless. Railway bases sleep on five to ten minutes without outbound traffic and explicitly documents that a bot's active WebSocket can keep it awake. Normal Discord heartbeats and the existing update checks remain unchanged; no artificial keep-alive traffic is added. This worker has no incoming HTTP endpoint: if it really sleeps or stops, a Discord message is not a verified wake mechanism. Inspect and resume the deployment through the connected hosting account. [Serverless behavior](https://docs.railway.com/deployments/serverless) · [Free bot behavior](https://docs.railway.com/pricing/free-plan)

The available outer restart policy is **On Failure, at most ten retries**. Free does not provide Always. The existing updater independently recovers its child bot while the updater itself remains alive. These are separate recovery layers; neither overrides an exhausted hosting allowance. [Restart policy](https://docs.railway.com/deployments/restart-policy)

## Runtime design

Run the existing [updater](../updater.cjs) continuously as an ordinary Railway background worker. It retains release polling, readiness acknowledgement, child recovery and rollback. A worker does not need a public domain. No HTTP server, listening port, cron schedule or separate database is required for this design. [Railway background workers](https://railway.com/guides/cron-workers-queues)

| Item | Proposed configuration | Purpose |
| --- | --- | --- |
| Service | One Pet Crackers worker in one selected environment | One writer to Discord and the saved state |
| Start | Image default: `node updater.cjs` | Preserve the launcher and its IPC lifecycle |
| Persistent volume | One volume mounted at `/data` | Preserve bindings, tickets, roles, XP and update history |
| Data variable | `PET_CRACKERS_DATA_DIR=/data` | Both launcher and bot use the same persistent directory |
| Process lock | `PET_CRACKERS_LOCK_DIR=/run/pet-crackers` | Keep PID-based locking within one container lifetime |
| Cached releases | `PET_CRACKERS_RETAIN_VERSIONS=3` | Limit old reproducible installations after a successful handover |
| Token | Existing `DISCORD_BOT_TOKEN` as a sealed service variable | Reuse the same Discord application without a token in source or image |
| Shutdown buffer | `RAILWAY_DEPLOYMENT_DRAINING_SECONDS=15` | Allow the bot's five-second drain and launcher's seven-second grace to finish |
| Deployment overlap | `RAILWAY_DEPLOYMENT_OVERLAP_SECONDS=0` | No requested extra overlap |
| Public networking | None | The bot uses outbound connections |
| Plan | Free, no payment method | Respect the user's zero-cost requirement |
| Serverless | Enabled, as required by Free | Normal active Discord traffic keeps the service awake |
| Restart policy | On Failure, ten retries | Use the recovery policy available on Free |
| Automatic GitHub deployment | Disabled after the initial image deployment | Normal bot changes already use the existing release updater |

The volume is essential for correctness as well as persistence. Railway prevents multiple deployments from being active and mounted to the same service volume; volume-backed redeploys therefore have a short interruption. **One replica alone does not provide this guarantee:** ordinary deployments start the replacement before stopping the old process. The volume does not prevent an independent Windows process or another service from using the same token. Keep exactly one volume writer and complete the separate Windows cutover. [Volumes reference](https://docs.railway.com/volumes/reference) · [Deployment teardown](https://docs.railway.com/deployments/deployment-teardown)

Confirm these settings on the selected account. A saved Serverless setting applies to the next deployment, not retroactively to an already-running container. A deployment being marked active does not prove that the Discord connection or the monthly resource budget is healthy. [Serverless](https://docs.railway.com/deployments/serverless)

## Container image and filesystem permissions

The [Dockerfile](../Dockerfile) pins the official `node:24.23.0-bookworm-slim` tag and its multi-platform OCI index digest:

```text
sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f
```

Node's release page lists 24.23.0 as an LTS release; the official Docker Hub tag API reports this active image and digest. Node 24 was selected to stay within the major version used for this project's current local test runs. The digest makes the build repeatable, so base-image security updates require a deliberate new image build and rollout. Recheck the supported tag and digest before the eventual deployment. [Node.js releases](https://nodejs.org/en/about/previous-releases) · [Official image metadata](https://hub.docker.com/v2/repositories/library/node/tags/24.23.0-bookworm-slim)

The build copies only `updater.cjs` and `bootstrap.json`. The [.dockerignore](../.dockerignore) excludes everything else by default. There is no token build argument, environment-file import, private data copy or dependency installation during the image build. The build checks launcher syntax and validates the bootstrap structure using the launcher's existing validator. Full source/package consistency remains the separate `npm run release:verify` gate before publication.

On first runtime start, the launcher installs the verified bundled bot into `/data/versions/<hash>` using the existing `npm ci --omit=dev --ignore-scripts --no-audit --no-fund` behavior. It strips `DISCORD_BOT_TOKEN` from dependency-install subprocesses and gives the token only to the bot child. Runtime outbound access to the package registry is therefore needed for an uncached release. Ordinary update requests use the existing allowlisted GitHub release locations.

### Capacity checks before starting

The small volume needs room for private state and a new release being staged while the old bot still runs. A local clean installation of the current dependencies used about **27 MiB of allocated disk**; bundled source and release metadata add more. Unlimited accumulation of old installed releases would eventually exhaust the free volume. The container opts into retaining three validated installed releases, including its selected release and protected rollback version. A fresh opt-in install records a bounded content digest before first launch; only unchanged owned files may later be removed. Historical installations without that marker and trees with extra files or symlinks are retained. Cleanup never substitutes for measuring free space and does not delete private records, attachments, unknown directories or unfinished staging directories.

`PET_CRACKERS_RETAIN_VERSIONS` is disabled when absent or `0`, preserving existing Windows behavior. Explicit values from `2` through `10` enable it; an invalid value leaves caches intact and produces a fixed warning. Optional cleanup runs only after a successful update, not during startup, failed handover or rollback. The previous confirmed release remains protected across restarts. This launcher change reaches the new cloud image; it does not alter an already installed Windows launcher through a bot-package update.

Local cold-process measurements without Discord login were approximately **72 MiB RSS** for the bot entrypoint and **37 MiB RSS** for the launcher module. A separate offline dependency installation reached about **134 MiB peak resident memory**. These measurements establish neither live service memory nor a combined peak: Discord caches, concurrent work, downloads and file uploads were absent. Verify real container memory and usage after cutover, especially during an automatic update.

Measure the stopped Windows feature-state snapshot before import. Allow for the current retained releases, one additional installation, filesystem overhead and pending uploads. Do not delete tickets or expand to a paid volume to force a fit. If the measured state or runtime cannot fit the Free limits, leave the original state intact and report the concrete capacity blocker.

**The image intentionally runs as root.** Railway documents that its mounted volumes are root-owned and recommends UID 0 when a non-root image cannot write to them. This narrowly scoped worker uses that supported ownership model. It does not recursively change permissions or ownership on existing tickets, files or other saved records. A future non-root design would need an explicitly reviewed mount-ownership procedure before it could replace this one. Do not mount an unrelated application's data volume. [Using volumes: permissions and availability](https://docs.railway.com/volumes)

The `/data` mount exists only at runtime, not while building or in a Railway pre-deploy command. State import and validation must therefore operate on the actual volume or in an explicitly stopped runtime maintenance context. Do not place migration commands in a pre-deploy hook. [Volume availability](https://docs.railway.com/volumes#volume-availability)

### Lock behavior

The optional `lockDirectory` constructor setting or `PET_CRACKERS_LOCK_DIR` variable changes **only** the path of `updater.lock`. Without it, Windows and other existing installations keep their original data-directory lock. Normal published bot features do not require a Windows launcher reinstall.

A lock stored permanently on a volume can contain a previous container's PID. After an ungraceful stop, the replacement container can reuse that PID for an unrelated process and the legacy lock correctly refuses to assume the owner is dead. An ephemeral `/run/pet-crackers` directory avoids carrying that PID across container lifetimes. Two launchers using the same runtime directory still contend on one lock; releasing it requires the matching PID and nonce. Invalid configuration fails closed, and no existing persistent lock is blindly removed.

This process lock is not a distributed lock. Its safety depends on all starts in the service using the same configuration, Railway enforcing the single attached-volume writer, and Windows remaining stopped.

## Current Railway configuration workflow

Use the current **`.railway/railway.ts` Infrastructure as Code** workflow if configuration is later committed. Its TypeScript helpers come from `railway/iac`. Railway now deprecates `railway.json` and `railway.toml`; its documented cutoff for reading existing legacy files is 1 January 2027. Do not create a new legacy config file. [Infrastructure as Code](https://docs.railway.com/infrastructure-as-code)

No IaC file has been added here. The selected project/service/volume were configured through the connected Railway interface, with exact resource IDs and read-back; a matching local IaC SDK is not installed. The checked-in Dockerfile is usable independently of such a file. For a future configuration import, use this workflow:

1. Connect the authorized Railway workspace and identify the exact project, environment and service. Inspect existing resources before creating or importing anything. Verify Free eligibility, available credit and required outbound access without selecting a paid plan.
2. Select the current project repository as the source, with the repository root as the build context. Railway detects the root `Dockerfile`. Leave the image's start command in place. [Dockerfiles](https://docs.railway.com/builds/dockerfiles) · [Start commands](https://docs.railway.com/deployments/start-command)
3. Keep the service stopped and without an active token while preparing the single `/data` volume, variables, restart policy and cutover. Disable GitHub autodeploys; if they are ever enabled for launcher maintenance, require the main-branch CI checks first. [GitHub autodeploys](https://docs.railway.com/deployments/github-autodeploys)
4. For an existing target, import its configuration with `railway config pull`; for a genuinely new configuration, use `railway config init`. Use the default secret-preserving import. Do not use `--include-variables`.
5. Inspect ownership. A full project definition owns the whole environment; omitting a resource can delete it. In a shared or multi-repository environment, use the documented named partial for only this worker and its volume. Do not silently adopt or omit unrelated resources.
6. Validate the generated file against the installed SDK, then run `railway config plan`. Its default output redacts values; do not use `--show-values`. The plan must show exactly the reviewed worker/volume changes and no unintended deletion, resize, detachment or region move.
7. Review that concrete plan before applying it. The user has authorized this bot's free deployment; proceed within that scope when the connection and safe state handoff are available. Any paid plan/resource is outside that authorization. A saved plan pins the environment's configuration and authoring tree, so recreate a plan if either changes.

The documented helpers support service `start`, `env`, `volumeMounts`, and `volume(name, { region, sizeMB })`. The appropriate region and capacity depend on the actual account and measured state size. `preserve()` retains a value already present in Railway; it cannot provide a missing Discord token. Do not invent SDK fields for restart policy or Serverless. Set those in the service settings and inspect the generated/imported configuration supported by the installed version. [IaC reference](https://docs.railway.com/infrastructure-as-code/reference)

## Token preservation

The Windows launcher reads the DPAPI-encrypted token at `%LOCALAPPDATA%\PetCrackersBot\secrets\discord-token.dpapi`. The Linux Node launcher does not read or decrypt that file. Copying it into the image or volume would not configure the cloud bot.

The same existing token must be handed off once to the sealed `DISCORD_BOT_TOKEN` variable through an authorized local/secret workflow. It stays out of chat, Git, screenshots, command arguments, release bundles and migration archives. Keep the local DPAPI file intact for a controlled rollback. There is no need to reset the Discord token merely to change hosts.

Railway's sealed variables remain available to deployments but cannot be revealed through the UI or retrieved through its API. They are not copied when duplicating services, environments or PR environments. Do not duplicate this bot service and copy its token into the duplicate. Do not put an infrastructure-admin `RAILWAY_TOKEN` into the bot's runtime variables. [Sealed variables](https://docs.railway.com/variables#sealed-variables)

Once the cloud secret is correctly configured, normal process restarts and bot releases reuse it. The user reported entering the token and the service lists `DISCORD_BOT_TOKEN`; no value was retrieved. The successful gateway-ready startup now confirms that Discord accepted the configured token. Sealed status was not independently inspected. The existing Windows token has not been accessed or changed.

## State preservation and later Windows reconciliation

The old Windows installation owns Discord channel/message/role IDs and recovery records that have not been imported. The user explicitly accepted normal cloud activation without them. Cloud operation can now create its own bindings and records, so an eventual Windows recovery is a reconciliation of two histories, not a first-install copy. Preserve both snapshots, existing Discord objects and all newer accepted cloud activity. Do not assume missing records mean there were no previous tickets, XP or decisions.

The migration snapshot must include all existing **feature state**, preserving relative paths and exact bytes: layout and emoji records; level roles and XP; welcome/rules and other panel identities; member selections; applications; bug reports and their pending file bytes; support tickets; suggestions; giveaways and persisted winners; game codes; moderation cases; game binding/cache; command registrations; and view/form/replay metadata. In particular, keep the nested `bug-reports`, `applications`, `support-desk`, `suggestions`, `giveaways`, `game-codes`, `member-hub`, `game-stats`, `community-history` and `server-health` directories when present. Inventory against the installed release rather than assuming this list never grows.

Transfer these private records through the authenticated Railway volume file tooling. Do not put them in the public repository, an image layer or a public download. Preserve pending attachment bytes along with their records. Verify an inventory of relative paths, counts, byte lengths and hashes without printing ticket text or upload URLs. [Railway volume file commands](https://docs.railway.com/cli/volume)

| Local content | Migration treatment |
| --- | --- |
| Feature JSON, panel bindings and nested records | Preserve exactly in the corresponding paths under `/data` |
| Pending report attachment bytes | Preserve with their report records |
| `secrets/` and legacy `.token.dpapi` | Keep on Windows; use the separate sealed-variable handoff |
| `launcher/`, `logs/` and temporary write files | Exclude from the cloud application-state import |
| `versions/`, `current.json` | Exclude from the first Linux import; install the verified Linux release afresh |
| `updater.lock`, `runner-status.json`, `stop-request.json` | Exclude; these identify processes on the previous host |
| `blocked-releases.json` | Review separately; retain genuine rejected-release hashes without copying platform-specific installation failures blindly |
| Unknown files or symlinks | Stop and review the inventory before import |

Carry out any later reconciliation in this order:

1. Disable the existing Windows autostart shortcut `Pet Crackers Bot.lnk` by preserving it outside the Startup folder. **`STOP-WINDOWS.bat` alone leaves autostart enabled.** Preserve the token and launcher files, stop the managed Windows launcher, and verify that both launcher and bot child have exited.
2. Before altering cloud state, stop the cloud writer and retain separate, consistent backups of both runtime directories. Never copy a directory while its bot is still writing.
3. Inventory the Windows feature snapshot and compare it with current cloud bindings, records and authoritative Discord resources. Resolve active reservations, consumed forms, saved draws and moderation ownership individually; an old snapshot must not replay completed actions or replace newer decisions.
4. Import only the reviewed reconciled feature state to the existing volume, preserving pending attachment bytes and exact relative paths. For `PET_CRACKERS_DATA_DIR=/data`, root files belong directly beneath `/data`. Do not replace the live tree wholesale with the Windows directory.
5. Verify the guild binding, panel/role IDs and required records privately. Keep corrupt or ambiguous records intact for diagnosis; do not reset them to force setup.
6. Restart exactly one normal cloud worker using the configured token, verify its expected release and actual interactions, and check the reconciled records. Keep Windows autostart disabled afterwards.

**Normal cloud activation is complete; private-state recovery and full interaction verification remain open.** The user's computer and old private records have not been accessed or migrated. The token handoff already works and does not need repeating.

## Ongoing updates, health and rollback

Normal bot releases continue to use the current immutable bundle and `latest.json` process. The worker polls about every three minutes, prepares the new release while its child stays active, then performs the existing readiness-gated handover. The image is redeployed for launcher or Node/base changes; routine UI and feature changes do not need a Railway redeploy. Keep the persistent volume attached to the same worker throughout.

Railway's process/deployment state alone is not proof of a Discord login. There is no HTTP endpoint in this image. Railway HTTP healthchecks also run at deployment time rather than continuously, and do not remove the volume-backed redeploy interruption. Confirm actual connection through the launcher's safe status projection and the administrator-only `/server-status` view. Do not publish raw runner files, process identifiers or private feature records. [Healthchecks](https://docs.railway.com/deployments/healthchecks)

Use volume backups only after reviewing the account's backup settings and cost. A generic worker volume does not automatically receive a backup schedule. A backup can restore local files, but restoring older state does not undo actions already applied to Discord: old snapshots can lose deduplication and ownership records. Stop the writer and review that divergence before any restore. [Railway backups](https://docs.railway.com/volumes/backups)

For rollback to Windows, first stop the Railway deployment and verify it is stopped. If the cloud bot processed new activity, take a final consistent cloud state snapshot and preserve those newer records; restarting the old Windows snapshot as-is can lose actions and recovery data. Reconcile/import the current feature state, then start the single Windows launcher with its preserved local token. Re-enable its autostart only after the cloud worker remains stopped. Do not run both hosts during a rollback.

## Validation completed and remaining

Completed locally: the new lock regression was reproduced against the old implementation; seven focused lock tests and fourteen existing updater lifecycle tests pass after the change. These cover persistent PID collisions, ephemeral locking, active-instance rejection, ownership-safe release, invalid paths, symlink rejection, environment configuration and sanitized CLI errors. The official image tag/digest and Railway contracts above were retrieved through Firecrawl.

**Railway preparation performed on 8 December:** authenticated project inventory; initial trial-expired refusal; user-selected Free; creation and read-back of one private project, one production service and one 500 MB volume; six non-secret runtime variables; Dockerfile selection; one permitted instance with 0.5 GB RAM and 1 vCPU; Serverless enabled; 15-second drain and zero requested overlap. The subsequent authorized code-only deployment completed successfully as recorded above. No public domain or TCP proxy exists.

The pinned Docker image was built successfully by GitHub's Linux runner on 8 December. Its first network-disabled, tokenless start returned the expected exit code 78; the initial log-marker check then exposed a missing runner utility and was changed to use the Node.js already installed by CI. The corrected workflow verifies both exit status and the fixed `TOKEN_MISSING` marker. This is an image/startup gate, not a live Discord or Railway load test.

**Still not performed:** recovery/reconciliation of old Windows state, independent confirmation of sealed-variable status, observed Windows shutdown, real button/form acceptance checks, or live automatic-update adoption. Docker, Podman and image-inspection CLIs remain absent from the local workspace. Normal mode and update polling are enabled on the existing worker, with a fresh observed gateway login and no pending staged changes. Resolve observed feature conflicts and verify actual interactions; a healthy deployment alone does not establish that every workflow is usable.
