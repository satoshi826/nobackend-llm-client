import type { ComponentChildren } from 'preact';
import { memo } from 'preact/compat';
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { signal } from '@preact/signals';
import { currentConv } from '../state/screen/open';
import { regenerateWith, chooseModel } from '../state/screen/actions';
import { keyInfos } from '../state/keys';
import { accountInUse, enabledProviders, modelsStates, pricesLoading, refreshAllModels, refreshPrices, rereadLocal, visibleModels, toggleFavorite, providerById } from '../state/models';
import { saveSettings, settings } from '../state/settings';
import { modal, modelPickerTarget } from '../state/screen/ui';
import { showToast } from '../state/toast';
import type { ModelInfo, ProviderConfig } from '../lib/providers/types';
import { arrangeModels, FILTER_ORDER, matchesFilter, type ModelFilter } from '../lib/model-list';
import { PRESETS } from '../lib/providers/registry';
import { accountById } from '../lib/keys/accounts';
import { Badge, Button, Chevron, Collapse, EmptyState, Icon, Modal, MoreMark, ScrollArea, SearchField, Spinner, cx, useBatches } from './ui';
import { t } from './messages';
import { formatBytes, formatContextLength, formatDate, formatDateTime, formatUsd } from '../lib/i18n';
import { ErrorNotice } from './ErrorNotice';
import { ModelSortSelect } from './ModelSortSelect';

/** A list price per million tokens ('—' when the model has none) */
const price = (n?: number) => (n === undefined ? '—' : formatUsd(n));

function copyOf(providerId: string) {
  return PRESETS[providerId]?.copy ?? {};
}

/** Who sees what is sent to a model: its badge's word, and what that means */
function privacyOf(m: ModelInfo): { label: string; means?: string; tone?: 'green' | 'amber' } {
  const copy = copyOf(m.providerId);
  switch (m.privacy) {
    case 'private':
      return { label: 'private', means: copy.private ?? t('picker.privateTitle'), tone: 'green' };
    case 'anonymized':
      return { label: t('picker.relayed'), means: copy.relayed ?? t('picker.relayedTitle'), tone: 'amber' };
    case 'device':
      return { label: t('picker.device'), means: copy.device, tone: 'green' };
    case 'cloud':
      return { label: t('picker.cloud'), means: copy.cloud, tone: 'amber' };
    case 'unknown':
    case undefined:
      return { label: t('picker.byProvider'), means: t('picker.byProviderTitle') };
  }
}

const SALE_END: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' };
const CUTOFF: Intl.DateTimeFormatOptions = { year: 'numeric', month: 'long', timeZone: 'UTC' };

/** One model; drawn again only when what it shows changes (a search adds and removes rows, it does not redraw them) */
const ModelRow = memo(function ModelRow({ m, selected, fav, onPick, showProvider }: { m: ModelInfo; selected: boolean; fav: boolean; onPick(m: ModelInfo): void; showProvider?: boolean }) {
  // Most rows never open their details, so the part that opens is made only when first asked for: drawn closed, then
  // opened a frame later so that it opens with the animation
  const [made, setMade] = useState(false);
  const [open, setOpen] = useState(false);
  const toggle = () => {
    if (made) return setOpen(!open);
    setMade(true);
    requestAnimationFrame(() => requestAnimationFrame(() => setOpen(true)));
  };
  // "— / —" alone says nothing, so the price shows only when one is known
  const priced = m.pricing?.inputPerMTok !== undefined || m.pricing?.outputPerMTok !== undefined;
  // Its size, as the server that runs it on this machine says
  const size = [m.local?.parameters, m.local?.quantization, m.local?.sizeBytes && formatBytes(m.local.sizeBytes)].filter(Boolean).join(' · ');
  const prices = `${m.pricing?.listedAt ? '≈ ' : ''}${price(m.pricing?.inputPerMTok)} / ${price(m.pricing?.outputPerMTok)}`;
  const priceMeans = [t('picker.priceTitle'), m.pricing?.listedAt && t(m.pricing.listedBy ? 'picker.priceRead' : 'picker.priceListed', { date: m.pricing.listedAt })].filter(Boolean).join('\n');
  const privacy = privacyOf(m);
  return (
    // A control focused here scrolls clear of the section's sticky heading above it: 36 px tall, stuck under the
    // dialog's 20 px padding
    <li class={cx('rounded-lg [&_button]:scroll-mt-15', selected ? 'bg-glass-strong' : 'hover:bg-glass')}>
      {/* The bookmark star has a column of its own beside the button that picks: a tap that misses the star by a little
          bookmarks nothing rather than picking the model and closing the list. The details toggle sits under the star */}
      <div class="flex">
        <button type="button" onClick={() => onPick(m)} class="min-w-0 flex-1 rounded-l-lg py-2.5 pr-1 pl-3 text-left" aria-pressed={selected} data-pick>
          {/* The name has the whole width and wraps rather than being cut (names often differ at the end); the price is under it */}
          <div class="flex items-start gap-2">
            <span class="min-w-0 text-sm leading-5 font-medium [overflow-wrap:anywhere]">{m.name}</span>
            {showProvider && <span class="shrink-0 text-xs leading-5 text-muted">{providerById(m.providerId)?.name}</span>}
            {selected && <Icon name="check" class="mt-0.5 size-4 shrink-0 text-ink-strong" />}
          </div>
          {(priced || m.releasedAt || size) && (
            <div class="mt-0.5 flex flex-wrap gap-x-3 text-xs text-muted tabular-nums">
              {priced && (
                <span data-tip={priceMeans}>{prices}</span>
              )}
              {m.pricing?.saleEndsAt && (
                <span class="text-warn" data-tip={t('picker.saleTitle')}>
                  {t('picker.saleUntil', { date: formatDateTime(m.pricing.saleEndsAt, SALE_END) })}
                </span>
              )}
              {m.releasedAt && <span data-tip={t('picker.releasedTitle')}>{t('picker.released', { date: formatDate(m.releasedAt) })}</span>}
              {size && <span data-tip={t('picker.sizeTitle')}>{size}</span>}
            </div>
          )}
          <div class="mt-1 flex flex-wrap items-center gap-1">
            <Badge tone={privacy.tone} title={privacy.means}>
              {m.privacy === 'private' && <Icon name="eye-off" class="size-3" />}
              {privacy.label}
            </Badge>
            {m.contextLength ? <Badge title={m.local && t('picker.contextLoaded')}>{formatContextLength(m.contextLength)}</Badge> : null}
            {m.capabilities.reasoning && (
              <Badge tone="sky">
                <Icon name="brain" class="size-3" />
                {t('picker.reasoning')}
              </Badge>
            )}
            {m.capabilities.vision && (
              <Badge>
                <Icon name="eye" class="size-3" />
                {t('picker.vision')}
              </Badge>
            )}
            {m.tags?.includes('tools') && (
              <Badge>
                <Icon name="wrench" class="size-3" />
                {t('picker.tools')}
              </Badge>
            )}
            {m.capabilities.imageOutput && (
              <Badge>
                <Icon name="image" class="size-3" />
                {t('picker.imageOutput')}
              </Badge>
            )}
            {m.capabilities.webSearch && (
              <Badge>
                <Icon name="globe" class="size-3" />
                {t('picker.search')}
              </Badge>
            )}
            {m.tags?.includes('most_uncensored') && <Badge>{t('picker.uncensored')}</Badge>}
            {m.tags?.includes('default') && <Badge>{t('picker.default')}</Badge>}
            {m.tags?.includes('free') && (
              <Badge title={t('picker.freeTitle')}>
                {t('picker.free')}
              </Badge>
            )}
            {m.deprecated && <Badge tone="amber">{t('picker.deprecated')}</Badge>}
          </div>
        </button>
        <div class="flex w-11 shrink-0 flex-col">
          <button
            type="button"
            class={cx('flex flex-1 justify-center rounded-tr-lg pt-2.5 hover:text-ink-strong', fav ? 'text-ink-strong' : 'text-faint')}
            aria-pressed={fav}
            aria-label={fav ? t('picker.unbookmarkNamed', { name: m.name }) : t('picker.bookmarkNamed', { name: m.name })}
            data-tip={fav ? t('picker.unbookmark') : t('picker.bookmarkTitle')}
            onClick={() => void toggleFavorite(m.providerId, m.id)}
          >
            <Icon name="star" filled={fav} class="size-4" />
          </button>
          <button
            type="button"
            class="group flex flex-1 items-end justify-center rounded-br-lg pb-3"
            aria-expanded={open}
            aria-label={t('picker.detailsNamed', { name: m.name })}
            data-tip={t('picker.details')}
            onClick={toggle}
          >
            <Chevron open={open} class="group-hover:text-ink-strong" />
          </button>
        </div>
      </div>
      {made && (
        <Collapse open={open}>
          <div class="space-y-1 px-3 pb-3 text-xs leading-5 text-muted">
            {m.description && <p class="whitespace-pre-line [overflow-wrap:anywhere]">{m.description}</p>}
            {/* What the price and the badge mean, which their tooltips say under a pointer only */}
            {priced && (
              <p class="whitespace-pre-line">
                <span class="text-ink tabular-nums">{prices}</span> {priceMeans}
              </p>
            )}
            {privacy.means && (
              <p>
                <span class="text-ink">{privacy.label}</span> {privacy.means}
              </p>
            )}
            {m.knowledgeCutoff && <p>{t('picker.knowledgeCutoff', { date: formatDate(m.knowledgeCutoff, CUTOFF) })}</p>}
          </div>
        </Collapse>
      )}
    </li>
  );
});

function filterTitle(f: ModelFilter): string | undefined {
  if (f === 'private') return t('picker.filterPrivateTitle');
  if (f === 'free') return t('picker.filterFreeTitle');
  return undefined;
}

function FilterChip({ label, count, on, title, onToggle }: { label: string; count: number; on: boolean; title?: string; onToggle(): void }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      data-tip={title}
      onClick={onToggle}
      class={cx(
        'inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs',
        on
          ? 'border-line-strong bg-accent-soft text-ink-strong'
          : 'border-line text-muted hover:bg-glass'
      )}
    >
      {on && <Icon name="check" class="size-3" />}
      {label}
      <span class={cx('tabular-nums', on ? 'opacity-70' : 'text-faint')}>{count}</span>
    </button>
  );
}

/** Provider sections the user collapsed (kept while the app is open) */
const collapsedSections = signal<Set<string>>(new Set());
const BOOKMARKS = '__bookmarks';

/** Whether a section shows its models (a search opens them all) */
const sectionOpen = (id: string, searching: boolean) => searching || !collapsedSections.value.has(id);

/** One collapsible section of the model list (bookmarks or a provider) */
function Section(props: {
  id: string;
  title: ComponentChildren;
  count: number;
  open: boolean;
  forceOpen: boolean;
  children: ComponentChildren;
}) {
  const open = props.open;
  const toggle = () => {
    const next = new Set(collapsedSections.value);
    if (next.has(props.id)) next.delete(props.id);
    else next.add(props.id);
    collapsedSections.value = next;
  };
  return (
    <section>
      <button
        type="button"
        class="sticky top-0 z-10 flex w-full items-center gap-2 rounded-lg bg-glass px-2 py-2 text-left text-sm font-semibold hover:bg-glass-strong"
        aria-expanded={open}
        onClick={toggle}
        disabled={props.forceOpen}
      >
        {props.title}
        <span class="ml-auto text-xs font-normal text-faint tabular-nums">{props.count}</span>
        <Chevron open={open} />
      </button>
      <Collapse open={open} class="pb-2">
        {props.children}
      </Collapse>
    </section>
  );
}

/**
 * ↑↓ move the focus to the row before or after (to the button that picks it), from anywhere in a row and from the search
 * field into the list, and ↑ on the first row back to the search field; Tab still goes through every control
 */
function moveBetweenRows(e: KeyboardEvent) {
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
  const target = e.target;
  const box = e.currentTarget;
  if (!(target instanceof Element) || !(box instanceof Element)) return;
  const fromSearch = target instanceof HTMLInputElement;
  const row = target.closest('li')?.querySelector<HTMLElement>('[data-pick]');
  if (!fromSearch && !row) return;
  const rows = [...box.querySelectorAll<HTMLElement>('[data-pick]')];
  const at = fromSearch || !row ? -1 : rows.indexOf(row);
  const next = e.key === 'ArrowDown' ? rows[at + 1] : at === 0 ? box.querySelector('input') : rows[at - 1];
  if (!next) return;
  e.preventDefault();
  next.focus();
}

export function ModelPicker() {
  const [q, setQ] = useState('');
  // Which models a server on the user's machine has, and has loaded, may have changed since
  useEffect(() => void rereadLocal(), []);
  const conv = currentConv.value;
  const { modelSort: sort, modelFilters: filters } = settings.value;
  const target = modelPickerTarget.value;
  // Regenerating runs at once, so it offers only connections that can be called now; choosing a model for the chat may
  // pick one of a connection without its key yet (set next)
  const regen = target.kind === 'regenerate';
  const provs = regen ? enabledProviders.value.filter((p) => accountInUse(p.id)) : enabledProviders.value;
  const models = visibleModels.value;
  const provIds = provs.map((p) => p.id).join();
  const all = useMemo(() => (regen ? models.filter((m) => provIds.split(',').includes(m.providerId)) : models), [models, regen, provIds]);

  // Show only filters that match some model (e.g. "private" only exists on some providers)
  const chips = useMemo(() => FILTER_ORDER.map((f) => ({ f, count: all.filter((m) => matchesFilter(m, f)).length })).filter((c) => c.count > 0), [all]);
  const active = useMemo(() => filters.filter((f) => chips.some((c) => c.f === f)), [filters, chips]);
  const arranged = useMemo(() => arrangeModels(all, { query: q, filters: active, sort }), [all, q, active, sort]);

  const anyLoading = pricesLoading.value || Object.values(modelsStates.value).some((s) => s.loading);
  const refresh = async () => {
    void refreshAllModels();
    if (!(await refreshPrices())) showToast(t('picker.pricesUnread'));
  };
  const toggleFilter = (f: ModelFilter) => saveSettings({ modelFilters: filters.includes(f) ? filters.filter((x) => x !== f) : [...filters, f] });

  const pick = async (m: ModelInfo) => {
    if (target.kind === 'regenerate') {
      modal.value = null;
      await regenerateWith(target.assistantId, m.providerId, m.id);
      return;
    }
    await chooseModel(m.providerId, m.id);
    modal.value = null;
  };
  // The rows keep one function, so they are not drawn again for it; it runs the latest `pick`
  const latestPick = useRef(pick);
  latestPick.current = pick;
  const onPick = useCallback((m: ModelInfo) => void latestPick.current(m), []);

  return (
    <Modal fullOnPhone fixed title={target.kind === 'regenerate' ? t('picker.titleRegenerate') : t('picker.title')} onClose={() => (modal.value = null)}>
      <div class="space-y-3" onKeyDown={moveBetweenRows}>
        <div class="flex flex-wrap gap-2">
          <SearchField class="min-w-40 flex-1" placeholder={t('picker.searchPlaceholder')} label={t('picker.searchPlaceholder')} value={q} onInput={setQ} />
          <ModelSortSelect />
        </div>
        {chips.length > 0 && (
          <div class="flex flex-wrap items-center gap-1.5" role="group" aria-label={t('picker.filterLabel')}>
            {chips.map(({ f, count }) => (
              <FilterChip key={f} label={t(`picker.filter.${f}`)} count={count} on={active.includes(f)} title={filterTitle(f)} onToggle={() => toggleFilter(f)} />
            ))}
            {active.length > 0 && (
              <button type="button" class="px-1 text-xs text-muted underline-offset-2 hover:underline" onClick={() => saveSettings({ modelFilters: [] })}>
                {t('picker.clearFilters')}
              </button>
            )}
          </div>
        )}
        <div class="flex items-center justify-between gap-2 text-xs text-muted">
          <span>{arranged.length === all.length ? t('picker.count', { n: all.length }) : t('picker.countFiltered', { shown: arranged.length, total: all.length })}</span>
          <Button class="text-xs" onClick={() => void refresh()} disabled={anyLoading} aria-busy={anyLoading}>
            {anyLoading ? <Spinner /> : <Icon name="refresh" class="size-3.5" />}
            {t('picker.refresh')}
          </Button>
        </div>

        <ModelSections
          arranged={arranged}
          provs={provs}
          searching={q.trim().length > 0}
          filtering={active.length > 0}
          restart={[q, active.join(), sort]}
          selected={`${conv.providerId}|${conv.modelId}`}
          onPick={onPick}
        />
      </div>
    </Modal>
  );
}

/**
 * Rows drawn when the dialog opens (about what it shows), and added each time the end of the list comes near: hundreds
 * of models open quickly
 */
const FIRST = 30;
const BATCH = 60;

/** The bookmarks and each provider's models, drawn in batches as the dialog scrolls */
function ModelSections({
  arranged,
  provs,
  searching,
  filtering,
  restart,
  selected,
  onPick
}: {
  arranged: ModelInfo[];
  provs: ProviderConfig[];
  searching: boolean;
  filtering: boolean;
  restart: unknown[];
  selected: string;
  onPick(m: ModelInfo): void;
}) {
  const favModels = settings.value.favoriteModels;
  const favs = useMemo(() => new Set(favModels), [favModels]);
  const favList = arranged.filter((m) => favs.has(`${m.providerId}|${m.id}`));
  // Rows of open sections, in the order they show: the first `limit` of them are drawn
  const sections = [
    ...(favList.length ? [{ id: BOOKMARKS, list: favList }] : []),
    ...provs.map((p) => ({ id: p.id, list: arranged.filter((m) => m.providerId === p.id) }))
  ];
  const total = sections.reduce((n, s) => n + (sectionOpen(s.id, searching) ? s.list.length : 0), 0);
  const batches = useBatches(total, BATCH, useContext(ScrollArea), restart, FIRST);
  let left = batches.limit;
  const rows = (id: string, list: ModelInfo[], showProvider = false) => {
    const shown = sectionOpen(id, searching) ? list.slice(0, Math.max(0, left)) : [];
    if (sectionOpen(id, searching)) left -= list.length;
    return shown.map((m) => {
      const key = `${m.providerId}|${m.id}`;
      return <ModelRow key={key} m={m} showProvider={showProvider} selected={key === selected} fav={favs.has(key)} onPick={onPick} />;
    });
  };

  // The model in use comes first, so it is seen (and picked again) without looking for it
  const current = !searching && !filtering ? arranged.find((m) => `${m.providerId}|${m.id}` === selected) : undefined;

  return (
    <div>
      {current && (
        <div class="pb-2">
          <p class="px-2 py-2 text-sm font-semibold">{t('picker.selected')}</p>
          <ul>
            <ModelRow m={current} showProvider selected fav={favs.has(selected)} onPick={onPick} />
          </ul>
        </div>
      )}
      {favList.length > 0 && (
        <Section
          id={BOOKMARKS}
          open={sectionOpen(BOOKMARKS, searching)}
          forceOpen={searching}
          count={favList.length}
          title={
            <>
              <Icon name="star" filled class="size-3.5 text-ink-strong" />
              {t('picker.bookmarks')}
            </>
          }
        >
          <ul class="space-y-0.5">{rows(BOOKMARKS, favList, true)}</ul>
        </Section>
      )}
      {provs.map((p) => {
        // Sections after the drawn rows come with the next batch
        if (left <= 0) return null;
        const list = arranged.filter((m) => m.providerId === p.id);
        const st = modelsStates.value[p.id] ?? { loading: false, error: null, fetchedAt: null };
        const copy = copyOf(p.id);
        const noKey = !keyInfos.value[p.id]?.present && !accountById(p.id)?.keyOptional;
        // While searching or filtering, hide providers with no matching models
        if ((searching || filtering) && list.length === 0) return null;
        return (
          <Section
            key={p.id}
            id={p.id}
            open={sectionOpen(p.id, searching)}
            forceOpen={searching}
            count={list.length}
            title={
              <>
                {p.name}
                {noKey && <span class="text-xs font-normal text-warn">{t('picker.noKey')}</span>}
                {st.loading && <Spinner class="size-3 text-faint" />}
              </>
            }
          >
            <div class="space-y-2">
              {list.some((m) => m.privacy === 'anonymized' || m.privacy === 'cloud') && copy.relayedNote && (
                <p class="rounded-lg bg-warn-soft p-2.5 text-xs text-warn">{copy.relayedNote}</p>
              )}
              {copy.pickerNote && <p class="rounded-lg bg-glass p-2.5 text-xs text-muted">{copy.pickerNote}</p>}
              {st.error && <ErrorNotice error={{ ...st.error, message: t('picker.loadFailed', { message: st.error.message }) }} providerId={p.id} />}
              {list.length > 0 ? (
                <ul class="space-y-0.5">{rows(p.id, list)}</ul>
              ) : (
                !st.loading &&
                !st.error && (
                  <p class="px-1 py-3 text-sm text-muted">
                    {st.needsKey ? t('picker.needsKey') : t('picker.noModels')}
                  </p>
                )
              )}
            </div>
          </Section>
        );
      })}
      <MoreMark batches={batches} />
      {arranged.length === 0 && (searching || filtering) && <EmptyState icon="search">{t('picker.noMatch')}</EmptyState>}
    </div>
  );
}
