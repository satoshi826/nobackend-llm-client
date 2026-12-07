import { baseName } from '../../../lib/paths';
import type { Tool } from '../../../lib/tools/types';
import { fetchableUrl } from '../../../lib/fetcher/protocol';
import type { SandboxReach } from '../../../lib/sandbox/client';
import { TranslatedError } from '../../../lib/i18n';
import { t } from '../messages';
import { details, isAbsolute, obj, str, type ToolContext } from './context';
import { FETCH_FILE, FILE_TOOLS_DEFAULT } from './names';

/** Where fetch_file saves at a path: one in the working folder, the only place it saves; refused where a write asks, as the fetch page can't show the change */
function saveAt(c: ToolContext, path: string) {
  const w = c.where(path, 'write', { canAsk: false });
  if (w.store !== 'work') throw new Error(`fetch_file saves only in the working folder, not at ${path}`);
  return w;
}

/** fetch_file. reach: what pages reach; with none, a page's libraries are saved with it */
export const fetchTool = (c: ToolContext, reach: SandboxReach): Tool<{ url: string; path?: string }> => ({
  name: FETCH_FILE,
  label: t('tool.fetch'),
  description: `Save a file of any type from an https address into the working folder, as it is. Use it to keep a file, or a page's HTML when you need its markup (to write or test a scraper). Fetch only these addresses, copied exactly unless said: one the user gave; one from search results; a link on a page you fetched for this task; ${reach === 'none' ? "a search or listing page of a site the user named, built only from the words of the user's request; and the file of a library a page you write needs, from cdn.jsdelivr.net, unpkg.com or cdnjs.cloudflare.com with an exact version (name@1.2.3, not @latest)." : "and a search or listing page of a site the user named, built only from the words of the user's request."}`,
  parameters: {
    type: 'object',
    properties: {
      url: { type: 'string', description: 'The file\'s https address.' },
      path: {
        type: 'string',
        description: c.hasFolder ? 'Optional. Where to save it; default: its own name, at the top of the working folder.' : `Where to save it: ${c.userPlace}.`
      }
    },
    required: ['url']
  },
  risk: 'network',
  defaultPermission: FILE_TOOLS_DEFAULT,
  confirmsItself: true,
  summarize: (i) => (i.path ? `${i.url} → ${i.path}` : i.url),
  prepare(raw) {
    const r = obj(raw);
    const url = str(r, 'url').trim();
    if (!fetchableUrl(url)) throw new TranslatedError(() => t('fetch.invalid'));
    const path = str(r, 'path').trim();
    // Refused before the user is asked: a path the table does not let it write, where the fetch page can't show the change
    if (path) saveAt(c, path);
    return { url, ...(path ? { path } : {}) };
  },
  async execute(i, ctx) {
    // The model names the folder it makes, after what it is making: never after the file fetched (a library, say)
    if (!i.path && !c.deps.workDir()) throw new TranslatedError(() => t('tool.fetchNoFolder', { name: baseName(new URL(i.url).pathname) || 'file' }));
    const w = i.path ? saveAt(c, i.path) : undefined;
    const rest = w && !isAbsolute(i.path!) ? await c.withoutFolderName(w.inner) : undefined;
    const r = await c.deps.fetch(i.url, ctx.signal, w && { path: rest ?? w.inner, makes: w.makes });
    const f = r.file;
    const saved = `Saved ${c.shown(f)} from ${i.url} (${f.mime}, ${f.bytes} bytes).`;
    const next =
      f.kind === 'text' || f.kind === 'pdf' ? ' Read it with read_file.' : f.kind === 'image' ? ' It is shown to the user in the Files tab; you cannot see it.' : ' It is not text, so you cannot read it; it is kept for the user.';
    return { content: saved + next, details: { ...details(f), links: r.links } };
  }
});
