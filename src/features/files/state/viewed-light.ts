// The light the user chose to look at a model in, taken along to the scene editor when they go on to edit it: the
// editor offers to make it the scene's (components/SceneEdit.on-use.tsx). It is no change to the file until they do
import { signal } from '@preact/signals';
import type { Lit } from '../../../lib/scene/view-light';

export const viewedLight = signal<{ fileId: string; lit: Lit } | null>(null);
