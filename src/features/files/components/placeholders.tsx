// Placeholders of the Files tab, of a file in the preview and of ask_user's questions, shaped and placed like what they stand for
// (docs/design-system.md "Feedback"): what loads their code before it arrives, and what reads the file list or a file's text
import { PageHeader } from '../../../components/PageHeader';
import { PicturePlaceholder } from '../../../components/placeholders';
import { catalogFile } from '../../../lib/db/catalog';
import { Bone, BoneLines, Placeholder } from '../../../components/ui';
import { filerPrefs } from '../state';
import { t } from '../messages';
import type { ToolPart } from '../../../components/extensions';
import { pendingQuestions } from '../../../state/questions';

/** The row under the header: a few controls on the left, a few on the right (common.tsx SubBar) */
function SubBarPlaceholder() {
  return (
    <div class="mx-3 flex min-h-11 items-center justify-between gap-3 pt-3 pb-2 sm:mx-4 md:mr-4 md:ml-1">
      <div class="flex items-center gap-1.5">
        <Bone class="h-8 w-20 rounded-xl" />
        <Bone class="h-8 w-20 rounded-xl" />
      </div>
      <div class="flex items-center gap-2">
        <Bone class="h-8 w-16 rounded-xl" />
        <Bone class="h-8 w-16 rounded-xl" />
      </div>
    </div>
  );
}

/** Entries of the Files tab, as cards or as rows of the list, whichever the user chose (filer/entries.tsx) */
export function EntriesPlaceholder() {
  if (filerPrefs.value.layout === 'list')
    return (
      <Placeholder label={t('loading')}>
        <Bone class="my-2 h-3 w-1/3" />
        {Array.from({ length: 16 }, (_, i) => (
          <div key={i} class="flex items-center gap-3 border-b border-line py-2.5 pl-1">
            <Bone class="size-4 shrink-0" />
            <Bone class="size-4 shrink-0" />
            <Bone class="h-3.5 flex-1" style={{ maxWidth: `${40 + ((i * 17) % 30)}%` }} />
            <Bone class="ml-auto h-3 w-16 shrink-0" />
          </div>
        ))}
      </Placeholder>
    );
  return (
    <Placeholder label={t('loading')} class="grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-3">
      {Array.from({ length: 18 }, (_, i) => (
        <div key={i} class="flex flex-col overflow-hidden rounded-[18px] border border-line bg-glass">
          <Bone class="aspect-[4/3] w-full rounded-none" />
          <div class="flex items-start gap-2 py-2 pl-2.5">
            <Bone class="mt-0.5 size-4 shrink-0" />
            <div class="min-w-0 flex-1 pr-3">
              <Bone class="h-3.5 w-4/5" />
              <Bone class="mt-1.5 h-3 w-3/5" />
            </div>
          </div>
        </div>
      ))}
    </Placeholder>
  );
}

/** The Files tab while its code loads: its header, the row under it, and its entries */
export function FilerPlaceholder() {
  return (
    <main class="motion-main relative flex min-w-0 flex-1 flex-col">
      <PageHeader>
        <Bone class="mx-1 h-4 w-40" />
        <Bone class="ml-auto hidden h-8 w-44 rounded-xl sm:block lg:w-56" />
      </PageHeader>
      <SubBarPlaceholder />
      <div class="min-h-0 flex-1 overflow-hidden px-3 pt-1 pb-3 sm:px-4 sm:pb-4 md:pr-4 md:pl-1">
        <EntriesPlaceholder />
      </div>
    </main>
  );
}

/** Widths of a text's lines, as a document's run */
const TEXT_LINES = ['42%', '0', '96%', '88%', '100%', '62%', '0', '92%', '100%', '84%', '97%', '45%', '0', '90%', '76%'];

/** A text in the preview while it is read (FileView) */
export function FileBodyPlaceholder() {
  return (
    <Placeholder label={t('loading')} class="min-h-0 flex-1 overflow-hidden px-2 sm:px-3">
      <div class="glass mx-auto my-3 w-full max-w-3xl rounded-[22px] px-5 py-6 sm:my-4 sm:px-8">
        <BoneLines widths={TEXT_LINES} />
      </div>
    </Placeholder>
  );
}

/**
 * A file in the preview while its code loads, or the list it is found in is read: a picture for an image or a video, a
 * text for the rest
 */
export function FilePreviewPlaceholder({ id }: { id: string }) {
  const kind = catalogFile(id)?.kind;
  if (kind !== 'image' && kind !== 'video') return <FileBodyPlaceholder />;
  return (
    <Placeholder label={t('loading')} class="grid min-h-0 flex-1 place-items-center p-2">
      <PicturePlaceholder />
    </Placeholder>
  );
}

/** ask_user's questions while their code loads: a question, its options and the field for the user's own words */
export function AskPlaceholder({ p, live }: { p: ToolPart; live: boolean }) {
  if (!live || !pendingQuestions.value[p.toolCallId]) return null;
  return (
    <Placeholder class="flex flex-col gap-2 border-t border-line px-3 py-3">
      <Bone class="h-4 w-2/3 rounded-md" />
      <div class="flex gap-2">
        <Bone class="h-8 w-24 rounded-full" />
        <Bone class="h-8 w-24 rounded-full" />
      </div>
      <Bone class="h-9 rounded-xl" />
    </Placeholder>
  );
}
