# One-time support portal delivery repair (2026-12-09)

The user explicitly requests **actually posting** the existing three-dropdown Support/Team panel to Discord. Existing bot v2026.12.09.6 was running but its successful gateway connection alone did not establish that the panel was posted.

The one-time repost module previously required the saved applications panel to have completed exactly the newest UI version before establishing its own delivery receipt. When that separate in-place UI upgrade was blocked or pending, an otherwise valid, saved, bot-owned application panel could never be reposted. Version 2026.12.09.7 removes this version-only prerequisite for the explicit authorized repost. It retains the strict guild, channel, old message ID, bot ownership, known component set, one-time nonce, uncertain Discord POST recovery, and durable binding guards. It continues to avoid duplicate posts and never deletes private records.

After the new message is successfully bound as the applications panel, the reposter also attempts to persist the new message ID as a secondary source in the existing support index. Failure to modify that optional support index does not cause a second post: the regular support provisioner will safely retry the same exact bound reference.

A focused test demonstrates delivery with a valid older application panel version and confirms the second invocation is idempotent.
