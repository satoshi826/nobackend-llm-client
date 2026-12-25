/** A worker's script and all it imports, bundled into one script and imported as its text (vite.config.ts, sandboxWorkerPlugin) */
declare module '*?sandbox-worker' {
  const source: string;
  export default source;
}
/** A part a worker loads by itself, bundled into one module without the code it shares with the worker, and imported as its text (the same) */
declare module '*?sandbox-part' {
  const source: string;
  export default source;
}
