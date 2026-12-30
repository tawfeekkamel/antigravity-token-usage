# Antigravity Token Usage Plugin

A **100% local, read-only** MCP App plugin for [Google Antigravity](https://antigravity.google) that scans your local chat history and renders a live interactive **Token Usage Dashboard** directly inside Antigravity's left sidebar and side pane.

- **Offline by default** — zero background network requests, never uploads data, never touches credentials or auth tokens. (Includes an optional, manual **Check Updates → Update Now** flow that only contacts GitHub if you click it.)
- **Zero `npm install` needed** — ships with pre-bundled `dist/server.mjs` and `dist/app.html` (only requires Node.js `>= 22.5` for built-in `node:sqlite`).
- **Strictly read-only on your chats** — opens local SQLite databases with `{ readOnly: true }` and never decrypts or modifies any Antigravity chat files. (Only writes to its own plugin directory when you explicitly click **Update Now**.)

---

## Features

- **Left Sidebar & Side Pane App:** Adds a **Token Usage** entry to Antigravity's left sidebar (`global`) and side pane **`+`** menu (`aux_pane`).
- **Live Refresh:** Click **Refresh Live** inside the dashboard at any time to re-scan your latest conversations on demand.
- **One-Click In-App Updates:** Click **Check Updates** in the dashboard header—if a newer GitHub Release exists, click **Update Now** to download and install it automatically (uses `git pull --ff-only` for git installs, or a single SHA-256-verified GitHub Release bundle asset for non-git installs; zero background polling).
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

### Manual Zip Download (No Git Required)

Download the latest `antigravity-token-usage-v*.zip` from [GitHub Releases](https://github.com/tawfeekkamel/antigravity-token-usage/releases/latest) and extract it to `~/.gemini/config/plugins/token-usage` (or `%USERPROFILE%\.gemini\config\plugins\token-usage` on Windows).

*(Alternatively, clone anywhere and run `agy plugin install ./antigravity-token-usage`.)*

Antigravity automatically discovers plugins in `~/.gemini/config/plugins/`. If the sidebar or **Plugins** page hasn't picked up the new folder yet, refresh the UI or restart Antigravity.

---

## Updating to a New Version

1. Open **Token Usage** in Antigravity and click **Check Updates** in the top-right header.
2. When a newer release is found, click **Update Now**—the plugin updates itself automatically (via `git pull --ff-only` if installed with git, or a single SHA-256-verified GitHub Release bundle asset if not) and notifies you with a 3-second countdown before hot-reloading the server automatically (no manual MCP server restart needed).
3. If the update also changed the dashboard UI, reopen the **Token Usage** tab to render the updated layout.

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
| `install_update` | App-only | Downloads and installs the latest release into the plugin folder when you click **Update Now**. |
| `reload_plugin` | App-only | Hot-reloads the updated server module from disk without dropping the active MCP connection. |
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
