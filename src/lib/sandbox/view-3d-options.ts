// What the 3D view shows (lib/sandbox/view-3d.on-use.ts), and what its views can be asked for: apart, so that what offers the
// choice (the preview_3d tool, made with the first request) does not load the view

/** Whether a file is a 3D model the 3D view shows */
export const isModel = (path: string) => /\.(glb|gltf)$/i.test(path);

/** The sides a model is seen from, and the ways it is drawn */
export const SIDES = ['front', 'right', 'back', 'left', 'top', 'bottom'] as const;
export type Side = (typeof SIDES)[number];
export const STYLES = ['shaded', 'wireframe', 'points'] as const;
export type Style = (typeof STYLES)[number];
