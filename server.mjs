import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { scanTokenUsage, summarizeUsage } from './scanner.mjs';

const execFileAsync = promisify(execFile);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const IS_HOT_MODULE = new URL(import.meta.url).searchParams.has('hot');
const PLUGIN_ROOT = fs.existsSync(path.join(__dirname, 'plugin.json'))
  ? __dirname
  : path.resolve(__dirname, '..');

export const APP_VERSION = '1.4.2';
export const ROUTER_API_VERSION = 3;

const PLUGIN_DATA_DIR =
  process.env.PLUGIN_DATA ||
  path.join(os.homedir(), '.gemini', 'antigravity', 'plugin_data', 'token-usage');
const PREFS_PATH = path.join(PLUGIN_DATA_DIR, 'prefs.json');
const MAX_PREFS_BYTES = 64 * 1024;

function sanitizePrefs(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out = {};
  if (['simple', 'customizable', 'detailed'].includes(raw.face)) out.face = raw.face;
  if (raw.custom && typeof raw.custom === 'object' && !Array.isArray(raw.custom)) {
    out.custom = raw.custom;
  }
  if (raw.pricing && typeof raw.pricing === 'object' && !Array.isArray(raw.pricing)) {
    const cleanOverrides = {};
    if (raw.pricing.overrides && typeof raw.pricing.overrides === 'object' && !Array.isArray(raw.pricing.overrides)) {
      for (const [k, v] of Object.entries(raw.pricing.overrides)) {
        if (!k || !v || typeof v !== 'object') continue;
        const inR = Number(v.inputPer1M);
        const crR = Number(v.cacheReadPer1M);
        const outR = Number(v.outputPer1M);
        if (Number.isFinite(inR) && inR >= 0 && Number.isFinite(crR) && crR >= 0 && Number.isFinite(outR) && outR >= 0) {
          cleanOverrides[String(k).slice(0, 120)] = {
            inputPer1M: inR,
            cacheReadPer1M: crR,
            outputPer1M: outR,
          };
        }
      }
    }
    out.pricing = {
      includeFallback: raw.pricing.includeFallback !== false,
      overrides: cleanOverrides,
    };
  }
  if (raw.sharePrefs && typeof raw.sharePrefs === 'object' && !Array.isArray(raw.sharePrefs)) {
    out.sharePrefs = {
      handle: typeof raw.sharePrefs.handle === 'string' ? raw.sharePrefs.handle.slice(0, 36) : '',
      theme: raw.sharePrefs.theme === 'light' ? 'light' : 'dark',
      aspect: raw.sharePrefs.aspect === 'square' ? 'square' : 'landscape',
    };
  }
  return out;
}

export function readSavedPrefs() {
  try {
    if (!fs.existsSync(PREFS_PATH)) return {};
    const st = fs.statSync(PREFS_PATH);
    if (st.size > MAX_PREFS_BYTES) return {};
    const parsed = JSON.parse(fs.readFileSync(PREFS_PATH, 'utf8'));
    return sanitizePrefs(parsed);
  } catch {
    return {};
  }
}

export function writeSavedPrefs(prefs) {
  const clean = sanitizePrefs(prefs);
  const json = JSON.stringify(clean, null, 2);
  if (Buffer.byteLength(json, 'utf8') > MAX_PREFS_BYTES) {
    throw new Error('Preferences payload too large');
  }
  fs.mkdirSync(path.dirname(PREFS_PATH), { recursive: true });
  const tmp = `${PREFS_PATH}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, json, 'utf8');
  fs.renameSync(tmp, PREFS_PATH);
  return clean;
}

export async function handleGetPreferences() {
  const prefs = readSavedPrefs();
  return {
    content: [{ type: 'text', text: 'Loaded saved Token Usage preferences.' }],
    structuredContent: { ok: true, prefs },
  };
}

export async function handleSavePreferences(args = {}) {
  try {
    const saved = writeSavedPrefs(args.prefs || {});
    return {
      content: [{ type: 'text', text: 'Saved Token Usage preferences.' }],
      structuredContent: { ok: true, prefs: saved },
    };
  } catch (err) {
    return {
      content: [{ type: 'text', text: `Failed saving preferences: ${err?.message || err}` }],
      structuredContent: { ok: false, error: err?.message || String(err) },
    };
  }
}

const REPO_SLUG = 'tawfeekkamel/antigravity-token-usage';
const RELEASE_BUNDLE_ASSET = 'token-usage-bundle.json.gz';
const APP_URI = 'ui://token-usage/dashboard.html';
const APP_HTML_PATH =
  process.env.TOKEN_USAGE_APP_HTML ||
  (fs.existsSync(path.join(__dirname, 'app.html'))
    ? path.join(__dirname, 'app.html')
    : path.join(__dirname, 'dist', 'app.html'));

const ALLOWED_UPDATE_FILES = [
  'plugin.json',
  'mcp_config.json',
  'package.json',
  'README.md',
  'LICENSE',
  'build.mjs',
  'pricing.mjs',
  'scanner.mjs',
  'server.mjs',
  'assets/logo.svg',
  'skills/token-usage/SKILL.md',
  'src/app.js',
  'src/share-card.js',
  'src/template.html',
  'dist/app.html',
  'dist/server.mjs',
];
const ALLOWED_UPDATE_SET = new Set(ALLOWED_UPDATE_FILES);

function compareSemver(a, b) {
  const pa = String(a || '').replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b || '').replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
  }
  return 0;
}

export function readDiskVersion() {
  try {
    const pj = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, 'plugin.json'), 'utf8'));
    if (pj?.version) return String(pj.version).replace(/^v/i, '');
  } catch {}
  return APP_VERSION;
}

export function readAppHtml() {
  const html = fs.existsSync(APP_HTML_PATH)
    ? fs.readFileSync(APP_HTML_PATH, 'utf8')
    : '<!doctype html><html><body><p>Dashboard bundle missing. Run npm run build.</p></body></html>';
  const hash = crypto.createHash('sha256').update(html, 'utf8').digest('hex').slice(0, 16);
  return { html, hash };
}

function writeFilesAtomically(items) {
  for (const item of items) {
    fs.mkdirSync(path.dirname(item.dest), { recursive: true });
    const tmp = `${item.dest}.update-tmp`;
    fs.writeFileSync(tmp, item.buf);
    fs.renameSync(tmp, item.dest);
  }
}

async function updateViaGit(pluginDir) {
  const { stdout } = await execFileAsync('git', ['pull', '--ff-only', 'origin', 'main'], {
    cwd: pluginDir,
    timeout: 25000,
  });
  return { method: 'git', output: String(stdout || '').trim() };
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

export async function handleOpenDashboard(args = {}) {
  const data = scanTokenUsage();
  const savedPrefs = readSavedPrefs();
  const diskVersion = readDiskVersion();
  const reloadRequired = compareSemver(diskVersion, APP_VERSION) > 0;
  const summary = summarizeUsage(data, {
    range: args.range || 'all',
    includeLegacy: args.includeLegacy !== false,
    sessionType: args.sessionType || 'all',
    model: args.model,
    project: args.project,
    conversationId: args.conversationId,
    pricingOverrides: savedPrefs?.pricing?.overrides || null,
    includeFallbackPricing: savedPrefs?.pricing?.includeFallback !== false,
  });
  return {
    content: [{ type: 'text', text: summary.text }],
    structuredContent: {
      ...data,
      version: APP_VERSION,
      diskVersion,
      reloadRequired,
      savedPrefs,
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

export async function handleRefresh() {
  const data = scanTokenUsage();
  const savedPrefs = readSavedPrefs();
  const diskVersion = readDiskVersion();
  const reloadRequired = compareSemver(diskVersion, APP_VERSION) > 0;
  return {
    content: [{ type: 'text', text: `Refreshed at ${data.generatedAt}` }],
    structuredContent: {
      ...data,
      version: APP_VERSION,
      diskVersion,
      reloadRequired,
      savedPrefs,
      repoUrl: `https://github.com/${REPO_SLUG}`,
    },
  };
}

export async function handleCheckUpdates() {
  const releasesUrl = `https://github.com/${REPO_SLUG}/releases`;
  const diskVersion = readDiskVersion();
  const diskAhead = compareSemver(diskVersion, APP_VERSION) > 0;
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
        content: [
          {
            type: 'text',
            text: diskAhead
              ? `v${diskVersion} is already installed on disk (running v${APP_VERSION}); reload required.`
              : `No published GitHub releases yet (running v${APP_VERSION}).`,
          },
        ],
        structuredContent: {
          currentVersion: APP_VERSION,
          diskVersion,
          latestVersion: diskVersion,
          updateAvailable: false,
          reloadRequired: diskAhead,
          pendingVersion: diskAhead ? diskVersion : null,
          releaseUrl: releasesUrl,
          releaseNotes: '',
          message: diskAhead
            ? `v${diskVersion} is already installed on disk — reload to activate`
            : `Up to date (v${APP_VERSION})`,
        },
      };
    }
    if (!res.ok) {
      throw new Error(`GitHub API returned HTTP ${res.status}`);
    }
    const rel = await res.json();
    const latestVersion = String(rel.tag_name || diskVersion).replace(/^v/i, '');
    const newerOnGitHub = compareSemver(latestVersion, diskVersion) > 0;
    const reloadRequired = !newerOnGitHub && diskAhead;
    return {
      content: [
        {
          type: 'text',
          text: newerOnGitHub
            ? `Update available: v${latestVersion} (running: v${APP_VERSION})`
            : reloadRequired
            ? `v${diskVersion} is already installed on disk (running v${APP_VERSION}); reload to activate.`
            : `Up to date (v${APP_VERSION})`,
        },
      ],
      structuredContent: {
        currentVersion: APP_VERSION,
        diskVersion,
        latestVersion,
        updateAvailable: newerOnGitHub,
        reloadRequired,
        pendingVersion: reloadRequired ? diskVersion : null,
        releaseUrl: rel.html_url || releasesUrl,
        releaseName: rel.name || `v${latestVersion}`,
        releaseNotes: String(rel.body || '').slice(0, 300),
        message: newerOnGitHub
          ? `Update available: v${latestVersion}`
          : reloadRequired
          ? `v${diskVersion} already installed — reloading to activate`
          : `Up to date (v${APP_VERSION})`,
      },
    };
  } catch (err) {
    if (diskAhead) {
      return {
        content: [
          {
            type: 'text',
            text: `v${diskVersion} is already installed on disk (running v${APP_VERSION}); reload to activate.`,
          },
        ],
        structuredContent: {
          currentVersion: APP_VERSION,
          diskVersion,
          latestVersion: diskVersion,
          updateAvailable: false,
          reloadRequired: true,
          pendingVersion: diskVersion,
          releaseUrl: releasesUrl,
          message: `v${diskVersion} already installed — reloading to activate`,
        },
      };
    }
    return {
      content: [{ type: 'text', text: `Update check failed: ${err?.message || err}` }],
      structuredContent: {
        currentVersion: APP_VERSION,
        diskVersion,
        updateAvailable: false,
        reloadRequired: false,
        error: err?.message || String(err),
        releaseUrl: releasesUrl,
      },
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function handleInstallUpdate(args = {}) {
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

    const installedVersion = readDiskVersion() || targetTag.replace(/^v/i, '') || APP_VERSION;

    return {
      content: [{ type: 'text', text: `Updated Token Usage plugin to v${installedVersion} (${result.method}).` }],
      structuredContent: {
        ok: true,
        previousVersion: APP_VERSION,
        installedVersion,
        method: result.method,
        filesUpdated: result.filesUpdated || null,
        pluginRoot: PLUGIN_ROOT,
        canHotReload: true,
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

export async function handleGetSummary(args = {}) {
  const data = scanTokenUsage();
  const savedPrefs = readSavedPrefs();
  const summary = summarizeUsage(data, {
    ...args,
    pricingOverrides: savedPrefs?.pricing?.overrides || null,
    includeFallbackPricing: savedPrefs?.pricing?.includeFallback !== false,
  });
  return {
    content: [{ type: 'text', text: summary.text }],
    structuredContent: {
      generatedAt: data.generatedAt,
      meta: data.meta,
      ...summary.totals,
    },
  };
}

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const MAX_EXPORT_BYTES = 12 * 1024 * 1024;

function decodeExportPayload(kind, dataBase64, text) {
  if (kind === 'png') {
    const clean = String(dataBase64 || '').replace(/^data:image\/png;base64,/i, '');
    const buf = Buffer.from(clean, 'base64');
    if (buf.length < 24 || buf.length > MAX_EXPORT_BYTES || !buf.subarray(0, 8).equals(PNG_MAGIC)) {
      throw new Error('Invalid PNG payload');
    }
    return buf;
  }
  const buf = Buffer.from(String(text ?? ''), 'utf8');
  if (buf.length > MAX_EXPORT_BYTES) {
    throw new Error('Export payload too large');
  }
  return buf;
}

export async function handleSaveExportFile(args = {}) {
  try {
    const rawName = path.basename(String(args.filename || '').trim());
    if (!/^[A-Za-z0-9._-]{1,120}\.(png|csv)$/i.test(rawName)) {
      throw new Error('Invalid export filename (only .png or .csv allowed)');
    }
    const kind = rawName.toLowerCase().endsWith('.png') ? 'png' : 'csv';
    const buf = decodeExportPayload(kind, args.dataBase64, args.text);

    const downloadsDir = path.resolve(path.join(os.homedir(), 'Downloads'));
    fs.mkdirSync(downloadsDir, { recursive: true });
    const dest = path.resolve(downloadsDir, rawName);
    if (!dest.startsWith(downloadsDir + path.sep)) {
      throw new Error('Unsafe export path');
    }
    const tmp = `${dest}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, buf);
    fs.renameSync(tmp, dest);

    return {
      content: [{ type: 'text', text: `Saved ${dest}` }],
      structuredContent: {
        ok: true,
        savedPath: dest,
        fileName: rawName,
        downloadsDir,
        bytes: buf.length,
      },
    };
  } catch (err) {
    return {
      content: [{ type: 'text', text: `Save failed: ${err?.message || err}` }],
      structuredContent: {
        ok: false,
        error: err?.message || String(err),
      },
    };
  }
}

export async function handleCopyToClipboard(args = {}) {
  const kind = args.kind === 'png' ? 'png' : 'text';
  let tmpPath = '';
  try {
    const buf = decodeExportPayload(kind, args.dataBase64, args.text);
    const ext = kind === 'png' ? '.png' : '.txt';
    tmpPath = path.join(os.tmpdir(), `ag-token-clip-${process.pid}-${Date.now()}${ext}`);
    fs.writeFileSync(tmpPath, buf);

    const env = { ...process.env, AG_CLIP_FILE: tmpPath };
    if (process.platform === 'win32') {
      const psCmd =
        kind === 'png'
          ? 'Add-Type -AssemblyName System.Windows.Forms; Add-Type -AssemblyName System.Drawing; $img = [System.Drawing.Image]::FromFile($env:AG_CLIP_FILE); [System.Windows.Forms.Clipboard]::SetImage($img); $img.Dispose()'
          : 'Add-Type -AssemblyName System.Windows.Forms; $txt = [System.IO.File]::ReadAllText($env:AG_CLIP_FILE, [System.Text.Encoding]::UTF8); [System.Windows.Forms.Clipboard]::SetText($txt)';
      await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-STA', '-Command', psCmd], {
        env,
        timeout: 12000,
      });
    } else if (process.platform === 'darwin') {
      if (kind === 'png') {
        await execFileAsync(
          'osascript',
          ['-e', 'set the clipboard to (read (POSIX file (system attribute "AG_CLIP_FILE")) as «class PNGf»)'],
          { env, timeout: 10000 }
        );
      } else {
        await execFileAsync('sh', ['-c', 'pbcopy < "$AG_CLIP_FILE"'], { env, timeout: 10000 });
      }
    } else {
      const cmd =
        kind === 'png'
          ? 'if command -v wl-copy >/dev/null 2>&1; then wl-copy --type image/png < "$AG_CLIP_FILE"; elif command -v xclip >/dev/null 2>&1; then xclip -selection clipboard -t image/png -i "$AG_CLIP_FILE"; else exit 1; fi'
          : 'if command -v wl-copy >/dev/null 2>&1; then wl-copy < "$AG_CLIP_FILE"; elif command -v xclip >/dev/null 2>&1; then xclip -selection clipboard -i "$AG_CLIP_FILE"; elif command -v xsel >/dev/null 2>&1; then xsel --clipboard --input < "$AG_CLIP_FILE"; else exit 1; fi';
      await execFileAsync('sh', ['-c', cmd], { env, timeout: 10000 });
    }

    return {
      content: [{ type: 'text', text: kind === 'png' ? 'PNG copied to OS clipboard.' : 'Text copied to OS clipboard.' }],
      structuredContent: { ok: true, kind },
    };
  } catch (err) {
    return {
      content: [{ type: 'text', text: `Clipboard copy failed: ${err?.message || err}` }],
      structuredContent: { ok: false, kind, error: err?.message || String(err) },
    };
  } finally {
    if (tmpPath) {
      try { fs.unlinkSync(tmpPath); } catch {}
    }
  }
}

function isMainEntrypoint() {
  if (IS_HOT_MODULE || !process.argv[1]) return false;
  try {
    const a = fs.realpathSync(process.argv[1]);
    const b = fs.realpathSync(__filename);
    return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
  } catch {
    const a = path.resolve(process.argv[1]);
    const b = path.resolve(__filename);
    return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
  }
}

// Entrypoint bootstrap (skipped when imported by tests/scripts or dynamically re-imported with ?hot=1)
if (isMainEntrypoint()) {
  let active = {
    APP_VERSION,
    ROUTER_API_VERSION,
    readAppHtml,
    readDiskVersion,
    handleOpenDashboard,
    handleRefresh,
    handleCheckUpdates,
    handleInstallUpdate,
    handleGetSummary,
    handleSaveExportFile,
    handleCopyToClipboard,
    handleGetPreferences,
    handleSavePreferences,
  };
  let lastServedUiHash = active.readAppHtml().hash;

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
      const { html, hash } = active.readAppHtml();
      lastServedUiHash = hash;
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
          .union([z.enum(['all', '2026-H2', 'legacy', '30d', '7d']), z.string().regex(/^\d{4}$/)])
          .optional()
          .describe('Initial time window filter (all, 2026-H2, legacy, 30d, 7d, or YYYY year)'),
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
    async (args = {}) => active.handleOpenDashboard(args)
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
    async () => active.handleRefresh()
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
    async () => active.handleCheckUpdates()
  );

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
    async (args = {}) => active.handleInstallUpdate(args)
  );

  // 3d. App-only zero-downtime hot reloader (loads newly updated server module from disk without dropping stdio)
  server.registerTool(
    'reload_plugin',
    {
      title: 'Reload Plugin Server',
      description:
        'Hot-reloads the updated Token Usage server module from disk without dropping the active MCP connection.',
      inputSchema: {},
      _meta: {
        ui: {
          visibility: ['app'],
        },
      },
    },
    async () => {
      try {
        const prevVersion = active.APP_VERSION;
        const prevUiHash = lastServedUiHash;
        const selfUrl = pathToFileURL(__filename).href;
        const next = await import(`${selfUrl}?hot=1&t=${Date.now()}`);
        if (typeof next?.handleRefresh !== 'function' || !next?.APP_VERSION) {
          throw new Error('Updated server bundle is missing hot-reload exports');
        }
        const routerRestartRequired = Number(next.ROUTER_API_VERSION || 1) !== ROUTER_API_VERSION;
        active = next;
        const nextUi = active.readAppHtml();
        const uiChanged = Boolean(prevUiHash && nextUi.hash && prevUiHash !== nextUi.hash);

        try {
          if (typeof server.sendResourceUpdated === 'function') {
            await server.sendResourceUpdated({ uri: APP_URI });
          }
        } catch {}

        return {
          content: [
            {
              type: 'text',
              text: `Reloaded Token Usage server from v${prevVersion} to v${active.APP_VERSION}.`,
            },
          ],
          structuredContent: {
            ok: true,
            reloaded: true,
            previousVersion: prevVersion,
            runningVersion: active.APP_VERSION,
            diskVersion: active.readDiskVersion(),
            uiChanged,
            routerRestartRequired,
          },
        };
      } catch (err) {
        return {
          content: [{ type: 'text', text: `Hot reload failed: ${err?.message || err}` }],
          structuredContent: {
            ok: false,
            reloaded: false,
            error: err?.message || String(err),
          },
        };
      }
    }
  );

  // 3e. App-only native Downloads saver (bypasses sandboxed iframe <a download> blocks for Share Card PNG & CSV)
  server.registerTool(
    'save_export_file',
    {
      title: 'Save Export File',
      description: 'Saves a Share Card PNG or CSV export directly into the user Downloads folder.',
      inputSchema: {
        filename: z.string().regex(/^[A-Za-z0-9._-]{1,120}\.(png|csv)$/i),
        dataBase64: z.string().optional(),
        text: z.string().optional(),
      },
      _meta: {
        ui: {
          visibility: ['app'],
        },
      },
    },
    async (args = {}) => active.handleSaveExportFile(args)
  );

  // 3f. App-only native OS clipboard helper (bypasses sandboxed iframe clipboard blocks for Share Card PNG & text)
  server.registerTool(
    'copy_to_clipboard',
    {
      title: 'Copy to Clipboard',
      description: 'Copies a Share Card PNG or summary text post directly to the local OS clipboard.',
      inputSchema: {
        kind: z.enum(['png', 'text']),
        dataBase64: z.string().optional(),
        text: z.string().optional(),
      },
      _meta: {
        ui: {
          visibility: ['app'],
        },
      },
    },
    async (args = {}) => active.handleCopyToClipboard(args)
  );

  // 3g. App-only persistent preferences (survives ephemeral sandboxed iframe reloads)
  server.registerTool(
    'get_preferences',
    {
      title: 'Get Preferences',
      description: 'Loads persisted UI theme, chart layout, and custom pricing rate overrides from local plugin data.',
      inputSchema: {},
      _meta: {
        ui: {
          visibility: ['app'],
        },
      },
    },
    async () => active.handleGetPreferences()
  );

  server.registerTool(
    'save_preferences',
    {
      title: 'Save Preferences',
      description: 'Persists UI theme, chart layout, and custom pricing rate overrides to local plugin data.',
      inputSchema: {
        prefs: z.record(z.any()),
      },
      _meta: {
        ui: {
          visibility: ['app'],
        },
      },
    },
    async (args = {}) => active.handleSavePreferences(args)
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
        range: z
          .union([z.enum(['all', '2026-H2', 'legacy', '30d', '7d']), z.string().regex(/^\d{4}$/)])
          .optional()
          .describe('Optional time window range (all, 2026-H2, legacy, 30d, 7d, or YYYY)'),
        month: z.string().optional().describe('Limit to a specific month (YYYY-MM)'),
        model: z.string().optional().describe('Filter to a specific model ID or family substring'),
        project: z.string().optional().describe('Filter to a specific project/workspace name'),
        conversationId: z.string().optional().describe('Filter to a specific conversation ID (and its descendants)'),
        includeLegacy: z.boolean().optional().describe('Include legacy .pb estimates (default true)'),
        sessionType: z.enum(['all', 'main', 'sub']).optional().describe('Filter main vs subagents'),
      },
    },
    async (args = {}) => active.handleGetSummary(args)
  );

  const transport = new StdioServerTransport();
  await server.connect(transport);
}
