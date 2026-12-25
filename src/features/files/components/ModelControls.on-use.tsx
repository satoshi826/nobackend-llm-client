// The controls over a 3D model's view (ModelFile.tsx): its sides on a small cube, its time line, and a drawer at its foot with
// the rest, a tab each (ModelTabs.tsx). They change how it looks here only, never its file. What stands over the view's
// edges is told to it, so that the model stays in sight in the rest of it
import { useContext, useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { InPane } from '../../../components/preview/Preview';
import { Collapse, cx, Icon, IconButton, IconPath, LineTabs, Mark } from '../../../components/ui';
import type { ModelPart } from '../../../lib/scene/named-parts';
import { toolsOpen } from '../../../state/screen/pane';
import { layoutWidth, sheetStop } from '../../../state/screen/ui';
import { CompareLine } from './CompareLine';
import { t } from './model-view-messages';
import { TABS, type ModelTools, type TabId } from './ModelTabs';
import { ModelTimeline } from './ModelTimeline';
import { PIN, PointBar, usePointing } from './PointBar';
import { SideCube } from './SideCube';

export { pressed } from './PointBar';

const PANEL = 'model-tools';
/** What stands at the view's top corners in the pane (its bar), in CSS pixels */
const BAR = 60;
const MARGIN = 10;
const ROW_BUTTON = 'flex h-11 items-center gap-2 rounded-full px-3 @min-[24rem]:px-4 text-sm font-medium whitespace-nowrap transition duration-200 hover:bg-glass-strong active:scale-[.97]';

/** clips: their names; together: whether they can play as one; parts: what a press can point at */
export function ModelControls({ clips, together, parts, working, ...tools }: ModelTools & { clips: readonly string[]; together: boolean; parts: readonly ModelPart[]; working: boolean }) {
  const { f, viewing, onChange, facts } = tools;
  const tabs = TABS.filter((x) => !('when' in x) || x.when(f));
  const inPane = useContext(InPane);
  const pointing = usePointing(f, parts, onChange);
  const [tab, setTab] = useState<TabId>(TABS[0].id);
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const foot = useRef<HTMLDivElement>(null);
  /** Where the focus goes as the drawer opens or closes: its tab, or what opened it */
  const focus = useRef<string | null>(null);
  useLayoutEffect(() => {
    const el = foot.current;
    if (!el) return;
    const cover = () => onChange({ covered: { top: inPane ? BAR : MARGIN, right: MARGIN, bottom: el.offsetHeight + MARGIN, left: MARGIN } });
    cover();
    // In the next frame: what it changes may resize what is observed around it
    let frame = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(cover);
    });
    observer.observe(el);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
    // oxlint-disable-next-line react/exhaustive-deps -- onChange only writes
  }, [inPane]);
  useLayoutEffect(() => {
    const to = focus.current;
    focus.current = null;
    if (to) root.current?.querySelector<HTMLElement>(to)?.focus({ preventScroll: true });
  }, [open]);
  const show = (on: boolean, from: Element | null, to?: TabId) => {
    if (inPane) toolsOpen(on, from);
    focus.current = on ? '[role="tab"][aria-selected="true"]' : `[data-opens="${opener.current}"]`;
    if (to) setTab(to);
    setOpen(on);
  };
  const opener = useRef('all');
  // The user put the sheet back at half: no room for the drawer there
  const half = inPane && layoutWidth.value === 'phone' && sheetStop.value !== 'full';
  useEffect(() => {
    if (half) setOpen(false);
  }, [half]);
  // Esc in the drawer closes it, before the preview around it closes, whose own Esc runs on the way down too
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || !(e.target instanceof Element) || !root.current?.contains(e.target)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      show(false, e.target);
    };
    addEventListener('keydown', onKey, true);
    return () => removeEventListener('keydown', onKey, true);
    // oxlint-disable-next-line react/exhaustive-deps -- show only writes
  }, [open]);
  const openFrom = (id: TabId, from: string) => (e: MouseEvent) => {
    opener.current = from;
    show(true, e.currentTarget instanceof Element ? e.currentTarget : null, id);
  };
  const { id: shown, Body } = tabs.find((x) => x.id === tab) ?? TABS[0];
  const point = pointing && { 'aria-pressed': pointing.on, onClick: () => pointing.onToggle(!pointing.on) };
  /** What the row below holds, where there is no room for it */
  const all = (
    <div class={cx('flex shrink-0 [@container_(min-height:30rem)]:hidden', open && 'hidden!')}>
      {point && (
        <IconButton {...point} label={t('point.start')} class={cx('size-11 rounded-full!', pointing.on && 'bg-accent! text-accent-ink!')}>
          <IconPath d={PIN} class="size-5" />
        </IconButton>
      )}
      <IconButton label={t('tools.open')} data-opens="all" class="size-11 rounded-full!" onClick={openFrom(tab, 'all')}>
        <Icon name="sliders" class="size-5" />
      </IconButton>
    </div>
  );
  return (
    <div ref={root} class="pointer-events-none absolute inset-0 text-ink [container-type:size]">
      <SideCube side={viewing.side?.name} onTurn={(name) => onChange({ side: { name } })} class={cx('right-3 [@container_(max-height:20rem)]:hidden', inPane ? 'top-17' : 'top-3', open && 'invisible')} />
      {facts && viewing.compare && <CompareLine split={viewing.compare.split} above={viewing.covered?.bottom ?? 0} top={inPane ? BAR : MARGIN} onSplit={(split) => viewing.compare && onChange({ compare: { ...viewing.compare, split } })} />}
      <div ref={foot} class="absolute inset-x-2 bottom-2 md:inset-x-3 md:bottom-3">
        <div role="status">
          <Collapse open={working}>
            <p class="view-tool mb-2 flex min-h-9 w-fit items-center gap-2.5 rounded-[18px] px-4 py-1.5 text-[13px] font-medium text-ink-strong">
              <Mark kind="answer" />
              {t('working')}
            </p>
          </Collapse>
        </div>
        {pointing && (
          <Collapse open={pointing.on}>
            <PointBar pointing={pointing} />
          </Collapse>
        )}
        {clips.length > 0 ? (
          <ModelTimeline play={viewing.play} onPlay={(play) => onChange({ play })} clips={clips} lengths={facts?.lengths} together={together}>
            {all}
          </ModelTimeline>
        ) : (
          <div class="flex justify-end">
            <div class={cx('view-tool pointer-events-auto rounded-full [@container_(min-height:30rem)]:hidden', open && 'hidden!')}>{all}</div>
          </div>
        )}
        <div class="hidden [@container_(min-height:30rem)]:block">
          <Collapse open={!open}>
            <div class="flex justify-between gap-2 pt-2">
              <div class="view-tool pointer-events-auto flex items-center rounded-full p-px">
                {tabs.map(
                  (x) =>
                    'icon' in x && (
                      <button key={x.id} type="button" data-opens={x.id} class={ROW_BUTTON} onClick={openFrom(x.id, x.id)}>
                        <IconPath d={x.icon} class="size-4.5" />
                        <span class="@max-[20rem]:sr-only">{t(`tab.${x.id}`)}</span>
                      </button>
                    )
                )}
                <IconButton label={t('tools.open')} data-opens="row" class="size-11 rounded-full!" onClick={openFrom(tab, 'row')}>
                  <Icon name="sliders" class="size-4.5" />
                </IconButton>
              </div>
              {point && (
                <div class="view-tool pointer-events-auto rounded-full p-px">
                  <button type="button" {...point} class={cx(ROW_BUTTON, pointing.on && 'bg-accent! text-accent-ink')}>
                    <IconPath d={PIN} class="size-4.5" />
                    {t('point.start')}
                  </button>
                </div>
              )}
            </div>
          </Collapse>
        </div>
        <Collapse open={open}>
          <section
            aria-label={t('tools.label')}
            class="view-tool pointer-events-auto mt-2 flex max-h-[max(11rem,100cqh-18rem)] flex-col rounded-[22px] [--tint:82%]"
          >
            <div class="flex shrink-0 items-center border-b border-line pr-1 pl-2">
              <LineTabs class="min-w-0 flex-1" label={t('tools.label')} panel={PANEL} tabs={tabs.map(({ id }) => ({ id, label: t(`tab.${id}`) }))} value={shown} onChange={setTab} />
              <IconButton label={t('tools.close')} class="size-11 shrink-0 rounded-full!" onClick={(e) => show(false, e.currentTarget)}>
                <Icon name="chevron-down" class="size-5" />
              </IconButton>
            </div>
            {/* As high for every tab: another chosen moves neither the drawer nor the model over it */}
            <div id={PANEL} role="tabpanel" aria-labelledby={`${PANEL}-tab`} tabIndex={0} class="scroll-thin @container h-58 min-h-0 overflow-y-auto rounded-b-[21px] @xl:h-40">
              <div key={shown} class="fade-in p-3 sm:p-4">
                <Body {...tools} />
              </div>
            </div>
          </section>
        </Collapse>
      </div>
    </div>
  );
}
