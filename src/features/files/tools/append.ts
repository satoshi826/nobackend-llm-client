import { isSkillPath } from '../../../lib/model-path';
import type { Tool } from '../../../lib/tools/types';
import { t } from '../messages';
import { checkSize, isAbsolute, obj, requirePath, str, type ToolContext } from './context';
import { APPEND_FILE, FILE_TOOLS_DEFAULT } from './names';

export const appendTool = (c: ToolContext): Tool<{ path: string; content: string }> => ({
  name: APPEND_FILE,
  label: t('tool.append'),
  description:
    'Add text to the end of a file, to write a long document in several calls. The text is added exactly as given, so start it with a newline when it begins a new line.',
  parameters: {
    type: 'object',
    properties: { path: c.PATH, content: { type: 'string', description: 'The text to add at the end.' } },
    required: ['path', 'content']
  },
  risk: 'write',
  defaultPermission: FILE_TOOLS_DEFAULT,
  alwaysAsk: (i) => isSkillPath(i.path),
  summarize: (i) => i.path,
  prepare(raw) {
    const r = obj(raw);
    const path = requirePath(r);
    if (isAbsolute(path)) c.where(path, 'write');
    const content = str(r, 'content');
    checkSize(content);
    return { path, content };
  },
  async plan(i) {
    const { found, text } = await c.findText(i.path);
    return c.textPlan(found.path, text, text + i.content, c.skillMdIn(found));
  },
  async execute(i) {
    const { found, text } = await c.findText(i.path);
    const next = text + i.content;
    const u = await c.saveText(found, next, true);
    return { content: `Appended ${i.content.length} chars to ${JSON.stringify(found.path)} (now ${u.bytes} bytes).${await c.syntaxNote(found.path, next)}`, details: u.card };
  }
});
