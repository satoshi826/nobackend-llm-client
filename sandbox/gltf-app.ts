// What the app adds to glTF-Transform for a node script in the shell, under a name of its own (`app:gltf`): the
// extensions the app reads that glTF-Transform lacks, to register beside its own so that what a script writes keeps
// them. Built with @gltf-transform/core left as an import, so it extends the script's own.
import { KHRMaterialsScatter } from '../src/lib/scene/scatter';

export { KHRMaterialsScatter };
/** What a script registers beside ALL_EXTENSIONS */
export const APP_EXTENSIONS = [KHRMaterialsScatter];
