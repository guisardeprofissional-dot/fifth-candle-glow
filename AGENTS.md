<!-- LOVABLE:BEGIN -->
> [!IMPORTANT]
> This project is connected to [Lovable](https://lovable.dev). Avoid rewriting
> published git history — force pushing, or rebasing/amending/squashing commits
> that are already pushed — as it rewrites history on Lovable's side and the
> user will likely lose their project history.
>
> Commits you push to the connected branch sync back to Lovable and show up in
> the editor, so keep the branch in a working state.

## What Lovable manages

Rules outside this block are the project's own. Change the pieces below in
Lovable, not by hand. With the [Lovable MCP](https://mcp.lovable.dev)
connected, `send_message` asks Lovable to do it; otherwise ask the user to
use the editor.

- **Database.** Do not add or edit `supabase/migrations/` or `drizzle/`.
  Ask Lovable to change the schema.
- **Generated files.** Do not edit a file whose header says it is automatically
  generated.
- **AI gateway.** Keep model calls on Lovable's gateway, and keep
  `LOVABLE_API_KEY` out of browser code.
- **Connectors.** Lovable provides native connectors. `list_connectors` shows
  which are enabled; `add_connector` only returns the dashboard link. When a
  connector is enabled, calls go through the connector gateway and need
  `LOVABLE_API_KEY`. When Lovable does not provide one, users can bring their
  own key and store it in Secrets.
- **Secrets.** Lovable manages them. Do not put secret values in the repo.
<!-- LOVABLE:END -->
# AGENTS
- Orbit Trader source updates are merged into src/orbit (ts-nocheck), retaining explicit start/pause and timeframe-aligned Pocket cycles; Express API runs via src/lib/express-shim.server.ts. Why: preserve source capabilities without regressing the Lovable runtime or existing operational rules.
- Chart analysis calls the Lovable AI Gateway (google/gemini-3.8-flash, chat-completions streaming) from src/lib/ai-vision.server.ts, with no other provider fallback. Why: user chose built-in AI over their own Gemini key; keeps ported call sites.
- Live Avalon arrow reads use a compact decision schema, supported LOW thinking and a 12-second provider deadline on the existing model, returning complete JSON before trailing stream metadata; all chart requests enforce client deadlines, quota backoff and expired-target rejection. Why: stalled or outdated reads must not block fresh scans or submit late entries.
- Extension schedules are persisted with a Chrome alarm and a timer; execution success requires observed broker balance debit. Why: MV3 suspension and synthetic clicks must not create false execution reports.
- The broker executor supports DOM and calibrated Avalon canvas controls; bridge injection is limited to app origins and cancellation invalidates waiting executions. Why: support both brokers without unrelated sites submitting orders or paused schedules firing.
- Chart reads pass every supplied image through one provider request and discard results from an invalidated operation generation. Why: preserve Avalon zoom detail and prevent stale analysis after pause or broker changes.
- Nova opção calibration is independent of trade-button calibration, persisted in Chrome storage and valid only at its recorded viewport size; window-capture gesture handling precedes broker document handlers, and successful recalibration clears the previous attempt latch; result visibility still gates a single coordinate click. Why: avoid guessed coordinates and premature or duplicated clicks.
- Pocket M15 uses wall-clock quarter-hour slots and a first-minute previous-candle observation journal, persisted alongside the existing browser operational state; no forced V5 entry or descriptive second read runs on this path. Why: preserve M1/M5 and Avalon while preventing duplicate or stale M15 events after reload and distinguishing unavailable images from no event.
