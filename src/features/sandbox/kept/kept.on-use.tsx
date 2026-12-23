// What running code keeps in this browser, in Settings → Running code (lib/sandbox/installs.on-use.ts): each part with
// how much of it is kept, Download all and Remove. Loaded only when that screen shows, as its list of files is long
import type { RefObject } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { reflow } from '../../../state/screen/motion';
import { deviceParts, type DevicePart, type Kept } from '../../../lib/sandbox/installs.on-use';
import { formatBytes, formatNumber } from '../../../lib/i18n';
import { messageOf } from '../../../lib/parse';
import { Button, Disclosure, Icon, Spinner } from '../../../components/ui';
import { Group, Row } from '../../../components/settings/settings-ui';
import { t } from './messages';

/** What each part is for, behind its help button, by its id (lib/sandbox/installs.on-use.ts) */
const KEPT_HELP: Record<string, () => string> = {
  'python': () => t('pythonHelp'),
  'three': () => t('threeHelp'),
  'gltf-transform': () => t('gltfHelp'),
  'pictures': () => t('picturesHelp')
};

/**
 * A part kept in this browser: how much of it is kept, of the whole (counting up while it downloads), "Download all"
 * with Cancel beside it while it runs, and Remove while anything is kept; for Python, its packages (folded). Leaving
 * the screen stops a download, keeping what has arrived
 */
function KeptRow({ part, kept: first, list }: { part: DevicePart; kept: Kept; list: RefObject<HTMLElement | null> }) {
  const [kept, setKept] = useState(first);
  const [job, setJob] = useState<AbortController>();
  const [failed, setFailed] = useState('');
  const read = () =>
    part
      .kept()
      .then((k) => reflow(list.current, () => setKept(k)))
      .catch(() => {});
  // oxlint-disable-next-line react/exhaustive-deps -- the part's own changes, read as they come
  useEffect(() => part.changes?.(() => void read()), [part]);
  useEffect(() => () => job?.abort(), [job]);
  const download = (run: NonNullable<DevicePart['download']>) => {
    const c = new AbortController();
    let bytes = kept.bytes;
    reflow(list.current, () => (setJob(c), setFailed('')));
    void run(c.signal, (n) => {
      bytes += n;
      setKept((k) => ({ ...k, bytes: Math.min(bytes, k.total) }));
    })
      .catch((e: unknown) => c.signal.aborted || setFailed(messageOf(e)))
      .then(read)
      .finally(() => reflow(list.current, () => setJob(undefined)));
  };
  const { name } = part;
  const all = kept.bytes >= kept.total;
  const sizes = { bytes: formatBytes(kept.bytes), total: formatBytes(kept.total) };
  const state = all ? t('all', sizes) : kept.bytes || job ? t('part', sizes) : t('none', sizes);
  const packages = kept.packages ?? [];
  const packagesLabel = t('packages', { n: formatNumber(packages.length) });
  return (
    <Row
      label={name}
      help={KEPT_HELP[part.id]?.()}
      hint={part.version ? t('versioned', { version: part.version, state }) : state}
      below={
        ((part.download && !all) || kept.bytes > 0) && (
          <div class="space-y-2.5">
            <div class="flex flex-wrap gap-2">
              {part.download && !all && (
                <Button data-reflow variant="outline" disabled={!!job} aria-label={t('downloadLabel', { name })} onClick={() => part.download && download(part.download)}>
                  {job ? <Spinner class="size-4" /> : <Icon name="download" />}
                  {t('download')}
                </Button>
              )}
              {job && (
                <Button data-reflow variant="outline" aria-label={t('cancelLabel', { name })} onClick={() => job.abort()}>
                  {t('cancel')}
                </Button>
              )}
              {!job && kept.bytes > 0 && (
                <Button data-reflow variant="danger" aria-label={t('removeLabel', { name })} onClick={() => void part.remove().then(read)}>
                  <Icon name="trash" />
                  {t('remove')}
                </Button>
              )}
            </div>
            {failed && (
              <p data-reflow role="alert" class="text-xs leading-5 text-muted">
                {t('failed', { name, detail: failed })}
              </p>
            )}
            {packages.length > 0 && (
              <Disclosure class="text-xs" summary={packagesLabel}>
                <ul aria-label={packagesLabel} class="mt-2 divide-y divide-line rounded-lg bg-glass">
                  {packages.map((p) => (
                    <li key={p.name} class="flex items-baseline justify-between gap-3 px-3 py-1.5">
                      <span class="min-w-0 font-mono break-all">{`${p.name} ${p.version}`}</span>
                      <span class="shrink-0 text-muted tabular-nums">{formatBytes(p.bytes)}</span>
                    </li>
                  ))}
                </ul>
              </Disclosure>
            )}
          </div>
        )
      }
    />
  );
}


export interface KeptPart {
  part: DevicePart;
  kept: Kept;
}

/** Every part, with what it keeps */
export const readKept = (): Promise<KeptPart[]> => Promise.all(deviceParts().map(async (part) => ({ part, kept: await part.kept() })));

/** The group of what is kept, as read */
export function KeptGroup({ parts }: { parts: KeptPart[] }) {
  const list = useRef<HTMLDivElement>(null);
  return (
    <div ref={list}>
      <Group title={t('title')} footer={t('footer')}>
        {parts.map((p) => (
          <KeptRow key={p.part.id} part={p.part} kept={p.kept} list={list} />
        ))}
      </Group>
    </div>
  );
}
