// A language's UI text (load.ts): each messages.ts's table, by the file's path (vite.config.ts languageChunksPlugin)
declare module 'virtual:language/*' {
  const tables: Record<string, Record<string, string>>;
  export default tables;
}
