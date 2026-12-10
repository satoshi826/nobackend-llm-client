// What a build loads before its first screen, gzipped: the scripts and stylesheets index.html names, and the scripts
// with the UI text of each language (vite.config.ts languageChunksPlugin: assets/…language-<lang>-<hash>.js)
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';

const LANGS = ['ja', 'en', 'zh'] as const;

/** Bytes after gzip: JS by language, and CSS */
export type StartupSize = { js: Record<(typeof LANGS)[number], number>; css: number };

export function startupSize(dir: string): StartupSize {
  const gz = (file: string) => gzipSync(readFileSync(join(dir, file)), { level: 9 }).length;
  const html = readFileSync(join(dir, 'index.html'), 'utf8');
  const named = (re: RegExp) => [...html.matchAll(re)].flatMap(([, src]) => (src ? [src.slice(src.indexOf('assets/'))] : []));
  const sum = (files: string[]) => files.reduce((n, f) => n + gz(f), 0);
  const scripts = sum(named(/<script type="module"[^>]*\ssrc="([^"]+)"/g)) + sum(named(/<link rel="modulepreload"[^>]*\shref="([^"]+)"/g));
  const assets = readdirSync(join(dir, 'assets'));
  const text = (lang: string) => sum(assets.filter((f) => f.includes(`language-${lang}-`) && f.endsWith('.js')).map((f) => `assets/${f}`));
  return { js: { ja: scripts + text('ja'), en: scripts + text('en'), zh: scripts + text('zh') }, css: sum(named(/<link rel="stylesheet"[^>]*\shref="([^"]+)"/g)) };
}

/** The sizes as a Markdown table: head alone, or base against head */
export function sizeReport(head: StartupSize, base: StartupSize | null): string {
  const kb = (n: number) => `${(n / 1024).toFixed(1)} KB`;
  const diff = (b: number, h: number) => (kb(b) === kb(h) ? '' : `${h > b ? '+' : '−'}${kb(Math.abs(h - b))} (${((Math.abs(h - b) / b) * 100).toFixed(1)}%)`);
  const rows: [string, number, number | undefined][] = [...LANGS.map((l): [string, number, number | undefined] => [`JS, ${l}`, head.js[l], base?.js[l]]), ['CSS', head.css, base?.css]];
  return [
    '### Startup size (gzip: what loads before the first screen)',
    '',
    base ? '| | base | head | |\n| --- | ---: | ---: | ---: |' : '| | head |\n| --- | ---: |',
    ...rows.map(([label, h, b]) => (b === undefined ? `| ${label} | ${kb(h)} |` : `| ${label} | ${kb(b)} | ${kb(h)} | ${diff(b, h)} |`)),
    ''
  ].join('\n');
}
