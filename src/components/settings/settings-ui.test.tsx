// @vitest-environment jsdom
// A setting's help: a button beside its name that names the setting and is described by the text, outside the switch's
// name; its text shows in the app's tooltip on a press, and a second tap hides it
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { render } from 'preact';
import { act } from 'preact/test-utils';
import { ToggleRow } from './settings-ui';
import { installTooltips } from '../tooltip';

const box = document.createElement('div');
document.body.append(box);
const shown = () => document.querySelector<HTMLElement>('.tooltip[data-shown]')?.textContent ?? null;
/** A press as a browser sends it: pointerdown, then click */
const press = (el: Element, pointerType: string) => {
  el.dispatchEvent(Object.assign(new Event('pointerdown', { bubbles: true }), { pointerType }));
  el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
};

beforeAll(() => installTooltips());
afterEach(() => render(null, box));

describe('a setting with help', () => {
  it('names the switch by its name and hint only, and the help button by the setting, described by its text', async () => {
    await act(() => render(<ToggleRow checked={false} onChange={() => {}} label="Smooth scrolling" hint="Costs nothing" help="The wheel glides to a stop." />, box));
    const sw = box.querySelector('[role="switch"]')!;
    const labels = [...document.querySelectorAll(`label[for="${sw.id}"]`)].map((l) => l.textContent);
    expect(labels).toEqual(['Smooth scrolling', 'Costs nothing']);
    const help = box.querySelector('button')!;
    // "Help: …" in the UI's language
    expect(help.getAttribute('aria-label')).toMatch(/Smooth scrolling$/);
    expect(help.closest('label')).toBeNull();
    expect(document.getElementById(help.getAttribute('aria-describedby')!)?.textContent).toBe('The wheel glides to a stop.');
  });

  it('shows its text on a press, and a second tap hides it', async () => {
    await act(() => render(<ToggleRow checked={false} onChange={() => {}} label="Smooth scrolling" help="The wheel glides to a stop." />, box));
    const help = box.querySelector('button')!;
    press(help, 'touch');
    expect(shown()).toBe('The wheel glides to a stop.');
    press(help, 'touch');
    expect(shown()).toBeNull();
    press(help, 'mouse');
    expect(shown()).toBe('The wheel glides to a stop.');
    // A press elsewhere hides it
    document.body.dispatchEvent(Object.assign(new Event('pointerdown', { bubbles: true }), { pointerType: 'touch' }));
    expect(shown()).toBeNull();
  });
});
