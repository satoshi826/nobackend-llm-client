// Image mode's parts of the input box: its options, its model, and what goes beside the text (characters left)
import { useEffect } from 'preact/hooks';
import type { ComposerApi } from '../../../components/extensions';
import { Button, Collapse, Disclosure, Icon, Segmented, Select, Slider, TextArea, TextField, cx } from '../../../components/ui';
import { formatNumber, formatUsd } from '../../../lib/i18n';
import type { ImageExtras, ImageParams } from '../records';
import { extraApplies, extraValue, hasOption, referenceMax, referencesUnpriced, sizeOf, type ExtraParam, type ImageModelInfo, type TagFamily } from '../image/providers/common';
import { TAG_PRESETS, qualityTagsText, tagModelLabel, withQualityTags } from '../image/presets';
import { bookmarkImage, imageBookmarks, imageDefaults, imageSettings, isImageBookmark, setExtra, setImageDefaults, unbookmarkImage } from '../image/settings';
import { imageReady, modelRef, providerName } from '../state';
import { defaultImageModel, generationModels, imageModels, imageModelsError, loadImageModels, privacyLabelOf, promptUse } from '../image/models';
import { currentImageModel, imageStyles, loadImageStyles, setConversationImageModel } from '../image/mode';
import { modeReferences } from '../image/references';
import { modeParams } from '../image/requests';
import { estimateCost } from '../image/cost';
import { extrasText, extraValueText, imageCount, t as ti } from '../image/messages';
import { marksText, t as tb } from '../image/bookmark-messages';
import { Choose, ModelButton, ModeNotice, OptionRow, OptionsButton, SwitchRow, type ModelEntry } from './Mode';
import { ReferenceStrip } from './References';
import { TagSuggestions } from './TagSuggestions';
import { t } from '../messages';

/** The quality tags of a tag model's family: on or off, and under the switch the tags themselves, to change */
function QualityTags({ family }: { family: TagFamily }) {
  const { qualityTags: on, qualityTagsByFamily: byFamily } = imageDefaults.value;
  const preset = TAG_PRESETS[family];
  const text = qualityTagsText(family, byFamily);
  // undefined goes back to the recommended ones
  const setText = (text: string | undefined) => setImageDefaults({ qualityTagsByFamily: withQualityTags(byFamily, family, text) });
  return (
    <div>
      <SwitchRow label={ti('bar.qualityTags')} checked={on} onChange={(v) => void setImageDefaults({ qualityTags: v })} />
      <Collapse open={on}>
        <div class="space-y-1.5 pb-2.5">
          <TextArea
            compact
            rows={2}
            class="block w-full resize-none"
            value={text}
            aria-label={ti('bar.qualityField', { family: preset.name })}
            onInput={(e) => void setText(e.currentTarget.value)}
          />
          <div class="flex items-center justify-between gap-2">
            <span class="min-w-0 text-xs leading-5 text-muted">{ti(preset.at === 'start' ? 'bar.qualityStart' : 'bar.qualityEnd', { family: preset.name })}</span>
            {/* Its place is kept while the tags are the recommended ones, so nothing moves as they are edited */}
            <Button class={cx('shrink-0 text-xs', text === preset.quality && 'invisible')} onClick={() => void setText(undefined)}>
              <Icon name="refresh" class="size-3.5" />
              {ti('bar.qualityReset')}
            </Button>
          </div>
        </div>
      </Collapse>
    </div>
  );
}

const EXTRA_LABEL = { steps: 'extra.steps', guidance: 'extra.guidance', compression: 'extra.compression', quality: 'bar.quality', background: 'extra.background', moderation: 'extra.moderation', promptRewrite: 'extra.promptRewrite' } as const;
const EXTRA_HINT = {
  steps: 'extra.stepsHint',
  guidance: 'extra.guidanceHint',
  compression: 'extra.compressionHint',
  promptRewrite: 'extra.promptRewriteHint',
  quality: undefined,
  background: undefined,
  moderation: undefined
} as const;
const hintOf = (s: ExtraParam) => {
  const key = EXTRA_HINT[s.key];
  return key && ti(key);
};

/** One of the model's own settings: a slider for a number, a choice of its values ("Auto" leaves it to the model), a switch */
function ExtraControl({ m, s, chosen }: { m: ImageModelInfo; s: ExtraParam; chosen: ImageExtras | undefined }) {
  const label = ti(EXTRA_LABEL[s.key]);
  if (s.kind === 'range')
    return (
      <div class="py-2.5">
        <Slider label={label} desc={hintOf(s)} value={extraValue(s, chosen)} min={s.min} max={s.max} step={s.step} format={(v) => formatNumber(v, { maximumFractionDigits: 2 })} onChange={(v) => void setExtra(m, s.key, v)} />
      </div>
    );
  if (s.kind === 'switch') return <SwitchRow label={label} hint={hintOf(s)} checked={extraValue(s, chosen)} onChange={(v) => void setExtra(m, s.key, v)} />;
  const items = [...(s.default === undefined ? [{ id: '', label: ti('value.auto') }] : []), ...s.values.map((v) => ({ id: v, label: extraValueText(v) }))];
  return (
    <OptionRow label={label}>
      <Choose label={label} value={extraValue(s, chosen) ?? ''} items={items} onChange={(v) => void setExtra(m, s.key, v || undefined)} />
    </OptionRow>
  );
}

/** The model's own settings that apply to the request, under "Advanced" (closed at first), with what was changed beside it */
function Extras({ m, p }: { m: ImageModelInfo; p: ImageParams }) {
  const shown = (m.extras ?? []).filter((s) => extraApplies(s, p));
  if (!shown.length) return null;
  const chosen = imageDefaults.value.extras[modelRef(m)];
  const changed = extrasText(p.extra);
  return (
    <Disclosure
      class="text-sm"
      summary={
        <span class="flex min-w-0 items-baseline gap-2 py-2.5">
          <span class="shrink-0 text-ink">{ti('extra.group')}</span>
          {changed && (
            <span class="min-w-0 truncate text-xs" data-tip={changed}>
              {changed}
            </span>
          )}
        </span>
      }
    >
      <div class="divide-y divide-line border-t border-line">
        {shown.map((s) => (
          <ExtraControl key={s.key} m={m} s={s} chosen={chosen} />
        ))}
      </div>
    </Disclosure>
  );
}

/** The image options button and its popover */
export function ImageOptions() {
  // Styles come from the current model's provider: loaded again when it changes, or when image providers become usable
  const providerId = currentImageModel.value?.providerId;
  const ready = imageReady.value;
  useEffect(() => {
    void loadImageStyles();
  }, [ready, providerId]);
  const m = currentImageModel.value;
  if (!m) return null;
  const d = imageDefaults.value;
  // From the model's sizes: aspect ratios, and the tiers of the chosen aspect when it has several; sizes without an
  // aspect (named by the provider) get one size menu
  const sizes = m.constraints.sizes;
  const size = sizeOf(m, d);
  const aspects = [...new Set(sizes.flatMap((s) => (s.aspect ? [s.aspect] : [])))];
  const tiers = sizes.filter((s) => s.aspect && s.aspect === size?.aspect);
  const named = sizes.filter((s) => !s.aspect);
  const quality = m.constraints.tierLabel === 'quality';
  const tierLabel = quality ? ti('bar.quality') : ti('bar.resolution');
  // Quality levels in words (Low, Extra high), resolutions as the provider names them (1K, 2K)
  const tierText = (tier: string | undefined) => (quality && tier ? extraValueText(tier) : tier);
  const counts = [1, 2, 3, 4].slice(0, m.maxImages ?? 4);
  const variants = Math.min(d.variants, counts.length);
  const styles = hasOption(m, 'styles') ? imageStyles.value : [];
  const p = modeParams('');
  const refs = p.references?.length ?? 0;
  const cost = estimateCost(p);
  const costText = cost !== undefined ? t('cost.estimate', { cost: formatUsd(cost) }) : t('cost.unknown');
  // What the estimate leaves out: the enhancement's fee, what reference images cost (billed by tokens or size)
  const enhance = !!d.enhancePrompt && hasOption(m, 'enhance');
  const unpriced = referencesUnpriced(p, m);
  const more = cost !== undefined && (enhance || unpriced);
  const summary = [size?.aspect ?? size?.id, tiers.length > 1 && tierText(size?.tier), variants > 1 && imageCount(variants), styles.length > 0 && d.style, refs > 0 && ti('bar.refs', { n: formatNumber(refs) })]
    .filter(Boolean)
    .join(' · ');
  return (
    <OptionsButton
      label={ti('bar.group')}
      summary={summary}
      cost={more ? `${costText}+` : costText}
      costTitle={[enhance && cost !== undefined ? ti('bar.costEnhance', { cost: formatUsd(cost) }) : ti('bar.costTitle'), unpriced && ti('bar.costRefs')].filter(Boolean).join('\n')}
    >
      {aspects.length > 1 && (
        <OptionRow label={ti('bar.aspect')}>
          <Choose
            label={ti('bar.aspect')}
            value={size?.aspect ?? ''}
            items={aspects.map((a) => ({ id: a, label: a }))}
            onChange={(aspect) => void setImageDefaults({ aspectRatio: aspect, size: sizeOf(m, { aspectRatio: aspect, resolution: size?.tier })?.id ?? '' })}
          />
        </OptionRow>
      )}
      {tiers.length > 1 && (
        <OptionRow label={tierLabel}>
          <Choose label={tierLabel} value={size?.id ?? ''} items={tiers.map((s) => ({ id: s.id, label: tierText(s.tier) ?? s.id }))} onChange={(id) => void setImageDefaults({ size: id })} />
        </OptionRow>
      )}
      {named.length > 1 && (
        <OptionRow label={ti('bar.size')}>
          <Choose label={ti('bar.size')} value={size?.id ?? ''} items={named.map((s) => ({ id: s.id, label: s.id }))} onChange={(id) => void setImageDefaults({ size: id })} />
        </OptionRow>
      )}
      {counts.length > 1 && (
        <OptionRow label={ti('bar.count')}>
          <Segmented size="sm" label={ti('bar.count')} value={String(variants)} items={counts.map((n) => ({ id: String(n), label: formatNumber(n) }))} onChange={(n) => void setImageDefaults({ variants: Number(n) })} />
        </OptionRow>
      )}
      {styles.length > 0 && (
        <OptionRow label={ti('bar.style')}>
          <Select compact aria-label={ti('bar.style')} class="max-w-[10rem]" value={d.style} onChange={(e) => void setImageDefaults({ style: e.currentTarget.value })}>
            <option value="">{ti('bar.noStyle')}</option>
            {styles.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </Select>
        </OptionRow>
      )}
      {p.strength !== undefined && (
        <div class="py-2.5">
          <Slider label={ti('bar.strength')} desc={ti('bar.strengthHint')} value={p.strength} min={0} max={1} step={0.05} format={(v) => formatNumber(v, { maximumFractionDigits: 2 })} onChange={(v) => void setImageDefaults({ strength: v })} />
        </div>
      )}
      {p.styleStrength !== undefined && (
        <div class="py-2.5">
          <Slider label={ti('bar.styleStrength')} value={p.styleStrength} min={0.1} max={1} step={0.05} format={(v) => formatNumber(v, { maximumFractionDigits: 2 })} onChange={(v) => void setImageDefaults({ styleStrength: v })} />
        </div>
      )}
      {hasOption(m, 'negativePrompt') && (
        <OptionRow label={ti('bar.negative')} wide>
          <TextArea
            compact
            rows={2}
            class="block w-full resize-none"
            placeholder={ti('bar.negativePlaceholder')}
            value={d.negativePrompt}
            aria-label={ti('bar.negative')}
            onInput={(e) => void setImageDefaults({ negativePrompt: e.currentTarget.value })}
          />
        </OptionRow>
      )}
      {hasOption(m, 'seed') && (
        <OptionRow label={ti('bar.seed')}>
          <TextField
            compact
            class="w-36 tabular-nums"
            inputMode="numeric"
            placeholder={ti('bar.seedPlaceholder')}
            value={d.seed}
            aria-label={ti('bar.seed')}
            onInput={(e) => void setImageDefaults({ seed: e.currentTarget.value.replace(/[^\d-]/g, '') })}
          />
        </OptionRow>
      )}
      {m.family && <QualityTags family={m.family} />}
      <OptionRow label={ti('tags.label')} hint={ti('bar.suggestHint')} wide>
        <Segmented
          size="sm"
          label={ti('tags.label')}
          value={imageSettings.value.value.tagSuggestions}
          items={[
            { id: 'auto', label: ti('bar.suggestAuto') },
            { id: 'always', label: ti('bar.suggestAlways') },
            { id: 'off', label: ti('bar.suggestOff') }
          ]}
          onChange={(v) => void imageSettings.save({ tagSuggestions: v })}
        />
      </OptionRow>
      {hasOption(m, 'enhance') && <SwitchRow label={ti('bar.enhance')} hint={ti('bar.enhanceHint')} checked={d.enhancePrompt} onChange={(v) => void setImageDefaults({ enhancePrompt: v })} />}
      <Extras m={m} p={p} />
    </OptionsButton>
  );
}

/** Where image prompts go: the conversation's image model, chosen from every provider in use */
export function ImageModel() {
  // Loaded again when image providers become usable, or stop being usable
  const ready = imageReady.value;
  useEffect(() => {
    void loadImageModels();
  }, [ready]);
  const m = currentImageModel.value;
  // While reference images are attached, also the models that need one; the list is not cut to those that can use them
  const refs = modeReferences.value.length;
  const list = refs ? imageModels.value : generationModels.value;
  const def = defaultImageModel.value;
  const groups = new Map<string, ModelEntry[]>();
  const bookmarked: ModelEntry[] = [];
  const base = modeParams('');
  for (const x of list) {
    const cost = estimateCost({ ...base, providerId: x.providerId, model: x.id, variants: 1, size: undefined, extra: undefined });
    const max = referenceMax(x);
    const kind = tagModelLabel(x);
    const entry: ModelEntry = {
      ref: modelRef(x),
      name: x.name,
      sub: [
        cost !== undefined ? ti('model.perImage', { cost: formatUsd(cost) }) : t('cost.unknown'),
        marksText(x),
        refs > 0 && (!max ? ti('model.noRefs') : refs > max && ti('model.fewerRefs', { n: formatNumber(max) }))
      ]
        .filter(Boolean)
        .join(' · '),
      relayed: x.privacy === 'anonymized',
      isDefault: !!def && modelRef(def) === modelRef(x),
      badge: kind ? { label: kind, title: ti('model.tagsTitle') } : undefined,
      bookmarked: isImageBookmark(modelRef(x))
    };
    const key = providerName(x.providerId);
    if (entry.bookmarked) bookmarked.push({ ...entry, sub: [key, entry.sub, imageBookmarks.value[entry.ref]].filter(Boolean).join(' · ') });
    groups.set(key, [...(groups.get(key) ?? []), entry]);
  }
  return (
    <ModelButton
      icon="image"
      label={ti('imageModel')}
      current={m && { ref: modelRef(m), name: m.name }}
      note={[privacyLabelOf(m).title, ti('bar.thisChat')].filter(Boolean).join('\n')}
      groups={[...(bookmarked.length ? [[tb('settings.bookmarks'), bookmarked] as const] : []), ...groups].map(([provider, models]) => ({ provider, models }))}
      bookmark={(x) => void (x.bookmarked ? unbookmarkImage(x.ref) : bookmarkImage(x.ref))}
      loading={!list.length && !imageModelsError.value}
      error={imageModelsError.value}
      retry={() => void loadImageModels(true)}
      pick={(ref) => {
        const x = list.find((y) => modelRef(y) === ref);
        if (x) void setConversationImageModel(x);
      }}
    />
  );
}

/** Above the text: why image mode cannot send, the reference images, tag suggestions */
export function ImageAbove({ api }: { api: ComposerApi }) {
  return (
    <>
      <ImageNotice />
      <ReferenceStrip />
      <TagSuggestions api={api} />
    </>
  );
}

/** Above the text while image mode cannot send */
function ImageNotice() {
  if (!imageReady.value) return <ModeNotice text={ti('bar.needKey')} action="key" />;
  if (!generationModels.value.length && imageModelsError.value) return <ModeNotice tone="danger" text={t('model.failed', { error: imageModelsError.value })} action={{ label: t('model.retry'), icon: 'refresh', run: () => void loadImageModels(true) }} />;
  return null;
}

/** Beside the text: the characters left for a model with a prompt limit (in the last fifth before it, and over it why the prompt can't be sent) */
export function ImageEnd({ api }: { api: ComposerApi }) {
  const use = promptUse(modeParams(api.text.trim()));
  const left = use && use.limit - use.n;
  if (!use || left === undefined || left > use.limit / 5) return null;
  return (
    <span class={cx('shrink-0 self-center px-1 text-xs tabular-nums', left < 0 ? 'text-danger' : 'text-warn')} data-tip={ti('bar.limitTitle', { limit: formatNumber(use.limit) })}>
      {left < 0 ? ti('bar.overLimit', { n: formatNumber(-left), limit: formatNumber(use.limit) }) : ti('bar.charsLeft', { n: formatNumber(left) })}
    </span>
  );
}
