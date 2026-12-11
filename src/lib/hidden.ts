// Whether the page was in the background (hidden): a phone's browser pauses or ends a hidden page, and the requests it
// had open break
let shownAt = 0;
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) shownAt = Date.now();
  });
}

/** The page was hidden at some moment since `time`: it is now, or it came back after it */
export const hiddenSince = (time: number): boolean => typeof document !== 'undefined' && (document.hidden || shownAt >= time);
