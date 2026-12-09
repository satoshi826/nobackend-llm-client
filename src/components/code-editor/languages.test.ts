import { describe, expect, it } from 'vitest';
import { languageName, loadLanguage } from './languages';

describe('loadLanguage', () => {
  it('loads the language each extension stands for', async () => {
    // TypeScript with JSX is named as TypeScript, JavaScript with JSX as JavaScript
    const names: Record<string, string> = { js: 'javascript', mjs: 'javascript', jsx: 'javascript', ts: 'typescript', tsx: 'typescript', html: 'html', htm: 'html', svg: 'xml', xml: 'xml', css: 'css', json: 'json', md: 'markdown', py: 'python' };
    for (const [ext, name] of Object.entries(names)) expect((await loadLanguage(ext))?.language.name, ext).toBe(name);
  });

  it('leaves the others plain', () => {
    for (const ext of ['txt', 'csv', 'yaml', '', 'toString']) expect(loadLanguage(ext)).toBeNull();
  });
});

describe('languageName', () => {
  it("names a language by its name, another extension by itself, and none by nothing", () => {
    expect(languageName('tsx')).toBe('TSX');
    expect(languageName('svg')).toBe('SVG');
    expect(languageName('yaml')).toBe('YAML');
    expect(languageName('')).toBeNull();
  });
});
