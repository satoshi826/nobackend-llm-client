import { describe, expect, it } from 'vitest';
import { checkNames, cleanFileName, cleanFolderName, contentMime, fileMime, fitPath, freeDir, freeFolder, freePath, isInside, isTextMime, pathFits, pathFree, pathKey, spaceOf } from './paths';

const owners = [
  { id: '1', path: 'Todo/index.html' },
  { id: '2', path: 'notes.md' },
  { id: '3', path: 'pics/cat.png' }
];
const taken = spaceOf(owners);

/** What fn throws */
function thrown(fn: () => unknown): unknown {
  try {
    fn();
  } catch (e) {
    return e;
  }
  throw new Error('did not throw');
}

describe('paths', () => {
  it('cleans names into NFC, so a name from a Mac disk matches the one a model writes', () => {
    const nfd = 'が.md'; // が written as か + a combining mark
    expect(cleanFileName(nfd)).toBe('が.md');
    expect(cleanFolderName(' Site / ./css/../ ')).toBe('Site/css/');
    expect(cleanFolderName('../')).toBe('');
  });

  it('compares paths in NFC with case folded', () => {
    expect(pathKey('Todo/Index.HTML')).toBe('todo/index.html');
    expect(isInside('TODO/app.js', 'todo/')).toBe(true);
    expect(isInside('todo-2/app.js', 'todo/')).toBe(false);
  });

  it('keeps a path free only when no one has it, uses it as a folder, or is a file where it has a folder', () => {
    expect(pathFree('todo/index.html', taken)).toBe(false); // case differs only
    expect(pathFree('todo/index.html', taken, '1')).toBe(true); // the file itself
    expect(pathFree('pics', taken)).toBe(false); // a folder of another path
    expect(pathFree('notes.md/a.css', taken)).toBe(false); // under a file
    expect(pathFree('todo/style.css', taken)).toBe(true);
  });

  it('numbers a taken path or folder', () => {
    expect(freePath('notes.md', taken)).toBe('notes (2).md');
    expect(freePath('Todo/index.html', spaceOf([...owners, { id: '4', path: 'todo/index (2).html' }]))).toBe('Todo/index (3).html');
    expect(freePath('README', spaceOf([{ id: '1', path: 'readme' }]))).toBe('README (2)');
    expect(freeFolder('todo/', taken)).toBe('todo (2)/');
    expect(freeFolder('notes.md/', taken)).toBe('notes.md (2)/');
    expect(freeFolder('fresh/', taken)).toBe('fresh/');
    // A folder another chat works in is not free even while empty
    expect(freeFolder('fresh/', taken, (k) => k === 'fresh/')).toBe('fresh (2)/');
  });

  it('numbers the folder when one of a path\'s folders is a file, instead of trying names forever', () => {
    expect(freePath('notes.md/y.md', taken)).toBe('notes.md (2)/y.md');
    expect(freePath('notes.md/sub/y.md', taken)).toBe('notes.md (2)/sub/y.md');
    // What goes in the same folder goes in the same numbered one, which is used once it is there
    const more = spaceOf([...owners, { id: '4', path: 'notes.md (2)/y.md' }]);
    expect(freePath('notes.md/z.md', more)).toBe('notes.md (2)/z.md');
    expect(freeDir('notes.md/sub/', more)).toBe('notes.md (2)/sub/');
    // A number that is a file's is passed over, and so is a file deeper down
    expect(freeDir('notes.md/', spaceOf([...owners, { id: '4', path: 'notes.md (2)' }]))).toBe('notes.md (3)/');
    expect(freeDir('pics/cat.png/x/', taken)).toBe('pics/cat.png (2)/x/');
    expect(freeDir('todo/x/', taken)).toBe('todo/x/');
  });

  it('keeps every part of a folder, refusing one too deep or too long (a folder leaves room for a name)', () => {
    expect(cleanFolderName('a/b/c/d/e/f/g/h')).toBe('a/b/c/d/e/f/g/h/');
    expect(pathFits('a/b/c/d/e/f/g/')).toBe(true);
    expect(pathFits('a/b/c/d/e/f/g/h/')).toBe(false);
    expect(pathFits(`${'x'.repeat(179)}/`)).toBe(true);
    expect(pathFits(`${'x'.repeat(180)}/`)).toBe(false);
    expect(() => fitPath(`${'x'.repeat(180)}/`)).toThrow('180');
  });

  it('takes only names every disk takes: what is named is refused, what comes in is changed', () => {
    expect(pathFits('trip/a:b.md')).toBe(false);
    expect(pathFits('CON/notes.md')).toBe(false);
    expect(thrown(() => fitPath('trip/what?.md'))).toHaveProperty('english', expect.stringContaining('"what?.md" can\'t be used as a name'));
    expect(thrown(() => checkNames('a/b|c'))).toHaveProperty('english', expect.stringContaining('"b|c"'));
    expect(() => checkNames(' notes / x.md ')).not.toThrow();
    expect(cleanFileName('Q&A: plan?.md')).toBe('Q&A_ plan_.md');
    expect(cleanFolderName('aux/ends.')).toBe('aux_/ends/');
  });

  it('takes the room a number needs from the name\'s own base, never from a folder, and refuses when there is none', () => {
    const dir = `${'d'.repeat(60)}/${'e'.repeat(60)}/`;
    const full = `${dir}${'n'.repeat(200 - dir.length - 3)}.md`;
    const numbered = freePath(full, spaceOf([{ id: '1', path: full }]));
    expect(numbered.length).toBe(200);
    expect(numbered.startsWith(dir) && numbered.endsWith(' (2).md')).toBe(true);
    const deep = `${'d'.repeat(60)}/${'e'.repeat(60)}/${'f'.repeat(60)}/${'g'.repeat(12)}/a.md`;
    expect(deep.length).toBe(200);
    expect(() => freePath(deep, spaceOf([{ id: '1', path: deep }]))).toThrow('200');
    // A path already too long is numbered as it is (the caller refuses it)
    const over = `${dir}${'n'.repeat(150)}.md`;
    expect(freePath(over, spaceOf([{ id: '1', path: over }]))).toBe(`${dir}${'n'.repeat(150)} (2).md`);
  });
});

describe('a file\'s type where it comes in', () => {
  const blob = (x: string | Uint8Array<ArrayBuffer>) => new Blob([x]);
  it('takes the type it came with, else its extension\'s, else its bytes; a text type only for text', async () => {
    expect(await fileMime('scripts/fill.js', blob('console.log(1)'))).toBe('text/javascript');
    expect(await fileMime('reference/a.md', blob('# A'))).toBe('text/markdown');
    expect(await fileMime('LICENSE', blob('MIT'))).toBe('text/plain');
    expect(await fileMime('notes.pdf', blob('%PDF-1.4'))).toBe('application/pdf');
    expect(await fileMime('assets/logo.png', blob(new Uint8Array([0x89, 0x50, 0, 1])))).toBe('image/png');
    expect(await fileMime('data.md', blob(new Uint8Array([0xff, 0xfe, 0x41])))).toBe('application/octet-stream');
    expect(await fileMime('blob', blob(new Uint8Array([0, 1, 2])))).toBe('application/octet-stream');
    expect(await fileMime('photo', blob(new Uint8Array([0, 1])), 'image/jpeg; charset=x')).toBe('image/jpeg');
    expect(await fileMime('a.svg', blob('<svg/>'), 'image/svg+xml')).toBe('image/svg+xml');
    expect(isTextMime('image/svg+xml') && isTextMime('application/json') && !isTextMime('image/png')).toBe(true);
  });
  it('takes the application types that hold text as text, as servers send them (a library from a CDN, say)', async () => {
    for (const mime of ['application/javascript', 'application/x-javascript', 'application/ecmascript', 'application/ld+json', 'application/atom+xml', 'application/yaml', 'application/x-sh'])
      expect(isTextMime(mime), mime).toBe(true);
    for (const mime of ['application/octet-stream', 'application/pdf', 'application/zip', 'application/wasm', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'application/epub+zip'])
      expect(isTextMime(mime), mime).toBe(false);
    expect(await fileMime('three.min.js', blob('var THREE = {};'), 'application/javascript')).toBe('application/javascript');
    // Bytes that are not text are not kept as text, whatever the type says
    expect(await fileMime('three.min.js', blob(new Uint8Array([0, 1, 2])), 'application/javascript')).toBe('application/octet-stream');
  });
});

describe('a file\'s type where it is written, as on a disk', () => {
  const bytes = (...b: number[]) => new Uint8Array(b);
  const text = (t: string) => new TextEncoder().encode(t);
  const png = bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a);
  const ftyp = (brand: string) => new Uint8Array([0, 0, 0, 0x18, ...text('ftyp'), ...text(brand)]);
  it('is what its first bytes say, whatever its name', () => {
    expect(contentMime('hero.png', bytes(0xff, 0xd8, 0xff, 0xe0))).toBe('image/jpeg');
    expect(contentMime('hero.jpeg', png)).toBe('image/png');
    expect(contentMime('notes.md', png)).toBe('image/png');
    expect(contentMime('a.bin', new Uint8Array([...text('RIFF'), 0, 0, 0, 0, ...text('WEBP')]))).toBe('image/webp');
    expect(contentMime('doc.txt', text('%PDF-1.7\n'))).toBe('application/pdf');
    expect(contentMime('clip', ftyp('isom'))).toBe('video/mp4');
    expect(contentMime('pic.mp4', ftyp('avif'))).toBe('image/avif');
  });
  it('is a type in a container its name gives (a .docx is a zip, an .m4a or a .heic ISO media)', () => {
    expect(contentMime('report.docx', bytes(0x50, 0x4b, 0x03, 0x04))).toBe('application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    expect(contentMime('report.png', bytes(0x50, 0x4b, 0x03, 0x04))).toBe('application/zip');
    expect(contentMime('voice.m4a', ftyp('M4A '))).toBe('audio/mp4');
    expect(contentMime('photo.heic', ftyp('heic'))).toBe('image/heic');
  });
  it('is text of its name\'s type for text, else its name\'s type only where bytes cannot say it', () => {
    expect(contentMime('hero.jpeg', text('x\n'))).toBe('text/plain');
    expect(contentMime('data.csv', text('a,b'))).toBe('text/csv');
    expect(contentMime('song.mp3', bytes(0x49, 0x44, 0x33, 0xff))).toBe('audio/mpeg');
    expect(contentMime('font.ttf', bytes(0, 1, 0, 0))).toBe('font/ttf');
    expect(contentMime('hero.png', bytes(0, 1, 0xff))).toBe('application/octet-stream');
    expect(contentMime('notes.md', bytes(0, 1, 0xff))).toBe('application/octet-stream');
  });
});
