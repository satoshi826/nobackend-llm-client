// A small bash on an asynchronous filesystem: the syntax models write, the commands they use,
// errors as bash and coreutils print them. It knows files only through ShellFs and imports nothing outside this folder.
export { COMMANDS } from './commands';
export { sleepCommand } from './commands/sleep';
export { sqliteCommand } from './commands/sqlite';
export { makeShell, type ShellConfig } from './shell';
export { MemoryFs } from './memory-fs';
export * from './types';
