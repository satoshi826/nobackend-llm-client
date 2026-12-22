import type { Tool } from '../../../lib/tools/types';
import { TranslatedError } from '../../../lib/i18n';
import { t } from '../messages';
import { editView, nearMatch, occurrenceLines, type Replacement } from '../edit-view';
import { details, pathTool, type ToolContext } from './context';
import { args, array, boolean, object, optional, string } from '../../../lib/tools/args';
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
function editOf(r: { old_string?: string; new_string?: string; replace_all?: boolean }, n?: number): Edit {
  if (!r.old_string) throw refused(() => t('tool.missingOld'), n);
  if (r.new_string === undefined) throw refused(() => t('tool.missingNew'), n);
  return { old_string: r.old_string, new_string: r.new_string, replace_all: r.replace_all ?? false };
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

export const editTool = (c: ToolContext): Tool<EditInput> => pathTool(c, 'write', {
  name: EDIT_FILE,
  label: t('tool.edit'),
  description:
    "Change part of a text file: old_string becomes new_string. Copy old_string exactly from the file's current text, without the line numbers read_file adds, and long enough to occur only once (or set replace_all). Read the file first unless you have seen its current text. The result shows the changed lines, so there is no need to read the file again.",
  args: args(EDIT_FILE, {
    path: c.PATH,
    old_string: optional(string({ description: 'The text to replace.' })),
    new_string: optional(string({ description: 'The text to put in its place; empty deletes it.' })),
    replace_all: optional(boolean({ description: 'true replaces every occurrence.' })),
    edits: optional(
      array(object({ old_string: string({ missing: () => t('tool.missingOld') }), new_string: string({ missing: () => t('tool.missingNew') }), replace_all: optional(boolean()) }), {
        description: 'Several changes in one call, in place of the three above: all are made, or none.'
      })
    )
  }),
  risk: 'write',
  defaultPermission: FILE_TOOLS_DEFAULT,
  prepare({ path, edits, ...one }) {
    if (!edits) return { path, edits: [editOf(one)] };
    if (!edits.length) throw new TranslatedError(() => t('tool.noEdits'));
    return { path, edits: edits.map((e, k) => editOf(e, edits.length > 1 ? k + 1 : undefined)) };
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
