# Giveaway source checks at durable boundaries — 8 December 2026

## Scope and baseline

- Own only `bot/giveaways.cjs`, its focused test file and this note. `giveaway-content.cjs` and existing component IDs remain unchanged.
- Original **45 giveaway tests passed** before this batch.
- Preserve existing record/index versions, accepted reservations, saved winners, cancellation ownership, absolute deadlines, hub-independent recovery and uncertain POST markers.

## Reproduced defects

- Channel privacy/deletion or a changed saved destination during the last bot-message fetch still allowed new Enter/End/Cancel decisions. Create also accepted a new record after privacy/deletion changed during its final fetch. Eleven of twelve action/source combinations failed before the fix; Create with an already changed root ID was already rejected.
- Known privacy changes during the final local form read or capacity scan could still commit a new Create/Cancel decision. Both local-read regressions failed.
- Changes after a durable entry/draw/cancellation write allowed the subsequent public card edit using the previous channel object. All nine action/source variants reproduced this.
- Changes after the first-send marker still allowed the POST to the earlier destination. All three source variants reproduced this.
- Crossing the entry deadline while saving that marker could publish a late entry card. A closed result also incorrectly told the host that members could enter; the status now describes its saved closed outcome.

## Corrections

- A small feature-local surface helper refreshes the channel and checks its exact saved guild/channel/bot binding, supported type, public visibility and required bot permissions. New decisions recheck after their final message read.
- Create/Cancel retain local-only native-modal queues. A synchronous check on the freshly returned SDK surface catches known permission changes during their subsequent filesystem reads, immediately before accepting a new decision.
- Public edits recheck after durable record writes. If the surface changed, preserve the saved entry/result and processing reservation; recovery later publishes that same outcome. No new authorization is needed for an already recorded draw.
- First sends recheck after their durable attempt marker and recheck the absolute deadline immediately before POST. Known unsent preflight failures may retire that attempt. Once POST started, unknown transport outcomes retain the marker and reconcile the existing card before any further send.
- No helper requires the hub panel for an already accepted record. Recovery tests remove that hub and confirm the same entries/winners, no redraw and no extra card.

## Validation and handoff

Syntax and **82 giveaway/current-authority tests passed**. This includes all original tests, 26 source/read/write variants, late-publication expiry, and unknown POST plus a later privacy change. New cases use actual persisted record/index bytes and mocked Discord boundaries; no live giveaway or server was changed.

The batch is frozen for independent Root review. Root coordinates the next release and full Windows/Linux gates.

## Shared-authority review follow-up

- Root's shared administrator helper now returns a synchronous, nonenumerable `assertCurrent()` invalidation check. Eight regressions first failed: revoking the administrator during the final message/source read or the last local capacity/form read still allowed Create, End Now or Cancel to commit.
- New administrator decisions retain their fresh authority result and invoke its synchronous check directly before their durable intent. No additional REST request is added to a local form queue. A deadline reached naturally and an already committed result continue their existing recovery without a new administrator decision.
- Four further regressions use real discord.js `ChannelUpdate`/`ChannelDelete` actions. Replacing a fetched TextChannel with a private AnnouncementChannel, or removing it from the guild cache, leaves the earlier SDK object apparently public. Create/Cancel had accepted that old object during their final local reads.
- The feature-local synchronous surface check now rejects a missing or replaced cached channel object. The preceding fresh REST read still supplies positive evidence; cache changes can only invalidate it.
- Syntax and **106 giveaway/current-authority tests passed** after this follow-up, including the eight authority cases, four real SDK source cases, modal responsiveness, natural expiry and previously committed recovery. The complete batch is frozen again for Root review. No live server action was performed.
