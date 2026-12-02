import type { Tool } from '../../../lib/tools/types';
import { TranslatedError } from '../../../lib/i18n';
import { t } from '../messages';
import { editView, nearMatch, occurrenceLines, type Replacement } from '../edit-view';
import { details, obj, requirePath, str, type ToolContext } from './context';
import { EDIT_FILE, FILE_TOOLS_DEFAULT } from './names';

/** One change: old_string, as it is in the file's current text, becomes new_string (every occurrence with replace_all) */
interface Edit {
  old_string: string;
  new_string: string;
  replace_all: boolean;
}
type EditInput = { path: string; edits: Edit[] };

/** Why an edit cannot be made, naming which of several it is (n: its place in edits) */
const refused = (why: () => string, n?: number) => new TranslatedError(() => (n ? t('tool.inEdit', { n, why: why() }) : why()));

/** An edit from the model's arguments, else why it cannot be one */
function editOf(r: Record<string, unknown>, n?: number): Edit {
  const old_string = str(r, 'old_string');
  if (!old_string) throw refused(() => t('tool.missingOld'), n);
  if (typeof r.new_string !== 'string') throw refused(() => t('tool.missingNew'), n);
  return { old_string, new_string: r.new_string, replace_all: r.replace_all === true };
}

/** Where an edit's old_string is in `cur`, else why it cannot be made: it is not there, or is there more than once without replace_all */
function placesOf(cur: string, e: Edit, n?: number): number[] {
  const at: number[] = [];
  for (let p = cur.indexOf(e.old_string); p >= 0 && (e.replace_all || at.length < 2); p = cur.indexOf(e.old_string, p + e.old_string.length)) at.push(p);
  if (!at.length) {
    const near = nearMatch(cur, e.old_string);
    if (near) throw refused(() => t('tool.findNear', { from: near.from, to: near.to, count: near.count, lines: near.lines }), n);
    throw refused(() => t('tool.findMissing'), n);
  }
  if (at.length > 1 && !e.replace_all) {
    const lines = occurrenceLines(cur, e.old_string);
    const count = cur.split(e.old_string).length - 1;
    throw refused(() => t('tool.findAmbiguous', { count, lines: lines.slice(0, 10).join(', ') + (lines.length > 10 ? ', …' : '') }), n);
  }
  return at;
}

/**
 * edit_file's new text: every edit found in the file's current text, none overlapping another, all made together;
 * else why none can be made
 */
async function edited(c: ToolContext, i: EditInput) {
  const { found, text: cur } = await c.findText(i.path);
  const several = i.edits.length > 1;
  const reps: (Replacement & { n: number; text: string })[] = [];
  i.edits.forEach((e, k) => {
    for (const at of placesOf(cur, e, several ? k + 1 : undefined)) reps.push({ at, oldLen: e.old_string.length, newLen: e.new_string.length, n: k + 1, text: e.new_string });
  });
  reps.sort((a, b) => a.at - b.at);
  for (const [k, r] of reps.entries()) {
    const prev = reps[k - 1];
    if (prev && prev.at + prev.oldLen > r.at) throw new TranslatedError(() => t('tool.editsOverlap', { a: Math.min(prev.n, r.n), b: Math.max(prev.n, r.n) }));
  }
  let next = '';
  let from = 0;
  for (const r of reps) {
    next += cur.slice(from, r.at) + r.text;
    from = r.at + r.oldLen;
  }
  return { found, cur, reps, next: next + cur.slice(from) };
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
      replace_all: { type: 'boolean', description: 'Optional. true to replace every occurrence.' },
      edits: {
        type: 'array',
        items: {
          type: 'object',
          properties: { old_string: { type: 'string' }, new_string: { type: 'string' }, replace_all: { type: 'boolean' } },
          required: ['old_string', 'new_string']
        },
        description: 'Optional, in place of the three above: several changes to this file in one call, each found in its current text; all are made, or none.'
      }
    },
    required: ['path']
  },
  risk: 'write',
  defaultPermission: FILE_TOOLS_DEFAULT,
  alwaysAsk: (i) => c.asks(() => c.where(i.path, 'write').verdict),
  summarize: (i) => i.path,
  prepare(raw) {
    const r = obj(raw);
    const path = requirePath(r);
    c.where(path, 'write');
    const edits: unknown = r.edits;
    if (!Array.isArray(edits)) return { path, edits: [editOf(r)] };
    if (!edits.length) throw new TranslatedError(() => t('tool.noEdits'));
    return { path, edits: edits.map((e, k) => editOf(obj(e), edits.length > 1 ? k + 1 : undefined)) };
  },
  async plan(i) {
    const { found, cur, next } = await edited(c, i);
    return c.textPlan(found.path, cur, next, c.skillMdIn(found));
  },
  async execute(i) {
    const { found, cur, reps, next } = await edited(c, i);
    const name = JSON.stringify(found.path);
    // Saving the same text would only push out the text from before the last change
    if (next === cur) return { content: `${i.edits.length > 1 ? 'Each new_string is the same as its old_string' : 'new_string is the same as old_string'}: nothing changed in ${name}.`, details: found.store === 'work' ? details(found.file) : { name: found.path } };
    const u = await c.saveText(found, next);
    const view = editView(cur, next, reps);
    const count = `${reps.length === 1 ? '1 replacement' : `${reps.length} replacements`}${i.edits.length > 1 ? ` by ${i.edits.length} edits` : ''}`;
    return {
      content: `Saved ${name} (${count}, ${u.bytes} bytes). The changed lines (numbers in the new text; - removed, + added):\n${view}${await c.syntaxNote(found.path, next)}`,
      details: u.card
    };
  }
});
