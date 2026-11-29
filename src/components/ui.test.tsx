// @vitest-environment jsdom
// What opens in place of its button takes the focus, and gives it back to the button as it closes
import { describe, expect, it } from 'vitest';
import { render } from 'preact';
import { act } from 'preact/test-utils';
import { useInPlace } from './ui';

function Editable() {
  const edit = useInPlace<HTMLButtonElement>();
  return edit.open ? (
    <div ref={edit.area} tabIndex={-1}>
      <p>Name</p>
      <input aria-label="name" />
      <button type="button" onClick={() => edit.close(true)}>
        Cancel
      </button>
    </div>
  ) : (
    <button ref={edit.control} type="button" onClick={edit.show}>
      Edit
    </button>
  );
}

describe('a form in place of its button', () => {
  it('takes the focus on its first field as it opens, and gives it back to the button as it closes', async () => {
    const box = document.createElement('div');
    document.body.append(box);
    Element.prototype.scrollIntoView = () => {};
    await act(() => render(<Editable />, box));
    await act(() => box.querySelector('button')!.click());
    expect(document.activeElement?.getAttribute('aria-label')).toBe('name');
    await act(() => box.querySelector('button')!.click());
    expect(document.activeElement?.textContent).toBe('Edit');
    render(null, box);
    box.remove();
  });
});
