/** The app's own 3D files under lib/, by their paths from its base (vite.config.ts, carriedPlugin) */
declare module 'virtual:carried' {
  const files: { gltfTransform: string; view3d: string };
  export default files;
}
