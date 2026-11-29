// What the viewer offers to make from an image: an edit by instructions, image mode with it as a reference, an upscale,
// the background removed, a video.
// An edit by instructions is a generation from the image (editModelFor); upscaling and background removal run where the
// image was made when that provider offers them (editProviderFor)
import { registerMediaAction } from '../../components/extensions';
import { formatUsd } from '../../lib/i18n';
import { messages } from '../../state/conversations';
import type { MediaItem } from '../../state/media';
import { addAsReference, editImage, editModelFor, editParams, editProviderFor, estimateCost, imageAction, imageReady, type EditOp } from './image/state';
import { t as ti } from './image/messages';
import { makeVideoFrom, videoReady } from './video/state';
import { t as tv } from './video/messages';

/** The provider and model that made an image (from its answer) */
function madeBy(item: MediaItem) {
  const meta = messages.value.find((m) => m.id === item.messageId)?.meta;
  return { providerId: meta?.providerId, model: meta?.model };
}

/** A cost as the viewer's actions say it */
const costText = (cost: number | undefined) => (cost === undefined ? ti('lb.costUnknown') : ti('lb.cost', { cost: formatUsd(cost) }));

/** What an upscale or a background removal costs where it runs */
function editCost(op: EditOp, item: MediaItem, scale?: 2 | 4) {
  const provider = editProviderFor(op, madeBy(item));
  return provider && costText(estimateCost({ op, providerId: provider.id, model: '', prompt: '', variants: 1, safeMode: false, format: 'png', ...(scale ? { scale } : {}) }));
}

export function registerMediaActions() {
  registerMediaAction({
    id: 'edit',
    icon: 'wand',
    label: () => ti('lb.edit'),
    instruction: () => ti('lb.editPlaceholder'),
    offer: (item) => {
      const m = editModelFor(madeBy(item));
      return m && { title: ti('lb.editTitle', { model: m.name, cost: costText(estimateCost(editParams(m, item.fileId, ''))) }) };
    },
    run: (item, text) => editImage(item.fileId, text ?? '', madeBy(item))
  });
  registerMediaAction({
    id: 'reference',
    icon: 'image',
    label: () => ti('lb.reference'),
    offer: () => (imageReady.value ? { title: ti('lb.referenceTitle') } : undefined),
    run: (item) => addAsReference(item.fileId, item.name)
  });
  for (const scale of [2, 4] as const)
    registerMediaAction({
      id: `upscale-${scale}`,
      icon: 'expand',
      label: () => ti('lb.upscale', { scale }),
      offer: (item) => {
        const cost = editCost('upscale', item, scale);
        return cost === undefined ? undefined : { title: ti('lb.upscaleTitle', { scale, cost }) };
      },
      run: (item) => imageAction('upscale', item.fileId, { scale, from: madeBy(item) })
    });
  registerMediaAction({
    id: 'remove-bg',
    icon: 'scissors',
    label: () => ti('lb.removeBg'),
    offer: (item) => {
      const cost = editCost('remove-bg', item);
      return cost === undefined ? undefined : { title: ti('lb.removeBgTitle', { cost }) };
    },
    run: (item) => imageAction('remove-bg', item.fileId, { from: madeBy(item) })
  });
  registerMediaAction({
    id: 'make-video',
    icon: 'video',
    label: () => tv('action.makeVideo'),
    offer: () => (videoReady.value ? { title: tv('action.makeVideoTitle') } : undefined),
    run: (item) => makeVideoFrom(item.fileId, item.name)
  });
}
