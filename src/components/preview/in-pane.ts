import { createContext } from 'preact';

/** Whether the item is shown in the pane beside the chat (Pane.tsx), where it can be edited, not in the preview */
export const InPane = createContext(false);
