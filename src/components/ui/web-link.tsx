import type { ComponentChildren } from 'preact';

/**
 * A link to a page on the web that came from outside the app (a source, a search result, where a file was fetched
 * from), opened in a new tab without a referrer. Only an http(s) address is a link; any other (javascript:, data:)
 * shows as text
 */
export function WebLink({ href, class: className, tip, children }: { href: string; class?: string; tip?: string; children: ComponentChildren }) {
  let web = false;
  try {
    web = /^https?:$/.test(new URL(href).protocol);
  } catch {
    /* not an address */
  }
  if (!web) return <span class={className}>{children}</span>;
  return (
    <a href={href} target="_blank" rel="noopener noreferrer nofollow" class={className} data-tip={tip}>
      {children}
    </a>
  );
}
