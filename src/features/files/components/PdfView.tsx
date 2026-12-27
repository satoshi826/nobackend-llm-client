// A PDF in the preview: its pages drawn by pdf.js (in its worker, under the worker's CSP) as they come near the screen,
// each keeping its place before it is drawn, or the text taken out of it (read only), chosen in the strip over them
import { useEffect, useRef, useState } from 'preact/hooks';
import type { FileEntry } from '../../../lib/db/catalog';
import { readBytes } from '../../../lib/db/files';
import { messageOf } from '../../../lib/parse';
import { Segmented, Spinner } from '../../../components/ui';
import { drawPdfPage, openPdf, pdfPageSize, type PdfDoc } from '../extract';
import { textOf } from '../state';
import { BodyStrip } from './common';
import { t } from '../messages';

/** A page's longer side when drawn, in CSS pixels (times the screen's ratio): sharp at the page's width */
const PAGE_SIDE = 1100;

function PdfPage({ doc, n }: { doc: PdfDoc; n: number }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [ratio, setRatio] = useState<string | null>(null);
  const [drawn, setDrawn] = useState(false);
  useEffect(() => {
    let alive = true;
    void pdfPageSize(doc, n).then((s) => alive && setRatio(`${s.width} / ${s.height}`));
    return () => {
      alive = false;
    };
  }, [doc, n]);
  useEffect(() => {
    const el = canvas.current;
    if (!el || !ratio || drawn) return;
    const io = new IntersectionObserver(
      (entries) => {
        if (!entries.some((e) => e.isIntersecting)) return;
        io.disconnect();
        setDrawn(true);
        void drawPdfPage(doc, n, el, PAGE_SIDE, Math.min(2, devicePixelRatio));
      },
      { rootMargin: '800px 0px' }
    );
    io.observe(el);
    return () => io.disconnect();
  }, [doc, n, ratio, drawn]);
  return <canvas ref={canvas} aria-label={t('pdf.page', { n })} role="img" class="block w-full rounded-md bg-white" style={{ aspectRatio: ratio ?? '1 / 1.414' }} />;
}

export function PdfBody({ f }: { f: FileEntry }) {
  const [view, setView] = useState<'pages' | 'text'>('pages');
  const [doc, setDoc] = useState<PdfDoc | null>(null);
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let alive = true;
    let close = () => {};
    void readBytes(f.id)
      .then((data) => (data ? openPdf(data) : Promise.reject(new Error(t('file.notFound')))))
      .then((pdf) => {
        close = pdf.close;
        if (alive) setDoc(pdf.doc);
        else pdf.close();
      })
      .catch((e: unknown) => alive && setError(messageOf(e)));
    return () => {
      alive = false;
      close();
    };
  }, [f.id, f.updatedAt]);
  useEffect(() => {
    if (view !== 'text' || text !== null) return;
    void textOf(f).then(setText, (e: unknown) => setText(messageOf(e)));
  }, [view, text, f]);
  return (
    <>
      <BodyStrip>
        <Segmented
          label={t('file.viewAs')}
          items={[
            { id: 'pages', label: t('pdf.pages'), icon: 'eye' },
            { id: 'text', label: t('pdf.text'), icon: 'file' }
          ]}
          value={view}
          onChange={setView}
        />
      </BodyStrip>
      <div tabIndex={0} class="scroll-thin min-h-0 flex-1 overflow-y-auto px-2 focus-visible:-outline-offset-2 sm:px-3">
        <div class="glass rise mx-auto mb-3 w-full max-w-3xl space-y-3 rounded-[22px] px-3 py-4 sm:mb-4 sm:px-5">
          <PdfContent doc={doc} text={view === 'text' ? text : undefined} error={error} />
        </div>
      </div>
    </>
  );
}

/** Its pages, or its text when one is given (null while it is taken out) */
function PdfContent({ doc, text, error }: { doc: PdfDoc | null; text: string | null | undefined; error: string }) {
  if (error) return <p role="alert" class="text-sm text-danger">{error}</p>;
  if (text !== undefined)
    return (
      <>
        <p class="text-xs text-muted">{t('file.pdfNote')}</p>
        {text === null ? <Spinner class="size-5" /> : <pre class="text-sm whitespace-pre-wrap text-ink [overflow-wrap:anywhere]">{text}</pre>}
      </>
    );
  if (!doc) return <Spinner class="size-5" />;
  return (
    <>
      {Array.from({ length: doc.numPages }, (_, i) => (
        <PdfPage key={i} doc={doc} n={i + 1} />
      ))}
    </>
  );
}
