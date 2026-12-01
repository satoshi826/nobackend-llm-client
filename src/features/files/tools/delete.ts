import type { Tool } from '../../../lib/tools/types';
import { t } from '../messages';
import { obj, requirePath, textFound, type ToolContext } from './context';
import { DELETE_FILE, FILE_TOOLS_DEFAULT } from './names';
import type { PlannedChange } from './types';

export const deleteTool = (c: ToolContext): Tool<{ path: string }> => ({
  name: DELETE_FILE,
  label: t('tool.delete'),
  deferred: 'Delete a file.',
  description: 'Delete a file of any type. It cannot be undone, so delete only what is no longer needed (a leftover, or a file the user asked to remove).',
  parameters: { type: 'object', properties: { path: c.PATH }, required: ['path'] },
  risk: 'write',
  defaultPermission: FILE_TOOLS_DEFAULT,
  alwaysAsk: (i) => c.asks(() => c.where(i.path, 'delete').verdict),
  summarize: (i) => i.path,
  prepare(raw) {
    const path = requirePath(obj(raw));
    c.where(path, 'delete');
    return { path };
  },
  async plan(i): Promise<PlannedChange> {
    const found = await c.find(i.path, 'delete');
    return {
      kind: 'delete',
      path: found.path,
      bytes: found.file.bytes,
      ...(textFound(found) ? { text: () => c.textOf(found) } : {}),
      ...(found.store === 'work' ? { uses: await c.deps.usesOf(found.file) } : {})
    };
  },
  async execute(i) {
    const found = await c.find(i.path, 'delete');
    if (found.store === 'skill') await c.deps.skills.remove(found.skill, found.file.path);
    else await c.deps.remove(found.file.id);
    return { content: `Deleted ${JSON.stringify(found.path)}.`, details: { name: found.store === 'work' ? found.file.path : found.path } };
  }
});
