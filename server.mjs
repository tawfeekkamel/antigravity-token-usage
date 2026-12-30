import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { scanTokenUsage, summarizeUsage } from './scanner.mjs';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = fs.existsSync(path.join(__dirname, 'plugin.json'))
  ? __dirname
  : path.resolve(__dirname, '..');
const APP_VERSION = '1.2.1';
const REPO_SLUG = 'tawfeekkamel/antigravity-token-usage';
const RELEASE_BUNDLE_ASSET = 'token-usage-bundle.json.gz';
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

const ALLOWED_UPDATE_FILES = [
  'plugin.json',
  'mcp_config.json',
  'package.json',
  'README.md',
  'LICENSE',
  'build.mjs',
  'scanner.mjs',
  'server.mjs',
  'assets/logo.svg',
  'skills/token-usage/SKILL.md',
  'src/app.js',
  'src/template.html',
  'dist/app.html',
  'dist/server.mjs',
];
const ALLOWED_UPDATE_SET = new Set(ALLOWED_UPDATE_FILES);

async function updateViaGit(pluginDir) {
  const { stdout } = await execFileAsync('git', ['pull', '--ff-only', 'origin', 'main'], {
    cwd: pluginDir,
    timeout: 25000,
  });
  return { method: 'git', output: String(stdout || '').trim() };
}

function writeFilesAtomically(items) {
  for (const item of items) {
    fs.mkdirSync(path.dirname(item.dest), { recursive: true });
    const tmp = `${item.dest}.update-tmp`;
    fs.writeFileSync(tmp, item.buf);
    fs.renameSync(tmp, item.dest);
  }
}

async function updateViaReleaseAsset(pluginDir, tag, assetUrl) {
  const ref = tag || 'latest';
  const url =
    assetUrl ||
    `https://github.com/${REPO_SLUG}/releases/download/${encodeURIComponent(ref)}/${RELEASE_BUNDLE_ASSET}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  let gzBuf;
  try {
    const res = await fetch(url, {
      headers: {
        Accept: 'application/octet-stream',
        'User-Agent': `antigravity-token-usage/${APP_VERSION}`,
      },
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`Release asset download failed (HTTP ${res.status})`);
    }
    gzBuf = Buffer.from(await res.arrayBuffer());
  } finally {
    clearTimeout(timer);
  }

  if (gzBuf.length < 1024 || gzBuf.length > 10 * 1024 * 1024) {
    throw new Error(`Unexpected release asset size (${gzBuf.length} bytes)`);
  }

  const bundle = JSON.parse(zlib.gunzipSync(gzBuf).toString('utf8'));
  if (bundle?.format !== 1 || !Array.isArray(bundle.files) || bundle.files.length === 0) {
    throw new Error('Invalid release bundle format');
  }

  const rootPrefix = path.resolve(pluginDir) + path.sep;
  const verified = [];
  const seen = new Set();

  for (const entry of bundle.files) {
    const relPath = String(entry?.path || '');
    if (!ALLOWED_UPDATE_SET.has(relPath)) {
      throw new Error(`Disallowed file in release bundle: ${relPath}`);
    }
    const dest = path.resolve(pluginDir, relPath);
    if (!dest.startsWith(rootPrefix)) {
      throw new Error(`Unsafe target path: ${relPath}`);
    }
    const buf = Buffer.from(String(entry.data || ''), entry.encoding === 'utf8' ? 'utf8' : 'base64');
    if (typeof entry.size === 'number' && buf.length !== entry.size) {
      throw new Error(`Size mismatch for ${relPath}`);
    }
    if (entry.sha256) {
      const actualHash = crypto.createHash('sha256').update(buf).digest('hex');
      if (actualHash !== entry.sha256) {
        throw new Error(`Checksum mismatch for ${relPath}`);
      }
    }
    if ((relPath === 'dist/app.html' || relPath === 'dist/server.mjs') && buf.length < 1024) {
      throw new Error(`Bundled ${relPath} looks unexpectedly small (${buf.length} bytes)`);
    }
    seen.add(relPath);
    verified.push({ relPath, dest, buf });
  }

  for (const required of ['plugin.json', 'dist/app.html', 'dist/server.mjs']) {
    if (!seen.has(required)) {
      throw new Error(`Release bundle missing required file: ${required}`);
    }
  }

  writeFilesAtomically(verified);
  return { method: 'release-asset', filesUpdated: verified.length, ref, asset: RELEASE_BUNDLE_ASSET };
}

async function updateViaGitHubRaw(pluginDir, tag) {
  const ref = tag || 'main';
  // Download all files into memory first so a failed network call never leaves a half-written plugin
  const downloaded = [];
  const rootPrefix = path.resolve(pluginDir) + path.sep;
  for (const relPath of ALLOWED_UPDATE_FILES) {
    const dest = path.resolve(pluginDir, relPath);
    if (!dest.startsWith(rootPrefix)) {
      throw new Error(`Unsafe target path: ${relPath}`);
    }
    const url = `https://raw.githubusercontent.com/${REPO_SLUG}/${encodeURIComponent(ref)}/${relPath}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': `antigravity-token-usage/${APP_VERSION}` },
        signal: controller.signal,
      });
      if (res.status === 404 && !relPath.startsWith('dist/') && relPath !== 'plugin.json') {
        continue;
      }
      if (!res.ok) {
        throw new Error(`Failed downloading ${relPath} (HTTP ${res.status})`);
      }
      const buf = Buffer.from(await res.arrayBuffer());
      if ((relPath === 'dist/app.html' || relPath === 'dist/server.mjs') && buf.length < 1024) {
        throw new Error(`Downloaded ${relPath} looks unexpectedly small (${buf.length} bytes)`);
      }
      downloaded.push({ relPath, dest, buf });
    } finally {
      clearTimeout(timer);
    }
  }

  writeFilesAtomically(downloaded);
  return { method: 'github-raw', filesUpdated: downloaded.length, ref };
}

// 3c. App-only one-click updater (only runs when user explicitly clicks "Update Now")
server.registerTool(
  'install_update',
  {
    title: 'Install Plugin Update',
    description:
      'Downloads and installs the latest release of the Token Usage plugin into its own plugin directory.',
    inputSchema: {
      tag: z
        .string()
        .regex(/^[A-Za-z0-9._-]+$/)
        .optional()
        .describe('Optional git tag to update to (defaults to latest release or main)'),
    },
    _meta: {
      ui: {
        visibility: ['app'],
      },
    },
  },
  async (args = {}) => {
    try {
      let targetTag = args.tag || '';
      let bundleAssetUrl = '';
      const relEndpoint = targetTag
        ? `https://api.github.com/repos/${REPO_SLUG}/releases/tags/${encodeURIComponent(targetTag)}`
        : `https://api.github.com/repos/${REPO_SLUG}/releases/latest`;
      try {
        const res = await fetch(relEndpoint, {
          headers: {
            Accept: 'application/vnd.github+json',
            'User-Agent': `antigravity-token-usage/${APP_VERSION}`,
          },
        });
        if (res.ok) {
          const rel = await res.json();
          if (rel?.tag_name) targetTag = String(rel.tag_name);
          const asset = Array.isArray(rel?.assets)
            ? rel.assets.find((a) => a?.name === RELEASE_BUNDLE_ASSET && a?.browser_download_url)
            : null;
          if (asset) bundleAssetUrl = String(asset.browser_download_url);
        }
      } catch {}

      const hasGit = fs.existsSync(path.join(PLUGIN_ROOT, '.git'));
      const downloadNonGit = async () => {
        if (bundleAssetUrl || targetTag) {
          try {
            return await updateViaReleaseAsset(PLUGIN_ROOT, targetTag, bundleAssetUrl);
          } catch {
            // Older releases before v1.2.1 didn't attach token-usage-bundle.json.gz
          }
        }
        return await updateViaGitHubRaw(PLUGIN_ROOT, targetTag || 'main');
      };

      let result;
      if (hasGit) {
        try {
          result = await updateViaGit(PLUGIN_ROOT);
        } catch {
          result = await downloadNonGit();
        }
      } else {
        result = await downloadNonGit();
      }

      let installedVersion = targetTag.replace(/^v/i, '') || APP_VERSION;
      try {
        const pj = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, 'plugin.json'), 'utf8'));
        if (pj?.version) installedVersion = String(pj.version);
      } catch {}

      return {
        content: [{ type: 'text', text: `Updated Token Usage plugin to v${installedVersion} (${result.method}).` }],
        structuredContent: {
          ok: true,
          previousVersion: APP_VERSION,
          installedVersion,
          method: result.method,
          filesUpdated: result.filesUpdated || null,
          pluginRoot: PLUGIN_ROOT,
        },
      };
    } catch (err) {
      return {
        content: [{ type: 'text', text: `Update failed: ${err?.message || err}` }],
        structuredContent: {
          ok: false,
          error: err?.message || String(err),
        },
      };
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
