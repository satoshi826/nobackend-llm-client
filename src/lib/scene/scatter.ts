// KHR_materials_scatter, a draft extension (as the sample models have it, and as the path tracer reads it) that
// glTF-Transform does not know: glass that scatters the light it lets in (jade, milk). Read and written here so a
// file keeps it and the editor can set it; its textures are kept as they are.
import {
  Extension,
  ExtensionProperty,
  PropertyType,
  TextureChannel,
  TextureInfo,
  type GLTF,
  type IProperty,
  type Nullable,
  type ReaderContext,
  type Texture,
  type vec3,
  type WriterContext
} from '@gltf-transform/core';
import { finiteOf, isRecord } from '../parse';

const NAME = 'KHR_materials_scatter';

interface IScatter extends IProperty {
  multiscatterColorFactor: vec3;
  scatterStrengthFactor: number;
  scatterAnisotropy: number;
  multiscatterColorTexture: Texture;
  multiscatterColorTextureInfo: TextureInfo;
  scatterStrengthTexture: Texture;
  scatterStrengthTextureInfo: TextureInfo;
}

/** The textures the extension names, each with the channels it reads */
const TEXTURES = [
  { key: 'multiscatterColorTexture', info: 'multiscatterColorTextureInfo', channels: TextureChannel.R | TextureChannel.G | TextureChannel.B },
  { key: 'scatterStrengthTexture', info: 'scatterStrengthTextureInfo', channels: TextureChannel.A }
] as const;
type Slot = (typeof TEXTURES)[number];

/** A material's scattering: the colour seen after many scatterings, how much there is (0: none), and which way it goes */
export class Scatter extends ExtensionProperty<IScatter> {
  static override EXTENSION_NAME = NAME;
  // Set by init(), which the property's constructor calls: declared only, so no field initialiser undoes it
  declare readonly extensionName: typeof NAME;
  declare readonly propertyType: 'Scatter';
  declare readonly parentTypes: [PropertyType.MATERIAL];

  protected init(): void {
    Object.assign(this, { extensionName: NAME, propertyType: 'Scatter', parentTypes: [PropertyType.MATERIAL] });
  }

  protected override getDefaults(): Nullable<IScatter> {
    return Object.assign(super.getDefaults(), {
      multiscatterColorFactor: [1, 1, 1] satisfies vec3,
      scatterStrengthFactor: 0,
      scatterAnisotropy: 0,
      multiscatterColorTexture: null,
      multiscatterColorTextureInfo: new TextureInfo(this.graph, 'multiscatterColorTextureInfo'),
      scatterStrengthTexture: null,
      scatterStrengthTextureInfo: new TextureInfo(this.graph, 'scatterStrengthTextureInfo')
    });
  }

  getColor(): vec3 {
    return this.get('multiscatterColorFactor');
  }
  setColor(colour: vec3): this {
    return this.set('multiscatterColorFactor', colour);
  }
  getStrength(): number {
    return this.get('scatterStrengthFactor');
  }
  setStrength(strength: number): this {
    return this.set('scatterStrengthFactor', strength);
  }
  getAnisotropy(): number {
    return this.get('scatterAnisotropy');
  }
  setAnisotropy(anisotropy: number): this {
    return this.set('scatterAnisotropy', anisotropy);
  }
  getTexture(slot: Slot): Texture | null {
    return this.getRef(slot.key);
  }
  /** Where the slot's texture is laid on (null: no texture) */
  getTextureInfo(slot: Slot): TextureInfo | null {
    return this.getRef(slot.key) ? this.getRef(slot.info) : null;
  }
  setTexture(slot: Slot, texture: Texture | null): this {
    return this.setRef(slot.key, texture, { channels: slot.channels });
  }
}

const vec3Of = (v: unknown): vec3 | undefined => {
  if (!Array.isArray(v) || v.length !== 3) return undefined;
  const [r, g, b] = v.map(finiteOf);
  return r !== undefined && g !== undefined && b !== undefined ? [r, g, b] : undefined;
};

/** A texture reference as glTF writes it: its texture's index, and what else it says */
const textureInfoOf = (v: unknown): GLTF.ITextureInfo | undefined => {
  if (!isRecord(v)) return undefined;
  const index = finiteOf(v.index);
  const texCoord = finiteOf(v.texCoord);
  return index === undefined ? undefined : { index, ...(texCoord === undefined ? {} : { texCoord }), ...(isRecord(v.extensions) ? { extensions: v.extensions } : {}) };
};

export class KHRMaterialsScatter extends Extension {
  static override readonly EXTENSION_NAME = NAME;
  override readonly extensionName = NAME;

  createScatter(): Scatter {
    return new Scatter(this.document.getGraph());
  }

  read(context: ReaderContext): this {
    const { json } = context.jsonDoc;
    (json.materials ?? []).forEach((def, index) => {
      const found = def.extensions?.[NAME];
      const material = context.materials[index];
      if (!isRecord(found) || !material) return;
      const scatter = this.createScatter();
      material.setExtension(NAME, scatter);
      const colour = vec3Of(found.multiscatterColorFactor);
      if (colour) scatter.setColor(colour);
      scatter.setStrength(finiteOf(found.scatterStrengthFactor) ?? 0).setAnisotropy(finiteOf(found.scatterAnisotropy) ?? 0);
      for (const slot of TEXTURES) {
        const ref = textureInfoOf(found[slot.key]);
        const source = ref && json.textures?.[ref.index]?.source;
        const texture = source === undefined ? undefined : context.textures[source];
        const at = texture && scatter.setTexture(slot, texture).getTextureInfo(slot);
        if (ref && at) context.setTextureInfo(at, ref);
      }
    });
    return this;
  }

  write(context: WriterContext): this {
    const { json } = context.jsonDoc;
    for (const material of this.document.getRoot().listMaterials()) {
      const scatter = material.getExtension<Scatter>(NAME);
      const index = context.materialIndexMap.get(material);
      const def = index === undefined ? undefined : json.materials?.[index];
      if (!scatter || !def) continue;
      const textures = TEXTURES.flatMap((slot) => {
        const texture = scatter.getTexture(slot);
        const at = scatter.getTextureInfo(slot);
        return texture && at ? [[slot.key, context.createTextureInfoDef(texture, at)]] : [];
      });
      def.extensions = {
        ...def.extensions,
        [NAME]: {
          ...context.createPropertyDef(scatter),
          multiscatterColorFactor: scatter.getColor(),
          scatterStrengthFactor: scatter.getStrength(),
          scatterAnisotropy: scatter.getAnisotropy(),
          ...Object.fromEntries(textures)
        }
      };
    }
    return this;
  }
}
