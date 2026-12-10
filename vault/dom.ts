// DOM building for the key vault and the fetch page, which have no framework (docs/principles.md §5) and share
// vault/style.css

export type Child = Node | string | null | undefined | false;

/** An element with its attributes (a function is an event listener: onClick → click) and children (falsy ones left out) */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string | boolean | ((e: Event) => void)> = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (typeof v === 'function') el.addEventListener(k.replace(/^on/, '').toLowerCase(), v);
    else if (v === true) el.setAttribute(k, '');
    else if (v !== false) el.setAttribute(k, v);
  }
  for (const c of children) if (c) el.append(c);
  return el;
}

const SVG_NS = 'http://www.w3.org/2000/svg';

/** The app's trash icon (its path is the one in src/components/ui.tsx), drawn in the DOM since the pages' CSPs load no images */
export function trashIcon(): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  const attrs = { class: 'icon', viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.8', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' };
  for (const [k, v] of Object.entries(attrs)) svg.setAttribute(k, v);
  const path = document.createElementNS(SVG_NS, 'path');
  path.setAttribute('d', 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13');
  svg.append(path);
  return svg;
}

/** The page's #root, which its index.html always has */
export function pageRoot(): HTMLElement {
  const el = document.getElementById('root');
  if (!el) throw new Error('#root is missing');
  return el;
}
