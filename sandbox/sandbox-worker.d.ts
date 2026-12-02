/** A worker's script and all it imports, bundled into one script and imported as its text (vite.config.ts, sandboxWorkerPlugin) */
declare module '*?sandbox-worker' {
  const source: string;
  export default source;
}
