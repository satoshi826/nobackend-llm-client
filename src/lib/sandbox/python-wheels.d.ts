/** The address of each wheel of the Python packages the app ships, by its file name (vite.config.ts, pythonPackagesPlugin) */
declare module 'virtual:python-packages' {
  const wheels: Record<string, string>;
  export default wheels;
}
