// The editor's core: the store, and what the extensions bring to it (commands, tools, panels). The workspace draws
// what is registered and runs commands; adding a feature is adding an extension (extensions/index.ts), not changing
// this file or the workspace.
import { signal } from '@preact/signals';
import type { ComponentType } from 'preact';
import type { Object3D, PerspectiveCamera } from 'three';
import type { IconName } from '../../../components/ui';
import type { FinalRenderer } from '../render';
import type { EditorStore } from '../store';
import { keyOf, type KeyPress } from './keys';

/** One of the app's icons, or a path of the editor's own (icons.ts) */
export type IconSpec = IconName | { d: string };

/** Something the user can do: a menu item, a button, a shortcut and a line of the command search, all at once */
export interface Command {
  id: string;
  title: () => string;
  icon?: IconSpec;
  /** Shortcuts ('w', 'mod+z': core/keys.ts), the first one shown */
  keys?: string[];
  /** Where it is listed besides the command search: the file menu, the add menu */
  menu?: 'file' | 'add';
  /** One of many alike (each preset): the search lists it once something is typed, not before */
  typed?: boolean;
  /** Whether it can run now: one that cannot is greyed in menus, and its key does nothing */
  when?: (e: Editor) => boolean;
  /** For one that turns something on and off: whether it is on */
  on?: (e: Editor) => boolean;
  /** What it does (what it gives back is not used; a promise is let run) */
  run: (e: Editor) => unknown;
}

/** A line of the status bar: what to press, and what it does */
export interface Hint {
  press: string;
  does: string;
}

/** A pointer on the view, as a tool reads it */
export interface ViewPointer {
  /** Where, in CSS pixels from the view's top left */
  x: number;
  y: number;
  /** The same point in the camera's terms: -1 to 1 across, y up */
  ndc: { x: number; y: number };
  /** Shift or mod held: add to what is selected rather than replace it */
  extend: boolean;
}

/** A drag a tool took from the view: moved, let go, or taken back (Esc) as if it had not begun */
export interface ToolDrag {
  move(p: ViewPointer): void;
  end(p: ViewPointer): void;
  cancel(): void;
  /** Let go where it began, it is a press on the scene (which selects), as with no tool; else it is the drag's own */
  click?: boolean;
}

/** What the view gives the tool in use */
export interface ToolHost {
  readonly editor: Editor;
  readonly camera: PerspectiveCamera;
  /** The tool's own three.js objects go in here, drawn over the scene (a gizmo) */
  readonly layer: Object3D;
  /** The tool's own elements go in here, over the view (a rectangle being drawn) */
  readonly dom: HTMLElement;
  /** The objects a press would select (the top of each) whose box on the screen meets the rectangle from a to b */
  objectsIn(a: { x: number; y: number }, b: { x: number; y: number }): string[];
  /** Something the tool shows changed: draw again */
  changed(): void;
}

/** What a tool does in a view while it is the one in use */
export interface ToolView {
  /** A press the tool takes as a drag of its own; null: the view turns, and a press selects, as with no tool */
  press?(p: ViewPointer): ToolDrag | null;
  /** The pointer moved over the view with no button down (lights a handle under it) */
  hover?(p: ViewPointer): void;
  /** Before each drawing of the view (a gizmo following the selection) */
  update?(): void;
  dispose(): void;
}

/** What a press and a drag on the view do; the tools of the strip on the left, one at a time */
export interface Tool {
  id: string;
  title: () => string;
  icon: IconSpec;
  key: string;
  /** What it does in a view; none: a press selects and a drag turns the view */
  view?: (host: ToolHost) => ToolView;
  /** What to press with it, most particular first, in a mouse's words or a finger's */
  hints: (touch: boolean) => Hint[];
}

/** A pane of settings, picked from the rail at the side of the properties */
export interface Panel {
  id: string;
  title: () => string;
  icon: IconSpec;
  view: ComponentType<{ editor: Editor }>;
  /** On a wide screen it has a pane of its own above the properties (the scene's tree); elsewhere it is in the rail */
  pane?: boolean;
  /** It shows what is selected: a selection made in the view brings the first such panel, unless one is shown */
  selection?: boolean;
  /** Its rows the command search finds: `field` is the row's PropRow field */
  fields?: () => { field: string; title: string }[];
}

export interface Extension {
  id: string;
  commands?: Command[];
  tools?: Tool[];
  panels?: Panel[];
}

/** What the page that holds the editor gives it */
export interface EditorHost {
  /** What draws the final picture; without one there is no Render */
  renderer?: FinalRenderer;
  /** Where a saved scene goes */
  onSave: (file: Blob, name: string) => void;
}

/** The files the workspace's pickers ask for */
export type Pick = 'open' | 'add' | 'environment';

export class Editor {
  readonly store: EditorStore;
  readonly host: EditorHost;
  readonly commands: readonly Command[];
  readonly tools: readonly Tool[];
  readonly panels: readonly Panel[];
  /** The properties panel shown */
  readonly panel = signal('object');
  /** Whether the properties are open beside the view (the rail stays) */
  readonly dockOpen = signal(true);
  /** A row the command search took the user to, so that what folds it opens */
  readonly reveal = signal<string | null>(null);
  readonly searching = signal(false);
  readonly rendering = signal(false);
  /** A tool's drag under way in the view: Esc cancels it */
  readonly drag = signal<{ cancel(): void } | null>(null);
  /** Opens the file picker; the workspace, which holds the inputs, sets it */
  pick: (what: Pick) => void = () => undefined;

  constructor(store: EditorStore, extensions: readonly Extension[], host: EditorHost) {
    this.store = store;
    this.host = host;
    this.tools = extensions.flatMap((x) => x.tools ?? []);
    this.panels = extensions.flatMap((x) => x.panels ?? []);
    // A tool is chosen by a command of its own, so it has a key and a line in the search as any command has
    const choose = this.tools.map((tool): Command => ({ id: `tool.${tool.id}`, title: tool.title, icon: tool.icon, keys: [tool.key], on: (e) => e.store.tool.value === tool.id, run: (e) => (e.store.tool.value = tool.id) }));
    this.commands = [...extensions.flatMap((x) => x.commands ?? []), ...choose];
  }

  command(id: string): Command | undefined {
    return this.commands.find((c) => c.id === id);
  }

  tool(id: string): Tool | undefined {
    return this.tools.find((t) => t.id === id);
  }

  can(c: Command): boolean {
    return c.when?.(this) ?? true;
  }

  run(c: Command): void {
    if (this.can(c)) void c.run(this);
  }

  /** The command a key press runs now, if any */
  commandFor(e: KeyPress): Command | undefined {
    const key = keyOf(e);
    return key ? this.commands.find((c) => c.keys?.includes(key) && this.can(c)) : undefined;
  }
}
