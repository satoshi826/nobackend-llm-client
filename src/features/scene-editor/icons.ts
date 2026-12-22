// The editor's own icons (24 × 24 paths, drawn by IconPath), kept in its code rather than in the set everyone downloads
export const ICONS = {
  select: { d: 'M5 3l14 8-6 2-2 6Z' },
  /** Box select: a rectangle of dashes */
  box: { d: 'M4 7V4h3M10 4h4M17 4h3v3M20 10v4M20 17v3h-3M14 20h-4M7 20H4v-3M4 14v-4' },
  move: { d: 'M12 3v18M3 12h18M12 3 9 6M12 3l3 3M12 21l-3-3M12 21l3-3M3 12l3-3M3 12l3 3M21 12l-3-3M21 12l-3 3' },
  rotate: { d: 'M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7' },
  scale: { d: 'M4 20h8v-8H4ZM14 4h6v6M20 4l-8 8' },
  cube: { d: 'M12 3 4 7.5v9L12 21l8-4.5v-9L12 3ZM4 7.5 12 12l8-4.5M12 12v9' },
  sphere: { d: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM3 12c0 1.7 4 3 9 3s9-1.3 9-3' },
  plane: { d: 'M3 16l5-7h13l-5 7H3Z' },
  group: { d: 'M4 6h6l2 2h8v10H4Z' },
  material: { d: 'M12 3s6 6.5 6 11a6 6 0 0 1-12 0c0-4.5 6-11 6-11Z' },
  camera: { d: 'M3 8h12v9H3ZM15 11l6-3v9l-6-3' },
  sun: { d: 'M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.5 1.5M17.5 17.5 19 19M5 19l1.5-1.5M17.5 6.5 19 5' },
  output: { d: 'M4 5h16v14H4ZM4 16l5-5 4 4 3-3 4 4' },
  scene: { d: 'M4 6h16M8 12h12M8 18h12M4 12h.01M4 18h.01' },
  undo: { d: 'M9 14 4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3' },
  redo: { d: 'M15 14l5-5-5-5M20 9H10a6 6 0 0 0 0 12h3' },
  focus: { d: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM4 8V4h4M20 8V4h-4M4 16v4h4M20 16v4h-4' },
  /** The object's panel: an object's box with its handles */
  object: { d: 'M7 5h10M7 19h10M5 7v10M19 7v10M3 3h4v4H3ZM17 3h4v4h-4ZM3 17h4v4H3ZM17 17h4v4h-4Z' },
  /** A lamp, and a bone of a skeleton, in the scene's tree */
  lamp: { d: 'M9 18h6M10 21h4M8.5 15a6 6 0 1 1 7 0c-.6.5-1 1.2-1 2h-5c0-.8-.4-1.5-1-2Z' },
  bone: { d: 'M7 17 17 7M7 17a2.5 2.5 0 1 1-3-1 2.5 2.5 0 1 1 3 1ZM17 7a2.5 2.5 0 1 1 3 1 2.5 2.5 0 1 1-3-1Z' },
  /** A part made of faces (a mesh, in the scene's tree) */
  mesh: { d: 'M12 3 3 19h18L12 3ZM7.5 11h9M12 3l-4.5 8L12 19l4.5-8L12 3Z' },
  /** Set the shot's camera to the view: a camera with an arrow into it */
  toView: { d: 'M3 8h12v9H3ZM15 11l6-3v9l-6-3M6 12.5h5M9 10l2.5 2.5L9 15' },
  /** Render: a lens's aperture */
  render: { d: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM14.3 3.3l-4.8 8.3M20.2 8.4h-9.6M18.2 18.5l-4.8-8.3M9.7 20.7l4.8-8.3M3.8 15.6h9.6M5.8 5.5l4.8 8.3' },
  target: { d: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z' },
  frame: { d: 'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5' },
  through: { d: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12ZM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z' },
  fold: { d: 'M15 6l6 6-6 6M3 4v16' },
  /** The layout mode: things standing on a floor */
  layout: { d: 'M3 19h18M6 19v-6h5v6M14 19V8h4v11' },
  /** The animation mode: a strip of film */
  animation: { d: 'M4 5h16v14H4ZM8 5v14M16 5v14M4 9h4M4 15h4M16 9h4M16 15h4' },
  /** A key on the timeline */
  key: { d: 'M12 4l8 8-8 8-8-8Z' },
  /** The ways from a key to the next, as a value over time */
  easeLinear: { d: 'M5 19 19 5' },
  easeStep: { d: 'M5 18h14V6' },
  easeIn: { d: 'M5 19c8 0 12-6 14-14' },
  easeOut: { d: 'M5 19C7 11 11 5 19 5' },
  easeInOut: { d: 'M5 19c9 0 5-14 14-14' },
  easeSpline: { d: 'M4 16C8 0 14 26 20 8' },
  /** Keys that go on in different ways */
  easeMixed: { d: 'M6 12h12' },
  pause: { d: 'M8 5v14M16 5v14' },
  toStart: { d: 'M6 5v14M18 6l-9 6 9 6Z' },
  toEnd: { d: 'M18 5v14M6 6l9 6-9 6Z' }
} as const;
