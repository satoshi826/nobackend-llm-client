// The editor's core: the store, and what the extensions bring to it (commands, tools, panels, modes). The workspace
// draws what is registered and runs commands; adding a feature is adding an extension (extensions/index.ts), not
// changing this file or the workspace. A mode's own parts are loaded when it first opens, not with the editor.
import { signal, type ReadonlySignal } from '@preact/signals';
import type { ComponentType } from 'preact';
import type { Object3D, PerspectiveCamera } from 'three';
import type { IconName } from '../../../components/ui';
import type { TrackTarget } from '../../../lib/scene/model';
import type { HdrPicture } from '../../../lib/scene/sky';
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

/** What a mode adds to the workspace once it is open */
export interface ModeView {
  /** Under the view, across the workspace (a timeline) */
  dock?: ComponentType<{ editor: Editor }>;
  /** The same on a phone, in one line */
  strip?: ComponentType<{ editor: Editor }>;
  /** Beside a value's field in the properties (whether it has a key) */
  mark?: ComponentType<{ editor: Editor; target: TrackTarget }>;
}

/** A way of working, chosen in the top bar; the view, the properties and the selection stay as they are */
export interface Mode {
  id: string;
  title: () => string;
  icon: IconSpec;
  /** Loads what it adds (its code is not in the editor's first download); none: it adds nothing */
  load?: (e: Editor) => Promise<ModeView>;
  /** It has a dock under the view, whose room is kept while it loads */
  docked?: boolean;
}

export interface Extension {
  id: string;
  commands?: Command[];
  tools?: Tool[];
  panels?: Panel[];
  modes?: Mode[];
}

/** A video of the clip shown: its size in px, and its frames `from` to `to` (frame n is n / fps seconds in) */
export interface SceneVideo {
  width: number;
  height: number;
  fps: number;
  from: number;
  to: number;
  /** The HDR picture that is its environment, which a GLB does not hold */
  environment?: HdrPicture;
}

/** What the page that holds the editor gives it */
export interface EditorHost {
  /** What draws the final picture; without one there is no Render */
  renderer?: FinalRenderer;
  /** The scene's file, where the host keeps it; none: saving downloads the scene */
  file?: {
    /** Whether the scene has what the file has not */
    unsaved: ReadonlySignal<boolean>;
    save(): void;
    /** Whether what is unsaved may go, which the user is asked */
    mayLeave(): Promise<boolean>;
  };
  /** Makes videos of the scene, which go on without the editor and are shown by the host; none: it makes none */
  video?: {
    /** The most frames, frames a second and px a side */
    most: { frames: number; fps: number; side: number };
    /** Whether this browser can make one, whether its frames are path traced or only rasterized, and about how long it takes, in ms */
    here(v: SceneVideo): Promise<{ encodes: boolean; traced: boolean; ms: number }>;
    /** Starts one of the scene as it is in `glb` */
    start(glb: Blob, v: SceneVideo): Promise<void>;
  };
  /** The chat beside the editor, where what is selected can be pointed at; none without one */
  chat?: {
    /** Whether the chat's model reaches the scene's file */
    reaches(): boolean;
    /** The next message is about these objects (by their paths of names) */
    point(objects: string[]): void;
  };
}

/** The files the workspace's pickers ask for */
export type Pick = 'open' | 'add' | 'environment';

export class Editor {
  readonly store: EditorStore;
  readonly host: EditorHost;
  readonly commands: readonly Command[];
  readonly tools: readonly Tool[];
  readonly panels: readonly Panel[];
  readonly modes: readonly Mode[];
  /** The mode open; the first registered one at first */
  readonly mode = signal('');
  /** What each mode opened so far adds */
  readonly views = signal<ReadonlyMap<string, ModeView>>(new Map());
  /** The properties panel shown */
  readonly panel = signal('object');
  /** Whether the properties are open beside the view (the rail stays) */
  readonly dockOpen = signal(true);
  /** A row the command search took the user to, so that what folds it opens */
  readonly reveal = signal<string | null>(null);
  readonly searching = signal(false);
  readonly rendering = signal(false);
  /** Whether a video is being asked for */
  readonly filming = signal(false);
  /** A tool's drag under way in the view: Esc cancels it */
  readonly drag = signal<{ cancel(): void } | null>(null);
  /** Opens the file picker; the workspace, which holds the inputs, sets it */
  pick: (what: Pick) => void = () => undefined;

  constructor(store: EditorStore, extensions: readonly Extension[], host: EditorHost) {
    this.store = store;
    this.host = host;
    this.tools = extensions.flatMap((x) => x.tools ?? []);
    this.panels = extensions.flatMap((x) => x.panels ?? []);
    this.modes = extensions.flatMap((x) => x.modes ?? []);
    this.mode.value = this.modes[0]?.id ?? '';
    // A tool and a mode are each chosen by a command of its own, so it has a line in the search (and a tool a key)
    const choose = this.tools.map((tool): Command => ({ id: `tool.${tool.id}`, title: tool.title, icon: tool.icon, keys: [tool.key], on: (e) => e.store.tool.value === tool.id, run: (e) => (e.store.tool.value = tool.id) }));
    const enter = this.modes.map((mode): Command => ({ id: `mode.${mode.id}`, title: mode.title, icon: mode.icon, on: (e) => e.mode.value === mode.id, run: (e) => e.open(mode.id) }));
    this.commands = [...extensions.flatMap((x) => x.commands ?? []), ...choose, ...enter];
  }

  /** Opens a mode at once; what it adds follows, loaded the first time */
  async open(id: string): Promise<void> {
    const mode = this.modes.find((m) => m.id === id);
    if (!mode) return;
    this.mode.value = id;
    if (mode.load && !this.views.value.has(id)) {
      // The mode shows as chosen, with its dock's room, before its code loads and runs
      await new Promise((done) => requestAnimationFrame(() => setTimeout(done)));
      const view = await mode.load(this);
      this.views.value = new Map(this.views.value).set(id, view);
    }
  }

  /** What the open mode adds, once loaded */
  get view(): ModeView | undefined {
    return this.views.value.get(this.mode.value);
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
