---
name: token-usage
description: Inspect local Antigravity token usage across chats, models, caching efficiency, and thinking tokens using the local read-only Token Usage MCP server and interactive dashboard.
---

# Token Usage

Use the `token-usage_token-usage` MCP server tools to inspect the user's local Antigravity token usage:

- **`open_token_dashboard`**: Opens the interactive Token Usage Dashboard in the side pane (or updates it if already open), including API-equivalent value & prompt-cache savings estimates and the 1-click Share Card / Antigravity Wrapped PNG generator. Accepts optional `range`, `project`, `conversationId`, `model`, `sessionType`, and `includeLegacy` filters.
- **`get_token_usage_summary`**: Returns a concise text + structured summary (including estimated API-equivalent value, prompt-cache savings, top projects, and top models) for quick questions in chat (e.g., "which project used the most tokens?", "how many tokens did I use in the last 7 days?").

All scanning is strictly local and read-only (`~/.gemini/antigravity` and `~/.gemini/antigravity-cli`). Exact counts come from SQLite `conversations/*.db` with automatic fallback to `brain/*/logs/transcript.jsonl`, plus optional calibrated estimates for encrypted pre-June-2026 `.pb` chats from `conversation_summaries.db`.
