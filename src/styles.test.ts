// The CSS minifier treats backdrop-filter and -webkit-backdrop-filter as one property and keeps only the last
// declaration. If the -webkit- one comes last, production CSS has no standard backdrop-filter and Chrome shows no blur.
import { describe, expect, it } from 'vitest';
import app from './styles.css?raw';
import vault from '../vault/style.css?raw';

describe('styles.css', () => {
  it('declares the standard backdrop-filter after the -webkit- one', () => {
    for (const [file, text] of [['src/styles.css', app], ['vault/style.css', vault]] as const) {
      const lines = text.split('\n');
      lines.forEach((line, i) => {
        if (/^\s*-webkit-backdrop-filter:/.test(line)) expect(lines[i + 1], `${file}:${i + 2}`).toMatch(/^\s*backdrop-filter:/);
        if (/^\s*backdrop-filter:/.test(line)) expect(lines[i + 1] ?? '', `${file}:${i + 2}`).not.toMatch(/^\s*-webkit-backdrop-filter:/);
      });
    }
  });
});
