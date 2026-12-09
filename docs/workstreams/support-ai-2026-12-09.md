# Pet Crackers support panel + opt-in AI

- Panel: **Support Options** and **Ingame Options** as two separate native Discord select menus, including existing General / Report / Appeal / Partnership and additional giveaway, helper, serious bug, tradeban, blacklist and game-help choices.
- Existing support desk state version stays unchanged. Panel migrates in place from the prior exact three-control component set to the new exact five-control set. Existing private tickets are not deleted or reposted.
- Ticket cards add a **Get Help from Our AI** button. Older 4-control and 7-control cards remain recognized for controlled migration.
- Button opens a private prompt modal. Only the single question the member types is sent to OpenAI using the Responses API `/v1/responses`, with `store:false` and a max-token cap. It never uploads private ticket details, attachments, username, chat history or Discord IDs.
- The member can also explicitly @mention the bot inside **their own** open, source-verified private ticket to get an automatic suggestion. Ordinary messages are not read by this feature; no privileged Message Content intent is requested.
- Fail closed on missing `OPENAI_API_KEY`; no promise of live AI when no API connection is configured. The API key must be stored as a Railway sealed service variable, never committed to public GitHub or shown in logs. The bot uses `gpt-4.1-mini` for bounded cost and 12s timeout. Messages are clearly labelled AI and never grant bans, refunds, rewards, staff approvals or game access.
- Up to three requests per user per five minutes; max 40 aggregate per five minutes, one concurrent request per user. Do not fetch account data, moderate tickets or persist AI answers in private state.
- New immutable release: 2026.12.09.4.
