// Collects the files that Cloudflare serves by itself: the page, icons, font and their headers.
import { cpSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const at = (path) => fileURLToPath(new URL(path, import.meta.url));
const out = at('./public/');
rmSync(out, { recursive: true, force: true });
mkdirSync(out);
cpSync(at('../public/'), out, { recursive: true });
cpSync(createRequire(import.meta.url).resolve('@fontsource-variable/google-sans/files/google-sans-latin-wght-normal.woff2'), `${out}font.woff2`);

// The same security headers as the Node.js server, read from the same place.
const bundle = await build({ entryPoints: [at('../src/shared.ts')], bundle: true, write: false, format: 'esm', platform: 'node' });
const { HEADERS } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);
const lines = Object.entries(HEADERS).map(([name, value]) => `  ${name}: ${value}`).join('\n');
writeFileSync(`${out}_headers`, `/*\n${lines}\n\n/font.woff2\n  cache-control: public, max-age=31536000, immutable\n\n/og.png\n  ! cross-origin-resource-policy\n  cross-origin-resource-policy: cross-origin\n`);
