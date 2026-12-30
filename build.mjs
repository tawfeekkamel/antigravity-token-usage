import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const distDir = path.join(__dirname, 'dist');
fs.mkdirSync(distDir, { recursive: true });

// 1. Bundle browser MCP App UI into single self-contained HTML
const uiRes = await esbuild.build({
  entryPoints: [path.join(__dirname, 'src', 'app.js')],
  bundle: true,
  minify: true,
  format: 'iife',
  target: ['es2020'],
  write: false,
});

const uiJs = uiRes.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
const template = fs.readFileSync(path.join(__dirname, 'src', 'template.html'), 'utf8');
const html = template.replace('/*__APP_BUNDLE__*/', () => uiJs);

// Verify the embedded script parses cleanly
const sIdx = html.indexOf('<script>');
const eIdx = html.lastIndexOf('</script>');
new Function(html.slice(sIdx + 8, eIdx));

const htmlOut = path.join(distDir, 'app.html');
fs.writeFileSync(htmlOut, html, 'utf8');
console.log(`Built ${htmlOut} (${(html.length / 1024).toFixed(1)} KB)`);

// 2. Bundle Node.js MCP server into single zero-dependency ESM file (Node 22.5+ built-in sqlite)
const serverOut = path.join(distDir, 'server.mjs');
await esbuild.build({
  entryPoints: [path.join(__dirname, 'server.mjs')],
  bundle: true,
  minify: true,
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
