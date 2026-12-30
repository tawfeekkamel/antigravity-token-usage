---
name: token-usage
description: Inspect local Antigravity token usage across chats, models, caching efficiency, and thinking tokens using the local read-only Token Usage MCP server and interactive dashboard.
---

# Token Usage

Use the `token-usage_token-usage` MCP server tools to inspect the user's local Antigravity token usage:

- **`open_token_dashboard`**: Opens the interactive Token Usage Dashboard in the side pane (or updates it if already open). Use this when the user asks to open, view, or explore the token dashboard or charts.
- **`get_token_usage_summary`**: Returns a concise text + structured summary for quick questions in chat (e.g., "how many tokens did I use in the last 7 days?", "which model used the most tokens?", "what's my cache hit rate?").

All scanning is strictly local and read-only (`~/.gemini/antigravity` and `~/.gemini/antigravity-cli`). Exact counts come from SQLite `conversations/*.db` with automatic fallback to `brain/*/logs/transcript.jsonl`, plus optional calibrated estimates for encrypted pre-June-2026 `.pb` chats from `conversation_summaries.db`.
