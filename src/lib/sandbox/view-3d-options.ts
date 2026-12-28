// What the 3D view shows (lib/sandbox/view-3d.on-use.ts), and what its views can be asked for: apart, so that what offers the
// choice (the preview_3d tool, made with the first request) does not load the view

/** Whether a file is a 3D model the 3D view shows */
export const isModel = (path: string) => /\.(glb|gltf|blend)$/i.test(path);
/** Whether it is a Blender file, which the view shows as the glTF model made of it */
export const isBlend = (path: string) => /\.blend$/i.test(path);

/** The ways a model is drawn */
export const STYLES = ['shaded', 'wireframe', 'points'] as const;
export type Style = (typeof STYLES)[number];

/** A part of a picture, in its px: x and y of its top left, width, height */
export type Part = [number, number, number, number];

/** What a model is to see of a 3D model */
export interface ViewsAsked {
  /**
   * What each view looks from (none: only the numbers): 'front', 'right', 'back', 'left', 'top', 'bottom'; '45,30',
   * degrees round from the front to the right, then up; or a camera of the file, by name
   */
  views: string[];
  style: Style;
  /** Each view's width and height in px */
  size: number;
  /** The object the views but the cameras' are framed on, by name (none: the whole model) */
  object?: string;
}

/** A picture the model's lines are laid over, and the part of it for each view, in their order (none: all of it) */
export interface Over<P> {
  picture: P;
  boxes?: Part[];
}
