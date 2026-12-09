// How a text file can be shown besides its code, and which of the two it opens in

/** Markdown rendered, an HTML page or an SVG in the sandbox, a CSV or TSV as a table */
export type TextView = 'markdown' | 'page' | 'svg' | 'table';

/** What a text of this extension shows as besides its code; null: only its code (a script, plain text, JSON, …) */
export function viewOf(ext: string, text: string): TextView | null {
  switch (ext) {
    case 'md':
    case 'markdown':
      return 'markdown';
    case 'html':
    case 'htm':
      return 'page';
    case 'svg':
      return 'svg';
    case 'csv':
    case 'tsv':
      // A text with no rows is no table
      return text ? 'table' : null;
    default:
      return null;
  }
}

/** Shown first: its view, but a page (HTML, SVG) as its code when the user chose not to run pages as they open */
export function firstShown(view: TextView | null, pagesAsTheyOpen: boolean): 'view' | 'code' {
  if (!view) return 'code';
  return (view === 'page' || view === 'svg') && !pagesAsTheyOpen ? 'code' : 'view';
}
