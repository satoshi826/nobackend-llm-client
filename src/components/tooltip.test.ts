// @vitest-environment jsdom
import { expect, it } from 'vitest';
import { installTooltips } from './tooltip';

it('shows on keyboard focus the text of a control that is cut off inside it, and nothing where all of it is seen', () => {
  installTooltips();
  document.body.innerHTML = '<button id="cut"><span style="text-overflow: ellipsis">A very long conversation title</span></button><button id="whole"><span style="text-overflow: ellipsis">Short</span></button>';
  const cut = document.querySelector('#cut span')!;
  Object.defineProperty(cut, 'innerText', { value: cut.textContent });
  Object.defineProperty(cut, 'scrollWidth', { value: 200 });
  // jsdom takes any focus for the keyboard's
  const focus = (id: string) => document.getElementById(id)!.focus();
  const shown = () => document.querySelector<HTMLElement>('.tooltip[data-shown]')?.textContent;
  focus('cut');
  expect(shown()).toBe('A very long conversation title');
  focus('whole');
  expect(shown()).toBeUndefined();
});
