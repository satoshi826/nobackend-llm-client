import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { describe, expect, it, onTestFinished } from 'vitest';
import { REWRITE, compareSizes, measureSizes, parseSizes, sizesFile, sizesReport, type Sizes } from './sizes';

const recorded: Sizes = { precacheGzipBytes: 1_000_000, precacheFiles: 100, firstScreenJsGzipBytesJa: 300_000, firstScreenJsGzipBytesEn: 280_000, firstScreenJsGzipBytesZh: 299_000, editorOpenedGzipBytes: 380_000, editorWithPathTracerGzipBytes: 450_000, editorAnimationModeGzipBytes: 6_000 };

describe('compareSizes', () => {
  it('lets a size move by up to 1 KB either way (hashes, the mock port), and no further', () => {
    const rows = compareSizes(recorded, { ...recorded, precacheGzipBytes: 1_001_024, firstScreenJsGzipBytesJa: 298_976, firstScreenJsGzipBytesEn: 281_025 });
    expect(rows.filter((r) => r.moved).map((r) => r.name)).toEqual(['firstScreenJsGzipBytesEn']);
  });

  it('lets no file come or go', () => {
    expect(compareSizes(recorded, { ...recorded, precacheFiles: 99 }).filter((r) => r.moved).map((r) => r.name)).toEqual(['precacheFiles']);
  });

  it('counts a number never recorded as moved', () => {
    const { precacheFiles: _, ...rest } = recorded;
    expect(compareSizes(rest, recorded).find((r) => r.name === 'precacheFiles')).toEqual({ name: 'precacheFiles', recorded: undefined, measured: 100, moved: true });
  });
});

describe('sizesReport', () => {
  it('is one line while nothing moved', () => {
    expect(sizesReport(compareSizes(recorded, { ...recorded, precacheGzipBytes: 1_000_500 }))).toEqual(['Sizes: as recorded in scripts/sizes.json.']);
  });

  it('gives every number old and new, marking those that moved', () => {
    const lines = sizesReport(compareSizes(recorded, { ...recorded, precacheGzipBytes: 1_004_000, precacheFiles: 101, firstScreenJsGzipBytesZh: 299_010 }));
    expect(lines).toContain('  ✗ precacheGzipBytes: 1000000 → 1004000 (+4000)');
    expect(lines).toContain('  ✗ precacheFiles: 100 → 101 (+1)');
    expect(lines).toContain('    firstScreenJsGzipBytesZh: 299000 → 299010 (+10)');
  });
});

describe('the file', () => {
  it('reads back the numbers it was written with', () => {
    expect(parseSizes(JSON.parse(sizesFile(recorded)))).toEqual(recorded);
  });

  it('says what each number is, and the command that rewrites it', () => {
    const file: unknown = JSON.parse(sizesFile(recorded));
    expect(JSON.stringify(file)).toContain(REWRITE);
    expect(file).toMatchObject({ precacheFiles: { value: 100, what: 'How many files that list holds' } });
  });

  it('leaves out a number that is missing or not a number', () => {
    expect(parseSizes({ precacheFiles: { value: '100' }, precacheGzipBytes: 5, firstScreenJsGzipBytesJa: { value: 7 } })).toEqual({ firstScreenJsGzipBytesJa: 7 });
  });
});

describe('measureSizes', () => {
  it("sums the gzipped files of the Service Worker's install list and counts them, and takes the first screen's JS by language", () => {
    const dir = mkdtempSync(join(tmpdir(), 'sizes-'));
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
    mkdirSync(join(dir, 'assets'));
    const files: Record<string, string> = {
      'assets/index-1.js': 'console.log(1);'.repeat(50),
      'assets/a-2.css': 'a{color:red}'.repeat(20),
      'assets/language-ja-3.js': 'export default {};',
      'assets/language-en-4.js': 'export default { a: 1 };',
      'assets/language-zh-5.js': 'export default { b: 2 };',
      'assets/later-6.js': 'later();'.repeat(30)
    };
    for (const [f, text] of Object.entries(files)) writeFileSync(join(dir, f), text);
    const precache = ['assets/a-2.css', 'assets/index-1.js', 'assets/later-6.js'];
    writeFileSync(join(dir, 'sw.js'), `self.__PAGES__ = ["/"];\nself.__PRECACHE__ = ${JSON.stringify(precache.map((f) => `/${f}`))};\nself.__ASSETS__ = [];\n`);
    writeFileSync(join(dir, 'index.html'), '<script type="module" crossorigin src="/assets/index-1.js"></script><link rel="stylesheet" crossorigin href="/assets/a-2.css">');
    const gz = (f: string) => gzipSync(files[f] ?? '', { level: 9 }).length;
    expect(measureSizes(dir)).toEqual({
      precacheGzipBytes: precache.reduce((n, f) => n + gz(f), 0),
      precacheFiles: 3,
      firstScreenJsGzipBytesJa: gz('assets/index-1.js') + gz('assets/language-ja-3.js'),
      firstScreenJsGzipBytesEn: gz('assets/index-1.js') + gz('assets/language-en-4.js'),
      firstScreenJsGzipBytesZh: gz('assets/index-1.js') + gz('assets/language-zh-5.js')
    });
  });
});
