// The names over what the model changed, in the view: each at the top of its object's box (the boxes are the overlay's),
// moved by the view as it draws. One that would cover another goes above it, and is left out without the room; the list of
// changes (workspace/ModelChanges.tsx) names them all, so these are for the eyes alone.
import { Vector3, type Box3, type PerspectiveCamera } from 'three';
import type { Mark } from '../../../lib/scene/turn';
import { kindsText } from '../labels';

export function MarkLabels({ marks }: { marks: readonly Mark[] }) {
  if (!marks.length) return null;
  return (
    <div aria-hidden="true" class="pointer-events-none absolute inset-0 overflow-hidden" data-marks>
      {marks.map((m) => (
        <p key={`${m.now ?? ''}|${m.was ?? ''}`} class="fade-in invisible absolute top-0 left-0 flex max-w-44 items-baseline gap-1.5 rounded-full border border-line bg-canvas/90 px-2 py-0.5 text-[11px]">
          <span class="truncate text-muted">{m.name}</span>
          <span class="shrink-0 font-medium text-ink-strong">{kindsText(m.kinds)}</span>
        </p>
      ))}
    </div>
  );
}

/** Puts each name over its box as the camera sees it, the nearest first */
export function placeMarks(host: HTMLElement, boxes: readonly (Box3 | null)[], camera: PerspectiveCamera, size: { width: number; height: number }): void {
  const labels = [...(host.querySelector('[data-marks]')?.children ?? [])].filter((x) => x instanceof HTMLElement);
  if (!labels.length) return;
  camera.updateMatrixWorld();
  const at = labels.flatMap((el, i) => {
    const box = boxes[i];
    if (!box) return [];
    const top = box.getCenter(new Vector3()).setY(box.max.y);
    const depth = -top.clone().applyMatrix4(camera.matrixWorldInverse).z;
    top.project(camera);
    return [{ el, depth, x: ((top.x + 1) / 2) * size.width, y: ((1 - top.y) / 2) * size.height, w: el.offsetWidth, h: el.offsetHeight }];
  });
  const placed: { x: number; y: number; w: number; h: number }[] = [];
  const shown = new Set<HTMLElement>();
  for (const { el, depth, x, y, w, h } of at.sort((a, b) => a.depth - b.depth)) {
    if (depth <= 0 || x < 0 || x > size.width || y < 0 || y > size.height) continue;
    const r = { x: Math.min(Math.max(x - w / 2, 4), size.width - w - 4), y: y - h - 4, w, h };
    const covered = () => placed.find((p) => p.x < r.x + r.w && r.x < p.x + p.w && p.y < r.y + r.h && r.y < p.y + p.h);
    // Above the one it would cover, while there is room
    for (let p = covered(); p && r.y >= 0; p = covered()) r.y = p.y - h - 2;
    if (r.y < 0) continue;
    placed.push(r);
    shown.add(el);
    // Not translate, which the fade in holds
    el.style.transform = `translate(${r.x}px, ${r.y}px)`;
  }
  for (const el of labels) el.style.visibility = shown.has(el) ? 'visible' : 'hidden';
}
