// The app's trash icon (its path is the one in src/components/ui.tsx) for the vault and the fetch page, which share
// vault/style.css: drawn in the DOM, since their CSPs load no images
const SVG_NS = 'http://www.w3.org/2000/svg';

export function trashIcon(): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  const attrs = { class: 'icon', viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.8', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' };
  for (const [k, v] of Object.entries(attrs)) svg.setAttribute(k, v);
  const path = document.createElementNS(SVG_NS, 'path');
  path.setAttribute('d', 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13');
  svg.append(path);
  return svg;
}
