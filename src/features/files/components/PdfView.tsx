// A PDF on its page: its pages drawn by pdf.js (in its worker, under the worker's CSP) as they come near the screen,
// each keeping its place before it is drawn, or the text taken out of it
import { useEffect, useRef, useState } from 'preact/hooks';
import type { FileEntry } from '../../../lib/db/catalog';
import { readBytes } from '../../../lib/db/files';
import { Segmented, Spinner } from '../../../components/ui';
import { drawPdfPage, openPdf, pdfPageSize, type PdfDoc } from '../extract';
import { textOf } from '../state';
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
      .catch((e: Error) => alive && setError(e.message));
    return () => {
      alive = false;
      close();
    };
  }, [f.id, f.updatedAt]);
  useEffect(() => {
    if (view !== 'text' || text !== null) return;
    void textOf(f).then(setText, (e: Error) => setText(e.message));
  }, [view, text, f]);
  return (
    <div class="space-y-3">
      <Segmented
        label={t('file.viewAs')}
        items={[
          { id: 'pages', label: t('pdf.pages'), icon: 'eye' },
          { id: 'text', label: t('pdf.text'), icon: 'file' }
        ]}
        value={view}
        onChange={setView}
      />
      {error ? (
        <p class="text-sm text-danger">{error}</p>
      ) : view === 'text' ? (
        <>
          <p class="text-xs text-muted">{t('file.pdfNote')}</p>
          {text === null ? <Spinner class="size-5" /> : <pre class="text-sm whitespace-pre-wrap text-ink [overflow-wrap:anywhere]">{text}</pre>}
        </>
      ) : !doc ? (
        <Spinner class="size-5" />
      ) : (
        <div class="space-y-3">
          {Array.from({ length: doc.numPages }, (_, i) => (
            <PdfPage key={i} doc={doc} n={i + 1} />
          ))}
        </div>
      )}
    </div>
  );
}
