import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { scanTokenUsage, summarizeUsage } from './scanner.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_VERSION = '1.1.0';
const REPO_SLUG = 'tawfeekkamel/antigravity-token-usage';
const APP_URI = 'ui://token-usage/dashboard.html';
const APP_HTML_PATH =
  process.env.TOKEN_USAGE_APP_HTML ||
  (fs.existsSync(path.join(__dirname, 'app.html'))
    ? path.join(__dirname, 'app.html')
    : path.join(__dirname, 'dist', 'app.html'));

function compareSemver(a, b) {
  const pa = String(a || '').replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b || '').replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
  }
  return 0;
}

const server = new McpServer(
  { name: 'token-usage', version: APP_VERSION },
  { capabilities: { resources: {}, tools: {} } }
);

// 1. Register the self-contained MCP App HTML resource
server.registerResource(
  'token-usage-dashboard',
  APP_URI,
  {
    title: 'Token Usage Dashboard',
    description: 'Interactive local Antigravity token usage dashboard',
    mimeType: 'text/html;profile=mcp-app',
    _meta: {
      ui: {
        prefersBorder: false,
      },
    },
  },
  async () => {
    const html = fs.existsSync(APP_HTML_PATH)
      ? fs.readFileSync(APP_HTML_PATH, 'utf8')
      : '<!doctype html><html><body><p>Dashboard bundle missing. Run npm run build.</p></body></html>';
    return {
      contents: [
        {
          uri: APP_URI,
          mimeType: 'text/html;profile=mcp-app',
          text: html,
        },
      ],
    };
  }
);

// 2. Primary Dashboard tool (global sidebar + aux_pane + model callable)
server.registerTool(
  'open_token_dashboard',
  {
    title: 'Token Usage',
    description:
      'Opens the live local Token Usage Dashboard scanning Antigravity SQLite conversation DBs, transcripts, and legacy .pb summaries.',
    inputSchema: {
      range: z
        .enum(['all', '2026-H2', 'legacy', '30d', '7d'])
        .optional()
        .describe('Initial time window filter'),
      includeLegacy: z
        .boolean()
        .optional()
        .describe('Include calibrated estimates for pre-June-2026 encrypted .pb chats'),
      sessionType: z
        .enum(['all', 'main', 'sub'])
        .optional()
        .describe('Filter to main chats, subagents, or all'),
      model: z.string().optional().describe('Optional initial model filter'),
      project: z.string().optional().describe('Optional initial project/workspace name filter'),
      conversationId: z
        .string()
        .optional()
        .describe('Optional initial conversation ID to focus the dashboard on'),
    },
    _meta: {
      ui: {
        resourceUri: APP_URI,
      },
      'com.google.antigravity/ui': {
        entrypoints: [
          { type: 'aux_pane', title: 'Token Usage', hideFloatingComposer: true },
          { type: 'global', title: 'Token Usage' },
        ],
      },
    },
  },
  async (args = {}) => {
    const data = scanTokenUsage();
    const summary = summarizeUsage(data, {
      days: args.range === '7d' ? 7 : args.range === '30d' ? 30 : undefined,
      includeLegacy: args.includeLegacy !== false,
      sessionType: args.sessionType || 'all',
      model: args.model,
      project: args.project,
      conversationId: args.conversationId,
    });
    return {
      content: [{ type: 'text', text: summary.text }],
      structuredContent: {
        ...data,
        version: APP_VERSION,
        repoUrl: `https://github.com/${REPO_SLUG}`,
        initialFilters: {
          range: args.range || 'all',
          includeLegacy: args.includeLegacy !== false,
          sessionType: args.sessionType || 'all',
          model: args.model || 'all',
          project: args.project || 'all',
          conversationId: args.conversationId || null,
        },
      },
    };
  }
);

// 3. App-only live refresh tool (hidden from the model; called by the UI Refresh button)
server.registerTool(
  'refresh_token_usage',
  {
    title: 'Refresh Token Usage',
    description: 'Re-scans local Antigravity conversation databases and transcripts live.',
    inputSchema: {},
    _meta: {
      ui: {
        visibility: ['app'],
      },
    },
  },
  async () => {
    const data = scanTokenUsage();
    return {
      content: [{ type: 'text', text: `Refreshed at ${data.generatedAt}` }],
      structuredContent: {
        ...data,
        version: APP_VERSION,
        repoUrl: `https://github.com/${REPO_SLUG}`,
      },
    };
  }
);

// 3b. App-only opt-in update check (only runs when user explicitly clicks "Check Updates")
server.registerTool(
  'check_for_updates',
  {
    title: 'Check for Updates',
    description: 'Opt-in check against GitHub Releases to see if a newer plugin version is available.',
    inputSchema: {},
    _meta: {
      ui: {
        visibility: ['app'],
      },
    },
  },
  async () => {
    const releasesUrl = `https://github.com/${REPO_SLUG}/releases`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6000);
    try {
      const res = await fetch(`https://api.github.com/repos/${REPO_SLUG}/releases/latest`, {
        headers: {
          Accept: 'application/vnd.github+json',
          'User-Agent': `antigravity-token-usage/${APP_VERSION}`,
        },
        signal: controller.signal,
      });
      if (res.status === 404) {
        return {
          content: [{ type: 'text', text: `No published GitHub releases yet (running v${APP_VERSION}).` }],
          structuredContent: {
            currentVersion: APP_VERSION,
            latestVersion: APP_VERSION,
            updateAvailable: false,
            releaseUrl: releasesUrl,
            releaseNotes: '',
            message: `Up to date (v${APP_VERSION})`,
          },
        };
      }
      if (!res.ok) {
        throw new Error(`GitHub API returned HTTP ${res.status}`);
      }
      const rel = await res.json();
      const latestVersion = String(rel.tag_name || APP_VERSION).replace(/^v/i, '');
      const updateAvailable = compareSemver(latestVersion, APP_VERSION) > 0;
      return {
        content: [
          {
            type: 'text',
            text: updateAvailable
              ? `Update available: v${latestVersion} (installed: v${APP_VERSION})`
              : `Up to date (v${APP_VERSION})`,
          },
        ],
        structuredContent: {
          currentVersion: APP_VERSION,
          latestVersion,
          updateAvailable,
          releaseUrl: rel.html_url || releasesUrl,
          releaseName: rel.name || `v${latestVersion}`,
          releaseNotes: String(rel.body || '').slice(0, 300),
          message: updateAvailable
            ? `Update available: v${latestVersion}`
            : `Up to date (v${APP_VERSION})`,
        },
      };
    } catch (err) {
      return {
        content: [{ type: 'text', text: `Update check failed: ${err?.message || err}` }],
        structuredContent: {
          currentVersion: APP_VERSION,
          updateAvailable: false,
          error: err?.message || String(err),
          releaseUrl: releasesUrl,
        },
      };
    } finally {
      clearTimeout(timer);
    }
  }
);

// 4. Text-only summary tool for quick model Q&A without opening the side pane
server.registerTool(
  'get_token_usage_summary',
  {
    title: 'Get Token Usage Summary',
    description:
      'Returns local Antigravity token usage totals and top models without opening the dashboard pane.',
    inputSchema: {
      days: z.number().int().positive().optional().describe('Limit to the last N days'),
      month: z.string().optional().describe('Limit to a specific month (YYYY-MM)'),
      model: z.string().optional().describe('Filter to a specific model ID'),
      project: z.string().optional().describe('Filter to a specific project/workspace name'),
      conversationId: z.string().optional().describe('Filter to a specific conversation ID (and its subagents)'),
      includeLegacy: z.boolean().optional().describe('Include legacy .pb estimates (default true)'),
      sessionType: z.enum(['all', 'main', 'sub']).optional().describe('Filter main vs subagents'),
    },
  },
  async (args = {}) => {
    const data = scanTokenUsage();
    const summary = summarizeUsage(data, args);
    return {
      content: [{ type: 'text', text: summary.text }],
      structuredContent: {
        generatedAt: data.generatedAt,
        meta: data.meta,
        ...summary.totals,
      },
    };
  }
);

const transport = new StdioServerTransport();
await server.connect(transport);
