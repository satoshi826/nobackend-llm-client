// What the app adds to glTF-Transform for a node script in the shell, under a name of its own (`app:gltf`): the
// extensions the app reads that glTF-Transform lacks, to register beside its own so that what a script writes keeps
// them, and placePart, which puts a part in a scene or builds it there again (src/lib/scene/parts.ts). Built with
// @gltf-transform/core left as an import, so it works on the script's own documents.
import { placePart } from '../src/lib/scene/parts';
import { KHRMaterialsScatter } from '../src/lib/scene/scatter';

export { KHRMaterialsScatter, placePart };
/** What a script registers beside ALL_EXTENSIONS */
export const APP_EXTENSIONS = [KHRMaterialsScatter];
