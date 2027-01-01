import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const distDir = path.join(__dirname, 'dist');
const releaseDir = path.join(__dirname, 'release');
fs.mkdirSync(distDir, { recursive: true });
fs.mkdirSync(releaseDir, { recursive: true });

// 1. Bundle browser MCP App UI into single self-contained HTML
const trimHtmlTemplates = {
  name: 'trim-html-templates',
  setup(build) {
    build.onLoad({ filter: /src[\\/]app\.js$/ }, (args) => {
      const contents = fs
        .readFileSync(args.path, 'utf8')
        .replace(/`\r?\n[ \t]+</g, '`<')
        .replace(/>\r?\n[ \t]+`/g, '>`')
        .replace(/>\r?\n[ \t]+</g, '><')
        .replace(/>\r?\n[ \t]+\$\{/g, '>${')
        .replace(/\}\r?\n[ \t]+</g, '}<')
        .replace(/"\r?\n[ \t]+([a-z-]+=")/g, '" $1');
      return { contents, loader: 'js' };
    });
  },
};

const uiRes = await esbuild.build({
  entryPoints: [path.join(__dirname, 'src', 'app.js')],
  bundle: true,
  minify: true,
  legalComments: 'none',
  format: 'iife',
  target: ['es2020'],
  plugins: [trimHtmlTemplates],
  write: false,
});

const uiJs = uiRes.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
let template = fs.readFileSync(path.join(__dirname, 'src', 'template.html'), 'utf8');
const styleMatch = template.match(/<style>([\s\S]*?)<\/style>/);
if (styleMatch) {
  const cssRes = await esbuild.transform(styleMatch[1], { loader: 'css', minify: true });
  template = template.replace(styleMatch[0], () => `<style>${cssRes.code.trim()}</style>`);
}
// Collapse HTML comments and inter-tag indentation outside <style>/<script> to keep dist/app.html lean
template = template.replace(/<!--[\s\S]*?-->/g, '').replace(/>\s+</g, '><');
const html = template.replace('/*__APP_BUNDLE__*/', () => uiJs);

// Verify the embedded script parses cleanly
const sIdx = html.indexOf('<script>');
const eIdx = html.lastIndexOf('</script>');
if (sIdx === -1 || eIdx <= sIdx) {
  throw new Error('Embedded <script> block missing in dist/app.html');
}
await esbuild.transform(html.slice(sIdx + 8, eIdx), { loader: 'js', target: 'es2020' });

const htmlOut = path.join(distDir, 'app.html');
fs.writeFileSync(htmlOut, html, 'utf8');
console.log(`Built ${htmlOut} (${(html.length / 1024).toFixed(1)} KB)`);

// 2. Bundle Node.js MCP server into single zero-dependency ESM file (Node 22.5+ built-in sqlite)
const serverOut = path.join(distDir, 'server.mjs');
await esbuild.build({
  entryPoints: [path.join(__dirname, 'server.mjs')],
  bundle: true,
  minify: false,
  platform: 'node',
  format: 'esm',
  target: ['node22'],
  external: ['node:*'],
  banner: {
    js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);",
  },
  outfile: serverOut,
});
const srvSize = fs.statSync(serverOut).size;
console.log(`Built ${serverOut} (${(srvSize / 1024).toFixed(1)} KB)`);

// 3. Package single-file integrity-checked GitHub Release bundle (for fast one-click updates)
const BUNDLE_FILES = [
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

const pluginMeta = JSON.parse(fs.readFileSync(path.join(__dirname, 'plugin.json'), 'utf8'));
const bundleEntries = [];
for (const relPath of BUNDLE_FILES) {
  const fullPath = path.join(__dirname, relPath);
  if (!fs.existsSync(fullPath)) {
    throw new Error(`Missing required bundle file: ${relPath}`);
  }
  const buf = fs.readFileSync(fullPath);
  const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
  bundleEntries.push({
    path: relPath,
    size: buf.length,
    sha256,
    encoding: 'base64',
    data: buf.toString('base64'),
  });
}

const bundlePayload = {
  format: 1,
  name: pluginMeta.name || 'token-usage',
  version: pluginMeta.version || '0.0.0',
  createdAt: new Date().toISOString(),
  files: bundleEntries,
};

const gzBuf = zlib.gzipSync(Buffer.from(JSON.stringify(bundlePayload), 'utf8'), { level: 9 });
const roundTrip = JSON.parse(zlib.gunzipSync(gzBuf).toString('utf8'));
if (roundTrip.files.length !== BUNDLE_FILES.length) {
  throw new Error('Release bundle verification failed');
}

const bundleOut = path.join(releaseDir, 'token-usage-bundle.json.gz');
fs.writeFileSync(bundleOut, gzBuf);
console.log(
  `Built ${bundleOut} (${(gzBuf.length / 1024).toFixed(1)} KB, ${bundleEntries.length} files, v${bundlePayload.version})`
);
