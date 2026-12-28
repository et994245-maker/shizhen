import { mkdir, readFile, writeFile } from 'node:fs/promises';

const entries = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/gif-encoder.js': ['gif-encoder.js', 'text/javascript; charset=utf-8'],
  '/glass-engine.js': ['glass-engine.js', 'text/javascript; charset=utf-8'],
  '/glass.js': ['glass.js', 'text/javascript; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
  '/lake.webp': ['lake.webp', 'image/webp'],
  '/demo.mp4': ['demo.mp4', 'video/mp4']
};
const assets = {};
for (const [path, [filename, type]] of Object.entries(entries)) {
  assets[path] = [type, (await readFile('public/' + filename)).toString('base64')];
}
const worker = await readFile('site-worker.mjs', 'utf8');
await mkdir('dist/server', { recursive: true });
await writeFile('dist/server/index.js', worker.replace('__SHIZHEN_ASSETS__', JSON.stringify(assets)));
