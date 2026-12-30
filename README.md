# Antigravity Token Usage Plugin

A **100% local, read-only** MCP App plugin for [Google Antigravity](https://antigravity.google) that scans your local chat history and renders a live interactive **Token Usage Dashboard** directly inside Antigravity's left sidebar and side pane.

- **Offline by default** — zero background network requests, never uploads data, never touches credentials or auth tokens. (Includes an optional, manual **Check Updates** button that only contacts GitHub Releases if you click it.)
- **Zero `npm install` needed** — ships with pre-bundled `dist/server.mjs` and `dist/app.html` (only requires Node.js `>= 22.5` for built-in `node:sqlite`).
- **Strictly read-only** — opens local SQLite databases with `{ readOnly: true }` and never decrypts or modifies any Antigravity files.

---

## Features

- **Left Sidebar & Side Pane App:** Adds a **Token Usage** entry to Antigravity's left sidebar (`global`) and side pane **`+`** menu (`aux_pane`).
- **Live Refresh:** Click **Refresh Live** inside the dashboard at any time to re-scan your latest conversations on demand.
- **Opt-In Update Checker:** Click **Check Updates** in the dashboard header to check GitHub Releases for a newer version and copy the one-line update command (zero background polling).
- **Exact Deduplicated Metrics:** Reads per-call `input_tokens`, `cache_read_tokens`, `output_tokens`, and **thinking vs. visible output** tokens from `conversations/*.db`, automatically deduplicating forked sessions by API response ID so usage is never double-counted.
- **Automatic `transcript.jsonl` Fallback:** If a session has no `.db` file (or if Antigravity changes its internal `.db` schema in a future release), the scanner automatically falls back to plain-text `brain/<id>/.system_generated/logs/transcript.jsonl`.
- **Legacy Encrypted `.pb` Chat Estimates (Optional Toggle):** Pre-June-2026 `.pb` files are encrypted and never decrypted; the plugin reads only their public titles, dates, and step counts from `conversation_summaries.db` to offer an optional, clearly badged (`Est.`) calibrated estimate that can be toggled on or off anytime.
- **Project & Conversation Analytics:** Dedicated **Usage by Project** leaderboard ranked by total tokens (attributing subagents to their parent project), a **Project** filter dropdown, and one-click **Focus** on any individual conversation to cross-filter every chart and KPI.
- **Interactive Cross-Filtering & Export:**
  - Filter by project, individual conversation, time range, session type (Main Chats vs. Subagents), model, or click any bar in the Monthly / Daily timeline.
  - Searchable, sortable Conversations Explorer with per-session detail modal.
  - One-click **Export CSV** for the active filter view.
  - Native Antigravity light/dark theme sync via `@modelcontextprotocol/ext-apps`.

---

## Requirements

- **Node.js `>= 22.5.0`** (uses Node's built-in `node:sqlite` module — no native addons or compilation needed).
- **Google Antigravity** (desktop app or CLI).

---

## Installation

### macOS / Linux

```bash
git clone https://github.com/tawfeekkamel/antigravity-token-usage.git ~/.gemini/config/plugins/token-usage
```

### Windows (PowerShell)

```powershell
git clone https://github.com/tawfeekkamel/antigravity-token-usage.git "$env:USERPROFILE\.gemini\config\plugins\token-usage"
```

*(Alternatively, clone anywhere and run `agy plugin install ./antigravity-token-usage`.)*

Antigravity automatically discovers plugins in `~/.gemini/config/plugins/`. If the sidebar or **Plugins** page hasn't picked up the new folder yet, refresh the UI or restart Antigravity.

---

## Updating to a New Version

Click **Check Updates** inside the dashboard header (or watch Releases on GitHub) to see when a new version is out, then pull the latest bundle:

### macOS / Linux

```bash
git -C ~/.gemini/config/plugins/token-usage pull
```

### Windows (PowerShell)

```powershell
git -C "$env:USERPROFILE\.gemini\config\plugins\token-usage" pull
```

- **UI updates (`dist/app.html`)** apply immediately the next time you close and reopen the **Token Usage** tab.
- **Server updates (`dist/server.mjs`)** apply after restarting `token-usage_token-usage` in **MCP Servers** settings (or restarting Antigravity).

---

## Usage

- **Sidebar:** Click **Token Usage** in the left sidebar for the full-page dashboard.
- **Side Pane:** Open **Token Usage** from the side pane **`+`** menu alongside any chat.
- **In Chat:** Ask the agent:
  - *"Open my Token Usage dashboard"*
  - *"How many tokens have I used in the last 7 days?"*
  - *"Which model and conversations used the most tokens?"*

---

## MCP Tools Exposed

| Tool | Visibility | Description |
| :--- | :--- | :--- |
| `open_token_dashboard` | Model + App (`global` & `aux_pane`) | Scans local logs and opens/updates the interactive dashboard UI. |
| `refresh_token_usage` | App-only | Called by the dashboard's **Refresh Live** button to re-scan disk. |
| `check_for_updates` | App-only | Opt-in check against GitHub Releases when you click **Check Updates**. |
| `get_token_usage_summary` | Model | Returns concise token usage totals & top models directly in chat. |

---

## Data Sources Scanned (Read-Only)

All scanning is strictly local under your own user home directory (`os.homedir()`):

1. `~/.gemini/antigravity/conversations/*.db` & `~/.gemini/antigravity-cli/conversations/*.db` (exact usage + thinking tokens)
2. `~/.gemini/antigravity/brain/<id>/.system_generated/logs/transcript.jsonl` (automatic plain-text fallback)
3. `~/.gemini/antigravity/conversation_summaries.db` (titles, parent/subagent metadata, and optional legacy `.pb` step-count estimates)

---

## Building from Source

If you modify `src/app.js`, `src/template.html`, `scanner.mjs`, or `server.mjs`, rebuild the zero-install bundles in `dist/`:

```bash
npm install
npm run build
```

---

## License

[MIT](LICENSE)
