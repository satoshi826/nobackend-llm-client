// The fetch page's question, asked in the terminal: read from the fetch page's own document, and answered by pressing
// its own buttons. The app's page has no part in it, so neither a model nor code in that page fetches without the user
import { fieldsOf, stringsOf } from '../src/lib/parse.ts';
import type { Page } from './browser.ts';
import type { Choice, Line } from './protocol.ts';

const FETCH = 'https://fetch.nbl.localhost';

/** Its words (without what remembers a site, which is not offered here), then its buttons: cancel, and go unless it only closes */
const READ = `(() => {
  const card = document.querySelector('#root > .card');
  const buttons = [...(card?.querySelectorAll(':scope > .btns > button') ?? [])];
  if (!buttons.length || buttons.some((b) => b.disabled)) return null;
  const all = [...card.children];
  const label = all.findIndex((el) => el.matches('label'));
  const said = all.filter((el, i) => !el.matches('.btns') && (label < 0 || i < label || el.matches('[role=alert]')));
  return { lines: said.map((el) => el.textContent), buttons: buttons.map((b) => b.textContent) };
})()`;

export interface FetchQuestion {
  /** The document it was read in: gone with the question */
  world: number;
  lines: Line[];
  choices: Choice[];
}

/** What the fetch page asks now; none while it loads or fetches */
export async function fetchQuestion(page: Page): Promise<FetchQuestion | undefined> {
  // The frame goes as the fetch ends
  const world = await page.worldIn(FETCH).catch(() => undefined);
  if (world === undefined) return undefined;
  const q = fieldsOf(await page.evaluate(READ, world).catch(() => undefined));
  const [cancel, go] = stringsOf(q.buttons);
  if (cancel === undefined) return undefined;
  const lines = stringsOf(q.lines).filter(Boolean);
  return {
    world,
    lines: lines.map((text, i) => ({ text, ...(i === 0 ? { as: 'strong' as const } : {}) })),
    choices: [...(go === undefined ? [] : [{ key: 'y', label: go }]), { key: 'n', label: cancel }]
  };
}

/** Presses the button of the question read: the page answers to nothing else */
export async function pressFetch(page: Page, q: FetchQuestion, go: boolean): Promise<void> {
  await page.evaluate(`document.querySelectorAll('#root > .card > .btns > button')[${go ? 1 : 0}].click()`, q.world).catch(() => undefined);
}

