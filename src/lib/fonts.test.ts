import { afterEach, describe, expect, it } from 'vitest';
import { BUILT_IN_FONTS, cssFamily, familiesOf, localFonts, matchFamilies, presentFonts } from './fonts';

const font = (family: string, style = 'Regular') => ({ family, style, fullName: `${family} ${style}`, postscriptName: `${family.replace(/ /g, '')}-${style}` });

describe('the device fonts', () => {
  afterEach(() => Reflect.deleteProperty(globalThis, 'queryLocalFonts'));

  it('are not listed where the browser cannot list them', () => {
    expect(localFonts()).toBeUndefined();
  });
  it('are listed one name per family, where the browser lists them', async () => {
    Reflect.set(globalThis, 'queryLocalFonts', () => Promise.resolve([font('Menlo', 'Bold'), font('Menlo'), font('Georgia')]));
    expect(await localFonts()?.()).toEqual(['Georgia', 'Menlo']);
  });
  it('fail as the browser fails (the permission refused)', async () => {
    Reflect.set(globalThis, 'queryLocalFonts', () => Promise.reject(new DOMException('denied', 'NotAllowedError')));
    await expect(localFonts()?.()).rejects.toThrow('denied');
  });
});

describe('font families', () => {
  it('are one entry per family, sorted, without an entry that names none', () => {
    expect(familiesOf([font('Noto Sans JP', 'Bold'), font('Courier New'), font('Noto Sans JP'), font('  '), { style: 'Regular' }, 'x', font('courier'), font('Font 10'), font('Font 9')])).toEqual([
      'courier',
      'Courier New',
      'Font 9',
      'Font 10',
      'Noto Sans JP'
    ]);
  });
  it('are found by any part of their name, case and width aside', () => {
    const all = ['Hiragino Mincho ProN', 'Hiragino Sans', 'Menlo', 'ＭＳ 明朝'];
    expect(matchFamilies(all, 'hira')).toEqual(['Hiragino Mincho ProN', 'Hiragino Sans']);
    expect(matchFamilies(all, ' MINCHO ')).toEqual(['Hiragino Mincho ProN']);
    expect(matchFamilies(all, 'ms')).toEqual(['ＭＳ 明朝']);
    expect(matchFamilies(all, '')).toEqual(all);
    expect(matchFamilies(all, 'Arial')).toEqual([]);
  });
  it('are written as one CSS string whatever their name holds', () => {
    expect(cssFamily('Hiragino Sans')).toBe('"Hiragino Sans"');
    expect(cssFamily('a"b\\c\nd')).toBe('"a\\"b\\\\c d"');
  });
});

describe('the built-in fonts this device draws', () => {
  // A stand-in for the canvas: how the first family of the value draws, if this "device" has it, else its generic family
  const device = (has: Record<string, string>) => (value: string) => {
    const [first = '', generic] = value.split(', ');
    return has[first.replace(/^"|"$/g, '')] ?? generic ?? first;
  };

  it('are those drawn otherwise than every generic family, in alphabetical order', () => {
    const measure = device({ Menlo: 'menlo', 'Hiragino Sans': 'hiragino', Optima: 'optima' });
    expect(presentFonts(['Optima', 'Missing Font', 'Hiragino Sans', 'Menlo'], measure)).toEqual(['Hiragino Sans', 'Menlo', 'Optima']);
  });
  it('leave out a name the system only maps to a generic family', () => {
    // Android: Arial is its sans-serif
    const measure = device({ Arial: 'sans-serif', Roboto: 'sans-serif', 'sans-serif-condensed': 'condensed' });
    expect(presentFonts(['Arial', 'Roboto', 'sans-serif-condensed'], measure)).toEqual(['sans-serif-condensed']);
  });
  it('are none where nothing but the generic families is drawn, or there is no canvas', () => {
    expect(presentFonts(BUILT_IN_FONTS.body, device({}))).toEqual([]);
    expect(presentFonts(BUILT_IN_FONTS.code, () => '')).toEqual([]);
  });
  it('are each listed once, and hold no Japanese mincho', () => {
    for (const list of Object.values(BUILT_IN_FONTS)) expect(new Set(list).size).toBe(list.length);
    expect(BUILT_IN_FONTS.body.filter((f) => /mincho|明朝|kyokasho|klee/i.test(f))).toEqual([]);
  });
});
