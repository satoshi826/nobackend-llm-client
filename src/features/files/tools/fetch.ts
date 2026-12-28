import { baseName } from '../../../lib/paths';
import type { Tool } from '../../../lib/tools/types';
import { fetchableUrl } from '../../../lib/fetcher/protocol';
import { TranslatedError } from '../../../lib/i18n';
import { t } from '../messages';
import { changed, isAbsolute, type ToolContext } from './context';
import { args, optional, string } from '../../../lib/tools/args';
import { FETCH_FILE, FILE_TOOLS_DEFAULT } from './names';

/** Where fetch_file saves at a path: one in the working folder, the only place it saves; refused where a write asks, as the fetch page can't show the change */
function saveAt(c: ToolContext, path: string) {
  const w = c.where(path, 'write', { canAsk: false });
  if (w.store !== 'work') throw new Error(`fetch_file saves only in the working folder, not at ${path}`);
  return w;
}

/** fetch_file. sees: the conversation's model sees images */
export function fetchTool(c: ToolContext, sees: boolean): Tool<{ url: string; path?: string }> {
  const a = args(FETCH_FILE, {
    url: string({ description: 'The file\'s https address.' }),
    path: optional(string({ description: 'Where to save it; default its own name, at the top of the working folder. Needed while there is no working folder.' }))
  });
  return {
    name: FETCH_FILE,
    label: t('tool.fetch'),
    description: "Save a file of any type from an https address into the working folder, as it is. Use it to keep a file, or to get a page's HTML when you need its markup (to write or test a scraper). It also works when the sandbox has no network: save a library a page needs from a CDN, such as cdn.jsdelivr.net, at an exact version (name@1.2.3).",
    parameters: a.schema,
    risk: 'network',
    usesWeb: true,
    defaultPermission: FILE_TOOLS_DEFAULT,
    confirmsItself: true,
    summarize: (i) => (i.path ? `${i.url} → ${i.path}` : i.url),
    prepare(raw) {
      const r = a.parse(raw);
      const url = r.url.trim();
      if (!fetchableUrl(url)) throw new TranslatedError(() => t('fetch.invalid'));
      const path = (r.path ?? '').trim();
      // Refused before the user is asked: a path the table does not let it write, where the fetch page can't show the change
      if (path) saveAt(c, path);
      return { url, ...(path ? { path } : {}) };
    },
    async execute(i, ctx) {
      // The model names the folder it makes, after what it is making: never after the file fetched (a library, say)
      if (!i.path && !c.deps.workDir()) throw new TranslatedError(() => t('tool.fetchNoFolder', { name: baseName(new URL(i.url).pathname) || 'file' }));
      const w = i.path ? saveAt(c, i.path) : undefined;
      const rest = w && i.path && !isAbsolute(i.path) ? await c.withoutFolderName(w.inner) : undefined;
      const f = await c.deps.fetch(i.url, ctx.signal, w && { path: rest ?? w.inner, makes: w.makes });
      const saved = `Saved ${c.shown(f)} from ${i.url} (${f.mime}, ${f.bytes} bytes).`;
      const next =
        f.kind === 'text' || f.kind === 'pdf' ? ' Read it with read_file.' : f.kind === 'image' ? ` The user sees it in the Files tab${sees ? '; read_file shows it to you' : ', but you cannot see it'}.` : ' It is not text: read_file cannot read it, but commands in bash can work on it.';
      return { content: saved + next, details: changed(f) };
    }
  };
}
