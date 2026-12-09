# Visible support portal correction (2026-12-09)

The user could still see the historic **Join the Pet Crackers Team** post in the **#support** channel. The previous support update placed its two dropdowns in a *separate* Support Desk panel instead of in that visible existing application panel.

This update edits the exact existing bot-owned application message in place, preserving its Discord message ID and application controls. It adds:
- **Support Options** dropdown: general support, reports, giveaways, helper application, appeals and partnerships.
- **Ingame Options** dropdown: serious bug, tradeban appeal, blacklist appeal and game help.
- **Get Help from Our AI** button.

The application panel is migrated only from its exact known three-button legacy component set, never by message-name guessing or deleting/reposting messages. Existing application records, roles, private tickets, messages and attachments are not reset.

Support ticket handlers also accept these new controls *only* on the saved, bot-owned application message from the same bound guild/channel, with matching `applications.json` and `applications-panel.json` receipts. The support index stores this second known message ID without changing its canonical old support ID; newly created private tickets retain the original support binding. The same one-active-ticket, privacy and staff checks apply.

The OpenAI API key is never copied into GitHub. All previously implemented opt-in AI safeguards still apply. New release: 2026.12.09.5.
