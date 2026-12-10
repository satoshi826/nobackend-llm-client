// What the preview offers to make from an image: an edit by instructions, image mode with its settings or with it as a
// reference, an upscale, the background removed, a video.
// An edit by instructions is a generation from the image (editModelFor); upscaling and background removal run where the
// image was made when that provider offers them (editProviderFor). What needs the models is offered once the media
// chunk is here (lazy.ts); a press waits for it
import { registerMediaAction } from '../../components/extensions';
import { formatUsd } from '../../lib/i18n';
import { messages } from '../../state/conversations';
import { savedPathOf, type MediaItem } from '../../state/media';
import type { EditOp } from './image/models';
import { imageProviderReady, imageReady, videoReady } from './state';
import { loadRuntime, runtime } from './lazy';
import { t as ti } from './image/messages';
import { t as tv } from './video/messages';

/** The provider and model that made an image (from its answer) */
function madeBy(item: MediaItem) {
  const meta = messages.value.find((m) => m.id === item.messageId)?.meta;
  return { providerId: meta?.providerId, model: meta?.model };
}

/** The image answer that made an image, when its settings can be put back into image mode */
function reusable(item: MediaItem) {
  const r = messages.value.find((m) => m.id === item.messageId)?.image;
  return r?.params.op === 'generate' && imageProviderReady(r.params.providerId) ? r : undefined;
}

/** A cost as the viewer's actions say it */
const costText = (cost: number | undefined) => (cost === undefined ? ti('lb.costUnknown') : ti('lb.cost', { cost: formatUsd(cost) }));

/** What an upscale or a background removal costs where it runs */
function editCost(op: EditOp, item: MediaItem, scale?: 2 | 4) {
  const rt = runtime.value;
  const providerId = rt?.editProviderFor(op, madeBy(item));
  return rt && providerId && costText(rt.estimateCost({ op, providerId, model: '', prompt: '', variants: 1, safeMode: false, format: 'png', ...(scale ? { scale } : {}) }));
}

export function registerMediaActions() {
  registerMediaAction({
    id: 'edit',
    icon: 'wand',
    label: () => ti('lb.edit'),
    instruction: () => ti('lb.editPlaceholder'),
    offer: (item) => {
      const rt = runtime.value;
      const m = rt?.editModelFor(madeBy(item));
      return rt && m && { title: ti('lb.editTitle', { model: m.name, cost: costText(rt.estimateCost(rt.editParams(m, item.fileId, ''))) }) };
    },
    run: async (item, text) => (await loadRuntime()).editImage(item.fileId, text ?? '', madeBy(item))
  });
  registerMediaAction({
    id: 'reuse',
    icon: 'sliders',
    label: () => ti('reuse.label'),
    offer: (item) => (reusable(item) ? { title: ti('reuse.title') } : undefined),
    run: async (item) => {
      const r = reusable(item);
      if (r) await (await loadRuntime()).reuseImageSettings(r);
    }
  });
  registerMediaAction({
    id: 'reference',
    icon: 'image',
    label: () => ti('lb.reference'),
    offer: () => (imageReady.value ? { title: ti('lb.referenceTitle') } : undefined),
    run: async (item) => (await loadRuntime()).addAsReference(item.fileId, savedPathOf(item.fileId))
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
      run: async (item) => (await loadRuntime()).imageAction('upscale', item.fileId, { scale, from: madeBy(item) })
    });
  registerMediaAction({
    id: 'remove-bg',
    icon: 'scissors',
    label: () => ti('lb.removeBg'),
    offer: (item) => {
      const cost = editCost('remove-bg', item);
      return cost === undefined ? undefined : { title: ti('lb.removeBgTitle', { cost }) };
    },
    run: async (item) => (await loadRuntime()).imageAction('remove-bg', item.fileId, { from: madeBy(item) })
  });
  registerMediaAction({
    id: 'make-video',
    icon: 'video',
    label: () => tv('action.makeVideo'),
    offer: () => (videoReady.value ? { title: tv('action.makeVideoTitle') } : undefined),
    run: async (item) => (await loadRuntime()).makeVideoFrom(item.fileId, savedPathOf(item.fileId))
  });
}
