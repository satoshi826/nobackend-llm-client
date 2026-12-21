// The property and method names Blender 5.3 has on each type (scripts/bpy-diff/rna.py writes rna.json from Blender):
// a name in here that this bpy lacks fails as not supported, any other as Blender's AttributeError
import names from './rna.json';

export const RNA: Record<string, string[] | undefined> = names;
