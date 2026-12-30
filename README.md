<div align="center">

<img src="assets/logo.svg" alt="Antigravity Token Usage — Prism Hex-Token Logo" width="96" height="96" />

# Antigravity Token Usage

**A 100% local, read-only token analytics dashboard built natively for [Google Antigravity](https://antigravity.google).**

Inspect exact deduplicated token usage, **API-equivalent value & prompt-cache savings**, **1-click Share Cards / Antigravity Wrapped**, cache hit efficiency, thinking vs. visible output, subagent overhead, and project/conversation spend directly inside Antigravity's left sidebar and side pane — styled in **Stellar Glass** with **three switchable themes**.

[![Local & Read-Only](https://img.shields.io/badge/privacy-100%25_local_%26_read--only-34D399?style=flat-square&labelColor=0B0E14)](#privacy--architecture)
[![Node.js 22.5+](https://img.shields.io/badge/node-%3E%3D22.5.0-38BDF8?style=flat-square&labelColor=0B0E14)](#requirements)
[![Zero Install](https://img.shields.io/badge/setup-zero_npm_install-A78BFA?style=flat-square&labelColor=0B0E14)](#installation)
[![License: MIT](https://img.shields.io/badge/license-MIT-F472B6?style=flat-square&labelColor=0B0E14)](LICENSE)

<br />

<img src="assets/screenshots/detailed-dark.png" alt="Antigravity Token Usage — Full Detailed Stellar Glass Dashboard" width="100%" />

</div>

---

## Three Switchable Themes

Switch instantaneously between three tailored views right from the dashboard header — your active theme and chart preferences persist automatically across sessions without re-scanning disk.

### 1. Simple — Calm Daily Glance
Four spacious KPI cards with a compact **Orbital Cache-Hit Dial**, a sleek **Est. API-equiv. Value & Cache Savings** strip, one uncluttered usage timeline, and quick-glance **Top Projects** & **Recent High-Usage Chats** with one-click **Focus**.

<p align="center">
  <img src="assets/screenshots/simple-dark.png" alt="Simple Theme — Glanceable Overview" width="100%" />
</p>

### 2. Customizable — Live Chart & Widget Builder
Open the collapsible **Customize Charts** panel to toggle any widget (`KPI Summary`, `API Value & Savings`, `Usage Timeline`, `Token Composition`, `Thinking Share`, `Usage by Project`, `Usage by Model`, `Conversations Explorer`), pick layout density (`Balanced 2-Col` / `Compact Grid`), and swap chart styles live:
- **Usage Timeline:** `Stacked Bar` · `Smooth Area` · `Multi-Line` · `Heatmap`
- **Token Composition:** `Orbital Dial` · `Donut Ring` · `Treemap` · `Stacked Strip`
- **Project & Model Breakdowns:** `Ranked Bars` · `Table View`

<p align="center">
  <img src="assets/screenshots/customizable-dark.png" alt="Customizable Theme — Live Customize Charts Panel" width="100%" />
</p>

### 3. Full Detailed — Power-User Telemetry Workbench (Dark & Light Sync)
All global cross-filters, `Monthly`/`Daily` timeline modes (`All Tokens`, `Uncached + Out`, `Calls`), **Orbital Cache-Hit Dial**, side-by-side Project & Model leaderboards, and the searchable, sortable **Conversations Explorer** with per-session detail modals. Automatically syncs with Antigravity's **Dark** and **Light** host themes via `@modelcontextprotocol/ext-apps`.

<p align="center">
  <img src="assets/screenshots/detailed-light.png" alt="Full Detailed Theme — Native Light Mode Adaptation" width="100%" />
</p>

---

## Key Capabilities

- **Offline API-Equivalent Value & Prompt-Cache Savings:** Computes estimated public-API value (`Est. API-equiv.`) and dollars saved by prompt caching across Gemini, Claude, OpenAI, and fallback/legacy models using a built-in offline rate table (`pricing.mjs`) — with a **Pricing Table & Overrides** modal to inspect assumptions, toggle fallback rates, or set custom local $/1M rates. *(For comparison only — does not reflect actual Antigravity subscription billing.)*
- **1-Click Share Card & "Antigravity Wrapped":** Click **Share Card** in the header (available on all three themes) to render crisp 2× PNG cards (`1200×675` Landscape or `1080×1080` Square, `Stellar Dark` or `Stellar Light`) purely client-side on HTML5 `<canvas>`. Switch between your **Active View** and **Year Wrapped** (longest streak, peak day, subagent share, and developer archetype badge), with **Privacy Mode ON by default** (hiding project & chat names), **Download PNG**, **Copy Image**, and **Copy Text Post**.
- **Native Sidebar & Side Pane App:** Adds a **Token Usage** entry to Antigravity's left sidebar (`global`) and side pane **`+`** menu (`aux_pane`), scaling smoothly from full-page analytics down to narrow side panes.
- **Exact Deduplicated Telemetry:** Reads per-call `input_tokens`, `cache_read_tokens`, `output_tokens`, and **thinking vs. visible output** tokens from `conversations/*.db`, deduplicating forked sessions by API response ID so usage is never double-counted.
- **Automatic `transcript.jsonl` Fallback:** If a session has no `.db` file (or if Antigravity changes its internal `.db` schema), the scanner falls back automatically to plain-text `brain/<id>/.system_generated/logs/transcript.jsonl`.
- **Optional Legacy `.pb` Estimates:** Pre-June-2026 `.pb` files are encrypted and never decrypted; the plugin reads only their public titles, dates, and step counts from `conversation_summaries.db` to offer an optional, clearly badged (`Est.`) calibrated estimate that can be toggled on or off anytime.
- **Interactive Cross-Filtering & CSV Export:** Filter by project, individual conversation (`Focus`), time range, session type (`Main` vs. `Subagents`), model, or click any period in the timeline—then export the active view (including `est_api_cost_usd` and `est_cache_savings_usd`) to CSV in one click.
- **Live Refresh & Opt-In Updates:** Click **Refresh Live** to re-scan on demand, or click **Check Updates → Update Now** to pull the latest release via `git pull --ff-only` or a SHA-256-verified GitHub Release bundle (zero background polling).

---

## Privacy & Zero-Overhead Architecture

Designed to stay **100% local, private, and featherweight** inside your editor:

| Principle | Implementation |
| :--- | :--- |
| **Offline by default** | Zero external CDN scripts, zero Google Fonts requests, zero pricing API fetches, zero telemetry uploads, and zero image hosting (Share Cards render 100% locally via HTML5 `<canvas>`). Only contacts GitHub if you explicitly click **Check Updates**. |
| **Privacy-by-default sharing** | Share Cards and Copy Text Posts hide project names, chat titles, and paths by default until you explicitly uncheck **Hide project & chat names**. |
| **Strictly read-only on chats** | Opens local SQLite databases with `{ readOnly: true }` and never modifies or decrypts Antigravity chat files. |
| **Zero runtime dependencies** | Ships pre-bundled (`dist/server.mjs` + `dist/app.html`) using Node's built-in `node:sqlite` — no `npm install` needed to run. |
| **Zero-GPU-overhead Stellar Glass** | Achieves frosted obsidian-glass depth using static translucent gradients, specular `1px` highlights, and static radial starfields — **zero `backdrop-filter` blur repaints** and **zero idle CSS animations**. |
| **Lazy view & widget rendering** | Switching themes or toggling widgets skips DOM/SVG work for hidden views, aggregates metrics in a single pass, and reuses the in-memory snapshot without re-scanning disk. |

---

## Requirements

- **Node.js `>= 22.5.0`** (uses built-in `node:sqlite` — no native addons or compilation required).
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
2. When a newer release is found, click **Update Now** — the plugin updates itself automatically via `git pull --ff-only` (for git installs) or a single SHA-256-verified GitHub Release bundle asset (for zip installs).
3. Close and reopen the **Token Usage** tab (or restart `token-usage_token-usage` in **MCP Servers** settings) to load the new version.

---

## Usage

- **Left Sidebar:** Click **Token Usage** for the full-page dashboard.
- **Side Pane:** Open **Token Usage** from the side pane **`+`** menu alongside any chat.
- **In Chat:** Ask your agent:
  - *"Open my Token Usage dashboard"*
  - *"How many tokens have I used in the last 7 days?"*
  - *"Which project and model used the most tokens?"*

---

## MCP Tools Exposed

| Tool | Visibility | Description |
| :--- | :--- | :--- |
| `open_token_dashboard` | Model + App (`global` & `aux_pane`) | Scans local logs and opens/updates the interactive dashboard UI. |
| `refresh_token_usage` | App-only | Triggered by **Refresh Live** to re-scan local logs on demand. |
| `check_for_updates` | App-only | Opt-in check against GitHub Releases when you click **Check Updates**. |
| `install_update` | App-only | Downloads and installs the latest release when you click **Update Now**. |
| `get_token_usage_summary` | Model | Returns concise token usage totals and top models directly in chat. |

---

## Data Sources Scanned (Read-Only)

All scanning is strictly local under your user home directory (`os.homedir()`):

1. `~/.gemini/antigravity/conversations/*.db` & `~/.gemini/antigravity-cli/conversations/*.db` *(exact usage + thinking tokens)*
2. `~/.gemini/antigravity/brain/<id>/.system_generated/logs/transcript.jsonl` *(automatic plain-text fallback)*
3. `~/.gemini/antigravity/conversation_summaries.db` *(titles, parent/subagent metadata, and optional legacy `.pb` step-count estimates)*

---

## Building from Source

If you modify `pricing.mjs`, `src/app.js`, `src/share-card.js`, `src/template.html`, `scanner.mjs`, `server.mjs`, or `assets/logo.svg`, rebuild the zero-install bundles in `dist/` and `release/`:

```bash
npm install
npm run build
```

---

## License

[MIT](LICENSE)
