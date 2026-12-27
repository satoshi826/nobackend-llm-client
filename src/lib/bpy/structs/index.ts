// What Python sees of each type, by the name a reference to one shows as
import { MODIFIER_RNA, NODES } from '../modifiers';
import { animationStructs } from './animation';
import { driverStructs } from './driver';
import { armatureStructs } from './armature';
import { attributeStructs } from './attribute';
import { bmeshStructs } from './bmesh';
import { bvhStructs } from './bvhtree';
import { constraintStructs } from './constraint';
import { curveStructs } from './curve';
import { curveMappingStructs } from './curve-mapping';
import { materialStructs } from './material';
import { meshStructs } from './mesh';
import { metaballStructs } from './metaball';
import { latticeStructs } from './lattice';
import { modifierClass, modifierMethods, modifierProps, nodesModifierStructs } from './modifier';
import { objectStructs } from './object';
import { sceneStructs } from './scene';
import type { Struct } from './struct';

export const STRUCTS: Record<string, Struct<unknown> | undefined> = {
  ...sceneStructs,
  ...objectStructs,
  ...meshStructs,
  ...attributeStructs,
  ...armatureStructs,
  ...curveStructs,
  ...metaballStructs,
  ...latticeStructs,
  ...materialStructs,
  ...curveMappingStructs,
  ...animationStructs,
  ...driverStructs,
  ...bmeshStructs,
  ...bvhStructs,
  ...constraintStructs,
  ...nodesModifierStructs,
  ...Object.fromEntries([...Object.keys(MODIFIER_RNA), NODES].map((type) => [modifierClass(type), { props: modifierProps(type), methods: modifierMethods(type) }]))
};
