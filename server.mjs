import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { scanTokenUsage, summarizeUsage } from './scanner.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_URI = 'ui://token-usage/dashboard.html';
const APP_HTML_PATH =
  process.env.TOKEN_USAGE_APP_HTML ||
  (fs.existsSync(path.join(__dirname, 'app.html'))
    ? path.join(__dirname, 'app.html')
    : path.join(__dirname, 'dist', 'app.html'));

const server = new McpServer(
  { name: 'token-usage', version: '1.0.0' },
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
    });
    return {
      content: [{ type: 'text', text: summary.text }],
      structuredContent: {
        ...data,
        initialFilters: {
          range: args.range || 'all',
          includeLegacy: args.includeLegacy !== false,
          sessionType: args.sessionType || 'all',
          model: args.model || 'all',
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
      structuredContent: data,
    };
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
