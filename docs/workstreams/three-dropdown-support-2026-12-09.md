# Pet Crackers three-dropdown Support & Team portal (2026-12-09)

Owner request: repost the visible Discord #support panel with **three** dropdowns, including a new **Join the Team** selector.

- Menu 1: Support Options, including general support, giveaway questions and appeals.
- Menu 2: Ingame Options, including serious bugs and in-game appeals.
- Menu 3: **Join the Team**, containing Content Creator, Discord Moderator, Ingame Moderator, Helper and Game Tester, each with a matching emoji.
- Team selections create ordinary **private, staff-reviewed support tickets** with form fields and screenshots handled only in the private channel. They never assign moderation roles or impersonate an approved application. Existing Tester/Creator application buttons and their approval flows remain intact.
- Existing support, private application, and AI controls keep their own bound handlers.
- Since the user explicitly requested another post, a dedicated one-time sender publishes the fully rendered new portal to the *saved guild's saved support channel*, with a durable nonce and recovery after an uncertain Discord POST. It replaces the existing application panel binding with the newly confirmed message ID only once. The previous bot-owned panel is edited to a link **after** the new binding is saved; it is not deleted. The action never resets or deletes tickets, files, role records, other panels or private data.
- The previous exact 3- and 6-control versions of the team panel are supported for safe migration. It does not adopt arbitrary bot messages or guess destinations by name.
- Release target: 2026.12.09.6.
