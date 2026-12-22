// The property and method names Blender 5.3 has on each type (scripts/bpy-diff/rna.py writes rna.json from Blender):
// a name in here that this bpy lacks fails as not supported, any other as Blender's AttributeError
import names from './rna.json';
import { BpyError, unsupported } from './scene';

const RNA: Record<string, string[] | undefined> = names;

/** The error for a name: not supported when Blender 5.3 has it, Blender's own AttributeError when it does not */
export function missing(t: string, name: string): BpyError {
  if (RNA[t]?.includes(name)) return unsupported(`${t}.${name}`, 'See which properties and methods are supported in the bpy help.');
  return new BpyError('AttributeError', `'${t}' object has no attribute '${name}'`);
}
