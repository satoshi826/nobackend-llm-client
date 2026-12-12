// What shows of an element for a moment after it goes (docs/design-system.md §3.5 `layer`): a copy drawn where it
// was, that takes no press, no focus and is not read, removed once it has moved out. Frames, videos and canvases are
// left out of it (a copied frame would load its page again): their place shows empty.

const REPLACED = 'iframe, video, audio, canvas, object, embed';

/** prepare: changes made to the copy before it is drawn */
export function ghost(el: HTMLElement, prepare?: (copy: HTMLElement) => void): HTMLElement {
  const copy = el.cloneNode(true);
  if (!(copy instanceof HTMLElement)) throw new Error('A copy of an element is an element');
  const from = [el, ...el.querySelectorAll<HTMLElement>('*')];
  const to = [copy, ...copy.querySelectorAll<HTMLElement>('*')];
  // Where each part was scrolled (a copy starts at the top)
  const scrolled = from.flatMap((x, i) => {
    const y = to[i];
    return y && (x.scrollTop || x.scrollLeft) ? [{ y, top: x.scrollTop, left: x.scrollLeft }] : [];
  });
  for (const x of copy.querySelectorAll<HTMLElement>(REPLACED)) {
    const box = document.createElement('div');
    box.className = x.className;
    const r = from[to.indexOf(x)]?.getBoundingClientRect();
    if (r) Object.assign(box.style, { width: `${r.width}px`, height: `${r.height}px` });
    x.replaceWith(box);
  }
  // Nothing of it is found as what it copies
  for (const x of [copy, ...copy.querySelectorAll('[id], [role]')]) {
    x.removeAttribute('id');
    x.removeAttribute('role');
  }
  const r = el.getBoundingClientRect();
  copy.inert = true;
  copy.setAttribute('aria-hidden', 'true');
  Object.assign(copy.style, {
    position: 'fixed',
    left: `${r.left}px`,
    top: `${r.top}px`,
    right: 'auto',
    bottom: 'auto',
    width: `${r.width}px`,
    height: `${r.height}px`,
    margin: '0',
    zIndex: '90',
    pointerEvents: 'none'
  });
  prepare?.(copy);
  document.body.append(copy);
  for (const s of scrolled) {
    s.y.scrollTop = s.top;
    s.y.scrollLeft = s.left;
  }
  return copy;
}

/** What opens under the pointer (a menu: class layer-enter) leaves as it came, in CSS (styles.css), on a copy of it */
export function leaveInCss(el: HTMLElement) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const copy = ghost(el, (c) => c.classList.replace('layer-enter', 'layer-leave'));
  const remove = () => copy.remove();
  copy.addEventListener('animationend', remove);
  // Never left behind (an animation that does not run: a hidden page)
  setTimeout(remove, 500);
}
