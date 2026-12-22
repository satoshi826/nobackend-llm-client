// Settings → 画像: the default image model, the format images are saved in, what downloaded images carry, and the
// generate_image tool
import { useEffect } from 'preact/hooks';
import { Icon, IconButton, SearchChoice, Select, TextField, type Choice } from '../../../components/ui';
import { Group, PermissionRow, Row, ToggleRow } from '../../../components/settings/settings-ui';
import { formatList, formatUsd } from '../../../lib/i18n';
import { isOneOf } from '../../../lib/parse';
import { IMAGE_FORMATS } from '../records';
import { bookmarkImage, imageBookmarks, imageSettings, isImageBookmark, NOTE_MAX, unbookmarkImage } from '../image/settings';
import { defaultImageModel, generationModels, loadImageModels, privacyLabelOf, setDefaultImageModel } from '../image/models';
import { IMAGE_PROVIDERS, imageReady, modelRef, providerName } from '../state';
import { estimateCost } from '../image/cost';
import { toolParams } from '../image/tool-run';
import { tagModelLabel } from '../image/presets';
import type { ImageModelInfo } from '../image/providers/common';
import { t } from '../image/messages';
import { marksText, t as tb } from '../image/bookmark-messages';
import { sentences, t as tc } from '../../../components/messages';

/** Every image provider, A to Z (for texts that name them) */
const imageProviderNames = () => formatList(IMAGE_PROVIDERS.map(providerName).sort((a, b) => a.localeCompare(b)));

/** A model's provider, and what that provider marks it as */
const subOf = (m: ImageModelInfo) => [providerName(m.providerId), marksText(m)].filter(Boolean).join(' · ');

function choiceOf(m: ImageModelInfo): Choice {
  const kind = tagModelLabel(m);
  return {
    value: modelRef(m),
    label: m.privacy === 'anonymized' ? t('bar.relayed', { name: m.name }) : m.name,
    sub: subOf(m),
    badge: kind ? { label: kind, title: t('model.tagsTitle') } : undefined
  };
}

/** The default image model (tool and image mode) */
function DefaultModelRow() {
  // Loaded again when image providers become usable, or stop being usable
  const ready = imageReady.value;
  useEffect(() => {
    void loadImageModels();
  }, [ready]);
  const list = generationModels.value;
  const m = defaultImageModel.value;
  // What images are made for and with, and where the model is changed
  const help = sentences(t('settings.desc'), t('settings.modelDesc'));
  if (!list.length) return <Row label={t('settings.model')} help={help} below={<p class="text-xs leading-5 text-muted">{t('settings.noModels', { providers: imageProviderNames() })}</p>} />;
  const cost = m ? estimateCost({ ...toolParams(undefined, {}), providerId: m.providerId, model: m.id }) : undefined;
  return (
    <Row
      label={t('settings.model')}
      help={help}
      below={
        <>
          <SearchChoice
            label={t('settings.model')}
            value={m ? modelRef(m) : ''}
            choices={list.map(choiceOf)}
            onChange={(v) => {
              const x = list.find((y) => modelRef(y) === v);
              if (x) void setDefaultImageModel(x);
            }}
          />
          {m && (
            <p class="mt-1.5 text-xs leading-5 text-muted">
              {[privacyLabelOf(m).title, cost !== undefined ? t('tool.costEach', { cost: formatUsd(cost) }) : t('settings.priceUnknown')].filter(Boolean).join(' ')}
            </p>
          )}
        </>
      }
    />
  );
}

/** The bookmarked image models, each with a note chat models choose by, and a field to add one */
function BookmarksRow() {
  const notes = imageBookmarks.value;
  const [marked, others] = [true, false].map((on) => generationModels.value.filter((m) => isImageBookmark(modelRef(m)) === on));
  if (!marked || !others || !generationModels.value.length) return null;
  const label = tb('settings.bookmarks');
  const add = tb('settings.bookmarkAdd');
  return (
    <Row
      label={label}
      help={tb('settings.bookmarksHelp')}
      below={
        <div class="space-y-3">
          {marked.map((m) => {
            const ref = modelRef(m);
            const unmark = tc('picker.unbookmarkNamed', { name: m.name });
            return (
              <div key={ref} class="grid grid-cols-[1fr_auto] items-center gap-x-2 gap-y-1">
                <p class="min-w-0 text-sm [overflow-wrap:anywhere]">
                  {m.name}
                  <span class="block text-xs text-muted">{subOf(m)}</span>
                </p>
                <IconButton label={unmark} title={unmark} onClick={() => void unbookmarkImage(ref)}>
                  <Icon name="star" filled class="size-4 text-ink-strong" />
                </IconButton>
                <TextField compact class="col-span-2 w-full" maxLength={NOTE_MAX} placeholder={tb('settings.bookmarkHint')} aria-label={tb('settings.bookmarkNote', { name: m.name })} value={notes[ref]} onInput={(e) => void bookmarkImage(ref, e.currentTarget.value)} />
              </div>
            );
          })}
          {others.length > 0 && <SearchChoice label={label} value={add} choices={others.map(choiceOf)} onChange={(ref) => void bookmarkImage(ref)} />}
        </div>
      }
    />
  );
}

export function ImageSettings() {
  const s = imageSettings.value.value;
  const saveImage = imageSettings.save;
  return (
    <div class="space-y-8">
      <Group>
        <DefaultModelRow />
        <BookmarksRow />
        <Row
          label={t('settings.format')}
          control={
            <Select aria-label={t('settings.format')} value={s.imageFormat} onChange={(e) => {
                const v = e.currentTarget.value;
                if (isOneOf(IMAGE_FORMATS, v)) void saveImage({ imageFormat: v });
              }}>
              <option value="webp">{t('settings.webp')}</option>
              <option value="png">{t('settings.png')}</option>
              <option value="jpeg">JPEG</option>
            </Select>
          }
        />
        <ToggleRow checked={s.downloadParameters} onChange={(v) => void saveImage({ downloadParameters: v })} label={t('settings.parameters')} hint={t('settings.parametersDesc')} />
      </Group>
      <Group>
        <ToggleRow checked={s.imageTool} onChange={(v) => void saveImage({ imageTool: v })} label={t('settings.tool')} hint={t('settings.toolDesc')} help={t('settings.toolHelp')}>
          <PermissionRow label={t('settings.permission')} tools={['generate_image']} />
        </ToggleRow>
      </Group>
    </div>
  );
}
