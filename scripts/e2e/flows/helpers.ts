// What a flow is, and the steps and sample files that flows of more than one module share
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { crc32, deflateRawSync, deflateSync } from 'node:zlib';
import type { BrowserContext, FileChooser, Page, Request } from 'playwright';
import { fieldsOf, listOf } from '../../../src/lib/parse.ts';

export interface FlowContext {
  page: Page;
  /** The app's address */
  url: string;
  /** The mock providers' address (scripts/mock/), on this machine */
  mock: string;
  /** Another browser that has never opened the app, watched like the first; with phone, a phone's browser in this engine */
  newContext(o?: { phone?: boolean }): Promise<BrowserContext>;
  /** The flow's own folder for downloads, removed after the run */
  tmp: string;
  /** For a flow that deploys: serves a new release in place of the one served, the same app with every file under assets/ renamed */
  deploy(): Promise<void>;
  /** Runs the accessibility checks on what the page shows now (../a11y.ts), in Chromium only: elsewhere it does nothing */
  a11y(screen: string): Promise<void>;
  /** Goes through what the page shows now with Tab and Shift+Tab, and checks that what takes the focus is in view (../focus.ts) */
  focus(screen: string): Promise<void>;
  /**
   * Saves a screenshot of what the page shows now, at its width and (unless phone is false) at a phone's, for a person
   * to look at; moving: as it is, mid-animation (at its width only), not with every animation run to its end
   */
  shot(name: string, o?: { phone?: boolean; moving?: boolean }): Promise<void>;
}

export interface Flow {
  name: string;
  label: string;
  /** Console errors and uncaught errors the flow causes on purpose (parts of their text) */
  expected?: string[];
  /** Sites the flow serves itself (with routes) that the fetch page, and only it, may request */
  reach?: string[];
  /** Sites the flow serves (with routes) that the sandbox's pages, and only they, may request */
  sandboxReach?: string[];
  /** Every flow with a limit on how long the app takes has this: it runs with no other flow beside it, whose load would count too */
  alone?: boolean;
  /** Every flow that draws in 3D most of its time has this: without a GPU (CI) one takes most of the machine, so no two of them run side by side */
  draws3d?: boolean;
  /** Every flow that is about the path tracer has this: CI leaves it out, as its machines have no GPU and draw a few grainy samples in the time */
  pathTracer?: boolean;
  /** Calls deploy(): runs on a server and a copy of the build of its own, which no other flow loads */
  deploys?: boolean;
  /** Build values on top of the mock providers' (a relay, say): runs on a build made with them, shared by the flows that ask for the same */
  env?: Record<string, string>;
  run(c: FlowContext): Promise<void>;
}

/**
 * Waits until what a press moved has moved (src/state/screen/motion.ts: the page's animations that end, not the background's):
 * a person, slower than a flow, presses what has come to rest
 */
export const moved = (page: Page) =>
  page.evaluate(async () => {
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const moving = document.getAnimations().filter((a) => a.effect?.getComputedTiming().endTime !== Infinity);
    await Promise.all(moving.map((a) => a.finished.catch(() => {})));
  });

/** What a promise gives, or a failure that names it when it is not there within ms: Playwright puts no limit on what a page evaluates */
export async function within<T>(ms: number, what: string, v: Promise<T> | T): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, fail) => (timer = setTimeout(() => fail(new Error(`Timed out waiting for ${what}`)), ms)));
  try {
    return await Promise.race([v, late]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * How long a flow waits for anything it does not give a limit of its own: so long that a busy machine (CI's have no GPU
 * and few cores) meets it, as it only decides how soon a flow that fails says so. What the app must do within a time
 * is checked as such
 */
export const WAIT_MS = 60_000;

/** Waits until check() returns a truthy value; fails with what it waited for */
export async function until<T>(what: string, check: () => Promise<T> | T, timeout = WAIT_MS): Promise<NonNullable<T>> {
  const end = Date.now() + timeout;
  for (;;) {
    const v = await within(Math.max(end - Date.now(), 1000), what, check());
    if (v) return v;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

/** v, which the flow needs; fails naming what is missing when it is not there */
export function found<T>(v: T | null | undefined, what: string): T {
  if (v === null || v === undefined) throw new Error(`No ${what}`);
  return v;
}

/** The messages of a chat request, as the app sent them: each one's role and content */
export const sentMessages = (r: Request) =>
  listOf(fieldsOf(r.postDataJSON()).messages).map((m) => {
    const { role, content } = fieldsOf(m);
    return { role, content };
  });

export const vault = (page: Page, title: string) => page.frameLocator(`iframe[title="${title}"]`);

/**
 * Opens a connection in Settings → Connections and keys, where all are folded at first: its key, and its own settings.
 * Waits until it has unfolded: Playwright takes a button in the key vault's frame for at rest while the frame moves, and
 * a press whose button moves away before it is let go is no click
 */
export async function openConnection(page: Page, name: string) {
  await openSettings(page, 'Connections and keys');
  await page.getByRole('dialog', { name: 'Settings' }).getByRole('button', { name: new RegExp(`^${name}`), expanded: false }).click();
  await moved(page);
}

/** First run: choose Venice and save the mock key in the key vault; a11y, when given, checks each step */
export const addVenice = (page: Page, a11y?: FlowContext['a11y']) => addFirstProvider(page, /Venice\.ai/, 'mock-key', a11y);

/** First run: choose a provider and save its mock key in the key vault */
export async function addFirstProvider(page: Page, name: RegExp, key: string, a11y?: FlowContext['a11y']) {
  await page.getByRole('button', { name }).click();
  const keys = vault(page, 'Key settings');
  await keys.getByRole('textbox').waitFor();
  await a11y?.('key entry');
  await keys.getByRole('textbox').fill(key);
  await keys.getByRole('button', { name: /save/i }).click();
  await page.locator('iframe[title="Key settings"]').waitFor({ state: 'detached' });
  await composer(page).waitFor();
}

/**
 * Opens the Files tab and waits until the main area shows it: the screen chosen is drawn a frame after the press, and
 * until then the one before (the chat) is still there, with the names a model just wrote in it
 */
export async function openFilesTab(page: Page) {
  await page.getByRole('tab', { name: 'Files' }).click();
  await page.getByRole('main').getByRole('tablist', { name: 'Layout' }).waitFor();
}

/**
 * The name of a file or folder on its entry in the Files tab, there once an upload is done: until then its name shows
 * on a mark in its place, which opens nothing
 */
export const entryName = (page: Page, name: string) => page.getByRole('main').locator('[data-entry]').getByText(name, { exact: true });

/** The preview every file and image opens in, over the screen it was opened from */
export const previewLayer = (page: Page) => page.getByRole('dialog', { name: 'Preview', exact: true });

export const composer = (page: Page) => page.getByRole('textbox', { name: 'Message' });

/**
 * Waits until the screen part a press changes has moved (src/state/screen/motion.ts marks what comes in data-motion-in, and
 * the copy of what goes data-motion-out): a swap from a list changes a frame after the press (it waits for the frame
 * that draws the choice first), which a person, slower than a flow, never sees
 */
export async function changed(page: Page) {
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => setTimeout(r))));
  await page.waitForFunction(() => !document.querySelector('[data-motion-in], [data-motion-out]'));
}

/**
 * Sends a message (once the Send button is enabled: the model list has arrived), and waits until it is shown. Typed
 * once the conversation just chosen shows
 */
export async function send(page: Page, text: string) {
  await changed(page);
  await composer(page).fill(text);
  await page.getByRole('button', { name: 'Send' }).click();
  await page.locator('[data-message-id]').filter({ hasText: text }).first().waitFor();
}

/**
 * Calls a tool by hand (the mock's "#call"), pressing Run on its card, and gives back its whole result as the next
 * request sends it to the model
 */
export async function toolResult(page: Page, tool: string, args: unknown): Promise<string> {
  const line = `#call ${tool} ${JSON.stringify(args)}`;
  await send(page, line);
  const sent = page.waitForRequest((r) => r.method() === 'POST' && /chat\/completions/.test(r.url()) && sentMessages(r).at(-1)?.role === 'tool');
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  const result = String(sentMessages(await sent).at(-1)?.content ?? '');
  await settled(page);
  return result;
}

/** The reply has ended and is saved (the composer's Stop button turns back into Send) */
export const settled = (page: Page) => page.getByRole('button', { name: 'Stop', exact: true }).waitFor({ state: 'detached' });

/** The mock's plain answer to a message (scripts/mock/venice-chat.mjs), complete */
export const answer = (page: Page, message: string) => page.locator('[data-message-id]').filter({ hasText: 'モック応答' }).filter({ hasText: message }).getByText('temperature');

/** Ends the mock's answer to a message with #until, which goes on till then however long the flow's steps take */
export async function answerEnds(mock: string, message: string) {
  await until(`the answer to "${message}" to begin`, async () => (await fetch(`${mock}/api/v1/chat/ends?${new URLSearchParams({ message })}`)).ok);
}

/** Sends a message and waits until the mock's answer to it is complete and saved */
export async function ask(page: Page, message: string) {
  await send(page, message);
  await answer(page, message).waitFor();
  await settled(page);
}

/** A provider, and a conversation with one complete answer */
export async function conversation(page: Page, url: string, message: string) {
  await page.goto(url);
  await addVenice(page);
  await ask(page, message);
}

export const modelButton = (page: Page) => page.getByRole('button', { name: /^Choose a model:/ });

export async function pickModel(page: Page, name: string) {
  await modelButton(page).click();
  const picker = page.getByRole('dialog', { name: 'Choose a model' });
  await picker.getByRole('button', { name: new RegExp(`^${name}`) }).last().click();
  await page.getByRole('button', { name: `Choose a model: ${name}` }).waitFor();
}

/** Whether any record in the page's IndexedDB databases, in the default storage or a bucket, holds the text as it is */
export const stored = (page: Page, text: string) =>
  page.evaluate(async (text) => {
    const read = (db: IDBDatabase, name: string) =>
      new Promise<unknown[]>((ok, fail) => {
        const r = db.transaction(name).objectStore(name).getAll();
        r.onsuccess = () => ok(r.result);
        r.onerror = () => fail(r.error);
      });
    const places = [indexedDB];
    for (const name of (await navigator.storageBuckets?.keys()) ?? []) {
      const bucket = await navigator.storageBuckets?.open(name);
      if (bucket) places.push(bucket.indexedDB);
    }
    for (const place of places) {
      for (const { name } of await place.databases()) {
        if (!name) continue;
        const db = await new Promise<IDBDatabase>((ok, fail) => {
          const r = place.open(name);
          r.onsuccess = () => ok(r.result);
          r.onerror = () => fail(r.error);
        });
        for (const store of db.objectStoreNames) if (JSON.stringify(await read(db, store)).includes(text)) return `${name}/${store}`;
        db.close();
      }
    }
    return null;
  }, text);

/** Below sm, Settings open on a list of the tabs, each a button that opens its page */
const onPhone = (page: Page) => found(page.viewportSize(), 'viewport size').width < 640;

/** A tab of the open Settings: a tab beside the page, or on a phone a row of the list (named by its label and what it shows) */
const settingsTab = (page: Page, tab: string) =>
  onPhone(page) ? page.getByRole('dialog', { name: 'Settings' }).getByRole('button', { name: new RegExp(`^${tab}`) }) : page.getByRole('tab', { name: tab });

export async function openSettings(page: Page, tab: string) {
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await settingsTab(page, tab).click();
}

export async function exportBackup(page: Page, file: string) {
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export backup' }).click();
  await (await download).saveAs(file);
  return readFileSync(file, 'utf8');
}

/**
 * Opens the file picker with open() and picks files in it. The wait for the picker starts before open(); when open()
 * fails, its error is the flow's, and the wait's, later, is dropped instead of ending the whole run
 */
export async function pickFiles(page: Page, open: () => Promise<void>, files: Parameters<FileChooser['setFiles']>[0]) {
  const chooser = page.waitForEvent('filechooser');
  chooser.catch(() => {});
  await open();
  await (await chooser).setFiles(files);
}

/** Opens the dialog of a new folder where the Files tab is: from the end of what is there, or from the buttons of an empty folder */
export async function askNewFolder(page: Page) {
  const main = page.getByRole('main');
  const first = main.getByRole('button', { name: 'New folder', exact: true });
  const add = main.getByRole('button', { name: 'Add here' });
  await first.or(add).waitFor();
  if (await first.count()) return first.click();
  await add.click();
  await page.getByRole('menuitem', { name: 'New folder' }).click();
}

/** Imports a backup in Settings → Privacy and data */
export async function importBackup(page: Page, file: string) {
  await pickFiles(page, () => page.getByRole('button', { name: 'Import', exact: true }).click(), file);
  await page.getByText(/^Imported conversations: 1\b/).waitFor();
}

/**
 * A one-page PDF with a line in a standard font and a line in a Japanese font that is not embedded, whose text pdf.js
 * can only read with its character maps (UniJIS-UCS2-H, Adobe-Japan1-UCS2)
 */
export function samplePdf(): string {
  const content = 'BT /F1 14 Tf 20 150 Td (Hello from a PDF) Tj ET\nBT /F2 14 Tf 20 120 Td <30533093306B3061306F> Tj ET';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Type /Font /Subtype /Type0 /BaseFont /HeiseiMin-W3 /Encoding /UniJIS-UCS2-H /DescendantFonts [7 0 R] >>',
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    '<< /Type /Font /Subtype /CIDFontType0 /BaseFont /HeiseiMin-W3 /CIDSystemInfo << /Registry (Adobe) /Ordering (Japan1) /Supplement 2 >> /FontDescriptor 8 0 R >>',
    '<< /Type /FontDescriptor /FontName /HeiseiMin-W3 /Flags 4 /FontBBox [0 -200 1000 900] /ItalicAngle 0 /Ascent 880 /Descent -120 /CapHeight 700 /StemV 80 >>'
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = objects.map((o, i) => {
    const at = pdf.length;
    pdf += `${i + 1} 0 obj\n${o}\nendobj\n`;
    return at;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  return pdf + `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
}

/**
 * Attaches the sample PDF from the device (kept as a PDF), sends it, and waits until its text, both lines, read by the
 * PDF worker, is stored with the message
 */
export async function attachPdf(page: Page, tmp: string) {
  const file = join(tmp, 'sample.pdf');
  writeFileSync(file, samplePdf());
  await pickFiles(page, async () => {
    await page.getByRole('button', { name: 'Attach', exact: true }).click();
    await page.getByRole('menuitem', { name: 'From this device…' }).click();
  }, file);
  // Read once its size shows (its text is taken out first)
  await page.getByRole('button', { name: 'Remove sample.pdf' }).locator('xpath=..').getByText(/\d KB/).waitFor();
  await send(page, 'この PDF を読んで');
  await settled(page);
  await until('the PDF text to be stored', async () => (await stored(page, 'Hello from a PDF')) && stored(page, 'こんにちは'));
}

/** A 16×16 PNG of one colour, as bytes */
export function samplePng(): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), 8 + data.length);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(16, 0);
  header.writeUInt32BE(16, 4);
  header.writeUInt8(8, 8);
  header.writeUInt8(2, 9);
  const rows = Buffer.concat(Array.from({ length: 16 }, () => Buffer.concat([Buffer.from([0]), Buffer.alloc(48, 0x80)])));
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}

/** A zip as other tools write one: each entry deflated (the app inflates it in the browser) */
export function deflatedZip(entries: Record<string, string>): Buffer {
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [entry, text] of Object.entries(entries)) {
    const name = Buffer.from(entry);
    const plain = Buffer.from(text);
    const packed = deflateRawSync(plain);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc32(plain), 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(plain.length, 22);
    local.writeUInt16LE(name.length, 26);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE(20, 4);
    c.writeUInt16LE(20, 6);
    c.writeUInt16LE(8, 10);
    c.writeUInt32LE(crc32(plain), 16);
    c.writeUInt32LE(packed.length, 20);
    c.writeUInt32LE(plain.length, 24);
    c.writeUInt16LE(name.length, 28);
    c.writeUInt32LE(offset, 42);
    parts.push(local, name, packed);
    central.push(c, name);
    offset += 30 + name.length + packed.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(entries).length, 8);
  end.writeUInt16LE(Object.keys(entries).length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, cd, end]);
}
