// The pictures laid on a material: which value each is for, the picture, and how it is laid where that is not plainly
import { useEffect, useRef } from 'preact/hooks';
import { IconPath } from '../../../../../components/ui';
import { Section } from '../../../../../components/ui/dense';
import { formatBytes, formatNumber } from '../../../../../lib/i18n';
import type { TextureFact } from '../../../../../lib/scene/model';
import { ICONS } from '../../../icons';
import type { EditorStore } from '../../../store';
import { t } from '../../../texts';

/** A thumbnail's side, in pixels of the picture drawn (twice what it shows at) */
const SIDE = 80;

const NAMES: Partial<Record<string, () => string>> = {
  baseColorTexture: () => t('texture.baseColorTexture'),
  metallicRoughnessTexture: () => t('texture.metallicRoughnessTexture'),
  normalTexture: () => t('texture.normalTexture'),
  occlusionTexture: () => t('texture.occlusionTexture'),
  emissiveTexture: () => t('texture.emissiveTexture'),
  transmissionTexture: () => t('material.transmission'),
  thicknessTexture: () => t('material.thickness'),
  clearcoatTexture: () => t('material.clearcoat'),
  clearcoatRoughnessTexture: () => t('material.clearcoatRoughness'),
  sheenColorTexture: () => t('material.sheen'),
  sheenRoughnessTexture: () => t('material.sheenRoughness'),
  specularTexture: () => t('material.specular'),
  specularColorTexture: () => t('material.specularColor'),
  anisotropyTexture: () => t('material.anisotropy'),
  iridescenceTexture: () => t('material.iridescence'),
  iridescenceThicknessTexture: () => t('material.iridescenceThickness'),
  diffuseTransmissionTexture: () => t('material.diffuseTransmission'),
  diffuseTransmissionColorTexture: () => t('material.diffuseTransmissionColor')
};

const number = (v: number) => formatNumber(v, { maximumFractionDigits: 3 });

/** How it is laid, but for what is as glTF has it unsaid */
function laid(x: TextureFact): string[] {
  const [across, down] = x.wrap;
  return [
    t('texture.uv', { n: formatNumber(x.uv) }),
    ...(x.scale.some((v) => v !== 1) ? [t('texture.scale', { x: number(x.scale[0]), y: number(x.scale[1]) })] : []),
    ...(x.offset.some((v) => v !== 0) ? [t('texture.offset', { x: number(x.offset[0]), y: number(x.offset[1]) })] : []),
    ...(x.rotation === 0 ? [] : [t('texture.rotation', { angle: `${formatNumber(x.rotation, { maximumFractionDigits: 1 })}°` })]),
    ...(x.strength === 1 ? [] : [t('texture.strength', { n: number(x.strength) })]),
    ...(across === 'repeat' && down === 'repeat' ? [] : [t('texture.wrap', { across: t(`texture.${across}`), down: t(`texture.${down}`) })]),
    ...(x.pixelated ? [t('texture.pixelated')] : [])
  ];
}

function Thumbnail({ picture }: { picture: CanvasImageSource | undefined }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const context = ref.current?.getContext('2d');
    if (!context) return;
    context.clearRect(0, 0, SIDE, SIDE);
    if (picture) context.drawImage(picture, 0, 0, SIDE, SIDE);
  }, [picture]);
  const frame = 'size-10 shrink-0 rounded-md border border-line bg-sunken';
  // One the view does not draw (an extension's it does not know, one that is broken) has none to show
  if (!picture)
    return (
      <span aria-hidden="true" class={`grid place-items-center text-muted ${frame}`}>
        <IconPath d={ICONS.output.d} class="size-4" />
      </span>
    );
  return <canvas ref={ref} aria-hidden="true" width={SIDE} height={SIDE} class={frame} />;
}

export function TextureSection({ store, material, textures }: { store: EditorStore; material: string; textures: readonly TextureFact[] }) {
  if (textures.length === 0) return null;
  return (
    <Section title={t('texture')}>
      <ul class="space-y-2">
        {textures.map((x) => (
          <li key={x.slot} class="flex gap-2.5 text-xs">
            <Thumbnail picture={store.models.picture(material, x.slot)} />
            <div class="min-w-0 flex-1">
              <p class="text-muted">{NAMES[x.slot]?.() ?? x.slot}</p>
              <p class="break-words text-ink">{x.name || t('texture.unnamed')}</p>
              <p class="break-words text-muted">{[x.size, x.type.replace('image/', '').toUpperCase(), formatBytes(x.bytes)].filter(Boolean).join(' · ')}</p>
              <p class="break-words text-muted">{laid(x).join(' · ')}</p>
            </div>
          </li>
        ))}
      </ul>
    </Section>
  );
}
