// The CSS minifier treats backdrop-filter and -webkit-backdrop-filter as one property and keeps only the last
// declaration. If the -webkit- one comes last, production CSS has no standard backdrop-filter and Chrome shows no blur.
import { describe, expect, it } from 'vitest';
import app from './styles.css?raw';
import vault from '../vault/style.css?raw';

describe('styles.css', () => {
  it('declares the standard backdrop-filter after the -webkit- one', () => {
    for (const [file, text] of [['src/styles.css', app], ['vault/style.css', vault]] as const) {
      const lines = text.split('\n');
      expect(lines.length, file).toBeGreaterThan(100);
      lines.forEach((line, i) => {
        if (/^\s*-webkit-backdrop-filter:/.test(line)) expect(lines[i + 1], `${file}:${i + 2}`).toMatch(/^\s*backdrop-filter:/);
        if (/^\s*backdrop-filter:/.test(line)) expect(lines[i + 1] ?? '', `${file}:${i + 2}`).not.toMatch(/^\s*-webkit-backdrop-filter:/);
      });
    }
  });
});

describe('the page of the vault and the fetch page', () => {
  it('has fields iOS does not zoom into, and a spinner that stands still where motion is reduced, as the app has', () => {
    expect(vault).toMatch(/@media \(pointer: coarse\) \{\s*input[^{]*\{\s*font-size: 16px;/);
    expect(vault).toMatch(/@media \(prefers-reduced-motion: reduce\) \{\s*\.btn\[aria-busy='true'\]::after \{\s*animation: none;/);
  });
});
