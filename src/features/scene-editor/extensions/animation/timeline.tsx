// The animation mode's own parts, loaded when it first opens: the timeline (under the view; one line on a phone), the
// key marks beside the properties' values, and what the mode's commands do (play, key, step from key to key).
//
// The timeline runs from 0 to the clip's length; keys sit on frames. A press on it moves to that frame and a drag
// scrubs; a key is selected by a press (Shift adds), dragged sideways to move every selected key, and taken away with
// Delete. With the timeline focused, ← and → move the selected keys a frame, or the frame when none is selected.
import { effect, signal } from '@preact/signals';
import type { ComponentChildren } from 'preact';
import { useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { touchDevice } from '../../../../components/device';
import { MenuItem, Popover } from '../../../../components/menu';
import { Button, Chevron, cx, Icon, IconButton, Select } from '../../../../components/ui';
import { NumberField } from '../../../../components/ui/dense';
import { Switch } from '../../../../components/settings/settings-ui';
import { formatList, formatNumber } from '../../../../lib/i18n';
import { easedKeys, keyed, keysAt, keyTimes, movedKeys, withClip, withoutKeys, type KeyRef } from '../../../../lib/scene/animation';
import { activeClip, areTogether, isObjectTarget, targetKey } from '../../../../lib/scene/clips';
import { EASES, easesOf, materialsUnder, morphAt, reachable, type Clip, type Ease, type OtherTrack, type SceneState, type Track, type TrackTarget } from '../../../../lib/scene/model';
import { bonesIn } from '../../../../lib/scene/skeleton';
import type { Editor, IconSpec, ModeView } from '../../core/editor';
import { ICONS } from '../../icons';
import { EASE_ICONS, EASE_NAMES, targetName } from '../../labels';
import { t } from '../../texts';
import { CommandButton, CommandIcon, CommandIconButton } from '../../workspace/parts';

/** A new clip's length, in seconds */
const LENGTH = 5;
/** Room at each end of the timeline, so that a key at its start or end is whole, in CSS pixels */
const PAD = 10;
/** Two keys closer than this, in seconds, are at one time */
const SAME = 1e-4;
/** The width of the column of names, as the grid has it */
const NAMES = '10rem';

/** What an editor's animation mode keeps while it is open: playing, and the keys selected (neither is undone) */
class Timeline {
  readonly playing = signal(false);
  readonly selected = signal<readonly KeyRef[]>([]);
  private frame = 0;
  readonly editor: Editor;

  constructor(editor: Editor) {
    this.editor = editor;
    // Leaving the mode stops the playing
    effect(() => {
      if (editor.mode.value !== 'animation') this.pause();
    });
  }

  private get store() {
    return this.editor.store;
  }

  // Read from the stored scene: the one at a time is new for each frame, and would draw every key again
  get clip(): Clip | undefined {
    return activeClip(this.store.base.value.animation);
  }

  get fps(): number {
    return this.store.base.value.animation.fps;
  }

  get length(): number {
    return this.clip?.length ?? LENGTH;
  }

  /** The time of the frame nearest a time, within the clip */
  snap(time: number): number {
    return Math.min(Math.max(0, Math.round(time * this.fps)), Math.round(this.length * this.fps)) / this.fps;
  }

  toggle(): void {
    if (this.playing.value) this.pause();
    else this.play();
  }

  play(): void {
    if (this.playing.value) return;
    this.playing.value = true;
    // From the start again where it stands at the end; frame by frame, from where it is
    const from = this.store.time.value >= this.length - 1e-6 ? 0 : this.store.time.value;
    const began = performance.now();
    const tick = (now: number) => {
      if (!this.playing.value) return;
      const length = this.length;
      const frames = Math.floor(((now - began) / 1000) * this.fps);
      const at = length > 0 ? (from + frames / this.fps) % (length + 1 / this.fps) : 0;
      this.store.seek(Math.min(at, length));
      this.frame = requestAnimationFrame(tick);
    };
    this.store.seek(from);
    this.frame = requestAnimationFrame(tick);
  }

  pause(): void {
    if (!this.playing.value) return;
    this.playing.value = false;
    cancelAnimationFrame(this.frame);
  }

  toEnd(): void {
    this.store.seek(this.length);
  }

  /** To the next key after the time, or the one before it */
  stepKey(way: 1 | -1): void {
    const now = this.store.time.value;
    const times = keyTimes(this.clip?.tracks ?? []);
    const to = way > 0 ? times.find((x) => x > now + SAME) : times.reverse().find((x) => x < now - SAME);
    if (to !== undefined) this.store.seek(to);
  }

  /** Keys at the frame for where the selected objects are, how they are turned and sized; with none, for the shot */
  keySelection(): void {
    const { ids } = this.store.selection.value;
    const targets: TrackTarget[] =
      ids.length > 0
        ? ids.flatMap((object) => (['translation', 'rotation', 'scale'] as const).map((path) => ({ object, path })))
        : [{ camera: 'position' }, { camera: 'target' }];
    const time = this.snap(this.store.time.value);
    this.store.update((s) => keyed(s, targets, time));
  }

  /**
   * The keys the easing is chosen for: those selected on the timeline; else, for the selected objects and their
   * materials (with none, the shot and the sun), the keys what they do at this frame comes from
   */
  get easing(): readonly KeyRef[] {
    const selected = this.selected.value;
    // An undo may have taken away what was selected
    if (keysAt(this.store.scene.value.animation, selected).length > 0) return selected;
    const { ids } = this.store.selection.value;
    const materials = new Set(ids.flatMap((id) => materialsUnder(this.store.scene.value, id)));
    const chosen = (target: TrackTarget) => (isObjectTarget(target) ? ids.includes(target.object) : 'material' in target ? materials.has(target.material) : ids.length === 0);
    const now = this.store.time.value + SAME;
    return (this.clip?.tracks ?? []).flatMap((tr) => {
      if (!chosen(tr.target)) return [];
      const key = tr.keys.findLast((k) => k.time <= now);
      return key ? [{ track: targetKey(tr.target), time: key.time }] : [];
    });
  }

  ease(ease: Ease): void {
    this.store.update((s) => {
      const animation = easedKeys(s.animation, this.easing, ease);
      return animation === s.animation ? s : { ...s, animation };
    });
  }

  deleteSelected(): void {
    const refs = this.selected.value;
    if (refs.length === 0) return;
    if (this.store.update((s) => ({ ...s, animation: withoutKeys(s.animation, refs) }))) this.selected.value = [];
  }

  /** The selected keys moved by whole frames from where `from` had them: one step of undo with the moves before it under `key` */
  moveSelected(from: SceneState['animation'], refs: readonly KeyRef[], frames: number, key: string): KeyRef[] {
    const { animation, refs: moved } = movedKeys(from, refs, frames / this.fps);
    return this.store.update((s) => ({ ...s, animation }), key) ? moved : [...refs];
  }
}

const timelines = new WeakMap<Editor, Timeline>();

/** An editor's timeline, with the code that animates loaded */
export async function timelineOf(editor: Editor): Promise<Timeline> {
  await editor.store.loadAnimator();
  return timelineNow(editor);
}

function timelineNow(editor: Editor): Timeline {
  const made = timelines.get(editor) ?? new Timeline(editor);
  timelines.set(editor, made);
  return made;
}

/** What the animation mode adds, once the code that animates is loaded */
export async function open(editor: Editor): Promise<ModeView> {
  await timelineOf(editor);
  return { dock: TimelineDock, strip: TimelineStrip, mark: KeyMark };
}

// ---- rows ----

/** A group of rows: the tracks of an object, a material, the camera or the sun, under its name */
interface Group {
  id: string;
  name: string;
  icon: IconSpec;
  /** Shows it: an object selected, else its panel */
  open(editor: Editor): void;
  /** The object it is, if it is one */
  object?: string;
  tracks: Track[];
  /** What of it the clip moves that is not edited here */
  others: OtherTrack[];
}

function groupsOf(state: SceneState, clip: Clip | undefined): Group[] {
  const tracks = clip?.tracks ?? [];
  const groups: Group[] = [];
  const add = (group: Omit<Group, 'tracks' | 'others'>, own: (target: TrackTarget) => boolean) => {
    const its = tracks.filter((tr) => own(tr.target));
    if (its.length > 0) groups.push({ ...group, tracks: its, others: [] });
  };
  const shows = (panel: string) => (e: Editor) => {
    e.panel.value = panel;
  };
  add({ id: 'camera', name: t('panel.camera'), icon: ICONS.camera, open: shows('camera') }, (x) => 'camera' in x);
  add({ id: 'sun', name: t('light.sun'), icon: ICONS.sun, open: shows('light') }, (x) => 'sun' in x);
  const there = reachable(state);
  const bones = bonesIn(state);
  for (const id of there) add({ id, name: state.objects[id]?.name ?? id, icon: bones.has(id) ? ICONS.bone : ICONS.object, object: id, open: (e) => e.store.select(id) }, (x) => 'object' in x && x.object === id);
  for (const [id, material] of Object.entries(state.materials)) {
    const wears = (at: string) => state.objects[at]?.materials.includes(id) ?? false;
    const object = there.find(wears);
    // One of objects deleted alone has nothing to show for its keys; one the file holds unused does
    if (!object && Object.keys(state.objects).some(wears)) continue;
    const open = (e: Editor) => {
      if (!object) {
        shows('scene')(e);
        return;
      }
      // One worn by the object selected, or under it, leaves that selected
      const { active } = e.store.selection.value;
      if (!active || !materialsUnder(state, active).includes(id)) e.store.select(object);
      e.store.material.value = id;
      e.panel.value = 'material';
    };
    add({ id, name: material.name, icon: ICONS.material, open }, (x) => 'material' in x && x.material === id);
  }
  for (const other of clip?.others ?? []) {
    const id = `other:${other.of}`;
    const group = groups.find((g) => g.id === id);
    if (group) group.others.push(other);
    else groups.push({ id, name: other.of || t('file'), icon: ICONS.scene, open: shows('scene'), tracks: [], others: [other] });
  }
  return groups;
}

const isSelected = (selected: readonly KeyRef[], ref: KeyRef) => selected.some((r) => r.track === ref.track && Math.abs(r.time - ref.time) < SAME);

/** Frames between the ruler's numbers, so that they stand at least `room` pixels apart */
function rulerStep(perFrame: number, room: number): number {
  return [1, 2, 5, 10, 12, 24, 30, 48, 60, 120, 240, 480, 960, 1920].find((n) => n * perFrame >= room) ?? 3840;
}

// ---- the lane: where time runs across ----

/** The width of an element, followed */
function useWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => entry && setWidth(entry.contentRect.width));
    observer.observe(el);
    setWidth(el.clientWidth);
    return () => observer.disconnect();
  }, []);
  return { ref, width };
}

/** Time to x and back, across a lane `width` wide */
function scaleOf(timeline: Timeline, width: number) {
  const length = timeline.length;
  const span = Math.max(width - 2 * PAD, 1);
  return {
    x: (time: number) => PAD + (length > 0 ? (time / length) * span : 0),
    time: (x: number) => timeline.snap(((x - PAD) / span) * length),
    perFrame: length > 0 ? span / (length * timeline.fps) : span
  };
}

/** A press on the lane moves to that frame, and a drag scrubs */
function scrubber(timeline: Timeline, toTime: (x: number) => number) {
  return {
    onPointerDown: (e: PointerEvent) => {
      if (e.button !== 0 || !(e.currentTarget instanceof HTMLElement)) return;
      const el = e.currentTarget;
      el.setPointerCapture(e.pointerId);
      timeline.pause();
      const at = (ev: PointerEvent) => timeline.editor.store.seek(toTime(ev.clientX - el.getBoundingClientRect().left));
      at(e);
      const move = (ev: PointerEvent) => at(ev);
      const up = () => {
        el.removeEventListener('pointermove', move);
        el.removeEventListener('pointerup', up);
        el.removeEventListener('pointercancel', up);
      };
      el.addEventListener('pointermove', move);
      el.addEventListener('pointerup', up);
      el.addEventListener('pointercancel', up);
    }
  };
}

/** A key's diamond: pressed, it is selected (Shift adds); dragged, the selected keys move with it */
function KeyDiamond({ timeline, refs, x, perFrame, label, strong }: { timeline: Timeline; refs: KeyRef[]; x: number; perFrame: number; label: string; strong?: boolean }) {
  const selected = timeline.selected.value;
  const on = refs.length > 0 && refs.every((r) => isSelected(selected, r));
  return (
    <button
      type="button"
      aria-label={label}
      data-tip={label}
      aria-pressed={on}
      class="absolute top-1/2 grid size-6 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-md outline-none focus-visible:ring-2 focus-visible:ring-line-strong"
      style={{ left: `${x}px` }}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.stopPropagation();
        const el = e.currentTarget;
        el.setPointerCapture(e.pointerId);
        timeline.pause();
        const { editor } = timeline;
        const now = timeline.selected.value;
        const chosen = e.shiftKey ? (on ? now.filter((r) => !isSelected(refs, r)) : [...now, ...refs]) : on ? now : refs;
        timeline.selected.value = chosen;
        if (e.shiftKey) return;
        // A drag of the selected keys: one step of undo, taken back by Esc
        const from = editor.store.base.value.animation;
        const start = e.clientX;
        let frames = 0;
        let moved = chosen;
        const key = `keys:${start}:${e.timeStamp}`;
        const move = (ev: PointerEvent) => {
          const by = Math.round((ev.clientX - start) / perFrame);
          if (by === frames) return;
          frames = by;
          moved = timeline.moveSelected(from, chosen, by, key);
        };
        const end = () => {
          el.removeEventListener('pointermove', move);
          el.removeEventListener('pointerup', end);
          el.removeEventListener('pointercancel', cancel);
          editor.drag.value = null;
          timeline.selected.value = moved;
        };
        const cancel = () => {
          end();
          editor.store.cancel();
          timeline.selected.value = chosen;
        };
        editor.drag.value = { cancel };
        el.addEventListener('pointermove', move);
        el.addEventListener('pointerup', end);
        el.addEventListener('pointercancel', cancel);
      }}
    >
      <span aria-hidden="true" class={cx('size-2.5 rotate-45 rounded-[2px] border', on ? 'border-ink-strong bg-ink-strong' : strong ? 'border-ink bg-ink/70' : 'border-muted bg-muted/60')} />
    </button>
  );
}

/** The keys of some tracks in one lane, each time once */
function Lane({ timeline, tracks, name, x, perFrame, strong }: { timeline: Timeline; tracks: readonly Track[]; name: string; x: (time: number) => number; perFrame: number; strong?: boolean }) {
  const at = new Map<number, { refs: KeyRef[]; eases: Set<Ease> }>(keyTimes(tracks).map((time) => [Math.round(time / SAME), { refs: [], eases: new Set() }]));
  for (const track of tracks) {
    const k = targetKey(track.target);
    for (const { time, ease } of track.keys) {
      const here = at.get(Math.round(time / SAME));
      here?.refs.push({ track: k, time });
      here?.eases.add(ease);
    }
  }
  return (
    <>
      {[...at].map(([tick, { refs, eases }]) => (
        <KeyDiamond key={tick} timeline={timeline} refs={refs} x={x(tick * SAME)} perFrame={perFrame} strong={strong} label={t('anim.keyAt', { name, frame: formatNumber(Math.round(tick * SAME * timeline.fps)), easing: formatList([...eases].map((e) => t(EASE_NAMES[e]))) })} />
      ))}
    </>
  );
}

// ---- the dock ----

/** ← and → with the timeline focused: the selected keys a frame (or the frame), Delete takes the selected keys away */
function keysOf(timeline: Timeline) {
  return (e: KeyboardEvent) => {
    if (e.target instanceof HTMLElement && e.target.getAttribute('role') === 'slider') return;
    const way = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
    const { store } = timeline.editor;
    if (way !== undefined) {
      e.preventDefault();
      const refs = timeline.selected.value;
      if (refs.length > 0) timeline.selected.value = timeline.moveSelected(store.base.value.animation, refs, way, `nudge:${e.timeStamp}`);
      else store.seek(timeline.snap(store.time.value + way / timeline.fps));
    } else if ((e.key === 'Delete' || e.key === 'Backspace') && timeline.selected.value.length > 0) {
      e.preventDefault();
      timeline.deleteSelected();
    }
  };
}

function Transport({ timeline }: { timeline: Timeline }) {
  const playing = timeline.playing.value;
  return (
    <IconButton size="dense" label={t(playing ? 'anim.pause' : 'anim.play')} title={`${t(playing ? 'anim.pause' : 'anim.play')}  Space`} class="text-ink" onClick={() => timeline.toggle()}>
      {playing ? <CommandIcon icon={ICONS.pause} /> : <Icon name="play" />}
    </IconButton>
  );
}

function FrameField({ timeline, class: className }: { timeline: Timeline; class?: string }) {
  const { store } = timeline.editor;
  return (
    <div class={className}>
      <NumberField label={t('anim.frame')} value={Math.round(store.time.value * timeline.fps)} min={0} step={0.25} digits={0} format={(v) => formatNumber(v)} onChange={(v) => store.seek(timeline.snap(Math.round(v) / timeline.fps))} />
    </div>
  );
}

/** How the keys go on to the next ones: the choice they have, and a menu of the others (`bare`: its curve alone) */
function Easing({ timeline, bare }: { timeline: Timeline; bare?: boolean }) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLDivElement>(null);
  const eases = [...new Set(keysAt(timeline.editor.store.scene.value.animation, timeline.easing).map((k) => k.ease))];
  const [ease] = eases;
  const mixed = eases.length > 1;
  const name = !ease ? t('anim.easing') : mixed ? t('anim.mixed') : t(EASE_NAMES[ease]);
  const icon = <CommandIcon icon={mixed ? ICONS.easeMixed : EASE_ICONS[ease ?? 'inOut']} class="size-3.5 shrink-0" />;
  const press = { 'aria-haspopup': 'menu', 'aria-expanded': open, disabled: !ease, onClick: () => setOpen(!open) } as const;
  const label = ease ? t('anim.easingNow', { name }) : t('anim.easing');
  return (
    <div ref={anchor} class="shrink-0">
      {bare ? (
        <IconButton size="dense" label={label} {...press}>
          {icon}
        </IconButton>
      ) : (
        <Button size="dense" variant="outline" aria-label={label} title={t('anim.easingTip')} {...press}>
          {icon}
          {name}
          <Chevron open={open} class="size-3.5 shrink-0 text-faint" />
        </Button>
      )}
      {open && (
        <Popover anchor={anchor.current} onClose={() => setOpen(false)} placement="top-start" label={t('anim.easing')} class="w-52">
          {EASES.map((e) => (
            <MenuItem
              key={e}
              checked={!mixed && e === ease}
              icon={<Icon name="check" class={cx('mt-0.5 size-4 shrink-0', !mixed && e === ease ? 'text-ink-strong' : 'invisible')} />}
              onSelect={() => {
                setOpen(false);
                if (mixed || e !== ease) timeline.ease(e);
              }}
            >
              <span class="flex items-center gap-2">
                <CommandIcon icon={EASE_ICONS[e]} class="size-4 shrink-0 text-muted" />
                {t(EASE_NAMES[e])}
              </span>
            </MenuItem>
          ))}
        </Popover>
      )}
    </div>
  );
}

function TimelineDock({ editor }: { editor: Editor }) {
  const timeline = timelineNow(editor);
  const { store } = editor;
  // The stored scene, not the one at this time: it stays the same while the clip plays
  const scene = store.base.value;
  const { animation } = scene;
  const clip = activeClip(animation);
  const together = useMemo(() => areTogether(animation.clips), [animation.clips]);
  const groups = useMemo(() => groupsOf(scene, clip), [scene, clip]);
  const [folds, setFolds] = useState<ReadonlyMap<string, boolean>>(new Map());
  const { ids } = store.selection.value;
  const rows = useMemo(() => rowsOf(groups, folds, ids), [groups, folds, ids]);
  const sight = useRowsInSight(rows.length);
  // What gets selected in the view comes into sight here too
  useLayoutEffect(() => {
    const el = sight.ref.current;
    const row = rows.findIndex((r) => r.group.object !== undefined && ids.includes(r.group.object));
    if (!el || row < 0) return;
    const room = el.clientHeight - 2 * ROW;
    if (row * ROW < el.scrollTop || row * ROW > el.scrollTop + room) el.scrollTop = Math.max(0, row * ROW - ROW);
    // oxlint-disable-next-line react/exhaustive-deps -- only on a selection: unfolding a row or scrolling must not take the list away
  }, [ids]);
  const lane = useWidth();
  const scale = scaleOf(timeline, lane.width);
  const lastFrame = Math.round(timeline.length * timeline.fps);
  const step = rulerStep(scale.perFrame, 36);
  const setAnimation = (change: (a: SceneState['animation']) => SceneState['animation'], key: string) => store.update((s) => ({ ...s, animation: change(s.animation) }), key);
  const playhead = scale.x(store.time.value);
  const scrub = scrubber(timeline, scale.time);
  // Kept as they are while only the time goes on, for the clip to play
  const inSight = useMemo(
    () => rows.slice(sight.from, sight.to).map((row) => <RowView key={row.key} timeline={timeline} row={row} x={scale.x} perFrame={scale.perFrame} scrub={scrub} onFold={(key, open) => setFolds((was) => new Map(was).set(key, open))} />),
    // oxlint-disable-next-line react/exhaustive-deps -- the scale and the scrubber are made of the width, the length and the frame rate
    [rows, sight.from, sight.to, timeline, lane.width, clip, animation.fps]
  );
  return (
    <div class="flex min-h-0 flex-1 flex-col" onKeyDown={keysOf(timeline)}>
      <div class="flex h-9 shrink-0 items-center gap-1 overflow-x-auto border-b border-line px-1.5">
        <CommandIconButton editor={editor} id="anim.toStart" />
        <Transport timeline={timeline} />
        <CommandIconButton editor={editor} id="anim.toEnd" />
        <FrameField timeline={timeline} class="ml-1 w-16 shrink-0" />
        <span class="text-xs text-faint">/</span>
        <div class="w-16 shrink-0" data-edits>
          <NumberField label={t('anim.end')} value={lastFrame} min={1} step={0.25} digits={0} format={(v) => formatNumber(v)} onChange={(v) => setAnimation((a) => withClip(a, (c) => ({ ...c, length: Math.max(1, Math.round(v)) / a.fps }), LENGTH), 'anim:length')} />
        </div>
        <div class="w-20 shrink-0" data-edits>
          <NumberField label={t('anim.fps')} value={animation.fps} min={1} max={240} step={0.25} digits={0} unit="fps" format={(v) => formatNumber(v)} onChange={(v) => setAnimation((a) => ({ ...a, fps: Math.round(v) }), 'anim:fps')} />
        </div>
        {animation.clips.length > 1 && (
          <Select compact data-edits class="w-32 shrink-0" aria-label={t('anim.clip')} value={String(animation.active)} onChange={(e) => setAnimation((a) => ({ ...a, active: e.currentTarget.value === 'all' ? 'all' : Number(e.currentTarget.value) }), 'anim:clip')}>
            {together && <option value="all">{t('anim.all')}</option>}
            {animation.clips.map((c, i) => (
              <option key={i} value={String(i)}>
                {c.name}
              </option>
            ))}
          </Select>
        )}
        <CommandButton editor={editor} id="anim.key" class="ml-1 shrink-0" />
        <Easing timeline={timeline} />
        {timeline.selected.value.length > 0 && (
          <IconButton size="dense" label={t('anim.deleteKeys')} title={`${t('anim.deleteKeys')}  Delete`} class="text-muted hover:text-ink" onClick={() => timeline.deleteSelected()}>
            <Icon name="trash" />
          </IconButton>
        )}
        <label class="ml-auto flex shrink-0 items-center gap-2 pl-2 text-xs text-muted">
          {t('cmd.autoKey')}
          <Switch checked={store.autoKey.value} onChange={(on) => (store.autoKey.value = on)} />
        </label>
      </div>
      <div ref={sight.ref} onScroll={sight.onScroll} class="scroll-thin relative min-h-0 flex-1 overflow-y-auto overscroll-contain outline-none" tabIndex={0} aria-label={t('anim.tracks')}>
        <div class="relative grid min-h-full grid-cols-[10rem_1fr] content-start">
          {/* The ruler, kept in sight */}
          <div class="sticky top-0 z-10 h-6 border-b border-line bg-canvas" />
          <div ref={lane.ref} class="sticky top-0 z-10 h-6 cursor-ew-resize touch-none border-b border-line bg-canvas" {...scrub}>
            {lane.width > 0 &&
              Array.from({ length: Math.floor(lastFrame / step) + 1 }, (_, i) => i * step).map((f) => (
                <span key={f} aria-hidden="true" class="absolute top-1 -translate-x-1/2 text-[11px] text-faint tabular-nums" style={{ left: `${scale.x(f / timeline.fps)}px` }}>
                  {formatNumber(f)}
                </span>
              ))}
          </div>
          {groups.length === 0 && <p class="col-span-2 px-3 py-4 text-xs text-muted">{t('anim.empty')}</p>}
          <div class="col-span-2" style={{ height: `${sight.from * ROW}px` }} />
          {inSight}
          <div class="col-span-2" style={{ height: `${(rows.length - sight.to) * ROW}px` }} />
          {/* Where the scene is now, over every lane */}
          {lane.width > 0 && <div aria-hidden="true" class="pointer-events-none absolute top-0 bottom-0 z-20 w-px -translate-x-1/2 bg-ink-strong" style={{ left: `calc(${NAMES} + ${playhead}px)` }} />}
        </div>
      </div>
    </div>
  );
}

/** The most groups, and the most morph targets of an object, whose rows are open from the start */
const OPEN = 8;

/** One row of the timeline: a group's, its morph targets' (which are often many) or a track's */
type Row = { key: string; group: Group } & ({ kind: 'group'; open: boolean; tracks: readonly Track[] } | { kind: 'morphs'; open: boolean; tracks: readonly Track[] } | { kind: 'track'; track: Track; under: boolean } | { kind: 'other'; other: OtherTrack });

/** The groups' rows, without those folded: as `folds` has them, else open where there are few, or for what is selected */
function rowsOf(groups: readonly Group[], folds: ReadonlyMap<string, boolean>, selected: readonly string[]): Row[] {
  return groups.flatMap((group): Row[] => {
    const open = folds.get(group.id) ?? (groups.length <= OPEN || (selected.length <= OPEN && group.object !== undefined && selected.includes(group.object)));
    const head: Row = { key: group.id, group, kind: 'group', open, tracks: group.tracks };
    if (!open) return [head];
    const morphs = group.tracks.filter((tr) => 'object' in tr.target && morphAt(tr.target.path) !== undefined);
    const of = (tracks: readonly Track[], under = false) => tracks.map((track): Row => ({ key: `${group.id} ${targetKey(track.target)}`, group, kind: 'track', track, under }));
    const key = `${group.id} morphs`;
    const unfolded = folds.get(key) ?? morphs.length <= OPEN;
    return [
      head,
      ...of(group.tracks.filter((tr) => !morphs.includes(tr))),
      ...(morphs.length > 1 ? [{ key, group, kind: 'morphs', open: unfolded, tracks: morphs } satisfies Row] : []),
      ...(morphs.length === 1 || unfolded ? of(morphs, morphs.length > 1) : []),
      ...group.others.map((other, i): Row => ({ key: `${group.id} other ${i}`, group, kind: 'other', other }))
    ];
  });
}

/** A row's height in CSS pixels, as its classes have it */
const ROW = touchDevice ? 32 : 24;

/** Which of `count` rows are in sight of the element that scrolls them, and a few to each side: a skeleton's are too many to build them all */
function useRowsInSight(count: number) {
  const ref = useRef<HTMLDivElement>(null);
  const [sight, setSight] = useState({ from: 0, to: 0 });
  const look = () => {
    const el = ref.current;
    if (!el) return;
    const from = Math.floor(el.scrollTop / ROW / 4) * 4;
    const to = from + Math.ceil(el.clientHeight / ROW) + 8;
    setSight((was) => (was.from === from && was.to === to ? was : { from, to }));
  };
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const observer = new ResizeObserver(look);
    observer.observe(el);
    look();
    return () => observer.disconnect();
  }, []);
  const to = Math.min(count, sight.to);
  return { ref, onScroll: look, from: Math.max(0, Math.min(sight.from, to) - 4), to };
}

function RowView({ timeline, row, x, perFrame, scrub, onFold }: { timeline: Timeline; row: Row; x: (time: number) => number; perFrame: number; scrub: { onPointerDown: (e: PointerEvent) => void }; onFold: (key: string, open: boolean) => void }) {
  const { store } = timeline.editor;
  const { group } = row;
  const lane = (children: ComponentChildren) => (
    <div class="relative h-6 cursor-ew-resize touch-none border-b border-line/50 pointer-coarse:h-8" {...scrub}>
      {children}
    </div>
  );
  if (row.kind === 'group') {
    const chosen = group.object !== undefined && store.selection.value.ids.includes(group.object);
    return (
      <>
        <div class={cx('flex h-6 min-w-0 items-center border-b border-line/50 pr-1 text-xs font-medium pointer-coarse:h-8', chosen ? 'bg-glass-strong text-ink-strong' : 'text-ink hover:bg-glass')}>
          <button type="button" class="flex h-full min-w-0 flex-1 items-center gap-1.5 pl-2 text-left" onClick={() => group.open(timeline.editor)}>
            <CommandIcon icon={group.icon} class="size-3.5 shrink-0 text-faint" />
            <span class="truncate">{group.name}</span>
          </button>
          <button type="button" aria-expanded={row.open} aria-label={t('anim.values', { name: group.name })} class="grid h-full w-6 shrink-0 place-items-center rounded-md hover:bg-glass-strong pointer-coarse:w-9" onClick={() => onFold(row.key, !row.open)}>
            <Chevron open={row.open} />
          </button>
        </div>
        {lane(<Lane timeline={timeline} tracks={row.tracks} name={group.name} x={x} perFrame={perFrame} strong />)}
      </>
    );
  }
  if (row.kind === 'other') {
    const { other } = row;
    return (
      <>
        <TrackName name={other.path} eases={[other.interpolation]} />
        {lane(
          other.times.map((time) => (
            <span
              key={time}
              role="img"
              aria-label={t('anim.fixedKey', { name: `${group.name}・${other.path}`, frame: formatNumber(Math.round(time * timeline.fps)) })}
              class="absolute top-1/2 size-2 -translate-x-1/2 -translate-y-1/2 rotate-45 rounded-[1px] border border-muted"
              style={{ left: `${x(time)}px` }}
            />
          ))
        )}
      </>
    );
  }
  const values = (name: string, tracks: readonly Track[], fold: Pick<Parameters<typeof TrackName>[0], 'under' | 'open' | 'onToggle'>) => (
    <>
      <TrackName name={name} eases={[...new Set(tracks.flatMap(easesOf))]} {...fold} />
      {lane(<Lane timeline={timeline} tracks={tracks} name={`${group.name}・${name}`} x={x} perFrame={perFrame} />)}
    </>
  );
  if (row.kind === 'track') return values(targetName(row.track.target, store.base.value), [row.track], { under: row.under });
  return values(t('anim.morph'), row.tracks, { open: row.open, onToggle: () => onFold(row.key, !row.open) });
}

/** A track's name, and how it goes from key to key: a curve, or that its keys differ (each says its own). onToggle: a row that folds those under it */
function TrackName({ name, eases, under, open = false, onToggle }: { name: string; eases: readonly Ease[]; under?: boolean; open?: boolean; onToggle?: () => void }) {
  const [ease] = eases;
  const names = formatList(eases.map((e) => t(EASE_NAMES[e])));
  return (
    <span class={cx('flex h-6 min-w-0 items-center gap-1.5 border-b border-line/50 pr-2 text-xs text-muted pointer-coarse:h-8', under ? 'pl-10' : 'pl-7')}>
      {onToggle ? (
        <button type="button" aria-expanded={open} class="flex h-full min-w-0 flex-1 items-center gap-1 text-left hover:text-ink" onClick={onToggle}>
          <span class="truncate" data-tip={name}>
            {name}
          </span>
          <Chevron open={open} />
        </button>
      ) : (
        <span class="min-w-0 flex-1 truncate" data-tip={name}>
          {name}
        </span>
      )}
      <span class="shrink-0 text-[11px] text-faint" role="img" aria-label={names} data-tip={names}>
        {eases.length > 1 ? t('anim.mixed') : ease && <CommandIcon icon={EASE_ICONS[ease]} class="size-3.5" />}
      </span>
    </span>
  );
}

// ---- the strip: a phone's timeline in one line ----

function TimelineStrip({ editor }: { editor: Editor }) {
  const timeline = timelineNow(editor);
  const { store } = editor;
  const lane = useWidth();
  const scale = scaleOf(timeline, lane.width);
  const frame = Math.round(store.time.value * timeline.fps);
  const last = Math.round(timeline.length * timeline.fps);
  const times = keyTimes(timeline.clip?.tracks ?? []);
  return (
    <div class="flex min-w-0 flex-1 items-center gap-1.5">
      <Transport timeline={timeline} />
      <div
        ref={lane.ref}
        role="slider"
        tabIndex={0}
        aria-label={t('anim.timeline')}
        aria-valuenow={frame}
        aria-valuemin={0}
        aria-valuemax={last}
        class="relative h-8 min-w-0 flex-1 cursor-ew-resize touch-none rounded-lg border border-line bg-sunken outline-none focus-visible:border-line-strong"
        {...scrubber(timeline, scale.time)}
        onKeyDown={(e) => {
          const way = { ArrowLeft: -1, ArrowRight: 1, ArrowDown: -1, ArrowUp: 1 }[e.key];
          if (way === undefined) return;
          e.preventDefault();
          store.seek(timeline.snap(store.time.value + way / timeline.fps));
        }}
      >
        {lane.width > 0 &&
          times.map((time) => <span key={time} aria-hidden="true" class="absolute top-1/2 size-2 -translate-x-1/2 -translate-y-1/2 rotate-45 rounded-[1px] bg-muted" style={{ left: `${scale.x(time)}px` }} />)}
        {lane.width > 0 && <span aria-hidden="true" class="absolute inset-y-1 w-0.5 -translate-x-1/2 rounded-full bg-ink-strong" style={{ left: `${scale.x(store.time.value)}px` }} />}
      </div>
      <FrameField timeline={timeline} class="w-14 shrink-0" />
      <Easing timeline={timeline} bare />
      <CommandIconButton editor={editor} id="anim.key" />
    </div>
  );
}

// ---- marks beside the properties' values ----

/** Beside a value: whether it has a key at this frame (filled), elsewhere (outlined) or none (faint); pressed, a key is made or taken away */
function KeyMark({ editor, target }: { editor: Editor; target: TrackTarget }) {
  const timeline = timelineNow(editor);
  const { store } = editor;
  const time = timeline.snap(store.time.value);
  const track = timeline.clip?.tracks.find((tr) => targetKey(tr.target) === targetKey(target));
  const here = track?.keys.some((k) => Math.abs(k.time - time) < SAME) ?? false;
  const name = targetName(target, store.scene.value);
  return (
    <IconButton
      size="dense"
      label={t(here ? 'key.remove' : 'key.add', { name })}
      aria-pressed={here}
      class={cx('size-6 shrink-0 pointer-coarse:size-8', here ? 'text-ink-strong' : track ? 'text-ink' : 'text-faint hover:text-ink')}
      onClick={() => store.update((s) => (here ? { ...s, animation: withoutKeys(s.animation, [{ track: targetKey(target), time }]) } : keyed(s, [target], time)))}
    >
      <svg aria-hidden="true" viewBox="0 0 24 24" class="size-3">
        <path d="M12 3l9 9-9 9-9-9Z" fill={here ? 'currentColor' : 'none'} stroke="currentColor" stroke-width="2" stroke-linejoin="round" />
      </svg>
    </IconButton>
  );
}
