/** The app's own files under lib/, by their paths from its base (vite.config.ts, carriedPlugin) */
declare module 'virtual:carried' {
  const files: { gltfTransform: string; view3d: string; gltfLibrary: string; gltfApp: string; canvas: string; svg: string; pathtracer: string; pathtracerWebgl2: string; play: string; denoiser: string };
  export default files;
}

/** What is carried, as Settings lists it: each part with its files (paths from the app's base) and their sizes (scripts/carried.ts carriedParts) */
declare module 'virtual:carried-parts' {
  const parts: { id: string; name: string; version?: string; files: [path: string, bytes: number][] }[];
  export default parts;
}
