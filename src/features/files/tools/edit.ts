import { isSkillPath } from '../../../lib/model-path';
import type { Tool } from '../../../lib/tools/types';
import { TranslatedError } from '../../../lib/i18n';
import { t } from '../messages';
import { editView, nearMatch, occurrenceLines } from '../edit-view';
import { checkSize, details, isAbsolute, obj, requirePath, str, type ToolContext } from './context';
import { EDIT_FILE, FILE_TOOLS_DEFAULT } from './names';

type EditInput = { path: string; old_string: string; new_string: string; replace_all: boolean };

/** edit_file's new text, else why it cannot be made: old_string is not there, or is there more than once without replace_all */
async function edited(c: ToolContext, i: EditInput) {
  const { found, text: cur } = await c.findText(i.path);
  const at: number[] = [];
  for (let p = cur.indexOf(i.old_string); p >= 0 && (i.replace_all || at.length < 2); p = cur.indexOf(i.old_string, p + i.old_string.length)) at.push(p);
  if (!at.length) {
    const near = nearMatch(cur, i.old_string);
    if (near) throw new TranslatedError(() => t('tool.findNear', { from: near.from, to: near.to, count: near.count, lines: near.lines }));
    throw new TranslatedError(() => t('tool.findMissing'));
  }
  if (at.length > 1 && !i.replace_all) {
    const lines = occurrenceLines(cur, i.old_string);
    const count = cur.split(i.old_string).length - 1;
    throw new TranslatedError(() => t('tool.findAmbiguous', { count, lines: lines.slice(0, 10).join(', ') + (lines.length > 10 ? ', …' : '') }));
  }
  return { found, cur, at, next: cur.split(i.old_string).join(i.new_string) };
}

export const editTool = (c: ToolContext): Tool<EditInput> => ({
  name: EDIT_FILE,
  label: t('tool.edit'),
  description:
    'Replace text in a file: old_string, copied exactly from its current text (same spaces, indentation and line breaks, without line numbers or the <file> tag), must occur once unless replace_all is set. Read the file first unless you have seen its current text. The result shows the changed lines: check them there instead of reading the file again.',
  parameters: {
    type: 'object',
    properties: {
      path: c.PATH,
      old_string: { type: 'string', description: 'The text to replace.' },
      new_string: { type: 'string', description: 'The text that replaces it (empty deletes it).' },
      replace_all: { type: 'boolean', description: 'Optional. true to replace every occurrence.' }
    },
    required: ['path', 'old_string', 'new_string']
  },
  risk: 'write',
  defaultPermission: FILE_TOOLS_DEFAULT,
  alwaysAsk: (i) => isSkillPath(i.path),
  summarize: (i) => i.path,
  prepare(raw) {
    const r = obj(raw);
    const path = requirePath(r);
    if (isAbsolute(path)) c.where(path, 'write');
    const old_string = str(r, 'old_string');
    if (!old_string) throw new TranslatedError(() => t('tool.missingOld'));
    if (typeof r.new_string !== 'string') throw new TranslatedError(() => t('tool.missingNew'));
    checkSize(r.new_string);
    return { path, old_string, new_string: r.new_string, replace_all: r.replace_all === true };
  },
  async plan(i) {
    const { found, cur, next } = await edited(c, i);
    return c.textPlan(found.path, cur, next, c.skillMdIn(found));
  },
  async execute(i) {
    const { found, cur, at, next } = await edited(c, i);
    const name = JSON.stringify(found.path);
    // Saving the same text would only push out the text from before the last change
    if (i.new_string === i.old_string) return { content: `new_string is the same as old_string: nothing changed in ${name}.`, details: found.store === 'work' ? details(found.file) : { name: found.path } };
    const u = await c.saveText(found, next);
    const view = editView(cur, next, at, i.old_string.length, i.new_string.length);
    return {
      content: `Saved ${name} (${at.length === 1 ? '1 replacement' : `${at.length} replacements`}, ${u.bytes} bytes). The changed lines (numbers in the new text; - removed, + added):\n${view}${await c.syntaxNote(found.path, next)}`,
      details: u.card
    };
  }
});
