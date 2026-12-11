// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import { closeLayer, historySettled, moveLayer, openLayer, pushHash, registerRoute, setHash, type Layer } from './router';

/** Back, once the router has answered it and the history follows (history.back() is asynchronous) */
async function back() {
  const popped = new Promise<void>((r) => addEventListener('popstate', () => r(), { once: true }));
  history.back();
  await popped;
  await historySettled();
}

/** The layers open, as components hold them */
let open: Layer[] = [];
/** A layer: Back runs its close, which closes it, unless it `stays` (a change not saved, kept) */
function layer(address: string | null = null, stays = () => false) {
  const l: Layer = openLayer(() => {
    if (!stays()) shut(l);
  }, address);
  open.push(l);
  return l;
}
function shut(l: Layer) {
  open = open.filter((x) => x !== l);
  closeLayer(l);
}

let opened: string[] = [];
registerRoute({ pattern: /^#\/files\/(.*)$/, open: (m) => void opened.push(m[1] ?? '') });

describe('layers over the screen', () => {
  beforeEach(async () => {
    for (const l of open) shut(l);
    await historySettled();
    setHash('#/files/notes/');
    opened = [];
  });

  it('take a place each, which Back closes from the top, one at a time, leaving the screen as it was', async () => {
    const before = history.length;
    const settings = layer();
    layer();
    await historySettled();
    expect(history.length).toBe(before + 2);
    expect(location.hash).toBe('#/files/notes/');
    await back();
    expect(open).toEqual([settings]);
    await back();
    expect(open).toEqual([]);
    expect(location.hash).toBe('#/files/notes/');
    // The screen under them was never opened again
    expect(opened).toEqual([]);
  });

  it('give their place back when closed another way, so Back then leaves the screen', async () => {
    const l = layer();
    await historySettled();
    expect(history.state).toEqual({ layer: 1 });
    shut(l);
    await historySettled();
    expect(history.state).toBeNull();
  });

  it('hand their place on to a layer opened in the same moment (a menu opening a dialog)', async () => {
    const menu = layer();
    await historySettled();
    shut(menu);
    layer();
    await historySettled();
    expect(history.state).toEqual({ layer: 1 });
    // One Back closes it, back on the screen's place
    await back();
    expect(open).toEqual([]);
    expect(history.state).toBeNull();
  });

  it('show their address while open, following it, and the screen once closed', async () => {
    const l = layer('#/f/a');
    await historySettled();
    expect(location.hash).toBe('#/f/a');
    moveLayer(l, '#/f/b');
    await historySettled();
    expect(location.hash).toBe('#/f/b');
    // A layer over it without an address of its own shows the file's
    const confirm = layer();
    await historySettled();
    expect(location.hash).toBe('#/f/b');
    shut(confirm);
    shut(l);
    await historySettled();
    expect(location.hash).toBe('#/files/notes/');
  });

  it('keep their place when Back finds them staying', async () => {
    let keep = true;
    const l = layer('#/f/a', () => keep);
    await historySettled();
    await back();
    expect(open).toEqual([l]);
    expect(location.hash).toBe('#/f/a');
    expect(history.state).toEqual({ layer: 1 });
    keep = false;
    await back();
    expect(open).toEqual([]);
    expect(location.hash).toBe('#/files/notes/');
  });

  it('let the screen move under them, which takes its new place once they are gone', async () => {
    const l = layer();
    await historySettled();
    pushHash('#/files/trips/');
    shut(l);
    await historySettled();
    expect(location.hash).toBe('#/files/trips/');
    await back();
    expect(location.hash).toBe('#/files/notes/');
    expect(opened).toEqual(['notes/']);
  });
});
