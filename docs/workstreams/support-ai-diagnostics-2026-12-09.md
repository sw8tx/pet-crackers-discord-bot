# Support AI 429 diagnostics repair – 2026-12-09

The Discord Support Desk was operational, but a member saw the generic "AI requests are temporarily limited" reply on widely separated attempts. Previously all HTTP 429 responses from the OpenAI API were treated as a temporary rate limit, even if the API was rejecting a request because of exhausted credits or a spend or usage cap.

Version 2026.12.09.10 now:
- Parses **only a bounded error JSON** from the trusted OpenAI Responses endpoint. No raw provider error, credentials, content, user IDs, billing details or prompt are logged or shown.
- Distinguishes credit_balance_exhausted, generic insufficient_quota, organization/project/key spend caps, organization usage cap, genuine upstream rates, unknown 429, authentication failure, and local 3-request/5-minute cooldown.
- Shows an actionable, appropriate Discord ephemeral message instead of misleading every 429 as temporary.
- Avoids consuming the member's local AI-request allowance for unsuccessful provider/configuration/billing requests. Counts actual successful calls and upstream rate-limit attempts; keeps the global rate guard and one concurrent request/member.
- Preserves opt-in request privacy: only the typed question is sent, with store:false. No new API key is created, rotated or logged, and no billing limits or paid purchases are modified.

The existing Railway OPENAI_API_KEY service variable alone does not prove a usable API credit balance. The server owner must check the intended organization's billing and ChatGPT benefit activation independently.

Source tests use synthetic error responses only and never call OpenAI with live credentials.
