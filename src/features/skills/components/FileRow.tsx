// A file of a skill in a list that reviews it (an import, save_skill's approval): its path, size and what happens to
// it; a text one opens to show its content
import { useState } from 'preact/hooks';
import { Badge, Chevron, Collapse, Icon } from '../../../components/ui';
import { formatBytes } from '../../../lib/i18n';
import { t } from '../messages';

type Status = 'added' | 'changed' | 'same' | 'removed';

const BADGE: Record<Status, 'green' | 'amber' | 'zinc' | 'rose'> = { added: 'green', changed: 'amber', same: 'zinc', removed: 'rose' };

export function FileRow({ path, bytes, status, text }: { path: string; bytes: number; status?: Status; text?: () => Promise<string> }) {
  const [open, setOpen] = useState(false);
  const [content, setContent] = useState<string | null>(null);
  const toggle = () => {
    setOpen(!open);
    if (!content && text) void text().then(setContent);
  };
  const head = (
    <>
      <Icon name="file" class="size-4 shrink-0 text-faint" />
      <span class="min-w-0 flex-1 truncate font-mono text-xs">{path}</span>
      {status && <Badge tone={BADGE[status]}>{t(`review.${status}`)}</Badge>}
      <span class="shrink-0 text-xs text-muted tabular-nums">{formatBytes(bytes)}</span>
    </>
  );
  return (
    <li class="px-3 py-2">
      {text ? (
        <button type="button" class="flex w-full items-center gap-2 text-left" aria-expanded={open} data-tip={t('review.showFile', { path })} onClick={toggle}>
          {head}
          <Chevron open={open} />
        </button>
      ) : (
        <div class="flex items-center gap-2">
          {head}
          {/* Space of the chevron, so sizes line up */}
          <span class="w-4 shrink-0" />
        </div>
      )}
      {text && (
        <Collapse open={open} class="pt-2">
          <pre class="max-h-72 overflow-auto rounded-lg bg-sunken p-2 font-mono text-xs leading-5 whitespace-pre-wrap">{content ?? ''}</pre>
        </Collapse>
      )}
    </li>
  );
}
