// The scene edited in the pane while it has changes not saved: the input box says that the model does not know of them,
// where it is about to be sent a message (components/Composer.tsx)
import { signal } from '@preact/signals';

export const unsavedScene = signal<{ fileId: string; save(): void } | null>(null);
